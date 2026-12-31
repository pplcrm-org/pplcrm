import { Readable } from 'node:stream';
import { createSigner } from 'fast-jwt';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { env } from '../../env';
import { ActivityRouter } from '../modules/activity/trpc.router';
import { CanvassingRouter } from '../modules/canvassing/trpc.router';
import { DashboardRouter } from '../modules/dashboard/trpc.router';
import { DeliveriesRouter } from '../modules/deliveries/trpc.router';
import { DonationsRouter } from '../modules/donations/trpc.router';
import { EmailsRouter } from '../modules/emails/trpc.router';
import emailsApiRoute from '../modules/emails/routes/emails-api.route';
import { EventsRouter } from '../modules/events/trpc.router';
import { HouseholdsRouter } from '../modules/households/trpc.router';
import { FilesRouter } from '../modules/files/trpc.router';
import { ListsRouter } from '../modules/lists/trpc.router';
import { TeamsRouter } from '../modules/teams/trpc.router';
import { PersonsRouter } from '../modules/persons/trpc.router';
import { BaseRepository } from './base.repo';
import { signedEmailAttachmentUrl } from './signed-download';
import { StorageService } from './storage.service';
import { hashToken } from './token-hash';
import { trackRequestScope } from './request-scope';

/**
 * Who may see and change one campaign's field work, events and mail (§15, GEO-3 / N-2 / N-4).
 *
 * One workspace with three campaigns: the office, X and Y. Three callers go through the real routers
 * (and the real REST plugin for attachments) with real sessions:
 *  - an Admin, who sees and changes all three;
 *  - an Editor assigned to X, who gets X only;
 *  - an Editor with no assignment, who gets the office's records only.
 *
 * Every refused write also checks that the row, and what hangs off it, is unchanged.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Side = 'office' | 'x' | 'y';
const SIDES: Side[] = ['office', 'x', 'y'];

interface Records {
  campaign: string;
  turf: string;
  turfName: string;
  assignment: string;
  volunteer: string;
  team: string;
  teamName: string;
  household: string;
  request: string;
  carriedRequest: string;
  event: string;
  eventName: string;
  ticketType: string;
  registration: string;
  email: string;
  subject: string;
  attachment: string;
  cid: string;
}

interface Caller {
  label: string;
  userId: string;
  sessionToken: string;
  sees: Side[];
}

/** Doors knocked today per campaign: different sizes, so a total shows whose knocks it counted. */
const KNOCKS: Record<Side, number> = { office: 1, x: 2, y: 4 };
const FILE_BYTES = 'attachment bytes';

let tenantId: string;
let app: FastifyInstance;
let admin: Caller;
let assigned: Caller;
let unassigned: Caller;
/** A person with an email address in all three campaigns' mail. */
let sharedPerson: string;
const rec = {} as Record<Side, Records>;

const ctx = (c: Caller): any => ({
  auth: { tenant_id: tenantId, user_id: c.userId, session_id: c.sessionToken },
});
const doorsFor = (c: Caller): number => c.sees.reduce((sum, side) => sum + KNOCKS[side], 0);

