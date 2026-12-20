import type { FastifyPluginCallback } from 'fastify';
import { sql } from 'kysely';

import { env } from '../env';
import { BaseRepository } from './lib/base.repo';
import { runAcrossTenants } from './lib/tenant-context';

// A worker heartbeat older than this = the job worker is wedged (the ops watchdog
// beats every 5 minutes; 20 = 3-4 missed cycles plus slack for retry backoff).
const WORKER_HEARTBEAT_STALE_MS = 20 * 60 * 1000;

/** How long a /healthz result is reused. Short enough to stay a live readiness signal,
 *  long enough that probe traffic cannot drive DB load (finding M3). */
const HEALTH_CACHE_MS = 5000;
let healthCache: { ok: boolean; at: number } | null = null;

function readHealthCache(): boolean | null {
  if (!healthCache || Date.now() - healthCache.at > HEALTH_CACHE_MS) return null;
  return healthCache.ok;
}

function writeHealthCache(ok: boolean): void {
  healthCache = { ok, at: Date.now() };
}

/** The health checks, served by the API and by a process that only runs background jobs. */
export const healthRoutes: FastifyPluginCallback = (fastify, _opts, done) => {
  // Root health check — cheap liveness ping (process is up); does NOT touch Postgres.
  fastify.get('/', (_req, res) => res.send({ message: 'API healthy.' }));

  // Readiness probe — verifies Postgres is reachable so an orchestrator can gate traffic/restarts.
  // Returns 503 (not 200) when the DB is down; body is intentionally minimal (no error details).
  // `build` is the commit SHA baked into the image (env.buildSha, 'dev' outside CI images) — the
  // CI smoke test matches it against the SHA it just deployed, because in single-revision
  // Container Apps a failed rollover leaves the OLD revision answering 200 here. The SHA is
  // static per process, so the 5-second result cache below never makes it stale.
  fastify.get('/healthz', async (_req, res) => {
    // Result cached briefly (finding M3): this is unauthenticated and was one DB round-trip
    // per request, so anyone could turn it into a query generator. A few seconds of staleness
    // is irrelevant to an orchestrator probing every 10-30s.
    const cached = readHealthCache();
    if (cached !== null) {
      return cached
        ? res.send({ status: 'ok', build: env.buildSha })
        : res.code(503).send({ status: 'unavailable', build: env.buildSha });
    }
    try {
      await runAcrossTenants(() => sql`select 1`.execute(BaseRepository.dbInstance));
      writeHealthCache(true);
      return res.send({ status: 'ok', build: env.buildSha });
    } catch {
      writeHealthCache(false);
      return res.code(503).send({ status: 'unavailable', build: env.buildSha });
    }
  });

  // Job-worker dead-man's switch, probed by the external uptime Worker (infra/uptime-edge; NOT wired into the
  // container's readiness probe — a jammed queue must not pull the API from ingress). The ops
  // watchdog cron updates ops_heartbeats every 5 minutes; a beat older than 20 minutes (3-4
  // missed cycles plus slack) means the worker is wedged even though HTTP is fine.
  // It is read from the database, so it is right whichever process runs the jobs.
  // Missing row/table (fresh DB, migration not applied yet) also reports stale — the safe
  // direction, and the reason for the catch.
  fastify.get('/healthz/worker', async (_req, res) => {
    try {
      const row = await runAcrossTenants(() =>
        BaseRepository.dbInstance
          .selectFrom('ops_heartbeats')
          .select('beat_at')
          .where('name', '=', 'ops_watchdog')
          .executeTakeFirst(),
      );
      const stale = !row || Date.now() - new Date(row.beat_at).getTime() > WORKER_HEARTBEAT_STALE_MS;
      return stale ? res.code(503).send({ status: 'stale' }) : res.send({ status: 'ok' });
    } catch {
      return res.code(503).send({ status: 'stale' });
    }
  });

  done();
};
