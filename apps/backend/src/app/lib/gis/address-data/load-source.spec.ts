import { ADDRESS_DATA_CREDITS } from '@common';
import type { Kysely } from 'kysely';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../base.repo';
import type { RawAddress } from './load-source';
import { replaceSource, toAddressPoint } from './load-source';
import { readSource } from './read-source';
import { ADDRESS_SOURCES, type AddressSource } from './sources';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the protected connection, as other specs read it
const db = (BaseRepository as any)._db as Kysely<Models>;

/** Real entries under a slug no real load uses: the other specs share this database. */
function spec(slug: string, changes: Partial<AddressSource> = {}): AddressSource {
  const source = ADDRESS_SOURCES.find((entry) => entry.slug === slug);
  if (!source) throw new Error(`No source ${slug}`);
  return { ...source, slug: 'spec-load', minimum: 1, ...changes } as unknown as AddressSource;
}

const stored = () =>
  db
    .selectFrom('address_points as p')
    .innerJoin('address_sources as s', 's.slug', 'p.source')
    .select(['p.street_number', 'p.street', 'p.places', 'p.postal_code', 'p.lat', 's.point_count'])
    .where('p.source', '=', 'spec-load')
    .orderBy('p.street_number')
    .execute();

const removeSource = () => db.deleteFrom('address_sources').where('slug', '=', 'spec-load').execute();
beforeEach(removeSource);
afterEach(async () => {
  vi.unstubAllGlobals();
  await removeSource();
});

it('credits every source once', () => {
  expect(ADDRESS_SOURCES.map((source) => source.slug).sort()).toEqual(
    ADDRESS_DATA_CREDITS.map((credit) => credit.slug).sort(),
  );
});

describe('toAddressPoint', () => {
  const row = (slug: string, values: Record<string, unknown>, lat = 45, lng = -75) =>
    toAddressPoint(spec(slug).fields, { values, lat, lng });

  it('reads one field with the whole address', () => {
    expect(
      row('york', { FULL_CIVIC_ADDR: '18 Main St N', MUNICIPALITY: 'Town of Newmarket', MAIL_POSTAL_CODE: 'L3Y 3Y9' }),
    ).toEqual({
      street_number: '18',
      street: 'MAIN ST N',
      places: ['NEWMARKET'],
      postal_code: 'L3Y3Y9',
      lat: 45,
      lng: -75,
    });
  });

  it('reads an address in parts', () => {
    const values = {
      Add_Number: 120,
      AddNum_Suf: 'A',
      St_PreDir: null,
      St_Name: 'Main',
      St_PosTyp: 'Street',
      Inc_Muni: 'Sarnia',
    };
    expect(row('lambton', values)).toMatchObject({ street_number: '120A', street: 'MAIN ST', places: ['SARNIA'] });
  });

  it('drops a row without a number, a street or a position', () => {
    expect(row('barrie', { FULLADDR: 'Main St' })).toBeNull();
    expect(row('barrie', { FULLADDR: '0 Main St' })).toBeNull();
    expect(row('barrie', { FULLADDR: null })).toBeNull();
    expect(row('barrie', { FULLADDR: '1 Main St' }, 0, 0)).toBeNull();
    expect(row('barrie', { FULLADDR: '1 Main St' }, NaN)).toBeNull();
  });
});

describe('replaceSource', () => {
  async function* rows(...addresses: string[]): AsyncGenerator<RawAddress> {
    for (const [index, FULLADDR] of addresses.entries()) {
      yield await Promise.resolve({ values: { FULLADDR }, lat: 44 + index / 100, lng: -79 });
    }
  }
  const numbers = async () => (await stored()).map((point) => point.street_number);

  it('replaces the addresses of the last load', async () => {
    expect(await replaceSource(db, spec('barrie'), rows('1 Main St', '2 Main St'))).toBe(2);
    expect(await replaceSource(db, spec('barrie'), rows('2 Main St', '3 Main St', '4 Main St'))).toBe(3);
    expect(await numbers()).toEqual(['2', '3', '4']);
    expect((await stored())[0]?.point_count).toBe(3);
  });

  it('keeps the old addresses when the file is too small or breaks off', async () => {
    await replaceSource(db, spec('barrie'), rows('1 Main St', '2 Main St'));

    await expect(replaceSource(db, spec('barrie', { minimum: 2 }), rows('9 Main St'))).rejects.toThrow('at least 2');
    async function* broken(): AsyncGenerator<RawAddress> {
      yield* rows('8 Main St');
      throw new Error('connection lost');
    }
    await expect(replaceSource(db, spec('barrie'), broken())).rejects.toThrow('connection lost');
    expect(await numbers()).toEqual(['1', '2']);
  });
});

