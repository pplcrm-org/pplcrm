import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { RichTextEditor } from '@uxcommon/components/rich-text-editor/rich-text-editor';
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
  const dialogs = { confirm: vi.fn() };
  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;

  async function open(person: { id: string; first_name: string; last_name: string } | null): Promise<void> {
    fixture.componentRef.setInput('person', person);
    fixture.componentInstance.open();
    await fixture.whenStable();
  }

  async function create(): Promise<unknown> {
    page()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(tasks.add).toHaveBeenCalledTimes(1));
    return tasks.add.mock.calls[0]?.[0].person_id;
  }

  const button = (text: string): HTMLButtonElement =>
    Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;

  /** Reports an edit the way the editor does after the user types. */
  function editDetails(html: string): void {
    fixture.debugElement.query(By.directive(RichTextEditor)).componentInstance.valueChange.emit(html);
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
        { provide: ConfirmDialogService, useValue: dialogs },
      ],
    });
    fixture = TestBed.createComponent(EmailCreateTaskDialog);
    fixture.componentRef.setInput('email', EMAIL);
  });

  it('links the task to the sender when they are in the CRM', async () => {
    await open({ id: '44', first_name: 'Jo', last_name: 'Park' });
    expect(page().textContent).toContain('Jo Park');
    expect(await create()).toBe('44');
  });

  it('does not link it when the sender is removed', async () => {
    await open({ id: '44', first_name: 'Jo', last_name: 'Park' });
    button('Remove').click();
    expect(await create()).toBeNull();
  });

  it('shows the details as text with a link to the email, not as HTML code', async () => {
    await open(null);
    const editor = page().querySelector<HTMLElement>('[role=textbox]')!;
    expect(page().querySelector('textarea')).toBeNull();
    expect(editor.textContent).toContain('View email thread: Lawn sign');
    expect(editor.textContent).not.toContain('<p>');
    expect(editor.querySelector('a')?.getAttribute('href')).toBe('/inbox?email=5');
  });

  it('shows markup in the sender name and subject as plain characters', async () => {
    fixture.componentRef.setInput('email', { ...EMAIL, from_name: '<b>Jo</b>', subject: '<img src=x>' });
    await open(null);
    const editor = page().querySelector<HTMLElement>('[role=textbox]')!;
    expect(editor.textContent).toContain('From: <b>Jo</b> <jo@example.com>');
    expect(editor.textContent).toContain('Subject: <img src=x>');
    expect(editor.querySelector('b, strong, img[src=x]')).toBeNull();
  });

  it('saves what the user typed in the details', async () => {
    await open(null);
    editDetails('<p>Bring two signs</p>');
    await create();
    expect(tasks.add.mock.calls[0]?.[0].details).toBe('<p>Bring two signs</p>');
  });

  it('starts again with the details of the next email', async () => {
    await open(null);
    editDetails('<p>Bring two signs</p>');
    await fixture.whenStable();
    dialogs.confirm.mockResolvedValueOnce(true);
    button('Cancel').click();
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fixture.whenStable();
    expect(page().querySelector('[role=textbox]')).toBeNull();

    fixture.componentRef.setInput('email', { ...EMAIL, id: '6', subject: 'Parking' });
    await open(null);
    const text = page().querySelector('[role=textbox]')!.textContent;
    expect(text).toContain('View email thread: Parking');
    expect(text).not.toContain('Bring two signs');
  });

  it('says so when the details are too long, and does not send them', async () => {
    await open(null);
    editDetails(`<p>${'a'.repeat(10_001)}</p>`);
    page()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(page().textContent).toContain('The description is too long');
    expect(tasks.add).not.toHaveBeenCalled();
  });

  it('starts without a person when the sender is not in the CRM', async () => {
    await open(null);
    expect(await create()).toBeNull();
  });

  describe('Cancel', () => {
    const cancel = async (): Promise<void> => {
      await fixture.whenStable();
      button('Cancel').click();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await fixture.whenStable();
    };
    const isOpen = (): boolean => page().querySelector('dialog')?.open ?? false;

    it('closes without a question when nothing was changed', async () => {
      await open(null);
      await cancel();
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(isOpen()).toBe(false);
    });

    it('asks when something was changed, and stays open on "Keep editing"', async () => {
      await open(null);
      editDetails('<p>Bring two signs</p>');
      dialogs.confirm.mockResolvedValueOnce(false);
      await cancel();
      expect(isOpen()).toBe(true);

      dialogs.confirm.mockResolvedValueOnce(true);
      await cancel();
      expect(isOpen()).toBe(false);
    });
  });
});
