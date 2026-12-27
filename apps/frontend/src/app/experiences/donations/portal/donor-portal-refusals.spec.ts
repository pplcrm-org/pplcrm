import type { Type } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DonorAddressForm } from './donor-address-form';
import { DonorGetInvolved } from './donor-get-involved';
import { DonorGivingHistory } from './donor-giving-history';
import { DonorLinkRequestPage } from './donor-link-request-page';
import { DonorPledgeCard } from './donor-pledge-card';
import { DonorPreferences } from './donor-preferences';

/**
 * C3:MONEY-3. What a donor reads when the server refuses a request on the giving page. The real REST
 * client runs here; only `fetch` is replaced, answering what `/api/donor-portal/*` answers.
 */
const LIMIT_MESSAGE =
  "This monthly gift would go over this organization's contribution limit of $1,700.00 per person this year. Please choose a smaller amount, or contact the organization.";
const TOO_MANY = 'Too many requests. Retry in 1200 seconds.';
const PLEDGE = {
  id: 'pl1',
  monthly_amount_cents: 2500,
  currency: 'CAD',
  status: 'active',
  started_at: '2026-01-05',
  next_billing_date: '2027-01-05',
  cancelled_at: null,
  can_manage_card: true,
};
const ADDRESS = { street: '1 Main St', apt: '', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1', country: 'Canada' };

describe('refused requests on the giving page', () => {
  let fixture: ComponentFixture<unknown>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ConfirmDialogService,
          useValue: { prompt: vi.fn().mockResolvedValue('500.00'), confirm: vi.fn().mockResolvedValue(true) },
        },
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  function render<T>(component: Type<T>, inputs: Record<string, unknown>): HTMLElement {
    fixture = TestBed.createComponent(component);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  const press = (host: HTMLElement, label: string): void =>
    [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(label))?.click();

  /** Runs `act` against a server that answers `status`, and returns the error the donor was shown. */
  async function shownAfter(status: number, body: string, act: () => void): Promise<unknown> {
    fetchMock.mockReset().mockResolvedValue(new Response(body, { status }));
    const showError = vi.spyOn(TestBed.inject(AlertService), 'showError').mockClear();
    act();
    await vi.waitFor(() => expect(showError).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    return showError.mock.lastCall?.[0];
  }

  const answer = (error: string): string => JSON.stringify({ error });
  const pledgeCard = (): HTMLElement =>
    render(DonorPledgeCard, { token: 'tok1', orgName: 'Riverdale Campaign', pledge: PLEDGE });

  it.each([
    [400, LIMIT_MESSAGE],
    [412, 'This monthly gift is no longer active, so its amount cannot change.'],
    [429, TOO_MANY],
  ])('a %d answer to a new monthly amount shows the reason the server gave', async (status, reason) => {
    const host = pledgeCard();
    expect(await shownAfter(status, answer(reason), () => press(host, 'Change amount'))).toBe(reason);
  });

  it.each([
    ['the server failed', 500, answer('Something went wrong on our side. Please try again.')],
    ['a refusal gives no reason', 400, '<html></html>'],
    ['the reason is empty', 412, answer(' ')],
  ])('asks the donor to try again when %s', async (_name, status, body) => {
    const host = pledgeCard();
    expect(await shownAfter(status, body, () => press(host, 'Change amount'))).toBe(
      'We couldn’t change the amount. Try again.',
    );
  });

  it('shows why a monthly gift could not be cancelled, or its card not updated', async () => {
    const reason = 'The payment provider did not confirm the cancellation. Try again in a minute.';
    const host = pledgeCard();
    expect(await shownAfter(412, answer(reason), () => press(host, 'Cancel monthly gift'))).toBe(reason);
    fixture.detectChanges();
    expect(await shownAfter(429, answer(TOO_MANY), () => press(host, 'Update card'))).toBe(TOO_MANY);
  });

  it('shows why the address, a preference or a yard sign was not saved', async () => {
    const form = render(DonorAddressForm, { token: 'tok1', address: ADDRESS, addressShared: false });
    expect(await shownAfter(400, answer('Street, city and country are required.'), () => press(form, 'Save'))).toBe(
      'Street, city and country are required.',
    );

    const preferences = render(DonorPreferences, {
      token: 'tok1',
      emailSuppressed: false,
      subscriptions: [{ campaign_id: 'c1', campaign_name: 'Main office', status: 'subscribed' }],
    });
    expect(await shownAfter(429, answer(TOO_MANY), () => preferences.querySelector('input')?.click())).toBe(TOO_MANY);

    const involved = render(DonorGetInvolved, { token: 'tok1', volunteerInterest: false, yardSign: null });
    expect(await shownAfter(429, answer(TOO_MANY), () => press(involved, 'ard sign'))).toBe(TOO_MANY);
  });

  it('does not blame the connection when the server refuses an email address', async () => {
    fetchMock.mockResolvedValue(new Response(answer('Enter a valid email address.'), { status: 400 }));
    const host = render(DonorLinkRequestPage, {});
    const input = host.querySelector('input');
    if (!input) throw new Error('The page has no email field');
    input.value = 'dana@example.com';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    host.querySelector('button')?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.textContent).toContain('Enter a valid email address.');
    });
  });

  const DOCUMENT = { id: 'r1', kind: 'per_gift', number: 'R-1', year: 2026, pdf_ready: true };
  const SUBSCRIBED = { campaign_id: 'c1', campaign_name: 'Main office', status: 'subscribed' };
  const NOT_YET = { volunteerInterest: false, yardSign: null };
  const changed = { ...ADDRESS, street: ' 2 Side St ' };
  const box = (host: HTMLElement): HTMLInputElement | null => host.querySelector('input');

  /** What the donor does, and the one request it must send. */
  const ACTIONS: {
    what: string;
    component: Type<unknown>;
    inputs: Record<string, unknown>;
    act: (host: HTMLElement) => void;
    path: string;
    body?: unknown;
  }[] = [
    {
      what: 'a new monthly amount',
      component: DonorPledgeCard,
      inputs: { orgName: 'Riverdale Campaign', pledge: PLEDGE },
      act: (host) => press(host, 'Change amount'),
      path: '/pledges/pl1/amount',
      body: { monthly_amount_cents: 50_000 },
    },
    {
      what: 'the end of a monthly gift',
      component: DonorPledgeCard,
      inputs: { orgName: 'Riverdale Campaign', pledge: PLEDGE },
      act: (host) => press(host, 'Cancel monthly gift'),
      path: '/pledges/pl1/cancel',
      body: {},
    },
    {
      what: 'the address',
      component: DonorAddressForm,
      inputs: { address: changed, addressShared: false },
      act: (host) => press(host, 'Save'),
      path: '/address',
      body: { ...changed, street: '2 Side St' },
    },
    {
      what: 'an end to email',
      component: DonorPreferences,
      inputs: { emailSuppressed: false, subscriptions: [SUBSCRIBED] },
      act: (host) => box(host)?.click(),
      path: '/subscriptions/c1',
      body: { status: 'unsubscribed' },
    },
    {
      what: 'the wish to get email again',
      component: DonorPreferences,
      inputs: { emailSuppressed: false, subscriptions: [{ ...SUBSCRIBED, status: 'unsubscribed' }] },
      act: (host) => box(host)?.click(),
      path: '/subscriptions/c1',
      body: { status: 'subscribed' },
    },
    {
      what: 'the wish for a yard sign',
      component: DonorGetInvolved,
      inputs: NOT_YET,
      act: (host) => press(host, 'Request a yard sign'),
      path: '/yard-sign',
      body: {},
    },
    {
      what: 'the wish to volunteer',
      component: DonorGetInvolved,
      inputs: NOT_YET,
      act: (host) => [...host.querySelectorAll('button')].find((b) => !/yard sign/.test(b.textContent ?? ''))?.click(),
      path: '/volunteer-interest',
      body: {},
    },
    {
      what: 'the request for a document',
      component: DonorGivingHistory,
      inputs: { donations: [], receipts: [DOCUMENT] },
      act: (host) => press(host, 'Download PDF'),
      path: '/receipts/r1/download',
    },
  ];

  it.each(ACTIONS)('sends $what once', async ({ component, inputs, act, path, body }) => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fetchMock.mockImplementation((): unknown => Promise.resolve(new Response('{"status":"subscribed","url":"/d/1"}')));
    // An icon that appears is fetched too.
    const sent = () =>
      (fetchMock.mock.calls as [string, RequestInit | undefined][]).filter(([url]) => url.includes('/donor-portal/'));
    act(render(component, { token: 'tok1', ...inputs }));
    await vi.waitFor(() => expect(sent()).not.toEqual([]));
    await fixture.whenStable();
    expect(sent()).toHaveLength(1);
    const [[url, init] = ['', undefined]] = sent();
    expect(new URL(url, 'https://donor.test').pathname).toBe(`/api/donor-portal/tok1${path}`);
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toEqual(body);
  });

  it.each(ACTIONS)('says that the link has ended when it no longer takes $what', async ({ component, inputs, act }) => {
    const showError = vi.spyOn(TestBed.inject(AlertService), 'showError');
    const ended = vi.fn();
    fetchMock.mockResolvedValue(new Response(answer('Not found'), { status: 404 }));
    const host = render(component, { token: 'tok1', ...inputs });
    (fixture.componentInstance as DonorPledgeCard).linkDead.subscribe(ended);
    act(host);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
    expect(showError).not.toHaveBeenCalled();
  });

  it('keeps an incomplete address on the page and sends nothing', () => {
    const host = render(DonorAddressForm, { token: 'tok1', address: { ...ADDRESS, city: '' }, addressShared: false });
    press(host, 'Save');
    expect(fetchMock).not.toHaveBeenCalled();
    expect([...host.querySelectorAll('input')].map((input) => input.value)).toContain('1 Main St');
  });

  it('puts an email preference back when it could not be saved', async () => {
    const host = render(DonorPreferences, { token: 'tok1', emailSuppressed: false, subscriptions: [SUBSCRIBED] });
    await shownAfter(500, answer(''), () => {
      box(host)?.click();
      fixture.detectChanges();
      expect(box(host)?.checked).toBe(false);
    });
    fixture.detectChanges();
    expect(box(host)?.checked).toBe(true);
  });

  it('shows a cancelled monthly gift as cancelled, with nothing left to change', async () => {
    fetchMock.mockResolvedValue(new Response('{"status":"cancelled"}'));
    const host = pledgeCard();
    press(host, 'Cancel monthly gift');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.textContent).toContain('Cancelled');
    });
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('opens no document while its PDF is being prepared', async () => {
    const open = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const showInfo = vi.spyOn(TestBed.inject(AlertService), 'showInfo');
    const host = render(DonorGivingHistory, { token: 'tok1', donations: [], receipts: [DOCUMENT] });
    fetchMock.mockResolvedValueOnce(new Response('{"status":"pending"}'));
    press(host, 'Download PDF');
    await vi.waitFor(() => expect(showInfo).toHaveBeenCalledTimes(1));
    expect(open).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response('{"url":"/api/files/1"}'));
    press(host, 'Download PDF');
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect((open.mock.contexts[0] as HTMLAnchorElement).pathname).toBe('/api/files/1');
  });
});
