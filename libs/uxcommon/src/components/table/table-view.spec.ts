import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { Table } from './table';
import { SortHeader, TableFilter, TableNoMatch } from './table-controls';
import { createTableView } from './table-view';

interface Gift {
  amount: number | null;
  date: Date | null;
  name: string | null;
}

const gift = (name: string | null, amount: number | null = null, date: string | null = null): Gift => ({
  name,
  amount,
  date: date ? new Date(date) : null,
});

function viewOf(gifts: Gift[]) {
  const rows = signal(gifts);
  const view = createTableView({
    rows,
    search: (g) => [g.name],
    sort: { name: (g) => g.name, amount: (g) => g.amount, date: (g) => g.date },
  });
  return { rows, view, names: () => view.rows().map((g) => g.name) };
}

describe('createTableView', () => {
  it('filters without regard to case, accents or extra spaces, and counts what is left', () => {
    const { view, names } = viewOf([gift('José  Diaz'), gift('Ann Lee'), gift(null)]);
    expect(view.filtering()).toBe(false);

    view.setTyped('  jose diaz ');
    expect(names()).toEqual(['José  Diaz']);
    expect([view.filtering(), view.shown(), view.total()]).toEqual([true, 1, 3]);

    view.setTyped('   ');
    expect(view.filtering()).toBe(false);
    expect(names()).toHaveLength(3);
  });

  it('sorts text without regard to case, with empty text last in both directions', () => {
    const { view, names } = viewOf([gift(' '), gift('bob'), gift(null), gift('Cara'), gift('Al')]);
    view.toggleSort('name');
    expect(names()).toEqual(['Al', 'bob', 'Cara', ' ', null]);
    view.toggleSort('name');
    expect(names()).toEqual(['Cara', 'bob', 'Al', ' ', null]);
  });

  it('sorts numbers by value, with zero as a number and missing ones last in both directions', () => {
    const { view, names } = viewOf([gift('none'), gift('nine', 9), gift('hundred', 100), gift('zero', 0)]);
    view.toggleSort('amount');
    expect(names()).toEqual(['zero', 'nine', 'hundred', 'none']);
    view.toggleSort('amount');
    expect(names()).toEqual(['hundred', 'nine', 'zero', 'none']);
  });

  it('sorts dates by time, with missing and invalid ones last in both directions', () => {
    const { view, names } = viewOf([
      gift('none'),
      gift('bad', null, 'not a date'),
      gift('later', null, '2026-10-01'),
      gift('earlier', null, '2026-09-01'),
    ]);
    view.toggleSort('date');
    expect(names()).toEqual(['earlier', 'later', 'none', 'bad']);
    view.toggleSort('date');
    expect(names()).toEqual(['later', 'earlier', 'none', 'bad']);
  });

  it('goes from ascending to descending to the original order, and starts again on another column', () => {
    const { view, names } = viewOf([gift('b', 1), gift('a', 2)]);
    const steps = [0, 1, 2].map(() => {
      view.toggleSort('name');
      return [view.ariaSort('name'), names().join('')];
    });
    expect(steps).toEqual([
      ['ascending', 'ab'],
      ['descending', 'ba'],
      ['none', 'ba'],
    ]);

    view.toggleSort('name');
    view.toggleSort('amount');
    expect([view.ariaSort('name'), view.ariaSort('amount')]).toEqual(['none', 'ascending']);
  });

  it('keeps the filter and the sort order when the rows are loaded again', () => {
    const { rows, view, names } = viewOf([gift('Bo Ray'), gift('Al Ray'), gift('Cy Fox')]);
    view.setTyped('ray');
    view.toggleSort('name');
    rows.set([gift('Di Ray'), gift('Al Ray'), gift('Cy Fox')]);
    expect(names()).toEqual(['Al Ray', 'Di Ray']);
  });
});

@Component({
  imports: [Table, SortHeader, TableFilter, TableNoMatch],
  template: `
    <pc-table-filter noun="gifts" [view]="view" />
    <pc-table [columns]="1">
      <ng-container pcTableHead><th pcSortHeader="name" [view]="view">Donor</th></ng-container>
      @for (row of view.rows(); track row.name) {
        <tr>
          <td>{{ row.name }}</td>
        </tr>
      } @empty {
        <tr>
          <td><pc-table-no-match noun="gifts" [view]="view" /></td>
        </tr>
      }
    </pc-table>
  `,
})
class Host {
  protected readonly view = viewOf([gift('Bo'), gift('Al')]).view;
}

describe('table controls', () => {
  it('sorts from the heading button, says how many rows match, and clears a filter that matches none', () => {
    const fixture = TestBed.createComponent(Host);
    const page = fixture.nativeElement as HTMLElement;
    document.body.append(page);
    fixture.detectChanges();
    const cells = () => [...page.querySelectorAll('td')].map((cell) => cell.textContent?.trim());
    const status = () => page.querySelector('[role="status"]')?.textContent?.trim();
    const box = page.querySelector<HTMLInputElement>('input[aria-label="Filter gifts"]');
    const type = (text: string) => {
      if (!box) throw new Error('expected a filter box');
      box.value = text;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    expect(page.querySelector('th')?.getAttribute('aria-sort')).toBe('none');
    page.querySelector<HTMLButtonElement>('th button')?.click();
    fixture.detectChanges();
    expect(page.querySelector('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(cells()).toEqual(['Al', 'Bo']);
    expect(status()).toBe('');

    type('bo');
    expect(cells()).toEqual(['Bo']);
    expect(status()).toBe('1 of 2 shown');

    type('zed');
    expect(page.textContent).toContain('No gifts match “zed”');
    expect(status()).toBe('0 of 2 shown');
    page.querySelector<HTMLButtonElement>('td button')?.click();
    fixture.detectChanges();
    expect(cells()).toEqual(['Al', 'Bo']);
    expect(box?.value).toBe('');
    expect(document.activeElement).toBe(box);
    page.remove();
  });
});
