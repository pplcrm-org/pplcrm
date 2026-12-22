import { describe, expect, it } from 'vitest';

import { activityKind } from './email-activities';

describe('activityKind', () => {
  it.each([
    [{ activity: 'delete', metadata: { folder_id: '5' } }, 'trash'],
    [{ activity: 'delete', metadata: { permanent: true } }, 'delete-forever'],
    [{ activity: 'update', metadata: { action: 'restore' } }, 'restore'],
    [{ activity: 'update', metadata: { is_favourite: true } }, 'star'],
    [{ activity: 'update', metadata: { is_favourite: false } }, 'unstar'],
    [{ activity: 'update', metadata: { action: 'comment', comment_id: '9' } }, 'comment'],
    [{ activity: 'update', metadata: { action: 'reply' } }, 'reply'],
    [{ activity: 'update', metadata: { action: 'forward' } }, 'forward'],
    [{ activity: 'update', metadata: { folder_id: '4' } }, 'move'],
    [{ activity: 'update', metadata: '{"folder_id":"5"}' }, 'trash'],
    [{ activity: 'assign', metadata: { assigned_to_name: 'Ann' } }, 'assign'],
    [{ activity: 'close' }, 'close'],
    [{ activity: 'update' }, 'other'],
  ])('%o is %s', (row, kind) => {
    expect(activityKind(row)).toBe(kind);
  });
});
