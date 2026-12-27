import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { formatMoney } from '@common';
import type { FormDetail } from '@experiences/forms/services/forms-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { DonationsService, type DonationPageTotals } from '../../../services/api/donations-service';
import { SettingsService } from '../../settings/services/settings-service';
import { DonationPagesPageComponent } from './donation-pages-page';
import { DonationsHeader } from './donations-header';

function page(over: Partial<FormDetail>): FormDetail {
  return {
    id: 'p1',
    name: 'Spring appeal',
    status: 'published',
    form_type: 'donation',
    updated_at: '2026-12-01T00:00:00Z',
    ...over,
  } as FormDetail;
}

describe('DonationPagesPageComponent', () => {
  async function render(
    rows: FormDetail[],
    getPageTotals: () => Promise<DonationPageTotals[]> = () => Promise.resolve([]),
  ): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [DonationPagesPageComponent],
      providers: [
        provideRouter([]),
        { provide: FormsService, useValue: { listForms: vi.fn().mockResolvedValue(rows), refreshCount: signal(0) } },
        { provide: AuthService, useValue: { getUser: () => ({ tenant_slug: 'testorg' }) } },
        { provide: DonationsService, useValue: { getPageTotals } },
        { provide: SettingsService, useValue: { snapshotSignal: signal({ 'organization.currency': 'CAD' }) } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(DonationPagesPageComponent, {
      // The header brings the record-donation dialog and its services, which this page does not test.
      remove: { imports: [DonationsHeader] },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(DonationPagesPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    // The totals are read after the list and are not waited for by the page.
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('lists the donation pages and leaves the other forms out', async () => {
    const text = String(
      (
        await render([
          page({}),
          page({ id: 'p2', name: 'Monthly circle', form_type: 'recurring_donation', status: 'draft' }),
          page({ id: 'f1', name: 'June signup', form_type: 'standard' }),
        ])
      ).textContent,
    );
    expect(text).toContain('Spring appeal');
    expect(text).toContain('Monthly circle');
    expect(text).not.toContain('June signup');
  });

  it('offers Copy link on a published page and not on a draft', async () => {
    const element = await render([
      page({ slug: 'spring-appeal' }),
      page({ id: 'p2', name: 'Autumn appeal', slug: 'autumn-appeal', status: 'draft' }),
    ]);
    const rowOf = (name: string) =>
      Array.from(element.querySelectorAll('tr')).find((row) => row.textContent?.includes(name));
    expect(rowOf('Spring appeal')?.textContent).toContain('Copy link');
    expect(rowOf('Autumn appeal')?.textContent).not.toContain('Copy link');
  });

  /** The Gifts and Raised cells of the row of this page. */
  const totalsOf = (element: HTMLElement, name: string): (string | undefined)[] => {
    const row = Array.from(element.querySelectorAll('tr')).find((tr) => tr.textContent?.includes(name));
    return Array.from(row?.querySelectorAll('td') ?? [])
      .slice(3, 5)
      .map((cell) => cell.textContent?.trim());
  };
  const twoPages = [page({}), page({ id: 'p2', name: 'Autumn appeal' })];

  it('shows the gifts and the money raised of each page, and zero for a page without a gift', async () => {
    const element = await render(twoPages, () =>
      Promise.resolve([{ webFormId: 'p1', giftCount: 3, byCurrency: [{ currency: 'CAD', totalCents: 12550 }] }]),
    );
    expect(totalsOf(element, 'Spring appeal')).toEqual(['3', formatMoney(12550, 'CAD')]);
    expect(totalsOf(element, 'Autumn appeal')).toEqual(['0', formatMoney(0, 'CAD')]);
    expect(element.textContent).toContain('Gifts from before pages were tracked are not included.');
  });

  it('still lists the pages, with a dash for the totals, when the totals cannot be read', async () => {
    const element = await render(twoPages, () => Promise.reject(new Error('network')));
    expect(totalsOf(element, 'Spring appeal')).toEqual(['—', '—']);
    expect(totalsOf(element, 'Autumn appeal')).toEqual(['—', '—']);
  });
});
