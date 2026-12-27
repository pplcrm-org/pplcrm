import { afterEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { ActivityController } from '../../modules/activity/controller';
import { handleCleanupActivities } from './maintenance.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));

/** The nightly job that deletes activity older than the 90 days that the Activity page promises. */
describe('handleCleanupActivities', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(scheduleNextRun).mockClear();
  });

  it('plans the next run and fails the job when the deletion failed for a workspace', async () => {
    const db = BaseRepository.dbInstance;
    vi.spyOn(ActivityController.prototype, 'deleteOldActivities').mockRejectedValue(
      new Error('Deleting old activity failed for 1 workspace(s): 7'),
    );

    await expect(handleCleanupActivities(db)).rejects.toThrow('Deleting old activity failed for 1 workspace(s): 7');

    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
    expect(scheduleNextRun).toHaveBeenCalledWith(db, 'cleanup_activities', 24 * 60 * 60 * 1000);
  });
});
