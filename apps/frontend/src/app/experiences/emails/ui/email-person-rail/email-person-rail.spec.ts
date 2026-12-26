import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailStateStore } from '../../services/store/email-state.store';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailPersonRail } from './email-person-rail';

// F5:REC-6: the People page stays in memory and loads again only when it is told to.
describe('EmailPersonRail: adding the sender to People', () => {
  const persons = { add: vi.fn(), triggerRefresh: vi.fn() };

  const addSender = async (): Promise<void> => {
    TestBed.configureTestingModule({
      imports: [EmailPersonRail],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: persons },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: EmailsStore, useValue: { getEmailHeaderById: () => signal(null), refreshEmailHeader: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(EmailPersonRail, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(EmailPersonRail);
    fixture.componentRef.setInput('email', { id: '1', from_email: 'mia@example.com' } as EmailType);
    await fixture.componentInstance['addToContacts']();
  };

  beforeEach(() => vi.resetAllMocks());

  it('reloads the People page', async () => {
    await addSender();
    expect(persons.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  it('control: does not when the person was not added', async () => {
    persons.add.mockRejectedValue(new Error('refused'));
    await addSender();
    expect(persons.triggerRefresh).not.toHaveBeenCalled();
  });
});

// G4-10: the panel is about the person, but the only date it has is the date of the open email.
describe('EmailPersonRail: the date of the open email', () => {
  it('is not called the date of the last email of the person', () => {
    TestBed.configureTestingModule({
      imports: [EmailPersonRail],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: {} },
        { provide: AlertService, useValue: {} },
        { provide: EmailStateStore, useValue: { personRailCollapsed: signal(false) } },
        {
          provide: EmailsStore,
          useValue: { getEmailHeaderById: () => signal({ person: { id: '7', first_name: 'Mia' } }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailPersonRail);
    const daysAgo = (days: number): Date => new Date(Date.now() - days * 86_400_000);
    fixture.componentRef.setInput('email', { id: '1', date_sent: daysAgo(60) } as unknown as EmailType);
    fixture.detectChanges();
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('This email was sent 2 months ago');
    expect(text).not.toContain('Last inbound');
  });
});

describe('EmailPersonRail: the button that opens and closes the panel', () => {
  it('is the same button before and after, so it keeps the keyboard focus and its icon can turn', () => {
    const collapsed = signal(true);
    TestBed.configureTestingModule({
      imports: [EmailPersonRail],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: {} },
        { provide: AlertService, useValue: {} },
        {
          provide: EmailStateStore,
          useValue: { personRailCollapsed: collapsed, togglePersonRail: () => collapsed.update((v) => !v) },
        },
        { provide: EmailsStore, useValue: { getEmailHeaderById: () => signal(null) } },
      ],
    });
    const fixture = TestBed.createComponent(EmailPersonRail);
    fixture.componentRef.setInput('email', { id: '1', from_email: 'mia@example.com' } as EmailType);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    document.body.appendChild(page);
    const button = page.querySelector<HTMLButtonElement>('button[aria-label="Expand person context"]');
    button?.focus();

    button?.click();
    fixture.detectChanges();

    expect(collapsed()).toBe(false);
    expect(page.querySelector('button[aria-label="Collapse person context"]')).toBe(button);
    expect(document.activeElement).toBe(button);
    page.remove();
  });
});

describe('EmailPersonRail: before it is known who the sender is', () => {
  const failed = signal(false);
  const header = signal<unknown>(undefined);
  const refreshEmailHeader = vi.fn();

  function show(): HTMLElement {
    TestBed.configureTestingModule({
      imports: [EmailPersonRail],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: {} },
        { provide: AlertService, useValue: {} },
        { provide: EmailStateStore, useValue: { personRailCollapsed: signal(false) } },
        {
          provide: EmailsStore,
          useValue: {
            getEmailHeaderById: () => header,
            emailLoadFailed: () => failed,
            emailLoading: signal(false),
            refreshEmailHeader,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailPersonRail);
    fixture.componentRef.setInput('email', { id: '1', from_email: 'mia@example.com' } as EmailType);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('does not say that the sender is not in the CRM while the email is loading', () => {
    header.set(undefined);
    failed.set(false);
    expect(show().textContent).not.toMatch(/isn.t one of your people|Add to contacts/);
  });

  it('says so and offers Try again when the email could not be read', () => {
    header.set(undefined);
    failed.set(true);
    const page = show();
    expect(page.textContent).toContain('We couldn’t check who this sender is.');
    expect(page.textContent).not.toContain('Add to contacts');
    page.querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    expect(refreshEmailHeader).toHaveBeenCalledExactlyOnceWith('1');
  });

  it('control: says it once the email has been read without a person', () => {
    header.set({ email: {} });
    expect(show().textContent).toContain('Add to contacts');
  });
});
