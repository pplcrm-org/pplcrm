import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from '../alerts/alert-service';
import { PublicLinkPanel } from './public-link-panel';

const FRAME = { label: 'Whole page', code: '<iframe src="x"></iframe>', hint: 'Changes with the form.' };
const PLAIN = { label: 'Plain form', code: '<form></form>' };

describe('PublicLinkPanel', () => {
  let fixture: ComponentFixture<PublicLinkPanel>;
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const writeText = vi.fn();
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    vi.resetAllMocks();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    TestBed.configureTestingModule({ providers: [{ provide: AlertService, useValue: alerts }] });
    fixture = TestBed.createComponent(PublicLinkPanel);
    fixture.componentRef.setInput('url', 'https://org.example/f/one');
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  const buttons = (): HTMLButtonElement[] => [...page().querySelectorAll('button')];

  async function press(name: string): Promise<void> {
    const button = buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
    if (!button) throw new Error(`No button "${name}"`);
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('copies the address, and says what to do when the browser refuses', async () => {
    fixture.detectChanges();
    await press('Copy link');
    expect(writeText).toHaveBeenCalledWith('https://org.example/f/one');
    expect(alerts.showSuccess).toHaveBeenCalledWith('Link copied');

    writeText.mockRejectedValue(new Error('denied'));
    await press('Copy link');
    expect(alerts.showError).toHaveBeenCalledWith('We couldn’t copy the link. Select it and copy it manually.');
  });

  it('shows and copies the chosen code for another website', async () => {
    fixture.componentRef.setInput('embed', [FRAME, PLAIN]);
    fixture.detectChanges();
    expect(page().textContent).not.toContain(FRAME.code);

    await press('Put it on your website');
    expect(page().textContent).toContain(FRAME.code);
    expect(page().textContent).toContain('Changes with the form.');

    const plain = [...page().querySelectorAll('label')].find((option) => option.textContent?.trim() === 'Plain form');
    plain?.click();
    fixture.detectChanges();
    await press('Copy code');
    expect(writeText).toHaveBeenLastCalledWith(PLAIN.code);
  });

  it('links the code to the steps for each website builder', async () => {
    fixture.componentRef.setInput('embed', [FRAME]);
    fixture.detectChanges();
    await press('Put it on your website');
    const steps = [...page().querySelectorAll('a')].find((a) => a.textContent?.includes('Where to paste it'));
    expect(steps?.getAttribute('href')).toBe('https://pplcrm.com/docs/website-embed');
    expect(steps?.target).toBe('_blank');
  });

  it('says why a page is not live and offers nothing to open or copy', () => {
    fixture.componentRef.setInput('embed', [FRAME]);
    fixture.componentRef.setInput('unavailable', 'Publish the form to get a live page.');
    fixture.detectChanges();
    expect(page().textContent).toContain('Publish the form to get a live page.');
    expect(page().querySelector('a')).toBeNull();
    expect(buttons().every((b) => b.disabled)).toBe(true);
  });

  it('shows only the reason while there is no address', () => {
    fixture.componentRef.setInput('url', '');
    fixture.componentRef.setInput('unavailable', 'Create the page to get its link.');
    fixture.detectChanges();
    expect(page().textContent).toContain('Create the page to get its link.');
    expect(page().querySelector('input')).toBeNull();
  });
});
