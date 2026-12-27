import type { Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Where a form submission came from when it is not the public page: a person typed it on a
 * volunteer's tablet at a stall, and the tablet uploaded it later (modules/stall). Everything else
 * about the submission is the same; this adds the tablet's time, who sent it, and the check that
 * makes a second upload of the same entry write nothing.
 *
 * It lives in lib because two modules share it and neither may import the other: web-forms reads it
 * while it saves the submission, and stall fills it in.
 */
export interface StallOrigin {
  /** When the person submitted on the tablet. The consent time, not the time of the upload. */
  submittedAt: Date;
  stallLinkId: string;
  /** The volunteer's device session that sent it. */
  sessionId: string | null;
  volunteerPersonId: string | null;
  /**
   * Runs first inside the submission's transaction. Returns false when this entry was applied
   * before; the submission then stops with `EntryAlreadyAppliedError` and nothing is written.
   */
  claim: (trx: Transaction<Models>) => Promise<boolean>;
}

/** The entry of a `StallOrigin` was applied by an earlier upload. Nothing was written this time. */
export class EntryAlreadyAppliedError extends Error {
  constructor() {
    super('This entry was already saved.');
  }
}
