import type { Type } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DonorAddressForm } from './donor-address-form';
import { DonorGetInvolved } from './donor-get-involved';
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
      'We could not change the amount. Try again.',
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
});
