import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { adminOrOwnerProcedure, authProcedure, ownerProcedure } from '../../trpc';
import { trpcRouter } from '../modules/trpc';
import { forgetNewestHit } from './rate-limiter';
import { StorageService } from './storage.service';
import {
  addCaller,
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  fillCampaign,
  rowsAbout,
  uid,
  type Caller,
  type CampaignRecords,
  type CampaignWorkspace,
  type SharedRecords,
} from './test-utils/campaign-workspace';
import { sampleInputs } from './test-utils/procedure-inputs';

/**
 * One campaign's records stay closed to people who work in another campaign (§15), checked over EVERY
 * procedure that any signed-in user may call.
 *
 * modules/trpc.authz-matrix.spec.ts proves the gates in front of the procedures. Most limits to one
 * campaign are inside them, one by one, so a new or changed procedure can miss its own. Here an Editor
 * who works in campaign X calls each procedure with the ids of campaign Y's records:
 *  - a query answers the same as for ids that do not exist, and its lists and totals do not change when
 *    campaign Y gets records;
 *  - no mutation changes a row that names one of campaign Y's records.
 *
 * The inputs are built from each procedure's own Zod schema, so a new procedure is called without
 * anybody listing it. REACHED_QUERIES and REFUSED_MUTATIONS are the controls: the same calls by an Admin
 * must get through, which shows that the inputs are valid and name a real record.
 */

type Subject = keyof CampaignRecords | keyof SharedRecords | 'user';

/** The record that `id`, `ids` or an input without a name stands for, per procedure or per router. */
const MAIN: Readonly<Record<string, Subject>> = {
  campaigns: 'person',
  canvassing: 'turf',
  companies: 'company',
  connections: 'person',
  deliveries: 'request',
  donations: 'person',
  'donations.getDonation': 'donation',
  emails: 'email',
  'emails.deleteDraft': 'draft',
  'emails.getDraft': 'draft',
  'emails.saveDraft': 'draft',
  events: 'event',
  'events.checkIn': 'registration',
  'events.checkInOverCapacity': 'registration',
  'events.deleteRegistration': 'registration',
  'events.deleteTicketType': 'ticket',
  'events.getHistoryForPerson': 'person',
  'events.getStatsForPerson': 'person',
  'events.updateRegistration': 'registration',
  'events.updateTicketType': 'ticket',
  files: 'file',
  households: 'household',
  joinCodes: 'joinCode',
  lists: 'list',
  'lists.getMembersHouseholds': 'householdList',
  newsletters: 'newsletter',
  'newsletters.send': 'draftNewsletter',
  'newsletters.update': 'draftNewsletter',
  persons: 'person',
  'persons.countByCompanyId': 'company',
  'persons.getByCompanyId': 'company',
  'persons.getByHouseholdId': 'household',
  'persons.getIdsInHouseholds': 'household',
  tags: 'tag',
  tasks: 'task',
  teams: 'team',
  'teams.getForVolunteer': 'person',
  userProfiles: 'user',
  users: 'user',
  volunteer: 'volunteerEvent',
  'volunteer.getHistoryForPerson': 'person',
  'volunteer.getVolunteerStats': 'person',
  webForms: 'form',
  'webForms.deleteDraft': 'draftForm',
  workflows: 'workflow',
};

/** What an id field with a name of its own stands for. */
const FIELDS: Readonly<Record<string, Subject>> = {
  assigned_to: 'user',
  author_id: 'user',
  comment_id: 'comment',
  company_id: 'company',
  email_id: 'email',
  emailId: 'email',
  event_id: 'event',
  fileId: 'file',
  household_id: 'household',
  householdId: 'household',
  list_id: 'list',
  list_ids: 'list',
  member_ids: 'otherPerson',
  newsletterId: 'newsletter',
  ordered_ids: 'ticket',
  person_id: 'person',
  personId: 'person',
  pledgeId: 'pledge',
  source_id: 'person',
  target_id: 'otherPerson',
  target_lists: 'list',
  task_id: 'task',
  team_captain_id: 'person',
  team_id: 'team',
  team_lead_user_id: 'user',
  ticket_type_id: 'ticket',
  to_person_id: 'otherPerson',
  turf_id: 'turf',
  user_id: 'user',
  volunteer_person_id: 'person',
  workflowId: 'workflow',
};
const INBOX_FOLDER = '11';

