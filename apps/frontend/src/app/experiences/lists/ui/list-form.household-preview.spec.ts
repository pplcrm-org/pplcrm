import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';
import { describe, expect, it, vi } from 'vitest';

import { HouseholdFilterGrid } from './list-form';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

/** The row has the fields that households.getAllWithPeopleCount returns. */
describe('the household preview of the list form', () => {
  it('shows how many people live in the household, and sorts by the address', async () => {
    const getAll = vi.fn((_options: unknown) =>
      Promise.resolve({
        rows: [{ id: '1', street_num: '12', street1: 'Elm St', city: 'Ottawa', persons_count: 7, tags: [] }],
        count: 1,
      }),
    );
    TestBed.configureTestingModule({
      imports: [HouseholdFilterGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        { provide: HouseholdsService, useValue: { refreshCount: signal(0), getAll, abort: vi.fn() } },
        { provide: TagsService, useValue: { getAll: () => Promise.resolve({ rows: [], count: 0 }) } },
        { provide: TagPaletteService, useValue: { ensurePalette: vi.fn(), colorFor: () => null } },
      ],
    });
    const fixture = TestBed.createComponent(HouseholdFilterGrid);
    fixture.componentRef.setInput('enableSelection', false);
    fixture.componentRef.setInput('showToolbar', false);
    for (let i = 0; i < 6; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    const cells = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr:not([aria-hidden]) td')].map(
      (td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    expect(cells.join('|'), 'control: the address is shown').toContain('12 Elm St');
    expect(cells).toContain('7');

    [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-header-label]')]
      .find((label) => label.textContent?.trim() === 'Address')
      ?.click();
    await new Promise((resolve) => setTimeout(resolve));
    // 'household' is the name the server sorts the address by; it ignores a name it does not know.
    expect(getAll.mock.calls.at(-1)?.[0]).toMatchObject({ sortModel: [{ colId: 'household' }] });
  });
});
