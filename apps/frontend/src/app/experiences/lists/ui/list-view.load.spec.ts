import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, RouterLink } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { TabPanel, Tabs } from '@uxcommon/components/tabs/tabs';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ListView } from './list-view';

const LIST = { id: '7', name: 'Donors', object: 'people', is_dynamic: false, definition: null };
const offline = (): Error => new Error('offline');
/** The server's own answer that there is no such record. */
const gone = (): Error =>
  TRPCClientError.from({
    error: { message: 'Not found', code: -32004, data: { code: 'NOT_FOUND', httpStatus: 404, path: 'lists.getById' } },
  });

function statistics(delivered: number): object {
  const rate = delivered > 0 ? 50 : 0;
  return {
    totalNewsletters: 1,
    totalDelivered: delivered,
    avgOpenRate: rate,
    avgClickRate: rate,
    newsletters: [
      { id: '1', name: 'June', subject: 'News', open_rate: rate, click_rate: rate, delivered_count: delivered },
    ],
  };
}

/** A number that could not be read is not zero, and a list that could not be read is not a deleted one. */
describe('the page of a list, when something could not be read', () => {
  let fixture: ComponentFixture<ListView>;
  let lists: Record<'getById' | 'getMemberCount' | 'getListStats', Mock>;
  let alerts: { showError: Mock; showSuccess: Mock };

  beforeEach(() => {
    lists = {
      getById: vi.fn().mockResolvedValue(LIST),
      getMemberCount: vi.fn().mockResolvedValue(1234),
      getListStats: vi.fn().mockResolvedValue({ totalNewsletters: 0, totalDelivered: 0, newsletters: [] }),
    };
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ListsService, useValue: lists },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS } },
      ],
    });
    // The grids need many services and have nothing to do with these numbers.
    TestBed.overrideComponent(ListView, {
      set: {
        imports: [CanWriteDirective, EmptyState, LoadFailed, PcNumberPipe, RouterLink, StatCard, TabPanel, Tabs],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
  });

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(ListView);
    fixture.componentRef.setInput('id', '7');
    await settle();
  }

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
  const tiles = (): Record<string, string> =>
    Object.fromEntries(
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('pc-stat-card')).map((card) => {
        const [title, value] = Array.from(card.children).map((part) => part.textContent?.trim() ?? '');
        return [title, value];
      }),
    );
  const button = (name: string): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith(name),
    );

  it('offers Try again in place of the page when the list itself could not be read', async () => {
    lists.getById.mockRejectedValueOnce(offline());
    await open();
    expect(text()).toContain('We couldn’t load this list.');
    expect(text()).not.toContain('deleted');
    expect(alerts.showError).not.toHaveBeenCalled();

    button('Try again')?.click();
    await settle();
    expect(tiles()['List size']).toBe('1,234');
  });

  it.each([
    ['no list', () => Promise.resolve(undefined)],
    ['not found', () => Promise.reject(gone())],
  ])('says the list may have been deleted when the server answers: %s', async (_name, answer) => {
    lists.getById.mockImplementation(answer);
    await open();
    expect(text()).toContain('It may have been deleted.');
    expect(button('Try again')).toBeUndefined();
  });

  it('does not show a member count of 0, or "no newsletters", when those were not read', async () => {
    lists.getMemberCount.mockRejectedValueOnce(offline());
    lists.getListStats.mockRejectedValueOnce(offline());
    await open();
    expect(tiles()).toMatchObject({ 'List size': '—', 'Newsletters sent': '—' });
    button('Newsletters')?.click();
    await settle();
    expect(text()).toContain('We couldn’t load the newsletters sent to this list.');
    expect(text()).not.toContain('No newsletters sent');

    button('Try again')?.click();
    await settle();
    expect(tiles()).toMatchObject({ 'List size': '1,234', 'Newsletters sent': '0' });
    expect(text()).toContain('No newsletters sent to this list yet');
  });

  it('still shows the member count when only the newsletters could not be read', async () => {
    lists.getListStats.mockRejectedValue(offline());
    await open();
    expect(tiles()).toMatchObject({ 'List size': '1,234', 'Newsletters sent': '—' });
  });

  it('shows no rate for a newsletter of which nothing was delivered', async () => {
    lists.getListStats.mockResolvedValue(statistics(0));
    await open();
    expect(tiles()).toMatchObject({ 'Average open rate': '—', 'Average click rate': '—' });
    button('Newsletters')?.click();
    await settle();
    expect(text()).not.toContain('0.0%');
  });

  it('control: shows the rates of what was delivered', async () => {
    lists.getListStats.mockResolvedValue(statistics(10));
    await open();
    expect(tiles()).toMatchObject({ 'Average open rate': '50.0%', 'Average click rate': '50.0%' });
  });
});