/** Inputs that the names of the fields cannot give. */
const EXTRA_INPUTS: Readonly<Record<string, (y: CampaignRecords, shared: SharedRecords) => unknown[]>> = {
  'activity.getActivities': historyOf,
  'activity.logInteraction': (y) => historyOf(y).map((record) => ({ ...record, type: 'note', note: 'Sweep' })),
  'canvassing.previewCut': () => [{ doors_per_turf: 5, mode: 'delivery' }],
  'events.addRegistration': (y, shared) => [{ event_id: y.event, person_id: shared.otherPerson }],
  // An automatic save of the name alone reads nothing first.
  'newsletters.update': (y) => [{ id: y.draftNewsletter, data: { name: 'Sweep' }, autosave: true }],
};
function historyOf(y: CampaignRecords): { entity: string; entityId: string }[] {
  return [
    { entity: 'delivery_request', entityId: y.request },
    { entity: 'donations', entityId: y.donation },
    { entity: 'email', entityId: y.email },
    { entity: 'events', entityId: y.event },
    { entity: 'lists', entityId: y.list },
    { entity: 'newsletters', entityId: y.newsletter },
    { entity: 'turf', entityId: y.turf },
    { entity: 'web_forms', entityId: y.form },
  ];
}

/** Queries that show an Admin something about campaign Y here. */
const REACHED_QUERIES: readonly string[] = [
  'activity.getActivities',
  'campaigns.getPersonFacts',
  'campaigns.getPersonSubscriptions',
  'canvassing.getAssignableVolunteers',
  'canvassing.getCanvassers',
  'canvassing.getCompanionSettings',
  'canvassing.getCoverage',
  'canvassing.getFieldReport',
  'canvassing.getFieldSummary',
  'canvassing.getInFieldToday',
  'canvassing.getTurfDetail',
  'canvassing.getTurfs',
  'canvassing.previewCut',
  'dashboard.getStats',
  'deliveries.getAllRequests',
  'deliveries.getReadyCount',
  'deliveries.getRequestCounts',
  'donations.getAll',
  'donations.getDonation',
  'donations.getDonationPeriods',
  'donations.getDonationStats',
  'donations.getLedgerSummary',
  'donations.getPersonDonationHistory',
  'donations.getPersonPledges',
  'donations.listPledges',
  'emails.getActivities',
  'emails.getAllAttachments',
  'emails.getAttachmentsByEmailId',
  'emails.getDraft',
  'emails.getEmailBody',
  'emails.getEmailHeader',
  'emails.getEmailWithHeaders',
  'emails.getEmails',
  'emails.hasAttachment',
  'emails.hasAttachmentByEmailIds',
  'events.getAll',
  'events.getById',
  'events.getHistoryForPerson',
  'events.getRegistrationsForEvent',
  'events.getStatsForPerson',
  'events.getTicketTypesForEvent',
  'files.getAll',
  'households.getLastCanvass',
  'joinCodes.getForCampaign',
  'joinCodes.qr',
  'lists.getAll',
  'lists.getAllWithCounts',
  'lists.getById',
  'lists.getConsumers',
  'lists.getListStats',
  'lists.getMemberCount',
  'lists.getMembersHouseholds',
  'lists.getMembersPersons',
  'newsletters.getAll',
  'newsletters.getAllWithCounts',
  'newsletters.getById',
  'newsletters.getReport',
  'persons.getActivity',
  'teams.getAssignedLists',
  'webForms.getAllWithCounts',
  'webForms.getById',
  'webForms.getForEdit',
  'webForms.getSubmissionsCount',
  'webForms.list',
  'webForms.submissions',
];
/** Mutations that name one of campaign Y's records here: refused to the Editor, but not to an Admin. */
const REFUSED_MUTATIONS: readonly string[] = [
  'activity.logInteraction',
  'canvassing.addTurf',
  'canvassing.assign',
  'canvassing.cutTurfs',
  'canvassing.refreshFromList',
  'canvassing.removeCanvasser',
  'canvassing.retire',
  'canvassing.updateTurf',
  'deliveries.addRequestsFromList',
  'deliveries.setRequestStatus',
  'deliveries.updateRequestNotes',
  'donations.cancelPledge',
  'emails.addComment',
  'emails.assign',
  'emails.assignMany',
  'emails.delete',
  'emails.deleteComment',
  'emails.deleteDraft',
  'emails.deleteMany',
  'emails.moveToFolder',
  'emails.restoreFromTrash',
  'emails.saveDraft',
  'emails.setAlwaysShowImages',
  'emails.setEmailReadStatus',
  'emails.setFavourite',
  'emails.setStatus',
  'emails.setStatusMany',
  'events.addRegistration',
  'events.addTicketType',
  'events.checkIn',
  'events.checkInOverCapacity',
  'events.delete',
  'events.deleteRegistration',
  'events.deleteTicketType',
  'events.reorderTicketTypes',
  'events.update',
  'events.updateRegistration',
  'events.updateTicketType',
  'joinCodes.create',
  'lists.addMembers',
  'lists.delete',
  'lists.deleteMany',
  'lists.refresh',
  'lists.removeMembers',
  'lists.update',
  'newsletters.addImage',
  'newsletters.cancelSchedule',
  'newsletters.createClickersList',
  'newsletters.delete',
  'newsletters.deleteMany',
  'newsletters.duplicate',
  'newsletters.resendToNonOpeners',
  'newsletters.send',
  'newsletters.update',
  'teams.add',
  'teams.update',
  'webForms.archive',
  'webForms.delete',
  'webForms.deleteDraft',
  'webForms.publish',
  'webForms.restore',
  'webForms.unpublish',
  'webForms.update',
  'webForms.updateLive',
];

