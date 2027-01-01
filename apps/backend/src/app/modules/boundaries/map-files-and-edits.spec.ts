import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import {
  BOUNDARY_TOTAL_MAX_BYTES,
  BOUNDARY_UPLOAD_MAX_BYTES,
  BOUNDARY_UPLOAD_MAX_POINTS,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { BaseRepository } from '../../lib/base.repo';
import { invalidateBoundarySetCache } from '../../lib/gis/boundary-store';
import { StorageService } from '../../lib/storage.service';
import { NoFreeSlotError, WorkSlots } from '../../lib/work-slots';
import { BoundariesController } from './controller';
import { BoundaryFeaturesRepo } from './repositories/boundary-features.repo';

/** Reading an uploaded map file, and saving changes to its areas. */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const ring = (x: number, y: number, size: number): number[][] => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
];
const area = (NAME: string, coordinates: number[][][]) => ({
  type: 'Feature',
  properties: { NAME },
  geometry: { type: 'Polygon', coordinates },
});

describe('map files and area edits', () => {
  const controller = new BoundariesController();
  let tenantId: string;
  let userId: string;
  let auth: IAuthKeyPayload;

  const uploadFields = { label: 'Wards', jurisdiction: 'other', role: 'seat_area', name_property: 'NAME' } as const;

  async function storedFile(size_bytes: number | null = 400): Promise<string> {
    const row = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'wards.geojson',
        mime_type: 'application/geo+json',
        size_bytes,
        storage_key: `uploads/${tenantId}/${rand()}.geojson`,
        uploaded_by: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'sess' };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Map files' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `maps-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    invalidateBoundarySetCache();
    for (const table of [
      'background_jobs',
      'user_activity',
      'boundary_features',
      'boundary_sets',
      'files',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('reads an uploaded file that starts with a byte order mark', async () => {
    const text = JSON.stringify({ type: 'FeatureCollection', features: [area('Ward 1', [ring(-76, 45, 1)])] });
    const download = vi.spyOn(StorageService.prototype, 'readHead');

    // Control: the same file without the mark.
    download.mockResolvedValueOnce(Buffer.from(text, 'utf8'));
    expect((await controller.uploadSet(auth, { ...uploadFields, file_id: await storedFile() })).feature_count).toBe(1);

    const withMark = Buffer.from(`\uFEFF${text}`, 'utf8');
    // What the upload page does with the same bytes: File.text() decodes UTF-8 and drops the mark.
    expect(JSON.parse(new TextDecoder().decode(withMark)).features).toHaveLength(1);
    download.mockResolvedValueOnce(withMark);
    const outcome = await controller
      .uploadSet(auth, { ...uploadFields, label: 'Wards 2', file_id: await storedFile() })
      .then((set) => `added ${set.feature_count}`)
      .catch((err: Error) => err.message);
    expect(outcome).toBe('added 1');
  });

  it('says that the coordinates are the problem when a file is not in degrees', async () => {
    // Web Mercator metres, as many city portals publish.
    const geojson = { type: 'FeatureCollection', features: [area('Ward 1', [ring(-8_430_000, 5_680_000, 1_000)])] };
    const message = await controller
      .uploadSet(auth, { ...uploadFields, geojson })
      .then(() => 'added')
      .catch((err: Error) => err.message);
    expect(message).toContain('not in degrees');
    expect(message).not.toContain('None of the shapes in that file are areas');
  });

  it('refuses a file in which some of the outlines are not in degrees', async () => {
    const geojson = {
      type: 'FeatureCollection',
      features: [area('Ward 1', [ring(-76, 45, 1)]), area('Ward 2', [ring(-8_430_000, 5_680_000, 1_000)])],
    };
    await expect(controller.uploadSet(auth, { ...uploadFields, geojson })).rejects.toThrow('not in degrees');
  });

  it('says that the outlines are broken when that is the problem', async () => {
    const geojson = { type: 'FeatureCollection', features: [area('Ward 1', [ring(-76, 45, 1).slice(0, 2)])] };
    await expect(controller.uploadSet(auth, { ...uploadFields, geojson })).rejects.toThrow(/outline/);
  });

  it('says how many areas were left out because their outline cannot be read', async () => {
    const brokenArea = (name: string) => area(name, [ring(-76, 45, 1).slice(0, 2)]);
    const point = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-76, 45] } };
    const upload = (features: unknown[]) =>
      controller.uploadSet(auth, { ...uploadFields, geojson: { type: 'FeatureCollection', features } });
    const whole = area('Ward 1', [ring(-76, 45, 1)]);
    expect(await upload([whole, brokenArea('Ward 2'), brokenArea('Ward 3'), point])).toMatchObject({
      feature_count: 1,
      unreadable_count: 2,
    });
    expect((await upload([whole, point])).unreadable_count).toBe(0);
  });

  it('still leaves out points, lines and shapes without coordinates', async () => {
    const shape = (geometry: unknown) => ({ type: 'Feature', properties: { NAME: 'X' }, geometry });
    const others = [
      shape({ type: 'Point', coordinates: [-8_430_000, 5_680_000] }),
      shape({ type: 'Polygon', coordinates: [] }),
      shape(null),
    ];
    const geojson = { type: 'FeatureCollection', features: [area('Ward 1', [ring(-76, 45, 1)]), ...others] };
    expect((await controller.uploadSet(auth, { ...uploadFields, geojson })).feature_count).toBe(1);
    await expect(
      controller.uploadSet(auth, { ...uploadFields, geojson: { type: 'FeatureCollection', features: others } }),
    ).rejects.toThrow('None of the shapes in that file are areas');
  });

  it('keeps both changes when an area is renamed while its new outline is being saved', async () => {
    const set = await controller.createDrawnSet(auth, { label: 'Wards', jurisdiction: 'other', role: 'seat_area' });
    const geometry = { type: 'Polygon', coordinates: [ring(-76, 45, 1)] } as BoundaryGeometryType;
    const reshaped = { type: 'Polygon', coordinates: [ring(-76, 45, 2)] } as BoundaryGeometryType;
    const feature = await controller.addFeature(auth, { set_id: set.id, name: 'Ward 1', geometry });

    // Two requests that overlap: both have read the area before either has written it.
    const read = BoundaryFeaturesRepo.prototype.findById;
    let reads = 0;
    let bothHaveRead: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => (bothHaveRead = resolve));
    vi.spyOn(BoundaryFeaturesRepo.prototype, 'findById').mockImplementation(async function (
      this: BoundaryFeaturesRepo,
      ...args: Parameters<typeof read>
    ) {
      const row = await read.apply(this, args);
      if (++reads === 2) bothHaveRead();
      await barrier;
      return row;
    });

    await Promise.all([
      controller.updateFeature(auth, feature.id, { geometry: reshaped }),
      controller.updateFeature(auth, feature.id, { name: 'Riverside' }),
    ]);

    const stored = await db
      .selectFrom('boundary_features')
      .select(['name', 'geometry'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', feature.id)
      .executeTakeFirstOrThrow();
    expect({ name: stored.name, geometry: stored.geometry }).toEqual({ name: 'Riverside', geometry: reshaped });
  });

  describe('how large a file may be', () => {
    const oneArea = JSON.stringify(area('Ward 1', [ring(-76, 45, 1)]));
    const outcomeOf = async (file: Buffer, sizeBytes: number | null = file.length): Promise<string> => {
      vi.spyOn(StorageService.prototype, 'readHead').mockImplementation((_key, count) =>
        Promise.resolve(file.subarray(0, count)),
      );
      return controller
        .uploadSet(auth, { ...uploadFields, file_id: await storedFile(sizeBytes) })
        .then((set) => `added ${set.feature_count}`)
        .catch((err: Error) => err.message);
    };
    /** A map of one area, with more JSON beside it. */
    const withMember = (json: string) =>
      Buffer.from(`{"type":"FeatureCollection","features":[${oneArea}],"extra":${json}}`, 'utf8');

    it('refuses more than 20 MB, also when the recorded size is 0 or missing', async () => {
      const start = `{"type":"FeatureCollection","features":[${oneArea}]}`;
      const atLimit = Buffer.from(start.padEnd(BOUNDARY_UPLOAD_MAX_BYTES), 'utf8');
      const overLimit = Buffer.from(start.padEnd(BOUNDARY_UPLOAD_MAX_BYTES + 1), 'utf8');
      const limit = /^A map file can be at most 20 MB/;
      for (const recorded of [0, null]) {
        expect(await outcomeOf(atLimit, recorded)).toBe('added 1');
        expect(await outcomeOf(overLimit, recorded)).toMatch(limit);
      }
      // A recorded size over the limit is enough: nothing is read from storage.
      vi.mocked(StorageService.prototype.readHead).mockClear();
      expect(await outcomeOf(atLimit, BOUNDARY_UPLOAD_MAX_BYTES + 1)).toMatch(limit);
      expect(StorageService.prototype.readHead).not.toHaveBeenCalled();
    });

    it('never asks storage for more than one byte past the limit', async () => {
      const read = vi.spyOn(StorageService.prototype, 'readHead').mockResolvedValue(withMember('1'));
      await controller.uploadSet(auth, { ...uploadFields, file_id: await storedFile(0) });
      expect(read.mock.calls.map(([, count]) => count)).toEqual([BOUNDARY_UPLOAD_MAX_BYTES + 1]);
    });

    it('refuses more than a million points before it reads the file as JSON', async () => {
      const others = BOUNDARY_UPLOAD_MAX_POINTS - 5; // The area itself has five.
      expect(await outcomeOf(withMember(`[${'[1,2],'.repeat(others - 1)}[1,2]]`))).toBe('added 1');

      const parse = vi.spyOn(JSON, 'parse');
      const message = await outcomeOf(withMember(`[${'[1,2],'.repeat(others)}[1,2]]`));
      expect(message).toMatch(/at most 1,000,000 points, and this one has 1,000,001/);
      expect(parse.mock.calls.filter(([text]) => String(text).includes('FeatureCollection'))).toEqual([]);
    });

    it('refuses a file of very many small values', async () => {
      // Each object counts twice: the object, and the comma after it.
      expect(await outcomeOf(withMember(`[${'{},'.repeat(2_200_000)}{}]`))).toBe('added 1');
      expect(await outcomeOf(withMember(`[${'{},'.repeat(2_260_000)}{}]`))).toMatch(/too many separate values/);
    });

    it('refuses an area of more than 50,000 points', async () => {
      const outline = (points: number) =>
        Buffer.from(
          `{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"Polygon","coordinates":[[${'[1,2],'.repeat(points - 1)}[1,2]]]}}]}`,
          'utf8',
        );
      expect(await outcomeOf(outline(50_000))).toBe('added 1');
      expect(await outcomeOf(outline(50_001))).toMatch(/One area in that file has 50,001 points/);
    });

    it('stores the outline without the other members a file has beside it', async () => {
      const feature = area('Ward 1', [ring(-76, 45, 1)]);
      const geometry = { ...feature.geometry, crs: 'EPSG:4326' };
      const geojson = { type: 'FeatureCollection', features: [{ ...feature, geometry }] };
      const set = await controller.uploadSet(auth, { ...uploadFields, geojson });
      const { features } = await controller.listFeatures(auth, set.id);
      expect(features.map((stored) => stored.geometry)).toEqual([feature.geometry]);
    });

    it('reads one uploaded file at a time', async () => {
      const reading: string[] = [];
      const finish: (() => void)[] = [];
      vi.spyOn(StorageService.prototype, 'readHead').mockImplementation((key) => {
        reading.push(key);
        return new Promise((resolve) => finish.push(() => resolve(withMember('1'))));
      });
      const fileIds = [await storedFile(), await storedFile()];
      const uploads = fileIds.map((file_id, i) =>
        controller.uploadSet(auth, { ...uploadFields, label: `Wards ${i}`, file_id }),
      );
      await vi.waitFor(() => expect(reading).toHaveLength(1));
      // Time enough for the second upload to get as far as the first did.
      await controller.listSets(auth);
      await controller.listSets(auth);
      expect(reading).toHaveLength(1);
      finish[0]?.();
      await vi.waitFor(() => expect(reading).toHaveLength(2));
      finish[1]?.();
      expect((await Promise.all(uploads)).map((set) => set.feature_count)).toEqual([1, 1]);
    });

    it('asks to try again when the uploads before it take too long', async () => {
      const run = vi.spyOn(WorkSlots.prototype, 'run').mockRejectedValue(new NoFreeSlotError());
      const geojson = { type: 'FeatureCollection', features: [area('Ward 1', [ring(-76, 45, 1)])] };
      await expect(controller.uploadSet(auth, { ...uploadFields, geojson })).rejects.toMatchObject({
        status: 429,
        message: expect.stringMatching(/Wait a minute, then upload again/),
      });
      expect(run).toHaveBeenCalledWith(expect.any(Function), 30_000);
      expect(await controller.listSets(auth)).toEqual([]);
    });
  });

  describe('how much all maps of a workspace may hold', () => {
    const outline = (width: number) =>
      ({ type: 'Polygon', coordinates: [ring(-76, 45, width)] }) as BoundaryGeometryType;
    const sizeOf = (geometry: BoundaryGeometryType) => JSON.stringify(geometry).length;
    const newSet = () =>
      controller.createDrawnSet(auth, { label: `Wards ${rand()}`, jurisdiction: 'other', role: 'seat_area' });
    const upload = (...outlines: BoundaryGeometryType[]) =>
      controller.uploadSet(auth, {
        ...uploadFields,
        label: `Upload ${rand()}`,
        geojson: {
          type: 'FeatureCollection',
          features: outlines.map((geometry, i) => ({ type: 'Feature', properties: { NAME: `Area ${i}` }, geometry })),
        },
      });
    /** Makes the maps hold all but `room` bytes of what they may hold, besides what the test stores. */
    const leaveRoom = (room: number, onMeasured: () => Promise<void> = () => Promise.resolve()) => {
      const measured = BoundaryFeaturesRepo.prototype.totalBytes;
      vi.spyOn(BoundaryFeaturesRepo.prototype, 'totalBytes').mockImplementation(async function (
        this: BoundaryFeaturesRepo,
        ...args: Parameters<typeof measured>
      ) {
        const bytes = await measured.apply(this, args);
        await onMeasured();
        return BOUNDARY_TOTAL_MAX_BYTES - room + bytes;
      });
    };
    const refusal = /at most 100 MB together, and yours take 100\.0 MB now/;
    const storedAreas = async () =>
      Number(
        (
          await db
            .selectFrom('boundary_features')
            .select((eb) => eb.fn.countAll().as('count'))
            .where('tenant_id', '=', tenantId)
            .executeTakeFirstOrThrow()
        ).count,
      );

    it('is the total of the outlines of this workspace', async () => {
      const total = () => db.transaction().execute((trx) => new BoundaryFeaturesRepo().totalBytes(tenantId, trx));
      expect(await total()).toBe(0);
      const set = await newSet();
      await controller.addFeature(auth, { set_id: set.id, name: 'Ward 1', geometry: outline(1) });
      await upload(outline(2), outline(0.123456));
      expect(await total()).toBe([outline(1), outline(2), outline(0.123456)].reduce((sum, o) => sum + sizeOf(o), 0));
      // A published map and an imported one have no outlines of the workspace's own.
      await db
        .insertInto('boundary_sets')
        .values({
          tenant_id: tenantId,
          slug: 'published',
          label: 'Published',
          jurisdiction: 'other',
          role: 'seat_area',
          source: 'bundled',
          feature_count: 343,
          createdby_id: userId,
        })
        .execute();
      expect(await total()).toBe([outline(1), outline(2), outline(0.123456)].reduce((sum, o) => sum + sizeOf(o), 0));
    });

    it('accepts an upload that fits exactly, and stores nothing of one that does not', async () => {
      const outlines = [outline(1), outline(2)];
      const size = outlines.reduce((sum, o) => sum + sizeOf(o), 0);
      leaveRoom(size - 1);
      await expect(upload(...outlines)).rejects.toThrow(refusal);
      expect(await controller.listSets(auth)).toEqual([]);
      expect(await storedAreas()).toBe(0);

      vi.restoreAllMocks();
      leaveRoom(size);
      expect((await upload(...outlines)).feature_count).toBe(2);
    });

    it('holds for an area that is drawn', async () => {
      const set = await newSet();
      const add = () => controller.addFeature(auth, { set_id: set.id, name: 'Ward 1', geometry: outline(1) });
      leaveRoom(sizeOf(outline(1)) - 1);
      await expect(add()).rejects.toThrow(refusal);
      expect(await storedAreas()).toBe(0);
      vi.restoreAllMocks();
      leaveRoom(sizeOf(outline(1)));
      await add();
      expect(await storedAreas()).toBe(1);
    });

    it('holds for an outline that grows, not for one that shrinks or a new name', async () => {
      const set = await newSet();
      const [small, large] = [outline(1), outline(1.23456)];
      const area = await controller.addFeature(auth, { set_id: set.id, name: 'Ward 1', geometry: small });
      const stored = sizeOf(small);
      const growth = sizeOf(large) - stored;
      expect(growth).toBeGreaterThan(0);

      leaveRoom(stored + growth - 1);
      await expect(controller.updateFeature(auth, area.id, { geometry: large })).rejects.toThrow(refusal);
      vi.restoreAllMocks();
      leaveRoom(stored + growth);
      expect((await controller.updateFeature(auth, area.id, { geometry: large })).geometry).toEqual(large);

      // Far over the limit.
      vi.restoreAllMocks();
      leaveRoom(-1_000_000);
      await controller.updateFeature(auth, area.id, { name: 'Ward 2' });
      expect(await controller.updateFeature(auth, area.id, { geometry: small })).toMatchObject({
        name: 'Ward 2',
        geometry: small,
      });
    });

    it('is not passed by two changes at the same time', async () => {
      const set = await newSet();
      const size = sizeOf(outline(1));
      // The first to measure goes on when the other has measured too, or waits for its turn to do so.
      let measured = 0;
      const isOtherWaiting = async () => {
        const { rows } = await sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(db);
        return rows.length > 0;
      };
      // Room for one of the two.
      leaveRoom(size + 10, async () => {
        measured++;
        while (measured < 2 && !(await isOtherWaiting()));
      });
      const results = await Promise.allSettled(
        ['Ward 1', 'Ward 2'].map((name) => controller.addFeature(auth, { set_id: set.id, name, geometry: outline(1) })),
      );
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await storedAreas()).toBe(1);
    });
  });

  describe('what a changed map does to the homes on it', () => {
    const matchJobs = async (): Promise<{ set_id: string | null; scope: string }[]> => {
      const rows = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenantId)
        .orderBy('id')
        .execute();
      return rows
        .map((row) => row.payload as unknown as { type: string; set_id: string | null; scope: string })
        .filter((payload) => payload.type === 'match_boundaries')
        .map(({ set_id, scope }) => ({ set_id, scope }));
    };
    const forgetJobs = () => db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    const twoWards = async () => {
      const set = await controller.createDrawnSet(auth, { label: 'Wards', jurisdiction: 'other', role: 'seat_area' });
      const square = (x: number) => ({ type: 'Polygon', coordinates: [ring(x, 45, 1)] }) as BoundaryGeometryType;
      const first = await controller.addFeature(auth, { set_id: set.id, name: 'Ward 1', geometry: square(-76) });
      const second = await controller.addFeature(auth, { set_id: set.id, name: 'Ward 2', geometry: square(-74) });
      await forgetJobs();
      return { setId: set.id, first, second };
    };
    const areas = async (setId: string) => ({
      names: (
        await db
          .selectFrom('boundary_features')
          .select('name')
          .where('tenant_id', '=', tenantId)
          .where('set_id', '=', setId)
          .orderBy('name')
          .execute()
      ).map((row) => row.name),
      count: Number(
        (
          await db
            .selectFrom('boundary_sets')
            .select('feature_count')
            .where('tenant_id', '=', tenantId)
            .where('id', '=', setId)
            .executeTakeFirstOrThrow()
        ).feature_count,
      ),
    });

    it('has the homes placed again when an area is added or redrawn', async () => {
      const { setId, first } = await twoWards();
      const geometry = { type: 'Polygon', coordinates: [ring(-72, 45, 1)] } as BoundaryGeometryType;
      await controller.addFeature(auth, { set_id: setId, name: 'Ward 3', geometry });
      expect(await areas(setId)).toEqual({ names: ['Ward 1', 'Ward 2', 'Ward 3'], count: 3 });
      expect(await matchJobs()).toEqual([{ set_id: setId, scope: 'all' }]);
      await forgetJobs();
      await controller.updateFeature(auth, first.id, { geometry });
      expect(await matchJobs()).toEqual([{ set_id: setId, scope: 'all' }]);
    });

    it('removes a deleted area, corrects the number of areas, and has the homes placed again', async () => {
      const { setId, first } = await twoWards();
      await controller.deleteFeature(auth, first.id);
      expect(await areas(setId)).toEqual({ names: ['Ward 2'], count: 1 });
      expect(await matchJobs()).toEqual([{ set_id: setId, scope: 'all' }]);
      await expect(controller.deleteFeature(auth, first.id)).rejects.toThrow(/couldn’t find that area/);
    });

    it('does not take an area out of a published map', async () => {
      const { setId, first } = await twoWards();
      await db
        .updateTable('boundary_sets')
        .set({ source: 'bundled' })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', setId)
        .execute();
      await expect(controller.deleteFeature(auth, first.id)).rejects.toThrow(/can’t be edited one by one/);
      expect(await areas(setId)).toEqual({ names: ['Ward 1', 'Ward 2'], count: 2 });
      expect(await matchJobs()).toEqual([]);
    });

    it('places the homes again on request, on one map or on all, once however often it is asked', async () => {
      const { setId } = await twoWards();
      await controller.requestRematch(auth, setId);
      await controller.requestRematch(auth, setId);
      await controller.requestRematch(auth, null);
      expect(await matchJobs()).toEqual([
        { set_id: setId, scope: 'all' },
        { set_id: null, scope: 'all' },
      ]);
      await expect(controller.requestRematch(auth, '1')).rejects.toThrow(/couldn’t find/);
    });
  });
});
