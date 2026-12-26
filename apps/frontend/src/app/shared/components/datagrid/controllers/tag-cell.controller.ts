import { Injectable, inject } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { DataGrid } from '../datagrid';
import type { ColumnDef as ColDef } from '../grid-defaults';
import { isRecord } from '../is-record';
import { GridStoreService } from '../services/grid-store.service';
import { TagOptionsService } from '../services/tag-options.service';
import { DataGridUtilsService } from '../services/utils.service';
import type { GridRow } from '../types';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

type TagDiff = {
  toAdd: string[];
  toRemove: string[];
  hasChanges: boolean;
};

@Injectable()
export class TagCellController {
  private readonly store = inject(GridStoreService);
  private readonly alertSvc = inject(AlertService);
  private readonly utilsSvc = inject(DataGridUtilsService);
  private readonly dgTagOptionsSvc = inject(TagOptionsService);

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  public openBulkTag(mode: 'add' | 'remove'): void {
    this.grid.bulkTagValue.set('');
    this.grid.bulkTagMode.set(mode);
  }

  public cancelBulkTag(): void {
    this.grid.bulkTagMode.set(null);
    this.grid.bulkTagValue.set('');
  }

  public async applyBulkTag(): Promise<void> {
    const tag = this.grid.bulkTagValue().trim();
    if (!tag) return;
    const ids = this.grid
      .getSelectedRows()
      .map((r) => String((r as { id?: unknown }).id ?? ''))
      .filter(Boolean);
    if (!ids.length) return;
    if (this.grid.bulkTagMode() === 'remove') {
      await this.removeBulkTag(ids, tag);
      return;
    }
    try {
      // One bulk call (chunked in the service) — this used to await one attachTag mutation per
      // selected row, so tagging a "select all matching" selection was thousands of sequential
      // round trips with partial state left behind on a mid-loop failure.
      await this.grid.gridSvc.attachTagToMany(ids, tag, 'tag');
      // Toast repeats the scale (§2 / §7.5).
      this.alertSvc.showSuccess(`Added ${tag} to ${ids.length} ${this.grid.nounFor(ids.length)}.`);
      this.cancelBulkTag();
      void this.dgTagOptionsSvc.invalidate('tag');
      await this.grid.reloadAfterChange();
    } catch (err) {
      console.error('Bulk tag failed', err);
      this.alertSvc.showError(`We couldn’t add "${tag}" to all selected ${this.grid.entityNounPlural}.`);
    }
  }

  private async removeBulkTag(ids: string[], tag: string): Promise<void> {
    try {
      const removed = await this.grid.gridSvc.detachTagFromMany(ids, tag, 'tag');
      if (removed === 0) {
        this.alertSvc.showInfo(`No selected ${this.grid.entityNoun} has the tag "${tag}".`);
        return;
      }
      this.alertSvc.showSuccess(`Removed ${tag} from ${removed} ${this.grid.nounFor(removed)}.`);
      this.cancelBulkTag();
      await this.grid.reloadAfterChange();
    } catch (err) {
      console.error('Bulk tag removal failed', err);
      this.alertSvc.showError(`We couldn’t remove "${tag}" from all selected ${this.grid.entityNounPlural}.`);
    }
  }

  public tagsAsStrings(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const tags: string[] = [];
    for (const entry of value) {
      const normalized = entry == null ? '' : String(entry).trim();
      if (normalized) tags.push(normalized);
    }
    return tags;
  }

  public async handleTagRemoved(row: GridRow, col: ColDef, tagName: string) {
    if (!col?.field || !this.isTagColumn(col)) return;
    const trimmed = typeof tagName === 'string' ? tagName.trim() : '';
    if (!trimmed) return;

    const current = this.grid.getCellValue(row, col);
    const previous = this.utilsSvc.normalizeTagSelection(current);
    if (!previous.includes(trimmed)) return;

    const next = previous.filter((tag) => tag !== trimmed);
    await this.persistTagSelection(row, col, next, {
      successMessage: `Removed tag "${trimmed}"`,
    });
  }

  public isTagColumn(col: ColDef): boolean {
    if (!col) return false;
    if (col.tagColumn) return true;
    const field = (col.field ?? '').toLowerCase();
    return field === 'tags' || field === 'issues';
  }

  public async commitTagColumn(row: GridRow, col: ColDef) {
    try {
      const next = this.utilsSvc.normalizeTagSelection(this.grid.editingValue());
      await this.persistTagSelection(row, col, next);
    } finally {
      this.grid.closeEditor(this.grid.toId(row), col.field);
    }
  }

  public tagEditorChoices(col: ColDef): string[] {
    const opts = this.grid.selectEditorOptions(col);
    return (opts?.choices.map((c) => c.value).filter(Boolean) ?? []).sort();
  }

  public filteredTagChoices(col: ColDef): string[] {
    const q = this.grid.tagSearch().trim().toLowerCase();
    const all = this.tagEditorChoices(col);
    return q ? all.filter((t) => t.toLowerCase().includes(q)) : all;
  }

