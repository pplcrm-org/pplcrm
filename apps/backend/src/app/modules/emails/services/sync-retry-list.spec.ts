import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../logger';
import {
  FolderRetryList,
  MAX_SAVE_TRIES,
  parseSyncState,
  recordFailedSave,
  serializeSyncState,
} from './sync-retry-list';

const isNumber = (value: unknown): value is number => typeof value === 'number';
const context = { provider: 'google', tenantId: '1', campaignId: '2', folder: 'INBOX' } as const;

describe('stored sync state', () => {
  it('reads values written before retry lists existed', () => {
    expect(parseSyncState('{"INBOX":100}', isNumber)).toEqual({ positions: { INBOX: 100 }, retries: {} });
  });

  it('round-trips positions and lists, and leaves empty lists out', () => {
    const stored = serializeSyncState({
      positions: { INBOX: 100, SENT: 100 },
      retries: { INBOX: { m1: 2 }, SENT: {} },
    });
    expect(JSON.parse(stored)).toEqual({ INBOX: 100, SENT: 100, _retry: { INBOX: { m1: 2 } } });
    expect(parseSyncState(stored, isNumber).retries).toEqual({ INBOX: { m1: 2 } });
    expect(serializeSyncState({ positions: { INBOX: 100 }, retries: { INBOX: {} } })).toBe('{"INBOX":100}');
  });

  it.each([null, 'https://legacy-url', '{"_needs_full_sync":true}', '[]', 'null'])('treats %s as empty', (stored) => {
    expect(parseSyncState(stored, isNumber)).toEqual({ positions: {}, retries: {} });
  });
});

describe('FolderRetryList', () => {
  it('counts one try per run even when a message fails twice in it', () => {
    const list = new FolderRetryList({ m1: 3 });
    list.recordFailure('m1');
    list.recordFailure('m1');
    expect(list.toJSON()).toEqual({ m1: 4 });
    expect(list.untriedIds()).toEqual([]);
  });

  it('postpones without using a try', () => {
    const list = new FolderRetryList({ m1: 3 });
    list.postpone(['m1', 'm2']);
    expect(list.toJSON()).toEqual({ m1: 3, m2: 0 });
  });

  it('drops a message that was saved, and one that used its last try', () => {
    const list = new FolderRetryList({ m1: 3, m2: MAX_SAVE_TRIES - 1 });
    list.resolve('m1');
    expect(list.recordFailure('m2')).toEqual({ tries: MAX_SAVE_TRIES, skipped: true });
    expect(list.toJSON()).toEqual({});
  });
});

describe('recordFailedSave logging', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the skipped message by id and logs nothing the error carried about its content', () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation((): void => undefined);
    const err = Object.assign(new Error('bad value "voter@example.com"\nsecond line voter@example.com'), {
      code: '23502',
      detail: 'Failing row contains (voter@example.com, Private subject).',
    });

    recordFailedSave(new FolderRetryList({ m1: MAX_SAVE_TRIES - 1 }), 'm1', err, context);

    expect(errorSpy).toHaveBeenCalledOnce();
    const logged = JSON.stringify(errorSpy.mock.calls[0]);
    expect(logged).toContain('"messageId":"m1"');
    expect(logged).toContain('23502');
    expect(logged).toContain('skipped from now on');
    expect(logged).not.toContain('voter@example.com');
    expect(logged).not.toContain('Private subject');
  });
});
