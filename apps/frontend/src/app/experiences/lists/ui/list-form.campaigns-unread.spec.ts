import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TagOptionsService } from '../../../shared/components/datagrid/services/tag-options.service';
import { ListForm } from './list-form';

describe('Edit list while the campaigns cannot be read', () => {
  let fixture: ComponentFixture<ListForm>;
  const lists = { add: vi.fn(), update: vi.fn(), getById: vi.fn(), getAll: vi.fn() };
  const entityService = () => ({
    refreshCount: () => 0,
    count: vi.fn().mockResolvedValue(0),
    getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    getAllArchived: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    getMatchingIds: vi.fn().mockResolvedValue(null),
    abort: vi.fn(),
  });

  async function open(ensureLoaded: () => Promise<void>): Promise<void> {
    lists.getAll.mockResolvedValue({ rows: [], count: 0 });
    lists.getById.mockResolvedValue({ id: '7', name: 'Donors 2026', object: 'people', is_dynamic: true });
    await TestBed.configureTestingModule({
      imports: [ListForm],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: PersonsService, useValue: entityService() },
        { provide: HouseholdsService, useValue: entityService() },
        { provide: ListsService, useValue: lists },
        { provide: ListsRefreshService, useValue: { trigger: vi.fn() } },
        { provide: TagsService, useValue: {} },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), choose: vi.fn() } },
        { provide: CampaignContextService, useValue: { ensureLoaded, seatLabel: () => 'Ward' } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: { get: () => '7' }, data: { mode: 'edit' } } },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ListForm);
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    lists.getById.mockReset();
  });

  const pageText = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const nameBox = () => (fixture.nativeElement as HTMLElement).querySelector('input');

  it('control: opens the stored list when the campaigns are read', async () => {
    await open(() => Promise.resolve());
    expect(lists.getById).toHaveBeenCalled();
    expect(pageText()).not.toContain('New list');
  });

  it('opens the stored list, not the form of a new one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await open(() => Promise.reject(new Error('Failed to fetch')));
    expect(pageText()).not.toContain('New list');
    expect(lists.getById).toHaveBeenCalled();
    expect(nameBox()?.value).toBe('Donors 2026');
  });

  it('opens the stored list while the campaigns are still being read', async () => {
    await open(() => new Promise(() => undefined));
    expect(pageText()).not.toContain('New list');
    expect(nameBox()?.value).toBe('Donors 2026');
  });
});
