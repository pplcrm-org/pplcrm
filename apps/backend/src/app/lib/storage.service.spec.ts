import { randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageService, StorageTimeoutError, STREAM_BLOCK_BYTES } from './storage.service';

/**
 * The storage client puts a key into a URL, which removes `..` segments, so a key such as
 * `emails/attachments/<id>_a/../../../exports/<tenant>/<id>.csv` would act on another blob.
 * Every method that takes a key must refuse it before any request is made. No storage account
 * is reachable in tests, so a refusal with this message proves no request was tried.
 */
describe('StorageService refuses a key that addresses another blob', () => {
  const key = 'emails/attachments/1_a/../../../exports/55/66.csv';
  const storage = new StorageService();
  const refusal = /storage key/;

  it.each([
    ['upload', () => storage.upload(key, Buffer.from('x'), 'text/plain')],
    ['uploadStream', () => storage.uploadStream(key, Readable.from(['x']), 'text/plain')],
    ['getSizeBytes', () => storage.getSizeBytes(key)],
    ['generateWriteSasUrl', () => storage.generateWriteSasUrl(key)],
    ['downloadStream', () => storage.downloadStream(key)],
    ['download', () => storage.download(key)],
    ['readHead', () => storage.readHead(key, 8)],
    ['delete', () => storage.delete(key)],
  ] as const)('%s', async (_name, call) => {
    await expect(call()).rejects.toThrow(refusal);
  });
});

interface FakeRequest {
  method: string;
  url: URL;
  body: Buffer;
}

/** What the fake storage does with one request: answer it, or keep silent. */
type Answer = (request: FakeRequest, res: ServerResponse) => void;

const LIMITS = { shortMs: 250, uploadBaseMs: 250, uploadMsPerKib: 0, downloadPauseMs: 250 };

