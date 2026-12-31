import { sql } from 'kysely';

import { BaseRepository } from '../base.repo';
import { hashToken } from '../token-hash';

/**
 * A workspace with one record of every kind that belongs to a campaign, for specs that check what
 * somebody limited to one campaign can reach. Every id has 15 digits and is random, so an id in one table
 * is never also an id in another, and the text of each record names its campaign.
 */
const db = BaseRepository.dbInstance;
export const uid = (): string => String(100_000_000_000_000 + Math.floor(Math.random() * 800_000_000_000_000));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const INBOX = '11';
const LOCATED = { street_num: '1', city: 'Testville', lat: 43.65, lng: -79.38, geocoding_status: 'success' };
const EVENT_START = new Date('2036-05-01T10:00:00Z');
const EVENT_END = new Date(EVENT_START.getTime() + HOUR);

export interface Caller {
  id: string;
  session: string;
}

/** People, households and the other records that every campaign of the workspace works with. */
export interface SharedRecords {
  company: string;
  household: string;
  otherPerson: string;
  person: string;
  personEmail: string;
  tag: string;
  task: string;
  team: string;
  volunteerEvent: string;
  workflow: string;
}

export interface CampaignRecords {
  assignment: string;
  campaign: string;
  comment: string;
  donation: string;
  donationPage: string;
  draft: string;
  draftForm: string;
  draftNewsletter: string;
  email: string;
  event: string;
  file: string;
  form: string;
  householdList: string;
  joinCode: string;
  list: string;
  newsletter: string;
  pledge: string;
  registration: string;
  request: string;
  ticket: string;
  turf: string;
}

export interface CampaignWorkspace {
  admin: Caller;
  shared: SharedRecords;
  tenantId: string;
}

type Row = Record<string, unknown>;

async function insert(table: string, values: Row): Promise<string> {
  const columns = Object.keys(values);
  // OVERRIDING, because some tables refuse an id that is given.
  const result = await sql<{ id?: unknown }>`
    INSERT INTO ${sql.table(table)} (${sql.join(columns.map((c) => sql.ref(c)))}) OVERRIDING SYSTEM VALUE
    VALUES (${sql.join(columns.map((c) => values[c]))}) RETURNING *`.execute(db);
  return String(result.rows[0]?.id ?? '');
}

/** Inserts for one workspace. `add` gives the row an id, `link` is for tables without one or with their own. */
function writer(tenantId: string, by: string) {
  const audit = { tenant_id: tenantId, createdby_id: by, updatedby_id: by };
  return {
    add: (table: string, values: Row) => insert(table, { id: uid(), ...audit, ...values }),
    link: (table: string, values: Row) => insert(table, { ...audit, ...values }),
    /** For tables that do not record who wrote the row. */
    plain: (table: string, values: Row, id: Row = { id: uid() }) =>
      insert(table, { ...id, tenant_id: tenantId, ...values }),
  };
}

export async function addCaller(tenantId: string, role: string, campaign: string | null): Promise<Caller> {
  const id = uid();
  const session = `campaign-workspace-${id}`;
  await insert('authusers', {
    id,
    tenant_id: tenantId,
    email: `campaign-workspace-${id}@example.com`,
    password: 'password',
    first_name: role,
    verified: true,
    role,
    campaign_id: campaign,
    createdby_id: id,
    updatedby_id: id,
  });
  await insert('sessions', {
    id: uid(),
    tenant_id: tenantId,
    session_id: hashToken(session),
    user_id: id,
    ip_address: '127.0.0.1',
    status: 'active',
    expires_at: new Date(Date.now() + DAY),
  });
  return { id, session };
}

export interface Campaign {
  id: string;
  /** A household can have one open request, so each campaign gets a household of its own for it. */
  signHousehold: string;
}

export async function addCampaign(
  w: Pick<CampaignWorkspace, 'admin' | 'tenantId'>,
  kind = 'election',
): Promise<Campaign> {
  const { add } = writer(w.tenantId, w.admin.id);
  return {
    id: await add('campaigns', { admin_id: w.admin.id, name: `Campaign ${uid()}`, kind }),
    signHousehold: await add('households', { ...LOCATED, street1: 'Sign Street' }),
  };
}

