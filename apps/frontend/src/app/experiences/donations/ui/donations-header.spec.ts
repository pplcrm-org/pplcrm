import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { vi } from 'vitest';

import { DonationsHeader } from './donations-header';
import { RecordDonationDialog } from './record-donation-dialog';

describe('DonationsHeader', () => {
  function render(canWrite: boolean): HTMLElement {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: CAN_WRITE, useValue: signal(canWrite) }],
    });
    const fixture = TestBed.createComponent(DonationsHeader);
    fixture.componentRef.setInput('description', 'About gifts');
    fixture.componentRef.setInput('sentence', '3 active pledges');
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  const recordButton = (page: HTMLElement): HTMLElement | null => page.querySelector('#record-donation-btn');

  it('shows the count above the links to the five Donations pages', () => {
    const page = render(true);
    const count = page.querySelector('pc-count-sentence');
    const tabs = Array.from(page.querySelectorAll<HTMLAnchorElement>('pc-tab-bar a'));
    expect(tabs.map((tab) => tab.getAttribute('href'))).toEqual([
      '/donations',
      '/donations/one-time',
      '/donations/pledges',
      '/donations/pages',
      '/donations/receipts',
    ]);
    expect(count?.textContent).toContain('3 active pledges');
    expect(count && tabs[0] && count.compareDocumentPosition(tabs[0])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('opens the form for a gift', () => {
    const open = vi.spyOn(RecordDonationDialog.prototype, 'open').mockImplementation((): void => undefined);
    recordButton(render(true))?.click();
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('offers a Viewer nothing that changes data', () => {
    const page = render(false);
    expect(recordButton(page)).toBeNull();
    expect(page.querySelector('a[href="/donation-pages/add"]')).toBeNull();
  });
});
