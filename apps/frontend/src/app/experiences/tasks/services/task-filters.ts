import { ElementRef, Service, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import type { getAllOptionsType } from '../../../../../../../libs/common/src';
import { CachedPageShownService } from '../../../routing/cached-page-shown.service';

/** What the task list and the board are narrowed to. '' means not narrowed. */
export interface TaskFilterValues {
  search: string;
  /** A user's id, or UNASSIGNED. */
  assignee: string;
  priority: string;
}

export const UNASSIGNED = 'unassigned';
export const TASK_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

const NO_FILTERS: TaskFilterValues = { search: '', assignee: '', priority: '' };

/** The names of the filters in the address: `/tasks?q=sign&assignee=12&priority=high`. */
const PARAMS = { search: 'q', assignee: 'assignee', priority: 'priority' } as const;

const isActive = (values: TaskFilterValues): boolean => Object.values(values).some((value) => value !== '');

/** The filters both task pages share, so they stay when the user changes view or opens a task and returns. */
@Service()
export class TaskFiltersStore {
  public readonly values = signal<TaskFilterValues>(NO_FILTERS, {
    equal: (a, b) => a.search === b.search && a.assignee === b.assignee && a.priority === b.priority,
  });
}

export interface TaskFilterControl {
  readonly values: Signal<TaskFilterValues>;
  readonly active: Signal<boolean>;
  change(patch: Partial<TaskFilterValues>): void;
  clear(): void;
  /** The filters as the server reads them. */
  toOptions(): Pick<getAllOptionsType & object, 'searchStr' | 'filterModel'>;
}

/**
 * The filters of a task page, kept in its address so a reload, Back and a copied link show the same
 * tasks. Filters in the address win. A plain address, such as the breadcrumb of a task, keeps the
 * filters that were set and gets them added. Call it in a field initializer of the page.
 */
export function injectTaskFilters(): TaskFilterControl {
  const { values } = inject(TaskFiltersStore);
  const router = inject(Router);
  const route = inject(ActivatedRoute);
  const shown = inject(CachedPageShownService);
  const host = inject<ElementRef<HTMLElement>>(ElementRef);
  const params = toSignal(route.queryParamMap);
  /** Address changes made here that are not finished. Until then the address shows older filters. */
  let writing = 0;

  const adoptAddress = (): boolean => {
    const { queryParamMap } = route.snapshot;
    const assignee = queryParamMap.get(PARAMS.assignee) ?? '';
    const priority = queryParamMap.get(PARAMS.priority) ?? '';
    const inAddress: TaskFilterValues = {
      search: (queryParamMap.get(PARAMS.search) ?? '').trim(),
      assignee: assignee === UNASSIGNED || /^\d+$/.test(assignee) ? assignee : '',
      priority: TASK_PRIORITIES.find((name) => name === priority) ?? '',
    };
    if (!isActive(inAddress)) return false;
    values.set(inAddress);
    return true;
  };

  const writeAddress = async (): Promise<void> => {
    const { search, assignee, priority } = values();
    writing++;
    try {
      await router.navigate([], {
        relativeTo: route,
        queryParams: {
          [PARAMS.search]: search || null,
          [PARAMS.assignee]: assignee || null,
          [PARAMS.priority]: priority || null,
        },
        queryParamsHandling: 'merge',
        // Back leaves the page; it does not step through the filters that were tried.
        replaceUrl: true,
        // Keeps what the previous page passed on, such as the new task to highlight.
        state: window.history.state ?? undefined,
      });
    } finally {
      writing--;
    }
  };

  const change = (patch: Partial<TaskFilterValues>): void => {
    values.update((current) => ({ ...current, ...patch }));
    // Text typed just before leaving arrives when another page is open: that address is not ours.
    if (host.nativeElement.isConnected) void writeAddress();
  };

  // Before the page's first load, so that load is already narrowed.
  adoptAddress();
  effect(() => {
    params();
    shown.count();
    untracked(() => {
      if (writing === 0 && !adoptAddress() && isActive(values())) void writeAddress();
    });
  });

  return {
    values: values.asReadonly(),
    active: computed(() => isActive(values())),
    change,
    clear: () => change(NO_FILTERS),
    toOptions: () => {
      const { search, assignee, priority } = values();
      return {
        ...(search && { searchStr: search }),
        filterModel: {
          ...(assignee && { assigned_to: { value: assignee } }),
          ...(priority && { priority: { value: priority } }),
        },
      };
    },
  };
}
