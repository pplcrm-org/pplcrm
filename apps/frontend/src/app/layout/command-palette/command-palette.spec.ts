import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompaniesService } from '../../experiences/companies/services/companies-service';
import { HouseholdsService } from '../../experiences/households/services/households-service';
import { ListsService } from '../../experiences/lists/services/lists-service';
import { PersonsService } from '../../experiences/persons/services/persons-service';
import { TasksService } from '../../experiences/tasks/services/tasks-service';
import { SearchService } from '../../services/api/search-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { CommandPaletteService } from '../../services/command-palette.service';
import { CommandPalette } from './command-palette';

// The test DOM has no modal dialogs.
beforeEach(() => stubDialogMethods());

describe('CommandPalette help results', () => {
  let fixture: ComponentFixture<CommandPalette>;
  let component: CommandPalette;

  beforeEach(async () => {
    const noRows = { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    await TestBed.configureTestingModule({
      imports: [CommandPalette],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: noRows },
        { provide: HouseholdsService, useValue: noRows },
        { provide: CompaniesService, useValue: noRows },
        { provide: TasksService, useValue: noRows },
        { provide: ListsService, useValue: noRows },
        { provide: SearchService, useValue: { doSearchImmediate: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CommandPalette);
    component = fixture.componentInstance;
    TestBed.inject(CommandPaletteService).toggle();
    fixture.detectChanges();
  });

  it(
    'loads the list of help articles when something is typed, and opens a match on the website',
    { timeout: 15_000 },
    async () => {
      expect(component['searchHelp']()).toBeUndefined();

      component['onInput']('newsletter');
      fixture.detectChanges();

      // Loading the list takes more than waitFor's default second when all test files run at once.
      await vi.waitFor(() => expect(component['results']().some((r) => r.kind === 'Help')).toBe(true), {
        timeout: 10_000,
      });

      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      component['results']()
        .find((r) => r.label === 'Create and send a newsletter')
        ?.run();
      expect(open).toHaveBeenCalledExactlyOnceWith('https://pplcrm.com/docs/newsletters', '_blank', 'noopener');
      open.mockRestore();
    },
  );
});

// F4:SHR-6
describe('CommandPalette results that arrive late', () => {
  const SMITH = [{ id: '9', first_name: 'Ann', last_name: 'Smith', email: null }];
  const SEARCH_PAUSE_MS = 180;
  let fixture: ComponentFixture<CommandPalette>;
  let input: HTMLInputElement;
  let answers: Array<(rows: unknown[]) => Promise<void>>;
  let opened: string[];
  let companies: unknown[];
  const other = { getAll: () => Promise.resolve({ rows: [], count: 0 }) };

  beforeEach(() => {
    companies = [];
    vi.useFakeTimers();
    answers = [];
    opened = [];
    const getAll = () =>
      new Promise((resolve) =>
        answers.push(async (rows) => {
          resolve({ rows, count: rows.length });
          await vi.advanceTimersByTimeAsync(0);
          fixture.detectChanges();
        }),
      );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: { getAll } },
        { provide: HouseholdsService, useValue: other },
        { provide: CompaniesService, useValue: { getAll: () => Promise.resolve({ rows: companies, count: 0 }) } },
        { provide: TasksService, useValue: other },
        { provide: ListsService, useValue: other },
        { provide: SearchService, useValue: { doSearchImmediate: vi.fn() } },
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation((url) => {
      opened.push(String(url));
      return Promise.resolve(true);
    });
    fixture = TestBed.createComponent(CommandPalette);
    TestBed.inject(CommandPaletteService).open();
    fixture.detectChanges();
    input = fixture.nativeElement.querySelector('input');
  });

  afterEach(() => vi.useRealTimers());

  async function type(text: string): Promise<void> {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
    fixture.detectChanges();
  }

  function press(key: string): void {
    input.dispatchEvent(new KeyboardEvent('keydown', { key }));
    fixture.detectChanges();
  }

  const rows = (): HTMLElement[] => [...fixture.nativeElement.querySelectorAll('li[role=option]')];
  const rowWith = (text: string) => rows().find((row) => row.textContent?.includes(text));
  const highlighted = () =>
    rows()
      .filter((row) => row.classList.contains('bg-base-200'))
      .map((row) => row.querySelector('span span')?.textContent?.trim());

  it('lists the people of the current query (control)', async () => {
    await type('smith');
    await answers[0]?.(SMITH);
    expect(rowWith('Ann Smith')).toBeDefined();
  });

  it.each(['q', ''])('lists no people for "%s" when the answer for a longer query arrives late', async (query) => {
    await type('smith');
    await type(query);
    await answers[0]?.(SMITH);
    expect(rowWith('Ann Smith')).toBeUndefined();
  });

  it('keeps the row chosen with the arrow keys when people appear above it, and Enter opens that row', async () => {
    await type('zzzz');
    press('ArrowDown');
    expect(highlighted()).toEqual(['Filter People by "zzzz"']);
    await answers[0]?.(SMITH);
    expect(rowWith('Ann Smith')).toBeDefined();
    expect(highlighted()).toEqual(['Filter People by "zzzz"']);

    press('Enter');
    expect(opened).toEqual(['/people']);
  });

  it('keeps the row under the mouse when people appear above it', async () => {
    await type('zzzz');
    rowWith('Filter People')?.dispatchEvent(new MouseEvent('mousemove'));
    await answers[0]?.(SMITH);
    expect(highlighted()).toEqual(['Filter People by "zzzz"']);
  });

  it('highlights and opens the first result when no row was chosen', async () => {
    await type('zzzz');
    await answers[0]?.(SMITH);
    expect(highlighted()).toEqual(['Ann Smith']);
    press('Enter');
    expect(opened).toEqual(['/people/9']);
  });

  // UX-38
  it('opens a company by its name, the exact name before longer ones', async () => {
    companies = [
      { id: '1', name: 'Acme Roofing' },
      { id: '2', name: 'Acme' },
    ];
    await type('acme');
    expect(highlighted()).toEqual(['Acme']);
    press('Enter');
    expect(opened).toEqual(['/companies/2']);
  });

  it('tells two people with the same name apart by phone and address', async () => {
    await type('smith');
    await answers[0]?.([
      { id: '1', first_name: 'Ann', last_name: 'Smith', mobile: '555-0101' },
      { id: '2', first_name: 'Ann', last_name: 'Smith', street_num: '214', street1: 'Alder St', city: 'Guelph' },
    ]);
    expect(rowWith('555-0101')).toBeDefined();
    expect(rowWith('214 Alder St, Guelph')).toBeDefined();
  });

  it('starts at the first result again after the query changes', async () => {
    await type('zzzz');
    press('ArrowDown');
    await type('zzzzz');
    await answers[1]?.(SMITH);
    expect(highlighted()).toEqual(['Ann Smith']);
  });

  it('moves one row at a time through every row, and from the last to the first', () => {
    const seen = rows().map(() => {
      const [row] = highlighted();
      press('ArrowDown');
      return row;
    });
    expect(seen).toEqual(rows().map((row) => row.querySelector('span span')?.textContent?.trim()));
    expect(highlighted()).toEqual([seen[0]]);
    press('ArrowUp');
    expect(highlighted()).toEqual([seen.at(-1)]);
  });

  // UX-21
  it('keeps the focus in the search box and names the highlighted row there', async () => {
    document.body.appendChild(fixture.nativeElement);
    expect(fixture.nativeElement.querySelector('dialog').open).toBe(true);
    await type('smith');
    await answers[0]?.(SMITH);
    const named = () => fixture.nativeElement.querySelector(`#${input.getAttribute('aria-activedescendant')}`);
    expect(named()?.getAttribute('aria-selected')).toBe('true');
    expect(named()).toBe(rows()[0]);
    press('ArrowDown');
    expect(named()).toBe(rows()[1]);
    expect(input.getAttribute('aria-controls')).toBe(rows()[0]?.parentElement?.id);
  });

  it('returns the focus to the page when it is closed', () => {
    const opener = document.createElement('button');
    document.body.append(fixture.nativeElement, opener);
    const palette = TestBed.inject(CommandPaletteService);
    palette.close();
    fixture.detectChanges();
    opener.focus();
    palette.open();
    fixture.detectChanges();
    expect(document.activeElement?.getAttribute('role')).toBe('combobox');
    palette.close();
    fixture.detectChanges();
    expect(document.activeElement).toBe(opener);
  });
});
