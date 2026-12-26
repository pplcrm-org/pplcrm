import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { CanvassHousehold } from './canvass-household';
import { CanvassStore } from './canvass-store';
import { GotvHousehold } from './gotv-household';

/** A resident who asked not to be contacted stays on the door screen, and nothing can be recorded for them. */
describe('door screen with a do-not-contact resident', () => {
  function open(screen: Type<unknown>, door: { dnc: boolean } = { dnc: false }): HTMLElement {
    const resident = { support: null, voting_status: null, deceased: false, senior: null, result: null, survey: null };
    const household = {
      id: '10',
      address: '10 Alder St',
      ...door,
      yard_sign: null,
      door_outcome: null,
      hh_survey: null,
      last_knock: null,
      people: [
        { id: '20', name: 'Pat Open', dnc: false, ...resident },
        { id: '21', name: 'Robin Barred', dnc: true, ...resident },
      ],
    };
    TestBed.configureTestingModule({
      imports: [screen],
      providers: [
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: CanvassStore,
          useValue: {
            view: signal({ kind: 'household', household_id: '10' }),
            payload: signal({ script: '', issues: [], canvasser_name: 'Sam' }),
            walkEntries: signal([]),
            householdById: () => household,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(screen);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const usable = (root: HTMLElement): string[] =>
    [...root.querySelectorAll('button')].filter((b) => !b.disabled).map((b) => b.textContent?.trim() ?? '');

  it('opens no survey for them, and still does for the others at the door', () => {
    const names = usable(open(CanvassHousehold)).join(' ');
    expect(names).toContain('Pat Open');
    expect(names).not.toContain('Robin Barred');
  });

  it('offers "Reminded" once at a get-out-the-vote door where two people live', () => {
    expect(usable(open(GotvHousehold)).filter((text) => text === 'Reminded')).toHaveLength(1);
  });

  it.each([CanvassHousehold, GotvHousehold])(
    'records nothing at all when the whole door is do-not-contact',
    (screen) => {
      const recording = /Pat Open|Reminded|Already voted|Nobody home|Moved out|survey|Add someone/;
      expect(usable(open(screen, { dnc: true })).filter((text) => recording.test(text))).toEqual([]);
      TestBed.resetTestingModule();
      expect(usable(open(screen)).filter((text) => recording.test(text)).length).toBeGreaterThan(2);
    },
  );
});