/**
 * Not compared: storage used, table totals, the pending refresh, upload links with a random part, and the number of lists
 * that other campaigns have on a team (campaign-restriction.spec.ts).
 */
const NOT_COMPARED: readonly string[] = [
  'dashboard.getSnapshotStatus',
  'files.getUploadUrl',
  'files.getUsageSummary',
  'imports.getUploadUrl',
  'lists.count',
  'newsletters.count',
  'teams.getById',
];

/**
 * Not called: people, households and teams are shared, so an Editor may delete or merge them, and that
 * takes along what every campaign recorded about them.
 */
const CHANGES_SHARED_RECORDS: readonly string[] = [
  'households.delete',
  'households.deleteMany',
  'households.mergeHouseholds',
  'persons.delete',
  'persons.deleteMany',
  'persons.mergePersons',
  'persons.moveEntireHousehold',
  'persons.removeHousehold',
  'teams.delete',
];

// ── The router ────────────────────────────────────────────────────────────────────────────────

interface Procedure {
  _def: { inputs: unknown[]; middlewares: unknown[]; type: string };
}
const PROCEDURES = (trpcRouter as unknown as { _def: { procedures: Record<string, Procedure> } })._def.procedures;

const gateOf = (procedure: unknown): string => String((procedure as Procedure)._def.middlewares.at(-1));
const ADMIN_GATES = [gateOf(adminOrOwnerProcedure), gateOf(ownerProcedure(''))];

/** The procedures open to any signed-in user, without the ones about the caller's own account. */
function signedInProcedures(type: 'mutation' | 'query'): string[] {
  return Object.entries(PROCEDURES)
    .filter(([path, { _def }]) => {
      const gates = _def.middlewares.map(String);
      return (
        _def.type === type &&
        gates.includes(gateOf(authProcedure)) &&
        !ADMIN_GATES.some((gate) => gates.includes(gate)) &&
        !/^(auth|authusers)\./.test(path)
      );
    })
    .map(([path]) => path)
    .sort();
}

// ── Calls ─────────────────────────────────────────────────────────────────────────────────────

interface Outcome {
  refused?: string;
  value?: string;
}

let w: CampaignWorkspace;
let editor: Caller;
let x: CampaignRecords;

/** Row order is not compared: a list that names no order gives none. */
function withoutOrder(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(withoutOrder).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withoutOrder(child)]));
}

async function call(path: string, caller: Caller, input: unknown): Promise<Outcome> {
  const auth = { tenant_id: w.tenantId, user_id: caller.id, session_id: caller.session };
  let target: unknown = trpcRouter.createCaller({ auth } as any);
  for (const part of path.split('.')) target = (target as Record<string, unknown>)[part];
  try {
    const value = await (target as (i: unknown) => Promise<unknown>)(input);
    return { value: JSON.stringify(withoutOrder(value)) ?? 'nothing' };
  } catch (err) {
    const { code, message } = err as { code?: string; message?: string };
    return { refused: `${code}: ${message}` };
  } finally {
    // The sweep makes more calls than one person may make in a minute.
    forgetNewestHit(`user:${caller.id}:calls`);
  }
}

/** `campaign` goes in a field that names a campaign: the caller's own, since another is refused up front. */
function inputsFor(path: string, records: CampaignRecords, campaign: string): unknown[] {
  const ids: Record<Subject, string> = { ...records, ...w.shared, user: w.admin.id };
  const main = MAIN[path] ?? MAIN[path.split('.')[0] ?? ''];
  const inputs = sampleInputs(PROCEDURES[path]?._def.inputs ?? [], (field) => {
    if (field === 'campaign_id' || field === 'campaignId') return campaign;
    if (field === 'folderId') return INBOX_FOLDER;
    if (field === 'event_id' && path.startsWith('volunteer.')) return w.shared.volunteerEvent;
    if (field === 'target_lists' && path.startsWith('newsletters.')) return JSON.stringify([records.list]);
    const subject = field === 'id' || field === 'ids' ? main : FIELDS[field];
    return subject && ids[subject];
  });
  return [...inputs, ...(EXTRA_INPUTS[path]?.(records, w.shared) ?? [])];
}

