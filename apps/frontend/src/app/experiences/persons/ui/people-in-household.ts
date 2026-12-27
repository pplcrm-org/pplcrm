import { Component, computed, effect, inject, input, signal } from '@angular/core';
import type { PERSONINHOUSEHOLDTYPE } from '@common';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { PeopleList, type PeopleListRow } from '@uxcommon/components/people-list/people-list';

import { PersonsService } from '../services/persons-service';

type HouseholdMember = PERSONINHOUSEHOLDTYPE & { email?: string | null };

@Component({
  selector: 'pc-people-in-household',
  imports: [EmptyState, LoadFailed, LoadMore, LoadingBlock, PeopleList],
  template: `
    <pc-people-list [people]="rows()" />
    @if (failedOffset() !== null) {
      <pc-load-failed
        message="We couldn’t load the people at this address."
        [compact]="true"
        [busy]="isLoading()"
        (retry)="retry()"
      />
    } @else if (!rows().length) {
      @if (isLoading()) {
        <pc-loading-block shape="rows" [count]="2" label="Loading the people at this address" />
      } @else {
        <pc-empty-state
          icon="user-group"
          [compact]="true"
          [title]="excludePersonId() ? 'No one else at this address yet.' : 'No people at this address yet.'"
        />
      }
    } @else {
      <pc-load-more [shown]="rows().length" [hasMore]="hasMore()" [busy]="isLoading()" (more)="loadMore()" />
    }
  `,
})
export class PeopleInHousehold {
  private personsSvc = inject(PersonsService);

  protected peopleInHousehold = signal<HouseholdMember[]>([]);
  protected readonly rows = computed<PeopleListRow[]>(() =>
    this.peopleInHousehold().map((person) => ({
      id: person.id,
      name: person.full_name?.trim() || person.email || 'Unnamed person',
      detail: person.email,
    })),
  );
  protected isLoading = signal(false);
  protected hasMore = signal(false);
  /** Where the page that failed to load starts, or null. */
  protected readonly failedOffset = signal<number | null>(null);

  private readonly pageSize = 25;
  private currentOffset = signal(0);
  private requestSequence = 0;
  private lastParams: { id: string; excludeId: string | null } | null = null;

  public excludePersonId = input<string | null>(null);

  public householdId = input.required<string>();

  constructor() {
    // React to input changes
    effect(() => {
      const id = this.householdId();
      const excludeId = this.excludePersonId();

      if (!id) {
        this.resetState();
        this.lastParams = null;
        return;
      }

      if (this.lastParams && this.lastParams.id === id && this.lastParams.excludeId === excludeId) {
        return;
      }

      this.lastParams = { id, excludeId };
      this.resetState();
      void this.fetchPage({ id, excludeId, offset: 0, replace: true });
    });
  }

  protected async loadMore() {
    if (this.isLoading() || !this.hasMore()) {
      return;
    }

    const id = this.householdId();
    if (!id) {
      return;
    }

    const excludeId = this.excludePersonId();
    const offset = this.currentOffset();
    await this.fetchPage({ id, excludeId, offset, replace: false });
  }

  protected async retry(): Promise<void> {
    const offset = this.failedOffset();
    if (offset === null || this.isLoading()) return;
    const params = { id: this.householdId(), excludeId: this.excludePersonId() };
    await this.fetchPage({ ...params, offset, replace: offset === 0 });
  }

  private resetState() {
    this.failedOffset.set(null);
    this.peopleInHousehold.set([]);
    this.currentOffset.set(0);
    this.hasMore.set(false);
    this.isLoading.set(false);
    this.requestSequence++;
  }

  private async fetchPage(params: { id: string; excludeId: string | null; offset: number; replace: boolean }) {
    const { id, excludeId, offset, replace } = params;
    const requestId = ++this.requestSequence;
    this.isLoading.set(true);

    try {
      const options = { limit: this.pageSize, offset, columns: ['email'] };
      const people = (await this.personsSvc.getPeopleInHousehold(id, options, {
        skipErrorHandler: true,
      })) as HouseholdMember[];

      if (requestId !== this.requestSequence) {
        return;
      }

      this.failedOffset.set(null);
      const filtered = excludeId ? people.filter((p) => p.id !== excludeId) : people;

      if (replace) {
        this.peopleInHousehold.set(filtered);
      } else {
        this.peopleInHousehold.update((current) => [...current, ...filtered]);
      }

      this.currentOffset.set(offset + people.length);
      this.hasMore.set(people.length === this.pageSize);
    } catch (err) {
      console.error('Failed to load the people at this address', err);
      if (requestId === this.requestSequence) this.failedOffset.set(offset);
    } finally {
      if (requestId === this.requestSequence) {
        this.isLoading.set(false);
      }
    }
  }
}
