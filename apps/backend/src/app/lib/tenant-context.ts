import { AsyncLocalStorage } from 'async_hooks';

/**
 * S-1 (schema review 2026-07-06 §6): which workspaces the current request or job may reach in the
 * database, enforced by Postgres row-level security.
 *
 * The scope is stored here and read when a connection is taken from the pool (base.repo.ts), which
 * writes it to two session settings. The `tenant_isolation` policy on every tenant table reads them:
 *
 *  - one workspace → `app.tenant_id` is its id, and only its rows are visible;
 *  - all workspaces → `app.all_tenants` is 'on'. Only {@link runAcrossTenants} gives this, so each
 *    place that needs it says so;
 *  - nothing declared → the app refuses to take a connection, and the policy returns no rows.
 *
 * This is a second check beneath the `.where('tenant_id', …)` filters, for a query that forgets one.
 *
 * Who declares it: signed-in tRPC calls (`isAuthed` in trpc.ts), REST and public routes
 * ({@link bindRequestTenant}, once the caller is identified), and the job workers (per job).
 */
type TenantScope =
  | { readonly kind: 'none' }
  | { readonly kind: 'all' }
  | {
      readonly kind: 'tenant';
      /** Numeric tenant id as a string (pg int8 → string). */
      readonly tenantId: string;
      /**
       * Campaigns §15 — the campaign this request is pinned to, or null when the
       * caller may work across campaigns (admins/owners) or there is no caller
       * (background jobs, webhooks). See {@link pinnedCampaignId}.
       */
      readonly campaignId: string | null;
    };

/** Holds the scope of one HTTP request, which is not known until the caller has been identified. */
export interface RequestScope {
  readonly isRequest: boolean;
  scope: TenantScope;
}

const storage = new AsyncLocalStorage<RequestScope>();

const NO_SCOPE: TenantScope = { kind: 'none' };
const TENANT_ID_PATTERN = /^\d+$/;

/**
 * Set only by src/test-setup/tenant-scope.ts: specs seed and check rows of several workspaces
 * directly. Code reached through the HTTP server still starts with no scope, because the server opens
 * a request scope of its own.
 */
export const TEST_DEFAULT_SCOPE_KEY = Symbol.for('pplcrm.tests.unscopedDatabaseAccess');

function currentScope(): TenantScope {
  const store = storage.getStore();
  if (store) return store.scope;
  return (globalThis as Record<symbol, unknown>)[TEST_DEFAULT_SCOPE_KEY] === true ? { kind: 'all' } : NO_SCOPE;
}

/**
 * Run `fn` with the given tenant bound to the async context. Every DB query
 * issued (directly or transitively) inside `fn` is RLS-scoped to this tenant.
 *
 * `campaignId` additionally pins campaign-scoped reads and writes — pass it for
 * callers who belong to exactly one campaign, and null for everyone else.
 */
export function runWithTenant<T>(tenantId: string, fn: () => T, campaignId: string | null = null): T {
  return storage.run({ isRequest: false, scope: { kind: 'tenant', tenantId: String(tenantId), campaignId } }, fn);
}

/**
 * Run `fn` with access to every workspace's rows. For work that has no single workspace: finding out
 * which workspace a link, key or sign-in belongs to, the job queue, and recurring jobs that visit all
 * workspaces. Keep `fn` as small as the lookup, and continue inside the workspace it found.
 */
export function runAcrossTenants<T>(fn: () => T): T {
  return storage.run({ isRequest: false, scope: { kind: 'all' } }, fn);
}

/** A request whose caller is not known yet. It cannot use the database until a scope is declared. */
export function newRequestScope(): RequestScope {
  return { isRequest: true, scope: NO_SCOPE };
}

/** Run `fn` inside `request`. Called more than once per request: see request-scope.ts. */
export function runInRequest<T>(request: RequestScope, fn: () => T): T {
  return storage.run(request, fn);
}

/**
 * Limit the rest of the current HTTP request to one workspace. Call it as soon as a token, key or
 * host name has identified the workspace. A request stays with its first workspace: naming another
 * one throws.
 */
export function bindRequestTenant(tenantId: string): void {
  const id = String(tenantId);
  const store = storage.getStore();
  const scope = currentScope();
  if (scope.kind === 'tenant') {
    if (scope.tenantId !== id) throw new Error('This request already belongs to another workspace.');
    return;
  }
  if (store?.isRequest) {
    store.scope = { kind: 'tenant', tenantId: id, campaignId: null };
    return;
  }
  // A spec that calls a controller directly has no request to limit.
  if (!store && scope.kind === 'all') return;
  throw new Error('bindRequestTenant was called outside an HTTP request.');
}

/** What the pool must write to the connection's session settings. */
export function databaseScope(): { tenantId: string; allTenants: boolean } {
  const scope = currentScope();
  if (scope.kind === 'all') return { tenantId: '', allTenants: true };
  if (scope.kind === 'tenant' && TENANT_ID_PATTERN.test(scope.tenantId)) {
    return { tenantId: scope.tenantId, allTenants: false };
  }
  return { tenantId: '', allTenants: false };
}

/**
 * Throw when the current code has not declared a scope. Without this the policies would return no
 * rows, and code that reads "no suppressed addresses" from an empty result would carry on.
 */
export function assertDatabaseScope(): void {
  const { tenantId, allTenants } = databaseScope();
  if (allTenants || tenantId !== '') return;
  throw new Error(
    'Database access without a workspace. Use runWithTenant or bindRequestTenant, or runAcrossTenants when the ' +
      'work has no single workspace (lib/tenant-context.ts).',
  );
}

/** The tenant id for the current async context, or '' when it is not limited to one workspace. */
export function currentTenantId(): string {
  const scope = currentScope();
  return scope.kind === 'tenant' ? scope.tenantId : '';
}

/**
 * The campaign the current caller is pinned to, or null when unpinned.
 *
 * SECURITY: this is the server's own answer, derived from the caller's assignment
 * — never from request input. Campaign scoping used to be opt-in from the client
 * (`options.campaignId`), so a pinned Editor who simply omitted the option read
 * every campaign in the tenant. BaseRepository consults this first, so omitting
 * the option now narrows to the assigned campaign instead of widening past it.
 */
export function pinnedCampaignId(): string | null {
  const scope = currentScope();
  return scope.kind === 'tenant' ? scope.campaignId : null;
}