type Answers = Record<string, Outcome[]>;
async function ask(
  paths: readonly string[],
  caller: Caller,
  records: CampaignRecords,
  campaign: string,
): Promise<Answers> {
  const answers: Answers = {};
  for (const path of paths) {
    const outcomes: Outcome[] = [];
    for (const input of inputsFor(path, records, campaign)) outcomes.push(await call(path, caller, input));
    answers[path] = outcomes;
  }
  return answers;
}
const differ = (a: Answers, b: Answers) => (path: string) => JSON.stringify(a[path]) !== JSON.stringify(b[path]);

const SWEEP_TIMEOUT_MS = 180_000;

describe('procedures called with the records of another campaign', () => {
  beforeAll(async () => {
    // Answers that hold the time are compared, so the time stands still.
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in tests')));
    vi.spyOn(StorageService.prototype, 'download').mockResolvedValue(Buffer.from('bytes'));
    vi.spyOn(StorageService.prototype, 'readHead').mockResolvedValue(Buffer.from('bytes'));
    vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(null);
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    w = await createCampaignWorkspace();
    x = await fillCampaign(w, await addCampaign(w));
    editor = await addCaller(w.tenantId, 'user', x.campaign);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (w) await deleteWorkspace(w.tenantId);
  }, 60_000);

  it(
    'answers an Editor the same whether or not another campaign has records',
    async () => {
      const queries = signedInProcedures('query').filter((path) => !NOT_COMPARED.includes(path));
      const yCampaign = await addCampaign(w);
      // The first look at the lists creates the built-in ones.
      for (const caller of [editor, w.admin]) await call('lists.getAll', caller, { campaignId: x.campaign });
      const alone = await ask(queries, editor, x, x.campaign);
      const adminAlone = await ask(REACHED_QUERIES, w.admin, x, x.campaign);

      const y = await fillCampaign(w, yCampaign);

      expect(queries.filter(differ(alone, await ask(queries, editor, x, x.campaign)))).toEqual([]);
      const nobody = Object.fromEntries(
        Object.entries(y).map(([kind, id]) => [kind, id.includes('-') ? randomUUID() : uid()]),
      ) as unknown as CampaignRecords;
      const unknown = await ask(queries, editor, nobody, x.campaign);
      const foreign = await ask(queries, editor, y, x.campaign);
      const shown = queries.filter((path) =>
        foreign[path]?.some((o, i) => o.value !== undefined && o.value !== unknown[path]?.[i]?.value),
      );
      expect(shown).toEqual([]);

      const adminOwn = await ask(REACHED_QUERIES, w.admin, x, x.campaign);
      const adminUnknown = await ask(REACHED_QUERIES, w.admin, nobody, x.campaign);
      const adminForeign = await ask(REACHED_QUERIES, w.admin, y, y.campaign);
      const grew = differ(adminAlone, adminOwn);
      const found = differ(adminUnknown, adminForeign);
      expect(REACHED_QUERIES.filter((path) => !grew(path) && !found(path))).toEqual([]);
    },
    SWEEP_TIMEOUT_MS,
  );

  it(
    'lets an Editor change nothing that belongs to another campaign',
    async () => {
      const mutations = signedInProcedures('mutation').filter((path) => !CHANGES_SHARED_RECORDS.includes(path));
      const other = await fillCampaign(w, await addCampaign(w));
      const before = await rowsAbout(w.tenantId, other);
      const editorGot = await ask(mutations, editor, other, x.campaign);
      const after = await rowsAbout(w.tenantId, other);
      expect(after.filter((row) => !before.includes(row))).toEqual([]);
      expect(before.filter((row) => !after.includes(row))).toEqual([]);
      expect(mutations.filter((path) => editorGot[path]?.some((o) => o.value?.includes(other.campaign)))).toEqual([]);

      // One change can make the next one impossible, so the Admin gets a new campaign for each.
      const notReached: string[] = [];
      for (const path of REFUSED_MUTATIONS) {
        const z = await fillCampaign(w, await addCampaign(w));
        const adminGot = (await ask([path], w.admin, z, z.campaign))[path];
        const limited = editorGot[path]?.some(
          ({ refused }, i) => /^(FORBIDDEN|NOT_FOUND):/.test(refused ?? '') && adminGot?.[i]?.refused !== refused,
        );
        if (!limited) notReached.push(path);
      }
      expect(notReached).toEqual([]);
    },
    SWEEP_TIMEOUT_MS,
  );
});
