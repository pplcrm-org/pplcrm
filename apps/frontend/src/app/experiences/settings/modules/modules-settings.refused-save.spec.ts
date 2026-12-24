import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ModuleId } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { OrgModeService } from '../../../services/org-mode.service';
import { ModulesSettings } from './modules-settings';

/** A switch must show the stored state after its save was refused (G4-6). */
describe('ModulesSettings: a refused save', () => {
  async function clickCanvassing(saveWorks: boolean) {
    const overrides = signal<Partial<Record<ModuleId, boolean>>>({ canvassing: true });
    const save = vi.fn((next: { overrides?: Partial<Record<ModuleId, boolean>> }) => {
      if (!saveWorks) return Promise.reject(new Error('refused'));
      overrides.set(next.overrides ?? {});
      return Promise.resolve();
    });
    TestBed.configureTestingModule({
      imports: [ModulesSettings],
      providers: [
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: OrgModeService,
          useValue: {
            mode: signal('campaign'),
            overrides,
            isEnabled: (id: ModuleId) => overrides()[id] ?? true,
            term: (key: string) => (key === 'nav.canvassing' ? 'Canvassing' : key),
            save,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ModulesSettings);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const box = root.querySelector<HTMLInputElement>('input[aria-label="Canvassing"]');
    if (!box) throw new Error('no switch');
    expect(box.checked).toBe(true);
    box.click();
    await fixture.whenStable();
    fixture.detectChanges();
    return { note: box.closest('li')?.textContent?.includes('On · you turned this on'), checked: box.checked };
  }

  it('control: the switch and its note agree after a save that worked', async () => {
    expect(await clickCanvassing(true)).toEqual({ note: false, checked: false });
  });

  it('the switch goes back when the save was refused', async () => {
    expect(await clickCanvassing(false)).toEqual({ note: true, checked: true });
  });
});
