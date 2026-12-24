import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AuthService } from '../../../../auth/auth-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { SettingsService } from '../../../settings/services/settings-service';
import { NewslettersService } from '../../services/newsletters-service';
import { NewsletterAddComponent } from '../newsletter-add';
import { NewsletterAddAudienceStepComponent } from './newsletter-add-audience-step';
import { NewsletterAddContentStepComponent } from './newsletter-add-content-step';
import { NewsletterAddReviewStepComponent } from './newsletter-add-review-step';
import { NewsletterAddSaveTemplateDialogComponent } from './newsletter-add-save-template-dialog';

/**
 * The wizard's steps are separate components that write to state the wizard owns. These tests
 * render the real wizard, go to each step, and check that what a step does reaches the wizard:
 * the payload it will save or send, and the unsaved-changes flag its leave guard reads.
 */
describe('NewsletterAddComponent step components', () => {
  let wizard: NewsletterAddComponent;
  let fixture: ComponentFixture<NewsletterAddComponent>;
  let mockAlertSvc: { showSuccess: ReturnType<typeof vi.fn>; showError: ReturnType<typeof vi.fn> };

  /** Shows one step of the wizard and returns that step's component. */
  function showStep<T>(step: 2 | 3 | 4, type: new (...args: never[]) => T): T {
    wizard['furthestStep'].set(4);
    wizard['goToStep'](step);
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(type)).componentInstance;
  }

  beforeEach(async () => {
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [NewsletterAddComponent],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: mockAlertSvc },
        {
          provide: ListsService,
          useValue: { getAll: vi.fn().mockResolvedValue({ rows: [{ id: 'l1', name: 'VIP Donors', list_size: 50 }] }) },
        },
        {
          provide: TagsService,
          useValue: {
            getAll: vi.fn().mockResolvedValue({ rows: [{ id: 't1', name: 'volunteer', use_count_people: 10 }] }),
          },
        },
        {
          provide: NewslettersService,
          useValue: {
            getTemplates: vi.fn().mockResolvedValue([]),
            getSendQuota: vi.fn().mockResolvedValue(null),
          },
        },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn() } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: { get: () => null }, queryParamMap: { get: () => null } } },
        },
        {
          provide: AuthService,
          useValue: {
            getUser: vi.fn().mockReturnValue({ email: 'me@example.com' }),
            getUserSignal: () => () => ({ email: 'me@example.com', tenant_demo_mode_at: null }),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), choose: vi.fn() } },
        {
          provide: SettingsService,
          useValue: {
            load: vi.fn().mockResolvedValue({}),
            getValue: vi.fn((_key: string, fallback: unknown) => fallback),
            snapshotSignal: () => ({}),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NewsletterAddComponent);
    wizard = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('starts with no unsaved changes', () => {
    expect(wizard['dirty']()).toBe(false);
  });

  it('marks the draft changed and stores the HTML when the editor on the content step changes it', () => {
    const content = showStep(2, NewsletterAddContentStepComponent);

    content['onEditorHtmlChange']('<p>edited</p>');

    expect(wizard['regularPayload']().htmlContent).toBe('<p>edited</p>');
    expect(wizard['dirty']()).toBe(true);
  });

  it('stores the plain text from the editor without marking the draft changed, as before the split', () => {
    const content = showStep(2, NewsletterAddContentStepComponent);

    content['onEditorTextChange']('edited');

    expect(wizard['regularPayload']().plainTextContent).toBe('edited');
    expect(wizard['dirty']()).toBe(false);
  });

  it('opens the save-as-template dialog from the content step toolbar', () => {
    showStep(2, NewsletterAddContentStepComponent);
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const saveAsTemplate = buttons.find((b) => b.textContent?.includes('Save as template'));

    saveAsTemplate?.click();

    const dialog: NewsletterAddSaveTemplateDialogComponent = fixture.debugElement.query(
      By.directive(NewsletterAddSaveTemplateDialogComponent),
    ).componentInstance;
    expect(dialog['saveTemplateOpen']()).toBe(true);
  });

  it('marks the draft changed and writes the wizard payload when the audience step adds a list', () => {
    const audience = showStep(3, NewsletterAddAudienceStepComponent);

    audience['addIncludeList']('l1');

    expect(wizard['regularPayload']().includeLists).toEqual(['l1']);
    expect(wizard['buildPayload']('draft').target_lists).toBe(JSON.stringify({ include: ['l1'], exclude: [] }));
    expect(wizard['dirty']()).toBe(true);
  });

  it('marks the draft changed and writes the wizard payload when a detail field on the audience step is typed in', () => {
    showStep(3, NewsletterAddAudienceStepComponent);
    const subject: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[placeholder="What recipients see first"]',
    );

    subject.value = 'Big News';
    subject.dispatchEvent(new Event('input'));

    expect(wizard['regularPayload']().subject).toBe('Big News');
    expect(wizard['dirty']()).toBe(true);
  });

  it('focuses the subject field on the audience step when Next is refused for a missing subject', () => {
    showStep(3, NewsletterAddAudienceStepComponent);
    const subject: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[placeholder="What recipients see first"]',
    );

    wizard['handleNext']();

    expect(wizard['currentStep']()).toBe(3);
    expect(fixture.nativeElement.ownerDocument.activeElement).toBe(subject);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(wizard['subjectCoach']);
  });

  it('marks the draft changed and writes the wizard payload when the review step switches to a scheduled send', () => {
    const review = showStep(4, NewsletterAddReviewStepComponent);

    review['setTimingMode']('schedule');

    expect(wizard['regularPayload']().timingMode).toBe('schedule');
    expect(wizard['dirty']()).toBe(true);
  });

  it('marks the draft changed and stores the date when the review step picks a send date', () => {
    const review = showStep(4, NewsletterAddReviewStepComponent);

    review['onScheduledDateChange']({ target: { value: '2026-12-01' } });

    expect(wizard['regularPayload']().scheduledDate).toBe('2026-12-01');
    expect(wizard['dirty']()).toBe(true);
  });

  // F6:OUT-4. A date without a time was read as midnight UTC, which is the day before in Canada and the US.
  describe('the scheduled time on the review step', () => {
    /** What the review step shows in the row called Timing, and on the date button. */
    function shown(date: string, time: string): { timing: string; button: string } {
      const review = showStep(4, NewsletterAddReviewStepComponent);
      review['setTimingMode']('schedule');
      wizard['regularPayload'].update((p) => ({ ...p, scheduledDate: date, scheduledTime: time }));
      fixture.detectChanges();
      const rows: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('dl > div'));
      const row = rows.find((r) => r.querySelector('dt')?.textContent?.trim() === 'Timing');
      const button = fixture.nativeElement.querySelector('pc-newsletter-add-review-step button.justify-between');
      return {
        timing: row?.querySelector('dd')?.textContent?.trim() ?? '',
        button: button?.textContent?.trim() ?? '',
      };
    }

    const local = (options: Intl.DateTimeFormatOptions): string =>
      new Intl.DateTimeFormat(undefined, options).format(new Date(2027, 2, 15, 9, 30));

    it('is the picked date and time in the user’s own time zone', () => {
      // The fault needs a time zone behind UTC.
      expect(new Date(2027, 2, 15).getTimezoneOffset()).toBeGreaterThan(0);
      const { timing, button } = shown('2027-03-15', '09:30');
      expect(button).toBe(local({ dateStyle: 'medium' }));
      expect(timing).toContain(local({ dateStyle: 'medium' }));
      expect(timing).toContain(local({ hour: 'numeric', minute: '2-digit' }));
      expect(timing).toBe(wizard['scheduleWhenLabel']());
    });

    it('says which part is still missing', () => {
      expect(shown('2027-03-15', '').timing).toBe(`${local({ dateStyle: 'medium' })}, no time chosen`);
      expect(shown('', '').timing).toBe('No date chosen');
    });

    it('stores the local day when the calendar answers with a full date', () => {
      const review = showStep(4, NewsletterAddReviewStepComponent);
      // 20:30 in Toronto is already the next day in UTC.
      review['onScheduledDateChange']({ target: { value: new Date(2027, 2, 15, 20, 30).toString() } });
      expect(wizard['regularPayload']().scheduledDate).toBe('2027-03-15');
    });
  });
});
