import { Component, ErrorHandler, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouterOutlet, provideRouter, withComponentInputBinding } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogHost } from '@uxcommon/components/confirm-dialog-host';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordNavigationService } from '../../../services/record-navigation.service';
import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '../../persons/services/persons-service';
import { CompaniesService } from '../services/companies-service';
import { CompanyView } from './company-view';

@Component({ imports: [RouterOutlet, ConfirmDialogHost], template: `<router-outlet /><pc-dialog-host />` })
class Shell {}

@Component({ template: 'list' })
class List {}

/** The People tab waits until it is scrolled into view, which the test DOM cannot tell. */
class NeverVisible {
  readonly observe = vi.fn();
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
}

const SETTLE_PASSES = 6;

/** Real router, real J key and real dialog: a company page that moves between records. */
describe('CompanyView when the record changes', () => {
  let companies: Record<'getById' | 'delete' | 'enrich' | 'triggerRefresh', ReturnType<typeof vi.fn>>;
  let users: { getUsers: ReturnType<typeof vi.fn> };
  let alerts: Record<'showSuccess' | 'showError', ReturnType<typeof vi.fn>>;
  let uncaught: string[];
  let root: HTMLElement;
  let settle: () => Promise<void>;

  beforeEach(async () => {
    sessionStorage.clear();
    uncaught = [];
    vi.stubGlobal('IntersectionObserver', NeverVisible);
    // The test DOM has no working <dialog> methods.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    companies = {
      getById: vi.fn(async (id: string) => ({ id, name: `Company ${id}`, createdby_id: 'u1', enrichment: null })),
      delete: vi.fn().mockResolvedValue(true),
      enrich: vi.fn().mockResolvedValue(undefined),
      triggerRefresh: vi.fn(),
    };
    users = { getUsers: vi.fn().mockResolvedValue([]) };
    alerts = { showSuccess: vi.fn(), showError: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: 'companies', component: List },
            { path: 'companies/:id', component: CompanyView },
            { path: 'companies/:id/edit', component: List },
          ],
          withComponentInputBinding(),
        ),
        { provide: ErrorHandler, useValue: { handleError: (e: unknown) => uncaught.push(String(e)) } },
        {
          provide: AuthService,
          useValue: { getUserSignal: () => signal({ role: 'owner', tenant_plan: 'movement' }) },
        },
        { provide: CompaniesService, useValue: companies },
        { provide: PersonsService, useValue: { countByCompanyId: vi.fn().mockResolvedValue(3) } },
        { provide: AlertService, useValue: alerts },
        { provide: UserService, useValue: users },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    });
  });

  async function openCompany1(): Promise<void> {
    TestBed.inject(RecordNavigationService).setContext('/companies', ['1', '2', '3'], 3);
    const fixture = TestBed.createComponent(Shell);
    root = fixture.nativeElement as HTMLElement;
    document.body.appendChild(root);
    settle = async () => {
      for (let i = 0; i < SETTLE_PASSES; i++) {
        await new Promise((r) => setTimeout(r));
        fixture.detectChanges();
      }
    };
    await TestBed.inject(Router).navigateByUrl('/companies/1');
    await settle();
  }

  const heading = () => root.querySelector('h1')?.textContent?.trim();
  const dialog = () => root.querySelector('pc-dialog-host dialog') as HTMLDialogElement;
  const press = async (key: string, target: Element = document.body) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await settle();
  };
  const click = async (within: Element, text: string) => {
    const button = Array.from(within.querySelectorAll('button'))
      .filter((b) => b.textContent?.trim() === text)
      .at(-1);
    if (!button) throw new Error(`No button "${text}"`);
    button.click();
    await settle();
  };

  it('control: J opens the next company, and Delete removes that one', async () => {
    await openCompany1();
    await press('j');
    expect(heading()).toBe('Company 2');
    await click(root, 'Delete company');
    await click(dialog(), 'Delete company');
    expect(companies.delete.mock.calls).toEqual([['2']]);
  });

  // F4:SHR-1, F5:REC-1
  it('stays on the company, and deletes it, when J is pressed while the question is open', async () => {
    await openCompany1();
    await click(root, 'Delete company');
    expect(dialog().open).toBe(true);
    await press('j', dialog().querySelector('button') as HTMLButtonElement);
    expect(heading()).toBe('Company 1');
    await click(dialog(), 'Delete company');
    expect(companies.delete.mock.calls).toEqual([['1']]);
  });

  it('deletes the company the question was asked about when the address changes before the answer', async () => {
    await openCompany1();
    await click(root, 'Delete company');
    await TestBed.inject(Router).navigateByUrl('/companies/2');
    await settle();
    // Item 305: company 2 is on screen now, so the question itself must name company 1.
    expect(heading()).toBe('Company 2');
    expect(dialog().querySelector('h3')?.textContent?.trim()).toBe('Delete “Company 1”?');
    await click(dialog(), 'Delete company');
    expect(companies.delete.mock.calls).toEqual([['1']]);
  });

  // F5:REC-2
  it('takes the previous company off the screen when the next one cannot be loaded', async () => {
    await openCompany1();
    companies.getById.mockRejectedValueOnce(new Error('network'));
    await press('j');
    expect(heading()).toBe('Company');
    expect(root.textContent).toContain('We couldn’t load this company.');
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain('3 people');
    await click(root, 'Delete company');
    expect(dialog().open).toBe(false);
    expect(companies.delete).not.toHaveBeenCalled();

    // Item 303: a phone has no J key, so the buttons through the list must stay.
    const next = root.querySelector('button[aria-label="Next company"]') as HTMLButtonElement;
    expect(next.closest('.hidden')).toBeNull();
    next.click();
    await settle();
    expect(heading()).toBe('Company 3');
  });

  it('loads the company on Try again, and offers that only when trying again can help', async () => {
    await openCompany1();
    companies.getById.mockRejectedValueOnce(new Error('network'));
    await press('j');
    await click(root, 'Try again');
    expect(heading()).toBe('Company 2');

    companies.getById.mockRejectedValueOnce(
      Object.assign(new TRPCClientError('gone'), { data: { code: 'NOT_FOUND' } }),
    );
    await press('j');
    expect(root.textContent).toContain("We couldn't open this record");
    expect(root.textContent).not.toContain('Try again');
  });

  it('looks up the company on screen while the next one loads', async () => {
    await openCompany1();
    companies.getById.mockReturnValueOnce(new Promise(() => undefined));
    await press('j');
    expect(heading()).toBe('Company 1');
    await click(root, 'Enrich');
    expect(companies.enrich).toHaveBeenCalledWith('1', false);
  });

  it('opens the edit page of the company on screen while the next one loads', async () => {
    await openCompany1();
    companies.getById.mockReturnValueOnce(new Promise(() => undefined));
    await press('j');
    await click(root, 'Edit company');
    expect(TestBed.inject(Router).url).toBe('/companies/1/edit');
  });

  // F5:REC-15
  it('says nothing about a company that was left when its load fails late', async () => {
    let fail: (e: unknown) => void = () => undefined;
    companies.getById.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    await openCompany1();
    await press('j');
    expect(heading()).toBe('Company 2');
    fail(new Error('the load of company 1 failed'));
    await settle();
    expect(alerts.showError.mock.calls).toEqual([]);
    expect(heading()).toBe('Company 2');
  });

  // P2:FE-1, F5:REC-12
  it('is drawn completely when the list of team members fails to load', async () => {
    users.getUsers.mockRejectedValue(new Error('pool timeout'));
    await openCompany1();
    expect(uncaught).toEqual([]);
    expect(root.querySelector('pc-tabs')).not.toBeNull();
  });
});
