import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryBuilderGroupNode } from '@common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { QueryBuilderComponent, type QueryBuilderField } from './query-builder';

const FIELDS: QueryBuilderField[] = [
  {
    name: 'city',
    label: 'City',
    inputType: 'text',
    operators: [
      { value: 'eq', label: 'is' },
      { value: 'isEmpty', label: 'is empty' },
    ],
  },
  { name: 'age', label: 'Age', inputType: 'number', operators: [{ value: 'gt', label: 'is over' }] },
  {
    name: 'name',
    label: 'Name',
    inputType: 'text',
    operators: [{ value: 'eq', label: 'is' }],
    retiredOperators: [{ value: 'gte', label: 'is at least' }],
  },
];

/** The rules decide who is on a list and who gets an email, so the tests compare the whole definition. */
describe('QueryBuilderComponent', () => {
  const changed = vi.fn();
  let fixture: ComponentFixture<QueryBuilderComponent>;
  let group: QueryBuilderGroupNode;

  const rule = (id: string, value: string) => ({ kind: 'rule' as const, id, field: 'city', op: 'eq', value });

  beforeEach(() => {
    changed.mockReset();
    group = {
      kind: 'group',
      id: 'top',
      conjunction: 'AND',
      rules: [
        rule('r1', 'Ottawa'),
        { kind: 'group', id: 'inner', conjunction: 'AND', rules: [rule('r2', 'Hull'), rule('r3', 'Kanata')] },
        rule('r4', 'Nepean'),
      ],
    };
    TestBed.configureTestingModule({ imports: [QueryBuilderComponent] });
    fixture = TestBed.createComponent(QueryBuilderComponent);
    fixture.componentRef.setInput('group', group);
    fixture.componentRef.setInput('fields', FIELDS);
    fixture.componentInstance.changed.subscribe(changed);
    fixture.detectChanges();
  });

  const all = <T extends HTMLElement>(selector: string): T[] =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<T>(selector));
  const press = (label: string, index = 0): void => {
    all('button')
      .filter((button) => button.title === label || button.textContent?.includes(label))
      [index]?.click();
  };
  const choose = (label: string, index: number, value: string): void => {
    const select = all<HTMLSelectElement>(`select[aria-label="${label}"]`)[index];
    if (!select) throw new Error(`no "${label}" at ${index}`);
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };

  it.each([
    ['a condition', 'Remove condition', 0, ['inner', 'r4'], ['r2', 'r3']],
    ['a condition inside a group', 'Remove condition', 2, ['r1', 'inner', 'r4'], ['r2']],
    ['a group', 'Remove group', 0, ['r1', 'r4'], ['r2', 'r3']],
  ])('removes %s, no other one, and tells the page once', (_what, label, index, outer, innerIds) => {
    const inner = group.rules[1] as QueryBuilderGroupNode;
    press(label, index);
    expect(group.rules.map((node) => node.id)).toEqual(outer);
    expect(inner.rules.map((node) => node.id)).toEqual(innerIds);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('starts a changed condition over: another field has another comparison, and no old value', () => {
    choose('Field', 3, 'age');
    expect(group.rules[2]).toEqual({ kind: 'rule', id: 'r4', field: 'age', op: 'gt', value: '' });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('keeps no value for a condition that takes none', () => {
    choose('Condition', 0, 'isEmpty');
    expect(group.rules[0]).toEqual({ kind: 'rule', id: 'r1', field: 'city', op: 'isEmpty', value: undefined });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  describe('a comparison that is no longer offered', () => {
    const comparisons = (index: number): string[] =>
      Array.from(all<HTMLSelectElement>('select[aria-label="Condition"]')[index]?.options ?? []).map(
        (option) => option.value,
      );

    beforeEach(() => {
      group.rules = [
        { kind: 'rule', id: 'old', field: 'name', op: 'gte', value: 'Price' },
        { kind: 'rule', id: 'new', field: 'name', op: 'eq', value: 'Price' },
      ];
      fixture.componentRef.setInput('group', { ...group });
      fixture.detectChanges();
    });

    it('is shown, selected, for the stored condition that uses it, and for no other condition', () => {
      expect(comparisons(0)).toEqual(['eq', 'gte']);
      expect(all<HTMLSelectElement>('select[aria-label="Condition"]')[0]?.value).toBe('gte');
      expect(comparisons(1)).toEqual(['eq']);
      expect(group.rules[0]).toMatchObject({ op: 'gte', value: 'Price' });
      expect(changed).not.toHaveBeenCalled();
    });

    it('is named in the summary by its label', () => {
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Name is at least “Price”');
    });

    it('is gone once the condition uses another comparison', () => {
      choose('Condition', 0, 'eq');
      fixture.detectChanges();
      expect(group.rules[0]).toMatchObject({ op: 'eq', value: 'Price' });
      expect(comparisons(0)).toEqual(['eq']);
    });

    it('is not chosen for a condition that is changed to its field', () => {
      choose('Field', 1, 'city');
      choose('Field', 1, 'name');
      fixture.detectChanges();
      expect(group.rules[1]).toMatchObject({ field: 'name', op: 'eq' });
      expect(comparisons(1)).toEqual(['eq']);
    });
  });

  it('joins with OR only the group where that is chosen', () => {
    const any = [...(fixture.nativeElement as HTMLElement).querySelectorAll('label')].filter((l) =>
      l.textContent?.includes('Any of these'),
    );
    any[1]?.click();
    expect(group.conjunction).toBe('AND');
    expect((group.rules[1] as QueryBuilderGroupNode).conjunction).toBe('OR');
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
