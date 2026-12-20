import { randomInt } from 'node:crypto';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';

import fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from './base.repo';
import { trackRequestScope } from './request-scope';
import {
  assertDatabaseScope,
  bindRequestTenant,
  currentTenantId,
  newRequestScope,
  runAcrossTenants,
  runInRequest,
  runWithTenant,
} from './tenant-context';

const db = BaseRepository.dbInstance;

/** The tenants whose `settings` rows the current scope can see, without any tenant filter in the query. */
async function visibleTenants(ids: string[]): Promise<string[]> {
  const rows = await sql<{ tenant_id: string }>`
    SELECT DISTINCT tenant_id::text AS tenant_id FROM settings
    WHERE tenant_id IN (${sql.join(ids)}) ORDER BY tenant_id
  `.execute(db);
  return rows.rows.map((r) => r.tenant_id);
}

describe('workspace scope of database access', () => {
  const tenantA = String(randomInt(700_000_000, 799_999_999));
  const tenantB = String(randomInt(800_000_000, 899_999_999));

  beforeAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await sql`INSERT INTO tenants (id, name) VALUES (${id}, ${`scope ${id}`})`.execute(db);
      const user = await sql<{ id: string }>`
        INSERT INTO authusers (tenant_id, email, password, first_name, role)
        VALUES (${id}, ${`scope-${id}@example.com`}, 'x', 'Scope', 'owner') RETURNING id
      `.execute(db);
      const userId = user.rows[0]?.id;
      await sql`
        INSERT INTO settings (tenant_id, key, value, createdby_id, updatedby_id)
        VALUES (${id}, 'scope.test', '1'::jsonb, ${userId}, ${userId})
      `.execute(db);
    }
  });

  afterAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await sql`DELETE FROM settings WHERE tenant_id = ${id}`.execute(db);
      await sql`DELETE FROM authusers WHERE tenant_id = ${id}`.execute(db);
      await sql`DELETE FROM tenants WHERE id = ${id}`.execute(db);
    }
  });

  it('refuses a request that has not said which workspace it is for', async () => {
    await runInRequest(newRequestScope(), async () => {
      expect(() => assertDatabaseScope()).toThrow(/without a workspace/);
      await expect(visibleTenants([tenantA, tenantB])).rejects.toThrow(/without a workspace/);
    });
  });

  it('refuses an empty or non-numeric workspace id instead of treating it as "all"', async () => {
    for (const bad of ['', 'abc', '1; drop']) {
      await expect(runWithTenant(bad, () => visibleTenants([tenantA]))).rejects.toThrow(/without a workspace/);
    }
  });

  it('shows one workspace only its own rows, and all of them only when that is asked for', async () => {
    expect(await runWithTenant(tenantA, () => visibleTenants([tenantA, tenantB]))).toEqual([tenantA]);
    expect(await runAcrossTenants(() => visibleTenants([tenantA, tenantB]))).toEqual([tenantA, tenantB]);
    expect(await runWithTenant(tenantB, () => visibleTenants([tenantA, tenantB]))).toEqual([tenantB]);
  });

  it('limits a request once its workspace is known, and refuses a second one', async () => {
    await runInRequest(newRequestScope(), async () => {
      const found = await runAcrossTenants(() => visibleTenants([tenantA, tenantB]));
      expect(found).toHaveLength(2);
      bindRequestTenant(tenantA);
      expect(await visibleTenants([tenantA, tenantB])).toEqual([tenantA]);
      bindRequestTenant(tenantA);
      expect(() => bindRequestTenant(tenantB)).toThrow(/another workspace/);
    });
  });

  it('refuses to limit a block that works across workspaces', async () => {
    expect(() => runAcrossTenants(() => bindRequestTenant(tenantA))).toThrow(/outside an HTTP request/);
  });

  it('returns no rows in the database itself when neither setting is made', async () => {
    const rows = await db.connection().execute(async (conn) => {
      await sql`SELECT set_config('app.tenant_id', '', false), set_config('app.all_tenants', '', false)`.execute(conn);
      return sql`SELECT 1 FROM settings WHERE tenant_id = ${tenantA}`.execute(conn);
    });
    expect(rows.rows).toEqual([]);
  });

  it('has the deny-by-default policy on every table with a tenant_isolation policy', async () => {
    const policies = await sql<{ tablename: string; qual: string; with_check: string }>`
      SELECT tablename, qual, with_check FROM pg_policies
      WHERE schemaname = 'public' AND policyname = 'tenant_isolation'
    `.execute(db);
    expect(policies.rows.length).toBeGreaterThan(90);
    const old = policies.rows.filter((p) =>
      [p.qual, p.with_check].some((rule) => !rule.includes('app.all_tenants') || rule.includes('IS NULL')),
    );
    expect(old.map((p) => p.tablename)).toEqual([]);
  });

  it('has row-level security on every table that stores workspace rows', async () => {
    const missing = await sql<{ relname: string }>`
      SELECT c.relname FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.relname AND p.policyname = 'tenant_isolation')
      ORDER BY c.relname
    `.execute(db);
    // Keys are looked up before the workspace is known, by a hash of the key.
    expect(missing.rows.map((r) => r.relname)).toEqual(['workspace_api_keys']);
  });

  it('keeps the workspace of each request through a real socket, with a body and with other requests in flight', async () => {
    const server = fastify();
    trackRequestScope(server);
    server.post<{ Body: { tenant: string } }>('/', async (req) => {
      const before = currentTenantId();
      bindRequestTenant(req.body.tenant);
      return { before, visible: await visibleTenants([tenantA, tenantB]) };
    });
    await server.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = server.server.address() as AddressInfo;
      const post = (tenant: string): Promise<{ before: string; visible: string[] }> =>
        new Promise((resolve, reject) => {
          const req = request(
            { port, host: '127.0.0.1', method: 'POST', headers: { 'content-type': 'application/json' } },
            (res) => {
              let text = '';
              res.on('data', (chunk: Buffer) => (text += chunk.toString()));
              res.on('end', () => resolve(JSON.parse(text)));
            },
          );
          req.on('error', reject);
          req.end(JSON.stringify({ tenant }));
        });
      const order = [tenantA, tenantB, tenantA, tenantB, tenantB, tenantA];
      const answers = await Promise.all(order.map(post));
      expect(answers).toEqual(order.map((tenant) => ({ before: '', visible: [tenant] })));
    } finally {
      await server.close();
    }
  });
});
