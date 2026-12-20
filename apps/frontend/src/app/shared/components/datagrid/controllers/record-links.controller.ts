import { Location } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { RecordNavigationService } from '@frontend/services/record-navigation.service';
import type { DataGrid } from '../datagrid';
import { GridStoreService } from '../services/grid-store.service';
import { FetchController } from './fetch.controller';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

@Injectable()
export class RecordLinksController {
  private readonly store = inject(GridStoreService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly recordNav = inject(RecordNavigationService);
  private readonly fetchCtrl = inject(FetchController);

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  /** Address every record link on the page starts with, or null when this grid opens no records. */
  public recordLinkBase(): string | null {
    if (this.grid.disableView()) return null;
    const vr = this.grid.viewRoute();
    const tree = vr?.startsWith('/')
      ? this.router.createUrlTree([vr])
      : this.router.createUrlTree(vr ? [vr] : [], { relativeTo: this.grid.route });
    return this.location.prepareExternalUrl(this.router.serializeUrl(tree)).replace(/\/$/, '');
  }

  public recordHref(base: string | null, id: string): string | null {
    return base === null || !id ? null : `${base}/${encodeURIComponent(id)}`;
  }

  /**
   * A plain click goes on to the cell, which opens the record through view() so the detail page gets
   * its prev/next context. A click asking for a new tab or window is left to the browser.
   */
  public onDoorLinkClick(ev: MouseEvent) {
    if (opensElsewhere(ev)) ev.stopPropagation();
    else ev.preventDefault();
  }

  public onOpenDetailClick(id: string, ev: MouseEvent) {
    ev.stopPropagation();
    if (opensElsewhere(ev)) return;
    ev.preventDefault();
    this.grid.openEdit(id);
  }

  /** The grid's own list route, stripped of query/fragment (e.g. "/teams") - used as the record-nav entity key when no explicit viewRoute is set. */
  public currentListPath(): string {
    const [pathAndQuery] = this.router.url.split('#');
    const [path] = (pathAndQuery ?? this.router.url).split('?');
    return path ?? this.router.url;
  }

  /**
   * Hands the currently filtered id set to the detail page so it can walk "N of M filtered" with
   * J/K. Cache-first: the fetch controller reuses its last answer while the grid's rows are
   * unchanged, so opening records one after another costs one ids fetch, not one per open (the
   * old path refetched up to a full page of COMPLETE rows on every record open). The total is the
   * server's true matched count; a record past a capped id window simply shows no pager, exactly
   * as records past the old 5000-row window did.
   */
  public captureRecordNavContext(entityKey: string): void {
    this.fetchCtrl
      .matchingSelectionForNav()
      .then(({ ids, matched }) => this.recordNav.setContext(entityKey, ids, matched))
      .catch(() => void 0);
  }
}

/** True when the browser would open the link in a new tab or window, or download it. */
function opensElsewhere(ev: MouseEvent): boolean {
  return ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
}
