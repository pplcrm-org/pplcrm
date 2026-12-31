import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FormField, StallLinkRow, StallReviewRow } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CAN_WRITE } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { StallLinksService } from '../services/stall-links-service';
import { FormStallLinks } from './form-stall-links';
import { FormStallReview } from './form-stall-review';

const FORM_ID = '6f1c3a52-7d0e-4a57-9c50-2f7f0d3a9b11';

function link(over: Partial<StallLinkRow> = {}): StallLinkRow {
  return {
    id: '1',
    form_id: FORM_ID,
    label: 'Saturday market',
    code: 'ABCD2345',
    url: 'https://go.example.test/s/ABCD2345',
    created_at: '2026-12-01T10:00:00.000Z',
    revoked_at: null,
    waiting: 0,
    last_reported_at: null,
    pending_review: 0,
    ...over,
  };
}

function entry(over: Partial<StallReviewRow> = {}): StallReviewRow {
  return {
    id: '9',
    stall_link_id: '1',
    link_label: 'Saturday market',
    answers: { full_name: 'Dana Field', email: 'dana@example' },
    submitted_at: '2026-12-05T14:03:00.000Z',
    reason_code: 'rejected',
    reason: 'Enter a complete email address, like name@example.org.',
    volunteer_name: 'Sam Okoye',
    created_at: '2026-12-05T18:00:00.000Z',
    ...over,
  };
}

const FIELDS: FormField[] = [
  { key: 'full_name', label: 'Full name', type: 'text', on: true, required: true },
  { key: 'email', label: 'Email', type: 'text', on: true, required: true },
  { key: 'mobile', label: 'Mobile', type: 'text', on: false, required: false },
];

const svc = {
  forForm: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
  reviewList: vi.fn(),
  acceptReview: vi.fn(),
  discardReview: vi.fn(),
};
const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
const dialog = { confirm: vi.fn() };
const user = signal<{ role: string; tenant_plan: string; tenant_campaign_addon: boolean } | null>({
  role: 'admin',
  tenant_plan: 'movement',
  tenant_campaign_addon: true,
});
const canWrite = signal(true);

/** A request the server answered with a refusal in its own words. */
function refusal(code: string, message: string): TRPCClientError<never> {
  return Object.assign(new TRPCClientError<never>(message), { data: { code, httpStatus: 400 } });
}

const textOf = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

function configure(component: typeof FormStallLinks | typeof FormStallReview): void {
  vi.resetAllMocks();
  user.set({ role: 'admin', tenant_plan: 'movement', tenant_campaign_addon: true });
  canWrite.set(true);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AlertService, useValue: alerts },
      { provide: ConfirmDialogService, useValue: dialog },
      { provide: AuthService, useValue: { getUserSignal: () => user } },
      { provide: CAN_WRITE, useValue: canWrite },
    ],
  });
  TestBed.overrideComponent(component, { set: { providers: [{ provide: StallLinksService, useValue: svc }] } });
}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i++) await fixture.whenStable();
  fixture.detectChanges();
}

function buttonIn(host: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((each) => textOf(each) === label);
  if (!found) throw new Error(`no button "${label}" in: ${textOf(host)}`);
  return found;
}

describe('FormStallLinks', () => {
  let fixture: ComponentFixture<FormStallLinks>;
  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;

  async function render(rows: StallLinkRow[], published = true): Promise<void> {
    svc.forForm.mockResolvedValue(rows);
    fixture = TestBed.createComponent(FormStallLinks);
    fixture.componentRef.setInput('formId', FORM_ID);
    fixture.componentRef.setInput('published', published);
    fixture.detectChanges();
    await settle(fixture);
  }

  async function click(label: string): Promise<void> {
    buttonIn(host(), label).click();
    await settle(fixture);
  }

  beforeEach(() => configure(FormStallLinks));

  it('creates a link with the name staff typed and shows its address', async () => {
    await render([]);
    expect(textOf(host())).toContain('No link yet.');
    svc.create.mockResolvedValue(link());

    const name = host().querySelector<HTMLInputElement>('input[placeholder="Saturday market"]');
    if (!name) throw new Error('no name field');
    name.value = '  Saturday market ';
    name.dispatchEvent(new Event('input'));
    await click('Create link');

    expect(svc.create).toHaveBeenCalledWith(FORM_ID, 'Saturday market');
    expect(host().querySelector<HTMLInputElement>('input[readonly]')?.value).toBe('https://go.example.test/s/ABCD2345');
    expect(textOf(host())).toContain('No tablet has opened this link yet.');
  });

  it('shows how many entries the tablets of a link still hold', async () => {
    await render([link({ waiting: 3, last_reported_at: '2026-12-05T15:00:00.000Z' })]);

    expect(textOf(host().querySelector('[data-testid="stall-waiting"]'))).toBe(
      '3 entries are on tablets, waiting to upload.',
    );
    expect(textOf(host())).toContain('Last heard from a tablet');
  });

  it('names the waiting entries before the link is turned off, and turns it off only after a yes', async () => {
    await render([link({ waiting: 3, last_reported_at: '2026-12-05T15:00:00.000Z' })]);
    dialog.confirm.mockResolvedValueOnce(false);

    await click('Turn off link');
    expect(dialog.confirm.mock.calls[0]?.[0].message).toContain(
      'Its tablets last reported 3 entries waiting to upload.',
    );
    expect(dialog.confirm.mock.calls[0]?.[0].message).toContain('still upload for 7 days');
    expect(svc.revoke).not.toHaveBeenCalled();

    dialog.confirm.mockResolvedValueOnce(true);
    svc.revoke.mockResolvedValue(undefined);
    svc.forForm.mockResolvedValue([link({ revoked_at: '2026-12-05T16:00:00.000Z', waiting: 3 })]);
    await click('Turn off link');

    expect(svc.revoke).toHaveBeenCalledWith('1');
    expect(textOf(host())).toContain('Turned off');
    expect(host().querySelector('input[readonly]')).toBeNull();
  });

  it('lets an editor create a link but not turn one off, and a viewer do neither', async () => {
    user.set({ role: 'editor', tenant_plan: 'movement', tenant_campaign_addon: true });
    await render([link()]);
    expect(() => buttonIn(host(), 'Create link')).not.toThrow();
    expect(() => buttonIn(host(), 'Turn off link')).toThrow();

    canWrite.set(false);
    fixture.detectChanges();
    expect(() => buttonIn(host(), 'Create link')).toThrow();
    expect(host().querySelector('input[readonly]')).not.toBeNull();
  });

  it('offers nothing and asks for nothing without the Campaign add-on', async () => {
    user.set({ role: 'admin', tenant_plan: 'movement', tenant_campaign_addon: false });
    await render([]);

    expect(textOf(host())).toContain('part of the Campaign add-on');
    expect(svc.forForm).not.toHaveBeenCalled();
    expect(() => buttonIn(host(), 'Create link')).toThrow();
  });

  it('says to publish the form first when it is not published', async () => {
    await render([], false);

    expect(textOf(host())).toContain('Publish this form to create a sign-up sheet link for it.');
    expect(svc.forForm).not.toHaveBeenCalled();
  });

  it('shows the reason the server gave when a link cannot be created', async () => {
    await render([]);
    svc.create.mockRejectedValue(refusal('BAD_REQUEST', 'Publish the form before making a sign-up sheet link for it.'));

    await click('Create link');

    expect(alerts.showError).toHaveBeenCalledWith('Publish the form before making a sign-up sheet link for it.');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });
});

