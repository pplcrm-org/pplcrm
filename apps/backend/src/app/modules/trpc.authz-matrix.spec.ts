import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  GATED_FEATURES,
  isCampaignAddonFeature,
  isPlanOrAddonFeature,
  planAllowsFeature,
  type GatedFeature,
} from '../../../../../libs/common/src';
import { adminOrOwnerProcedure, authProcedure, publicProcedure } from '../../trpc';
import { BaseRepository } from '../lib/base.repo';
import { hashToken } from '../lib/token-hash';
import { trpcRouter } from './trpc';

/**
 * Permission matrix over EVERY procedure of the real root router (`trpcRouter`).
 *
 * Why this exists: no other spec imports the root router, and a dozen module routers are never
 * loaded by any test, so nothing else checks that a procedure really carries the sign-in gate or
 * the admin-or-owner gate. A procedure that quietly loses its gate (a refactor swaps
 * `adminOrOwnerProcedure` for `authProcedure`) would otherwise ship unnoticed.
 *
 * The four tables below ARE the reviewed permission matrix. A query that is not listed is open to
 * any signed-in user; every mutation is listed. Keep them sorted, one name per line. The completeness
 * test derives the same sets from the router itself (via each procedure's middleware list) and
 * requires equality, so the tables cannot go stale in either direction.
 *
 * SAFETY RULE: this file only ever calls a procedure with an identity that the tables say must be
 * DENIED. The auth middleware rejects before input validation and before the resolver, so a
 * denied call has no side effect. A procedure is never called with an identity expected to be
 * allowed: with `undefined` input some resolvers would really run (sign out, delete the account,
 * call Stripe). As a second guard, each denied-identity call is skipped (and reported as a
 * mismatch) when the router's own middleware list says the identity would in fact be let through.
 */

/** Reachable with no sign-in (built from `publicProcedure`). The root router mounts AuthRouter twice (`auth`, `authusers`). */
const PUBLIC_PROCEDURES: readonly string[] = [
  'auth.cancelTenantDeletionByToken',
  'auth.checkEmail',
  'auth.checkWorkspaceAddress',
  'auth.passkeyAuthenticationOptions',
  'auth.renewAuthToken',
  'auth.resendVerificationEmail',
  'auth.resetPassword',
  'auth.sendPasswordResetEmail',
  'auth.signIn',
  'auth.signUp',
  'auth.signUpBotCheck',
  'auth.verify2FA',
  'auth.verifyEmail',
  'auth.verifyPasskeyAuthentication',
  'authusers.cancelTenantDeletionByToken',
  'authusers.checkEmail',
  'authusers.checkWorkspaceAddress',
  'authusers.passkeyAuthenticationOptions',
  'authusers.renewAuthToken',
  'authusers.resendVerificationEmail',
  'authusers.resetPassword',
  'authusers.sendPasswordResetEmail',
  'authusers.signIn',
  'authusers.signUp',
  'authusers.signUpBotCheck',
  'authusers.verify2FA',
  'authusers.verifyEmail',
  'authusers.verifyPasskeyAuthentication',
  'settings.verifySenderEmail',
  'webForms.confirmSubscription',
];

