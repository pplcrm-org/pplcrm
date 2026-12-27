import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouteReuseStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCachedPageLoader } from './cached-page-loader';
import { CachedPageShownService } from './cached-page-shown.service';
import { CustomRouteReuseStrategy } from './route-reuse-strategy';

interface Deferred {
  resolve: (rows: string[]) => void;
  reject: (err: Error) => void;
}

/** Every read waits here until the test answers it. */
let reads: Deferred[] = [];
const changed = signal(0);
const onError = vi.fn();
const alerts = { showError: vi.fn() };

function read(): Promise<string[]> {
  return new Promise((resolve, reject) => reads.push({ resolve, reject }));
}

@Component({
  selector: 'pc-test-list',
  template: `@for (row of rows(); track row) {
    <p>{{ row }}</p>
  }`,
})
class ListPage {
  public readonly rows = signal<string[]>([]);
  public readonly gate = createLoadingGate();
  public readonly loader = createCachedPageLoader({
    gate: this.gate,
    noun: 'things',
    changed: () => changed(),
    fetch: read,
    apply: (rows) => this.rows.set(rows),
    onError,
  });

  constructor() {
    void this.loader.load();
  }
}

/** Like the receipts page for someone who may not see it: it never asks for data. */
@Component({ selector: 'pc-test-unloaded', template: '' })
class UnloadedPage {
  public readonly loader = createCachedPageLoader({
    gate: createLoadingGate(),
    noun: 'things',
    fetch: read,
    apply: vi.fn(),
    onError,
  });
  public readonly shown = inject(CachedPageShownService);
}

@Component({ selector: 'pc-test-other', template: 'other' })
class OtherPage {}

describe('createCachedPageLoader on a cached route', () => {
  let harness: RouterTestingHarness;

  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    harness.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
  };
  const answer = async (index: number, rows: string[]): Promise<void> => {
    reads[index]?.resolve(rows);
    await settle();
  };
  const text = (): string => harness.routeNativeElement?.textContent ?? '';

  async function openList(rows: string[]): Promise<ListPage> {
    const page = await harness.navigateByUrl('/list', ListPage);
    await answer(0, rows);
    return page;
  }

  async function leaveAndReturn(): Promise<void> {
    await harness.navigateByUrl('/other');
    await settle();
    await harness.navigateByUrl('/list');
    await settle();
  }

  beforeEach(async () => {
    reads = [];
    changed.set(0);
    onError.mockClear();
    alerts.showError.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'list', component: ListPage, data: { shouldReuse: true, key: 'list' } },
          { path: 'unloaded', component: UnloadedPage, data: { shouldReuse: true, key: 'unloaded' } },
          { path: 'other', component: OtherPage },
        ]),
        { provide: RouteReuseStrategy, useClass: CustomRouteReuseStrategy },
        { provide: AlertService, useValue: alerts },
      ],
    });
    harness = await RouterTestingHarness.create();
  });

  it('reads once on first load', async () => {
    await openList(['a']);
    expect(reads).toHaveLength(1);
    expect(text()).toContain('a');
  });

  it('keeps the same page and its rows on return, then shows the new rows, without the spinner', async () => {
    const page = await openList(['a']);
    await leaveAndReturn();

    expect(harness.routeDebugElement?.componentInstance).toBe(page);
    expect(reads).toHaveLength(2);
    expect(text()).toBe('a');
    expect(page.gate.active()).toBe(false);

    await answer(1, ['a', 'b']);
    expect(text()).toBe('ab');
  });

  it('reads once on return when another page also saved a record', async () => {
    await openList(['a']);
    await harness.navigateByUrl('/other');
    changed.set(1);
    await settle();
    expect(reads).toHaveLength(1); // nothing is read while the page is off screen

    await harness.navigateByUrl('/list');
    await settle();
    expect(reads).toHaveLength(2);
  });

  it('reads again when a save made elsewhere finishes after the page is shown', async () => {
    await openList(['a']);
    changed.set(1);
    await settle();
    expect(reads).toHaveLength(2);
  });

  it('keeps the rows and says so when the background refresh fails', async () => {
    await openList(['a']);
    await leaveAndReturn();
    reads[1]?.reject(new Error('offline'));
    await settle();

    expect(text()).toBe('a');
    expect(alerts.showError).toHaveBeenCalledWith('We couldn’t refresh things. The list may be out of date.');
    expect(onError).not.toHaveBeenCalled();
  });

  it('ignores a background reply that a newer load has replaced', async () => {
    const page = await openList(['a']);
    await leaveAndReturn();
    void page.loader.load();
    await answer(2, ['new']);
    await answer(1, ['old']);
    expect(text()).toBe('new');
  });

  it('says nothing about a failed load that a newer load has replaced', async () => {
    const page = await harness.navigateByUrl('/list', ListPage);
    void page.loader.load();
    await answer(1, ['new']);
    reads[0]?.reject(new Error('offline'));
    await settle();
    expect(text()).toBe('new');
    expect(onError).not.toHaveBeenCalled();
    expect(alerts.showError).not.toHaveBeenCalled();
  });

  it('does not let a reply read before a save undo that save, and reads again after it', async () => {
    const page = await openList(['a']);
    await leaveAndReturn();

    const release = page.loader.hold();
    page.rows.set(['edited']);
    await answer(1, ['a']);
    expect(text()).toBe('edited');
    expect(reads).toHaveLength(2);

    release();
    await settle();
    expect(reads).toHaveLength(3);
    await answer(2, ['edited', 'b']);
    expect(text()).toBe('editedb');
  });

  it("does not read again for the page's own save", async () => {
    const page = await openList(['a']);
    const release = page.loader.hold();
    changed.set(1);
    release();
    await settle();
    expect(reads).toHaveLength(1);
  });

  it('loads with the spinner on return when the first load failed', async () => {
    const page = await harness.navigateByUrl('/list', ListPage);
    reads[0]?.reject(new Error('offline'));
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);

    await leaveAndReturn();
    expect(reads).toHaveLength(2);
    expect(page.gate.active()).toBe(true);
  });

  it('never reads for a page that did not ask for data', async () => {
    await harness.navigateByUrl('/unloaded');
    await harness.navigateByUrl('/other');
    await harness.navigateByUrl('/unloaded');
    await settle();
    expect(reads).toHaveLength(0);
  });
});
