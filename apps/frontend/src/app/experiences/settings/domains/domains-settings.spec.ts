import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';
import { DomainSettingsComponent } from './domains-settings';

describe('DomainSettingsComponent loading', () => {
  it('reports a failed load in place, never as "no domains yet", and can try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    const alerts = { showError: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [DomainSettingsComponent],
      providers: [
        { provide: SettingsService, useValue: { load, getValue: () => undefined } },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(DomainSettingsComponent);
    const host = fixture.nativeElement as HTMLElement;

    const settle = async (): Promise<void> => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();

    expect(host.textContent).toContain('We couldn’t load your sending domains.');
    expect(host.textContent).not.toContain('No sending domains yet');
    expect(load).toHaveBeenCalledWith(false, { skipErrorHandler: true });
    expect(alerts.showError).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[role="alert"] button')?.click();
    await settle();

    expect(host.textContent).not.toContain('We couldn’t load your sending domains.');
    expect(host.textContent).toContain('No sending domains yet');
  });
});

describe('DomainSettingsComponent', () => {
  let fixture: ComponentFixture<DomainSettingsComponent>;
  const stored = signal<{ domain: string; status: string }[]>([]);
  const service = {
    load: vi.fn(),
    getValue: () => stored(),
    addVerifiedDomain: vi.fn(),
    verifyVerifiedDomain: vi.fn(),
    deleteVerifiedDomain: vi.fn(),
    setLinkSubdomain: vi.fn(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn(), showWarn: vi.fn() };
  const confirm = vi.fn();

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const button = (label: string): HTMLButtonElement | undefined =>
    [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  const press = async (label: string): Promise<void> => {
    const found = button(label);
    if (!found) throw new Error(`no button "${label}"`);
    found.click();
    await settle();
  };
  const addDomain = async (name: string): Promise<void> => {
    const input = page().querySelector<HTMLInputElement>('form input');
    if (!input) throw new Error('no domain field');
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await settle();
    page()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-05-01T12:00:00Z') });
    vi.resetAllMocks();
    service.load.mockResolvedValue({});
    stored.set([{ domain: 'first.org', status: 'pending' }]);
    TestBed.configureTestingModule({
      imports: [DomainSettingsComponent],
      providers: [
        { provide: SettingsService, useValue: service },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm } },
      ],
    });
    fixture = TestBed.createComponent(DomainSettingsComponent);
    await settle();
  });
  afterEach(() => vi.useRealTimers());

  it('adds the domain in small letters, once, and shows the records it needs', async () => {
    service.addVerifiedDomain.mockImplementation(async (domain: string) => {
      stored.update((list) => [...list, { domain, status: 'pending' }]);
    });
    await addDomain(' Campaign.Org ');
    expect(service.addVerifiedDomain.mock.calls).toEqual([['campaign.org', expect.any(String)]]);
    expect(page().textContent).toContain('_dmarc.campaign.org');
    expect(page().querySelector<HTMLInputElement>('form input')?.value).toBe('');
  });

  it.each(['campaign', 'me@campaign.org', 'https://campaign.org', 'FIRST.org'])(
    'does not send %s, which is no domain or is there already',
    async (name) => {
      await addDomain(name);
      expect(service.addVerifiedDomain).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the typed domain when the server refuses it', async () => {
    service.addVerifiedDomain.mockRejectedValue(new Error('offline'));
    await addDomain('campaign.org');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(page().querySelector<HTMLInputElement>('form input')?.value).toBe('campaign.org');
  });

  it.each([
    ['verified', 1, 0],
    ['pending', 0, 1],
  ])('says that a domain may send only when the check found it %s', async (status, successes, warnings) => {
    service.verifyVerifiedDomain.mockResolvedValue([
      { domain: 'other.org', status: 'verified' },
      { domain: 'first.org', status },
    ]);
    fixture.componentInstance['toggleExpand']('first.org');
    await settle();
    await press('Check DNS records');
    expect(service.verifyVerifiedDomain.mock.calls).toEqual([['first.org']]);
    expect(alerts.showSuccess).toHaveBeenCalledTimes(successes);
    expect(alerts.showWarn).toHaveBeenCalledTimes(warnings);

    expect(button('Check DNS records')?.disabled, 'within a minute').toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    fixture.detectChanges();
    expect(button('Check DNS records')?.disabled, 'after a minute').toBe(false);
  });

  it('changes the name of the link record, and keeps the typed one when it is not possible', async () => {
    const save = async (label: string): Promise<void> => {
      fixture.componentInstance['editedLinkSubdomain'].set(label);
      await fixture.componentInstance['saveLinkSubdomain']('first.org');
    };
    fixture.componentInstance['startEditingLink']({ domain: 'first.org' } as never);
    await save('a.b');
    expect(service.setLinkSubdomain, 'a name with a dot').not.toHaveBeenCalled();
    service.setLinkSubdomain.mockRejectedValueOnce(new Error('offline'));
    await save(' Links ');
    expect(service.setLinkSubdomain.mock.calls).toEqual([['first.org', 'links']]);
    expect(alerts.showError).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance['editingLinkFor']()).toBe('first.org');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    await save('links');
    expect(fixture.componentInstance['editingLinkFor']()).toBeNull();
  });

  it('removes a domain only after the question', async () => {
    const remove = (): Promise<void> => fixture.componentInstance['deleteDomain']('first.org');
    confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    await remove();
    expect(service.deleteVerifiedDomain).not.toHaveBeenCalled();
    await remove();
    expect(service.deleteVerifiedDomain.mock.calls).toEqual([['first.org']]);

    alerts.showSuccess.mockClear();
    service.deleteVerifiedDomain.mockRejectedValue(new Error('offline'));
    await remove();
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
  });
});
