import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../auth/auth-service';
import { addDaysToDateKey, localDateKey } from '../tasks/services/task-due-date';
import { TasksService } from '../tasks/services/tasks-service';
import { YourTasksCard } from './your-tasks-card';

describe('the dashboard list of the user’s own tasks', () => {
  const user = signal<{ id: string } | null>(null);
  const getAll = vi.fn();
  const getSummaryCounts = vi.fn();
  const refreshCount = signal(0);

  const show = async (): Promise<HTMLElement> => {
    const fixture = TestBed.createComponent(YourTasksCard);
    fixture.detectChanges();
    await new Promise((done) => setTimeout(done));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    user.set({ id: '7' });
    getSummaryCounts.mockResolvedValue({ assignedToMe: 9, openTotal: 20, overdue: 1, slaBreaches: 0, unassigned: 1 });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: TasksService, useValue: { getAll, getSummaryCounts, refreshCount } },
      ],
    });
  });

  it('lists the open tasks of this user, marks a late one and links to all of them', async () => {
    getAll.mockResolvedValue({
      rows: [
        { id: '1', name: 'Call the printer', status: 'todo', due_at: addDaysToDateKey(localDateKey(), -3) },
        { id: '2', name: 'Already finished', status: 'done', due_at: null },
      ],
      count: 2,
    });
    const page = await show();
    expect(getAll).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ filterModel: { assigned_to: { value: '7' } } }),
      { skipErrorHandler: true },
    );
    expect(page.querySelector('a[href="/tasks/1"]')?.textContent).toContain('Due 3d ago');
    expect(page.querySelector('a[href="/tasks/1"] .text-error')).not.toBeNull();
    expect(page.textContent).toContain('9 open');
    expect(page.textContent).not.toContain('Already finished');
    expect(page.querySelector('a[href="/tasks?tab=mine"]')).not.toBeNull();
  });

  it('says there are none only when that is known, and offers a retry after a failure', async () => {
    getAll.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ rows: [], count: 0 });
    const page = await show();
    expect(page.textContent).toContain('We couldn’t load your tasks');
    expect(page.textContent).not.toContain('No open tasks');
    page.querySelector('button')?.click();
    await vi.waitFor(() => expect(getAll).toHaveBeenCalledTimes(2));
  });

  it('keeps the tasks on screen when a later refresh fails', async () => {
    getAll.mockResolvedValueOnce({ rows: [{ id: '1', name: 'Call the printer', status: 'todo' }], count: 1 });
    const page = await show();
    getAll.mockRejectedValueOnce(new Error('offline'));
    refreshCount.set(1);
    await vi.waitFor(() => {
      TestBed.tick();
      expect(getAll).toHaveBeenCalledTimes(2);
    });
    await new Promise((done) => setTimeout(done));
    TestBed.tick();
    expect(page.textContent).toContain('Call the printer');
    expect(page.textContent).not.toContain('We couldn’t load your tasks');
  });

  it('waits for the user before it asks for tasks', async () => {
    user.set(null);
    getAll.mockResolvedValue({ rows: [], count: 0 });
    await show();
    expect(getAll).not.toHaveBeenCalled();
  });
});
