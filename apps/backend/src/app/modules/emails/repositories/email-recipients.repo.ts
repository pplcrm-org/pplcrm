import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { escapeLike } from '../../../lib/like-escape';

/** Suppression reasons that mean "do not email this address" (consent), as opposed to
 * deliverability failures (hard_bounce, invalid). */
const DNC_SUPPRESSION_REASONS = ['spam_complaint', 'manual'] as const;

export class EmailRecipientsRepo extends BaseRepository<'email_recipients'> {
  constructor() {
    super('email_recipients');
  }

  public getByEmailId(tenant_id: string, email_id: string) {
    return this.getSelect()
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('email_id', '=', email_id)
      .orderBy('kind')
      .orderBy('pos')
      .execute();
  }

  public getByEmailIdAndKind(tenant_id: string, email_id: string, kind: 'to' | 'cc' | 'bcc') {
    return this.getSelect()
      .select(['name', 'email', 'pos'])
      .where('tenant_id', '=', tenant_id)
      .where('email_id', '=', email_id)
      .where('kind', '=', kind)
      .orderBy('pos')
      .execute();
  }

  /**
   * People with an email address whose first name, last name, full name or address begins with
   * `text`. Unlike the People search it does not look at streets, tags or companies, because the
   * person writing is looking for whom, not where.
   */
  public async findPeopleStartingWith(
    tenant_id: string,
    text: string,
    limit: number,
  ): Promise<{ email: string; name: string }[]> {
    const start = `${escapeLike(text)}%`;
    const name = sql<string>`concat_ws(' ', nullif(btrim(first_name), ''), nullif(btrim(last_name), ''))`;
    const rows = await this.db
      .selectFrom('persons')
      .select(['email', name.as('name')])
      .where('tenant_id', '=', tenant_id)
      .where('email', 'is not', null)
      .where('email', '<>', '')
      .where((eb) =>
        eb.or([
          eb('first_name', 'ilike', start),
          eb('last_name', 'ilike', start),
          eb('email', 'ilike', start),
          sql<boolean>`${name} ilike ${start}`,
        ]),
      )
      .orderBy(name)
      .orderBy('id')
      .limit(limit)
      .execute();
    return rows.map((row) => ({ email: row.email ?? '', name: row.name }));
  }

  /**
   * Of `addresses` (already lower-cased), the ones the tenant has marked do-not-contact for
   * email. Used to WARN before an inbox send — inbox mail is one-to-one and is not blocked, but
   * the sender is told. An address counts when either:
   *  - a person with it as their primary or secondary email is do_not_contact with no channel
   *    list (all channels) or with 'email' in the list — the same rule newsletters and
   *    automations apply (`NewslettersRepo.buildRecipientQuery`, `resolveAutomationSendConsent`); or
   *  - the address has a 'spam_complaint' or 'manual' suppression: the recipient or an operator
   *    asked for no mail. Hard bounces / invalid addresses are deliverability, not consent, and
   *    newsletter unsubscribes are not do-not-contact, so neither is reported here.
   */
  public async findDoNotContactAddresses(tenant_id: string, addresses: string[]): Promise<string[]> {
    if (addresses.length === 0) return [];
    const [persons, suppressions] = await Promise.all([
      this.db
        .selectFrom('persons')
        .select(['email', 'email2'])
        .where('tenant_id', '=', tenant_id)
        .where('do_not_contact', '=', true)
        .where(sql<boolean>`(do_not_contact_channels IS NULL OR 'email' = ANY(do_not_contact_channels))`)
        .where((eb) => eb.or([eb('email', 'in', addresses), eb('email2', 'in', addresses)]))
        .execute(),
      this.db
        .selectFrom('email_suppressions')
        .select('email')
        .where('tenant_id', '=', tenant_id)
        .where('reason', 'in', DNC_SUPPRESSION_REASONS)
        .where('email', 'in', addresses)
        .execute(),
    ]);
    const wanted = new Set(addresses);
    const found = new Set<string>();
    const consider = (value: string | null): void => {
      const lower = value?.toLowerCase();
      if (lower && wanted.has(lower)) found.add(lower);
    };
    for (const p of persons) {
      consider(p.email);
      consider(p.email2);
    }
    for (const s of suppressions) consider(s.email);
    return addresses.filter((a) => found.has(a));
  }
}
