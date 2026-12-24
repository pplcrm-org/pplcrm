import { Injectable, inject, signal } from '@angular/core';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';

type TagType = 'tag' | 'issue';

/**
 * How long "there are none" is believed, in ms. It saves the repeated requests of a workspace with
 * no tags, and is short because an import or a colleague can add the first tag without this
 * browser being told.
 */
const EMPTY_ANSWER_LIFETIME_MS = 30_000;

/**
 * Counts how often the list of tag or issue names became a different one. A page that shows the
 * names reads them again then, whichever page made or removed a tag.
 */
@Injectable({ providedIn: 'root' })
export class TagNamesChangedService {
  private readonly _version = signal(0);
  public readonly version = this._version.asReadonly();

  public notify(): void {
    this._version.update((n) => n + 1);
  }
}

@Injectable({ providedIn: 'root' })
export class TagOptionsService {
  private readonly tagsSvc = inject(TagsService);
  private readonly tagPaletteSvc = inject(TagPaletteService);
  private readonly changed = inject(TagNamesChangedService);

  public readonly tagNames: string[] = [];
  public readonly issueNames: string[] = [];

  private readonly pending: Record<TagType, Promise<void> | null> = { tag: null, issue: null };
  /** When the server last answered that there are no names. */
  private readonly emptySince: Record<TagType, number | null> = { tag: null, issue: null };

  async invalidate(type?: TagType): Promise<void> {
    for (const one of type ? [type] : (['tag', 'issue'] as const)) {
      this.pending[one] = null;
      this.emptySince[one] = null;
      await this.load(one);
    }
  }

  async getTagNames(type: TagType = 'tag'): Promise<string[]> {
    const live = this.namesOf(type);
    if (live.length > 0 || this.isKnownEmpty(type)) return live;
    await this.load(type);
    return live;
  }

  private namesOf(type: TagType): string[] {
    return type === 'issue' ? this.issueNames : this.tagNames;
  }

  private isKnownEmpty(type: TagType): boolean {
    const since = this.emptySince[type];
    return since !== null && Date.now() - since < EMPTY_ANSWER_LIFETIME_MS;
  }

  private load(type: TagType): Promise<void> {
    const running = this.pending[type];
    if (running) return running;

    const request: Promise<void> = this.fetchTagNames(type)
      .then(async (names) => {
        // invalidate() started a newer request; this answer is from before the change.
        if (this.pending[type] !== request) {
          await this.pending[type];
          return;
        }
        const live = this.namesOf(type);
        const same = live.length === names.length && live.every((name, i) => name === names[i]);
        // Mutate in-place so all external references stay valid
        live.splice(0, live.length, ...names);
        // A signal that holds this array does not notice the change, so say it.
        if (!same) this.changed.notify();
        this.emptySince[type] = names.length === 0 ? Date.now() : null;
        void this.tagPaletteSvc.ensurePalette();
      })
      .catch(() => {
        // Not an answer: the names already held stay, and the next caller asks again.
      })
      .finally(() => {
        if (this.pending[type] === request) this.pending[type] = null;
      });
    this.pending[type] = request;
    return request;
  }

  private async fetchTagNames(type: TagType): Promise<string[]> {
    const { rows } = await this.tagsSvc.getAll({ limit: 1000, offset: 0, orderBy: ['name'], type });
    const names = Array.isArray(rows)
      ? rows
          .map((row) => (row?.['name'] != null ? String(row['name']).trim() : ''))
          .filter((name): name is string => name.length > 0)
      : [];
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
  }
}
