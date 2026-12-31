import { countOf } from '@uxcommon/number-text';
import { type Signal, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import type { GridBulkAction, GridFiltersInForce } from '@frontend/shared/components/datagrid/types';
import { CustomFieldsService } from '@frontend/services/custom-fields.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ListsService } from './lists-service';
import { smartListFromFilters, smartListState } from './smart-list-from-filters';

/** What a list holds. */
export type ListObject = 'people' | 'households';

/** "1 person", "1,204 households". */
export function memberCountText(object: ListObject, count: number): string {
  return object === 'people' ? countOf(count, 'person', 'people') : countOf(count, 'household');
}

/** What the two actions need to know about the People or Households page they are on. */
interface ListMemberActionsHost {
  object: ListObject;
  /** The grid on that page. */
  grid: () => { clearAllSelection(): void; reloadAfterChange(): Promise<void> } | undefined;
  /** True while the grid is part of a list's page. */
  inline: Signal<boolean>;
  listId: Signal<string | null>;
  /** The name of the list whose page this is; null for a smart list, which picks its own members. */
  staticListName: Signal<string | null>;
  /** The members of the list on this page changed. */
  changed: () => void;
}

/**
 * The list actions for selected people or households: "Add to list" on their own pages, "Remove from
 * list" on the page of a static list, and neither on the page of a smart list. Call it from a field
 * initializer; it injects what it needs.
 */
export function injectListMemberActions(host: ListMemberActionsHost) {
  const alerts = inject(AlertService);
  const dialogs = inject(ConfirmDialogService);
  const lists = inject(ListsService);
  const campaigns = inject(CampaignContextService);
  const router = inject(Router);
  const customFields = inject(CustomFieldsService);

  /** The selected ids while the "Add to list" dialog is open. */
  const adding = signal<string[] | null>(null);
  let removing = false;

  async function remove(ids: string[]): Promise<void> {
    const list_id = host.listId();
    const name = host.staticListName();
    if (removing || !list_id || name === null) return;
    removing = true;
    try {
      const confirmed = await dialogs.confirm({
        title: 'Remove from list',
        message: `Remove ${memberCountText(host.object, ids.length)} from “${name}”? Only the list changes. ${
          host.object === 'people' ? 'The people stay in People.' : 'The households stay in Households.'
        }`,
        variant: 'warning',
        confirmText: 'Remove from list',
      });
      if (!confirmed) return;
      const { removed } = await lists.removeMembers({ list_id, member_ids: ids });
      alerts.showSuccess(`Removed ${memberCountText(host.object, removed)} from “${name}”.`);
      lists.triggerRefresh();
      host.changed();
      host.grid()?.clearAllSelection();
      await host.grid()?.reloadAfterChange();
    } catch (err) {
      alerts.showError(getUserErrorMessage(err, 'We couldn’t change the list. Try again.'));
    } finally {
      removing = false;
    }
  }

  function saveAsSmartList(filters: GridFiltersInForce): void {
    const { rules, cannot } = smartListFromFilters(host.object, campaigns.seatLabel(), filters, customFields.fields());
    if (cannot.length) {
      alerts.showInfo(
        `A smart list cannot store this: ${cannot.join('; ')}. Remove ${cannot.length === 1 ? 'it' : 'them'} from the filters, then save again.`,
      );
      return;
    }
    void router.navigate(['/lists', 'add'], { state: smartListState({ object: host.object, rules }) });
  }

  const bulkActions = computed<readonly GridBulkAction[]>(() => {
    if (!host.inline()) {
      return [{ id: 'add-to-list', label: 'Add to list', icon: 'queue-list', run: (ids) => adding.set(ids) }];
    }
    if (host.staticListName() === null) return [];
    return [{ id: 'remove-from-list', label: 'Remove from list', icon: 'x-circle', run: (ids) => void remove(ids) }];
  });

  return {
    adding: adding.asReadonly(),
    bulkActions,
    /** "Save as smart list" beside the filters. The page of a list has no filters of its own. */
    saveAsSmartList: computed(() => (host.inline() ? null : saveAsSmartList)),
    /** The dialog closed. Once the records are on a list, the selection has done its job. */
    closeAdding: (added: boolean): void => {
      adding.set(null);
      if (added) host.grid()?.clearAllSelection();
    },
  };
}
