import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewslettersService } from '../services/newsletters-service';
import { NewsletterAddComponent } from './newsletter-add';
import { compileTemplateHtml, compileTemplatePlainText } from './newsletter-templates';

const WRITTEN = '<h1>Spring canvass</h1><p>We start knocking on doors this Saturday at 10.</p>';
const SAVED_TEMPLATE = {
  id: 'tpl-1',
  name: 'Monthly update',
  html_content: '<p>Our month</p>',
  plain_text_content: 'Our month',
  updated_at: null,
};
const AUTOSAVE_WAIT_MS = 10_000;

// A09-3
describe('Newsletter wizard: a template chosen after the content was written', () => {
  let fixture: ComponentFixture<NewsletterAddComponent>;
  let stored: Record<string, unknown>;
  const dialogs = { confirm: vi.fn(), choose: vi.fn() };
  const newsletters = {
    add: vi.fn(),
    update: vi.fn(),
    getById: vi.fn(),
    getTemplates: vi.fn(),
    deleteTemplate: vi.fn(),
    send: vi.fn(),
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    // The user answers "no" to any question about replacing the content.
    dialogs.confirm.mockResolvedValue(false);
    dialogs.choose.mockResolvedValue(null);
    newsletters.getTemplates.mockResolvedValue([SAVED_TEMPLATE]);
    newsletters.update.mockResolvedValue({ id: '5' });
    stored = {
      id: '5',
      name: 'Spring',
      subject: 'Spring canvass',
      status: 'draft',
      html_content: WRITTEN,
      plain_text_content: 'Spring canvass. We start knocking on doors this Saturday at 10.',
    };
    newsletters.getById.mockImplementation(async () => stored);
    await TestBed.configureTestingModule({
      imports: [NewsletterAddComponent],
      providers: [
        provideRouter([]),
        {
          provide: AlertService,
          useValue: { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() },
        },
        { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
        { provide: TagsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
        { provide: NewslettersService, useValue: newsletters },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: { get: (key: string) => (key === 'id' ? '5' : null) },
              queryParamMap: { get: () => null },
            },
          },
        },
        {
          provide: AuthService,
          useValue: {
            getUser: () => ({ email: 'me@example.com' }),
            getUserSignal: () => () => ({ email: 'me@example.com', tenant_demo_mode_at: null }),
          },
        },
        { provide: ConfirmDialogService, useValue: dialogs },
        {
          provide: SettingsService,
          useValue: {
            load: vi.fn().mockResolvedValue({}),
            getValue: (_k: string, f: unknown) => f,
            snapshotSignal: () => ({}),
          },
        },
      ],
    }).compileComponents();
  });

  async function openDraft(): Promise<void> {
    fixture = TestBed.createComponent(NewsletterAddComponent);
    await settle();
  }

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  async function settle(ms = 400): Promise<void> {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1);
    fixture.detectChanges();
  }

  const content = (): string => fixture.componentInstance['regularPayload']().htmlContent;

  async function press(text: string): Promise<void> {
    const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
      b.textContent?.includes(text),
    );
    if (!button) throw new Error(`There is no button "${text}" on the page`);
    button.click();
    await settle();
  }

  async function pressDelete(template: string): Promise<void> {
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      `button[title="Delete template ${template}"]`,
    );
    if (!button) throw new Error(`There is no delete button for "${template}" on the page`);
    button.click();
    await settle();
  }

  it('control: opens the draft with its own content and stores nothing by itself', async () => {
    await openDraft();
    await settle(AUTOSAVE_WAIT_MS);
    expect(content()).toContain('We start knocking on doors this Saturday at 10.');
    expect(newsletters.update).not.toHaveBeenCalled();
  });

  it.each([
    ['built-in', 'Event invitation'],
    ['saved', 'Monthly update'],
  ])('asks before a %s template replaces the written content, and keeps it on "no"', async (_kind, card) => {
    await openDraft();
    await press('Template');

    await press(card);
    await settle(AUTOSAVE_WAIT_MS);

    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain(card);
    expect(content()).toContain('We start knocking on doors this Saturday at 10.');
    expect(newsletters.update).not.toHaveBeenCalled();
  });

  it('replaces the written content after "yes"', async () => {
    dialogs.confirm.mockResolvedValue(true);
    await openDraft();
    await press('Template');

    await press('Monthly update');

    expect(content()).toBe(SAVED_TEMPLATE.html_content);
    expect(fixture.componentInstance['regularPayload']().plainTextContent).toBe(SAVED_TEMPLATE.plain_text_content);
  });

  it('asks again when the applied template was edited, also for the card that is already selected', async () => {
    dialogs.confirm.mockResolvedValue(true);
    await openDraft();
    await press('Template');
    await press('Event invitation');
    dialogs.confirm.mockClear();

    fixture.componentInstance['regularPayload'].update((p) => ({ ...p, htmlContent: WRITTEN }));
    await press('Event invitation');

    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
  });

  it('does not ask while the content is still the template as it was applied', async () => {
    dialogs.confirm.mockResolvedValue(true);
    await openDraft();
    await press('Template');
    await press('Event invitation');
    dialogs.confirm.mockClear();

    await press('Monthly update');
    await press('Welcome email');

    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(content()).toBe(compileTemplateHtml('welcome'));
  });

  it('asks when the template the content came from was deleted, because it cannot be chosen again', async () => {
    dialogs.confirm.mockResolvedValue(true);
    await openDraft();
    await press('Template');
    await press('Monthly update');
    await pressDelete('Monthly update');
    expect(newsletters.deleteTemplate).toHaveBeenCalledWith('tpl-1');
    dialogs.confirm.mockClear();
    dialogs.confirm.mockResolvedValue(false);

    await press('Event invitation');

    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(content()).toBe(SAVED_TEMPLATE.html_content);
  });

  it.each([
    ['an untouched built-in template', compileTemplateHtml('event'), compileTemplatePlainText('event')],
    ['no content', '', ''],
  ])('does not ask for a stored draft with %s', async (_what, html, text) => {
    stored = { ...stored, html_content: html, plain_text_content: text };
    await openDraft();
    await press('Template');

    await press('Monthly update');

    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(content()).toBe(SAVED_TEMPLATE.html_content);
  });
});
