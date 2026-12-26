import { By } from '@angular/platform-browser';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { FormsService } from '../services/forms-service';
import { FormViewComponent } from './form-view';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

describe('FormViewComponent when the record changes', () => {
  let fixture: ComponentFixture<FormViewComponent>;
  let component: FormViewComponent;
  let forms: Record<'getById' | 'getSubmissionsCount' | 'deleteDraft' | 'triggerRefresh', ReturnType<typeof vi.fn>>;
  let users: { getUsers: ReturnType<typeof vi.fn> };
  let confirm: ReturnType<typeof vi.fn>;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    forms = {
      getById: vi.fn(async (id: string) => ({ id, name: `Form ${id}`, slug: `form-${id}`, fields: [] })),
      getSubmissionsCount: vi.fn().mockResolvedValue(0),
      deleteDraft: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };
    users = { getUsers: vi.fn().mockResolvedValue([]) };
    confirm = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [FormViewComponent],
      providers: [
        provideRouter([]),
        { provide: FormsService, useValue: forms },
        { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: AuthService, useValue: { getUser: () => ({ tenant_slug: 'testorg' }) } },
        { provide: UserService, useValue: users },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS, snapshot: { data: {} } } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(FormViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
    await settle();
  });

  // F4:SHR-1
  it('deletes the form the question was asked about', async () => {
    let answer: (yes: boolean) => void = () => undefined;
    confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const deleting = component['deleteForm']();
    fixture.componentRef.setInput('id', '2');
    await settle();
    expect(component['formRecord']()?.id).toBe('2');
    // Item 305: form 2 is on screen now, so the question itself names form 1.
    expect(confirm.mock.calls[0]?.[0].title).toBe('Delete “Form 1”?');
    answer(true);
    await deleting;
    expect(forms.deleteDraft.mock.calls).toEqual([['1']]);
  });

  it.each([
    ['published', 'success'],
    ['archived', 'warning'],
    ['draft', 'neutral'],
  ])('shows a %s form with a %s badge', async (status, type) => {
    forms.getById.mockResolvedValue({ id: '3', name: 'Form 3', slug: 'form-3', fields: [], status });
    fixture.componentRef.setInput('id', '3');
    await settle();
    const badge = fixture.debugElement.query(By.directive(StatusBadge)).componentInstance as StatusBadge;
    expect(badge.type()).toBe(type);
  });

  // Item 308: the names arrived in a plain variable, so the page kept "Created by ?".
  it('shows who created the form when the names arrive after the form', async () => {
    let arrive: (users: object[]) => void = () => undefined;
    users.getUsers.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    forms.getById.mockResolvedValue({
      id: '1',
      name: 'Form 1',
      fields: [],
      createdby_id: 'u1',
      updatedby_id: 'u1',
      created_at: '2026-12-01T12:00:00Z',
    });
    fixture = TestBed.createComponent(FormViewComponent);
    fixture.componentRef.setInput('id', '1');
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
    await vi.waitFor(() => expect(text()).toContain('Created'));
    arrive([{ id: 'u1', first_name: 'Olive' }]);
    await vi.waitFor(() => expect(text()).toMatch(/Created\s+by Olive/));
    expect(text()).not.toContain('by ?');
  });

  it('takes the previous form off the screen when the next one cannot be loaded', async () => {
    forms.getById.mockRejectedValueOnce(new Error('network'));
    fixture.componentRef.setInput('id', '2');
    await settle();
    expect(component['formRecord']()).toBeNull();
    await component['deleteForm']();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not keep the number of responses of the previous form when that of the next one fails to load', async () => {
    component['submissionsCount'].set(12);
    forms.getSubmissionsCount.mockRejectedValueOnce(new Error('network'));
    fixture.componentRef.setInput('id', '2');
    await settle();
    expect(component['formRecord']()?.id).toBe('2');
    expect(component['submissionsCount']()).toBe(0);
  });

  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('knows the name of every list of the workspace', async () => {
    const lists = TestBed.inject(ListsService) as unknown as {
      getAll: ReturnType<typeof vi.fn<typeof answerWithManyLists>>;
    };
    lists.getAll.mockImplementation(answerWithManyLists);
    fixture.componentRef.setInput('id', '2');
    await settle();
    await vi.waitFor(() => expect(component['availableLists']()).toHaveLength(MANY_LISTS));
  });
});