async function insert(table: string, values: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto(table)
    .values({ tenant_id: tenantId, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

const readRow = (table: string, id: string): Promise<Record<string, unknown> | undefined> =>
  db.selectFrom(table).selectAll().where('id', '=', id).where('tenant_id', '=', tenantId).executeTakeFirst();

async function seedCaller(label: string, role: string, campaign: string | null, sees: Side[]): Promise<Caller> {
  const userId = rand();
  const sessionToken = `restriction-${rand()}`;
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `restriction-${userId}@example.com`,
      password: 'password',
      first_name: label,
      last_name: 'Caller',
      verified: true,
      role,
      campaign_id: campaign,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(sessionToken),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    })
    .execute();
  return { label, userId, sessionToken, sees };
}

async function seedSide(side: Side, campaign: string, by: string): Promise<Records> {
  const audit = { createdby_id: by, updatedby_id: by };
  const mark = (kind: string): string => `${kind}-${side}-${rand()}`;

  const volunteerHome = await insert('households', { ...audit, street1: mark('Volunteer'), city: 'Testville' });
  const volunteer = await insert('persons', {
    ...audit,
    household_id: volunteerHome,
    first_name: mark('Volunteer'),
    email: `volunteer-${rand()}@example.com`,
  });
  const teamName = mark('Team');
  const team = await insert('teams', { ...audit, name: teamName });

  const turfName = mark('Turf');
  const turf = await insert('turfs', { ...audit, campaign_id: campaign, name: turfName, status: 'active' });
  const assignment = await insert('turf_assignments', {
    ...audit,
    turf_id: turf,
    team_id: team,
    volunteer_person_id: volunteer,
    status: 'active',
    token_hash: `restriction-${rand()}`,
  });
  await insert('canvass_shifts', {
    turf_id: turf,
    campaign_id: campaign,
    volunteer_person_id: volunteer,
    canvasser_name: mark('Canvasser'),
  });

  const doors: string[] = [];
  for (let i = 0; i < KNOCKS[side]; i++) {
    const household = await insert('households', {
      ...audit,
      street_num: String(i + 1),
      street1: mark('Street'),
      city: 'Testville',
      lat: 43.65 + i * 0.0001,
      lng: -79.38,
      geocoding_status: 'success',
    });
    doors.push(household);
    await db
      .insertInto('turf_households')
      .values({ tenant_id: tenantId, turf_id: turf, household_id: household, ...audit })
      .execute();
    await insert('turf_knocks', {
      ...audit,
      turf_id: turf,
      household_id: household,
      outcome: 'no_answer',
      knocked_at: new Date(),
    });
  }
  const [household] = doors;
  if (!household) throw new Error('fixture needs a household');

  // One free request, and one that a delivery outing of this campaign is carrying.
  const requestHome = await insert('households', { ...audit, street1: mark('Sign'), city: 'Testville' });
  const request = await insert('delivery_requests', {
    ...audit,
    campaign_id: campaign,
    household_id: requestHome,
    status: 'new',
    notes: mark('Request'),
  });
  const carriedHome = await insert('households', { ...audit, street1: mark('Carried'), city: 'Testville' });
  const carriedRequest = await insert('delivery_requests', {
    ...audit,
    campaign_id: campaign,
    household_id: carriedHome,
    status: 'approved',
    turf_id: turf,
    notes: mark('Carried'),
  });

  const eventName = mark('Event');
  const event = await insert('events', {
    ...audit,
    campaign_id: campaign,
    name: eventName,
    slug: `restriction-${rand()}`,
    start_time: new Date(Date.now() + 86_400_000),
    end_time: new Date(Date.now() + 90_000_000),
  });
  const ticketType = await insert('event_ticket_types', { ...audit, event_id: event, name: mark('Ticket') });
  const registration = await insert('event_registrations', { ...audit, event_id: event, person_id: sharedPerson });

  const subject = mark('Subject');
  const email = await insert('emails', {
    ...audit,
    campaign_id: campaign,
    folder_id: '11',
    status: 'open',
    from_email: 'shared-person@example.com',
    to_email: 'campaign@example.com',
    subject,
    created_at: new Date(Date.now() - 30 * 86_400_000),
  });
  const file = await insert('files', {
    filename: 'plan.txt',
    mime_type: 'text/plain',
    size_bytes: 1,
    storage_key: mark('key'),
  });
  const cid = mark('cid');
  const attachmentRow = { ...audit, email_id: email, content_type: 'text/plain', size_bytes: 16, file_id: file };
  const attachment = await insert('email_attachments', { ...attachmentRow, filename: 'plan.txt' });
  await insert('email_attachments', { ...attachmentRow, filename: 'logo.txt', cid, is_inline: true });

  return {
    campaign,
    turf,
    turfName,
    assignment,
    volunteer,
    team,
    teamName,
    household,
    request,
    carriedRequest,
    event,
    eventName,
    ticketType,
    registration,
    email,
    subject,
    attachment,
    cid,
  };
}

async function seed(): Promise<void> {
  tenantId = rand();
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Campaign restriction',
      subscription_plan: 'movement',
      campaign_addon_status: 'active',
    })
    .execute();
  admin = await seedCaller('Admin', 'admin', null, SIDES);
  await db.updateTable('tenants').set({ admin_id: admin.userId }).where('id', '=', tenantId).execute();

  const campaigns = {} as Record<Side, string>;
  for (const side of SIDES) {
    campaigns[side] = await insert('campaigns', {
      admin_id: admin.userId,
      name: `Campaign ${side} ${rand()}`,
      kind: side === 'office' ? 'office' : 'election',
      createdby_id: admin.userId,
      updatedby_id: admin.userId,
    });
  }
  assigned = await seedCaller('Editor assigned to X', 'user', campaigns.x, ['x']);
  unassigned = await seedCaller('Editor with no campaign', 'user', null, ['office']);

  const audit = { createdby_id: admin.userId, updatedby_id: admin.userId };
  const home = await insert('households', { ...audit, is_placeholder: true });
  sharedPerson = await insert('persons', {
    ...audit,
    household_id: home,
    first_name: 'Shared',
    email: 'shared-person@example.com',
  });
  for (const side of SIDES) rec[side] = await seedSide(side, campaigns[side], admin.userId);

  vi.spyOn(StorageService.prototype, 'download').mockResolvedValue(Buffer.from(FILE_BYTES));
  // The attachment routes stream the file; each request needs a stream of its own.
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(() =>
    Promise.resolve({ stream: Readable.from([Buffer.from(FILE_BYTES)]), contentLength: FILE_BYTES.length }),
  );
  app = Fastify();
  trackRequestScope(app);
  await app.register(emailsApiRoute, { prefix: '/api/emails' });
  await app.ready();
}