export async function createCampaignWorkspace(): Promise<CampaignWorkspace> {
  const tenantId = uid();
  await insert('tenants', {
    id: tenantId,
    name: 'Campaign workspace',
    subscription_plan: 'movement',
    campaign_addon_status: 'active',
  });
  const admin = await addCaller(tenantId, 'owner', null);
  await db.updateTable('tenants').set({ admin_id: admin.id }).where('id', '=', tenantId).execute();
  await addCampaign({ admin, tenantId }, 'office');

  const { add } = writer(tenantId, admin.id);
  const household = await add('households', { ...LOCATED, street1: 'Main Street' });
  const company = await add('companies', { name: 'Shared company' });
  const person = (first_name: string) =>
    add('persons', {
      household_id: household,
      company_id: company,
      first_name,
      email: `${first_name.toLowerCase()}@example.com`,
      volunteer_status: 'active',
    });
  const donor = await person('Pat');
  await add('companion_volunteers', { person_id: donor, status: 'approved' });
  const shared: SharedRecords = {
    company,
    household,
    otherPerson: await person('Sam'),
    person: donor,
    personEmail: 'pat@example.com',
    tag: await add('tags', { name: 'shared tag' }),
    task: await add('tasks', { name: 'Shared task', person_id: donor }),
    team: await add('teams', { name: 'Shared team' }),
    volunteerEvent: await add('volunteer_events', {
      name: 'Phone bank',
      slug: `workspace-${uid()}`,
      start_time: EVENT_START,
      end_time: EVENT_END,
    }),
    workflow: await add('workflows', { name: 'Shared automation', trigger_type: 'manual' }),
  };
  return { admin, shared, tenantId };
}

/** Each visit is later than the one before, also in a spec that stops the clock, so "the last visit" is one visit. */
let visits = 0;

/** One of every kind of record that belongs to a campaign, all about the shared person. */
export async function fillCampaign(w: CampaignWorkspace, to: Campaign): Promise<CampaignRecords> {
  const campaign = to.id;
  const { add, link, plain } = writer(w.tenantId, w.admin.id);
  const { household, person, personEmail, team } = w.shared;
  const mark = (kind: string): string => `${kind} of ${campaign}`;
  const own = { campaign_id: campaign };

  const list = await add('lists', { ...own, name: mark('People'), object: 'people' });
  await link('map_lists_persons', { list_id: list, person_id: person });
  await link('map_teams_lists', { list_id: list, team_id: team });
  const householdList = await add('lists', { ...own, name: mark('Streets'), object: 'households' });
  await link('map_lists_households', { list_id: householdList, household_id: household });

  const letter = { ...own, subject: mark('Subject'), html_content: '<p>Text</p>' };
  const draftNewsletter = await add('newsletters', { ...letter, name: mark('Draft newsletter'), status: 'draft' });
  await link('map_newsletters_lists', { newsletter_id: draftNewsletter, list_id: list });
  const newsletter = await add('newsletters', {
    ...letter,
    name: mark('Newsletter'),
    status: 'sent',
    send_date: new Date(Date.now() - 2 * DAY),
    total_recipients: 1,
    delivered_count: 1,
  });
  await plain('newsletter_recipients', { newsletter_id: newsletter, email: personEmail }, {});
  for (const event_type of ['delivered', 'open', 'click']) {
    await plain('newsletter_events', {
      newsletter_id: newsletter,
      email: personEmail,
      event_type,
      sg_event_id: uid(),
      url: event_type === 'click' ? `https://example.com/${campaign}` : null,
      timestamp: new Date(Date.now() - DAY),
    });
  }

  const webForm = (form_type: string, status: string) =>
    link('web_forms', { ...own, name: mark(form_type), slug: uid(), status, form_type });
  const form = await webForm('standard', 'published');
  await plain('form_submissions', { form_id: form, person_id: person, answers: { note: mark('Answer') } }, {});
  const donationPage = await webForm('donation', 'published');
  const draftForm = await webForm('standard', 'draft');

  await add('donation_periods', { ...own, name: mark('Period'), start_date: '2020-01-01', limit_amount: 500_000 });
  const pledge = await add('donation_pledges', { ...own, person_id: person, monthly_amount: 1100 });
  const donation = await plain('donations', {
    ...own,
    person_id: person,
    amount: 2200,
    status: 'succeeded',
    method: 'cash',
    first_name: mark('Donor'),
  });

  const event = await add('events', {
    ...own,
    name: mark('Event'),
    slug: uid(),
    start_time: EVENT_START,
    end_time: EVENT_END,
  });
  const ticket = await add('event_ticket_types', { event_id: event, name: mark('Ticket') });
  const registration = await add('event_registrations', {
    event_id: event,
    ticket_type_id: ticket,
    person_id: person,
    status: 'attended',
    notes: mark('Attendee'),
  });

  const turf = await add('turfs', { ...own, name: mark('Turf'), status: 'active' });
  await link('turf_households', { turf_id: turf, household_id: household });
  const volunteer = { turf_id: turf, volunteer_person_id: person };
  const assignment = await add('turf_assignments', { ...volunteer, team_id: team, token_hash: uid() });
  const shift = { ...own, ...volunteer, canvasser_name: mark('Canvasser'), ended_at: new Date() };
  await plain('canvass_shifts', shift);
  await add('turf_knocks', {
    turf_id: turf,
    household_id: household,
    person_id: person,
    outcome: 'no_answer',
    canvasser_name: mark('Canvasser'),
    notes: mark('Knock'),
    knocked_at: new Date(Date.now() - HOUR + (visits += 1) * 1000),
  });

  const request = await add('delivery_requests', {
    ...own,
    household_id: to.signHousehold,
    person_id: person,
    status: 'approved',
    notes: mark('Request'),
  });
  // A second kind of request, still waiting for a decision.
  await add('delivery_requests', { ...own, household_id: to.signHousehold, purpose: 'flyer', status: 'new' });

  const email = await add('emails', {
    ...own,
    folder_id: INBOX,
    status: 'open',
    from_email: personEmail,
    to_email: 'inbox@example.com',
    subject: mark('Mail'),
    created_at: new Date(Date.now() - 30 * DAY),
  });
  await add('email_bodies', { email_id: email, body_html: mark('Body'), body_text: mark('Body') });
  await add('email_headers', { email_id: email, headers_json: { from: mark('Header') } });
  await add('email_recipients', { email_id: email, kind: 'to', email: `${campaign}@example.com` });
  const comment = await add('email_comments', { email_id: email, author_id: w.admin.id, comment: mark('Comment') });
  const attached = { entity_type: 'email', entity_id: email };
  const file = await plain('files', { ...attached, filename: mark('File'), storage_key: uid(), size_bytes: 1 });
  await add('email_attachments', {
    email_id: email,
    filename: mark('Attachment'),
    content_type: 'text/plain',
    size_bytes: 1,
    file_id: file,
  });
  const draft = await add('email_drafts', { ...own, user_id: w.admin.id, subject: mark('Draft') });

  const facts = { ...own, person_id: person };
  await add('campaign_person_facts', { ...facts, support_level: 'strong', voting_status: 'will_vote' });
  await add('campaign_subscriptions', { ...facts, email: personEmail });
  const joinCode = await add('campaign_join_codes', { ...own, code: uid(), label: mark('Join code') });

  const history = { delivery_request: request, donations: donation, email, events: event };
  for (const [entity, entity_id] of Object.entries({
    ...history,
    lists: list,
    newsletters: newsletter,
    turf,
    web_forms: form,
  })) {
    await add('user_activity', {
      user_id: w.admin.id,
      activity: 'update',
      entity,
      entity_id,
      metadata: { name: mark(entity) },
    });
  }

  return {
    assignment,
    campaign,
    comment,
    donation,
    donationPage,
    draft,
    draftForm,
    draftNewsletter,
    email,
    event,
    file,
    form,
    householdList,
    joinCode,
    list,
    newsletter,
    pledge,
    registration,
    request,
    ticket,
    turf,
  };
}

