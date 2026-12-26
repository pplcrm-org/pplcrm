import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersonsService } from '../../persons/services/persons-service';
import { CanvassingService } from '../services/canvassing-service';
import { AssignTurfDialog } from './assign-turf-dialog';

const ANN = { id: 'p1', name: 'Ann', contact: 'ann@example.org' };
const BO = { id: 'p2', name: 'Bo', contact: '' };

describe('AssignTurfDialog — what it says about personal links', () => {
  let fixture: ComponentFixture<AssignTurfDialog>;
  let assign: ReturnType<typeof vi.fn>;
  let alerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let writeText: ReturnType<typeof vi.fn>;
  let confirm: ReturnType<typeof vi.fn>;
  let getCanvassers: ReturnType<typeof vi.fn>;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  beforeEach(async () => {
    assign = vi.fn(({ volunteer_person_id }: { volunteer_person_id: string }) =>
      Promise.resolve({
        token: `tok-${volunteer_person_id}`,
        sent: { email: volunteer_person_id === 'p1', sms: false },
      }),
    );
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    writeText = vi.fn().mockResolvedValue(undefined);
    confirm = vi.fn().mockResolvedValue(false);
    getCanvassers = vi.fn().mockResolvedValue([]);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    await TestBed.configureTestingModule({
      imports: [AssignTurfDialog],
      providers: [
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: PersonsService, useValue: {} },
        { provide: CanvassingService, useValue: { assign, getCanvassers, removeCanvasser: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AssignTurfDialog);
    fixture.componentRef.setInput('turfId', 't1');
    fixture.componentRef.setInput('turfName', 'Turf 1');
    fixture.detectChanges();
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  async function add(...people: (typeof ANN)[]): Promise<void> {
    const c = fixture.componentInstance as any;
    c.staged.set(people);
    await c.save();
    fixture.detectChanges();
  }

  function links(): string[] {
    const inputs = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[readonly]');
    return Array.from(inputs).map((i) => i.value);
  }

  function text(): string {
    return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  }

  function press(label: string): void {
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    const button = buttons.find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`No button "${label}"`);
    button.click();
  }

  /** jsdom has no working <dialog>, so give this one an open state and a close event. */
  function openDialog(): void {
    const dlg = (fixture.nativeElement as HTMLElement).querySelector('dialog');
    if (!dlg) throw new Error('No dialog');
    dlg.open = true;
    dlg.close = (): void => {
      dlg.open = false;
      dlg.dispatchEvent(new Event('close'));
    };
  }

  it('asks before Done drops the people who were picked and not added', async () => {
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    openDialog();
    (fixture.componentInstance as any).stage(ANN);
    fixture.detectChanges();

    press('Done');
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    expect(text()).toContain('Add 1 canvasser');

    confirm.mockResolvedValue(true);
    press('Done');
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(assign).not.toHaveBeenCalled();
  });

  it('closes at once when nobody is waiting to be added', async () => {
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    openDialog();
    press('Done');
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('says the roster could not be loaded, not that nobody is on the turf, and loads it on Try again', async () => {
    getCanvassers.mockRejectedValueOnce(new Error('offline'));
    const failed = TestBed.createComponent(AssignTurfDialog);
    failed.componentRef.setInput('turfId', 't1');
    failed.componentRef.setInput('turfName', 'Turf 1');
    const el = failed.nativeElement as HTMLElement;
    failed.detectChanges();
    expect(el.textContent).not.toContain('Nobody is walking this turf yet');
    await failed.whenStable();
    failed.detectChanges();
    expect(el.textContent).toContain('We couldn’t load the canvassers.');
    expect(el.textContent).not.toContain('Nobody is walking this turf yet');

    getCanvassers.mockResolvedValueOnce([{ person_id: 'p1', name: 'Ann', team_name: null, assigned_at: null }]);
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Try again')
      ?.click();
    await failed.whenStable();
    failed.detectChanges();
    expect(el.textContent).toContain('1 canvasser walking this turf');
    expect(el.textContent).not.toContain('We couldn’t load the canvassers.');
  });

  it('says the link will be emailed, not that it was sent', async () => {
    await add(ANN);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Volunteer added. We’ll email the link. The link is also copied.');
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/t/tok-p1'));
    expect(links()).toEqual([]);
  });

  it('shows the link to copy when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await add(ANN);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Volunteer added. We’ll email the link.');
    expect(text()).toContain('We couldn’t copy Ann’s link. Copy it here and send it directly to them.');
    expect(links()).toEqual([expect.stringContaining('/t/tok-p1')]);
  });

  it('says the link can’t be sent or opened yet when there is no contact', async () => {
    await add(BO);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Volunteer added.');
    expect(text()).toContain('Bo has no email or valid mobile number, so we can’t send this link');
    expect(links()).toEqual([expect.stringContaining('/t/tok-p2')]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('gives one summary for a group and lists only the links that can’t be sent', async () => {
    await add(ANN, BO);
    expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
    expect(alerts.showSuccess).toHaveBeenCalledWith(
      '2 volunteers added. Some links can’t be sent. See the list below.',
    );
    expect(links()).toEqual([expect.stringContaining('/t/tok-p2')]);
  });

  it('gives one explanation when someone could not be added', async () => {
    assign.mockRejectedValueOnce(new Error('offline'));
    await add(ANN, BO);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(alerts.showError).toHaveBeenCalledWith(
      'Added 1 of 2 volunteers. We couldn’t confirm that we added Ann. Check the roster before trying again.',
    );
  });

  // F2:OPS-14: everyone waiting to be added was cleared, also the people chosen during the request.
  it('keeps a person, and a search, entered while the earlier people are being added', async () => {
    let finish: (value: unknown) => void = () => undefined;
    assign.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const c = fixture.componentInstance as any;
    c.query.set('Ann');
    c.stage(ANN);
    const running = c.save();
    c.stage(BO);
    c.query.set('Cy');
    finish({ token: 'tok-p1', sent: { email: true, sms: false } });
    await running;
    fixture.detectChanges();
    expect(c.staged()).toEqual([BO]);
    expect(c.query()).toBe('Cy');
    expect(text()).toContain('Add 1 canvasser');
  });

  it('clears the search once the people it found are added', async () => {
    const c = fixture.componentInstance as any;
    c.query.set('Ann');
    await add(ANN);
    expect(c.staged()).toEqual([]);
    expect(c.query()).toBe('');
  });

  // P1:FE-6
  it('ignores the answer to an earlier search that arrives last', async () => {
    const SEARCH_PAUSE_MS = 300;
    let answerFirst: (result: { rows: unknown[] }) => void = () => undefined;
    const getAllWithAddress = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValue({ rows: [{ id: 'p2', first_name: 'Bo' }] });
    Object.assign(TestBed.inject(PersonsService), { getAllWithAddress });
    const c = fixture.componentInstance as any;
    const names = (): string[] => c.options().map((o: { name: string }) => o.name);
    vi.useFakeTimers();
    try {
      c.onQuery('an');
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      c.onQuery('bo');
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      expect(names()).toEqual(['Bo']);
      answerFirst({ rows: [{ id: 'p1', first_name: 'Ann' }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(names()).toEqual(['Bo']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a canvasser off the turf only after a confirmation, and says when that failed', async () => {
    const removeCanvasser = vi.fn().mockResolvedValue({});
    const getCanvassers = vi.fn().mockResolvedValue([{ person_id: 'p1', name: 'Ann', assigned_at: null }]);
    Object.assign(TestBed.inject(CanvassingService), { removeCanvasser, getCanvassers });
    const confirm = vi.mocked(TestBed.inject(ConfirmDialogService).confirm);
    await (fixture.componentInstance as any).loadRoster();
    const remove = async (): Promise<void> => {
      fixture.detectChanges();
      const page: HTMLElement = fixture.nativeElement;
      page.querySelector<HTMLButtonElement>('button[aria-label="Remove Ann from this turf"]')?.click();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    confirm.mockResolvedValue(false);
    await remove();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(removeCanvasser).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    removeCanvasser.mockRejectedValueOnce(new Error('The turf is retired.'));
    await remove();
    expect(alerts.showError).toHaveBeenCalledWith('The turf is retired.');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(text()).toContain('Ann');

    getCanvassers.mockResolvedValue([]);
    await remove();
    expect(removeCanvasser).toHaveBeenLastCalledWith({ turf_id: 't1', volunteer_person_id: 'p1' });
    expect(removeCanvasser).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain('Ann');
  });
});
