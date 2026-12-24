import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { TeamsService } from '../../teams/services/teams-service';
import { TaskView } from './task-view';

/**
 * G4-1. The New task page has a plain text box for the description and stores the text as typed.
 * The task page shows the description as HTML.
 */
describe('Task page: a description stored as plain text', () => {
  const confirm = vi.fn();
  beforeEach(() => confirm.mockReset());

  async function open(details: string) {
    TestBed.configureTestingModule({
      imports: [TaskView],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUser: () => ({ id: 'u1' }) } },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]), resolveAvatarUrl: () => null } },
        {
          provide: TasksService,
          useValue: {
            getById: vi.fn().mockResolvedValue({ id: 't1', name: 'Task 1', status: 'todo', details }),
            api: {
              tasks: {
                getComments: { query: vi.fn().mockResolvedValue([]) },
                getAttachments: { query: vi.fn().mockResolvedValue([]) },
                getSubtasks: { query: vi.fn().mockResolvedValue([]) },
              },
            },
          },
        },
        { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    });
    const fixture = TestBed.createComponent(TaskView);
    fixture.componentRef.setInput('id', 't1');
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance['task']()).toBeTruthy());
    fixture.detectChanges();
    return fixture;
  }

  async function shown(details: string): Promise<HTMLElement> {
    const box = (await open(details)).nativeElement as HTMLElement;
    const description = box.querySelector<HTMLElement>('div.prose');
    if (!description) throw new Error('no description');
    return description;
  }

  it('control: text written with the editor keeps its paragraphs', async () => {
    expect((await shown('<p>Call Ann</p><p>Book the hall</p>')).querySelectorAll('p')).toHaveLength(2);
  });

  it('keeps its lines', async () => {
    expect((await shown('Call Ann\nBook the hall\nOrder signs')).innerHTML).toBe(
      '<p>Call Ann<br>Book the hall<br>Order signs</p>',
    );
  });

  it('keeps text between angle brackets', async () => {
    const box = await shown('Reply to Ann Lee <ann@example.org> before Friday');
    expect(box.textContent).toBe('Reply to Ann Lee <ann@example.org> before Friday');
  });

  it('opens complete in the editor, and is not text that waits to be saved', async () => {
    const fixture = await open('Ann Lee <ann@example.org>\nBook the hall');
    fixture.debugElement.query(By.css('div.prose')).nativeElement.click();
    fixture.detectChanges();
    expect(fixture.componentInstance['tempDetails']()).toBe('<p>Ann Lee &lt;ann@example.org&gt;<br>Book the hall</p>');
    expect(await fixture.componentInstance.canDeactivate()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
