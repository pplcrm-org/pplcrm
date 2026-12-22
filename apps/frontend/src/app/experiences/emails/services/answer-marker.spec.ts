import { describe, expect, it } from 'vitest';

import { answerFieldsOf, answerMarkers, answerPatchOf, answeredOriginalOf } from './answer-marker';

const NOW = new Date(2026, 11, 22, 9, 0);
const DEC_21 = new Date(2026, 11, 21, 15, 4);

describe('answerMarkers', () => {
  it('has nothing for an unanswered email', () => {
    expect(answerMarkers({}, '13', NOW)).toEqual([]);
  });

  it('says "You replied" when the signed-in user replied', () => {
    const [m] = answerMarkers({ replied_at: DEC_21, replied_by_id: '13', replied_by_name: 'Ann Kay' }, '13', NOW);
    expect(m).toMatchObject({ kind: 'reply', icon: 'reply' });
    expect(m?.line).toBe('You replied on Dec 21, 3:04 PM');
    expect(m?.tooltip).toBe('Replied by you · Dec 21');
  });

  it('names a teammate who replied, and says so when the name is unknown', () => {
    expect(
      answerMarkers({ replied_at: DEC_21, replied_by_id: '14', replied_by_name: 'Sam Lee' }, '13', NOW)[0]?.line,
    ).toBe('Sam Lee replied on Dec 21, 3:04 PM');
    expect(answerMarkers({ replied_at: DEC_21, replied_by_id: '14' }, '13', NOW)[0]?.line).toBe(
      'A teammate replied on Dec 21, 3:04 PM',
    );
  });

  it('says a reply written in the mailbox came from the mailbox', () => {
    const [m] = answerMarkers({ replied_at: DEC_21, replied_by_id: null }, '13', NOW);
    expect(m?.line).toBe('Replied from the mailbox on Dec 21, 3:04 PM');
    expect(m?.tooltip).toBe('Replied from the mailbox · Dec 21');
  });

  it('lists the reply first and the forward second', () => {
    const markers = answerMarkers(
      {
        replied_at: DEC_21,
        replied_by_id: '13',
        forwarded_at: DEC_21,
        forwarded_by_id: '14',
        forwarded_by_name: 'Sam Lee',
      },
      '13',
      NOW,
    );
    expect(markers.map((m) => m.line)).toEqual([
      'You replied on Dec 21, 3:04 PM',
      'Sam Lee forwarded on Dec 21, 3:04 PM',
    ]);
    expect(markers[1]?.tooltip).toBe('Forwarded by Sam Lee · Dec 21');
  });

  it('adds the year for an answer from another year', () => {
    const [m] = answerMarkers({ replied_at: new Date(2025, 0, 3, 8, 5), replied_by_id: '13' }, '13', NOW);
    expect(m?.line).toBe('You replied on Jan 3, 2025, 8:05 AM');
    expect(m?.tooltip).toBe('Replied by you · Jan 3, 2025');
  });
});

describe('answerFieldsOf', () => {
  it('turns server strings into dates and drops nulls', () => {
    expect(
      answerFieldsOf({
        replied_at: DEC_21.toISOString(),
        replied_by_id: null,
        forwarded_at: null,
        forwarded_by_id: '7',
      }),
    ).toEqual({
      replied_at: DEC_21,
      replied_by_id: undefined,
      replied_by_name: undefined,
      forwarded_at: undefined,
      forwarded_by_id: '7',
      forwarded_by_name: undefined,
    });
  });
});

describe('answeredOriginalOf / answerPatchOf', () => {
  it('reads the marker the send route returned and turns it into a patch for the original', () => {
    const mark = answeredOriginalOf({
      id: '99',
      answered_original: { email_id: 5, kind: 'forward', at: DEC_21.toISOString(), by_id: '13', by_name: 'Ann Kay' },
    });
    expect(mark).toEqual({ email_id: '5', kind: 'forward', at: DEC_21.toISOString(), by_id: '13', by_name: 'Ann Kay' });
    expect(mark && answerPatchOf(mark)).toEqual({
      forwarded_at: DEC_21,
      forwarded_by_id: '13',
      forwarded_by_name: 'Ann Kay',
    });
  });

  it('ignores a send that answered nothing, or a malformed marker', () => {
    expect(answeredOriginalOf({ id: '99' })).toBeUndefined();
    expect(
      answeredOriginalOf({ answered_original: { email_id: '5', kind: 'other', at: 'x', by_id: '1' } }),
    ).toBeUndefined();
    expect(answeredOriginalOf(null)).toBeUndefined();
  });
});
