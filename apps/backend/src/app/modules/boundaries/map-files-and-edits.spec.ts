import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { BaseRepository } from '../../lib/base.repo';
import { invalidateBoundarySetCache } from '../../lib/gis/boundary-store';
import { StorageService } from '../../lib/storage.service';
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

  async function storedFile(): Promise<string> {
    const row = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'wards.geojson',
        mime_type: 'application/geo+json',
        size_bytes: 400,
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
    const download = vi.spyOn(StorageService.prototype, 'download');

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
