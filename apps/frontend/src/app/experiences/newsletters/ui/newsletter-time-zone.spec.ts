import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AuthService } from '../../../auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { FilesService } from '../../files/services/files.service';
import { NewslettersService } from '../services/newsletters-service';
import { NewsletterAddComponent } from './newsletter-add';
import { NewsletterDetailComponent } from './newsletter-detail';
import { NewslettersPage } from './newsletters-page';

// The frontend suite runs with the browser in America/Toronto (apps/frontend/vite.config.ts).
const settingsFor = (timeZone: string) => {
  const snapshot = signal<Record<string, unknown>>({
    'organization.timezone': timeZone,
    'organization.address': '1 Main St, Springfield',
  });
  return {
    load: vi.fn().mockResolvedValue({}),
    getValue: vi.fn((key: string, fallback: unknown) => snapshot()[key] ?? fallback),
    snapshotSignal: snapshot,
  };
};

const setUp = (
  timeZone: string,
  newsletters: Record<string, unknown>,
  editedId: string | null = null,
): ReturnType<typeof settingsFor> => {
  const settings = settingsFor(timeZone);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SettingsService, useValue: settings },
      { provide: NewslettersService, useValue: newsletters },
      { provide: FilesService, useValue: { getFilesForEntity: vi.fn().mockResolvedValue([]) } },
      {
        provide: AlertService,
        useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() },
      },
      { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
      { provide: TagsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
      { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true), choose: vi.fn() } },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { paramMap: { get: () => editedId }, queryParamMap: { get: () => null } } },
      },
      {
        provide: AuthService,
        useValue: {
          getUser: () => ({ email: 'me@example.com' }),
          getUserSignal: () => () => ({ email: 'me@example.com', tenant_demo_mode_at: null }),
        },
      },
      {
        provide: CampaignContextService,
        useValue: {
          activeCampaignId: signal<string | null>(null),
          activeCampaign: signal(null),
          ensureLoaded: vi.fn().mockResolvedValue(undefined),
        },
      },
    ],
  });
  return settings;
};

describe('newsletter times when the browser is in Toronto', () => {
  const scheduledInstant = async (workspaceZone: string): Promise<string | undefined> => {
    const add = vi.fn().mockResolvedValue({ id: 'nl-1' });
    setUp(workspaceZone, { add, update: vi.fn(), getTemplates: vi.fn().mockResolvedValue([]) });
    const fixture = TestBed.createComponent(NewsletterAddComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    component['regularPayload'].update((p) => ({
      ...p,
      subject: 'Big News',
      timingMode: 'schedule' as const,
      scheduledDate: '2027-03-01',
      scheduledTime: '09:00',
    }));
    await component['saveDraft']();
    const sent: { send_date?: Date } | undefined = add.mock.calls[0]?.[0];
    return sent?.send_date?.toISOString();
  };

  it('9:00 typed in a Toronto workspace is stored as 14:00 UTC', async () => {
    expect(await scheduledInstant('America/Toronto')).toBe('2027-03-01T14:00:00.000Z');
  });

  it('9:00 typed in a Halifax workspace is stored as 9:00 in Halifax, 13:00 UTC', async () => {
    expect(await scheduledInstant('America/Halifax')).toBe('2027-03-01T13:00:00.000Z');
  });

  it('does not tell the writer of an unsaved newsletter to refresh the page when the time zone is unknown', async () => {
    const add = vi.fn();
    const settings = setUp('America/Halifax', { add, getTemplates: vi.fn().mockResolvedValue([]) });
    settings.snapshotSignal.set({});
    settings.load.mockRejectedValue(new Error('no answer'));
    const fixture = TestBed.createComponent(NewsletterAddComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    component['regularPayload'].update((p) => ({
      ...p,
      subject: 'Big News',
      timingMode: 'schedule' as const,
      scheduledDate: '2027-03-01',
      scheduledTime: '09:00',
    }));
    await component['saveDraft']();
    // A refresh would lose the text, which is stored nowhere yet.
    expect(TestBed.inject(AlertService).showError).toHaveBeenLastCalledWith(
      'We couldn’t load your workspace’s time zone, which the send time needs.',
    );
    expect(add).not.toHaveBeenCalled();
  });

  const listText = async (workspaceZone: string): Promise<string> => {
    // 09:00 on 1 March 2027 in Halifax, 8:00 in Toronto.
    const row = { id: '1', name: 'Gala', status: 'scheduled', send_date: new Date('2027-03-01T13:00:00Z') };
    setUp(workspaceZone, {
      getAll: vi.fn().mockResolvedValue({ rows: [row], count: 1 }),
      refreshCount: signal(0),
    });
    const fixture = TestBed.createComponent(NewslettersPage);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance['loaded']()).toBe(true));
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  };

  it('the newsletter list shows the Toronto time in a Toronto workspace', async () => {
    expect(await listText('America/Toronto')).toContain('Mar 1, 8:00 AM EST');
  });

  it('the newsletter list shows the workspace time in a Halifax workspace', async () => {
    expect(await listText('America/Halifax')).toContain('Mar 1, 9:00 AM AST');
  });

  /** 09:00 on 1 March 2027 in Halifax. */
  const NINE_IN_HALIFAX = new Date('2027-03-01T13:00:00Z');

  it('the details page shows the workspace time, with the zone named', async () => {
    const email = { id: '1', name: 'Gala', status: 'scheduled', send_date: NINE_IN_HALIFAX, total_recipients: 5 };
    setUp('America/Halifax', { getById: vi.fn().mockResolvedValue(email), getReport: vi.fn() });
    const fixture = TestBed.createComponent(NewsletterDetailComponent);
    fixture.componentInstance['email'].set(email as never);
    expect(fixture.componentInstance['sentSentence']()).toBe('Scheduled for March 1, 2027, 9:00 AM AST');
  });

  describe('a stored draft', () => {
    const openDraft = async (settingsLoad?: () => Promise<unknown>) => {
      const update = vi.fn().mockResolvedValue({});
      const draft = { id: '7', name: 'Gala', subject: 'Gala', status: 'draft', send_date: NINE_IN_HALIFAX };
      const settings = setUp(
        'America/Halifax',
        { getById: vi.fn().mockResolvedValue(draft), update, getTemplates: vi.fn().mockResolvedValue([]) },
        '7',
      );
      if (settingsLoad) {
        settings.snapshotSignal.set({});
        settings.load.mockImplementation(settingsLoad);
      }
      const fixture = TestBed.createComponent(NewsletterAddComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      return { fixture, update, settings };
    };

    it('opens with the time on the workspace clock, and saves the same moment again', async () => {
      const { fixture, update } = await openDraft();
      const component = fixture.componentInstance;
      expect(component['regularPayload']()).toMatchObject({ scheduledDate: '2027-03-01', scheduledTime: '09:00' });
      component['goToStep'](4);
      fixture.detectChanges();
      const page = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(page).toContain('March 1, 2027, 9:00 AM AST');
      expect(page).toContain('Both are in your workspace’s time zone, America/Halifax (AST).');

      await component['saveDraft']();
      expect(update.mock.calls[0]?.[1].send_date).toEqual(NINE_IN_HALIFAX);
    });

    it('does not open while the workspace time zone is unknown, because it would show another time', async () => {
      const { fixture } = await openDraft(() => Promise.reject(new Error('offline')));
      await vi.waitFor(() =>
        expect(TestBed.inject(AlertService).showError).toHaveBeenCalledWith(
          'We couldn’t load your workspace’s time zone. Refresh the page to try again.',
        ),
      );
      expect(fixture.componentInstance['editLoaded']()).toBe(false);
    });
  });
});
