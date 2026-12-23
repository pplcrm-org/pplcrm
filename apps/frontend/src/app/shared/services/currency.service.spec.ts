import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceCurrencyService } from './currency.service';

describe('WorkspaceCurrencyService', () => {
  const snapshotSignal = signal<Record<string, unknown>>({});
  let money: WorkspaceCurrencyService;

  beforeEach(() => {
    snapshotSignal.set({});
    TestBed.configureTestingModule({ providers: [{ provide: SettingsService, useValue: { snapshotSignal } }] });
    money = TestBed.inject(WorkspaceCurrencyService);
  });

  it('uses CAD until the workspace setting is known, then the setting', () => {
    expect(money.format(5000)).toBe('CA$50.00');
    snapshotSignal.set({ 'organization.currency': 'GBP' });
    expect(money.currency()).toBe('GBP');
    expect(money.format(5000)).toBe('£50.00');
    expect(money.formatUnits(50)).toBe('£50.00');
  });

  it('formats a stored amount in the currency stored with it', () => {
    snapshotSignal.set({ 'organization.currency': 'GBP' });
    expect(money.format(5000, 'EUR')).toBe('€50.00');
    expect(money.format(5000, null)).toBe('£50.00');
  });

  it('adds up amounts per currency, never across currencies', () => {
    snapshotSignal.set({ 'organization.currency': 'GBP' });
    const amounts = [
      { currency: 'CAD', cents: 1000 },
      { currency: 'EUR', cents: 0 },
      { currency: 'USD', cents: 300 },
      { currency: 'CAD', cents: 500 },
    ];
    expect(money.formatTotals(amounts)).toBe('CA$15.00 + $3.00');
    expect(money.formatTotals([])).toBe('£0.00');
    expect(money.formatTotals([{ currency: 'EUR', cents: 0 }])).toBe('€0.00');
  });
});
