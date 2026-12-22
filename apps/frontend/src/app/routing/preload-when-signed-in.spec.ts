import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../auth/auth-service';
import { PreloadWhenSignedIn } from './preload-when-signed-in';

describe('PreloadWhenSignedIn', () => {
  let user: { id: string } | null;
  let strategy: PreloadWhenSignedIn;

  beforeEach(() => {
    user = null;
    TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: { getUser: () => user } }] });
    strategy = TestBed.inject(PreloadWhenSignedIn);
  });

  it('downloads nothing for a visitor, and everything once signed in', () => {
    const load = vi.fn(() => of('chunk'));
    strategy.preload({}, load).subscribe();
    expect(load).not.toHaveBeenCalled();

    user = { id: 'u1' };
    strategy.preload({}, load).subscribe();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('leaves out a route marked skipPreload', () => {
    user = { id: 'u1' };
    const load = vi.fn(() => of('chunk'));
    strategy.preload({ data: { skipPreload: true } }, load).subscribe();
    expect(load).not.toHaveBeenCalled();
  });

  it('swallows a failed background download', () => {
    user = { id: 'u1' };
    const error = vi.fn();
    strategy.preload({}, () => throwError(() => new Error('offline'))).subscribe({ error });
    expect(error).not.toHaveBeenCalled();
  });
});
