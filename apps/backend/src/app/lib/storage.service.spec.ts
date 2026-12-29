import { describe, expect, it } from 'vitest';
import { Readable } from 'stream';
import { StorageService } from './storage.service';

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
