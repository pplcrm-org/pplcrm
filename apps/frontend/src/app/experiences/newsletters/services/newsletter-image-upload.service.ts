import { Service, inject } from '@angular/core';
import { TRPCClientError } from '@trpc/client';

import { getUserErrorMessage, isServerUnreachable } from '../../../services/api/user-message';
import { FilesService } from '../../files/services/files.service';
import { NewslettersService } from './newsletters-service';
import { prepareNewsletterImage, type ImageCodec, browserImageCodec } from './newsletter-image-prep';

export type ImageUploadResult = { ok: true; url: string } | { ok: false; message: string };

const UPLOAD_FAILED = 'The image could not be uploaded. Check your connection and try again.';

/**
 * Upload one picked file as a newsletter image: prepare it in the browser (type check, resize,
 * metadata removal — see newsletter-image-prep.ts), upload it through the ordinary Files flow, then
 * register it with `newsletters.addImage`, which re-checks the stored bytes and returns the
 * permanent public address. Never throws: every failure comes back as a message for the user.
 */
@Service()
export class NewsletterImageUploadService {
  private readonly files = inject(FilesService);
  private readonly newsletters = inject(NewslettersService);

  /** Replaced in specs, which have no canvas. */
  public codec: ImageCodec = browserImageCodec;

  public async upload(file: File): Promise<ImageUploadResult> {
    const prepared = await prepareNewsletterImage(file, this.codec);
    if (!prepared.ok) return prepared;
    try {
      const registered: unknown = await this.files.uploadFileDirectly(prepared.file, undefined, {
        skipErrorHandler: true,
      });
      const fileId = registeredFileId(registered);
      if (!fileId) return { ok: false, message: UPLOAD_FAILED };
      const { url } = await this.newsletters.addImage({ fileId });
      return { ok: true, url };
    } catch (error) {
      // Server messages (storage quota, a refused file) are written for the user; a failed
      // network request is described plainly; anything else gets the general message.
      const readable = error instanceof TRPCClientError || isServerUnreachable(error);
      return { ok: false, message: readable ? getUserErrorMessage(error, UPLOAD_FAILED) : UPLOAD_FAILED };
    }
  }
}

function registeredFileId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('id' in value)) return null;
  const id = value.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}
