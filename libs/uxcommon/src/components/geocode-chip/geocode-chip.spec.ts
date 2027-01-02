import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { GeocodeChip, geocodeChipSpec } from './geocode-chip';

describe('geocodeChipSpec (binding §6 contract)', () => {
  it('maps success → Located', () => {
    expect(geocodeChipSpec('success')).toEqual({ label: 'Located', type: 'success' });
  });
  it('says so when the pin is only near the address, and leaves the other states alone', () => {
    expect(geocodeChipSpec('success', false, true)).toEqual({ label: 'Approximate location', type: 'info' });
    expect(geocodeChipSpec('pending', false, true).label).toBe('Locating…');
  });
  it('maps failed → Address problem', () => {
    expect(geocodeChipSpec('failed')).toEqual({ label: 'Address problem', type: 'warning' });
  });
  it('maps pending → Locating…', () => {
    expect(geocodeChipSpec('pending')).toEqual({ label: 'Locating…', type: 'info' });
  });
  it('says a waiting address is over the daily limit, and leaves the other states alone', () => {
    expect(geocodeChipSpec('pending', true)).toEqual({ label: 'Waiting: lookup limit', type: 'info' });
    expect(geocodeChipSpec('success', true).label).toBe('Located');
    expect(geocodeChipSpec('failed', true).label).toBe('Address problem');
  });
  it('maps null/undefined → Locating…', () => {
    expect(geocodeChipSpec(null)).toEqual({ label: 'Locating…', type: 'info' });
    expect(geocodeChipSpec(undefined)).toEqual({ label: 'Locating…', type: 'info' });
  });
  it('maps skipped → Not geocoded (plan-gated, neutral — distinct from failed)', () => {
    expect(geocodeChipSpec('skipped')).toEqual({ label: 'Not geocoded', type: 'neutral' });
  });
});

describe('GeocodeChip', () => {
  let fixture: ComponentFixture<GeocodeChip>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [GeocodeChip] }).compileComponents();
    fixture = TestBed.createComponent(GeocodeChip);
  });

  it('renders the Located label for success', () => {
    fixture.componentRef.setInput('status', 'success');
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.textContent.trim()).toBe('Located');
  });

  it('never hides the row — renders Locating… for a null status', () => {
    fixture.componentRef.setInput('status', null);
    fixture.detectChanges();
    const badge = fixture.debugElement.query(By.css('.badge'));
    expect(badge.nativeElement.textContent.trim()).toBe('Locating…');
  });
});