/** Signed in AND role `owner` or `admin` (built from `adminOrOwnerProcedure`, directly or via a module-local wrapper). */
const ADMIN_OR_OWNER_PROCEDURES: readonly string[] = [
  'activity.exportCsv',
  'activity.getFeed',
  'auth.adminTriggerPasswordReset',
  'auth.cancelTenantDeletion',
  'auth.count',
  'auth.deactivateUser',
  'auth.delete',
  'auth.getAllWithCounts',
  'auth.getSeatUsage',
  'auth.getTenantAccountStatus',
  'auth.invite',
  'auth.reactivateUser',
  'auth.resendInvite',
  'auth.resumeTenant',
  'authusers.adminTriggerPasswordReset',
  'authusers.cancelTenantDeletion',
  'authusers.count',
  'authusers.deactivateUser',
  'authusers.delete',
  'authusers.getAllWithCounts',
  'authusers.getSeatUsage',
  'authusers.getTenantAccountStatus',
  'authusers.invite',
  'authusers.reactivateUser',
  'authusers.resendInvite',
  'authusers.resumeTenant',
  'billing.activateMockPlan',
  'billing.cancelCampaignAddon',
  'billing.cancelCustomDomainAddon',
  'billing.cancelMockPlan',
  'billing.cancelSubscription',
  'billing.createCheckout',
  'billing.createPortal',
  'billing.getDetails',
  'billing.getDowngradeImpact',
  'billing.getUsage',
  'billing.resumeCampaignAddon',
  'billing.resumeCustomDomainAddon',
  'billing.resumeSubscription',
  'billing.selectFree',
  'billing.startCampaignAddon',
  'billing.startCustomDomainAddon',
  'billing.switchPlan',
  'billing.syncSubscription',
  'boundaries.addFeature',
  'boundaries.addPublished',
  'boundaries.createDrawn',
  'boundaries.deleteFeature',
  'boundaries.deleteSet',
  'boundaries.rematch',
  'boundaries.updateFeature',
  'boundaries.upload',
  'campaigns.add',
  'campaigns.archive',
  'campaigns.areaSuggestions',
  'campaigns.carryOver',
  'campaigns.count',
  'campaigns.create',
  'campaigns.delete',
  'campaigns.deleteMany',
  'campaigns.exportCsv',
  'campaigns.getAll',
  'campaigns.getAllWithCounts',
  'campaigns.getArchivePreview',
  'campaigns.getAreas',
  'campaigns.getById',
  'campaigns.getSwitcherList',
  'campaigns.setActiveCampaign',
  'campaigns.unarchive',
  'campaigns.update',
  'canvassing.getLive',
  'canvassing.getPersonLive',
  'canvassing.getTurfLive',
  'canvassing.updateCompanionSettings',
  'companionAccess.approve',
  'companionAccess.revoke',
  'companionAccess.setRoam',
  'customFields.add',
  'customFields.delete',
  'customFields.reorder',
  'customFields.update',
  'customFields.usesOf',
  'demo.exit',
  'demo.summary',
  'donationReceipts.cancelReceipt',
  'donationReceipts.getReceiptSettingsStatus',
  'donationReceipts.getStatementRun',
  'donationReceipts.issueCumulativeReceipt',
  'donationReceipts.issueReceipt',
  'donationReceipts.listReceipts',
  'donationReceipts.listStatementRuns',
  'donationReceipts.previewReceipt',
  'donationReceipts.reissueReceipt',
  'donationReceipts.retryReceiptPdf',
  'donationReceipts.runYearEndStatements',
  'donations.createDonationPeriod',
  'donations.createStripeLoginLink',
  'donations.deleteDonationPeriod',
  'donations.disconnectStripe',
  'donations.startStripeOnboarding',
  'donations.updateDonationPeriod',
  'googleSync.cancelConnection',
  'googleSync.confirmConnection',
  'googleSync.disconnect',
  'googleSync.getAuthUrl',
  'googleSync.resetSync',
  'households.recomputeAddressFingerprints',
  'joinCodes.raiseLimit',
  'joinCodes.revoke',
  'joinCodes.rotate',
  'joinCodes.sendToMyPhone',
  'joinCodes.update',
  'msSync.cancelConnection',
  'msSync.confirmConnection',
  'msSync.disconnect',
  'msSync.getAuthUrl',
  'msSync.resetSync',
  'settings.addVerifiedDomain',
  'settings.changeWorkspaceAddress',
  'settings.checkWorkspaceAddress',
  'settings.confirmPhoneVerification',
  'settings.connectCustomDomain',
  'settings.createApiKey',
  'settings.deleteVerifiedDomain',
  'settings.disconnectCustomDomain',
  'settings.getCustomDomain',
  'settings.requestEmailVerification',
  'settings.requestPhoneVerification',
  'settings.revokeApiKey',
  'settings.setLinkSubdomain',
  'settings.upsert',
  'settings.verifyVerifiedDomain',
  'sites.editor',
  'sites.publish',
  'sites.save',
  'sites.sharePreview',
  'sites.stopPreview',
  'sites.unpublish',
  'stallLinks.revoke',
  'zapier.getSubscriptions',
  'zapier.subscribe',
  'zapier.unsubscribe',
];

/** Signed in AND role `owner` (built from `ownerProcedure`). Admins are refused too. */
const OWNER_PROCEDURES: readonly string[] = [
  'auth.pauseTenant',
  'auth.scheduleTenantDeletion',
  'authusers.pauseTenant',
  'authusers.scheduleTenantDeletion',
];

/**
 * Everything any signed-in Editor may change (built from `authProcedure`; a Viewer may call the few named
 * in trpc.ts). A mutation that belongs to Admins, such as settings, users and payments, must not be added
 * here: build it from `adminOrOwnerProcedure`. Being listed says nothing about whose records it reaches:
 * the limits to one campaign are checked in lib/campaign-sweep.spec.ts.
 */