async function purge(): Promise<void> {
  await app?.close();
  vi.restoreAllMocks();
  if (!tenantId) return;
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
  for (const table of [
    'background_jobs',
    'user_activity',
    'data_exports',
    'email_attachments',
    'files',
    'email_drafts',
    'email_comments',
    'emails',
    'event_registrations',
    'event_ticket_types',
    'events',
    'donation_pledges',
    'delivery_requests',
    'map_teams_lists',
    'map_newsletters_lists',
    'map_web_forms_lists',
    'newsletters',
    'web_forms',
    'donation_periods',
    'canvass_shifts',
    'turf_knocks',
    'turf_assignments',
    'turf_households',
    'turfs',
    'lists',
    'teams',
    'persons',
    'households',
    'sessions',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('campaign restriction', () => {
  beforeAll(seed, 60_000);
  afterAll(purge, 60_000);

  /** The text of each campaign appears in `value` exactly when the caller may see that campaign. */
  function expectOnlyOwn(value: unknown, caller: Caller, marker: (r: Records) => string): void {
    const text = JSON.stringify(value);
    for (const side of SIDES) {
      expect(text.includes(marker(rec[side])), `${caller.label} and ${side}`).toBe(caller.sees.includes(side));
    }
  }

  const callers: [string, () => Caller][] = [
    ['an Admin', () => admin],
    ['an Editor assigned to X', () => assigned],
    ['an Editor with no campaign', () => unassigned],
  ];

  describe.each(callers)('reads as %s', (_label, who) => {
    it('lists the turfs, deliveries and events of the campaigns they may see', async () => {
      const c = who();
      expectOnlyOwn(await CanvassingRouter.createCaller(ctx(c)).getTurfs(), c, (r) => r.turfName);
      const requests = await DeliveriesRouter.createCaller(ctx(c)).getAllRequests({});
      expect(requests.rows.map((r) => String(r.id)).sort()).toEqual(
        c.sees.flatMap((s) => [rec[s].request, rec[s].carriedRequest]).sort(),
      );
      expect(Number(requests.count)).toBe(c.sees.length * 2);
      expectOnlyOwn(await EventsRouter.createCaller(ctx(c)).getAll({}), c, (r) => r.eventName);
    });

    it('counts only those campaigns in the summaries, the field report and its export', async () => {
      const c = who();
      const canvassing = CanvassingRouter.createCaller(ctx(c));

      const summary = await canvassing.getFieldSummary();
      expect(summary.turfCount).toBe(c.sees.length);
      expect(summary.doorsAttempted).toBe(doorsFor(c));
      expect(summary.outNowCount).toBe(c.sees.length);

      expect((await canvassing.getInFieldToday()).doorsKnocked).toBe(doorsFor(c));

      const report = await canvassing.getFieldReport({ range: 'campaign' });
      expect(report.doors).toBe(doorsFor(c));
      expectOnlyOwn(report.byTeam, c, (r) => r.teamName);

      const csv = await canvassing.exportFieldReport({ range: 'campaign' });
      expect(csv.content).toContain(`Totals,all,${doorsFor(c)},`);
      expectOnlyOwn(csv.content, c, (r) => r.teamName);

      const coverage = await canvassing.getCoverage({ range: 'campaign' });
      expect(coverage.doors).toHaveLength(doorsFor(c));
      expect(coverage.doors_in_view).toBe(doorsFor(c));
    });

    it('counts only those campaigns in the delivery totals', async () => {
      const c = who();
      const counts = await DeliveriesRouter.createCaller(ctx(c)).getRequestCounts();
      expect(counts.new).toBe(c.sees.length);
      expect(counts.approved).toBe(c.sees.length);
    });

    it("shows only those campaigns on a person's and a household's page", async () => {
      const c = who();
      const history = await EventsRouter.createCaller(ctx(c)).getHistoryForPerson(sharedPerson);
      expectOnlyOwn(history, c, (r) => r.eventName);
      expectOnlyOwn(await PersonsRouter.createCaller(ctx(c)).getActivity(sharedPerson), c, (r) => r.subject);
      for (const side of SIDES) {
        const last = await HouseholdsRouter.createCaller(ctx(c)).getLastCanvass(rec[side].household);
        expect(last != null, side).toBe(c.sees.includes(side));
      }
    });

    it('loads the dashboard, with only those campaigns in the overdue mail', async () => {
      const c = who();
      const breached = await DashboardRouter.createCaller(ctx(c)).getBreachedEmails({ page: 1, limit: 50 });
      expectOnlyOwn(breached, c, (r) => r.subject);
      const stats = await DashboardRouter.createCaller(ctx(c)).getStats();
      expect(stats).toBeTruthy();
    });

    it('opens a turf, its canvassers, an event and its attendees only in those campaigns', async () => {
      const c = who();
      const canvassing = CanvassingRouter.createCaller(ctx(c));
      const events = EventsRouter.createCaller(ctx(c));
      for (const side of SIDES) {
        const r = rec[side];
        if (c.sees.includes(side)) {
          expect((await canvassing.getTurfDetail(r.turf)).name).toBe(r.turfName);
          expect(await canvassing.getCanvassers(r.turf)).toHaveLength(1);
          expect(await events.getById(r.event)).toMatchObject({ name: r.eventName });
          expect(await events.getRegistrationsForEvent(r.event)).toHaveLength(1);
          expect(await events.getTicketTypesForEvent(r.event)).toHaveLength(1);
        } else {
          await expect(canvassing.getTurfDetail(r.turf)).rejects.toMatchObject({ code: 'NOT_FOUND' });
          await expect(canvassing.getCanvassers(r.turf)).rejects.toMatchObject({ code: 'NOT_FOUND' });
          await expect(events.getRegistrationsForEvent(r.event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
          await expect(events.getTicketTypesForEvent(r.event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
          expect((await events.getById(r.event).catch(() => null)) ?? null).toBeNull();
        }
      }
    });

    it('reads and adds to the history of a record only in those campaigns', async () => {
      const c = who();
      const activity = ActivityRouter.createCaller(ctx(c));
      for (const side of SIDES) {
        for (const [entity, entityId] of [
          ['turf', rec[side].turf],
          ['events', rec[side].event],
          ['email', rec[side].email],
        ] as const) {
          const read = () => activity.getActivities({ entity, entityId });
          const write = () => activity.logInteraction({ entity, entityId, type: 'note', note: 'Seen' });
          if (c.sees.includes(side)) {
            await expect(read()).resolves.toBeTruthy();
            await expect(write()).resolves.toBeUndefined();
          } else {
            await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(write()).rejects.toMatchObject({ code: 'NOT_FOUND' });
          }
        }
      }
      // People are shared by the whole workspace.
      await expect(activity.getActivities({ entity: 'persons', entityId: sharedPerson })).resolves.toBeTruthy();
    });

    it('reads and adds to the history of a form or donation page only in those campaigns', async () => {
      const c = who();
      const activity = ActivityRouter.createCaller(ctx(c));
      for (const side of SIDES) {
        for (const form_type of ['standard', 'donation']) {
          const entity = 'web_forms';
          // The id of a form is a UUID, not a number like the ids of the other records.
          const entityId = await insert('web_forms', {
            campaign_id: rec[side].campaign,
            name: `Page ${rand()}`,
            slug: `page-${rand()}`,
            form_type,
            createdby_id: admin.userId,
            updatedby_id: admin.userId,
          });
          const read = () => activity.getActivities({ entity, entityId });
          const write = () => activity.logInteraction({ entity, entityId, type: 'note', note: 'Seen' });
          if (c.sees.includes(side)) {
            await expect(write()).resolves.toBeUndefined();
            await expect(read()).resolves.toMatchObject({ rows: [{ entity, entity_id: entityId }] });
          } else {
            await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(write()).rejects.toMatchObject({ code: 'NOT_FOUND' });
          }
        }
      }
    });

    it('opens the workspace activity feed and its export only to an Admin', async () => {
      const c = who();
      const activity = ActivityRouter.createCaller(ctx(c));
      if (c === admin) {
        await expect(activity.getFeed({})).resolves.toBeTruthy();
        await expect(activity.exportCsv({})).resolves.toMatchObject({ status: 'processing' });
      } else {
        await expect(activity.getFeed({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(activity.exportCsv({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
        for (const entity of ['authusers', 'settings', 'something_new']) {
          await expect(activity.getActivities({ entity, entityId: '1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        }
        // An id that cannot belong to the kind of record is refused, not a database error.
        for (const [entity, entityId] of [
          ['web_forms', '1'],
          ['web_forms', 'not-an-id'],
          ['turf', '3f0c1b52-6a0e-4c39-9d0a-0d8c3f6f7a11'],
        ]) {
          await expect(activity.getActivities({ entity, entityId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        }
      }
    });

    it('downloads attachments and inline images only from those campaigns', async () => {
      const c = who();
      const signer = createSigner({ algorithm: 'HS256', key: env.sharedSecret, expiresIn: '1h' });
      const token = signer({ tenant_id: tenantId, user_id: c.userId, session_id: c.sessionToken });
      const headers = { authorization: `Bearer ${token}` };
      for (const side of SIDES) {
        const { email, attachment, cid } = rec[side];
        for (const path of [attachment, `cid/${cid}`]) {
          const res = await app.inject({ url: `/api/emails/${email}/attachments/${path}`, headers });
          expect(res.statusCode, `${side} ${path}`).toBe(c.sees.includes(side) ? 200 : 403);
          expect(res.body.includes(FILE_BYTES)).toBe(c.sees.includes(side));
        }
      }
    });
  });

  it('still serves a link that was signed for one email, without a session', async () => {
    const url = new URL(signedEmailAttachmentUrl(rec.y.email, rec.y.attachment, tenantId), 'http://localhost');
    const path = url.pathname.slice(url.pathname.indexOf('/attachments/'));
    const ok = await app.inject({ url: `/api/emails/${rec.y.email}${path}${url.search}` });
    expect(ok.statusCode).toBe(200);
    const other = await app.inject({ url: `/api/emails/${rec.x.email}${path}${url.search}` });
    expect(other.statusCode).toBe(401);
  });

  it("counts the same doors for a restricted Editor as for an Admin, whoever's turfs the doors are in", async () => {
    const input = { doors_per_turf: 5 };
    const full = await CanvassingRouter.createCaller(ctx(admin)).previewCut(input);
    const own = await CanvassingRouter.createCaller(ctx(assigned)).previewCut(input);
    // Each cuts for their own campaign, so each leaves out the doors that campaign's turfs cover. The
    // doors of the workspace they start from are the same.
    expect(own.already_in_turf).toBe(doorsFor(assigned));
    expect(own.doors + own.already_in_turf).toBe(full.doors + full.already_in_turf);
  });

  // ── Names of other campaigns' records shown next to shared ones ───────────────────────────────
  describe("other campaigns' names", () => {
    interface Linked {
      list: string;
      listName: string;
      newsletterName: string;
      newsletterSubject: string;
      formName: string;
      periodName: string;
    }
    const linked = {} as Record<Side, Linked>;
    /** A team of the whole workspace, linked to one list of every campaign. */
    let team: string;
    const FILE_SIZE = 100;

    beforeAll(async () => {
      const audit = { createdby_id: admin.userId, updatedby_id: admin.userId };
      const link = (table: string, values: Record<string, unknown>): Promise<unknown> =>
        db
          .insertInto(table)
          .values({ tenant_id: tenantId, ...audit, ...values })
          .execute();
      team = await insert('teams', { ...audit, name: 'Shared team' });
      for (const side of SIDES) {
        const campaign_id = rec[side].campaign;
        const mark = (kind: string): string => `${kind}-${side}-${rand()}`;
        const names = {
          listName: mark('List'),
          newsletterName: mark('Newsletter'),
          newsletterSubject: mark('NewsletterSubject'),
          formName: mark('Form'),
          periodName: mark('Period'),
        };
        const list = await insert('lists', { ...audit, campaign_id, name: names.listName, object: 'people' });
        linked[side] = { ...names, list };
        await link('map_teams_lists', { team_id: team, list_id: list });
        await insert('donation_periods', {
          ...audit,
          campaign_id,
          name: names.periodName,
          start_date: '2026-01-01',
          limit_amount: 1000,
        });
      }
      for (const side of SIDES) {
        const campaign_id = rec[side].campaign;
        const { newsletterName, newsletterSubject, formName } = linked[side];
        const newsletter = await insert('newsletters', {
          ...audit,
          campaign_id,
          name: newsletterName,
          subject: newsletterSubject,
          status: 'sent',
        });
        const form = await insert('web_forms', { ...audit, campaign_id, name: formName, slug: `form-${rand()}` });
        // Every campaign's newsletter and form uses every campaign's list.
        for (const target of SIDES) {
          await link('map_newsletters_lists', { newsletter_id: newsletter, list_id: linked[target].list });
          await link('map_web_forms_lists', { web_form_id: form, list_id: linked[target].list });
        }
        await insert('files', {
          filename: `image-${side}.png`,
          storage_key: `restriction-${rand()}`,
          size_bytes: FILE_SIZE,
          entity_type: 'newsletter',
          entity_id: newsletter,
        });
      }
    }, 60_000);

    const linkedLists = async (): Promise<string[]> => {
      const rows = await db.selectFrom('map_teams_lists').select('list_id').where('team_id', '=', team).execute();
      return rows.map((r: { list_id: unknown }) => String(r.list_id)).sort();
    };
    const listsOf = (sides: Side[]): string[] => sides.map((s) => linked[s].list).sort();
    function expectNames(value: unknown, c: Caller, name: (l: Linked) => string): void {
      const text = JSON.stringify(value);
      for (const side of SIDES) {
        expect(text.includes(name(linked[side])), `${c.label} and ${side}`).toBe(c.sees.includes(side));
      }
    }
    /** A list this caller may open. */
    const ownList = (c: Caller): string => listsOf(c.sees)[0] ?? '';

    it.each(callers)('shows %s only their own', async (_label, who) => {
      const c = who();
      const hidden = SIDES.length - c.sees.length;

      expectNames(await DonationsRouter.createCaller(ctx(c)).getDonationPeriods(), c, (l) => l.periodName);

      const teams = TeamsRouter.createCaller(ctx(c));
      const detail = await teams.getById(team);
      expectNames(detail.lists, c, (l) => l.listName);
      expect([...detail.list_ids].sort()).toEqual(listsOf(c.sees));
      expect(detail.other_campaign_list_count).toBe(hidden);
      expectNames(await teams.getAssignedLists(team), c, (l) => l.listName);

      const lists = ListsRouter.createCaller(ctx(c));
      const used = await lists.getConsumers(ownList(c));
      expectNames(used, c, (l) => l.newsletterName);
      expectNames(used, c, (l) => l.formName);
      // The team belongs to the whole workspace, so it is named for everyone.
      expect(used.teams.map((t) => t.name)).toEqual(['Shared team']);
      expect(used.other_campaign_count).toBe(hidden * 2);
      expect(used.total).toBe(SIDES.length * 2 + 1);
      expectNames(await lists.getListStats(ownList(c)), c, (l) => l.newsletterName);

      const usage = await FilesRouter.createCaller(ctx(c)).getUsageSummary();
      expectNames(usage.largestFiles, c, (l) => l.newsletterSubject);
      const labels = usage.largestFiles.map((f) => f.attachedToLabel);
      expect(labels.filter((l) => l === 'a newsletter in another campaign')).toHaveLength(hidden);
      // Each campaign has this image and the one-byte email attachment.
      expect(usage.usedBytes).toBe((FILE_SIZE + 1) * SIDES.length);
    });

    it('says a list was last used in another campaign, without a name', async () => {
      // Nothing but campaign Y uses this list of campaign X.
      const audit = { createdby_id: admin.userId, updatedby_id: admin.userId };
      const list = await insert('lists', { ...audit, campaign_id: rec.x.campaign, name: 'Borrowed', object: 'people' });
      const name = `Borrower-${rand()}`;
      const newsletter = await insert('newsletters', { ...audit, campaign_id: rec.y.campaign, name });
      await db
        .insertInto('map_newsletters_lists')
        .values({ tenant_id: tenantId, ...audit, newsletter_id: newsletter, list_id: list })
        .execute();
      const lastUsed = async (c: Caller): Promise<unknown> => {
        const { rows } = await ListsRouter.createCaller(ctx(c)).getAllWithCounts({});
        return rows.find((r: Record<string, unknown>) => String(r['id']) === list)?.['last_used_in'];
      };
      expect(await lastUsed(admin)).toBe(name);
      expect(await lastUsed(assigned)).toBe('Another campaign');
    });

    it.each(callers.slice(1))("keeps other campaigns' lists on a team that %s saves", async (_label, who) => {
      const c = who();
      const teams = TeamsRouter.createCaller(ctx(c));
      const others = SIDES.filter((s) => !c.sees.includes(s));

      const cleared = await teams.update({ id: team, data: { name: 'Shared team', list_ids: [] } });
      expect(cleared.list_ids).toEqual([]);
      expect(cleared.other_campaign_list_count).toBe(others.length);
      expect(await linkedLists()).toEqual(listsOf(others));

      await teams.update({ id: team, data: { name: 'Shared team', list_ids: listsOf(c.sees) } });
      expect(await linkedLists()).toEqual(listsOf(SIDES));

      // They cannot add one either, on a saved team or a new one, and the refusal saves nothing.
      const foreign = { list_ids: [linked.y.list] };
      const refused = { code: 'NOT_FOUND' };
      await expect(teams.update({ id: team, data: { name: 'CHANGED', ...foreign } })).rejects.toMatchObject(refused);
      await expect(teams.add({ name: 'Refused team', ...foreign })).rejects.toMatchObject(refused);
      expect((await readRow('teams', team))?.['name']).toBe('Shared team');
      expect(await linkedLists()).toEqual(listsOf(SIDES));
    });

    it('lets an Admin remove the lists of any campaign from a team', async () => {
      const teams = TeamsRouter.createCaller(ctx(admin));
      await teams.update({ id: team, data: { name: 'Shared team', list_ids: [linked.x.list] } });
      expect(await linkedLists()).toEqual([linked.x.list]);
      await teams.update({ id: team, data: { name: 'Shared team', list_ids: listsOf(SIDES) } });
    });
  });

  // ── Changes to another campaign's records ────────────────────────────────────────────────────
  const restricted: [string, () => Caller][] = callers.slice(1);

  interface Write {
    label: string;
    table: string;
    id: (r: Records) => string;
    run: (c: Caller, r: Records) => Promise<unknown>;
  }
  const start_time = new Date(Date.now() + 86_400_000);
  const canvassing = (c: Caller) => CanvassingRouter.createCaller(ctx(c));
  const deliveries = (c: Caller) => DeliveriesRouter.createCaller(ctx(c));
  const events = (c: Caller) => EventsRouter.createCaller(ctx(c));
  const writes: Write[] = [
    {
      label: 'rename a turf',
      table: 'turfs',
      id: (r) => r.turf,
      run: (c, r) => canvassing(c).updateTurf({ id: r.turf, data: { name: 'CHANGED' } }),
    },
    { label: 'retire a turf', table: 'turfs', id: (r) => r.turf, run: (c, r) => canvassing(c).retire(r.turf) },
    {
      label: 'refresh a turf',
      table: 'turfs',
      id: (r) => r.turf,
      run: (c, r) => canvassing(c).refreshFromList(r.turf),
    },
    {
      label: 'assign a volunteer to a turf',
      table: 'turfs',
      id: (r) => r.turf,
      run: (c, r) => canvassing(c).assign({ turf_id: r.turf, volunteer_person_id: sharedPerson }),
    },
    {
      label: 'remove a canvasser',
      table: 'turf_assignments',
      id: (r) => r.assignment,
      run: (c, r) => canvassing(c).removeCanvasser({ turf_id: r.turf, volunteer_person_id: r.volunteer }),
    },
    {
      label: 'edit a delivery request',
      table: 'delivery_requests',
      id: (r) => r.request,
      run: (c, r) => deliveries(c).updateRequestNotes({ id: r.request, data: { notes: 'CHANGED' } }),
    },
    {
      label: 'approve a delivery request',
      table: 'delivery_requests',
      id: (r) => r.request,
      run: (c, r) => deliveries(c).setRequestStatus({ ids: [r.request], status: 'approved' }),
    },
    {
      label: 'decline a request that an outing carries',
      table: 'delivery_requests',
      id: (r) => r.carriedRequest,
      run: (c, r) => deliveries(c).setRequestStatus({ ids: [r.carriedRequest], status: 'declined' }),
    },
    {
      label: 'edit an event',
      table: 'events',
      id: (r) => r.event,
      run: (c, r) => events(c).update({ id: r.event, data: { name: 'CHANGED' } }),
    },
    { label: 'delete an event', table: 'events', id: (r) => r.event, run: (c, r) => events(c).delete(r.event) },
    {
      label: 'edit a ticket type',
      table: 'event_ticket_types',
      id: (r) => r.ticketType,
      run: (c, r) => events(c).updateTicketType({ id: r.ticketType, data: { name: 'CHANGED' } }),
    },
    {
      label: 'reorder ticket types',
      table: 'event_ticket_types',
      id: (r) => r.ticketType,
      run: (c, r) => events(c).reorderTicketTypes({ event_id: r.event, ordered_ids: [r.ticketType] }),
    },
    {
      label: 'delete a ticket type',
      table: 'event_ticket_types',
      id: (r) => r.ticketType,
      run: (c, r) => events(c).deleteTicketType(r.ticketType),
    },
    {
      label: 'check an attendee in',
      table: 'event_registrations',
      id: (r) => r.registration,
      run: (c, r) => events(c).checkIn(r.registration),
    },
    {
      label: 'edit a registration',
      table: 'event_registrations',
      id: (r) => r.registration,
      run: (c, r) => events(c).updateRegistration({ id: r.registration, data: { status: 'cancelled' } }),
    },
    {
      label: 'delete a registration',
      table: 'event_registrations',
      id: (r) => r.registration,
      run: (c, r) => events(c).deleteRegistration(r.registration),
    },
  ];

  describe.each(restricted)("changes to another campaign's records as %s", (_label, who) => {
    it.each(writes.map((w) => [w.label, w] as const))('refuses to %s, and changes nothing', async (_l, w) => {
      const c = who();
      const other = rec.y;
      const before = await readRow(w.table, w.id(other));
      expect(before).toBeTruthy();

      await expect(w.run(c, other)).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(await readRow(w.table, w.id(other))).toEqual(before);
      // The volunteer's link and the outing's hold on its request are the side effects to protect.
      expect((await readRow('turf_assignments', other.assignment))?.['status']).toBe('active');
      expect(String((await readRow('delivery_requests', other.carriedRequest))?.['turf_id'])).toBe(other.turf);
      const links = await db
        .selectFrom('turf_assignments')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('turf_id', '=', other.turf)
        .execute();
      expect(links).toHaveLength(1);
    });

    it("refuses to add a ticket type or an attendee to another campaign's event", async () => {
      const c = who();
      const event_id = rec.y.event;
      await expect(events(c).addTicketType({ event_id, name: 'New', price_cents: 0 })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(events(c).addRegistration({ event_id, person_id: rec.y.volunteer })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(await events(admin).getTicketTypesForEvent(event_id)).toHaveLength(1);
      expect(await events(admin).getRegistrationsForEvent(event_id)).toHaveLength(1);
    });

    it("refuses a whole status change that includes one request of another campaign's", async () => {
      const c = who();
      const [side] = c.sees;
      if (!side) throw new Error('caller has no campaign');
      const own = rec[side].request;
      await expect(
        deliveries(c).setRequestStatus({ ids: [own, rec.y.request], status: 'declined' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect((await readRow('delivery_requests', own))?.['status']).toBe('new');
    });

    it("refuses to cancel another campaign's monthly gift", async () => {
      const pledge = await insert('donation_pledges', {
        campaign_id: rec.y.campaign,
        person_id: sharedPerson,
        monthly_amount: 1000,
        status: 'active',
        createdby_id: admin.userId,
        updatedby_id: admin.userId,
      });
      const donations = DonationsRouter.createCaller(ctx(who()));
      await expect(donations.cancelPledge({ pledgeId: pledge })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect((await readRow('donation_pledges', pledge))?.['status']).toBe('active');
    });

    // S1:SCOPE-5
    it("shows a donor's remaining contribution room only for their own campaign", async () => {
      const donations = DonationsRouter.createCaller(ctx(who()));
      await expect(
        donations.getDonationStats({ personId: sharedPerson, campaign_id: rec.y.campaign }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await donations.getDonationStats({ personId: sharedPerson })).remainingAmount).toBeGreaterThan(0);
    });

    it("refuses to change another campaign's mail", async () => {
      const c = who();
      const mail = EmailsRouter.createCaller(ctx(c));
      await expect(mail.setStatus({ id: rec.y.email, status: 'closed' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(mail.setStatusMany({ ids: [rec.y.email], status: 'closed' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(mail.assignMany({ ids: [rec.y.email], user_id: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await readRow('emails', rec.y.email))?.['status']).toBe('open');
    });

    // Emails and drafts are numbered separately, so a draft can carry the id of any email.
    it('checks the draft itself, not an email with the same number', async () => {
      const c = who();
      const [side] = c.sees;
      if (!side) throw new Error('caller has no campaign');
      const mail = EmailsRouter.createCaller(ctx(c));
      const audit = { createdby_id: c.userId, updatedby_id: c.userId };
      /** A draft of one campaign and an email of another with the same id. */
      const sameNumber = async (draftOf: Side, emailOf: Side): Promise<string> => {
        const id = rand();
        await insert('emails', {
          ...audit,
          id,
          campaign_id: rec[emailOf].campaign,
          folder_id: '11',
          status: 'open',
          from_email: 'shared-person@example.com',
          to_email: 'campaign@example.com',
          subject: 'Same number',
        });
        return insert('email_drafts', {
          ...audit,
          id,
          campaign_id: rec[draftOf].campaign,
          user_id: c.userId,
          to_list: JSON.stringify([]),
          subject: 'Before',
        });
      };
      const campaignId = rec[side].campaign;

      const own = await sameNumber(side, 'y');
      await expect(mail.getDraft(own)).resolves.toMatchObject({ subject: 'Before' });
      await mail.saveDraft({ campaignId, id: own, subject: 'After' });
      expect((await readRow('email_drafts', own))?.['subject']).toBe('After');
      await mail.deleteDraft({ id: own });
      expect(await readRow('email_drafts', own)).toBeUndefined();

      const foreign = await sameNumber('y', side);
      const refused = { code: 'FORBIDDEN' };
      await expect(mail.getDraft(foreign)).rejects.toMatchObject(refused);
      await expect(mail.saveDraft({ campaignId, id: foreign, subject: 'After' })).rejects.toMatchObject(refused);
      await expect(mail.deleteDraft({ id: foreign })).rejects.toMatchObject(refused);
      expect((await readRow('email_drafts', foreign))?.['subject']).toBe('Before');
    });

    it('puts what they create in their own campaign', async () => {
      const c = who();
      const [side] = c.sees;
      if (!side) throw new Error('caller has no campaign');
      const event = await events(c).add({
        name: `Created ${rand()}`,
        start_time,
        end_time: new Date(start_time.getTime() + 3_600_000),
        slug: `created-${rand()}`,
      });
      expect(String((await readRow('events', String(event.id)))?.['campaign_id'])).toBe(rec[side].campaign);
      await events(admin).delete(String(event.id));
    });
  });

  describe('changes that are allowed', () => {
    it('lets an Editor save a list and filter people by a tag whose name contains "campaign"', async () => {
      const rule = { kind: 'rule' as const, id: 'r1', field: 'tags', op: 'contains', value: 'Campaign volunteer' };
      const inner = { kind: 'group' as const, id: 'g2', conjunction: 'OR' as const, rules: [rule] };
      const rules = { kind: 'group' as const, id: 'g1', conjunction: 'AND' as const, rules: [inner] };
      const newList = (is_dynamic: boolean) => ({
        campaign_id: rec.x.campaign,
        name: `Campaign volunteers ${rand()}`,
        description: null,
        object: 'people' as const,
        is_dynamic,
        definition: { filterModel: { tags_expression: rules }, advancedFilterModel: rules },
      });
      const lists = ListsRouter.createCaller(ctx(assigned));
      for (const is_dynamic of [true, false]) await expect(lists.add(newList(is_dynamic))).resolves.toBeTruthy();
      await expect(
        PersonsRouter.createCaller(ctx(assigned)).getAllWithAddress({
          startRow: 0,
          endRow: 10,
          advancedFilterModel: rules,
        }),
      ).resolves.toMatchObject({ count: 0 });
    });

    it('lets an assigned Editor change their own campaign', async () => {
      await canvassing(assigned).updateTurf({ id: rec.x.turf, data: { name: 'Renamed by editor' } });
      expect((await readRow('turfs', rec.x.turf))?.['name']).toBe('Renamed by editor');
      await events(assigned).update({ id: rec.x.event, data: { name: 'Event renamed by editor' } });
      expect((await readRow('events', rec.x.event))?.['name']).toBe('Event renamed by editor');
      await deliveries(assigned).setRequestStatus({ ids: [rec.x.request], status: 'approved' });
      expect((await readRow('delivery_requests', rec.x.request))?.['status']).toBe('approved');
      await canvassing(assigned).removeCanvasser({ turf_id: rec.x.turf, volunteer_person_id: rec.x.volunteer });
      expect((await readRow('turf_assignments', rec.x.assignment))?.['status']).toBe('revoked');
    });

    it('lets an Admin change any campaign', async () => {
      for (const side of SIDES) {
        await canvassing(admin).updateTurf({ id: rec[side].turf, data: { name: `Admin ${side}` } });
        expect((await readRow('turfs', rec[side].turf))?.['name']).toBe(`Admin ${side}`);
      }
      await canvassing(admin).retire(rec.y.turf);
      expect((await readRow('turfs', rec.y.turf))?.['status']).toBe('retired');
      expect((await readRow('turf_assignments', rec.y.assignment))?.['status']).toBe('revoked');
    });
  });

  // Drafts belong to the person writing them, and a comment to the person who wrote it — inside a
  // campaign as well as across campaigns. Both callers here can open the office campaign.
  describe("another person's drafts and comments in the same campaign", () => {
    const mail = (c: Caller) => EmailsRouter.createCaller(ctx(c));
    const draftOf = (c: Caller, subject: string): Promise<string> =>
      insert('email_drafts', {
        campaign_id: rec.office.campaign,
        user_id: c.userId,
        to_list: JSON.stringify([]),
        subject,
        createdby_id: c.userId,
        updatedby_id: c.userId,
      });
    const commentBy = (c: Caller): Promise<string> =>
      insert('email_comments', {
        email_id: rec.office.email,
        author_id: c.userId,
        comment: `Comment by ${c.label}`,
        createdby_id: c.userId,
        updatedby_id: c.userId,
      });
    const notFound = { code: 'NOT_FOUND' };

    it("cannot read, change or delete someone else's draft", async () => {
      const draft = await draftOf(admin, 'Admin draft');
      const editor = mail(unassigned);

      await expect(editor.getDraft(draft)).rejects.toMatchObject(notFound);
      await expect(
        editor.saveDraft({ campaignId: rec.office.campaign, id: draft, subject: 'Taken' }),
      ).rejects.toMatchObject(notFound);
      await expect(editor.deleteDraft({ id: draft })).rejects.toMatchObject(notFound);
      // The email reads used to fall back to any draft with the requested id.
      await expect(editor.getEmailBody(draft)).rejects.toMatchObject(notFound);

      const row = await readRow('email_drafts', draft);
      expect(row?.['subject']).toBe('Admin draft');
      expect(String(row?.['user_id'])).toBe(admin.userId);
    });

    it('saving your own draft keeps its owner and campaign', async () => {
      const draft = await draftOf(admin, 'Before');
      await mail(admin).saveDraft({ campaignId: rec.x.campaign, id: draft, subject: 'After' });

      const row = await readRow('email_drafts', draft);
      expect(row?.['subject']).toBe('After');
      expect(String(row?.['user_id'])).toBe(admin.userId);
      expect(String(row?.['campaign_id'])).toBe(rec.office.campaign);
    });

    it("lets an Editor delete only their own comments, and an Admin delete anyone's", async () => {
      const adminComment = await commentBy(admin);
      await expect(
        mail(unassigned).deleteComment({ email_id: rec.office.email, comment_id: adminComment }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await readRow('email_comments', adminComment)).toBeDefined();

      const editorComment = await commentBy(unassigned);
      await mail(unassigned).deleteComment({ email_id: rec.office.email, comment_id: editorComment });
      expect(await readRow('email_comments', editorComment)).toBeUndefined();

      const anotherEditorComment = await commentBy(unassigned);
      await mail(admin).deleteComment({ email_id: rec.office.email, comment_id: anotherEditorComment });
      expect(await readRow('email_comments', anotherEditorComment)).toBeUndefined();
    });
  });
});
