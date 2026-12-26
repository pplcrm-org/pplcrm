import { TestBed } from '@angular/core/testing';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TagAdminActions, type TagAdminRow } from './tag-admin-actions';

const row = (id: string, name: string, more: Partial<TagAdminRow> = {}): TagAdminRow =>
  ({
    id,
    name,
    color: null,
    description: null,
    deletable: true,
    use_count_people: 4,
    use_count_households: 1,
    recent_applications_30d: 0,
    last_applied_at: null,
    ...more,
  }) as TagAdminRow;

/** Renaming, merging and deleting change every person who has the tag, and cannot be taken back. */
describe('TagAdminActions', () => {
  const donor = row('1', 'donor');
  const giver = row('2', 'giver');
  const tags = { rename: vi.fn(), merge: vi.fn(), delete: vi.fn() };
  const dialogs = { prompt: vi.fn(), choose: vi.fn(), confirm: vi.fn() };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  let actions: TagAdminActions;

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: TagsService, useValue: tags },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AlertService, useValue: alerts },
        { provide: TagOptionsService, useValue: { invalidate: vi.fn() } },
      ],
    });
    actions = TestBed.inject(TagAdminActions);
  });

  it('moves everybody from the tag of the row into the chosen one, not the other way round', async () => {
    dialogs.choose.mockResolvedValue(giver);

    expect(await actions.merge(donor, [giver], 'tag')).toBe(giver);

    expect(dialogs.choose.mock.calls[0]?.[0].message).toContain('"donor" is then deleted');
    expect(tags.merge.mock.calls).toEqual([['1', '2']]);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Merged "donor" into "giver".');
  });

  it('deletes the tag of the row once, after a question that says how many records lose it', async () => {
    dialogs.confirm.mockResolvedValue(true);

    expect(await actions.delete(donor, 'tag')).toBe(true);

    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('"donor" is applied to 5 applications');
    expect(tags.delete.mock.calls.map(([id]) => id)).toEqual(['1']);
  });

  it('changes nothing when the user closes the question', async () => {
    dialogs.choose.mockResolvedValue(null);
    dialogs.confirm.mockResolvedValue(false);
    dialogs.prompt.mockResolvedValue(null);

    expect(await actions.merge(donor, [giver], 'tag')).toBeNull();
    expect(await actions.delete(donor, 'tag')).toBe(false);
    expect(await actions.rename(donor, 'tag')).toBeNull();
    dialogs.prompt.mockResolvedValue(' Donor ');
    expect(await actions.rename(donor, 'tag')).toBeNull();

    for (const change of Object.values(tags)) expect(change).not.toHaveBeenCalled();
  });

  it('neither merges nor deletes a protected tag', async () => {
    const volunteer = row('3', 'volunteer', { deletable: false });
    dialogs.choose.mockResolvedValue(giver);
    dialogs.confirm.mockResolvedValue(true);

    expect(await actions.merge(volunteer, [giver], 'tag')).toBeNull();
    expect(await actions.delete(volunteer, 'tag')).toBe(false);

    expect(alerts.showError).toHaveBeenCalledTimes(2);
    expect(tags.merge).not.toHaveBeenCalled();
    expect(tags.delete).not.toHaveBeenCalled();
  });

  it('says what the server refused, and does not report the change as done', async () => {
    const refusal = 'Another tag already has that name.';
    for (const change of Object.values(tags)) change.mockRejectedValue(new Error(refusal));
    dialogs.choose.mockResolvedValue(giver);
    dialogs.confirm.mockResolvedValue(true);
    dialogs.prompt.mockResolvedValue('giver');

    expect(await actions.merge(donor, [giver], 'tag')).toBeNull();
    expect(await actions.delete(donor, 'tag')).toBe(false);
    expect(await actions.rename(donor, 'tag')).toBeNull();

    expect(alerts.showError.mock.calls).toEqual([[refusal], [refusal], [refusal]]);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });
});
