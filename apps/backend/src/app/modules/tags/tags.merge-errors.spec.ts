import { afterEach, describe, expect, it, vi } from 'vitest';

import { STATEMENT_TIMEOUT_MESSAGE } from '../../lib/statement-timeout';
import { logger } from '../../logger';
import { TagsController } from './controller';
import { TagsRepo } from './repositories/tags.repo';

/** What a person reads when two tags could not be merged. */
describe('TagsController.mergeTags errors', () => {
  const merge = (source = '1', target = '2') =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- only the ids are read
    new TagsController().mergeTags(source, target, { tenant_id: '1', user_id: '1' } as any);

  afterEach(() => vi.restoreAllMocks());

  it('logs a database error and answers with plain text', async () => {
    const failure = Object.assign(new Error('violates foreign key constraint "fk_tags"'), { code: '23503' });
    vi.spyOn(TagsRepo.prototype, 'mergeTags').mockRejectedValue(failure);
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    await expect(merge()).rejects.toMatchObject({
      status: 500,
      message: 'The tags could not be merged because of a problem on our side. Please try again.',
    });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), 'Tag merge failed');
  });

  it('keeps the messages written for people', async () => {
    await expect(merge('1', '1')).rejects.toMatchObject({
      status: 400,
      message: 'Choose two different tags to merge.',
    });
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(TagsRepo.prototype, 'mergeTags').mockRejectedValue(Object.assign(new Error('x'), { code: '57014' }));
    await expect(merge()).rejects.toMatchObject({ status: 400, message: STATEMENT_TIMEOUT_MESSAGE });
  });
});
