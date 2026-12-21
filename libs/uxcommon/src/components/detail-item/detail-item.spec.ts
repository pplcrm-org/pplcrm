import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { DetailItem } from './detail-item';
import { AlertService } from '../alerts/alert-service';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { By } from '@angular/platform-browser';

describe('DetailItem Component', () => {
  let component: DetailItem;
  let fixture: ComponentFixture<DetailItem>;
  let mockAlertSvc: {
    showSuccess: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [DetailItem],
      providers: [{ provide: AlertService, useValue: mockAlertSvc }],
    }).compileComponents();

    fixture = TestBed.createComponent(DetailItem);
    component = fixture.componentInstance;
  });

  it('renders the value as plain text, not markup', () => {
    fixture.componentRef.setInput('label', 'Notes');
    fixture.componentRef.setInput('value', '<b>bold</b> & more');
    fixture.detectChanges();

    const valueEl = fixture.debugElement.query(By.css('.text-sm.font-medium')).nativeElement as HTMLElement;
    expect(valueEl.textContent?.trim()).toBe('<b>bold</b> & more');
    expect(valueEl.querySelector('b')).toBeNull();
  });

  it('shows the fallback for an empty string and for undefined', () => {
    fixture.componentRef.setInput('label', 'Phone');
    fixture.componentRef.setInput('value', '');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('span[data-empty]')).nativeElement.textContent.trim()).toBe(
      'Not provided',
    );

    fixture.componentRef.setInput('value', undefined);
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('span[data-empty]')).nativeElement.textContent.trim()).toBe(
      'Not provided',
    );
  });

  it('with link set, clicking the value emits linkClicked once', () => {
    fixture.componentRef.setInput('label', 'Address');
    fixture.componentRef.setInput('value', '218 Alder St');
    fixture.componentRef.setInput('link', true);
    fixture.detectChanges();
    const emitted: unknown[] = [];
    component.linkClicked.subscribe((v) => emitted.push(v));

    const button = fixture.debugElement.query(By.css('button')).nativeElement as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('218 Alder St');
    button.click();

    expect(emitted).toHaveLength(1);
  });

  it('with link set but no value, shows the fallback and no link button', () => {
    fixture.componentRef.setInput('label', 'Address');
    fixture.componentRef.setInput('value', null);
    fixture.componentRef.setInput('link', true);
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('button'))).toBeNull();
    expect(fixture.debugElement.query(By.css('span[data-empty]'))).toBeTruthy();
  });

  it('without link set, the value is not clickable', () => {
    fixture.componentRef.setInput('label', 'Address');
    fixture.componentRef.setInput('value', '218 Alder St');
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('button'))).toBeNull();
  });

  it('shows no copy button unless copyable is set and there is a value', () => {
    fixture.componentRef.setInput('label', 'Email');
    fixture.componentRef.setInput('value', 'test@example.com');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('button'))).toBeNull();

    fixture.componentRef.setInput('copyable', true);
    fixture.componentRef.setInput('value', null);
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('button'))).toBeNull();
  });

  it('a failed copy shows the error alert and no success alert', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      writable: true,
      configurable: true,
    });
    fixture.componentRef.setInput('label', 'Email');
    fixture.componentRef.setInput('value', 'test@example.com');
    fixture.componentRef.setInput('copyable', true);
    fixture.detectChanges();

    fixture.debugElement.query(By.css('button')).nativeElement.click();
    await vi.waitFor(() => expect(mockAlertSvc.showError).toHaveBeenCalledWith('Failed to copy Email'));

    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
  });

  it('the copy button does not trigger linkClicked when the value is also a link', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      writable: true,
      configurable: true,
    });
    fixture.componentRef.setInput('label', 'Address');
    fixture.componentRef.setInput('value', '218 Alder St');
    fixture.componentRef.setInput('link', true);
    fixture.componentRef.setInput('copyable', true);
    fixture.detectChanges();
    const emitted: unknown[] = [];
    component.linkClicked.subscribe((v) => emitted.push(v));

    const buttons = fixture.debugElement.queryAll(By.css('button'));
    expect(buttons).toHaveLength(2);
    buttons[1].nativeElement.click();
    await vi.waitFor(() => expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Address copied to clipboard'));

    expect(emitted).toHaveLength(0);
  });

  it('should render label and fallback value if not provided', () => {
    fixture.componentRef.setInput('label', 'Test Label');
    fixture.componentRef.setInput('value', null);
    fixture.detectChanges();

    const labelEl = fixture.debugElement.query(By.css('span.pc-eyebrow'));
    expect(labelEl.nativeElement.textContent.trim()).toBe('Test Label');

    const valueEl = fixture.debugElement.query(By.css('span[data-empty]'));
    expect(valueEl.nativeElement.textContent.trim()).toBe('Not provided');
  });

  it('should render correct value when provided', () => {
    fixture.componentRef.setInput('label', 'Email Address');
    fixture.componentRef.setInput('value', 'test@example.com');
    fixture.detectChanges();

    const valueEl = fixture.debugElement.query(By.css('.text-sm.font-medium'));
    expect(valueEl.nativeElement.textContent.trim()).toBe('test@example.com');
  });

  it('should render icon when icon is provided', () => {
    fixture.componentRef.setInput('label', 'Phone');
    fixture.componentRef.setInput('value', '555-1234');
    fixture.componentRef.setInput('icon', 'phone');
    fixture.detectChanges();

    const iconEl = fixture.debugElement.query(By.css('pc-icon'));
    expect(iconEl).toBeTruthy();
  });

  it('should copy value to clipboard and show success alert on click', async () => {
    const clipboardMock = {
      writeText: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: clipboardMock,
      writable: true,
      configurable: true,
    });

    fixture.componentRef.setInput('label', 'Email');
    fixture.componentRef.setInput('value', 'test@example.com');
    fixture.componentRef.setInput('copyable', true);
    fixture.detectChanges();

    const buttonEl = fixture.debugElement.query(By.css('button'));
    expect(buttonEl).toBeTruthy();

    buttonEl.nativeElement.click();

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clipboardMock.writeText).toHaveBeenCalledWith('test@example.com');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Email copied to clipboard');
  });
});
