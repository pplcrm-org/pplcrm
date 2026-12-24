import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsService } from '../../../services/api/connections-service';
import { PersonsService } from '../services/persons-service';
import { PersonConnections } from './person-connections';

/** Longer than the wait between the last key press and the search. */
const PAST_SEARCH_DELAY_MS = 300;

const hit = (id: string, first_name: string) => ({ id, first_name, last_name: 'X', email: null });

/** The Add connection drawer, opened from the person page's connection list. */
describe('AddConnectionDrawer', () => {
  let search: ReturnType<typeof vi.fn>;
  let add: ReturnType<typeof vi.fn>;
  const confirm = vi.fn();
  let fixture: ComponentFixture<PersonConnections>;
  let el: HTMLElement;

  beforeEach(async () => {
    vi.useFakeTimers();
    confirm.mockReset();
    search = vi.fn();
    add = vi.fn().mockResolvedValue({});
    TestBed.configureTestingModule({
      imports: [PersonConnections],
      providers: [
        { provide: ConnectionsService, useValue: { getForPerson: vi.fn().mockResolvedValue([]), add } },
        { provide: PersonsService, useValue: { getAllWithAddress: search } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm } },
      ],
    });
    fixture = TestBed.createComponent(PersonConnections);
    fixture.componentRef.setInput('personId', '1');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    await click('Add connection');
  });
  afterEach(() => vi.useRealTimers());

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(PAST_SEARCH_DELAY_MS);
    fixture.detectChanges();
  }
  async function click(text: string): Promise<void> {
    const button = [...el.querySelectorAll('button')].filter((b) => b.textContent?.includes(text)).at(-1);
    if (!button) throw new Error(`No button "${text}"`);
    button.click();
    await settle();
  }
  async function type(selector: string, value: string): Promise<void> {
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!input) throw new Error(`No field ${selector}`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  }
  const SEARCH = 'pc-side-drawer input[type=text]';

  // F5:REC-13
  it('keeps the results of the newest search when an older one answers later', async () => {
    let answerOld: (rows: unknown) => void = () => undefined;
    const oldAnswer = new Promise<unknown>((resolve) => (answerOld = resolve));
    search.mockReturnValueOnce(oldAnswer).mockResolvedValue({ rows: [hit('9', 'Joanna')] });
    await type(SEARCH, 'jo');
    await type(SEARCH, 'joanna');
    expect(el.textContent).toContain('Joanna');
    answerOld({ rows: [hit('8', 'Joseph')] });
    await settle();
    expect(el.textContent).toContain('Joanna');
    expect(el.textContent).not.toContain('Joseph');
  });

  it('shows no results, and no "Searching", when the text is cleared before the search answers', async () => {
    let answer: (rows: unknown) => void = () => undefined;
    search.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await type(SEARCH, 'jo');
    await type(SEARCH, '');
    answer({ rows: [hit('8', 'Joseph')] });
    await settle();
    expect(el.textContent).not.toContain('Joseph');
    await type(SEARCH, 'x');
    await type(SEARCH, '');
    expect(el.textContent).not.toContain('Searching');
  });

  // UX-18: a click outside dropped up to 1,000 characters of notes.
  it('asks before typed notes are dropped, and not when the drawer is empty', async () => {
    const outside = () => el.querySelector<HTMLElement>('pc-side-drawer .modal-backdrop button');
    await type('textarea', 'Met at the gala');
    confirm.mockResolvedValue(false);
    outside()?.click();
    await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(el.querySelector('textarea')?.value).toBe('Met at the gala');

    await click('Cancel');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(el.querySelector('textarea')?.value).toBe('Met at the gala');

    await type('textarea', '');
    outside()?.click();
    await settle();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(el.querySelector('textarea')).toBeNull();
  });

  describe('when the page moves to another person', () => {
    beforeEach(async () => {
      search.mockResolvedValue({ rows: [hit('9', 'Joanna')] });
      await type(SEARCH, 'joanna');
      await click('Joanna');
      await type('textarea', 'private note about person 1');
    });

    // F5:REC-11
    it('is empty when it is opened for that person', async () => {
      fixture.componentRef.setInput('personId', '2');
      await settle();
      expect(el.querySelector('textarea')).toBeNull();
      await click('Add connection');
      expect(el.querySelector('textarea')?.value).toBe('');
      expect(el.querySelector(SEARCH)).not.toBeNull();
    });

    it('stays open with its text when an earlier save for the previous person finishes', async () => {
      let finishSave: (row: unknown) => void = () => undefined;
      add.mockReturnValue(new Promise((resolve) => (finishSave = resolve)));
      await click('Add connection');
      expect(add).toHaveBeenCalledTimes(1);
      fixture.componentRef.setInput('personId', '2');
      await settle();
      await click('Add connection');
      await type('textarea', 'about person 2');
      finishSave({});
      await settle();
      expect(el.querySelector('textarea')?.value).toBe('about person 2');
    });

    it('control: saves the typed text for the person shown, and closes', async () => {
      await click('Add connection');
      expect(add).toHaveBeenCalledWith(
        '1',
        expect.objectContaining({ to_person_id: '9', notes: 'private note about person 1' }),
      );
      expect(el.querySelector('textarea')).toBeNull();
    });
  });
});
