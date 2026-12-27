import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import type { FormDetail } from '@experiences/forms/services/forms-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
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
  async function render(rows: FormDetail[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [DonationPagesPageComponent],
      providers: [
        provideRouter([]),
        { provide: FormsService, useValue: { listForms: vi.fn().mockResolvedValue(rows), refreshCount: signal(0) } },
        { provide: AuthService, useValue: { getUser: () => ({ tenant_slug: 'testorg' }) } },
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
});