describe('FormStallReview', () => {
  let fixture: ComponentFixture<FormStallReview>;
  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const accepted = vi.fn();

  async function render(rows: StallReviewRow[]): Promise<void> {
    svc.reviewList.mockResolvedValue(rows);
    fixture = TestBed.createComponent(FormStallReview);
    fixture.componentRef.setInput('formId', FORM_ID);
    fixture.componentRef.setInput('fields', FIELDS);
    fixture.componentInstance.accepted.subscribe(accepted);
    fixture.detectChanges();
    await settle(fixture);
  }

  async function click(label: string): Promise<void> {
    buttonIn(host(), label).click();
    await settle(fixture);
  }

  beforeEach(() => {
    configure(FormStallReview);
    // jsdom has no dialog methods.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement): void {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement): void {
      this.open = false;
    };
  });

  it('shows nothing when no entry waits', async () => {
    await render([]);

    expect(host().querySelector('section')).toBeNull();
  });

  it('shows each waiting entry with why it waits, when it was signed and whose tablet sent it', async () => {
    await render([entry(), entry({ id: '10', reason_code: 'access_ended', reason: 'Sam’s access ended.' })]);

    expect(textOf(host().querySelector('h2'))).toBe('Needs review: 2 sign-up sheet entries');
    const first = textOf(host().querySelector('[data-testid="stall-review-entry"]'));
    expect(first).toContain('The form did not accept it');
    expect(first).toContain('Enter a complete email address');
    expect(first).toContain('Email:dana@example');
    expect(first).toContain('Saturday market');
    expect(first).toContain('tablet of Sam Okoye');
    expect(textOf(host())).toContain('The volunteer’s access had ended');
  });

  it('accepts an entry with the corrected answers and takes it off the list', async () => {
    await render([entry()]);
    svc.acceptReview.mockResolvedValue(undefined);

    await click('Review and accept');
    const email = host().querySelector<HTMLInputElement>('[data-review-answer="email"]');
    if (!email) throw new Error('no email field');
    // Only the questions the form asks, not the one that is switched off.
    expect(host().querySelector('[data-review-answer="mobile"]')).toBeNull();
    email.value = 'dana@example.org';
    email.dispatchEvent(new Event('input'));
    await click('Accept as a response');

    expect(svc.acceptReview).toHaveBeenCalledWith('9', { full_name: 'Dana Field', email: 'dana@example.org' });
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(host().querySelector('[data-testid="stall-review-entry"]')).toBeNull();
  });

  it('keeps the entry and says why when the form refuses it again', async () => {
    await render([entry()]);
    svc.acceptReview.mockRejectedValue(
      refusal('BAD_REQUEST', 'Enter a complete email address, like name@example.org.'),
    );

    await click('Review and accept');
    await click('Accept as a response');

    expect(textOf(host().querySelector('[role="alert"]'))).toContain('Enter a complete email address');
    expect(accepted).not.toHaveBeenCalled();
    expect(host().querySelectorAll('[data-testid="stall-review-entry"]')).toHaveLength(1);
  });

  it('discards an entry only after a yes', async () => {
    await render([entry()]);
    dialog.confirm.mockResolvedValueOnce(false);
    await click('Discard');
    expect(svc.discardReview).not.toHaveBeenCalled();

    dialog.confirm.mockResolvedValueOnce(true);
    svc.discardReview.mockResolvedValue(undefined);
    await click('Discard');

    expect(svc.discardReview).toHaveBeenCalledWith('9');
    expect(host().querySelector('[data-testid="stall-review-entry"]')).toBeNull();
  });

  it('shows a viewer the entries without the buttons that decide them', async () => {
    canWrite.set(false);
    await render([entry()]);

    expect(host().querySelectorAll('[data-testid="stall-review-entry"]')).toHaveLength(1);
    expect(() => buttonIn(host(), 'Discard')).toThrow();
  });
});
