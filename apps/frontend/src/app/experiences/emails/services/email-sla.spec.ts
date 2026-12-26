import { describe, expect, it } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import type { SlaInputs } from './email-sla';
import { computeEmailSla } from './email-sla';

// Jan 5 2026 is a Monday; working week Mon–Fri, 09:00–17:00, 8h email SLA.
//
// Instants are written in UTC and the workspace zone is pinned, so these assertions do not depend
// on the test runner's TZ — computeEmailSla evaluates the working-hours window in the *workspace*
// zone, so a local-wall-clock `new Date(2026, 0, 5, 9, 0)` would mean 09:00 in Toronto here and
// 04:00 in Toronto on a UTC runner (before the working day even opens). Toronto is UTC-5 (EST) on
// every date below, so each comment gives the Toronto wall clock the UTC instant maps to.
const ZONE = 'America/Toronto';
const BASE: SlaInputs = {
  folderId: ALL_FOLDERS.INBOX,
  status: 'open',
  receivedAt: new Date('2026-01-05T14:00:00Z'), // Mon 09:00
  repliedAt: null,
  emailsHours: 8,
  workingDays: '1,2,3,4,5',
  workingHoursStart: '09:00',
  workingHoursEnd: '17:00',
  timeZone: ZONE,
};

describe('computeEmailSla', () => {
  it('reports a neutral "due in" pill with plenty of time left', () => {
    const now = new Date('2026-01-05T18:00:00Z'); // Mon 13:00 — 4 working hours elapsed
    expect(computeEmailSla(BASE, now)).toEqual({ text: 'First response due in 4h · target 8h', tone: 'neutral' });
  });

  it('turns warning-tinted when little time remains', () => {
    const now = new Date('2026-01-05T20:30:00Z'); // Mon 15:30 — 6.5h elapsed, 1.5h left
    expect(computeEmailSla(BASE, now)).toEqual({ text: 'First response due in 2h · target 8h', tone: 'warning' });
  });

  it('turns error-tinted and reports overdue past the target', () => {
    const now = new Date('2026-01-06T16:00:00Z'); // Tue 11:00 — Mon 8h + Tue 2h = 10h elapsed
    expect(computeEmailSla(BASE, now)).toEqual({ text: 'First response overdue by 2h · target 8h', tone: 'error' });
  });

  it('shows a neutral Closed chip without fabricating a response time', () => {
    expect(computeEmailSla({ ...BASE, status: 'closed' })).toEqual({ text: 'Closed', tone: 'neutral' });
  });

  it('asks for no first response once the email was replied to, whether it was on time or late', () => {
    const repliedAt = new Date('2026-01-05T19:00:00Z');
    expect(computeEmailSla({ ...BASE, repliedAt }, new Date('2026-01-05T20:00:00Z'))).toBeNull();
    expect(computeEmailSla({ ...BASE, repliedAt }, new Date('2026-01-08T16:00:00Z'))).toBeNull();
    expect(computeEmailSla({ ...BASE, repliedAt, status: 'closed' })).toEqual({ text: 'Closed', tone: 'neutral' });
  });

  it.each(['SENT', 'DRAFTS', 'OUTBOX', 'TRASH', 'SPAM'] as const)('shows no pill in %s, open or closed', (folder) => {
    const now = new Date('2026-01-08T16:00:00Z');
    const folderId = ALL_FOLDERS[folder];
    expect(computeEmailSla({ ...BASE, folderId }, now)).toBeNull();
    expect(computeEmailSla({ ...BASE, folderId, status: 'closed' }, now)).toBeNull();
  });

  it('returns null when there is nothing truthful to compute', () => {
    expect(computeEmailSla({ ...BASE, receivedAt: null })).toBeNull();
    expect(computeEmailSla({ ...BASE, emailsHours: null })).toBeNull();
    expect(computeEmailSla({ ...BASE, workingDays: '' })).toBeNull();
  });
});
