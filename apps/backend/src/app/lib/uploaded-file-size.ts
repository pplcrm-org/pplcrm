import { PreconditionFailedError } from '../errors/app-errors';
import { logger } from '../logger';
import type { StorageService } from './storage.service';

/**
 * The size of a file the browser says it uploaded, or null when there is no such file. When storage
 * does not say, the person is asked to try again: the file must not be used with a guessed size.
 */
export async function uploadedFileSize(
  storage: Pick<StorageService, 'getSizeBytes'>,
  storageKey: string,
): Promise<number | null> {
  try {
    return await storage.getSizeBytes(storageKey);
  } catch (err) {
    logger.error({ err, storageKey }, 'The size of an uploaded file could not be read');
    throw new PreconditionFailedError(
      'File storage did not answer, so we couldn’t add the file. Try again in a minute.',
    );
  }
}
