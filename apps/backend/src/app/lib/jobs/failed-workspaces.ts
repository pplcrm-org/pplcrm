/**
 * Ends a job that visits every workspace with an error when some of them failed.
 *
 * Such a job logs a failing workspace and goes on with the others. Without this, it would then finish
 * as "completed", and a job that fails for every workspace would never be reported. Thrown after the
 * last workspace, the error makes the worker try the job again and, once the attempts are used up,
 * mark it failed, which the ops watchdog reports. Call it only for work that is safe to do twice.
 */
export function throwIfWorkspacesFailed(what: string, failedTenantIds: readonly string[]): void {
  if (failedTenantIds.length === 0) return;
  throw new Error(`${what} failed for ${failedTenantIds.length} workspace(s): ${failedTenantIds.join(', ')}`);
}
