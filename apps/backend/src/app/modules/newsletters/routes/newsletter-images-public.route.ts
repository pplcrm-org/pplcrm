import type { FastifyPluginCallback, FastifyRequest } from 'fastify';

import {
  NEWSLETTER_IMAGE_EXTENSIONS,
  NEWSLETTER_IMAGE_PUBLIC_ID_PATTERN,
  isNewsletterImageType,
} from '../../../../../../../libs/common/src/lib/newsletter-images';
import { isRateLimited } from '../../../lib/rate-limiter';
import { StorageService } from '../../../lib/storage.service';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { NewsletterImagesRepo } from '../repositories/newsletter-images.repo';

/**
 * Serves newsletter images to recipients' mail programs: GET /api/newsletter-images/<publicId>.<ext>.
 *
 * No sign-in and no expiry, because recipients open email months later and are not users. The
 * address is written into sent emails and can never change: keep the prefix (registered in
 * routes.ts) and this path shape.
 *
 * Only rows of `newsletter_images` are reachable. The lookup by public id is the bearer-credential
 * pattern (see NewsletterImagesRepo.resolveByPublicId); the request is then bound to that row's
 * workspace and the file read is scoped by it.
 *
 * Rate limit: per IP, in this process only, deliberately high. Gmail's image proxy and Apple Mail
 * Privacy Protection fetch images on behalf of very many recipients from few addresses; a normal
 * per-IP limit would break images for exactly those readers. The durable (database) limiter is not
 * used, because it would write to the database on every image fetch.
 */

const storage = new StorageService();
const repo = new NewsletterImagesRepo();

const RATE_LIMIT_PER_IP = 1200;
const RATE_WINDOW_MS = 60 * 1000;
const ONE_YEAR_SECONDS = 31536000;

/** `<publicId>.<ext>`, nothing else. */
const IMAGE_FILE_PATTERN = /^([A-Za-z0-9_-]{22})\.(jpg|png|gif)$/;

interface ImageRoute {
  Params: { file: string };
}

const newsletterImagesPublicRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  fastify.get('/:file', async (req: FastifyRequest<ImageRoute>, reply) => {
    // One response for every miss — unknown, malformed, wrong extension, deleted — so the route
    // tells a caller nothing about which ids exist.
    const notFound = () => reply.status(404).type('text/plain; charset=utf-8').send('Not found');

    const match = IMAGE_FILE_PATTERN.exec(req.params.file);
    const publicId = match?.[1];
    const extension = match?.[2];
    if (!publicId || !extension || !NEWSLETTER_IMAGE_PUBLIC_ID_PATTERN.test(publicId)) return notFound();

    if (isRateLimited(`newsletter-image:${req.ip}`, RATE_LIMIT_PER_IP, RATE_WINDOW_MS)) {
      return reply.status(429).header('Retry-After', '60').type('text/plain; charset=utf-8').send('Too many requests');
    }

    const image = await repo.resolveByPublicId(publicId);
    if (!image || !isNewsletterImageType(image.content_type)) return notFound();
    if (NEWSLETTER_IMAGE_EXTENSIONS[image.content_type] !== extension) return notFound();

    bindRequestTenant(image.tenant_id);
    const file = await repo.findFile({ tenant_id: image.tenant_id, file_id: image.file_id, reader: null });
    if (!file) return notFound();

    // The bytes at an address never change, so a cache may keep them for good.
    const etag = `"${publicId}"`;
    if (req.headers['if-none-match'] === etag) {
      return reply.status(304).header('ETag', etag).header('Cache-Control', cacheControl()).send();
    }

    let body: { stream: NodeJS.ReadableStream; contentLength: number | null };
    try {
      body = await storage.downloadStream(file.storage_key);
    } catch (err) {
      req.log.error({ err, publicId }, 'Failed to read a newsletter image from storage');
      return notFound();
    }

    reply
      // From the stored record, which was decided from the file's own bytes at upload.
      .type(image.content_type)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', cacheControl())
      .header('ETag', etag)
      .header('Content-Disposition', `inline; filename="image.${extension}"`)
      // Someone who opens the address directly gets an image and nothing able to run.
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox")
      .header('Cross-Origin-Resource-Policy', 'cross-origin');
    if (body.contentLength != null) reply.header('Content-Length', body.contentLength);
    return reply.send(body.stream);
  });

  done();
};

function cacheControl(): string {
  return `public, max-age=${ONE_YEAR_SECONDS}, immutable`;
}

export default newsletterImagesPublicRoute;
