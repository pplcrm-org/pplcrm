import { sql } from 'kysely';
import type { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Paging from '../../lib/paging';

/** Three rows per batch, so a few rows already need several. One test restores the real size. */
const SMALL_BATCH = 3;
const batch = vi.hoisted(() => ({ size: 3 }));
vi.mock('../../lib/paging', async (importOriginal) => ({
  ...(await importOriginal<typeof Paging>()),
  get FULL_SCAN_BATCH_SIZE() {
    return batch.size;
  },
}));

import { MAX_PAGE_SIZE } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { EXPORT_FILTER_SUPPORT } from '../../modules/exports/export-filters';
import { ALLOWED_EXPORT_TABLES } from '../../modules/exports/export-tables';
import { errorMessageOf } from '../../lib/statement-timeout';
import { exportFailureHook, handleExportCsv } from './export.handlers';

/**
 * A filtered background export must contain the rows its filters match, or fail. These tests read
 * the bytes handed to storage and the saved export record.
 */
const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
/** Fixed dates far from today, so no test depends on when it runs. */
const PAST = new Date('2001-01-01T10:00:00Z');
const FUTURE = new Date('2999-01-01T10:00:00Z');

describe('a filtered background export', () => {
  let tenantId: string;
  let userId: string;
  let officeId: string;
  let electionId: string;
  let uploaded: string;
  let audit: { tenant_id: string; createdby_id: string; updatedby_id: string };

  async function run(
    table: string,
    options: Record<string, unknown>,
    column = 'name',
    selectedIds?: string[],
    entity = table,
  ): Promise<string[]> {
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: tenantId, user_id: userId, entity, file_name: 'x.csv', status: 'pending' })
      .returning('id')
      .executeTakeFirstOrThrow();
    uploaded = '';
    await handleExportCsv(
      {
        type: 'export_csv',
        export_id: String(row.id),
        tenant_id: tenantId,
        user_id: userId,
        entity,
        table,
        options,
        columns: [column],
        file_name: 'x.csv',
        selected_ids: selectedIds,
      },
      db,
    );
    return uploaded.split('\n').slice(1).filter(Boolean).sort();
  }

  const lastExport = () =>
    db
      .selectFrom('data_exports')
      .select(['id', 'status', 'error', 'row_count'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow();

  const addTasks = (rows: Record<string, unknown>[]) =>
    db
      .insertInto('tasks')
      .values(rows.map((row) => ({ status: 'todo', ...row, ...audit })))
      .execute();
  const addNewsletters = (rows: { name: string; campaign_id: string; status?: string }[]) =>
    db
      .insertInto('newsletters')
      .values(rows.map((row) => ({ ...row, ...audit })))
      .execute();
  const addEvents = (rows: { name: string; end_time: Date }[]) =>
    db
      .insertInto('volunteer_events')
      .values(rows.map((row) => ({ ...row, start_time: PAST, slug: `e-${rand()}`, ...audit })))
      .execute();

  beforeEach(async () => {
    batch.size = SMALL_BATCH;
    tenantId = rand();
    userId = rand();
    officeId = rand();
    electionId = rand();
    audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        for await (const chunk of stream) uploaded += String(chunk);
      },
    );
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await db.insertInto('tenants').values({ id: tenantId, name: 'Filtered exports' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        email: `filters-${userId}@example.com`,
        password: 'x',
        first_name: 'Exporter',
        last_name: 'Person',
        verified: true,
        role: 'admin',
        ...audit,
      })
      .execute();
    for (const [id, kind] of [
      [officeId, 'office'],
      [electionId, 'election'],
    ]) {
      await db
        .insertInto('campaigns')
        .values({ id, admin_id: userId, name: kind, kind, ...audit })
        .execute();
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'donations',
      'donation_pledges',
      'household_districts',
      'boundary_sets',
      'persons',
      'households',
      'companies',
      'tags',
      'tasks',
      'lists',
      'newsletters',
      'volunteer_events',
      'teams',
      'workflows',
      'web_forms',
      'campaigns',
      'notifications',
      'user_activity',
      'data_exports',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('of issues holds issues only: tags are stored in the same table', async () => {
    const rows = [
      { name: 'housing', type: 'issue' },
      { name: 'transit', type: 'issue' },
      { name: 'donor', type: 'tag' },
    ];
    await db
      .insertInto('tags')
      .values(rows.map((row) => ({ ...row, ...audit })))
      .execute();
    expect(await run('tags', {}, 'name', undefined, 'issues')).toEqual(['housing', 'transit']);
    expect(await lastExport()).toMatchObject({ status: 'completed', row_count: 2 });
  });

  describe('of tags, in a workspace that also has issues', () => {
    let ids: string[];

    beforeEach(async () => {
      const added = await db
        .insertInto('tags')
        .values(
          [
            { name: 'donor', type: 'tag' },
            { name: 'housing', type: 'issue' },
          ].map((row) => ({ ...row, ...audit })),
        )
        .returning('id')
        .execute();
      ids = added.map((row: { id: unknown }) => String(row.id));
    });

    it('holds the tag only, and the export of issues the issue only', async () => {
      expect(await run('tags', {})).toEqual(['donor']);
      expect(await lastExport()).toMatchObject({ status: 'completed', row_count: 1 });
      expect(await run('tags', {}, 'name', undefined, 'issues')).toEqual(['housing']);
    });

    it('holds the tag only when a search matches the tag and the issue', async () => {
      expect(await run('tags', { searchStr: 'o' })).toEqual(['donor']);
      expect(await run('tags', { searchStr: 'o' }, 'name', undefined, 'issues')).toEqual(['housing']);
    });

    it('holds the tag only when the selected rows include the issue', async () => {
      expect(await run('tags', {}, 'name', ids)).toEqual(['donor']);
      expect(await run('tags', {}, 'name', ids, 'issues')).toEqual(['housing']);
    });
  });

  describe('tasks', () => {
    beforeEach(async () => {
      await addTasks([
        ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `Call donor ${n}`, priority: n === 1 ? 'high' : 'low' })),
        { name: 'Order signs', details: 'for the donor night' },
        { name: 'Book hall' },
        { name: 'Call donor (archived)', status: 'archived' },
      ]);
    });

    it('holds the rows the Tasks search finds, across several batches, and no archived task', async () => {
      const names = await run('tasks', { searchStr: 'DONOR', includeArchived: false });
      expect(names).toEqual([...[1, 2, 3, 4, 5, 6, 7].map((n) => `Call donor ${n}`), 'Order signs']);
      expect(await lastExport()).toMatchObject({ status: 'completed', row_count: 8 });
    });

    it('applies a column filter', async () => {
      expect(await run('tasks', { filterModel: { priority: { value: 'high' } } })).toEqual(['Call donor 1']);
    });

    it('holds only archived tasks when the archive is exported', async () => {
      expect(await run('tasks', { includeArchived: true })).toEqual(['Call donor (archived)']);
    });

    it.each([{}, { includeArchived: false }])(
      'leaves archived tasks out when nothing is filtered (%o)',
      async (options) => {
        const names = await run('tasks', options);
        expect(names).toHaveLength(9);
        expect(names).not.toContain('Call donor (archived)');
      },
    );

    it('is not cut short or emptied by paging and column fields in the request', async () => {
      const names = await run('tasks', { searchStr: 'call', limit: 2, offset: 1, columns: ['name'] });
      expect(names).toHaveLength(7);
    });

    it('keeps every row of a sorted export whose sort values are all equal', async () => {
      const names = await run('tasks', { searchStr: 'call', sortModel: [{ colId: 'status', sort: 'asc' }] });
      expect(new Set(names).size).toBe(7);
    });

    it('goes past the largest page a client may request', async () => {
      batch.size = MAX_PAGE_SIZE;
      const matching = MAX_PAGE_SIZE + 5;
      await sql`
        insert into tasks (tenant_id, name, status, createdby_id, updatedby_id)
        select ${tenantId}, 'bulk ' || n, 'todo', ${userId}, ${userId} from generate_series(1, ${matching}::int) n
      `.execute(db);
      const names = await run('tasks', { searchStr: 'bulk' });
      expect(new Set(names).size).toBe(matching);
      expect(names).toHaveLength(matching);
    });
  });

  describe('newsletters', () => {
    beforeEach(async () => {
      await addNewsletters([
        ...[1, 2, 3, 4].map((n) => ({ name: `Spring ${n}`, campaign_id: officeId, status: 'sent' })),
        { name: 'Spring draft', campaign_id: electionId, status: 'draft' },
        { name: 'Autumn', campaign_id: officeId, status: 'sent' },
      ]);
    });

    it('applies the search across several batches', async () => {
      const names = await run('newsletters', { searchStr: 'spring' });
      expect(names).toEqual(['Spring 1', 'Spring 2', 'Spring 3', 'Spring 4', 'Spring draft']);
    });

    it('applies a column filter', async () => {
      expect(await run('newsletters', { filterModel: { status: { value: 'draft' } } })).toEqual(['Spring draft']);
    });

    it.each([{ searchStr: 'spring' }, {}])('holds only the requested campaign (%o)', async (options) => {
      expect(await run('newsletters', { ...options, campaignId: electionId })).toEqual(['Spring draft']);
    });

    it('holds only the assigned campaign of a member who works in one', async () => {
      await db
        .updateTable('authusers')
        .set({ role: 'user', campaign_id: electionId })
        .where('id', '=', userId)
        .execute();
      expect(await run('newsletters', { searchStr: 'spring' })).toEqual(['Spring draft']);
    });
  });

  describe('volunteer events', () => {
    beforeEach(async () => {
      await addEvents([
        ...[1, 2, 3, 4].map((n) => ({ name: `Phone bank ${n}`, end_time: FUTURE })),
        { name: 'Canvass', end_time: FUTURE },
        { name: 'Phone bank (over)', end_time: PAST },
      ]);
    });

    it('applies the search across several batches and leaves out past events', async () => {
      const names = await run('volunteer_events', { searchStr: 'phone' });
      expect(names).toEqual(['Phone bank 1', 'Phone bank 2', 'Phone bank 3', 'Phone bank 4']);
    });

    it('applies a column filter', async () => {
      const filterModel = { name: { op: 'startsWith', value: 'Canv' } };
      expect(await run('volunteer_events', { filterModel })).toEqual(['Canvass']);
    });

    it('leaves past events out when nothing is filtered', async () => {
      const names = await run('volunteer_events', {});
      expect(names).toEqual(['Canvass', 'Phone bank 1', 'Phone bank 2', 'Phone bank 3', 'Phone bank 4']);
    });

    it('holds only past events when the archive is exported', async () => {
      expect(await run('volunteer_events', { includeArchived: true })).toEqual(['Phone bank (over)']);
    });
  });

  // F4:GRID-2. Rows ticked on several pages of a grid arrive as ids.
  describe('an export of selected rows', () => {
    const idsOf = async (table: string, names: string[]): Promise<string[]> => {
      const rows = await db
        .selectFrom(table)
        .select(['id', 'name'])
        .where('tenant_id', '=', tenantId)
        .where('name', 'in', names)
        .execute();
      const idOf = new Map(rows.map((row: { id: string; name: string }) => [row.name, String(row.id)]));
      return names.map((name) => String(idOf.get(name)));
    };

    it('holds exactly the rows asked for, across several batches', async () => {
      await addTasks([1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `Task ${n}` })));
      const wanted = ['Task 7', 'Task 1', 'Task 3', 'Task 4', 'Task 6'];
      const ids = await idsOf('tasks', wanted);
      expect(await run('tasks', {}, 'name', [...ids, ids[0] ?? ''])).toEqual([...wanted].sort());
      expect(await lastExport()).toMatchObject({ status: 'completed', row_count: 5 });
    });

    it('never holds a row of another workspace', async () => {
      const otherTenant = rand();
      await db.insertInto('tenants').values({ id: otherTenant, name: 'Other workspace' }).execute();
      const foreign = await db
        .insertInto('tasks')
        .values({ name: 'Foreign', status: 'todo', ...audit, tenant_id: otherTenant })
        .returning('id')
        .executeTakeFirstOrThrow();
      await addTasks([{ name: 'Mine' }]);
      try {
        const [mine] = await idsOf('tasks', ['Mine']);
        expect(await run('tasks', {}, 'name', [String(foreign.id), String(mine)])).toEqual(['Mine']);
      } finally {
        await db.deleteFrom('tasks').where('tenant_id', '=', otherTenant).execute();
        await db.deleteFrom('tenants').where('id', '=', otherTenant).execute();
      }
    });

    it('holds only the assigned campaign of a member who works in one', async () => {
      await addNewsletters([
        { name: 'Office letter', campaign_id: officeId },
        { name: 'Election letter', campaign_id: electionId },
      ]);
      const ids = await idsOf('newsletters', ['Office letter', 'Election letter']);
      expect(await run('newsletters', {}, 'name', ids)).toEqual(['Election letter', 'Office letter']);
      await db
        .updateTable('authusers')
        .set({ role: 'user', campaign_id: electionId })
        .where('id', '=', userId)
        .execute();
      expect(await run('newsletters', {}, 'name', ids)).toEqual(['Election letter']);
    });

    it('leaves out a task archived since it was ticked', async () => {
      await addTasks([{ name: 'Open' }, { name: 'Gone', status: 'archived' }]);
      const ids = await idsOf('tasks', ['Open', 'Gone']);
      expect(await run('tasks', {}, 'name', ids)).toEqual(['Open']);
    });
  });

  it('applies the search to companies across several batches', async () => {
    await db
      .insertInto('companies')
      .values(['Maple 1', 'Maple 2', 'Maple 3', 'Maple 4', 'Oak'].map((name) => ({ name, ...audit })))
      .execute();
    const names = await run('companies', { searchStr: 'maple' });
    expect(names).toEqual(['Maple 1', 'Maple 2', 'Maple 3', 'Maple 4']);
  });

  it('applies the People filter to companies', async () => {
    const add = async (table: string, values: Record<string, unknown>): Promise<string> => {
      const row = await db
        .insertInto(table)
        .values({ ...values, ...audit })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const household_id = await add('households', {});
    const company_id = await add('companies', { name: 'Staffed' });
    const empty = ['Empty 1', 'Empty 2', 'Empty 3', 'Empty 4'];
    for (const name of empty) await add('companies', { name });
    await add('persons', { household_id, company_id, first_name: 'Ada' });
    const people = (op: string, value: string) => ({ filterModel: { persons_count: { op, value } } });
    expect(await run('companies', people('isEmpty', ''))).toEqual(empty);
    expect(await run('companies', people('gt', '0'))).toEqual(['Staffed']);
    await expect(run('companies', people('gt', 'many'))).rejects.toThrow('persons_count');
  });

  it.each([{}, { includeArchived: false }, { searchStr: 'example.com' }])(
    'leaves deleted users out of an export of users, as the Users page does (%o)',
    async (options) => {
      for (const [first_name, deleted_at] of [
        ['Current', null],
        ['Deleted', PAST],
      ]) {
        await db
          .insertInto('authusers')
          .values({
            email: `${String(first_name)}-${userId}@example.com`,
            password: 'x',
            first_name,
            verified: true,
            role: 'user',
            deleted_at,
            ...audit,
          })
          .execute();
      }
      expect(await run('authusers', options, 'first_name')).toEqual(['Current', 'Exporter']);
    },
  );

  it.each(['persons', 'households'])('applies a filter on one boundary map to %s', async (table) => {
    const set = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: 'wards',
        label: 'Wards',
        jurisdiction: 'ca_municipal',
        role: 'seat_area',
        source: 'drawn',
        createdby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const ward of ['Ward 4', 'Ward 5']) {
      const household = await db
        .insertInto('households')
        .values({ notes: ward, ...audit })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('household_districts')
        .values({ tenant_id: tenantId, household_id: household.id, set_id: set.id, name: ward })
        .execute();
      await db
        .insertInto('persons')
        .values({ household_id: household.id, first_name: 'A', notes: ward, ...audit })
        .execute();
    }
    const field = `area_set_${set.id}`;
    // A households file also carries one column per boundary map.
    const line = (ward: string): string[] => [table === 'households' ? `${ward},${ward}` : ward];
    expect(await run(table, { filterModel: { [field]: { value: 'Ward 4' } } }, 'notes')).toEqual(line('Ward 4'));
    const rule = { conjunction: 'AND', rules: [{ field, op: 'equals', value: 'Ward 5' }] };
    expect(await run(table, { advancedFilterModel: rule }, 'notes')).toEqual(line('Ward 5'));
  });

  it.each([
    ['persons', { staffStatus: ['active'] }, 'staff status'],
    ['households', { volunteerStatus: ['active'] }, 'volunteer status'],
    ['companies', { tags: ['donor'] }, 'tags'],
    ['tasks', { listId: '1' }, 'list'],
    ['tags', { includeArchived: true }, 'archived records'],
    [
      'lists',
      { advancedFilterModel: { conjunction: 'AND', rules: [{ field: 'name', op: 'equals', value: 'x' }] } },
      'name',
    ],
    ['tags', { filterModel: { color: { value: 'red' } } }, 'color'],
    ['tags', { filterModel: { name: { op: 'isEmpty', value: '' } } }, 'name'],
    ['persons', { filterModel: { seat_status: { value: 'in' } } }, 'seat_status'],
    ['persons', { filterModel: { area_set_999999999: { value: 'Ward 4' } } }, 'area_set_999999999'],
    ['user_activity', { tags: ['donor'] }, 'tags'],
  ])('fails, and writes no file, when %s cannot apply %o', async (table, options, named) => {
    const err: unknown = await run(table, options).catch((reason: unknown) => reason);
    expect(errorMessageOf(err)).toContain(named);
    expect(StorageService.prototype.uploadStream).not.toHaveBeenCalled();
    // What the worker does when no attempt is left.
    await exportFailureHook.onPermanentFailure({
      cause: 'attempts-exhausted',
      db,
      err,
      errorMsg: errorMessageOf(err),
      jobId: '1',
      payload: { type: 'export_csv', export_id: (await lastExport()).id, tenant_id: tenantId },
      rowMarkedFailed: true,
    });
    const saved = await lastExport();
    expect(saved.status).toBe('failed');
    expect(saved.error).toContain(named);
  });

  describe('the declared filters', () => {
    /** A value no seeded row has, for the columns where plain text is not a legal value. */
    const OTHER_VALUE: Record<string, unknown> = {
      team_id: '999999999',
      team_captain_id: '999999999',
      team_lead_user_id: '999999999',
      verified: false,
      status: 'archived',
      priority: 'low',
      role: 'owner',
      persons_count: '999',
      donation_scope: 'one-time',
    };
    /** The operator of a column that has no default one. */
    const OPERATOR: Record<string, string> = { persons_count: 'equals' };

    /** One row in every export table, so an ignored filter shows up as a row in the file. */
    async function seedOneRowEach(): Promise<void> {
      const household = await db
        .insertInto('households')
        .values({ city: 'Ottawa', ...audit })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('persons')
        .values({ household_id: household.id, first_name: 'Ada', ...audit })
        .execute();
      await db
        .insertInto('companies')
        .values({ name: 'Maple', ...audit })
        .execute();
      await db
        .insertInto('tags')
        .values({ name: `t-${tenantId}`, ...audit })
        .execute();
      await db
        .insertInto('teams')
        .values({ name: 'Crew', ...audit })
        .execute();
      await db
        .insertInto('workflows')
        .values({ name: 'Welcome', trigger_type: 'manual', ...audit })
        .execute();
      await db
        .insertInto('lists')
        .values({ name: 'Donors', object: 'people', campaign_id: officeId, ...audit })
        .execute();
      await db
        .insertInto('web_forms')
        .values({ name: 'Join', slug: `f-${tenantId}`, campaign_id: officeId, ...audit })
        .execute();
      const pledge = await db
        .insertInto('donation_pledges')
        .values({ monthly_amount: 500, campaign_id: officeId, ...audit })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: officeId,
          pledge_id: pledge.id,
          amount: 500,
          currency: 'CAD',
          status: 'succeeded',
        })
        .execute();
      await addTasks([{ name: 'Call', priority: 'high' }]);
      await addNewsletters([{ name: 'Spring', campaign_id: officeId, status: 'draft' }]);
      await addEvents([{ name: 'Canvass', end_time: FUTURE }]);
    }

    it('covers every table that can be exported', () => {
      expect(Object.keys(EXPORT_FILTER_SUPPORT).sort()).toEqual([...ALLOWED_EXPORT_TABLES].sort());
    });

    it('are each applied by the export of their table', async () => {
      await seedOneRowEach();
      const ignored: string[] = [];
      for (const [table, support] of Object.entries(EXPORT_FILTER_SUPPORT)) {
        if (table === 'user_activity') continue;
        expect(await run(table, {}, 'id'), table).toHaveLength(1);
        const requests: [string, Record<string, unknown>][] = [['searchStr', { searchStr: 'zz-none' }]];
        for (const column of Object.keys(support.columns)) {
          const filter = { op: OPERATOR[column], value: OTHER_VALUE[column] ?? 'zz-none' };
          requests.push([column, { filterModel: { [column]: filter } }]);
        }
        for (const [fields, rule] of [
          [support.ruleFields, { op: 'equals', value: 'zz-none' }],
          [support.numericRuleFields, { op: 'lt', value: -1 }],
        ] as const) {
          for (const field of fields) {
            requests.push([
              `rule ${field}`,
              { advancedFilterModel: { conjunction: 'AND', rules: [{ field, ...rule }] } },
            ]);
          }
        }
        for (const option of support.options) {
          const value = option === 'includeArchived' ? true : option === 'listId' ? '999999999' : ['zz-none'];
          requests.push([option, { [option]: value }]);
        }
        for (const [name, options] of requests) {
          if ((await run(table, options, 'id')).length > 0) ignored.push(`${table}: ${name}`);
        }
      }
      expect(ignored).toEqual([]);
    }, 60_000);

    it('do not refuse a filter that has no value', async () => {
      await addTasks([{ name: 'Call' }]);
      const options = { tags: [], listId: '', filterModel: { color: { value: ' ' } }, includeArchived: false };
      expect(await run('tasks', options)).toEqual(['Call']);
    });
  });
});
