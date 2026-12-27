import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { SegmentedChoice, type SegmentedOption } from './segmented-choice';

@Component({
  imports: [SegmentedChoice],
  template: `
    <pc-segmented-choice label="Doors per turf" [options]="options" [(value)]="doors" [disabled]="saving()" />
    <pc-segmented-choice label="Again" [options]="options" [value]="30" />
  `,
})
class Host {
  public readonly options: SegmentedOption<number>[] = [
    { id: 30, label: '30' },
    { id: 40, label: '40', count: 7 },
    { id: 50, label: '50' },
  ];
  public readonly doors = signal(40);
  public readonly saving = signal(false);
}

describe('SegmentedChoice', () => {
  let fixture: ComponentFixture<Host>;
  const groups = (): HTMLElement[] => [...fixture.nativeElement.querySelectorAll('[role="radiogroup"]')];
  const radios = (group = 0): HTMLInputElement[] => [...(groups()[group]?.querySelectorAll('input') ?? [])];
  const checked = (group = 0): (string | undefined)[] =>
    radios(group)
      .filter((r) => r.checked)
      .map((r) => r.value);

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  it('is a named group of radio buttons with the current one checked', () => {
    expect(groups()[0]?.getAttribute('aria-label')).toBe('Doors per turf');
    expect(radios().map((r) => r.type)).toEqual(['radio', 'radio', 'radio']);
    expect(checked()).toEqual(['40']);
    expect(radios()[1]?.labels?.[0]?.textContent?.replace(/\s+/g, ' ').trim()).toBe('40 7');
  });

  it('gives back the option itself, not its text', () => {
    radios()[2]?.click();
    expect(fixture.componentInstance.doors()).toBe(50);
  });

  it('follows a value that the page sets', () => {
    fixture.componentInstance.doors.set(30);
    fixture.detectChanges();
    expect(checked()).toEqual(['30']);
  });

  it('does not share its choice with another group on the page', () => {
    radios(1)[2]?.click();
    fixture.detectChanges();
    expect(checked(0)).toEqual(['40']);
    expect(checked(1)).toEqual(['50']);
  });

  it('cannot be changed while it is disabled', () => {
    fixture.componentInstance.saving.set(true);
    fixture.detectChanges();
    radios()[0]?.click();
    expect(fixture.componentInstance.doors()).toBe(40);
  });
});
