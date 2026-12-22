import type { Client } from '@microsoft/microsoft-graph-client';
import { z } from 'zod';

/**
 * Attaching a file to a Microsoft Graph draft.
 *
 * Graph takes a file in one `POST /me/messages/{id}/attachments` only while it is under 3 MB.
 * Anything larger has to go through an upload session: create it, then PUT the bytes in ranges.
 * https://learn.microsoft.com/graph/outlook-large-attachments
 */

/** Files at or above this size go through an upload session. */
export const GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES = 3 * 1024 * 1024;

/** Graph requires every range except the last to be a multiple of 320 KiB, and at most 4 MiB. */
const UPLOAD_RANGE_UNIT_BYTES = 320 * 1024;
export const GRAPH_UPLOAD_CHUNK_BYTES = UPLOAD_RANGE_UNIT_BYTES * 12; // 3.75 MiB

export interface GraphAttachmentFile {
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

const uploadSessionSchema = z.object({ uploadUrl: z.string().url() });

/** The `[start, end)` byte ranges an upload session sends, in order. */
export function uploadRanges(total: number, chunk = GRAPH_UPLOAD_CHUNK_BYTES): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < total; start += chunk) {
    ranges.push([start, Math.min(start + chunk, total)]);
  }
  return ranges;
}

/**
 * Attach one file to a Graph draft message. `requestOptions` gives each request (the Graph calls
 * and every range PUT) its own deadline.
 */
export async function attachFileToGraphDraft(
  client: Client,
  draftId: string,
  file: GraphAttachmentFile,
  requestOptions: () => { signal: AbortSignal },
): Promise<void> {
  if (file.buffer.length < GRAPH_INLINE_ATTACHMENT_LIMIT_BYTES) {
    await client
      .api(`/me/messages/${draftId}/attachments`)
      .options(requestOptions())
      .post({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: file.filename,
        contentType: file.mimetype,
        contentBytes: file.buffer.toString('base64'),
      });
    return;
  }

  const session: unknown = await client
    .api(`/me/messages/${draftId}/attachments/createUploadSession`)
    .options(requestOptions())
    .post({
      AttachmentItem: {
        attachmentType: 'file',
        name: file.filename,
        size: file.buffer.length,
        contentType: file.mimetype,
      },
    });
  const parsed = uploadSessionSchema.safeParse(session);
  if (!parsed.success) {
    throw new Error('Microsoft did not return an upload session for a large attachment');
  }

  const total = file.buffer.length;
  for (const [start, end] of uploadRanges(total)) {
    // The upload URL carries its own credential. Graph documents that sending the Authorization
    // header with it fails the request, so this is plain fetch, not the Graph client.
    const res = await fetch(parsed.data.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Range': `bytes ${start}-${end - 1}/${total}`,
      },
      // A copy typed as a plain Uint8Array: fetch does not accept a Buffer view.
      body: new Uint8Array(file.buffer.subarray(start, end)),
      signal: requestOptions().signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw Object.assign(new Error(`Graph attachment upload failed (${res.status}): ${detail.slice(0, 300)}`), {
        statusCode: res.status,
      });
    }
  }
}