/** Every table with a `tenant_id`: the ones a workspace can have rows in. */
async function workspaceTables(): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    SELECT c.table_name AS name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
    ORDER BY 1`.execute(db);
  return rows.map((row) => row.name);
}

/** Every row of the workspace, in any table, that names one of these records. */
export async function rowsAbout(tenantId: string, records: CampaignRecords): Promise<string[]> {
  const ids = Object.values(records);
  const { rows } = await sql<{ row: string }>`${sql.join(
    (await workspaceTables()).map(
      (name) => sql`
        SELECT ${name} || ' ' || row_to_json(r)::text AS row FROM ${sql.table(name)} r WHERE r.tenant_id = ${tenantId}`,
    ),
    sql` UNION ALL `,
  )}`.execute(db);
  return rows
    .map(({ row }) => row)
    .filter((row) => ids.some((id) => row.includes(id)))
    .sort();
}

/** Deletes a workspace with every row that belongs to it. */
export async function deleteWorkspace(tenantId: string): Promise<void> {
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  // Tables refer to each other, so a delete that another table still blocks is tried again after the rest.
  let left = await workspaceTables();
  while (left.length > 0) {
    const blocked: string[] = [];
    let failure: unknown;
    for (const name of left) {
      try {
        await sql`DELETE FROM ${sql.table(name)} WHERE tenant_id = ${tenantId}`.execute(db);
      } catch (err) {
        failure = err;
        blocked.push(name);
      }
    }
    if (blocked.length === left.length) throw failure;
    left = blocked;
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}
