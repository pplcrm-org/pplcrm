import crypto from 'crypto';

import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import {
  NEWSLETTER_IMAGE_HEAD_BYTES,
  NEWSLETTER_IMAGE_MAX_BYTES,
  detectNewsletterImageType,
  hasImageMetadata,
  isNewsletterImageType,
  newsletterImageSizeRefusal,
  newsletterImageTypeRefusal,
  newsletterImageUrl,
} from '../../../../../../../libs/common/src/lib/newsletter-images';
import { env } from '../../../../env';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { currentFileReader } from '../../../lib/file-access';
import { StorageService } from '../../../lib/storage.service';
import { uploadedFileSize } from '../../../lib/uploaded-file-size';
import { NewsletterImagesRepo } from '../repositories/newsletter-images.repo';

/** Random bytes in a public id: 16 bytes = 128 bits = 22 base64url characters. */
const PUBLIC_ID_BYTES = 16;

/**
 * Turns an uploaded file into a newsletter image with a permanent public address.
 *
 * The editor uploads through the ordinary Files flow (`files.getUploadUrl` → PUT to storage →
 * `files.registerFile`, which handles the signed upload handle, the server-measured size and the
 * storage quota), then calls `newsletters.addImage` with the file id. This service re-checks what
 * the editor already checked, from the stored bytes rather than anything the browser declared:
 *
 * - size at most NEWSLETTER_IMAGE_MAX_BYTES, read from storage;
 * - JPEG, PNG or GIF by the file's first bytes; that type is what the public route serves;
 * - no EXIF/XMP/text metadata (the editor re-encodes JPEG and PNG, which removes it — phone photos
 *   otherwise carry GPS coordinates into a publicly readable file).
 *
 * A refused file is left in the Files library. It cannot be deleted here safely: deduplication may
 * have returned a file row that the Files page or another feature already uses.
 */
export class NewsletterImagesService {
  private readonly repo = new NewsletterImagesRepo();
  private readonly storage = new StorageService();

  public async addImage(
    auth: IAuthKeyPayload,
    input: { fileId: string; newsletterId?: string | null },
  ): Promise<{ url: string }> {
    const tenant_id = auth.tenant_id;
    // The image gets a public address, so only a file this caller may open can become one.
    const reader = currentFileReader(auth);
    const file = await this.repo.findFile({ tenant_id, file_id: input.fileId, reader });
    if (!file) throw new NotFoundError('We couldn’t find that upload. Upload the image again.');

    let newsletterId: string | null = null;
    if (input.newsletterId != null) {
      if (
        !(await this.repo.newsletterExists({
          tenant_id,
          newsletter_id: input.newsletterId,
          campaign_pin: reader.campaign_pin,
        }))
      ) {
        throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');
      }
      newsletterId = input.newsletterId;
    }

    // The same picture uploaded again deduplicates to the same file row: give back its address.
    const existing = await this.repo.findByFileId({ tenant_id, file_id: file.id });
    if (existing) return { url: this.urlFor(existing.public_id, existing.content_type, file.filename) };

    const sizeBytes = (await uploadedFileSize(this.storage, file.storage_key)) ?? 0;
    if (sizeBytes <= 0) {
      throw new BadRequestError('We couldn’t read that upload. Upload the image again.');
    }
    if (sizeBytes > NEWSLETTER_IMAGE_MAX_BYTES) {
      throw new BadRequestError(newsletterImageSizeRefusal(file.filename, sizeBytes));
    }

    const head = new Uint8Array(await this.storage.readHead(file.storage_key, NEWSLETTER_IMAGE_HEAD_BYTES));
    const contentType = detectNewsletterImageType(head);
    if (!contentType) throw new BadRequestError(newsletterImageTypeRefusal(file.filename));
    if (hasImageMetadata(head)) {
      throw new BadRequestError(
        `“${file.filename}” still contains camera or location details. Add it with the Upload image ` +
          'button in the newsletter editor, which removes them.',
      );
    }

    const created = await this.repo.insertImage({
      tenant_id,
      public_id: crypto.randomBytes(PUBLIC_ID_BYTES).toString('base64url'),
      file_id: file.id,
      content_type: contentType,
      size_bytes: sizeBytes,
      newsletter_id: newsletterId,
      createdby_id: auth.user_id,
    });
    return { url: newsletterImageUrl(env.apiUrl, created.public_id, contentType) };
  }

  private urlFor(publicId: string, contentType: string, filename: string): string {
    // The table's CHECK constraint allows only the three types; this narrows the column's type.
    if (!isNewsletterImageType(contentType)) throw new BadRequestError(newsletterImageTypeRefusal(filename));
    return newsletterImageUrl(env.apiUrl, publicId, contentType);
  }
}
