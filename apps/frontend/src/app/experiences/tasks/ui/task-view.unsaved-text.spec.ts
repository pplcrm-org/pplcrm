import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { RouteReuseStrategy, Router, provideRouter, withComponentInputBinding, type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../auth/auth-service';
import { dashboardRoutes } from '../../../dashboard.routes';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CustomRouteReuseStrategy } from '../../../routing/route-reuse-strategy';
import { UserService } from '../../../services/user.service';
import { TeamsService } from '../../teams/services/teams-service';

@Component({ template: 'other page' })
class OtherPage {}

/** The real entry of /tasks/:id, with its real guards. */
function taskRoute() {
  const tasks = (dashboardRoutes as Routes).find((r) => r.path === 'tasks');
  const route = tasks?.children?.find((r) => r.path === ':id');
  if (!route) throw new Error('route not found');
  return route;
}

/** A09-2: the task page is edited in place, so text can be open in it when the user goes elsewhere. */
describe('leaving a task with text that is not saved', () => {
  let harness: RouterTestingHarness;
  let asked: ReturnType<typeof vi.fn>;
  let update: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    // The answer is "Keep editing" unless a test says otherwise.
    asked = vi.fn().mockResolvedValue(false);
    remove = vi.fn().mockResolvedValue(true);
    update = vi.fn().mockResolvedValue({});
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { ...taskRoute(), path: 'tasks/:id' },
            { path: 'people', component: OtherPage },
            { path: 'tasks', component: OtherPage, pathMatch: 'full' },
          ],
          withComponentInputBinding(),
        ),
        { provide: RouteReuseStrategy, useClass: CustomRouteReuseStrategy },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ id: 'u1' }) } },
        {
          provide: UserService,
          useValue: { getUsers: vi.fn().mockResolvedValue([]), resolveAvatarUrl: vi.fn().mockReturnValue(null) },
        },
        {
          provide: TasksService,
          useValue: {
            getById: vi.fn(async (id: string) => ({ id, name: `Task ${id}`, status: 'todo', details: null })),
            update,
            delete: remove,
            triggerRefresh: vi.fn(),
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
        { provide: ConfirmDialogService, useValue: { confirm: asked } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    });
    harness = await RouterTestingHarness.create('/tasks/1');
    await harness.fixture.whenStable();
    harness.detectChanges();
  });

  const button = (text: string): HTMLButtonElement | undefined =>
    [...(harness.routeNativeElement?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(text));

  const typeDescription = (html: string): void => {
    button('Edit description')?.click();
    harness.detectChanges();
    harness.fixture.debugElement.query(By.css('pc-rich-text-editor')).triggerEventHandler('valueChange', html);
    harness.detectChanges();
  };

  it('control: Save description stores the text', async () => {
    typeDescription('<p>Bring the ladder</p>');
    button('Save description')?.click();
    await harness.fixture.whenStable();
    expect(update).toHaveBeenCalledWith('1', { details: '<p>Bring the ladder</p>' });
  });

  const router = (): Router => TestBed.inject(Router);

  const goTo = async (url: string): Promise<void> => {
    await router().navigateByUrl(url);
    await harness.fixture.whenStable();
    harness.detectChanges();
  };

  const type = (placeholder: string, text: string): void => {
    const box = harness.routeNativeElement?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[placeholder^="${placeholder}"]`,
    );
    if (!box) throw new Error(`There is no box "${placeholder}" on the page`);
    box.value = text;
    box.dispatchEvent(new Event('input'));
    harness.detectChanges();
  };

  const pageText = (): string => harness.routeNativeElement?.textContent ?? '';

  // Another task uses the same page component, so it is a separate way of losing the text.
  describe.each([
    ['another page', '/people'],
    ['another task', '/tasks/2'],
  ])('for %s', (_where, url) => {
    it('asks, and keeps the task and its text on "Keep editing"', async () => {
      typeDescription('<p>Bring the ladder</p>');

      await goTo(url);

      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked.mock.calls[0]?.[0].message).toContain('Task 1');
      expect(asked.mock.calls[0]?.[0].message).toContain('description');
      expect(router().url).toBe('/tasks/1');
      button('Save description')?.click();
      expect(update).toHaveBeenCalledWith('1', { details: '<p>Bring the ladder</p>' });
    });

    it('goes there on "Discard"', async () => {
      asked.mockResolvedValue(true);
      typeDescription('<p>Bring the ladder</p>');

      await goTo(url);

      expect(router().url).toBe(url);
      expect(asked).toHaveBeenCalledTimes(1);
      expect(update).not.toHaveBeenCalled();
    });

    it.each([
      ['comment', 'Write a comment'],
      ['subtask', 'Add a subtask'],
      ['link', 'Name, for example'],
      ['link', 'Address, for example'],
    ])('asks about an unsent %s (%s)', async (name, placeholder) => {
      type(placeholder, 'ladder');

      await goTo(url);

      expect(asked.mock.calls[0]?.[0].message).toContain(name);
      expect(router().url).toBe('/tasks/1');
    });

    it('does not ask when nothing was typed, also with the description editor open', async () => {
      button('Edit description')?.click();
      harness.detectChanges();
      type('Write a comment', '   ');

      await goTo(url);

      expect(asked).not.toHaveBeenCalled();
      expect(router().url).toBe(url);
    });
  });

  it('asks again for the next task, after the text of the first was discarded', async () => {
    asked.mockResolvedValueOnce(true);
    type('Write a comment', 'about task 1');
    await goTo('/tasks/2');
    expect(router().url).toBe('/tasks/2');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(pageText()).toContain('Task 2');
    });

    type('Write a comment', 'about task 2');
    await goTo('/people');

    expect(asked).toHaveBeenCalledTimes(2);
    expect(asked.mock.calls[1]?.[0].message).toContain('Task 2');
    expect(router().url).toBe('/tasks/2');
  });

  it('asks nothing more after the task was deleted', async () => {
    asked.mockResolvedValue(true);
    type('Write a comment', 'about task 1');

    button('Delete task')?.click();
    await harness.fixture.whenStable();

    expect(remove).toHaveBeenCalledWith('1');
    expect(asked).toHaveBeenCalledTimes(1); // the delete question itself
    expect(router().url).toBe('/tasks');
  });

  it('asks the browser to warn before the tab closes, only while text is not saved', () => {
    const closing = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    type('Write a comment', 'about task 1');
    expect(closing()).toBe(true);
    type('Write a comment', '');
    expect(closing()).toBe(false);
  });
});
