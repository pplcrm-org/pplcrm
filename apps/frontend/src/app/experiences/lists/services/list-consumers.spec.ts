import { describe, expect, it } from 'vitest';

import { buildDeleteConfirmMessage, deletionRefusal } from './list-consumers';

const consumers = (over: Record<string, unknown> = {}) => ({
  newsletters: [],
  forms: [],
  teams: [],
  other_campaign_count: 0,
  ...over,
});

describe('buildDeleteConfirmMessage', () => {
  it('says only the list is removed when nothing uses it', () => {
    expect(buildDeleteConfirmMessage('Donors', consumers())).toBe(
      'Delete Donors? The people and households in it are not affected. Only the list is removed.',
    );
  });

  it('names what uses the list and counts what other campaigns use it in', () => {
    const value = consumers({
      newsletters: [{ name: 'June' }, { name: 'July' }],
      teams: [{ name: 'North' }],
      other_campaign_count: 2,
    });
    expect(buildDeleteConfirmMessage('Donors', value)).toContain(
      'Donors is used by newsletters (June, July); teams (North); 2 items in other campaigns. Deleting it',
    );
  });

  it('still warns when only another campaign uses the list', () => {
    expect(buildDeleteConfirmMessage('Donors', consumers({ other_campaign_count: 1 }))).toContain(
      'Donors is used by 1 item in another campaign. Deleting it',
    );
  });
});

describe('deletionRefusal', () => {
  it('is the reason the server gives, and nothing when the list can be deleted or the answer is missing', () => {
    expect(deletionRefusal(consumers({ delete_refusal: 'Not yet.' }))).toBe('Not yet.');
    expect(deletionRefusal(consumers({ delete_refusal: null }))).toBeNull();
    expect(deletionRefusal(null)).toBeNull();
  });
});