  public isTagChecked(tag: string): boolean {
    const v = this.grid.editingValue();
    return Array.isArray(v) && v.includes(tag);
  }

  public toggleTagInEditor(tag: string, checked: boolean) {
    const raw = this.grid.editingValue();
    const current: string[] = Array.isArray(raw) ? raw.map((t) => String(t)) : [];
    if (checked && !current.includes(tag)) {
      this.grid.editingValue.set([...current, tag]);
    } else if (!checked) {
      this.grid.editingValue.set(current.filter((t) => t !== tag));
    }
  }

  public async persistTagSelection(row: GridRow, col: ColDef, desired: string[], opts?: { successMessage?: string }) {
    const field = col.field;
    if (!field) return;

    const id = this.grid.toId(row);
    if (!id) return;

    const previous = this.utilsSvc.normalizeTagSelection(this.grid.getCellValue(row, col));
    const next = this.utilsSvc.normalizeTagSelection(desired);

    const diff = this.diffTagSelection(previous, next);
    if (!diff.hasChanges) return;
    // Changes the cell on screen only: no undo step and no "saved" flash.
    const showTags = (tags: string[]) => {
      row[field] = [...tags];
      this.grid.rows.update((rows) => rows.map((r) => (this.grid.toId(r) === id ? { ...r, [field]: [...tags] } : r)));
      this.grid.updateTableWindowFn(this.grid.startIndex(), this.grid.endIndex());
    };

    showTags(next);

    try {
      await this.applyTagDiff(id, diff, col);
      const finalTags = await this.refreshTagsFromServer(id, next, col);
      // The undo step holds what this edit changed, not the tags others added meanwhile, so that
      // undo does not remove theirs.
      this.grid.updateEditedRowInCachesFn(id, field, next, previous, this.tagTypeFor(col));
      showTags(finalTags);
      this.notifyTagSuccess(opts?.successMessage, diff);
    } catch {
      showTags(previous);
      const errorMsg =
        this.tagTypeFor(col) === 'issue'
          ? 'We couldn’t update the issues. Try again.'
          : 'We couldn’t update the tags. Try again.';
      this.alertSvc.showError(errorMsg);
    }
  }

  /** Resolve whether a column edits tags or issues from its renderer params. */
  public tagTypeFor(col?: ColDef): 'tag' | 'issue' {
    const params: unknown = col?.cellRendererParams;
    return isRecord(params) && params['tagType'] === 'issue' ? 'issue' : 'tag';
  }

  private diffTagSelection(previous: string[], next: string[]): TagDiff {
    const toAdd = next.filter((tag) => !previous.includes(tag));
    const toRemove = previous.filter((tag) => !next.includes(tag));
    return {
      toAdd,
      toRemove,
      hasChanges: toAdd.length > 0 || toRemove.length > 0,
    };
  }

  private async applyTagDiff(id: string, diff: TagDiff, col?: ColDef): Promise<void> {
    const type = this.tagTypeFor(col);

    for (const tag of diff.toRemove) {
      const detachResult = await this.grid.gridSvc.detachTag(id, tag, type);
      if (detachResult === false) {
        throw new Error('We couldn’t remove that tag. Try again.');
      }
    }

    for (const tag of diff.toAdd) {
      await this.grid.gridSvc.attachTag(id, tag, type);
    }

    // Bust the cache so the next tag/issue dropdown open re-fetches fresh names
    if (diff.toAdd.length > 0 || diff.toRemove.length > 0) {
      void this.dgTagOptionsSvc.invalidate(type);
    }
  }

  private async refreshTagsFromServer(id: string, fallback: string[], col?: ColDef): Promise<string[]> {
    try {
      const type = this.tagTypeFor(col);
      const refreshed = await this.grid.gridSvc.getTags(id, type);
      if (Array.isArray(refreshed)) {
        return [...refreshed];
      }
    } catch {
      // ignore refresh errors; fall back to optimistic state
    }
    return fallback;
  }

  private notifyTagSuccess(successMessage: string | undefined, diff: TagDiff) {
    const message = successMessage ?? this.buildTagSuccessMessage(diff);
    if (message) this.alertSvc.showSuccess(message);
  }

  private buildTagSuccessMessage(diff: TagDiff): string | undefined {
    const additions = diff.toAdd;
    const removals = diff.toRemove;
    if (!additions.length && !removals.length) return undefined;

    if (additions.length && !removals.length) {
      return additions.length === 1 ? `Added tag "${additions[0]}"` : `Added ${additions.length} tags`;
    }

    if (removals.length && !additions.length) {
      return removals.length === 1 ? `Removed tag "${removals[0]}"` : `Removed ${removals.length} tags`;
    }

    const parts: string[] = [];
    if (additions.length) {
      parts.push(additions.length === 1 ? `added "${additions[0]}"` : `added ${additions.length} tags`);
    }
    if (removals.length) {
      parts.push(removals.length === 1 ? `removed "${removals[0]}"` : `removed ${removals.length} tags`);
    }
    return `Tags updated (${parts.join('; ')})`;
  }
}
