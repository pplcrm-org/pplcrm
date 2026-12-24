import { Injector, Service, inject } from '@angular/core';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { RecordListsService, type RecordKind } from '@frontend/services/record-lists.service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';

import { ImportsService } from './imports-service';

/** How often to ask while no page does. The imports page and the wizard ask more often. */
const WATCH_INTERVAL_MS = 15_000;

const RECORD_KINDS: readonly RecordKind[] = ['persons', 'households', 'companies', 'tasks'];

/** The parts of an import that this service reads. */
interface WatchedImport {
  id: string;
  status: string;
  source: string;
}

interface DeletedWithImport {
  deletePeople?: boolean;
  deleteHouseholds?: boolean;
  deleteCompanies?: boolean;
  deleteTasks?: boolean;
}

/**
 * Reloads the list pages when an import ends. An import runs on the server, and the People page
 * and the others stay in memory meanwhile, so without this they go on showing the rows from before.
 * It goes on after the page that started the import is closed.
 */
@Service()
export class ImportWatchService {
  private readonly imports = inject(ImportsService);
  private readonly recordLists = inject(RecordListsService);
  private readonly injector = inject(Injector);

  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** An import was sent. It can be over before anybody sees it run. */
  public started(importId: string): void {
    this.running.add(String(importId));
    this.askLater();
  }

  /** Give every answer about the imports to this method. */
  public observe(items: readonly WatchedImport[]): void {
    const listed = new Set<string>();
    for (const item of items) {
      const id = String(item.id);
      listed.add(id);
      if (item.status === 'pending' || item.status === 'processing') this.running.add(id);
      // Also when it failed: the rows before the failure can be stored.
      else if (this.running.delete(id)) this.reload(RECORD_KINDS.filter((kind) => kind === item.source));
    }
    for (const id of this.running) if (!listed.has(id)) this.running.delete(id);
    this.askLater();
  }

  /** An import was deleted, and these of its records with it. */
  public recordsDeleted(deleted: DeletedWithImport): void {
    const kinds: RecordKind[] = [];
    if (deleted.deletePeople) kinds.push('persons');
    if (deleted.deleteHouseholds) kinds.push('households');
    if (deleted.deleteCompanies) kinds.push('companies');
    if (deleted.deleteTasks) kinds.push('tasks');
    this.reload(kinds);
  }

  private reload(kinds: readonly RecordKind[]): void {
    if (kinds.length === 0) return;
    for (const kind of kinds) this.recordLists.reload(kind);
    // An import can make tags and add its people to a list.
    this.injector.get(ListsRefreshService).trigger();
    this.injector.get(TagsService).triggerRefresh();
    void this.injector.get(TagOptionsService).invalidate();
  }

  private askLater(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.running.size > 0 ? setTimeout(() => void this.ask(), WATCH_INTERVAL_MS) : undefined;
  }

  private async ask(): Promise<void> {
    try {
      this.observe(await this.imports.list({ silent: true }));
    } catch {
      this.askLater(); // no answer this time
    }
  }
}
