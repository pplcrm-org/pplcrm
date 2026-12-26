import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../auth/auth-service';
import { OrgModeService } from '../../services/org-mode.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { PersonsService } from '../persons/services/persons-service';
import { SettingsService } from '../settings/services/settings-service';
import { DemoService } from '../summary/services/demo.service';
import { GoLivePage } from './go-live-page';

describe('GoLivePage', () => {
  let read: ReturnType<typeof vi.fn>;
  let server: Record<string, unknown>;
  let fixture: ComponentFixture<GoLivePage>;

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  beforeEach(() => {
    server = {
      'organization.name': 'Riverside',
      'organization.address': '1 Main St',
      'organization.contact_email': 'a@b.ca',
      'setup.wizard': { step: 'organization', sendsEmail: null, deferred: ['phone'], completedAt: null },
    };
    read = vi.fn(async () => ({ ...server }));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            getUserSignal: () => signal({ role: 'user', tenant_plan_selected: true }),
            getCurrentUser: vi.fn().mockResolvedValue(null),
          },
        },
        { provide: PersonsService, useValue: { count: vi.fn().mockResolvedValue(3) } },
        { provide: OrgModeService, useValue: { mode: signal('campaign') } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: DemoService, useValue: { getSummary: vi.fn().mockResolvedValue({ items: [] }) } },
      ],
    });
    Object.assign(TestBed.inject(SettingsService), {
      api: {
        settings: {
          getSnapshot: { query: read },
          getPhoneVerificationStatus: { query: vi.fn().mockResolvedValue({ verified: false }) },
          upsert: {
            mutate: vi.fn(async ({ entries }: { entries: { key: string; value: unknown }[] }) => {
              for (const entry of entries) server[entry.key] = entry.value;
              return { ...server };
            }),
          },
        },
      },
    });
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  async function open(): Promise<GoLivePage> {
    fixture = TestBed.createComponent(GoLivePage);
    await settle();
    return fixture.componentInstance;
  }

  function button(label: string): HTMLButtonElement | undefined {
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    return buttons.find((b) => b.textContent?.trim() === label);
  }

  function type(selector: string, value: string): void {
    const input: HTMLInputElement = fixture.nativeElement.querySelector(selector);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  const sending = (page: GoLivePage) => page['steps']().find((step) => step.id === 'sending');

  describe('organization details', () => {
    it('keeps the stored address when the step is saved unchanged', async () => {
      await open();
      button('Save and continue')?.click();
      await settle();
      expect(server['organization.address']).toBe('1 Main St');
      expect(text()).toContain('Verify your mobile number'); // it moved to the next step
    });

    // F1:ADM-7
    it('offers no Save when the settings could not be read, and fills the fields on Try again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      read.mockRejectedValueOnce(new Error('Could not reach the server'));
      const page = await open();
      await page['saveOrganization']();
      expect.soft(server['organization.address']).toBe('1 Main St');
      expect.soft(server['organization.contact_email']).toBe('a@b.ca');
      expect(button('Save and continue')).toBeUndefined();
      expect(text()).toContain('We couldn’t load your setup.');

      button('Try again')?.click();
      await settle();
      expect(text()).not.toContain('We couldn’t load your setup.');
      expect(fixture.nativeElement.querySelector('textarea').value).toBe('1 Main St');
      // Progress stored earlier is still there: it was neither read as empty nor written back empty.
      expect(server['setup.wizard']).toMatchObject({ step: 'organization', deferred: ['phone'] });
    });

    // F1:ADM-1, the same fault on this page: every field was sent with the value read earlier.
    it('leaves an address that another admin changed while this page was open', async () => {
      await open();
      server['organization.address'] = '2 New St';
      type('input[type="email"]', 'new@b.ca');
      button('Save and continue')?.click();
      await settle();
      expect(server['organization.contact_email']).toBe('new@b.ca');
      expect(server['organization.address']).toBe('2 New St');
    });
  });

  describe('sending email', () => {
    // F1:ADM-14
    it('shows a step saved for later as done once it is done', async () => {
      const page = await open();
      await page['selectStep']('sending');
      await page['answerSendsEmail'](true);
      await page['deferStep']('sending');
      expect(sending(page)?.state).toBe('deferred'); // control
      server['communications.default_from_email'] = 'news@vote-jane.org';
      await TestBed.inject(SettingsService).load(true);
      expect(sending(page)?.state).toBe('done');
    });

    // F1:ADM-14
    it('shows sending as done when it was set up after the answer "Not yet"', async () => {
      const page = await open();
      await page['answerSendsEmail'](false);
      expect(sending(page)).toMatchObject({ state: 'skipped', note: 'Not yet' }); // control
      server['communications.default_from_email'] = 'news@vote-jane.org';
      await TestBed.inject(SettingsService).load(true);
      expect(sending(page)).toMatchObject({ state: 'done', note: 'news@vote-jane.org' });
    });

    // F1:ADM-14: "Not yet" settles the step on purpose, so the page must not promise a reminder.
    it('does not say that "Not yet" stays on the dashboard, because it does not', async () => {
      const page = await open();
      await page['selectStep']('sending');
      await settle();
      const notYet = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.pc-panel button')).find((b) =>
        b.textContent?.includes('Not yet'),
      );
      expect(notYet?.textContent).toContain('Newsletters stay locked');
      expect(notYet?.textContent).not.toContain('it will wait for you on your dashboard');

      notYet?.click();
      await settle();
      expect(page['outstandingLabels']().map((step) => step.id)).not.toContain('sending');
    });
  });
});