const SIGNED_IN_MUTATIONS: readonly string[] = [
  'activity.logInteraction',
  'auth.cancelAccountDeletion',
  'auth.cancelEmailChange',
  'auth.deleteAvatar',
  'auth.deletePasskey',
  'auth.dismissPasskeyPrompt',
  'auth.passkeyRegistrationOptions',
  'auth.reauthPasskeyOptions',
  'auth.revokeOtherSessions',
  'auth.revokeSession',
  'auth.scheduleAccountDeletion',
  'auth.setTourState',
  'auth.signOut',
  'auth.update',
  'auth.updatePasskeyName',
  'auth.uploadAvatar',
  'auth.verifyPasskeyRegistration',
  'authusers.cancelAccountDeletion',
  'authusers.cancelEmailChange',
  'authusers.deleteAvatar',
  'authusers.deletePasskey',
  'authusers.dismissPasskeyPrompt',
  'authusers.passkeyRegistrationOptions',
  'authusers.reauthPasskeyOptions',
  'authusers.revokeOtherSessions',
  'authusers.revokeSession',
  'authusers.scheduleAccountDeletion',
  'authusers.setTourState',
  'authusers.signOut',
  'authusers.update',
  'authusers.updatePasskeyName',
  'authusers.uploadAvatar',
  'authusers.verifyPasskeyRegistration',
  'bugReports.report',
  'campaigns.setSubscription',
  'campaigns.upsertPersonFact',
  'canvassing.addTurf',
  'canvassing.assign',
  'canvassing.cutTurfs',
  'canvassing.ensureUniverseList',
  'canvassing.refreshFromList',
  'canvassing.removeCanvasser',
  'canvassing.retire',
  'canvassing.updateTurf',
  'companies.add',
  'companies.create',
  'companies.delete',
  'companies.deleteMany',
  'companies.enrich',
  'companies.exportCsv',
  'companies.import',
  'companies.lookupEnrichment',
  'companies.mergeCompanies',
  'companies.update',
  'connections.add',
  'connections.remove',
  'dashboard.refreshStats',
  'deliveries.addRequest',
  'deliveries.addRequestsFromList',
  'deliveries.setRequestStatus',
  'deliveries.updateRequestNotes',
  'donations.cancelPledge',
  'donations.confirmDonation',
  'donations.confirmMockDonation',
  'donations.confirmMockPledge',
  'donations.createCheckout',
  'donations.createRecurringCheckout',
  'donations.recordDonation',
  'donorPortal.revokeLinks',
  'donorPortal.sendLink',
  'duplicates.dismissGroups',
  'duplicates.restoreGroups',
  'emails.addComment',
  'emails.assign',
  'emails.assignMany',
  'emails.checkRecipients',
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
  'events.add',
  'events.addRegistration',
  'events.addTicketType',
  'events.checkIn',
  'events.checkInOverCapacity',
  'events.delete',
  'events.deleteRegistration',
  'events.deleteTicketType',
  'events.reorderTicketTypes',
  'events.sharePreview',
  'events.stopPreview',
  'events.update',
  'events.updateRegistration',
  'events.updateTicketType',
  'exports.delete',
  'exports.logInstant',
  'exports.queue',
  'files.delete',
  'files.deleteMany',
  'files.registerFile',
  'googleSync.syncNow',
  'households.add',
  'households.attachTag',
  'households.attachTagToMany',
  'households.clearDoNotContact',
  'households.create',
  'households.delete',
  'households.deleteMany',
  'households.detachTag',
  'households.detachTagFromMany',
  'households.exportCsv',
  'households.import',
  'households.mergeHouseholds',
  'households.retryGeocoding',
  'households.update',
  'imports.delete',
  'joinCodes.create',
  'joinCodes.createEventCheckinLink',
  'joinCodes.revokeEventCheckinLink',
  'lists.add',
  'lists.addMembers',
  'lists.create',
  'lists.delete',
  'lists.deleteMany',
  'lists.exportCsv',
  'lists.refresh',
  'lists.removeMembers',
  'lists.update',
  'msSync.syncNow',
  'newsletters.add',
  'newsletters.addImage',
  'newsletters.cancelSchedule',
  'newsletters.create',
  'newsletters.createClickersList',
  'newsletters.delete',
  'newsletters.deleteMany',
  'newsletters.duplicate',
  'newsletters.exportCsv',
  'newsletters.resendToNonOpeners',
  'newsletters.runPreflight',
  'newsletters.send',
  'newsletters.sendAutomationTest',
  'newsletters.sendTest',
  'newsletters.templates.add',
  'newsletters.templates.delete',
  'newsletters.templates.rename',
  'newsletters.update',
  'notifications.markAllRead',
  'notifications.markRead',
  'persons.add',
  'persons.attachTag',
  'persons.attachTagToMany',
  'persons.checkDuplicateEmails',
  'persons.countNewSubscribers',
  'persons.delete',
  'persons.deleteMany',
  'persons.detachTag',
  'persons.detachTagFromMany',
  'persons.exportCsv',
  'persons.import',
  'persons.mergePersons',
  'persons.moveEntireHousehold',
  'persons.removeHousehold',
  'persons.update',
  'stallLinks.acceptReview',
  'stallLinks.create',
  'stallLinks.discardReview',
  'tags.add',
  'tags.create',
  'tags.delete',
  'tags.deleteMany',
  'tags.exportCsv',
  'tags.merge',
  'tags.rename',
  'tags.update',
  'tasks.add',
  'tasks.addAttachment',
  'tasks.addComment',
  'tasks.addSubtask',
  'tasks.delete',
  'tasks.deleteMany',
  'tasks.exportCsv',
  'tasks.import',
  'tasks.reorder',
  'tasks.reorderSubtasks',
  'tasks.update',
  'tasks.updateMany',
  'tasks.updateSubtask',
  'teams.add',
  'teams.delete',
  'teams.update',
  'users.updateUserProfile',
  'volunteer.add',
  'volunteer.delete',
  'volunteer.deleteShift',
  'volunteer.signupVolunteer',
  'volunteer.update',
  'volunteer.updateShift',
  'webForms.add',
  'webForms.archive',
  'webForms.create',
  'webForms.delete',
  'webForms.deleteDraft',
  'webForms.publish',
  'webForms.restore',
  'webForms.sharePreview',
  'webForms.stopPreview',
  'webForms.unpublish',
  'webForms.update',
  'webForms.updateLive',
  'workflows.add',
  'workflows.addWithSteps',
  'workflows.cancelEnrollment',
  'workflows.create',
  'workflows.delete',
  'workflows.deleteMany',
  'workflows.enrollPerson',
  'workflows.exportCsv',
  'workflows.saveSteps',
  'workflows.setStatus',
  'workflows.update',
  'workflows.updateWithSteps',
];

