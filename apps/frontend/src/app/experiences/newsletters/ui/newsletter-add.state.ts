import { Injectable, computed, inject, signal } from '@angular/core';
import { instantFromZonedInput } from '@common';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { DateFormatService } from '../../../shared/services/date-format.service';
import { injectWorkspaceZone } from '../../../shared/workspace-zone';
import { NewslettersService } from '../services/newsletters-service';
import type { SavedNewsletterTemplate } from '../services/newsletters-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import {
  EMPTY_REGULAR_PAYLOAD,
  TEMPLATE_OPTIONS,
  type RegularNewsletterPayload,
  type TemplatePreset,
  type TemplateSelection,
} from './newsletter-add.model';
import { compileTemplateHtml, compileTemplatePlainText } from './newsletter-templates';

/**
 * How many lists and how many tags the audience pickers load. The pickers show every option at
 * once (there is no paging control in the wizard), so at the old value of 100 a workspace with
 * more than 100 lists or tags simply could not target the rest — silently. 1,000 is under the
 * server's 5,000-row ceiling and above any realistic count.
 */
const AUDIENCE_PICKER_LIMIT = 1000;

/** For the calls whose failure the wizard shows itself. */
const QUIET = { skipErrorHandler: true };

/**
 * The state of one open newsletter wizard that more than one of its parts reads or writes: the
 * payload being composed, whether it has unsaved changes, which template it started from, the
 * workspace's saved templates, the lists and tags the audience can be built from, and the audience
 * estimate worked out from them.
 *
 * Provided by `NewsletterAddComponent` (not at the root), so every wizard gets its own instance
 * and the step components under it inject that same one. The signal form that wraps `payload`
 * is built by `NewsletterAddComponent` and handed to the steps that bind fields.
 */
@Injectable()
export class NewsletterComposeState {
  private readonly alertSvc = inject(AlertService);
  private readonly listsSvc = inject(ListsService);
  private readonly newslettersSvc = inject(NewslettersService);
  private readonly tagsSvc = inject(TagsService);

  /** Raw wizard payload — the single source of truth the signal-form wraps. */
  public readonly payload = signal<RegularNewsletterPayload>({ ...EMPTY_REGULAR_PAYLOAD });
  /** Set true once the user has changed anything in the wizard, so the leave guard only fires on real work. */
  public readonly dirty = signal(false);
  /** Set true after a blocked Next/Send so inline field errors appear even before the field is touched. */
  public readonly showFieldErrors = signal(false);

  /** True while "Schedule for later" is chosen and the date or the time is still missing. */
  public readonly requiresScheduleDate = computed(() => {
    const raw = this.payload();
    if (raw.timingMode !== 'schedule') return false;
    return !raw.scheduledDate || !raw.scheduledTime;
  });

  // --- The send time, typed on the workspace's clock ------------------------

  private readonly dates = inject(DateFormatService);
  private readonly workspaceZone = injectWorkspaceZone();
  /** The workspace's zone, or null until it is known. */
  public readonly zone = this.workspaceZone.zone;

  /** The moment the picked date and time stand for. Null while one is missing or the zone is not known. */
  public readonly scheduledAt = computed(() => {
    const { scheduledDate, scheduledTime } = this.payload();
    const zone = this.zone();
    if (!zone || !scheduledDate || !scheduledTime) return null;
    return instantFromZonedInput(`${scheduledDate}T${scheduledTime}`, zone);
  });

  /**
   * The template the draft currently starts from; the review step shows its name. Null when it is not
   * known: a stored draft does not say which template it was made from.
   */
  public readonly selectedTemplate = signal<TemplateSelection | null>({ kind: 'preset', id: 'empty' });

  // --- Saved templates ("Your templates") -----------------------------------

  public readonly savedTemplates = signal<SavedNewsletterTemplate[]>([]);
  private readonly _templatesLoading = createLoadingGate();
  public readonly templatesLoading = this._templatesLoading.visible;

  // --- Audience: the lists and tags to choose from, and what is chosen ------

