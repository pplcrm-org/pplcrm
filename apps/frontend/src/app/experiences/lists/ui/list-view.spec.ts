import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ListView } from './list-view';

/** The grids and tabs need many services and have nothing to do with deleting, so the template is one button. */
describe('deleting the list on its page', () => {
  const stored = (id: string, more: object = {}) => ({ id, name: `List ${id}`, object: 'people', ...more });
  const lists = {
    getById: vi.fn(),
    getMemberCount: vi.fn(),
    getListStats: vi.fn(),
    getConsumers: vi.fn(),
    delete: vi.fn(),
    triggerRefresh: vi.fn(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn() };
  const router = { navigate: vi.fn() };
  let fixture: ComponentFixture<ListView>;

  beforeEach(() => {
    vi.resetAllMocks();
    lists.getById.mockImplementation((id: string) => Promise.resolve(stored(id)));
    lists.getMemberCount.mockResolvedValue(3);
    lists.getListStats.mockResolvedValue({ newsletters: [] });
    lists.getConsumers.mockResolvedValue({ newsletters: [{ name: 'Spring update' }], forms: [], teams: [] });
    lists.delete.mockResolvedValue(true);
    dialogs.confirm.mockResolvedValue(true);
  });

  async function open(): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        { provide: ListsService, useValue: lists },
        { provide: AlertService, useValue: alerts },
        { provide: BreadcrumbsService, useValue: { setCrumbs: vi.fn() } },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS } },
        { provide: Router, useValue: router },
      ],
    });
    TestBed.overrideComponent(ListView, {
      set: { imports: [], template: '<h1>{{ listData()?.name }}</h1><button (click)="deleteList()">Delete</button>' },
    });
    fixture = TestBed.createComponent(ListView);
    await show('1');
  }

  async function show(id: string): Promise<void> {
    fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('h1').textContent).toBe(`List ${id}`);
    });
  }

  const press = () => fixture.nativeElement.querySelector('button').click();

  it('asks first and names what uses the list, then deletes that list and opens the lists', async () => {
    await open();
    press();
    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalledWith(['/lists']));
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('List 1 is used by newsletters (Spring update)');
    expect(lists.delete.mock.calls).toEqual([['1']]);
    expect(alerts.showSuccess).toHaveBeenCalledWith('List deleted');
  });

  it('keeps the list when the user says no', async () => {
    dialogs.confirm.mockResolvedValue(false);
    await open();
    press();
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalled());
    await fixture.whenStable();
    expect(lists.delete).not.toHaveBeenCalled();
  });

  it('says why, and asks nothing, when the server would refuse', async () => {
    lists.getConsumers.mockResolvedValue({ delete_refusal: 'A scheduled newsletter goes to this list.' });
    await open();
    press();
    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledWith('A scheduled newsletter goes to this list.'));
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(lists.delete).not.toHaveBeenCalled();
  });

  it('never deletes a list that belongs to pplCRM itself', async () => {
    lists.getById.mockResolvedValue(stored('1', { system_key: 'all_subscribers' }));
    await open();
    press();
    await fixture.whenStable();
    expect(lists.getConsumers).not.toHaveBeenCalled();
    expect(lists.delete).not.toHaveBeenCalled();
  });

  describe('when the page moves to another list while the question is open', () => {
    async function answerYesAfterMoving(): Promise<void> {
      let answer: (yes: boolean) => void = () => undefined;
      dialogs.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      await open();
      press();
      await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
      await show('2');
      answer(true);
      await vi.waitFor(() => expect(lists.delete).toHaveBeenCalledTimes(1));
    }

    it('deletes the list the question was asked about', async () => {
      await answerYesAfterMoving();
      expect(lists.delete.mock.calls).toEqual([['1']]);
    });

    it('stays on the list that is open now', async () => {
      await answerYesAfterMoving();
      await vi.waitFor(() => expect(alerts.showSuccess).toHaveBeenCalledWith('List deleted'));
      await fixture.whenStable();
      expect(router.navigate).not.toHaveBeenCalled();
      expect(fixture.nativeElement.querySelector('h1').textContent).toBe('List 2');
    });
  });

  it('names the list that was on screen when Delete was pressed, also when the page moves before the question', async () => {
    let answer: (consumers: object) => void = () => undefined;
    lists.getConsumers.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    press();
    await vi.waitFor(() => expect(lists.getConsumers).toHaveBeenCalledWith('1'));
    await show('2');
    answer({ newsletters: [{ name: 'Spring update' }], forms: [], teams: [] });
    await vi.waitFor(() => expect(lists.delete).toHaveBeenCalledTimes(1));
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('List 1 is used by');
    expect(lists.delete.mock.calls).toEqual([['1']]);
  });
});
