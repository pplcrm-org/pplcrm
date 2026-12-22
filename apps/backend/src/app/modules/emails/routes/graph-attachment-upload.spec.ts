import type { Client } from '@microsoft/microsoft-graph-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES,
  GRAPH_UPLOAD_CHUNK_BYTES,
  attachFileToGraphDraft,
  uploadRanges,
} from './graph-attachment-upload';

/** A Graph client double that records each `api(path).options(...).post(body)`. */
function fakeClient(answer: (path: string) => unknown) {
  const posts: Array<{ path: string; body: unknown }> = [];
  const client = {
    api: (path: string) => {
      const request = {
        options: () => request,
        post: (body: unknown) => {
          posts.push({ path, body });
          return Promise.resolve(answer(path));
        },
      };
      return request;
    },
  };
  // The double implements only the calls attachFileToGraphDraft makes.
  return { client: client as unknown as Client, posts };
}

const options = () => ({ signal: new AbortController().signal });

describe('uploadRanges', () => {
  it('splits into 320 KiB multiples of at most 4 MiB, with a shorter last range', () => {
    const total = GRAPH_UPLOAD_CHUNK_BYTES * 2 + 5;
    const ranges = uploadRanges(total);
    expect(ranges).toEqual([
      [0, GRAPH_UPLOAD_CHUNK_BYTES],
      [GRAPH_UPLOAD_CHUNK_BYTES, GRAPH_UPLOAD_CHUNK_BYTES * 2],
      [GRAPH_UPLOAD_CHUNK_BYTES * 2, total],
    ]);
    expect(GRAPH_UPLOAD_CHUNK_BYTES % (320 * 1024)).toBe(0);
    expect(GRAPH_UPLOAD_CHUNK_BYTES).toBeLessThanOrEqual(4 * 1024 * 1024);
  });
});

describe('attachFileToGraphDraft', () => {
  afterEach(() => vi.restoreAllMocks());

  it('posts a small file in one request', async () => {
    const { client, posts } = fakeClient(() => ({}));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await attachFileToGraphDraft(
      client,
      'd1',
      { filename: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from('hi') },
      options,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe('/me/messages/d1/attachments');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses an upload session for a file of 3 MB or more, without the Authorization header', async () => {
    const size = GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES + GRAPH_UPLOAD_CHUNK_BYTES;
    const { client, posts } = fakeClient(() => ({ uploadUrl: 'https://outlook.example/upload/abc' }));
    const puts: Array<{ url: string; headers: Record<string, string>; length: number }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const body = init?.body;
      puts.push({
        url: String(input),
        headers: { ...(init?.headers as Record<string, string>) },
        length: body instanceof Uint8Array ? body.length : -1,
      });
      return Promise.resolve(new Response(null, { status: 200 }));
    });

    await attachFileToGraphDraft(
      client,
      'd2',
      { filename: 'big.pdf', mimetype: 'application/pdf', buffer: Buffer.alloc(size, 1) },
      options,
    );

    expect(posts).toEqual([
      {
        path: '/me/messages/d2/attachments/createUploadSession',
        body: { AttachmentItem: { attachmentType: 'file', name: 'big.pdf', size, contentType: 'application/pdf' } },
      },
    ]);
    expect(puts.map((p) => p.headers['Content-Range'])).toEqual(
      uploadRanges(size).map(([start, end]) => `bytes ${start}-${end - 1}/${size}`),
    );
    expect(puts.reduce((sum, p) => sum + p.length, 0)).toBe(size);
    for (const p of puts) {
      expect(p.url).toBe('https://outlook.example/upload/abc');
      expect(Object.keys(p.headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    }
  });

  it('fails with the status when a range is refused', async () => {
    const { client } = fakeClient(() => ({ uploadUrl: 'https://outlook.example/upload/abc' }));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 413 }));
    await expect(
      attachFileToGraphDraft(
        client,
        'd3',
        {
          filename: 'big.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.alloc(GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES, 1),
        },
        options,
      ),
    ).rejects.toMatchObject({ statusCode: 413 });
  });
});
