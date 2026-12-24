import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { injectListMemberActions } from './list-member-actions';
import { ListsService } from './lists-service';

describe('list actions for selected records', () => {
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn() };
  const lists = { removeMembers: vi.fn(), triggerRefresh: vi.fn() };
  const grid = { clearAllSelection: vi.fn(), reloadAfterChange: vi.fn() };
  const changed = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    dialogs.confirm.mockResolvedValue(true);
    lists.removeMembers.mockResolvedValue({ removed: 2 });
    TestBed.configureTestingModule({
      providers: [
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: ListsService, useValue: lists },
      ],
    });
  });

  const actionsOn = (page: { inline: boolean; staticListName: string | null }) =>
    TestBed.runInInjectionContext(() =>
      injectListMemberActions({
        object: 'people',
        grid: () => grid,
        inline: signal(page.inline),
        listId: signal(page.inline ? '5' : null),
        staticListName: signal(page.staticListName),
        changed,
      }),
    );
  const labels = (page: { inline: boolean; staticListName: string | null }) =>
    actionsOn(page)
      .bulkActions()
      .map((action) => action.label);
  const flush = () => new Promise((resolve) => setTimeout(resolve));

  it('adds on the People page, removes on a static list, and does neither on a smart list', () => {
    expect(labels({ inline: false, staticListName: null })).toEqual(['Add to list']);
    expect(labels({ inline: true, staticListName: 'Door knockers' })).toEqual(['Remove from list']);
    expect(labels({ inline: true, staticListName: null })).toEqual([]);
  });

  it('opens the dialog with the selected ids, and drops the selection only after adding', () => {
    const actions = actionsOn({ inline: false, staticListName: null });
    actions.bulkActions()[0]?.run(['1', '2']);
    expect(actions.adding()).toEqual(['1', '2']);
    actions.closeAdding(false);
    expect(actions.adding()).toBeNull();
    expect(grid.clearAllSelection).not.toHaveBeenCalled();
    actions.closeAdding(true);
    expect(grid.clearAllSelection).toHaveBeenCalledTimes(1);
  });

  it('removes after a confirmation that says the people stay', async () => {
    actionsOn({ inline: true, staticListName: 'Door knockers' }).bulkActions()[0]?.run(['1', '2']);
    await flush();
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toBe(
      'Remove 2 people from “Door knockers”? Only the list changes. The people stay in People.',
    );
    expect(lists.removeMembers).toHaveBeenCalledWith({ list_id: '5', member_ids: ['1', '2'] });
    expect(alerts.showSuccess).toHaveBeenCalledWith('Removed 2 people from “Door knockers”.');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(grid.reloadAfterChange).toHaveBeenCalledTimes(1);
  });

  it('removes nothing when the confirmation is cancelled', async () => {
    dialogs.confirm.mockResolvedValue(false);
    actionsOn({ inline: true, staticListName: 'Door knockers' }).bulkActions()[0]?.run(['1']);
    await flush();
    expect(lists.removeMembers).not.toHaveBeenCalled();
  });

  it('keeps the selection when the server refuses', async () => {
    lists.removeMembers.mockRejectedValue(new Error('refused'));
    actionsOn({ inline: true, staticListName: 'Door knockers' }).bulkActions()[0]?.run(['1']);
    await flush();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(grid.clearAllSelection).not.toHaveBeenCalled();
  });
});
