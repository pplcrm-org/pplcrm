import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionTurfPayload } from '@common/companion';
import { AlertService, type AlertMessage } from '@uxcommon/components/alerts/alert-service';

import { CanvassList } from './canvass-list';
import { CanvassStore, UNDO_MS } from './canvass-store';

/** What a volunteer can do right after one tap on a row of the walk list, and on a finished street. */

function door(id: string, street: string, over: Partial<CompanionHousehold> = {}): CompanionHousehold {
  return {
    id,
    walk_order: Number(id),
    address: `${id} ${street}`,
    street,
    street_num: id,
    apt: null,
    lat: null,
    lng: null,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people: [],
    ...over,
  };
}

const VISITED: Partial<CompanionHousehold> = { door_outcome: 'refused' };

function turf(households: CompanionHousehold[]): CompanionTurfPayload {
  return {
    campaign_name: 'Vote Rivera',
    turf_id: '4',
    turf_name: 'Turf 4',
    canvasser_name: 'Jordan Rivera',
    script: '',
    issues: [],
    expires_at: null,
    households,
    segment_claims: [],
  };
}

interface SentOp {
  op_id: string;
  type: string;
}

describe('door results on the walk list', () => {
  let fixture: ComponentFixture<CanvassList>;
  let store: CanvassStore;
  let alerts: AlertService;
  let sent: SentOp[];
  let households: CompanionHousehold[];

  beforeEach(() => {
    localStorage.clear();
    sent = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        let body: unknown = { ok: true };
        if (init?.method !== 'POST') body = turf(households);
        else if (String(url).endsWith('/results')) {
          const { ops } = JSON.parse(String(init.body)) as { ops: SentOp[] };
          sent.push(...ops);
          body = { acks: ops.map((op) => ({ op_id: op.op_id, status: 'applied' })) };
        }
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
      }),
    );
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 50; i++) await Promise.resolve();
    fixture.detectChanges();
    TestBed.tick();
  }

  async function open(doors: CompanionHousehold[]): Promise<void> {
    households = doors;
    TestBed.configureTestingModule({ imports: [CanvassList], providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
    alerts = TestBed.inject(AlertService);
    await store.load('tok');
    fixture = TestBed.createComponent(CanvassList);
    await settle();
  }

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  function button(label: string): HTMLButtonElement | undefined {
    const all = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    return all.find((b) => b.textContent?.replace(/\s+/g, ' ').trim().startsWith(label));
  }

  async function press(label: string): Promise<void> {
    const found = button(label);
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
    await settle();
  }

  /** Pick an option of a pc-segmented-choice. */
  async function pick(label: string): Promise<void> {
    const all = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[role="radiogroup"] label')];
    const found = all.find((option) => option.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`No option "${label}"`);
    found.click();
    await settle();
  }

  /** Unfold the row and tap one of its quick results. */
  async function quickResult(address: string, label: string): Promise<void> {
    await press(rowStart(address));
    await press(label);
  }

  /** A row's text starts with its number in the walking order. */
  function rowStart(address: string): string {
    const row = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button[aria-expanded]')].find((b) =>
      b.textContent?.includes(address),
    );
    return row?.textContent?.replace(/\s+/g, ' ').trim() ?? address;
  }

  const messages = (): AlertMessage[] => alerts.getAlerts().filter((a) => a.visible());

  async function pressUndo(message = messages()[0]): Promise<void> {
    if (!message?.action) throw new Error('No Undo');
    expect(message.action.label).toBe('Undo');
    alerts.runAction(message.id);
    await settle();
  }

  describe('Undo in the confirmation', () => {
    beforeEach(() => open([door('10', 'Alder St'), door('12', 'Alder St')]));

    it('takes back a wrong "Nobody home" after it was sent', async () => {
      await quickResult('10 Alder St', 'Nobody home');
      expect(messages()[0]?.text).toBe('Marked “Nobody home”');
      expect(store.queue()).toHaveLength(0);
      expect(store.householdById('10')?.door_outcome).toBe('no_answer');

      await pressUndo();

      expect(sent.map((op) => op.type)).toEqual(['door_outcome', 'clear_outcome']);
      expect(store.myDoorCount()).toBe(0);
      expect(store.householdById('10')?.door_outcome).toBeNull();
    });

    it('takes back a result with no signal, and never sends it', async () => {
      store.online.set(false);
      await quickResult('10 Alder St', 'Nobody home');

      await pressUndo();

      expect(store.queue()).toHaveLength(0);
      expect(store.householdById('10')?.door_outcome).toBeNull();
      store.online.set(true);
      await store.flush();
      expect(sent).toEqual([]);
    });

    it('takes back a support answer, which is never sent', async () => {
      await quickResult('10 Alder St', 'Supporter');
      expect(store.householdById('10')?.hh_survey?.support).toBe('supporter');

      await pressUndo();

      expect(store.householdById('10')?.hh_survey).toBeNull();
      expect(store.myDoorCount()).toBe(0);
      await store.flush(true);
      expect(sent).toEqual([]);
    });

    it('goes when the support answer is sent', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await quickResult('10 Alder St', 'Supporter');
        expect(sent).toEqual([]);

        await vi.advanceTimersByTimeAsync(UNDO_MS);
        await settle();

        expect(sent.map((op) => op.type)).toEqual(['survey']);
        expect(messages().filter((m) => m.action)).toEqual([]);
        expect(store.householdById('10')?.hh_survey).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('sends a support answer at once when the next result is recorded', async () => {
      await quickResult('10 Alder St', 'Supporter');
      await quickResult('12 Alder St', 'Nobody home');
      expect(sent.map((op) => op.type)).toEqual(['survey', 'door_outcome']);
    });

    it('sends a support answer when the phone is put away', async () => {
      await quickResult('10 Alder St', 'Supporter');
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      visibility.mockRestore();
      expect(sent.map((op) => op.type)).toEqual(['survey']);
    });

    it('is only offered for the newest result', async () => {
      await quickResult('10 Alder St', 'Nobody home');
      const first = messages()[0];
      await quickResult('12 Alder St', 'Nobody home');
      expect(messages()).toHaveLength(1);
      expect(messages()[0]?.id).not.toBe(first?.id);

      await pressUndo();

      expect(store.householdById('10')?.door_outcome).toBe('no_answer');
      expect(store.householdById('12')?.door_outcome).toBeNull();
    });

    it('goes when another result is recorded without a confirmation of its own', async () => {
      await quickResult('10 Alder St', 'Nobody home');
      store.doorOutcome('12', 'refused');
      await settle();
      expect(messages()).toEqual([]);
    });
  });

  describe('a finished street', () => {
    it('offers the next street with doors left once its last door is recorded', async () => {
      await open([
        door('10', 'Alder St'),
        door('20', 'Birch St', VISITED),
        door('30', 'Cedar St'),
        door('32', 'Cedar St'),
        door('34', 'Cedar St', VISITED),
      ]);
      expect(button('Go to')).toBeUndefined();

      await quickResult('10 Alder St', 'Nobody home');
      await press('Go to Cedar St (2 left)');

      expect(store.activeSegment()?.street).toBe('Cedar St');
      expect(text()).toContain('30 Cedar St');
    });

    it('starts over from the first street after the last one', async () => {
      await open([door('10', 'Alder St'), door('20', 'Birch St', VISITED), door('30', 'Cedar St', VISITED)]);
      store.chooseSegment(store.segments()[2]?.key ?? null);
      await settle();
      expect(button('Go to Alder St (1 left)')).toBeDefined();
    });

    it('keeps "Show every door here" beside it under Remaining', async () => {
      await open([door('10', 'Alder St'), door('20', 'Birch St')]);
      await pick('Remaining');
      await quickResult('10 Alder St', 'Nobody home');
      expect(button('Go to Birch St (1 left)')).toBeDefined();
      await press('Show every door here');
      expect(text()).toContain('10 Alder St');
    });

    it('says so, with no button, when no street has doors left', async () => {
      await open([door('10', 'Alder St', VISITED), door('20', 'Birch St', VISITED)]);
      expect(text()).toContain('No street in this turf has doors left.');
      expect(button('Go to')).toBeUndefined();
    });
  });
});
