import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, type Routes, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { dashboardRoutes } from '../../../dashboard.routes';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

@Component({ template: 'the donation page' })
class PageStub {}
@Component({ template: 'all donations' })
class DonationsStub {}

/** The app's own donation page addresses, leave check included. Only the pages around the editor are stand-ins. */
function routes(): Routes {
  const entry = dashboardRoutes.find((route) => route.path === 'donation-pages');
  const children = (entry?.children ?? []).map((route) =>
    route.path === ':id' ? { path: ':id', component: PageStub } : route,
  );
  return [
    { path: 'donation-pages', children },
    { path: 'donations/pages', component: DonationsStub },
  ];
}

/** Every way out of the donation page editor must end on a page, without a question about saved work. */
describe('leaving the donation page editor', () => {
  let harness: RouterTestingHarness;
  let choose: ReturnType<typeof vi.fn>;
  let forms: Record<
    'add' | 'update' | 'getById' | 'getSubmissionsCount' | 'deleteDraft' | 'triggerRefresh',
    ReturnType<typeof vi.fn>
  >;

  const page = (): HTMLElement => harness.fixture.nativeElement as HTMLElement;
  const where = () => ({ url: TestBed.inject(Router).url, text: page().textContent?.trim() });

  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      harness.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    harness.detectChanges();
  }

  async function click(label: string): Promise<void> {
    const button = Array.from(page().querySelectorAll<HTMLButtonElement>('pc-detail-header button')).find((b) =>
      b.textContent?.includes(label),
    );
    if (!button || button.disabled) throw new Error(`"${label}" is ${button ? 'disabled' : 'missing'}.`);
    button.click();
    await settle();
  }

  async function typeName(value: string): Promise<void> {
    const box = page().querySelector<HTMLInputElement>('input[placeholder="Spring fundraiser"]');
    if (!box) throw new Error('No name field.');
    box.value = value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  }

  async function open(address: string): Promise<void> {
    harness = await RouterTestingHarness.create(address);
    await settle();
  }

  beforeEach(() => {
    choose = vi.fn().mockResolvedValue('save');
    forms = {
      add: vi.fn().mockResolvedValue({ id: '77' }),
      update: vi.fn().mockResolvedValue({}),
      getById: vi.fn().mockResolvedValue({ id: '5', name: 'Gala', status: 'draft', target_lists: ['1'] }),
      getSubmissionsCount: vi.fn().mockResolvedValue(0),
      deleteDraft: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes(), withComponentInputBinding()),
        { provide: FormsService, useValue: forms },
        {
          provide: ListsService,
          useValue: { getAll: vi.fn().mockResolvedValue({ rows: [{ id: '1', name: 'News' }], count: 1 }) },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { choose, confirm: vi.fn().mockResolvedValue(true) } },
        { provide: DonationsService, useValue: { getResidencyContext: vi.fn().mockRejectedValue(new Error('x')) } },
        {
          provide: SettingsService,
          useValue: { getValue: vi.fn(), load: vi.fn(), snapshotSignal: signal<Record<string, unknown>>({}) },
        },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ tenant_slug: 't' }) } },
      ],
    });
  });

  // F2:OPS-2, F2:OPS-3
  it.each([
    ['the Create button', () => click('Create donation page')],
    [
      'the Enter key',
      async () => {
        page()
          .querySelector('form')
          ?.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle();
      },
    ],
  ])('opens the new page after a create with %s, and asks nothing', async (_way, create) => {
    await open('/donation-pages/add');
    await typeName('Spring');
    await create();
    expect(where()).toEqual({ url: '/donation-pages/77', text: 'the donation page' });
    expect(choose).not.toHaveBeenCalled();
    expect(forms.add).toHaveBeenCalledTimes(1);
  });

  // F2:OPS-2
  it('goes to the donation pages when a new page is cancelled', async () => {
    await open('/donation-pages/add');
    await click('Cancel');
    expect(where()).toEqual({ url: '/donations/pages', text: 'all donations' });
  });

  // F2:OPS-3
  it('opens the page after a save of an existing one, and asks nothing', async () => {
    await open('/donation-pages/5/edit');
    await typeName('Gala 2027');
    await click('Save donation page');
    expect(where()).toEqual({ url: '/donation-pages/5', text: 'the donation page' });
    expect(choose).not.toHaveBeenCalled();
  });

  it('opens the page when the edit is cancelled', async () => {
    await open('/donation-pages/5/edit');
    await click('Cancel');
    expect(where()).toEqual({ url: '/donation-pages/5', text: 'the donation page' });
  });

  // F2:OPS-3: text typed while the save ran was not stored.
  it('does not create a second page when the first one is stored and typing went on meanwhile', async () => {
    let answer: (created: { id: string }) => void = () => undefined;
    forms.add.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open('/donation-pages/add');
    await typeName('Spring');
    await click('Create donation page');
    await typeName('Spring 2027');
    answer({ id: '77' });
    await settle();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(forms.add).toHaveBeenCalledTimes(1);
    expect(forms.update).toHaveBeenCalledWith('77', expect.objectContaining({ name: 'Spring 2027' }));
    expect(where()).toEqual({ url: '/donation-pages/77', text: 'the donation page' });
  });

  it('control: creates one page when it is left with "Save changes" while the create is still running', async () => {
    let answer: (created: { id: string }) => void = () => undefined;
    forms.add.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open('/donation-pages/add');
    await typeName('Spring');
    await click('Create donation page');
    await TestBed.inject(Router).navigateByUrl('/donations/pages');
    expect(choose).toHaveBeenCalledTimes(1);
    answer({ id: '77' });
    await settle();
    expect(forms.add).toHaveBeenCalledTimes(1);
    expect(where()).toEqual({ url: '/donation-pages/77', text: 'the donation page' });
  });

  // Same mistake as F1:ADM-12.
  it('asks nothing about unsaved edits of a page that was just deleted', async () => {
    await open('/donation-pages/5/edit');
    await typeName('Gala 2027');
    await click('Delete donation page');
    expect(forms.deleteDraft).toHaveBeenCalledWith('5');
    expect(choose).not.toHaveBeenCalled();
    expect(where()).toEqual({ url: '/donations/pages', text: 'all donations' });
  });

  it('control: asks about edits that were not saved', async () => {
    choose.mockResolvedValue('discard');
    await open('/donation-pages/add');
    await typeName('Spring');
    await click('Cancel');
    expect(choose).toHaveBeenCalledTimes(1);
    expect(forms.add).not.toHaveBeenCalled();
  });
});
