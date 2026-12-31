import { BlobServiceClient, BlobSASPermissions, RestError } from '@azure/storage-blob';
import { env } from '../../env';
import { Readable } from 'stream';
import { logger } from '../logger';
import { assertSafeStorageKey } from './storage-key';

const SECOND_MS = 1000;
const KIB = 1024;

/** How long each kind of request to storage may take. */
export interface StorageTimeLimits {
  /** A request that carries no file content: size, delete, create the container, start a download. */
  shortMs: number;
  /** An upload may take `uploadBaseMs`, and `uploadMsPerKib` more for each KiB. */
  uploadBaseMs: number;
  uploadMsPerKib: number;
  /** The longest pause between two parts of a download. A reader that is slow to ask does not count. */
  downloadPauseMs: number;
}

/**
 * The library itself repeats a request after a network error or a 500 or 503, waiting up to 16 seconds
 * in all; the short limit leaves room for that. The upload allowance is for 256 KiB a second, so
 * a 25 MB file may take a little over two minutes.
 */
const DEFAULT_LIMITS: StorageTimeLimits = {
  shortMs: 20 * SECOND_MS,
  uploadBaseMs: 30 * SECOND_MS,
  uploadMsPerKib: SECOND_MS / 256,
  downloadPauseMs: 30 * SECOND_MS,
};

/** How often a request is made when storage does not answer in time: once, and once more. */
const MAX_TRIES = 2;

/** `uploadStream` sends its source in blocks of this size or a little more, each with its own time limit. */
export const STREAM_BLOCK_BYTES = 8 * KIB * KIB;

const HTTP_NOT_FOUND = 404;

/** Storage did not answer within the time limit. */
export class StorageTimeoutError extends Error {
  constructor() {
    super('File storage did not answer in time');
    this.name = 'StorageTimeoutError';
  }
}

/**
 * Run `call` and end it when `limitMs` has passed. Any other failure is passed on at once, because
 * the library has already repeated what is worth repeating.
 */
