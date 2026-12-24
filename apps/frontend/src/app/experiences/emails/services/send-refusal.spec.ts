import { describe, expect, it } from 'vitest';

import { getUserErrorMessage } from '../../../services/api/user-message';
import { readSendResponse } from './emails-service';

/**
 * A refusal thrown in the send route is answered in the JSend "fail" shape. The composer
 * must show its reason too (A07-4).
 */
const FALLBACK = 'Could not send the email. Please try again.';
const REASON = 'The "bcc" field must be a list of up to 100 email addresses.';

async function shown(status: number, body: object): Promise<string> {
  try {
    await readSendResponse(new Response(JSON.stringify(body), { status }));
    return '';
  } catch (err) {
    return getUserErrorMessage(err, FALLBACK);
  }
}

describe('what the composer shows when the server refuses an email', () => {
  it('control: the reason in an "error" answer', async () => {
    expect(await shown(400, { status: 'error', message: REASON })).toBe(REASON);
  });

  it('the reason in a "fail" answer, which is what a thrown BadRequestError becomes', async () => {
    expect(await shown(400, { status: 'fail', data: { code: 'BAD_REQUEST', message: REASON } })).toBe(REASON);
  });
});
