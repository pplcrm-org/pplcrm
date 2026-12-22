import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HouseholdsService } from '../../experiences/households/services/households-service';
import { PersonsService } from '../../experiences/persons/services/persons-service';
import { SearchService } from '../../services/api/search-service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { CommandPalette } from './command-palette';

describe('CommandPalette help results', () => {
  let fixture: ComponentFixture<CommandPalette>;
  let component: CommandPalette;

  beforeEach(async () => {
    const noRows = { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    await TestBed.configureTestingModule({
      imports: [CommandPalette],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: noRows },
        { provide: HouseholdsService, useValue: noRows },
        { provide: SearchService, useValue: { doSearchImmediate: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CommandPalette);
    component = fixture.componentInstance;
    TestBed.inject(CommandPaletteService).toggle();
    fixture.detectChanges();
  });

  it('does not load the help articles until something is typed, then lists the matches', async () => {
    expect(component['searchHelp']()).toBeUndefined();

    component['onInput']('newsletter');
    fixture.detectChanges();

    await vi.waitFor(() => expect(component['results']().some((r) => r.kind === 'Help')).toBe(true));
  });
});