/** A mutation that belongs to another feature than the rest of its router. */
const FEATURE_OF_PATH: Record<string, GatedFeature> = { 'newsletters.sendAutomationTest': 'automations' };

/** The plan feature that every mutation of a router needs. A router that is not listed has no plan gate. */
const FEATURE_OF_ROUTER: Readonly<Record<string, GatedFeature>> = {
  boundaries: 'boundaryMaps',
  canvassing: 'canvassing',
  companionAccess: 'companions',
  deliveries: 'deliveries',
  donationReceipts: 'donations',
  donations: 'donations',
  donorPortal: 'donations',
  emails: 'inbox',
  events: 'volunteers',
  joinCodes: 'companions',
  lists: 'lists',
  sites: 'forms',
  stallLinks: 'companions',
  teams: 'volunteers',
  volunteer: 'volunteers',
  webForms: 'forms',
  workflows: 'automations',
};
/**
 * Open on every plan: a workspace that went back to Free can still close the links its donors hold, and
 * delete its boundary maps.
 */
const OPEN_ON_EVERY_PLAN: readonly string[] = [
  'boundaries.deleteFeature',
  'boundaries.deleteSet',
  'donorPortal.revokeLinks',
];

/** How the refusal of a feature goes on after its name. */
function refusalOf(feature: GatedFeature): string {
  if (isCampaignAddonFeature(feature)) return 'is part of the Campaign add-on';
  return isPlanOrAddonFeature(feature) ? 'need the Movement plan or the Campaign add-on' : 'requires the ';
}

// ── Router introspection ──────────────────────────────────────────────────────────────────────

interface ProcedureInfo {
  _def: { type: 'query' | 'mutation' | 'subscription'; middlewares: unknown[] };
}
type Gate = 'public' | 'auth' | 'admin' | 'owner';

const PROCEDURES = (trpcRouter as unknown as { _def: { procedures: Record<string, ProcedureInfo> } })._def.procedures;
const ALL_PATHS = Object.keys(PROCEDURES).sort();

/** Last middleware that `authProcedure` / `adminOrOwnerProcedure` add — identified by reference. */
function lastMiddleware(procedure: unknown): unknown {
  const list = (procedure as ProcedureInfo)._def.middlewares;
  return list[list.length - 1];
}
const IS_AUTHED = lastMiddleware(authProcedure);
const IS_ADMIN_OR_OWNER = lastMiddleware(adminOrOwnerProcedure);

function gateOf(path: string): Gate {
  const mws = PROCEDURES[path]._def.middlewares;
  if (hasMiddlewareSource(path, 'requireOwner')) return 'owner';
  if (mws.includes(IS_ADMIN_OR_OWNER)) return 'admin';
  if (mws.includes(IS_AUTHED)) return 'auth';
  return 'public';
}
/** Plan gates and the owner gate are closures made per call, so they cannot be matched by reference; match their source. */
function hasMiddlewareSource(path: string, needle: string): boolean {
  return PROCEDURES[path]._def.middlewares.some((m) => typeof m === 'function' && String(m).includes(needle));
}
const typeOf = (path: string): string => PROCEDURES[path]._def.type;

