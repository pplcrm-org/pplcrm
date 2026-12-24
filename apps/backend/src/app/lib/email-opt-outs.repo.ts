import type { Kysely, RawBuilder, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from './base.repo';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

type Db = Kysely<Models> | Transaction<Models>;

/** What the person did last, when it was subscribing: only they can do these. Staff and imports have other sources. */
const OWN_CONSENT_SOURCES = ['form', 'donor_portal'];

/** What `combine` reads of a contact. */
type MergedContact = Pick<Selectable<Models['persons']>, 'id' | 'email' | 'email2'>;

interface OptOutPerson {
  id: string;
  email: string | null;
  email2: string | null;
}

/** Why a person cannot be subscribed again with a link: they unsubscribed after it was made. */
export type ResubscribeOutcome = 'allowed' | 'unsubscribed_since';

const normalized = (email: string | null | undefined): string => (email ?? '').trim().toLowerCase();

// The two ways an opt-out matches a row of `persons`. Constants only: they are inserted as raw SQL.
const OPT_OUT_IN_FORCE = `SELECT 1 FROM email_opt_outs oo WHERE oo.tenant_id = persons.tenant_id AND oo.resubscribed_at IS NULL`;
const OPTED_OUT_BY_ADDRESS = `EXISTS (${OPT_OUT_IN_FORCE} AND oo.email = persons.email)`;
const OPTED_OUT_BY_PERSON = `EXISTS (${OPT_OUT_IN_FORCE} AND oo.person_id = persons.id)`;

/** SQL text of the condition that a row of `persons` unsubscribed from all email of the organization. */
export const PERSON_OPTED_OUT_SQL = `(${OPTED_OUT_BY_ADDRESS} OR ${OPTED_OUT_BY_PERSON})`;

/** The same condition for a query on `persons`. */
export function personOptedOut(): RawBuilder<boolean> {
  return sql.raw<boolean>(PERSON_OPTED_OUT_SQL);
}

/**
 * The opposite, for a query on `persons`. Two separate conditions, because PostgreSQL turns those into
 * joins; `NOT (a OR b)` would look up every person of the workspace.
 */
export function personNotOptedOut(): RawBuilder<boolean> {
  return sql.raw<boolean>(`(NOT ${OPTED_OUT_BY_ADDRESS} AND NOT ${OPTED_OUT_BY_PERSON})`);
}

/**
 * The organization-wide opt-out: a recipient's own unsubscribe stops every newsletter and automation
 * email of the organization, from every campaign, including campaigns created later.
 *
 * It overrides `campaign_subscriptions`, so everything that selects or counts recipients must check it,
 * with `personNotOptedOut` or `findActive`. Only the person can end it: with the link in a confirmation
 * email, or in their donor portal. It is not an `email_suppressions` row, which records that an address
 * bounces or complained and cannot be ended by the person.
 */
export class EmailOptOutsRepo extends BaseRepository<'email_opt_outs'> {
  constructor() {
    super('email_opt_outs');
  }

  /** The opt-out in force for this person or address (the newest one), or undefined. */
  public async findActive(
    input: { tenant_id: string; person_id: string | null; email: string | null },
    db: Db = this.db,
  ): Promise<Pick<Selectable<Models['email_opt_outs']>, 'newsletter_id' | 'opted_out_at'> | undefined> {
    const email = normalized(input.email);
    const { person_id } = input;
    if (!email && person_id == null) return undefined;
    return db
      .selectFrom('email_opt_outs')
      .select(['opted_out_at', 'newsletter_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('resubscribed_at', 'is', null)
      .where((eb) =>
        eb.or([...(email ? [eb('email', '=', email)] : []), ...(person_id ? [eb('person_id', '=', person_id)] : [])]),
      )
      .orderBy('opted_out_at', 'desc')
      .limit(1)
      .executeTakeFirst();
  }

  /**
   * Store that a recipient unsubscribed, and set all their subscribed and pending rows to 'unsubscribed'.
   * `consent_at` and `consent_source` stay: they prove the original consent. Returns the ids of the
   * people for whom this is new; doing it again changes nothing and returns none.
   *
   * The person named by the link and whoever has the address now are both opted out. When neither
   * exists, the address decides: a merged contact has it as second address, and a contact whose address
   * was edited has it on a subscription. Without any contact the address alone is stored.
   *
   * `occurred_at` is the time of an event that can arrive late. It then does not undo a subscription the
   * person made themselves after it; only consent older than the event ends.
   */
  public async record(
    input: {
      tenant_id: string;
      person_id: string | null;
      email: string;
      newsletter_id: string | null;
      occurred_at?: Date;
    },
    trx: Transaction<Models>,
  ): Promise<string[]> {
    const { tenant_id, occurred_at } = input;
    const address = normalized(input.email);
    if (!address) return [];
    const at = occurred_at ?? new Date();

    const people = await this.lockPeople({ tenant_id, person_id: input.person_id, address }, trx);
    const personIds = people.map((person) => person.id);
    const known = await this.findOptedOutIds({ tenant_id, people }, trx);

    if (occurred_at && (await this.subscribedThemselvesAfter({ tenant_id, address, personIds, at }, trx))) {
      await this.endSubscriptions({ tenant_id, personIds, at, givenUntil: at }, trx);
      return [];
    }

    const newsletter_id = await this.existingNewsletterId(tenant_id, input.newsletter_id, trx);
    for (const person of people) {
      const emails = [address, normalized(person.email), normalized(person.email2)].filter(Boolean);
      await this.store({ tenant_id, person_id: person.id, emails, newsletter_id, at }, trx);
    }
    if (people.length === 0) await this.storeForAddress({ tenant_id, address, newsletter_id, at }, trx);
    await this.endSubscriptions({ tenant_id, personIds, at }, trx);
    return personIds.filter((id) => !known.has(id));
  }

  /**
   * End the opt-out of a person who subscribes again from this address. Never call it for anybody else's
   * action. With `asked_at`, the moment their confirmation link was made, nothing changes when they
   * unsubscribed at that moment or later.
   *
   * Another address the person once had stays opted out, and so does another contact who once had this
   * address: neither of those asked for anything.
   */
  public async end(
    input: { tenant_id: string; person_id: string; email: string; asked_at?: Date },
    trx: Transaction<Models>,
  ): Promise<ResubscribeOutcome> {
    const { tenant_id, person_id, asked_at } = input;
    const email = normalized(input.email);
    const now = new Date();
    // Waits for an unsubscribe of the same person that is being stored at this moment.
    await this.lockPeople({ tenant_id, person_id, address: email }, trx);

    const rows = await trx
      .selectFrom('email_opt_outs')
      .select(['opted_out_at', 'resubscribed_at'])
      .where('tenant_id', '=', tenant_id)
      .where((eb) => eb.or([eb('email', '=', email), eb('person_id', '=', person_id)]))
      .execute();
    if (asked_at && rows.some((row) => row.opted_out_at >= asked_at)) return 'unsubscribed_since';
    if (rows.every((row) => row.resubscribed_at !== null)) return 'allowed';

    // A contact who had this address before is only known by it. Store the address they have now.
    await sql`
      INSERT INTO email_opt_outs (tenant_id, email, person_id, newsletter_id, opted_out_at)
      SELECT oo.tenant_id, p.email, p.id, oo.newsletter_id, oo.opted_out_at
      FROM email_opt_outs oo
      JOIN persons p ON p.id = oo.person_id AND p.tenant_id = oo.tenant_id
      WHERE oo.tenant_id = ${tenant_id} AND oo.email = ${email} AND oo.person_id <> ${person_id}
        AND oo.resubscribed_at IS NULL AND p.email <> '' AND p.email <> ${email}
      ON CONFLICT (tenant_id, email, person_id) DO NOTHING
    `.execute(trx);
    await trx
      .updateTable('email_opt_outs')
      .set({ resubscribed_at: now })
      .where('tenant_id', '=', tenant_id)
      .where('email', '=', email)
      .where('resubscribed_at', 'is', null)
      .execute();
    await trx
      .updateTable('email_opt_outs')
      .set({ person_id: null })
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person_id)
      .where('email', '!=', email)
      .where('resubscribed_at', 'is', null)
      .execute();
    return 'allowed';
  }

  /**
   * Two contacts become one. If either of them was opted out, the kept one is, under every address the
   * two had; the opt-out keeps its date and its newsletter.
   */
  public async combine(
    input: { tenant_id: string; kept: MergedContact; merged: MergedContact },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, kept, merged } = input;
    const keptId = String(kept.id);
    const optOut =
      (await this.findActive({ tenant_id, person_id: keptId, email: kept.email }, trx)) ??
      (await this.findActive({ tenant_id, person_id: String(merged.id), email: merged.email }, trx));
    if (!optOut) return;
    const emails = [kept.email, kept.email2, merged.email, merged.email2].map(normalized).filter(Boolean);
    await this.store(
      { tenant_id, person_id: keptId, emails, newsletter_id: optOut.newsletter_id, at: optOut.opted_out_at },
      trx,
    );
    await this.endSubscriptions({ tenant_id, personIds: [keptId], at: optOut.opted_out_at }, trx);
  }

  /** Whether the opt-out in force for this address came from this newsletter. */
  public async cameFromNewsletter(
    input: { tenant_id: string; email: string; newsletter_id: string },
    db: Db = this.db,
  ): Promise<boolean> {
    const row = await db
      .selectFrom('email_opt_outs')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('email', '=', normalized(input.email))
      .where('newsletter_id', '=', input.newsletter_id)
      .where('resubscribed_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Locks and returns the people an unsubscribe is about; see `record`. */
  private async lockPeople(
    input: { tenant_id: string; person_id: string | null; address: string },
    trx: Transaction<Models>,
  ): Promise<OptOutPerson[]> {
    const { tenant_id, person_id, address } = input;
    const base = trx
      .selectFrom('persons')
      .select(['id', 'email', 'email2'])
      .where('tenant_id', '=', tenant_id)
      .orderBy('id')
      .forNoKeyUpdate();
    const direct = await base
      .where((eb) =>
        eb.or([...(address ? [eb('email', '=', address)] : []), ...(person_id ? [eb('id', '=', person_id)] : [])]),
      )
      .execute();
    if (direct.length > 0 || !address) return direct.map((person) => ({ ...person, id: String(person.id) }));

    const earlier = await base
      .where((eb) =>
        eb.or([
          eb('email2', '=', address),
          eb(
            'id',
            'in',
            eb
              .selectFrom('campaign_subscriptions')
              .select('campaign_subscriptions.person_id')
              .where('campaign_subscriptions.tenant_id', '=', tenant_id)
              .where('campaign_subscriptions.email', '=', address),
          ),
        ]),
      )
      .execute();
    return earlier.map((person) => ({ ...person, id: String(person.id) }));
  }

  /** The ids of those among `people` who are opted out already. */
  private async findOptedOutIds(
    input: { tenant_id: string; people: OptOutPerson[] },
    trx: Transaction<Models>,
  ): Promise<Set<string>> {
    if (input.people.length === 0) return new Set();
    const rows = await trx
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where(
        'id',
        'in',
        input.people.map((person) => person.id),
      )
      .where(personOptedOut())
      .execute();
    return new Set(rows.map((row) => String(row.id)));
  }

  /** Whether the person subscribed by their own action after `at`. */
  private async subscribedThemselvesAfter(
    input: { tenant_id: string; address: string; personIds: string[]; at: Date },
    trx: Transaction<Models>,
  ): Promise<boolean> {
    const { tenant_id, address, personIds, at } = input;
    const ended = await trx
      .selectFrom('email_opt_outs')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('resubscribed_at', '>', at)
      .where((eb) =>
        eb.or([eb('email', '=', address), ...(personIds.length > 0 ? [eb('person_id', 'in', personIds)] : [])]),
      )
      .limit(1)
      .executeTakeFirst();
    if (ended) return true;
    if (personIds.length === 0) return false;
    const subscribed = await trx
      .selectFrom('campaign_subscriptions')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('person_id', 'in', personIds)
      .where('status', '=', 'subscribed')
      .where('consent_source', 'in', OWN_CONSENT_SOURCES)
      .where('consent_at', '>', at)
      .limit(1)
      .executeTakeFirst();
    return subscribed !== undefined;
  }

  /** The newsletter's id when it still exists. The link in an email outlives the newsletter. */
  private async existingNewsletterId(
    tenant_id: string,
    newsletter_id: string | null,
    trx: Transaction<Models>,
  ): Promise<string | null> {
    if (!newsletter_id) return null;
    const row = await trx
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', newsletter_id)
      .forKeyShare()
      .executeTakeFirst();
    return row ? String(row.id) : null;
  }

  /** One row for each address. An opt-out in force keeps its date and its newsletter. */
  private async store(
    input: { tenant_id: string; person_id: string; emails: string[]; newsletter_id: string | null; at: Date },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, person_id, emails, newsletter_id, at } = input;
    if (emails.length === 0) return;
    await trx
      .insertInto('email_opt_outs')
      .values(
        [...new Set(emails)].map((email) => ({
          tenant_id,
          email,
          person_id,
          newsletter_id,
          opted_out_at: at,
          resubscribed_at: null,
        })),
      )
      .onConflict((oc) =>
        oc
          .columns(['tenant_id', 'email', 'person_id'])
          .doUpdateSet({ opted_out_at: at, newsletter_id, resubscribed_at: null })
          .where('email_opt_outs.resubscribed_at', 'is not', null),
      )
      .execute();
  }

  private async storeForAddress(
    input: { tenant_id: string; address: string; newsletter_id: string | null; at: Date },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, address, newsletter_id, at } = input;
    if (await this.findActive({ tenant_id, person_id: null, email: address }, trx)) return;
    await trx
      .insertInto('email_opt_outs')
      .values({ tenant_id, email: address, person_id: null, newsletter_id, opted_out_at: at, resubscribed_at: null })
      .execute();
  }

  /** `givenUntil` leaves subscriptions alone whose consent is newer. */
  private async endSubscriptions(
    input: { tenant_id: string; personIds: string[]; at: Date; givenUntil?: Date },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, personIds, at, givenUntil } = input;
    if (personIds.length === 0) return;
    let query = trx
      .updateTable('campaign_subscriptions')
      .set({ status: 'unsubscribed', unsubscribed_at: at, updated_at: new Date() })
      .where('tenant_id', '=', tenant_id)
      .where('person_id', 'in', personIds)
      .where('status', '!=', 'unsubscribed');
    if (givenUntil) {
      query = query.where((eb) => eb(eb.fn.coalesce('consent_at', 'created_at'), '<=', givenUntil));
    }
    await query.execute();
  }
}