async function withinTime<T>(limitMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limitMs);
    try {
      return await call(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) throw err;
      logger.warn({ limitMs, tries }, 'File storage did not answer in time');
      if (tries >= MAX_TRIES) throw new StorageTimeoutError();
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * `source` as a stream that fails with a StorageTimeoutError when the next part does not come within
 * `pauseMs`. The time counts only while a part is asked for, so a slow reader does not end it.
 */
function endWhenSilent(source: Readable, pauseMs: number): Readable {
  const parts = source[Symbol.asyncIterator]();
  const watched = new Readable({
    read() {
      const timer = setTimeout(() => watched.destroy(new StorageTimeoutError()), pauseMs);
      parts
        .next()
        .then(
          ({ done, value }) => {
            if (!watched.destroyed) watched.push(done ? null : value);
          },
          (err: Error) => watched.destroy(err),
        )
        .finally(() => clearTimeout(timer));
    },
    destroy(err, done) {
      source.destroy();
      done(err);
    },
  });
  // A failure before the first part is asked for reaches nobody else, and would stop the process.
  source.on('error', (err) => watched.destroy(err));
  return watched;
}

function toBuffer(part: Buffer | string): Buffer {
  return typeof part === 'string' ? Buffer.from(part) : part;
}

export interface StorageServiceOptions {
  connectionString?: string;
  limits?: Partial<StorageTimeLimits>;
}

/**
 * Blob storage. Every method that takes a key refuses one that `assertSafeStorageKey` rejects,
 * before any request is made. Every request has a time limit ({@link StorageTimeLimits}) and is made
 * at most twice when that runs out; after that the method throws a {@link StorageTimeoutError}.
 */
export class StorageService {
  /** Account-wide CORS is applied once per process — see {@link ensureCorsPolicy}. */
  private static corsApplied = false;

  private serviceClient: BlobServiceClient;
  private containerClient;
  private readonly limits: StorageTimeLimits;

  constructor(options: StorageServiceOptions = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    const connectionString =
      options.connectionString || env.azureStorageConnectionString || 'UseDevelopmentStorage=true';
    const containerName = env.azureStorageContainer || 'uploads';
    this.serviceClient = BlobServiceClient.fromConnectionString(connectionString);
    this.containerClient = this.serviceClient.getContainerClient(containerName);
  }

  private uploadLimitMs(bytes: number): number {
    return this.limits.uploadBaseMs + (bytes / KIB) * this.limits.uploadMsPerKib;
  }

  private async ensureContainer(): Promise<void> {
    await withinTime(this.limits.shortMs, (abortSignal) => this.containerClient.createIfNotExists({ abortSignal }));
  }

  public async upload(key: string, data: Buffer, contentType: string): Promise<void> {
    assertSafeStorageKey(key);
    await this.ensureContainer();
    const blockBlobClient = this.containerClient.getBlockBlobClient(key);
    await withinTime(this.uploadLimitMs(data.length), (abortSignal) =>
      blockBlobClient.upload(data, data.length, {
        abortSignal,
        blobHTTPHeaders: { blobContentType: contentType },
      }),
    );
  }

  /**
   * Store everything `stream` gives. It is sent block by block, so only the requests to storage have a
   * time limit: a source that takes minutes to give its next row is not cut off. The file appears only
   * when the last block has arrived. When storage fails, `stream` is destroyed.
   */
  public async uploadStream(key: string, stream: Readable, contentType: string): Promise<void> {
    assertSafeStorageKey(key);
    // The loop below reports a failed source, also one that failed before the loop started. Without a
    // listener until then, that failure would stop the process.
    stream.on('error', () => undefined);
    await this.ensureContainer();
    const blockBlobClient = this.containerClient.getBlockBlobClient(key);

    const blockIds: string[] = [];
    let waiting: Buffer[] = [];
    let waitingBytes = 0;
    const sendBlock = async (): Promise<void> => {
      const block = Buffer.concat(waiting);
      waiting = [];
      waitingBytes = 0;
      // Storage requires block ids of equal length.
      const blockId = Buffer.from(String(blockIds.length).padStart(8, '0')).toString('base64');
      await withinTime(this.uploadLimitMs(block.length), (abortSignal) =>
        blockBlobClient.stageBlock(blockId, block, block.length, { abortSignal }),
      );
      blockIds.push(blockId);
    };

    for await (const part of stream) {
      const bytes = toBuffer(part);
      waiting.push(bytes);
      waitingBytes += bytes.length;
      if (waitingBytes >= STREAM_BLOCK_BYTES) await sendBlock();
    }
    if (waitingBytes > 0) await sendBlock();
    await withinTime(this.limits.shortMs, (abortSignal) =>
      blockBlobClient.commitBlockList(blockIds, {
        abortSignal,
        blobHTTPHeaders: { blobContentType: contentType },
      }),
    );
  }

  /**
   * Apply the storage account's CORS policy, once per process.
   *
   * `setProperties` is a SERVICE-wide setting, not per-container — so this is the
   * whole account's policy, and it used to be re-applied on every single upload with
   * `allowedOrigins: '*'` and DELETE in the method list. Browser uploads only ever
   * need to PUT a block blob from the app origin, so that is all this grants.
   */
  private async ensureCorsPolicy(): Promise<void> {
    if (StorageService.corsApplied) return;
    StorageService.corsApplied = true;
    try {
      const cors = [
        {
          allowedOrigins: env.appUrl,
          allowedMethods: 'PUT,OPTIONS',
          allowedHeaders: 'content-type,x-ms-blob-type',
          exposedHeaders: '',
          maxAgeInSeconds: 3600,
        },
      ];
      await withinTime(this.limits.shortMs, (abortSignal) =>
        this.serviceClient.setProperties({ cors }, { abortSignal }),
      );
    } catch (err) {
      // Don't wedge the process on a transient failure — let the next upload retry.
      StorageService.corsApplied = false;
      logger.warn({ err }, 'Failed to set storage service CORS properties');
    }
  }

  /**
   * The blob's real size in bytes, or null when there is no such blob. Throws when storage does not
   * say, so that a caller never mistakes an outage for a missing or empty file.
   *
   * Callers must not trust a client-declared size: the browser uploads straight to
   * Azure via a write SAS, so the only honest byte count is the one the account reports.
   */
  public async getSizeBytes(key: string): Promise<number | null> {
    assertSafeStorageKey(key);
    const blockBlobClient = this.containerClient.getBlockBlobClient(key);
    try {
      const properties = await withinTime(this.limits.shortMs, (abortSignal) =>
        blockBlobClient.getProperties({ abortSignal }),
      );
      if (typeof properties.contentLength !== 'number') throw new Error('File storage did not report a size');
      return properties.contentLength;
    } catch (err) {
      if (err instanceof RestError && err.statusCode === HTTP_NOT_FOUND) return null;
      logger.warn({ err }, `Failed to read blob size for ${key}`);
      throw err;
    }
  }

  /**
   * An address the browser may upload one new file to. It allows creating the file but not replacing it:
   * its size is measured and checked against the plan's limit once, so it may not grow afterwards.
   */
  public async generateWriteSasUrl(key: string, expiryMinutes = 15): Promise<string> {
    assertSafeStorageKey(key);
    await this.ensureContainer();
    await this.ensureCorsPolicy();

    const blockBlobClient = this.containerClient.getBlockBlobClient(key);
    const permissions = BlobSASPermissions.parse('c');
    const expiresOn = new Date();
    expiresOn.setMinutes(expiresOn.getMinutes() + expiryMinutes);
    return await blockBlobClient.generateSasUrl({
      permissions,
      expiresOn,
    });
  }

  /** Start a download. The time limit ends when storage answers; the content has a limit of its own. */
  private async open(key: string, count?: number): Promise<{ stream: Readable; contentLength: number | null }> {
    const blockBlobClient = this.containerClient.getBlockBlobClient(key);
    const response = await withinTime(this.limits.shortMs, (abortSignal) =>
      blockBlobClient.download(0, count, { abortSignal }),
    );
    const source = response.readableStreamBody;
    if (!(source instanceof Readable)) throw new Error('No readable stream body in blob response');
    const stream = endWhenSilent(source, this.limits.downloadPauseMs);
    return {
      stream,
      contentLength: typeof response.contentLength === 'number' ? response.contentLength : null,
    };
  }

  /** The whole answer in memory, asked for once more from the start when the content stops coming. */
  private async readAll(key: string, count?: number): Promise<Buffer> {
    for (let tries = 1; ; tries++) {
      const { stream } = await this.open(key, count);
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(toBuffer(chunk));
        return Buffer.concat(chunks);
      } catch (err) {
        if (!(err instanceof StorageTimeoutError) || tries >= MAX_TRIES) throw err;
      }
    }
  }

  /**
   * Open the blob as a Node stream for piping straight to a reply. Use this for user-facing
   * downloads of potentially large blobs (export CSVs, stored files): {@link download} buffers
   * the whole blob — chunk array plus concat, ~2× the file — while this holds only one chunk
   * at a time. `contentLength` is the blob's size as Azure reports it. The stream fails with a
   * {@link StorageTimeoutError} when storage stops sending.
   */
  public async downloadStream(key: string): Promise<{ stream: NodeJS.ReadableStream; contentLength: number | null }> {
    assertSafeStorageKey(key);
    return this.open(key);
  }

  public async download(key: string): Promise<Buffer> {
    assertSafeStorageKey(key);
    return this.readAll(key);
  }

  /**
   * The first `count` bytes of a blob (fewer when the blob is shorter). Used to check an upload's
   * real type from its leading bytes without downloading the whole file.
   */
  public async readHead(key: string, count: number): Promise<Buffer> {
    assertSafeStorageKey(key);
    return (await this.readAll(key, count)).subarray(0, count);
  }

  public async delete(key: string): Promise<void> {
    assertSafeStorageKey(key);
    const blockBlobClient = this.containerClient.getBlockBlobClient(key);
    await withinTime(this.limits.shortMs, (abortSignal) => blockBlobClient.deleteIfExists({ abortSignal }));
  }
}
