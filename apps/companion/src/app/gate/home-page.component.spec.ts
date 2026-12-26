import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanionSessionService } from './companion-api';
import { HomePage } from './home-page';

const CODE = '4VGXXSBN';

describe('HomePage', () => {
  const getAccess = vi.fn();
  const navigate = vi.fn();
  const sessionToken = vi.fn<() => string | null>();
  let fixture: ComponentFixture<HomePage>;
  let host: HTMLElement;

  async function enter(code: string): Promise<void> {
    const input = host.querySelector('input');
    if (!input) throw new Error('no code field');
    input.value = code;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
  }

  function open(): void {
    fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    host = fixture.nativeElement;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    navigate.mockResolvedValue(true);
    sessionToken.mockReturnValue(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: CompanionSessionService, useValue: { getAccess, sessionToken } },
        { provide: Router, useValue: { navigate } },
      ],
    });
  });

  it('opens the join page for a code the server knows', async () => {
    getAccess.mockResolvedValue({ state: 'need_identity' });
    open();
    await enter('4vgx-xsbn');
    expect(getAccess).toHaveBeenCalledWith('join', CODE);
    expect(navigate).toHaveBeenCalledWith(['/j', CODE]);
  });

  it('does not check a code that is not complete', async () => {
    open();
    await enter('4VGX');
    expect(getAccess).not.toHaveBeenCalled();
  });

  it('says when it cannot reach the server, which is not the same as a wrong code', async () => {
    open();
    getAccess.mockResolvedValue({ state: 'unreachable' });
    await enter(CODE);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('We couldn’t reach the server.');
    getAccess.mockResolvedValue({ state: 'dead' });
    await enter(CODE);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("We don't recognize that code.");
    expect(navigate).not.toHaveBeenCalled();
  });

  it('offers the way back only to a phone that is signed in', () => {
    open();
    expect(host.textContent).not.toContain('Continue where you left off');
    sessionToken.mockReturnValue('s');
    open();
    const back = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Continue where you left off'),
    );
    back?.click();
    expect(navigate).toHaveBeenCalledWith(['/canvass']);
  });
});
