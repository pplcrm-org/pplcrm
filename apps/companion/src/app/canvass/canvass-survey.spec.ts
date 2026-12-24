import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CanvassStore } from './canvass-store';
import type { SurveyDraft } from './canvass-store.types';
import { CanvassSurvey } from './canvass-survey';

/** What the survey screen offers and sends, read off the call to the store. */
describe('CanvassSurvey', () => {
  const saveSurveyDraft = vi.fn((_household: string, _person: string | null, _draft: SurveyDraft) => 'op-1');
  const discardSurveyDraft = vi.fn(() => true);
  let tick: () => void = () => undefined;

  function open(person: Record<string, unknown> = {}): HTMLElement {
    const household = {
      id: '10',
      address: '10 Alder St',
      yard_sign: null,
      hh_survey: null,
      people: [{ id: '20', name: 'Pat Resident', support: null, senior: null, survey: null, ...person }],
    };
    TestBed.configureTestingModule({
      imports: [CanvassSurvey],
      providers: [
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: CanvassStore,
          useValue: {
            view: signal({ kind: 'survey', household_id: '10', person_id: '20' }),
            payload: signal({ script: '', issues: [] }),
            householdById: () => household,
            online: signal(true),
            workOffline: signal(false),
            saveSurveyDraft,
            commitSurveyDraft: vi.fn(),
            discardSurveyDraft,
            resumeSurveyDraft: () => null,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(CanvassSurvey);
    fixture.detectChanges();
    tick = () => fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function row(root: HTMLElement, text: string): { input: HTMLInputElement; label: string } {
    const label = [...root.querySelectorAll('label')].find((l) => l.textContent?.includes(text));
    const input = label?.querySelector('input');
    if (!input) throw new Error(`No toggle "${text}"`);
    return { input, label: label?.textContent ?? '' };
  }

  function tap(root: HTMLElement, text: string): void {
    const { input } = row(root, text);
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
    tick();
  }

  function type(root: HTMLElement, field: 'tel' | 'email', value: string): void {
    const input = root.querySelector<HTMLInputElement>(`input[type="${field}"]`);
    if (!input) throw new Error(`No ${field} field`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    tick();
  }

  const lastDraft = (): SurveyDraft => {
    const draft = saveSurveyDraft.mock.lastCall?.[2];
    if (!draft) throw new Error('Nothing was saved');
    return draft;
  };

  beforeEach(() => {
    saveSurveyDraft.mockClear();
    discardSurveyDraft.mockClear();
  });

  // C1:FIELD-3
  describe('65 or older', () => {
    it.each([null, true, false])('is not sent when nobody touched it (on file: %s)', (senior) => {
      tap(open({ senior }), 'Wants to volunteer');
      expect(lastDraft().wants_volunteer).toBe(true);
      expect(lastDraft().senior).toBeUndefined();
    });

    it('is sent when the volunteer changes it, either way', () => {
      tap(open({ senior: null }), '65 or older');
      expect(lastDraft().senior).toBe(true);
      TestBed.resetTestingModule();
      tap(open({ senior: true }), '65 or older');
      expect(lastDraft().senior).toBe(false);
    });

    it('is no answer again when it is put back', () => {
      const root = open({ senior: true });
      tap(root, '65 or older');
      tap(root, '65 or older');
      expect(discardSurveyDraft).toHaveBeenCalledWith('op-1');
    });
  });

  // C1:FIELD-4: updates go out by email, so a phone number alone subscribes nobody.
  describe('subscribe to updates', () => {
    it('needs an email address, and says so', () => {
      const root = open({ has_email: false });
      type(root, 'tel', '613-555-0142');
      const { input, label } = row(root, 'Subscribe');
      expect(input.disabled).toBe(true);
      expect(label).toContain('Add an email to subscribe');
      expect(label).not.toContain('phone');
    });

    it('is offered once an email is typed', () => {
      const root = open({ has_email: false });
      type(root, 'email', 'pat@example.com');
      tap(root, 'Subscribe');
      expect(lastDraft()).toMatchObject({ subscribe: true, contact_email: 'pat@example.com' });
    });

    it('is offered without typing when an email is on file', () => {
      const root = open({ has_email: true });
      expect(row(root, 'Subscribe').input.disabled).toBe(false);
      tap(root, 'Subscribe');
      expect(lastDraft()).toMatchObject({ subscribe: true, contact_email: null });
    });
  });
});
