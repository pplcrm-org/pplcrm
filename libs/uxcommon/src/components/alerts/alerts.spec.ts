import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Alerts } from './alerts';
import { AlertMessage, AlertService } from './alert-service';
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('Alerts Component', () => {
  let component: Alerts;
  let fixture: ComponentFixture<Alerts>;
  let mockAlertSvc: any;

  beforeEach(async () => {
    mockAlertSvc = {
      // Newest-first, matching AlertService's internal ordering
      alertList: vi
        .fn()
        .mockReturnValue([
          new AlertMessage({ id: '1', type: 'success', text: 'Success!' }),
          new AlertMessage({ id: '2', type: 'error', text: 'Error!' }),
        ]),
      dismiss: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [Alerts],
      providers: [{ provide: AlertService, useValue: mockAlertSvc }],
    }).compileComponents();

    fixture = TestBed.createComponent(Alerts);
    component = fixture.componentInstance;
  });

  it('should create the component', () => {
    expect(component).toBeTruthy();
  });

  it('should render newest nearest the pinned edge', () => {
    // Default position is bottom: newest-first list is reversed so the newest
    // toast sits at the bottom of the stack (spec §2).
    fixture.detectChanges();
    let alerts = component['alerts']();
    expect(alerts.map((a: AlertMessage) => a.id)).toEqual(['2', '1']);

    // Top: newest-first order is kept so the newest stays nearest the top edge.
    fixture.componentRef.setInput('position', 'top');
    fixture.detectChanges();
    alerts = component['alerts']();
    expect(alerts.map((a: AlertMessage) => a.id)).toEqual(['1', '2']);
  });

  describe('the buttons of a message', () => {
    const REFERENCE = '3F2A9C1B7D4E';
    const show = (init: Partial<AlertMessage>): HTMLElement => {
      mockAlertSvc.alertList = signal([new AlertMessage({ id: '1', ...init })]);
      mockAlertSvc.pause = vi.fn();
      mockAlertSvc.resume = vi.fn();
      mockAlertSvc.runAction = vi.fn();
      fixture = TestBed.createComponent(Alerts);
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('[role="alert"]');
    };
    const button = (card: HTMLElement, name: string): HTMLButtonElement | undefined =>
      Array.from(card.querySelectorAll('button')).find(
        (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
      );

    it('closes with its close button, and not when its text is clicked', () => {
      const card = show({ type: 'error', text: 'Error!' });
      card.click();
      expect(mockAlertSvc.dismiss).not.toHaveBeenCalled();
      button(card, 'Close message')?.click();
      expect(mockAlertSvc.dismiss).toHaveBeenCalledExactlyOnceWith('1');
      expect(button(card, 'Copy reference')).toBeUndefined();
    });

    it('runs the action through the service', () => {
      const card = show({ type: 'success', text: 'Marked done.', action: { label: 'Undo', run: vi.fn() } });
      button(card, 'Undo')?.click();
      expect(mockAlertSvc.runAction).toHaveBeenCalledExactlyOnceWith('1');
    });

    it('copies the support reference of an unexpected error', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const card = show({ type: 'error', text: `Something went wrong. Reference: ${REFERENCE}` });
      button(card, 'Copy reference')?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(writeText).toHaveBeenCalledExactlyOnceWith(REFERENCE);
      expect(button(card, 'Copied')).toBeDefined();
    });

    it('waits while the pointer or the keyboard focus is in it', () => {
      const card = show({ type: 'info', text: 'Saved', action: { label: 'Undo', run: vi.fn() } });
      document.body.appendChild(fixture.nativeElement);
      // jsdom has no showPopover, and cannot focus anything in a popover that is closed.
      card.closest('[popover]')?.removeAttribute('popover');
      card.dispatchEvent(new MouseEvent('mouseenter'));
      expect(mockAlertSvc.pause).toHaveBeenCalledWith('1');

      button(card, 'Undo')?.focus();
      card.dispatchEvent(new MouseEvent('mouseleave'));
      expect(mockAlertSvc.resume).not.toHaveBeenCalled();
      button(card, 'Close message')?.focus();
      expect(mockAlertSvc.resume).not.toHaveBeenCalled();
      button(card, 'Close message')?.blur();
      expect(mockAlertSvc.resume).toHaveBeenCalledExactlyOnceWith('1');
      fixture.nativeElement.remove();
    });
  });

  it('should return correct enter animation based on position', () => {
    fixture.componentRef.setInput('position', 'bottom');
    expect(component['getEnterAnim']()).toBe('animate-up');

    fixture.componentRef.setInput('position', 'top');
    expect(component['getEnterAnim']()).toBe('animate-down');

    fixture.componentRef.setInput('position', 'relative');
    expect(component['getEnterAnim']()).toBe('animate-down');
  });

  it('should return correct exit animation based on position', () => {
    fixture.componentRef.setInput('position', 'bottom');
    expect(component['getExitAnim']()).toBe('animate-exit-down');

    fixture.componentRef.setInput('position', 'top');
    expect(component['getExitAnim']()).toBe('animate-exit-up');
  });

  it('should return correct icon for alert type', () => {
    expect(component['icon']('success')).toBe('check-circle');
    expect(component['icon']('warning')).toBe('exclamation-triangle');
    expect(component['icon']('error')).toBe('exclamation-circle');
    expect(component['icon']('info')).toBe('information-circle');
    expect(component['icon'](undefined)).toBe('information-circle');
  });

  it('should color the icon by tone', () => {
    expect(component['toneClass']('success')).toBe('text-success');
    expect(component['toneClass']('warning')).toBe('text-warning');
    expect(component['toneClass']('error')).toBe('text-error');
    expect(component['toneClass']('info')).toBe('text-info');
    expect(component['toneClass'](undefined)).toBe('text-info');
  });

  it('should color the left accent bar by tone', () => {
    expect(component['barToneClass']('success')).toBe('bg-success');
    expect(component['barToneClass']('warning')).toBe('bg-warning');
    expect(component['barToneClass']('error')).toBe('bg-error');
    expect(component['barToneClass']('info')).toBe('bg-info');
    expect(component['barToneClass'](undefined)).toBe('bg-info');
  });

  it('is shown again above everything else for each message, and closed when there are none', () => {
    const calls: string[] = [];
    const list = signal<AlertMessage[]>([]);
    mockAlertSvc.alertList = list;
    fixture = TestBed.createComponent(Alerts);
    const stack: HTMLElement = fixture.nativeElement.querySelector('[popover="manual"]');
    stack.showPopover = () => void calls.push('show');
    stack.hidePopover = () => void calls.push('hide');
    fixture.detectChanges();
    expect(calls).toEqual(['hide']);

    const alert = new AlertMessage({ id: '1', type: 'error', text: 'Error!' });
    list.set([alert]);
    fixture.detectChanges();
    expect(calls).toEqual(['hide', 'hide', 'show']);

    alert.count.set(2);
    fixture.detectChanges();
    expect(calls).toEqual(['hide', 'hide', 'show', 'hide', 'show']);

    list.set([]);
    fixture.detectChanges();
    expect(calls.at(-1)).toBe('hide');
  });
});
