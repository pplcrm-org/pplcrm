import { parse } from 'csv-parse';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import type { RawAddress } from './load-source';
import type { AddressSource } from './sources';

/** Reads an official file row by row. Only `address-data-cli.ts` uses this; the server never downloads one. */

type Of<K extends AddressSource['kind']> = Extract<AddressSource, { kind: K }>;

const REQUEST_TIMEOUT_MS = 90_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const ATTEMPTS = 4;
const RETRY_DELAY_MS = 3000;
/** Pages asked for at the same time. These are small public servers. */
const PARALLEL_PAGES = 4;
const MAX_PAGE_SIZE = 2000;

export function readSource(source: AddressSource, folder: string | undefined): AsyncIterable<RawAddress> {
  switch (source.kind) {
    case 'arcgis':
      return readArcgis(source);
    case 'csv':
      return readCatalogueCsv(source);
    case 'folder':
      if (!folder) throw new Error(`${source.slug} is read from a folder: add --folder=<the unpacked download>`);
      return readFolder(source, folder);
    default: {
      const unknown: never = source;
      throw new Error(`Unknown kind of source: ${JSON.stringify(unknown)}`);
    }
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

async function getJson(url: string): Promise<Record<string, unknown>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const body: unknown = await response.json();
      // ArcGIS answers a failed query with status 200 and an `error` in the body.
      if (!response.ok || !isObject(body) || body['error']) throw new Error(`HTTP ${response.status}`);
      return body;
    } catch (err) {
      if (attempt === ATTEMPTS) throw new Error(`No answer from ${url}`, { cause: err });
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
    }
  }
}

async function* readArcgis(source: Of<'arcgis'>): AsyncGenerator<RawAddress> {
  const where = source.where ?? '1=1';
  const query = (parameters: Record<string, string>): string =>
    `${source.url}/query?${new URLSearchParams({ where, f: 'json', ...parameters }).toString()}`;

  const layer = await getJson(`${source.url}?f=json`);
  const idField = objectIdField(layer);
  const pageSize = Math.min(Number(layer['maxRecordCount']) || MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  const count = Number((await getJson(query({ returnCountOnly: 'true' })))['count']);
  const { address, number, numberSuffix, street = [], places = [], postalCode } = source.fields;
  const outFields = [address, number, numberSuffix, ...street, ...places, postalCode].filter((f) => f !== undefined);

  const offsets = Array.from({ length: Math.ceil(count / pageSize) }, (_, page) => page * pageSize);
  let received = 0;
  for (let i = 0; i < offsets.length; i += PARALLEL_PAGES) {
    const pages = await Promise.all(
      offsets.slice(i, i + PARALLEL_PAGES).map((offset) =>
        getJson(
          query({
            outFields: outFields.join(','),
            orderByFields: idField,
            outSR: '4326',
            resultOffset: String(offset),
            resultRecordCount: String(pageSize),
          }),
        ),
      ),
    );
    for (const feature of pages.flatMap((page) => (Array.isArray(page['features']) ? page['features'] : []))) {
      received++;
      if (!isObject(feature) || !isObject(feature['attributes']) || !isObject(feature['geometry'])) continue;
      const { x, y } = feature['geometry'];
      yield { values: feature['attributes'], lat: Number(y), lng: Number(x) };
    }
  }
  if (received < count) throw new Error(`${source.slug}: received ${received} of ${count} addresses`);
}

function objectIdField(layer: Record<string, unknown>): string {
  const fields: unknown[] = Array.isArray(layer['fields']) ? layer['fields'] : [];
  const id = fields.find((field) => isObject(field) && field['type'] === 'esriFieldTypeOID');
  return isObject(id) && typeof id['name'] === 'string' ? id['name'] : 'OBJECTID';
}

async function* readCatalogueCsv(source: Of<'csv'>): AsyncGenerator<RawAddress> {
  const { result } = await getJson(source.packageUrl);
  const files: unknown[] = isObject(result) && Array.isArray(result['resources']) ? result['resources'] : [];
  const file = files.find((entry) => isObject(entry) && entry['name'] === source.fileName);
  if (!isObject(file) || typeof file['url'] !== 'string') throw new Error(`${source.slug}: no ${source.fileName}`);
  const response = await fetch(file['url'], { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`${source.slug}: HTTP ${response.status}`);

  for await (const values of csvRows(Readable.from(response.body))) {
    if (source.only && values[source.only.field] !== source.only.value) continue;
    const position = firstPosition(JSON.parse(values[source.geometry] || 'null'));
    if (position) yield { values, ...position };
  }
}

/** The position of a GeoJSON Point, or the first of a MultiPoint. */
function firstPosition(geometry: unknown): { lat: number; lng: number } | null {
  let position: unknown = isObject(geometry) ? geometry['coordinates'] : null;
  if (Array.isArray(position) && Array.isArray(position[0])) position = position[0];
  return Array.isArray(position) ? { lat: Number(position[1]), lng: Number(position[0]) } : null;
}

async function* readFolder(source: Of<'folder'>, folder: string): AsyncGenerator<RawAddress> {
  const names = (await readdir(folder)).filter((name) => source.filePattern.test(name)).sort();
  if (names.length === 0) throw new Error(`${source.slug}: no file like ${source.filePattern.source} in ${folder}`);
  for (const name of names) {
    for await (const values of csvRows(readFile(path.join(folder, name)))) {
      const found = source.positions.find(([lat, lng]) => values[lat] && values[lng]);
      if (found) yield { values, lat: Number(values[found[0]]), lng: Number(values[found[1]]) };
    }
  }
}

function readFile(file: string): Readable {
  const input = createReadStream(file);
  if (!file.toLowerCase().endsWith('.gz')) return input;
  const unpacked = createGunzip();
  input.on('error', (err) => unpacked.destroy(err));
  return input.pipe(unpacked);
}

function csvRows(input: Readable): AsyncIterable<Record<string, string>> {
  const parser = parse({ bom: true, columns: true, relax_column_count: true });
  // `pipe` does not pass on an error of the input, and the loop would wait for ever.
  input.on('error', (err) => parser.destroy(err));
  return input.pipe(parser);
}
