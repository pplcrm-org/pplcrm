import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { SettingsService } from '../../experiences/settings/services/settings-service';
import { DateFormatService } from './date-format.service';

/**
 * An absolute instant, not a local wall clock: the service renders in the *workspace* zone
 * (America/Toronto by default), so `'2026-01-15T00:00:00'` would be Jan 15 in Toronto on a
 * Toronto machine but Jan 14 19:00 on a UTC runner. Noon UTC is midday Jan 15 in Toronto, far
 * enough from either midnight that the assertions hold whatever TZ the runner uses.
 */
const JAN_15 = '2026-01-15T12:00:00Z';

describe('DateFormatService', () => {
  let service: DateFormatService;
  let snapshot: ReturnType<typeof signal<Record<string, unknown>>>;

  beforeEach(() => {
    snapshot = signal<Record<string, unknown>>({});
    TestBed.configureTestingModule({
      providers: [DateFormatService, { provide: SettingsService, useValue: { snapshotSignal: snapshot } }],
    });
    service = TestBed.inject(DateFormatService);
  });

  it('falls back to the project default pattern when the setting is unset or blank', () => {
    expect(service.pattern()).toBe('MMMM d, yyyy');

    snapshot.set({ 'appearance.date_format': '   ' });
    expect(service.pattern()).toBe('MMMM d, yyyy');
  });

  it('reflects the tenant Appearance setting reactively', () => {
    snapshot.set({ 'appearance.date_format': 'yyyy-MM-dd' });

    expect(service.pattern()).toBe('yyyy-MM-dd');
    expect(service.format(JAN_15)).toBe('2026-01-15');
  });

  it('formats with the default pattern', () => {
    expect(service.format(JAN_15)).toBe('January 15, 2026');
    expect(service.format(new Date(JAN_15))).toBe('January 15, 2026');
  });

  it.each([
    ['MMMM d, yyyy', ['January 5, 2027', 'Jan 5, 2027', 'Jan 5', 'Jan 2027', 'Tuesday', 'Tue', '1:00 PM']],
    ['MM/dd/yyyy', ['01/05/2027', '01/05/2027', 'Jan 5', 'Jan 2027', 'Tuesday', 'Tue', '1:00 PM']],
    ['dd/MM/yyyy', ['05/01/2027', '05/01/2027', '5 Jan', 'Jan 2027', 'Tuesday', 'Tue', '1:00 PM']],
  ])('keeps the order of %s in every style', (pattern, shown) => {
    snapshot.set({ 'appearance.date_format': pattern });
    const styles = ['full', 'compact', 'short', 'month', 'weekday', 'shortWeekday', 'time'] as const;

    expect(styles.map((style) => service.format('2027-01-05T18:00:00Z', style))).toEqual(shown);
  });

  it.each(['America/Vancouver', 'UTC', 'Asia/Tokyo'])('shows a calendar day as that day in %s', (timeZone) => {
    snapshot.set({ 'appearance.date_format': 'dd/MM/yyyy', 'organization.timezone': timeZone });

    for (const stored of ['2025-03-09', '2025-03-09T00:00:00.000Z', new Date('2025-03-09T00:00:00Z')]) {
      expect(service.formatDay(stored)).toBe('09/03/2025');
      expect(service.formatDay(stored, 'short')).toBe('9 Mar');
    }
    expect(service.formatDay(null)).toBe('');
  });

  it('renders nothing for nullish or empty input so callers can place their own placeholder', () => {
    expect(service.format(null)).toBe('');
    expect(service.format(undefined)).toBe('');
    expect(service.format('')).toBe('');
  });

  it('echoes unparseable input as-is instead of throwing', () => {
    expect(service.format('not-a-date')).toBe('not-a-date');
  });

  it('survives an invalid pattern by echoing the raw value', () => {
    snapshot.set({ 'appearance.date_format': '💥 not a pattern %%%' });

    // formatDate throws on garbage patterns; the service must not propagate that.
    expect(() => service.format(JAN_15)).not.toThrow();
  });

  // S7:UI-6: lists and pages show the start of an event with this.
  it("shows a moment on the workspace's clock, with the zone named", () => {
    snapshot.set({ 'appearance.date_format': 'yyyy-MM-dd', 'organization.timezone': 'America/St_Johns' });
    expect(service.formatDateTime('2027-01-06T02:00:00Z')).toBe('2027-01-05, 10:30 PM NST');
    expect(service.formatDateTime('2027-07-06T02:00:00Z')).toBe('2027-07-05, 11:30 PM NDT');
    expect(service.formatDateTime(null)).toBe('');
    expect(service.formatDateTime('soon')).toBe('soon');
  });

  it('names the zone beside a time, with or without the date', () => {
    snapshot.set({ 'appearance.date_format': 'dd/MM/yyyy' });
    expect(service.formatDateTime('2027-01-05T18:00:00Z', 'compact')).toBe('05/01/2027, 1:00 PM EST');
    expect(service.formatDateTime('2027-01-05T18:00:00Z', 'short')).toBe('5 Jan, 1:00 PM EST');
    expect(service.formatTime('2027-01-05T18:00:00Z')).toBe('1:00 PM EST');
    expect(service.formatTime(null)).toBe('');
  });
});