/** A storage account on this computer that answers as the test says. */
async function fakeStorage(answer: Answer): Promise<{ storage: StorageService; requests: FakeRequest[] }> {
  const requests: FakeRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('error', () => undefined);
    req.on('end', () => {
      const request = {
        method: String(req.method),
        url: new URL(String(req.url), 'http://storage'),
        body: Buffer.concat(chunks),
      };
      // Creating the container comes before every upload and is not the subject of these tests.
      if (request.url.searchParams.get('restype') === 'container') {
        res.writeHead(201).end();
        return;
      }
      requests.push(request);
      answer(request, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const accountKey = Buffer.from('not a real key').toString('base64');
  const connectionString =
    `DefaultEndpointsProtocol=http;AccountName=test;AccountKey=${accountKey};` +
    `BlobEndpoint=http://127.0.0.1:${port}/test;`;
  return { storage: new StorageService({ connectionString, limits: LIMITS }), requests };
}

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

const silent: Answer = () => undefined;
const created: Answer = (_request, res) => void res.writeHead(201).end();
const KEY = 'uploads/55/file.txt';

async function readText(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const part of stream) text += part.toString();
  return text;
}

describe('StorageService when storage does not answer', () => {
  it.each([
    ['upload', (s: StorageService) => s.upload(KEY, Buffer.from('x'), 'text/plain')],
    ['uploadStream', (s: StorageService) => s.uploadStream(KEY, Readable.from(['x']), 'text/plain')],
    ['getSizeBytes', (s: StorageService) => s.getSizeBytes(KEY)],
    ['downloadStream', (s: StorageService) => s.downloadStream(KEY)],
    ['download', (s: StorageService) => s.download(KEY)],
    ['readHead', (s: StorageService) => s.readHead(KEY, 8)],
    ['delete', (s: StorageService) => s.delete(KEY)],
  ] as const)('%s stops after two tries', async (_name, call) => {
    const { storage, requests } = await fakeStorage(silent);
    await expect(call(storage)).rejects.toThrow(StorageTimeoutError);
    expect(requests).toHaveLength(2);
  });

  it('succeeds when the second try is answered', async () => {
    let calls = 0;
    const { storage, requests } = await fakeStorage((request, res) => {
      calls += 1;
      if (calls > 1) created(request, res);
    });
    await storage.upload(KEY, Buffer.from('content'), 'text/plain');
    expect(requests.map((r) => r.body.toString())).toEqual(['content', 'content']);
  });

  it('waits for an answer that comes within the limit', async () => {
    const { storage, requests } = await fakeStorage((request, res) => {
      setTimeout(() => created(request, res), LIMITS.uploadBaseMs / 5);
    });
    await storage.upload(KEY, Buffer.from('content'), 'text/plain');
    expect(requests).toHaveLength(1);
  });

  it('allows a larger upload more time', async () => {
    const answerLate: Answer = (request, res) => void setTimeout(() => created(request, res), 500);
    const small = await fakeStorage(answerLate);
    const large = await fakeStorage(answerLate);
    const limits = { ...LIMITS, uploadBaseMs: 100, uploadMsPerKib: 20 };
    Object.assign(small.storage, { limits });
    Object.assign(large.storage, { limits });
    await expect(small.storage.upload(KEY, Buffer.alloc(1024), 'text/plain')).rejects.toThrow(StorageTimeoutError);
    await large.storage.upload(KEY, Buffer.alloc(100 * 1024), 'text/plain');
    expect(large.requests).toHaveLength(1);
  });
});

describe('StorageService.generateWriteSasUrl', () => {
  it('allows creating the file, and nothing else', async () => {
    const { storage } = await fakeStorage(created);
    const url = new URL(await storage.generateWriteSasUrl(KEY));
    expect(url.pathname).toBe('/test/uploads/uploads/55/file.txt');
    expect(url.searchParams.get('sp')).toBe('c');
  });
});

describe('StorageService.getSizeBytes', () => {
  it('gives the size that storage reports', async () => {
    const { storage } = await fakeStorage((_request, res) => void res.writeHead(200, { 'content-length': 42 }).end());
    expect(await storage.getSizeBytes(KEY)).toBe(42);
  });

  it('gives null only for a file that is not there', async () => {
    const missing = await fakeStorage((_request, res) => {
      res.writeHead(404, { 'x-ms-error-code': 'BlobNotFound' }).end();
    });
    expect(await missing.storage.getSizeBytes(KEY)).toBeNull();
    const refused = await fakeStorage((_request, res) => void res.writeHead(403).end());
    await expect(refused.storage.getSizeBytes(KEY)).rejects.toThrow();
  });
});

describe('StorageService downloads', () => {
  const startOf =
    (text: string, total: number): Answer =>
    (_request, res) => {
      res.writeHead(200, { etag: 'x', 'content-length': total });
      res.write(text);
    };

  it('ends a stream whose content stops coming', async () => {
    const { storage } = await fakeStorage(startOf('first', 100));
    const { stream, contentLength } = await storage.downloadStream(KEY);
    expect(contentLength).toBe(100);
    await expect(readText(stream)).rejects.toThrow(StorageTimeoutError);
  });

  it('asks once more for a whole file whose content stopped coming', async () => {
    let calls = 0;
    const { storage, requests } = await fakeStorage((request, res) => {
      calls += 1;
      if (calls === 1) startOf('hel', 5)(request, res);
      else res.writeHead(200, { etag: 'x', 'content-length': 5 }).end('hello');
    });
    expect((await storage.download(KEY)).toString()).toBe('hello');
    expect(requests).toHaveLength(2);
  });

  it('lets a slow reader take its time and gives the content unchanged', async () => {
    const content = randomBytes(600_000);
    const { storage } = await fakeStorage((_request, res) => {
      res.writeHead(200, { etag: 'x', 'content-length': content.length }).end(content);
    });
    const { stream } = await storage.downloadStream(KEY);
    const parts: Buffer[] = [];
    let first = true;
    for await (const part of stream) {
      if (first) await new Promise((resolve) => setTimeout(resolve, LIMITS.downloadPauseMs * 2));
      first = false;
      parts.push(part as Buffer);
    }
    expect(Buffer.concat(parts).equals(content)).toBe(true);
  });

  it('closes the connection when the reader stops', async () => {
    let closed: (() => void) | undefined;
    const connectionClosed = new Promise<void>((resolve) => (closed = resolve));
    const { storage } = await fakeStorage((request, res) => {
      res.on('close', () => closed?.());
      startOf('first', 100)(request, res);
    });
    const { stream } = await storage.downloadStream(KEY);
    (stream as Readable).once('data', () => (stream as Readable).destroy());
    await connectionClosed;
  });
});

describe('StorageService.uploadStream', () => {
  /** The content storage would hold: the staged blocks in the order of the final list. */
  function storedContent(requests: FakeRequest[]): Buffer {
    const blocks = new Map(requests.map((r) => [r.url.searchParams.get('blockid'), r.body]));
    const list = requests.find((r) => r.url.searchParams.get('comp') === 'blocklist')?.body.toString() ?? '';
    const ids = [...list.matchAll(/<Latest>([^<]+)<\/Latest>/g)].map((match) => match[1] ?? '');
    return Buffer.concat(ids.map((id) => blocks.get(id) ?? Buffer.from('missing block')));
  }

  it('stores a source of several blocks unchanged', async () => {
    const content = randomBytes(STREAM_BLOCK_BYTES * 2 + 5);
    const { storage, requests } = await fakeStorage(created);
    const parts = Array.from({ length: Math.ceil(content.length / 1_000_000) }, (_, i) =>
      content.subarray(i * 1_000_000, (i + 1) * 1_000_000),
    );
    await storage.uploadStream(KEY, Readable.from(parts), 'text/csv');
    // Two blocks and the final list.
    expect(requests).toHaveLength(3);
    expect(storedContent(requests).equals(content)).toBe(true);
  });

  it('stores an empty source as an empty file', async () => {
    const { storage, requests } = await fakeStorage(created);
    await storage.uploadStream(KEY, Readable.from([]), 'text/csv');
    expect(requests).toHaveLength(1);
    expect(storedContent(requests)).toHaveLength(0);
  });

  it('waits for a source that is slower than the limit', async () => {
    const { storage, requests } = await fakeStorage(created);
    async function* slowRows(): AsyncGenerator<string> {
      yield 'one,';
      await new Promise((resolve) => setTimeout(resolve, LIMITS.uploadBaseMs * 2));
      yield 'two';
    }
    await storage.uploadStream(KEY, Readable.from(slowRows()), 'text/csv');
    expect(storedContent(requests).toString()).toBe('one,two');
  });

  it('destroys the source when storage stops answering', async () => {
    const { storage } = await fakeStorage(silent);
    const block = Buffer.alloc(STREAM_BLOCK_BYTES);
    const source = new Readable({
      read() {
        this.push(block);
      },
    });
    await expect(storage.uploadStream(KEY, source, 'text/csv')).rejects.toThrow(StorageTimeoutError);
    expect(source.destroyed).toBe(true);
  });

  it('stores nothing when the source fails, also before the first block', async () => {
    const { storage, requests } = await fakeStorage(created);
    const source = new PassThrough();
    source.destroy(new Error('the query failed'));
    await expect(storage.uploadStream(KEY, source, 'text/csv')).rejects.toThrow('the query failed');
    expect(requests).toEqual([]);
  });
});
