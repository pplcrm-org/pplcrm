import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { UserService } from '../../../../services/user.service';
import { TasksService } from '../../../tasks/services/tasks-service';
import { TeamsService } from '../../../teams/services/teams-service';
import { EmailCreateTaskDialog } from './email-create-task-dialog';

const EMAIL: EmailType = {
  id: '5',
  folder_id: '1',
  from_email: 'jo@example.com',
  subject: 'Lawn sign',
  is_favourite: false,
  attachment_count: 0,
  has_attachment: false,
  status: 'open',
  updated_at: new Date(0),
};

describe('EmailCreateTaskDialog', () => {
  let fixture: ComponentFixture<EmailCreateTaskDialog>;
  const tasks = { add: vi.fn(), triggerRefresh: vi.fn() };
  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;

  async function open(person: { id: string; first_name: string; last_name: string } | null): Promise<void> {
    fixture.componentRef.setInput('person', person);
    await fixture.componentInstance.open();
    await fixture.whenStable();
  }

  async function create(): Promise<unknown> {
    page()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(tasks.add).toHaveBeenCalledTimes(1));
    return tasks.add.mock.calls[0]?.[0].person_id;
  }

  beforeEach(() => {
    stubDialogMethods();
    vi.clearAllMocks();
    tasks.add.mockResolvedValue({ id: '9' });
    TestBed.configureTestingModule({
      providers: [
        { provide: TasksService, useValue: tasks },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
      ],
    });
    fixture = TestBed.createComponent(EmailCreateTaskDialog);
    fixture.componentRef.setInput('email', EMAIL);
  });

  it('links the task to the sender when they are in the CRM', async () => {
    await open({ id: '44', first_name: 'Jo', last_name: 'Park' });
    expect(page().textContent).toContain('Link this task to Jo Park');
    expect(await create()).toBe('44');
  });

  it('does not link it when the box is cleared', async () => {
    await open({ id: '44', first_name: 'Jo', last_name: 'Park' });
    page().querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    expect(await create()).toBeNull();
  });

  it('offers no link when the sender is not in the CRM', async () => {
    await open(null);
    expect(page().querySelector('input[type=checkbox]')).toBeNull();
    expect(await create()).toBeNull();
  });
});
