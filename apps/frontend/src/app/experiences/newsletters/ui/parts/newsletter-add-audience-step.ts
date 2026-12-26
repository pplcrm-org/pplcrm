import { Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';
import { Router } from '@angular/router';
import { Icon } from '@icons/icon';
import { Input } from '@uxcommon/components/input/input';
import { Select } from '@uxcommon/components/select/select';
import { Notice } from '@uxcommon/components/notice/notice';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';

import { ONLY_SUBSCRIBED_TEXT, estimatedPeopleLabel, formatCount } from '../newsletter-add.helpers';
import {
  SUBJECT_COACH,
  VERIFY_SENDER_LINK,
  type DetailField,
  type RegularNewsletterPayload,
} from '../newsletter-add.model';
import { NewsletterComposeState } from '../newsletter-add.state';
import type { SettingsReadState } from '../../services/sending-settings';

/**
 * Step 3 of the newsletter wizard: the email details (subject, preview text, sender) and the
 * audience pickers with the estimate they add up to.
 *
 * The detail fields are bound to the wizard's one form, passed in as `form`. The audience is
 * written straight into the shared payload in `NewsletterComposeState`, and every change here
 * marks the draft as changed there, so the wizard's leave guard, draft save and send all see it.
 *
 * The host element is `display: contents`, so the step's grid stays a direct flex item of the
 * wizard's form.
 */
@Component({
  selector: 'pc-newsletter-add-audience-step',
  imports: [Icon, Input, LoadFailed, Notice, Select],
  templateUrl: './newsletter-add-audience-step.html',
  host: { class: 'contents' },
})
export class NewsletterAddAudienceStepComponent {
  private readonly compose = inject(NewsletterComposeState);
  private readonly router = inject(Router);

  /** The wizard's one form. This step binds its subject, preview text and sender fields. */
  public readonly form = input.required<FieldTree<RegularNewsletterPayload>>();
  /** The From addresses the picker may offer; empty when the workspace has none to choose. */
  public readonly fromOptions = input.required<string[]>();
  /** Whether the workspace settings, which hold those addresses, have been read. */
  public readonly settingsState = input<SettingsReadState>('done');
  /** The user asks to read the settings again after that failed. */
  public readonly reloadSettings = output<void>();

  private readonly subjectInput = viewChild<string, ElementRef<HTMLElement>>('subjectInput', { read: ElementRef });
  private readonly fromNameInput = viewChild<string, ElementRef<HTMLElement>>('fromNameInput', { read: ElementRef });
  private readonly fromAddressInput = viewChild<string, ElementRef<HTMLElement>>('fromAddressInput', {
    read: ElementRef,
  });

  protected readonly availableLists = this.compose.availableLists;
  protected readonly availableTags = this.compose.availableTags;
  protected readonly excludeListIds = this.compose.excludeListIds;
  protected readonly excludeTagsList = this.compose.excludeTagsList;
  protected readonly includeListIds = this.compose.includeListIds;
  protected readonly includeTagsList = this.compose.includeTagsList;
  protected readonly loadingLists = this.compose.loadingLists;
  protected readonly loadingTags = this.compose.loadingTags;

  protected readonly includedListsTotal = this.compose.includedListsTotal;
  protected readonly excludedListsTotal = this.compose.excludedListsTotal;
  protected readonly includedTagsTotal = this.compose.includedTagsTotal;
  protected readonly excludedTagsTotal = this.compose.excludedTagsTotal;
  protected readonly estimatedAudienceCount = this.compose.estimatedAudienceCount;
  protected readonly hasAudienceSelection = this.compose.hasAudienceSelection;

  protected readonly subjectCoach = SUBJECT_COACH;
  protected readonly verifySenderLink = VERIFY_SENDER_LINK;
  protected readonly formatCount = formatCount;
  protected readonly estimatedPeopleLabel = estimatedPeopleLabel;
  protected readonly onlySubscribedText = ONLY_SUBSCRIBED_TEXT;

  // --- Suggestion chips (a list/tag already used in one bucket isn't offered in it) ---

  protected readonly includeListSuggestions = computed(() =>
    this.availableLists().filter((l) => !this.includeListIds().includes(l.id)),
  );
  protected readonly excludeListSuggestions = computed(() =>
    this.availableLists().filter((l) => !this.excludeListIds().includes(l.id)),
  );
  protected readonly includeTagSuggestions = computed(() =>
    this.availableTags().filter((t) => !this.includeTagsList().includes(t.name)),
  );
  protected readonly excludeTagSuggestions = computed(() =>
    this.availableTags().filter((t) => !this.excludeTagsList().includes(t.name)),
  );

  /**
   * Puts the keyboard focus in one of the detail fields. The wizard calls this when it refuses to
   * move on because that field is invalid. Does nothing when the field is not on screen (the From
   * picker is not rendered while there are no addresses to choose from).
   */
  public focusField(field: DetailField): void {
    const controls: Record<DetailField, HTMLElement | null | undefined> = {
      subject: this.subjectInput()?.nativeElement.querySelector('input'),
      fromName: this.fromNameInput()?.nativeElement.querySelector('input'),
      fromAddress: this.fromAddressInput()?.nativeElement.querySelector('select'),
    };
    controls[field]?.focus();
  }

  // --- Audience: add / remove -----------------------------------------------

  protected addIncludeList(listId: string): void {
    if (this.includeListIds().includes(listId)) return;
    // A list can't be both included and excluded.
    this.setExcludeLists(this.excludeListIds().filter((id) => id !== listId));
    this.setIncludeLists([...this.includeListIds(), listId]);
  }

  protected removeIncludeList(listId: string): void {
    this.setIncludeLists(this.includeListIds().filter((id) => id !== listId));
  }

  protected addExcludeList(listId: string): void {
    if (this.excludeListIds().includes(listId)) return;
    this.setIncludeLists(this.includeListIds().filter((id) => id !== listId));
    this.setExcludeLists([...this.excludeListIds(), listId]);
  }

  protected removeExcludeList(listId: string): void {
    this.setExcludeLists(this.excludeListIds().filter((id) => id !== listId));
  }

  protected addIncludeTag(name: string): void {
    if (this.includeTagsList().includes(name)) return;
    this.setExcludeTags(this.excludeTagsList().filter((t) => t !== name));
    this.setIncludeTags([...this.includeTagsList(), name]);
  }

  protected removeIncludeTag(name: string): void {
    this.setIncludeTags(this.includeTagsList().filter((t) => t !== name));
  }

  protected addExcludeTag(name: string): void {
    if (this.excludeTagsList().includes(name)) return;
    this.setIncludeTags(this.includeTagsList().filter((t) => t !== name));
    this.setExcludeTags([...this.excludeTagsList(), name]);
  }

  protected removeExcludeTag(name: string): void {
    this.setExcludeTags(this.excludeTagsList().filter((t) => t !== name));
  }

  protected listName(id: string): string {
    return this.compose.listName(id);
  }

  protected listSize(id: string): number {
    return this.availableLists().find((list) => list.id === id)?.size ?? 0;
  }

  protected tagUsage(name: string): number {
    return this.availableTags().find((tag) => tag.name === name)?.usage ?? 0;
  }

  // --- Email details --------------------------------------------------------

  protected isInvalid(field: DetailField): boolean {
    const state = this.form()[field]();
    return state.invalid() && (state.dirty() || state.touched() || this.compose.showFieldErrors());
  }

  protected onFieldInput(): void {
    this.compose.markDirty();
  }

  protected goToVerifySender(): void {
    void this.router.navigateByUrl(this.verifySenderLink);
  }

  // --- Internals ------------------------------------------------------------

  private setIncludeLists(next: string[]): void {
    this.writeAudience('includeLists', next);
  }

  private setExcludeLists(next: string[]): void {
    this.writeAudience('excludeLists', next);
  }

  private setIncludeTags(next: string[]): void {
    this.writeAudience('includeTags', next);
  }

  private setExcludeTags(next: string[]): void {
    this.writeAudience('excludeTags', next);
  }

  /** Writes one audience list into the shared payload and marks the draft as changed. */
  private writeAudience(key: 'includeLists' | 'excludeLists' | 'includeTags' | 'excludeTags', next: string[]): void {
    this.compose.payload.update((p) => ({ ...p, [key]: next }));
    this.compose.markDirty();
  }
}
