import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { PeopleList, type PeopleListRow } from '@uxcommon/components/people-list/people-list';
import type { Selectable } from 'kysely';
import { PersonsService } from '../../persons/services/persons-service';
import type { Persons } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * The person columns this list asks the server for. The server returns exactly the columns it is
 * asked for, so `PersonRow` is derived from this list: a field the template or the class reads has
 * to be named here, or the component does not compile. `id` is what each row's link is built from.
 */
const PERSON_COLUMNS = ['id', 'first_name', 'last_name', 'email'] as const satisfies ReadonlyArray<keyof Persons>;

type PersonRow = Pick<Selectable<Persons>, (typeof PERSON_COLUMNS)[number]>;

@Component({
  selector: 'pc-people-in-company',
  imports: [EmptyState, LoadFailed, LoadMore, LoadingBlock, PeopleList],
  template: `
    <pc-people-list [people]="rows()" />
    @if (failedOffset() !== null) {
      <pc-load-failed
        message="We couldn’t load the people at this company."
        [compact]="true"
        [busy]="isLoading()"
        (retry)="retry()"
      />
    } @else if (!rows().length) {
      @if (isLoading()) {
        <pc-loading-block shape="rows" [count]="2" label="Loading the people at this company" />
      } @else {
        <pc-empty-state icon="user-group" [compact]="true" title="No people linked to this company yet." />
      }
    } @else {
      <pc-load-more
        [shown]="rows().length"
        [total]="hasMore() ? total() : null"
        [hasMore]="hasMore()"
        [busy]="isLoading()"
        (more)="loadMore()"
      />
    }
  `,
})
export class PeopleInCompany {
  private personsSvc = inject(PersonsService);

  protected peopleInCompany = signal<PersonRow[]>([]);
  protected readonly rows = computed<PeopleListRow[]>(() =>
    this.peopleInCompany().map((person) => ({
      id: person.id,
      name: [person.first_name, person.last_name].filter(Boolean).join(' ') || person.email || 'Unnamed person',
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
  private lastParams: { id: string } | null = null;

  public companyId = input.required<string>();
  /** How many people the company has, when the page knows it. */
  readonly total = input<number | null>(null);

  constructor() {
    effect(() => {
      const id = this.companyId();

      if (!id) {
        this.resetState();
        this.lastParams = null;
        return;
      }

      if (this.lastParams && this.lastParams.id === id) {
        return;
      }

      this.lastParams = { id };
      this.resetState();
      void this.fetchPage({ id, offset: 0, replace: true });
    });
  }

  protected async loadMore() {
    if (this.isLoading() || !this.hasMore()) {
      return;
    }

    const id = this.companyId();
    if (!id) {
      return;
    }

    const offset = this.currentOffset();
    await this.fetchPage({ id, offset, replace: false });
  }

  protected async retry(): Promise<void> {
    const offset = this.failedOffset();
    if (offset === null || this.isLoading()) return;
    await this.fetchPage({ id: this.companyId(), offset, replace: offset === 0 });
  }

  private resetState() {
    this.failedOffset.set(null);
    this.peopleInCompany.set([]);
    this.currentOffset.set(0);
    this.hasMore.set(false);
    this.isLoading.set(false);
    this.requestSequence++;
  }

  private async fetchPage(params: { id: string; offset: number; replace: boolean }) {
    const { id, offset, replace } = params;
    const requestId = ++this.requestSequence;
    this.isLoading.set(true);

    try {
      // The cast is needed because tRPC infers `{}[]` for a query with a caller-chosen column list.
      // It is tied to the request: PersonRow is built from the same PERSON_COLUMNS sent here.
      const options = { limit: this.pageSize, offset, columns: [...PERSON_COLUMNS] };
      const people = (await this.personsSvc.getByCompanyId(id, options, { skipErrorHandler: true })) as PersonRow[];

      if (requestId !== this.requestSequence) {
        return;
      }

      this.failedOffset.set(null);
      if (replace) {
        this.peopleInCompany.set(people);
      } else {
        this.peopleInCompany.update((current) => [...current, ...people]);
      }

      this.currentOffset.set(offset + people.length);
      this.hasMore.set(people.length === this.pageSize);
    } catch (err) {
      console.error('Failed to load the people at this company', err);
      if (requestId === this.requestSequence) this.failedOffset.set(offset);
    } finally {
      if (requestId === this.requestSequence) {
        this.isLoading.set(false);
      }
    }
  }
}
