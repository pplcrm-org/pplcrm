import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeoPosition } from './geo-position';

const PERMISSION_DENIED = 1;
const TIMEOUT = 3;

describe('GeoPosition', () => {
  let original: PropertyDescriptor | undefined;
  let watchPosition: ReturnType<typeof vi.fn>;
  let clearWatch: ReturnType<typeof vi.fn>;
  let geo: GeoPosition;

  const succeed = (): void =>
    watchPosition.mock.calls.at(-1)?.[0]({ coords: { latitude: 43.7, longitude: -79.4, accuracy: 10 }, timestamp: 0 });
  const fail = (code: number): void => watchPosition.mock.calls.at(-1)?.[1]({ code });

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
    let nextId = 1;
    watchPosition = vi.fn(() => nextId++);
    clearWatch = vi.fn();
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { watchPosition, clearWatch } });
    geo = TestBed.inject(GeoPosition);
    geo.request();
  });

  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'geolocation', original);
    else Reflect.deleteProperty(navigator, 'geolocation');
  });

  it('keeps watching after a timeout and recovers on the next fix', () => {
    fail(TIMEOUT);
    expect(geo.state()).toBe('denied');
    expect(geo.coords()).toBeNull();
    expect(clearWatch).not.toHaveBeenCalled();

    succeed();
    expect(geo.state()).toBe('ready');
    expect(geo.coords()).toEqual({ lat: 43.7, lng: -79.4 });
  });

  it('stops watching when the volunteer refuses', () => {
    fail(PERMISSION_DENIED);
    expect(geo.state()).toBe('denied');
    expect(clearWatch).toHaveBeenCalledWith(1);
  });

  it('asking again after a timeout replaces the running watch instead of adding a second', () => {
    fail(TIMEOUT);
    geo.request();
    expect(clearWatch).toHaveBeenCalledWith(1);
    expect(watchPosition).toHaveBeenCalledTimes(2);
  });
});