  /** Every loaded list, also those of households, so that one chosen earlier still shows its name. */
  private readonly allLists = signal<Array<{ id: string; name: string; size: number; object: string }>>([]);
  /** The lists on offer. Not those of households: a newsletter goes to people only. */
  public readonly availableLists = computed(() =>
    this.allLists()
      .filter((list) => list.object !== 'households')
      .map(({ id, name, size }) => ({ id, name, size })),
  );
  public readonly availableTags = signal<Array<{ id: string; name: string; usage: number }>>([]);
  public readonly excludeListIds = computed(() => this.payload().excludeLists);
  public readonly excludeTagsList = computed(() => this.payload().excludeTags);
  public readonly includeListIds = computed(() => this.payload().includeLists);
  public readonly includeTagsList = computed(() => this.payload().includeTags);
  public readonly loadingLists = signal<boolean>(false);
  public readonly loadingTags = signal<boolean>(false);

  // --- Audience math (every line is real; the total is the single source) ---

  public readonly includedListsTotal = computed(() => this.sumListSizes(this.includeListIds()));
  public readonly excludedListsTotal = computed(() => this.sumListSizes(this.excludeListIds()));
  public readonly includedTagsTotal = computed(() => this.sumTagUsage(this.includeTagsList()));
  public readonly excludedTagsTotal = computed(() => this.sumTagUsage(this.excludeTagsList()));
  public readonly estimatedAudienceCount = computed(() => {
    const estimate =
      this.includedListsTotal() + this.includedTagsTotal() - this.excludedListsTotal() - this.excludedTagsTotal();
    return estimate > 0 ? Math.round(estimate) : 0;
  });
  public readonly hasAudienceSelection = computed(
    () =>
      this.includeListIds().length > 0 ||
      this.includeTagsList().length > 0 ||
      this.excludeListIds().length > 0 ||
      this.excludeTagsList().length > 0,
  );

  /**
   * Counts the user's changes. Autosave watches it to know when to save, and a save clears `dirty`
   * only if this has not moved while the save was in flight (a change made during it is not in it).
   */
  public readonly revision = signal(0);

  /** Records that the user has changed something, so the leave guard asks before the work is lost. */
  public markDirty(): void {
    if (!this.dirty()) this.dirty.set(true);
    this.revision.update((n) => n + 1);
  }

  /** Waits until `scheduledAt` can be worked out. Rejects with a message to show. */
  public waitForZone(): Promise<string> {
    return this.workspaceZone.wait();
  }

  /** The picked date, for example "March 15, 2027"; empty without one. */
  public scheduledDateLabel(): string {
    const { scheduledDate } = this.payload();
    // Noon, so that it is the same day whatever the time zone does.
    return this.dates.format(instantFromZonedInput(`${scheduledDate}T12:00`, this.dates.timeZone()));
  }

  /** The picked date with the time when there is one, for example "March 15, 2027, 9:30 AM EDT". */
  public scheduledWhenLabel(): string {
    return this.dates.formatDateTime(this.scheduledAt()) || this.scheduledDateLabel();
  }

  /** The display name of the template the draft currently starts from, or null when it is not known. */
  public selectedTemplateName(): string | null {
    const selection = this.selectedTemplate();
    if (!selection) return null;
    if (selection.kind === 'preset') {
      return TEMPLATE_OPTIONS.find((t) => t.id === selection.id)?.name ?? 'Template';
    }
    return this.savedTemplates().find((t) => t.id === selection.id)?.name ?? 'Saved template';
  }

  /**
   * Selects a built-in template and overwrites the draft's HTML and plain text with it. Does not
   * mark the draft as changed: the wizard also calls this for its starting default, which is not
   * a user edit.
   */
  public applyTemplate(preset: TemplatePreset): void {
    this.selectedTemplate.set({ kind: 'preset', id: preset });
    this.setTemplateContent(compileTemplateHtml(preset), compileTemplatePlainText(preset));
  }

  /** Selects a saved template and overwrites the draft's HTML and plain text with its stored content. */
  public applySavedTemplate(template: SavedNewsletterTemplate): void {
    this.selectedTemplate.set({ kind: 'saved', id: template.id });
    this.setTemplateContent(template.html_content, template.plain_text_content);
  }

  /**
   * True when the draft holds content that choosing a template would destroy. Empty content and the
   * unchanged content of a template are not lost: the template can be chosen again. All templates
   * are compared, because a stored draft does not say which one it started from, and because a
   * saved template that was deleted meanwhile cannot be chosen again.
   */
  public hasWrittenContent(): boolean {
    const html = this.payload().htmlContent;
    if (!html.trim()) return false;
    return (
      !TEMPLATE_OPTIONS.some((t) => compileTemplateHtml(t.id) === html) &&
      !this.savedTemplates().some((t) => t.html_content === html)
    );
  }