describe('readSource', () => {
  it('reads every page of a map server and stops when some are missing', async () => {
    const features = ['1 Main St', '2 Main St', '3 Main St'].map((FULLADDR, i) => ({
      attributes: { FULLADDR },
      geometry: { x: -79, y: 44 + i },
    }));
    let count = 3;
    vi.stubGlobal('fetch', (input: string) => {
      const query = new URL(input).searchParams;
      let body: unknown = { maxRecordCount: 2, fields: [{ name: 'OID', type: 'esriFieldTypeOID' }] };
      if (query.has('returnCountOnly')) body = { count };
      else if (query.has('resultOffset')) {
        const offset = Number(query.get('resultOffset'));
        expect(query.get('orderByFields')).toBe('OID');
        body = { features: features.slice(offset, offset + Number(query.get('resultRecordCount'))) };
      }
      return Promise.resolve(new Response(JSON.stringify(body)));
    });

    expect(await replaceSource(db, spec('barrie'), readSource(spec('barrie'), undefined))).toBe(3);
    count = 4;
    await expect(replaceSource(db, spec('barrie'), readSource(spec('barrie'), undefined))).rejects.toThrow('3 of 4');
    expect(await stored()).toHaveLength(3);
  });

  it('reads the files of Statistics Canada from a folder, the building position first', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'address-data-'));
    try {
      const header =
        'LOC_GUID,APT_NO_LABEL,CIVIC_NO,CIVIC_NO_SUFFIX,OFFICIAL_STREET_NAME,OFFICIAL_STREET_TYPE,OFFICIAL_STREET_DIR,CSD_ENG_NAME,MAIL_MUN_NAME,MAIL_POSTAL_CODE,BG_LATITUDE,BG_LONGITUDE,BF_REPPOINT_LATITUDE,BF_REPPOINT_LONGITUDE';
      await writeFile(
        path.join(folder, 'Address_35_part_1.csv'),
        `\uFEFF${header}\na,1,10,,MAIN,ST,N,Ottawa,NEPEAN,K1A0A1,45.1,-75,45.9,-75\na,2,10,,MAIN,ST,N,Ottawa,NEPEAN,K1A0A1,45.1,-75,45.9,-75\n`,
      );
      await writeFile(
        path.join(folder, 'Address_35_part_2.csv.gz'),
        gzipSync(
          `${header}\nb,,12,,MAIN,ST,N,Ottawa,NEPEAN,K1A0A1,,,45.9,-75\nc,,14,,MAIN,ST,N,Ottawa,NEPEAN,K1A0A1,,,,\n`,
        ),
      );
      await writeFile(
        path.join(folder, 'Address_24_part_1.csv'),
        `${header}\nd,,99,,X,ST,,Laval,LAVAL,H1A0A1,45,-73,,\n`,
      );

      // Two flats of one building are one row; a row without any position is left out.
      expect(await replaceSource(db, spec('statcan-on'), readSource(spec('statcan-on'), folder))).toBe(2);
      expect(await stored()).toMatchObject([
        { street_number: '10', street: 'MAIN ST N', places: ['OTTAWA', 'NEPEAN'], postal_code: 'K1A0A1', lat: 45.1 },
        { street_number: '12', lat: 45.9 },
      ]);
    } finally {
      await rm(folder, { recursive: true });
    }
  });
});
