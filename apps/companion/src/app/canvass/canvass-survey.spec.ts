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
  const commitSurveyDraft = vi.fn();
  const personResult = vi.fn(() => true);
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
            commitSurveyDraft,
            personResult,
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

  function press(root: HTMLElement, text: string): void {
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
    if (!button) throw new Error(`No button "${text}"`);
    button.click();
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
    commitSurveyDraft.mockClear();
    personResult.mockClear();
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

  it('leaves out an email that is not complete, and saves the rest', () => {
    const root = open();
    type(root, 'email', 'pat@');
    tap(root, 'Wants to volunteer');
    expect(lastDraft()).toMatchObject({ wants_volunteer: true, contact_email: null });
  });

  it('does not subscribe somebody whose email was cleared again', () => {
    const root = open({ has_email: false });
    type(root, 'email', 'pat@example.com');
    tap(root, 'Subscribe');
    type(root, 'email', '');
    tap(root, 'Wants to volunteer');
    expect(lastDraft()).toMatchObject({ subscribe: false, contact_email: null });
  });

  it('keeps an earlier "Do not contact" when the survey is opened again and changed', () => {
    const survey = { support: null, issues: [], wants_volunteer: false, wants_yard_sign: false, subscribe: false };
    const root = open({ survey: { ...survey, set_dnc: true } });
    tap(root, 'Wants to volunteer');
    expect(lastDraft()).toMatchObject({ wants_volunteer: true, set_dnc: true });
  });

  it('takes the handover back together with the request for a sign', () => {
    const root = open();
    tap(root, 'Wants a yard sign');
    tap(root, 'I gave them one just now');
    expect(lastDraft()).toMatchObject({ wants_yard_sign: true, yard_sign_delivered: true });
    tap(root, 'Wants a yard sign');
    tap(root, 'Wants a yard sign');
    expect(lastDraft()).toMatchObject({ wants_yard_sign: true, yard_sign_delivered: false });
  });

  // Answers tapped before one of these were not given by anybody.
  describe('answers given before a code that replaces them', () => {
    function answerThen(...buttons: string[]): void {
      const root = open();
      tap(root, 'Wants to volunteer');
      for (const text of buttons) press(root, text);
      TestBed.resetTestingModule();
    }

    it('are withdrawn by "Nobody home"', () => {
      answerThen('Nobody home');
      expect(personResult).toHaveBeenCalledExactlyOnceWith('10', '20', 'not_home');
      expect(discardSurveyDraft).toHaveBeenCalledExactlyOnceWith('op-1');
      expect(commitSurveyDraft).not.toHaveBeenCalled();
    });

    it('are withdrawn when the person has died, once that is confirmed', () => {
      answerThen('Deceased', 'Yes, mark deceased');
      expect(personResult).toHaveBeenCalledExactlyOnceWith('10', '20', 'deceased');
      expect(discardSurveyDraft).toHaveBeenCalledExactlyOnceWith('op-1');
      expect(commitSurveyDraft).not.toHaveBeenCalled();
    });

    it('control: are sent when the screen closes without a code', () => {
      answerThen('Deceased', 'Cancel');
      expect(personResult).not.toHaveBeenCalled();
      expect(discardSurveyDraft).not.toHaveBeenCalled();
      expect(commitSurveyDraft).toHaveBeenCalledExactlyOnceWith('op-1');
    });
  });
});
