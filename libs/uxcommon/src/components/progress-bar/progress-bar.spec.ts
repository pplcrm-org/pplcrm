import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { ProgressBar } from './progress-bar';

function bar(inputs: { value: number; max: number; limit?: boolean; valueText?: string }): HTMLProgressElement {
  const fixture = TestBed.createComponent(ProgressBar);
  fixture.componentRef.setInput('label', 'Doors attempted');
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  return fixture.nativeElement.querySelector('progress');
}

describe('ProgressBar', () => {
  it('says what it counts and how far it is', () => {
    const el = bar({ value: 12, max: 40, valueText: '12 of 40 doors' });
    expect(el.value).toBe(12);
    expect(el.max).toBe(40);
    expect(el.getAttribute('aria-label')).toBe('Doors attempted');
    expect(el.getAttribute('aria-valuetext')).toBe('12 of 40 doors');
  });

  it('stays empty when the total is zero, and full when the count is over the total', () => {
    expect(bar({ value: 0, max: 0 }).position).toBe(0);
    expect(bar({ value: 50, max: 40 }).value).toBe(40);
  });

  it('warns near a limit only when the total is a limit', () => {
    expect(bar({ value: 40, max: 40 }).className).toContain('progress-primary');
    expect(bar({ value: 36, max: 40, limit: true }).className).toContain('progress-warning');
    expect(bar({ value: 41, max: 40, limit: true }).className).toContain('progress-error');
    expect(bar({ value: 10, max: 40, limit: true }).className).toContain('progress-primary');
  });
});