  private setTemplateContent(htmlContent: string, plainTextContent: string): void {
    this.payload.update((p) => ({ ...p, htmlContent, plainTextContent }));
  }

  /** Loads the workspace's saved templates. A failure is silent: the built-in templates still serve. */
  public async loadSavedTemplates(): Promise<void> {
    const end = this._templatesLoading.begin();
    try {
      this.savedTemplates.set(await this.newslettersSvc.getTemplates());
    } catch {
      // Non-fatal: the presets still serve; the section simply stays hidden.
    } finally {
      end();
    }
  }

  public listName(id: string): string {
    return this.allLists().find((list) => list.id === id)?.name ?? 'List';
  }

  /**
   * Loads the lists the audience pickers offer: those of the stored newsletter's own campaign, which may
   * not be the selected one, or of the selected campaign for a new newsletter. A failure shows a toast
   * and leaves the list empty. True when the lists were loaded.
   */
  public async loadLists(campaignId?: string): Promise<boolean> {
    this.loadingLists.set(true);
    try {
      const result = await this.listsSvc.getAll({ campaignId, limit: AUDIENCE_PICKER_LIMIT, startRow: 0 }, QUIET);
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      this.allLists.set(
        rows
          .filter((row: { id?: unknown; name?: unknown }) => row?.id && row?.name)
          .map((row: Record<string, unknown>) => ({
            id: String(row['id']),
            name: String(row['name']),
            object: String(row['object'] ?? ''),
            size:
              Number(row['list_size'] ?? row['people_count'] ?? row['household_count'] ?? row['member_count'] ?? 0) ||
              0,
          })),
      );
      return true;
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load your lists. Try again later.'));
      return false;
    } finally {
      this.loadingLists.set(false);
    }
  }

  /** The list a new newsletter was started from, if any. */
  public readonly startedFromList = signal<string | null>(null);

  /**
   * Includes the list the user came from. Not a change of the user's, so leaving at once asks nothing.
   * False when the list is not on offer: another campaign's, one of households, or a deleted one.
   */
  public startWithList(id: string): boolean {
    if (!this.availableLists().some((list) => list.id === id)) return false;
    this.payload.update((p) => (p.includeLists.includes(id) ? p : { ...p, includeLists: [...p.includeLists, id] }));
    this.startedFromList.set(id);
    return true;
  }

  /** Loads the tags the audience pickers offer. A failure shows a toast and leaves the list empty. */
  public async loadTags(): Promise<void> {
    this.loadingTags.set(true);
    try {
      const result = await this.tagsSvc.getAll({ limit: AUDIENCE_PICKER_LIMIT, startRow: 0 }, QUIET);
      const rows = Array.isArray((result as { rows?: unknown })?.rows) ? (result as { rows: unknown[] }).rows : [];
      const labels = rows
        .filter(
          (row): row is Record<string, unknown> => !!row && typeof row === 'object' && 'id' in row && 'name' in row,
        )
        .filter((row) => row['id'] && row['name']);
      const tagNames = new Set(labels.filter((row) => row['type'] !== 'issue').map((row) => String(row['name'])));
      this.availableTags.set(
        labels
          // A newsletter saves names only. When a tag and an issue have the same name, it means the tag.
          .filter((row) => row['type'] !== 'issue' || !tagNames.has(String(row['name'])))
          .map((row) => ({
            id: String(row['id']),
            name: String(row['name']),
            // People only: a newsletter never reaches a household, so counting household
            // taggings inflated every audience estimate that used a tag.
            usage: Number(row['use_count_people'] ?? 0),
          })),
      );
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load your tags. Try again later.'));
    } finally {
      this.loadingTags.set(false);
    }
  }

  private sumListSizes(ids: string[]): number {
    const sizeById = new Map(this.availableLists().map((l) => [l.id, Number(l.size) || 0]));
    return ids.reduce((sum, id) => sum + (sizeById.get(id) ?? 0), 0);
  }

  private sumTagUsage(names: string[]): number {
    const usageByName = new Map(this.availableTags().map((t) => [t.name, Number(t.usage) || 0]));
    return names.reduce((sum, name) => sum + (usageByName.get(name) ?? 0), 0);
  }
}