/**
 * `VIEWER_ALLOWED_MUTATIONS` is a private const in trpc.ts, so read its literal from the source
 * rather than keep a second copy that could drift (a stale copy could make this spec call an
 * exempt mutation such as signOut as a viewer, which would really run it).
 */
function readViewerAllowedMutations(): string[] {
  const source = readFileSync(join(__dirname, '..', '..', 'trpc.ts'), 'utf8');
  const match = /VIEWER_ALLOWED_MUTATIONS\s*=\s*\[([^\]]*)\]/.exec(source);
  return match ? [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
}
const VIEWER_ALLOWED_MUTATIONS = readViewerAllowedMutations();
const isViewerExempt = (path: string): boolean =>
  VIEWER_ALLOWED_MUTATIONS.some((name) => path === name || path.endsWith(`.${name}`));

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const ROLES = ['owner', 'admin', 'user', 'viewer'] as const;
type Role = (typeof ROLES)[number];

interface Identity {
  tenantId: string;
  userId: string;
  token: string;
}
interface SeededTenant {
  tenantId: string;
  identities: Record<Role, Identity>;
}

async function seedTenant(label: string, plan: string): Promise<SeededTenant> {
  const tenantId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Authz matrix ${label}`, subscription_plan: plan })
    .execute();

  const identities = {} as Record<Role, Identity>;
  for (const role of ROLES) {
    const userId = rand();
    const token = `authz-${label}-${role}-${rand()}`;
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `authz-${userId}@example.com`,
        password: 'password',
        first_name: 'Authz',
        last_name: role,
        verified: true,
        role,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await insertSession(tenantId, userId, token, new Date(Date.now() + 60 * 60 * 1000));
    identities[role] = { tenantId, userId, token };
  }
  await db
    .updateTable('tenants')
    .set({ admin_id: identities.owner.userId, createdby_id: identities.owner.userId })
    .where('id', '=', tenantId)
    .execute();
  return { tenantId, identities };
}

async function insertSession(tenantId: string, userId: string, token: string, expiresAt: Date): Promise<void> {
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(token),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: expiresAt,
    })
    .execute();
}

async function purgeTenant(tenantId: string): Promise<void> {
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

// ── Calling ───────────────────────────────────────────────────────────────────────────────────

type AnyFn = (input?: unknown) => Promise<unknown>;

function callerFor(identity: Identity | null): unknown {
  const auth = identity ? { tenant_id: identity.tenantId, user_id: identity.userId, session_id: identity.token } : null;
  return (trpcRouter as unknown as { createCaller: (ctx: unknown) => unknown }).createCaller({ auth });
}

function resolveProcedure(caller: unknown, path: string): AnyFn {
  let node = caller as Record<string, unknown>;
  for (const segment of path.split('.')) node = node[segment] as Record<string, unknown>;
  return node as unknown as AnyFn;
}

/** Outcome of one call: the error code it was rejected with, or `ALLOWED` when it resolved. */
async function outcome(caller: unknown, path: string): Promise<string> {
  try {
    await resolveProcedure(caller, path)(undefined);
    return 'ALLOWED';
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : `NOT_A_TRPC_ERROR(${String((error as Error)?.message).slice(0, 80)})`;
  }
}

const CONCURRENCY = 8;
async function mapLimit<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(items.slice(i, i + CONCURRENCY).map(fn))));
  }
  return results;
}

/**
 * Call `path` with `identity` and report a mismatch string unless it is rejected with
 * `expectedCode`. Refuses to call at all when the router's own gate would let the identity
 * through (see SAFETY RULE above) — `wouldPass` is that check.
 */
async function expectDenied(
  caller: unknown,
  path: string,
  expectedCode: string,
  wouldPass: boolean,
  who: string,
): Promise<string | null> {
  if (wouldPass) return `${path}: NOT CALLED as ${who} - the router's own gate would let that identity through`;
  const got = await outcome(caller, path);
  return got === expectedCode ? null : `${path}: as ${who} expected ${expectedCode}, got ${got}`;
}

const SPEC_TIMEOUT_MS = 180_000;

describe('trpcRouter permission matrix', () => {
  let main: SeededTenant;
  let free: SeededTenant;

  beforeAll(async () => {
    // 'movement' is the highest plan any GATED_FEATURES entry demands (canvassing / deliveries /
    // companions), so no plan gate can confuse the role results.
    main = await seedTenant('main', 'movement');
    free = await seedTenant('free', 'free');
  }, SPEC_TIMEOUT_MS);

  afterAll(async () => {
    if (main) await purgeTenant(main.tenantId);
    if (free) await purgeTenant(free.tenantId);
  }, SPEC_TIMEOUT_MS);

  describe('table integrity', () => {
    it('lists every name once, sorted, and every name exists in the router (f)', () => {
      const problems: string[] = [];
      for (const [label, table] of [
        ['PUBLIC_PROCEDURES', PUBLIC_PROCEDURES],
        ['ADMIN_OR_OWNER_PROCEDURES', ADMIN_OR_OWNER_PROCEDURES],
        ['OWNER_PROCEDURES', OWNER_PROCEDURES],
        ['SIGNED_IN_MUTATIONS', SIGNED_IN_MUTATIONS],
      ] as const) {
        const sorted = [...table].sort();
        if (JSON.stringify(sorted) !== JSON.stringify(table)) problems.push(`${label} is not sorted`);
        if (new Set(table).size !== table.length) problems.push(`${label} has duplicate entries`);
        for (const name of table) if (!(name in PROCEDURES)) problems.push(`${label}: stale entry ${name}`);
      }
      const overlap = PUBLIC_PROCEDURES.filter((n) => ADMIN_OR_OWNER_PROCEDURES.includes(n));
      if (overlap.length) problems.push(`in both tables: ${overlap.join(', ')}`);
      expect(problems).toEqual([]);
    });
  });

  describe('completeness: tables equal what the router itself declares (e)', () => {
    it('self-check: gate detection works on this tRPC version', () => {
      const publicLen = (publicProcedure as unknown as ProcedureInfo)._def.middlewares.length;
      const authLen = (authProcedure as unknown as ProcedureInfo)._def.middlewares.length;
      const adminLen = (adminOrOwnerProcedure as unknown as ProcedureInfo)._def.middlewares.length;
      // authProcedure = publicProcedure + isAuthed; adminOrOwnerProcedure = authProcedure + one more.
      expect([authLen - publicLen, adminLen - authLen]).toEqual([1, 1]);
      expect(typeof IS_AUTHED).toBe('function');
      expect(typeof IS_ADMIN_OR_OWNER).toBe('function');
      expect(IS_AUTHED).not.toBe(IS_ADMIN_OR_OWNER);

      // A known admin procedure IS detected as admin, a known public one as public, a known
      // ordinary one as signed-in only. If a tRPC upgrade moves the middleware list, these fail
      // loudly instead of the derived sets going empty and "equalling" nothing.
      expect(gateOf('billing.createCheckout')).toBe('admin');
      expect(gateOf('authusers.invite')).toBe('admin');
      expect(gateOf('auth.signIn')).toBe('public');
      expect(gateOf('auth.signOut')).toBe('auth');
      expect(gateOf('persons.getAll')).toBe('auth');
      // Plan-gate detection (used by the plan block): lists mutations and the inbox are gated, persons are not.
      expect(hasMiddlewareSource('lists.add', 'assertPlanFeature')).toBe(true);
      expect(hasMiddlewareSource('emails.getFolders', 'assertInboxAccess')).toBe(true);
      expect(hasMiddlewareSource('persons.add', 'assertPlanFeature')).toBe(false);

      expect(ALL_PATHS.length).toBeGreaterThan(400);
      expect(ALL_PATHS.filter((p) => gateOf(p) === 'admin').length).toBeGreaterThan(50);
      expect(['mutation', 'query']).toEqual(expect.arrayContaining([typeOf('auth.signIn'), typeOf('auth.signOut')]));
      // The viewer exemption list parsed from trpc.ts.
      expect(VIEWER_ALLOWED_MUTATIONS).toEqual(expect.arrayContaining(['signOut', 'revokeSession']));
    });

    // The list in trpc.ts names procedures without their router, so a new procedure elsewhere that has
    // one of these names would be open to a Viewer too. Only a person's own account belongs here, and
    // reporting a bug, which writes to pplCRM and not to the workspace's records.
    it('lets a Viewer call only the mutations on their own account, and report a bug', () => {
      const ownAccount = [
        'cancelEmailChange',
        'deleteAvatar',
        'deletePasskey',
        'dismissPasskeyPrompt',
        'passkeyRegistrationOptions',
        'reauthPasskeyOptions',
        'revokeOtherSessions',
        'revokeSession',
        'setTourState',
        'signOut',
        'updatePasskeyName',
        'uploadAvatar',
        'verifyPasskeyRegistration',
      ];
      expect(ALL_PATHS.filter((p) => typeOf(p) === 'mutation' && isViewerExempt(p)).sort()).toEqual(
        [
          ...['auth', 'authusers'].flatMap((name) => ownAccount.map((procedure) => `${name}.${procedure}`)),
          'bugReports.report',
          'emails.setAlwaysShowImages',
          'emails.setEmailReadStatus',
          'notifications.markAllRead',
          'notifications.markRead',
          'users.updateUserProfile',
        ].sort(),
      );
    });

    it('PUBLIC_PROCEDURES equals the procedures with no sign-in middleware', () => {
      const derived = ALL_PATHS.filter((p) => gateOf(p) === 'public');
      expect({
        missingFromTable: derived.filter((p) => !PUBLIC_PROCEDURES.includes(p)),
        notPublicInRouter: PUBLIC_PROCEDURES.filter((p) => !derived.includes(p)),
      }).toEqual({ missingFromTable: [], notPublicInRouter: [] });
    });

    it('ADMIN_OR_OWNER_PROCEDURES equals the procedures with the admin-or-owner middleware', () => {
      const derived = ALL_PATHS.filter((p) => gateOf(p) === 'admin');
      expect({
        missingFromTable: derived.filter((p) => !ADMIN_OR_OWNER_PROCEDURES.includes(p)),
        notAdminInRouter: ADMIN_OR_OWNER_PROCEDURES.filter((p) => !derived.includes(p)),
      }).toEqual({ missingFromTable: [], notAdminInRouter: [] });
    });

    it('SIGNED_IN_MUTATIONS equals the mutations that need only a sign-in', () => {
      const derived = ALL_PATHS.filter((p) => gateOf(p) === 'auth' && typeOf(p) === 'mutation');
      expect({
        missingFromTable: derived.filter((p) => !SIGNED_IN_MUTATIONS.includes(p)),
        notSignedInOnlyInRouter: SIGNED_IN_MUTATIONS.filter((p) => !derived.includes(p)),
      }).toEqual({ missingFromTable: [], notSignedInOnlyInRouter: [] });
    });

    it('OWNER_PROCEDURES equals the procedures with the owner middleware', () => {
      expect(ALL_PATHS.filter((p) => gateOf(p) === 'owner')).toEqual(OWNER_PROCEDURES);
    });
  });

  describe('denials (only denied calls are ever made)', () => {
    it(
      'rejects every non-public procedure with UNAUTHORIZED when nobody is signed in (a)',
      async () => {
        const caller = callerFor(null);
        const paths = ALL_PATHS.filter((p) => !PUBLIC_PROCEDURES.includes(p));
        const results = await mapLimit(paths, (p) =>
          expectDenied(caller, p, 'UNAUTHORIZED', gateOf(p) === 'public', 'nobody'),
        );
        expect(results.filter((r) => r !== null)).toEqual([]);
        expect(paths.length).toBeGreaterThan(400);
      },
      SPEC_TIMEOUT_MS,
    );

    it(
      'rejects every non-exempt mutation with FORBIDDEN for a viewer (b)',
      async () => {
        const caller = callerFor(main.identities.viewer);
        const paths = ALL_PATHS.filter(
          (p) => typeOf(p) === 'mutation' && !PUBLIC_PROCEDURES.includes(p) && !isViewerExempt(p),
        );
        const results = await mapLimit(paths, (p) =>
          expectDenied(caller, p, 'FORBIDDEN', gateOf(p) === 'public' || isViewerExempt(p), 'viewer'),
        );
        expect(results.filter((r) => r !== null)).toEqual([]);
        expect(paths.length).toBeGreaterThan(200);
      },
      SPEC_TIMEOUT_MS,
    );

    it(
      'rejects every admin-or-owner procedure with FORBIDDEN for a user and for a viewer (c)',
      async () => {
        const userCaller = callerFor(main.identities.user);
        const viewerCaller = callerFor(main.identities.viewer);
        const results = await mapLimit(ADMIN_OR_OWNER_PROCEDURES, async (p) => {
          const notAdmin = gateOf(p) !== 'admin';
          return [
            await expectDenied(userCaller, p, 'FORBIDDEN', notAdmin, 'user'),
            await expectDenied(viewerCaller, p, 'FORBIDDEN', notAdmin, 'viewer'),
          ];
        });
        expect(results.flat().filter((r) => r !== null)).toEqual([]);
        expect(ADMIN_OR_OWNER_PROCEDURES.length).toBeGreaterThan(50);
      },
      SPEC_TIMEOUT_MS,
    );

    it(
      'rejects every owner-only procedure with FORBIDDEN for an admin, a user and a viewer',
      async () => {
        const results = await mapLimit(OWNER_PROCEDURES, (p) =>
          Promise.all(
            (['admin', 'user', 'viewer'] as const).map((role) =>
              expectDenied(callerFor(main.identities[role]), p, 'FORBIDDEN', gateOf(p) !== 'owner', role),
            ),
          ),
        );
        expect(results.flat().filter((r) => r !== null)).toEqual([]);
      },
      SPEC_TIMEOUT_MS,
    );

    it(
      'rejects a session that was deleted or has expired with UNAUTHORIZED (d)',
      async () => {
        const user = main.identities.user;
        const deleted: Identity = { ...user, token: `authz-deleted-${rand()}` };
        const expired: Identity = { ...user, token: `authz-expired-${rand()}` };
        await insertSession(user.tenantId, user.userId, deleted.token, new Date(Date.now() + 60 * 60 * 1000));
        await db.deleteFrom('sessions').where('session_id', '=', hashToken(deleted.token)).execute();
        await insertSession(user.tenantId, user.userId, expired.token, new Date(Date.now() - 60 * 1000));

        // Control: the same user with the live session is NOT rejected as unauthenticated (it is
        // denied by the admin gate instead), so the UNAUTHORIZED below comes from the session.
        expect(await outcome(callerFor(user), 'billing.getDetails')).toBe('FORBIDDEN');
        expect(await outcome(callerFor(deleted), 'billing.getDetails')).toBe('UNAUTHORIZED');
        expect(await outcome(callerFor(expired), 'billing.getDetails')).toBe('UNAUTHORIZED');
        // And on a mutation path (the viewer/campaign checks sit after the session check).
        expect(await outcome(callerFor(deleted), 'billing.cancelSubscription')).toBe('UNAUTHORIZED');
        expect(await outcome(callerFor(expired), 'billing.cancelSubscription')).toBe('UNAUTHORIZED');
      },
      SPEC_TIMEOUT_MS,
    );
  });

  describe('plan gate: a free-plan owner is denied by planFeatureGate / inboxAccessGate', () => {
    // The gate registry (GATED_FEATURES) maps features to plans but not to procedures, and the
    // gates are closures made per call, so the gated set is derived from each procedure's
    // middleware SOURCE (it calls assertPlanFeature / assertInboxAccess). Plan gates block
    // mutations only; the inbox gate blocks reads too. Only denied calls are made.
    const gatedPaths = ALL_PATHS.filter(
      (p) =>
        gateOf(p) !== 'public' &&
        ((typeOf(p) === 'mutation' && hasMiddlewareSource(p, 'assertPlanFeature')) ||
          hasMiddlewareSource(p, 'assertInboxAccess')),
    );

    it('fixture control: the plans really differ on every gated feature', async () => {
      const features = Object.keys(GATED_FEATURES) as Array<keyof typeof GATED_FEATURES>;
      expect(features.filter((f) => !planAllowsFeature('movement', f))).toEqual([]);
      expect(features.filter((f) => planAllowsFeature('free', f))).toEqual([]);
      const rows = await db
        .selectFrom('tenants')
        .select(['id', 'subscription_plan'])
        .where('id', 'in', [main.tenantId, free.tenantId])
        .execute();
      expect(Object.fromEntries(rows.map((r) => [String(r.id), r.subscription_plan]))).toEqual({
        [main.tenantId]: 'movement',
        [free.tenantId]: 'free',
      });
    });

    it(
      'refuses every mutation of a paid module with the message of the feature it belongs to',
      async () => {
        const mutations = ALL_PATHS.filter((p) => typeOf(p) === 'mutation' && gateOf(p) !== 'public');
        const featureOf = (path: string): GatedFeature | undefined =>
          OPEN_ON_EVERY_PLAN.includes(path)
            ? undefined
            : (FEATURE_OF_PATH[path] ?? FEATURE_OF_ROUTER[path.split('.')[0]]);
        // A gate that is missing, and a gate on a module that has none.
        const gated = new Set(gatedPaths);
        expect(mutations.filter((p) => gated.has(p) !== (featureOf(p) !== undefined))).toEqual([]);

        const caller = callerFor(free.identities.owner);
        const results = await mapLimit(
          mutations.filter((p) => gated.has(p)),
          async (path) => {
            const message = await resolveProcedure(
              caller,
              path,
            )(undefined).then(
              () => 'ALLOWED',
              (error: unknown) => String((error as Error).message),
            );
            const feature = featureOf(path);
            return feature && message.startsWith(`${GATED_FEATURES[feature].label} ${refusalOf(feature)}`)
              ? null
              : `${path}: ${message}`;
          },
        );
        expect(results.filter((r) => r !== null)).toEqual([]);
      },
      SPEC_TIMEOUT_MS,
    );

    it(
      'rejects every plan-gated mutation and every inbox procedure with FORBIDDEN for a free-plan owner',
      async () => {
        const caller = callerFor(free.identities.owner);
        const results = await mapLimit(gatedPaths, (p) =>
          expectDenied(caller, p, 'FORBIDDEN', false, 'free-plan owner'),
        );
        expect(results.filter((r) => r !== null)).toEqual([]);
        expect(gatedPaths.length).toBeGreaterThan(100);
        expect(gatedPaths).toEqual(
          expect.arrayContaining(['lists.add', 'emails.getFolders', 'donations.createDonationPeriod']),
        );
      },
      SPEC_TIMEOUT_MS,
    );
  });
});
