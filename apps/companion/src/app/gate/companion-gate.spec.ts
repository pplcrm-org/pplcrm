import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanionGate } from './companion-gate';
import { CompanionApiError, CompanionSessionService } from './companion-api';

/**
 * The verify + approve gate both companions sit behind (/t/:token canvassing and
 * /r/:token deliveries). The server's GET /access answer is the whole state machine —
 * the gate renders whatever state comes back and only projects the app on 'ready' —
 * so these tests pin each state as the volunteer experiences it: which screen shows,
 * which API call each tap makes, and that a failure never advances or wedges the gate.
 */
@Component({
  imports: [CompanionGate],
  template: `
    <pc-companion-gate kind="turf" token="tok-1" (ready)="onReady()">
      <p>THE COMPANION APP CONTENT</p>
    </pc-companion-gate>
  `,
})
class HostCmp {
  public readyCount = 0;

  public onReady(): void {
    this.readyCount++;
  }
}

describe('CompanionGate', () => {
  const getAccess = vi.fn();
  const verifyStart = vi.fn();
  const verifyConfirm = vi.fn();
  const joinStart = vi.fn();
  const sessionToken = signal<string | null>(null);

  const fixtures: ComponentFixture<unknown>[] = [];

  beforeEach(() => {
    getAccess.mockReset();
    verifyStart.mockReset();
    verifyConfirm.mockReset();
    joinStart.mockReset();
    sessionToken.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: CompanionSessionService,
          useValue: { getAccess, verifyStart, verifyConfirm, joinStart, sessionToken },
        },
      ],
    });
  });

  afterEach(() => {
    // Destroy runs the DestroyRef cleanup that clears the approval poll and the
    // resend-cooldown intervals — otherwise a timer leaks into the next test.
    while (fixtures.length) fixtures.pop()?.destroy();
  });

  async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function createGate(kind: string, token: string | null): Promise<ComponentFixture<CompanionGate>> {
    const fixture = TestBed.createComponent(CompanionGate);
    fixtures.push(fixture);
    fixture.componentRef.setInput('kind', kind);
    fixture.componentRef.setInput('token', token);
    await settle(fixture);
    return fixture;
  }

  function buttonByText(fixture: ComponentFixture<unknown>, text: string): HTMLButtonElement {
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const match = buttons.find((b) => (b.textContent ?? '').includes(text));
    if (!match) throw new Error(`No button containing "${text}"`);
    return match;
  }

  it('asks the server about the link and shows the verify-code step for an unverified device', async () => {
    getAccess.mockResolvedValue({
      state: 'need_verification',
      volunteerName: 'Jordan',
      organizationName: 'Riverside',
      contacts: [
        { channel: 'email', masked: 'j•••@example.com' },
        { channel: 'sms', masked: '•••••1234' },
      ],
    });

    const fixture = await createGate('turf', 'tok-1');

    expect(getAccess).toHaveBeenCalledWith('turf', 'tok-1');
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Hi Jordan. Let’s confirm it’s you');
    expect(text).toContain('Email a code to j•••@example.com');
    expect(text).toContain('Text a code to •••••1234');
  });

  it('sends the code over the tapped channel and swaps to the code-entry form', async () => {
    getAccess.mockResolvedValue({
      state: 'need_verification',
      contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
    });
    verifyStart.mockResolvedValue({ masked: 'j•••@example.com' });

    const fixture = await createGate('turf', 'tok-1');
    buttonByText(fixture, 'Email a code').click();
    await settle(fixture);

    expect(verifyStart).toHaveBeenCalledWith('turf', 'tok-1', 'email');
    expect(fixture.nativeElement.textContent).toContain('Enter the 6-digit code sent to j•••@example.com');
  });

  it('confirming a code on an approved volunteer opens the gate and emits ready', async () => {
    getAccess.mockResolvedValue({
      state: 'need_verification',
      contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
    });
    verifyStart.mockResolvedValue({ masked: 'j•••@example.com' });
    verifyConfirm.mockResolvedValue({ status: 'ready', sessionToken: 'sess-1', expiresAt: '2099-01-01T00:00:00Z' });

    const fixture = await createGate('turf', 'tok-1');
    const component = fixture.componentInstance;
    const readySpy = vi.fn();
    component.ready.subscribe(readySpy);

    buttonByText(fixture, 'Email a code').click();
    await settle(fixture);
    component['codeValue'] = '123456';
    await component['confirm'](new Event('submit'));
    await settle(fixture);

    expect(verifyConfirm).toHaveBeenCalledWith('turf', 'tok-1', '123456');
    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.textContent).not.toContain('confirm it’s you');
  });

  it('confirming a code on a not-yet-approved volunteer parks on the waiting-for-approval screen', async () => {
    getAccess.mockResolvedValue({
      state: 'need_verification',
      organizerName: 'Sam Chen',
      contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
    });
    verifyStart.mockResolvedValue({ masked: 'j•••@example.com' });
    verifyConfirm.mockResolvedValue({
      status: 'pending_approval',
      sessionToken: 'sess-1',
      expiresAt: '2099-01-01T00:00:00Z',
    });

    const fixture = await createGate('turf', 'tok-1');
    const component = fixture.componentInstance;
    const readySpy = vi.fn();
    component.ready.subscribe(readySpy);

    buttonByText(fixture, 'Email a code').click();
    await settle(fixture);
    component['codeValue'] = '123456';
    await component['confirm'](new Event('submit'));
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('You’re verified, waiting for approval');
    expect(readySpy).not.toHaveBeenCalled();
  });

  it('an invalid or expired code shows the error and stays on code entry', async () => {
    getAccess.mockResolvedValue({
      state: 'need_verification',
      contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
    });
    verifyStart.mockResolvedValue({ masked: 'j•••@example.com' });
    verifyConfirm.mockRejectedValue(new CompanionApiError('That code is not right. Try again.', 400));

    const fixture = await createGate('turf', 'tok-1');
    const component = fixture.componentInstance;
    const readySpy = vi.fn();
    component.ready.subscribe(readySpy);

    buttonByText(fixture, 'Email a code').click();
    await settle(fixture);
    component['codeValue'] = '123456';
    await component['confirm'](new Event('submit'));
    await settle(fixture);

    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('That code is not right. Try again.');
    expect(text).toContain('Enter the 6-digit code sent to j•••@example.com');
    expect(readySpy).not.toHaveBeenCalled();

    // The message is about the refused code, so it goes when a digit is corrected.
    const field: HTMLInputElement = fixture.nativeElement.querySelector('pc-code-input input');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    field.value = '123457';
    field.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('That code is not right');
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(component['codeValue']).toBe('123457');
  });

  it('a device that already holds a valid approved session skips the gate entirely', async () => {
    getAccess.mockResolvedValue({ state: 'ready' });

    const fixture = TestBed.createComponent(HostCmp);
    fixtures.push(fixture);
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('THE COMPANION APP CONTENT');
    expect(fixture.componentInstance.readyCount).toBe(1);
    expect(verifyStart).not.toHaveBeenCalled();
    expect(verifyConfirm).not.toHaveBeenCalled();
  });

  it('a rejected or expired session falls back to the verify step instead of wedging', async () => {
    // The server is the authority: a device whose session was revoked simply gets
    // need_verification back, and the gate must re-run the code flow, not show the app.
    getAccess.mockResolvedValue({
      state: 'need_verification',
      contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
    });

    const fixture = TestBed.createComponent(HostCmp);
    fixtures.push(fixture);
    await settle(fixture);

    expect(fixture.nativeElement.textContent).not.toContain('THE COMPANION APP CONTENT');
    expect(fixture.nativeElement.textContent).toContain('Let’s confirm it’s you');
    expect(fixture.componentInstance.readyCount).toBe(0);
  });

  it('a dead link names the organizer to contact', async () => {
    getAccess.mockResolvedValue({ state: 'dead', organizerName: 'Sam Chen' });

    const fixture = await createGate('turf', 'tok-dead');

    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('This link isn’t active');
    expect(text).toContain('Ask Sam Chen to send you a new one');
  });

  // S6:FIELD-2: this page has no sign-in field, so it must not tell the volunteer to sign in on it.
  it('a dead link on a signed-in phone leads to the results that wait there', async () => {
    getAccess.mockResolvedValue({ state: 'dead' });
    sessionToken.set('session-1');

    const fixture = await createGate('turf', 'tok-dead');
    fixture.componentRef.setInput('waiting', 1);
    await settle(fixture);

    const link: HTMLAnchorElement | null = fixture.nativeElement.querySelector('a');
    expect(link?.textContent).toContain('Continue where you left off');
    expect(link?.getAttribute('href')).toBe('/canvass');
    const banner: string = fixture.nativeElement.querySelector('[role="status"]')?.textContent ?? '';
    expect(banner).toContain('1 result is waiting on this phone');
    expect(banner).toContain('Continue where you left off');
    expect(banner).not.toContain('sign in here');
  });

  it('a dead link on a signed-out phone does not claim that the volunteer can sign in there', async () => {
    getAccess.mockResolvedValue({ state: 'dead' });

    const fixture = await createGate('turf', 'tok-dead');
    fixture.componentRef.setInput('waiting', 2);
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('a')).toBeNull();
    const banner: string = fixture.nativeElement.querySelector('[role="status"]')?.textContent ?? '';
    expect(banner).toContain('2 results are waiting on this phone');
    expect(banner).not.toContain('sign in here');
  });

  // field2-7: with no personal link there is no link to replace, so say how to get back in.
  it('a signed-out phone with no personal link is pointed at the join code page', async () => {
    getAccess.mockResolvedValue({ state: 'dead' });

    const fixture = await createGate('session', null);
    fixture.componentRef.setInput('waiting', 2);
    await settle(fixture);

    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('You’re signed out');
    expect(text).not.toContain('This link isn’t active');
    expect(fixture.nativeElement.querySelector('a')?.getAttribute('href')).toBe('/');
    const banner: string = fixture.nativeElement.querySelector('[role="status"]')?.textContent ?? '';
    expect(banner).toContain('2 results are waiting on this phone');
    expect(banner).not.toContain('sign in here');
  });

  it('an unassigned link asks the organizer to re-send it', async () => {
    getAccess.mockResolvedValue({ state: 'unassigned' });

    const fixture = await createGate('turf', 'tok-1');

    expect(fixture.nativeElement.textContent).toContain('This link isn’t ready yet');
  });

  it('an unreachable server shows the retry screen, never the dead-link screen', async () => {
    getAccess.mockResolvedValue({ state: 'unreachable' });

    const fixture = await createGate('turf', 'tok-1');

    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('We couldn’t open this page');
    expect(text).not.toContain('This link isn’t active');
  });

  it('an offline poll tick never demotes the waiting-for-approval screen', async () => {
    getAccess.mockResolvedValue({ state: 'pending_approval', organizerName: 'Sam Chen' });

    const fixture = await createGate('turf', 'tok-1');
    expect(fixture.nativeElement.textContent).toContain('You’re verified, waiting for approval');

    getAccess.mockResolvedValue({ state: 'unreachable' });
    await fixture.componentInstance['checkNow']();
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('You’re verified, waiting for approval');
    expect(fixture.nativeElement.textContent).not.toContain('We couldn’t open this page');
  });

  it('the QR-join identity step hands back a claim that the code entry then verifies with', async () => {
    getAccess.mockResolvedValue({
      state: 'need_identity',
      organizationName: 'Riverside',
      joiningLabel: 'Maple Ward — turf 3',
    });
    joinStart.mockResolvedValue({ claim: 'claim-1', channel: 'email', masked: 'd•••@example.com' });
    verifyConfirm.mockResolvedValue({ status: 'pending_approval', sessionToken: 's', expiresAt: '2099-01-01' });

    const fixture = await createGate('join', 'JOINCODE1');
    const component = fixture.componentInstance;

    expect(fixture.nativeElement.textContent).toContain('You’ll be helping with Maple Ward — turf 3');

    component['joinName'] = 'Dana Whitfield';
    component['joinContact'] = 'dana@example.com';
    await component['submitIdentity'](new Event('submit'));
    await settle(fixture);

    expect(joinStart).toHaveBeenCalledWith({
      code: 'JOINCODE1',
      first_name: 'Dana',
      last_name: 'Whitfield',
      email: 'dana@example.com',
    });
    expect(fixture.nativeElement.textContent).toContain('Enter the 6-digit code sent to d•••@example.com');

    component['codeValue'] = '654321';
    await component['confirm'](new Event('submit'));

    // The claim, not the join code, is the credential from here on.
    expect(verifyConfirm).toHaveBeenCalledWith('join', 'claim-1', '654321');
  });

  describe('in an unpaid demo workspace', () => {
    const NOTICE =
      'This workspace is in demo mode, so use the demo code: 123456. No email or text will be sent to you.';
    const text = (fixture: ComponentFixture<unknown>): string =>
      (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');

    it('a join link shows the demo code from the start and never says that a code was sent', async () => {
      getAccess.mockResolvedValue({ state: 'need_identity', demo_code: '123456' });
      joinStart.mockResolvedValue({ claim: 'c', channel: 'sms', masked: '•••0142', demo_code: '123456' });
      const fixture = await createGate('join', 'JOINCODE1');
      expect(text(fixture)).toContain(NOTICE);
      expect(text(fixture)).not.toMatch(/send a|send me/i);

      fixture.componentInstance['joinName'] = 'Dana';
      fixture.componentInstance['joinContact'] = '613 555 0142';
      await fixture.componentInstance['submitIdentity'](new Event('submit'));
      await settle(fixture);

      expect(text(fixture)).toContain(NOTICE);
      expect(text(fixture)).not.toMatch(/code sent to|resend|use your email/i);
    });

    it('a personal link does not offer to email or text a code', async () => {
      getAccess.mockResolvedValue({
        state: 'need_verification',
        demo_code: '123456',
        contacts: [{ channel: 'email', masked: 'j•••@example.com' }],
      });
      const fixture = await createGate('turf', 'tok-1');
      expect(text(fixture)).toContain(NOTICE);
      expect(text(fixture)).not.toMatch(/email a code|text a code/i);
      expect(buttonByText(fixture, 'Continue as j•••@example.com')).toBeTruthy();
    });
  });

  describe('when a code can’t go by text', () => {
    const NO_TEXTS = 'We can’t send codes by text right now. Use your email address instead.';
    const alert = (fixture: ComponentFixture<unknown>): string =>
      fixture.nativeElement.querySelector('[role="alert"]')?.textContent ?? '';
    const contactField = (fixture: ComponentFixture<unknown>): HTMLInputElement | null =>
      fixture.nativeElement.querySelector('input[name="contact"]');
    async function join(fixture: ComponentFixture<CompanionGate>, contact: string): Promise<void> {
      fixture.componentInstance['joinName'] = 'Dana';
      fixture.componentInstance['joinContact'] = contact;
      await fixture.componentInstance['submitIdentity'](new Event('submit'));
      await settle(fixture);
    }

    it('the sign-up form stays, says why, and does not say that a code was sent', async () => {
      getAccess.mockResolvedValue({ state: 'need_identity' });
      joinStart.mockRejectedValueOnce(new CompanionApiError(NO_TEXTS, 429));
      const fixture = await createGate('join', 'JOINCODE1');
      await join(fixture, '613 555 0142');

      expect(alert(fixture)).toContain(NO_TEXTS);
      expect(contactField(fixture)).not.toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain('Enter the 6-digit code');

      joinStart.mockResolvedValueOnce({ claim: 'claim-2', channel: 'email', masked: 'd•••@example.com' });
      await join(fixture, 'dana@example.com');
      expect(fixture.nativeElement.textContent).toContain('Enter the 6-digit code sent to d•••@example.com');
    });

    it('someone who joined with a mobile number can go back and give an email address', async () => {
      getAccess.mockResolvedValue({ state: 'need_identity' });
      joinStart.mockResolvedValueOnce({ claim: 'claim-1', channel: 'sms', masked: '•••0142' });
      const fixture = await createGate('join', 'JOINCODE1');
      await join(fixture, '613 555 0142');
      verifyStart.mockRejectedValueOnce(new CompanionApiError(NO_TEXTS, 429));
      await fixture.componentInstance['send']('sms');
      await settle(fixture);
      expect(alert(fixture)).toContain(NO_TEXTS);

      buttonByText(fixture, 'Use your email instead').click();
      await settle(fixture);
      expect(contactField(fixture)?.value).toBe('');
      expect(alert(fixture)).toBe('');

      joinStart.mockResolvedValueOnce({ claim: 'claim-2', channel: 'email', masked: 'd•••@example.com' });
      await join(fixture, 'dana@example.com');
      verifyConfirm.mockResolvedValue({ status: 'pending_approval', sessionToken: 's', expiresAt: '2099-01-01' });
      fixture.componentInstance['codeValue'] = '654321';
      await fixture.componentInstance['confirm'](new Event('submit'));
      expect(verifyConfirm).toHaveBeenCalledWith('join', 'claim-2', '654321');
    });

    it('a personal link still offers the email', async () => {
      getAccess.mockResolvedValue({
        state: 'need_verification',
        contacts: [
          { channel: 'email', masked: 'j•••@example.com' },
          { channel: 'sms', masked: '•••1234' },
        ],
      });
      verifyStart.mockRejectedValueOnce(new CompanionApiError('Get the code by email instead.', 429));
      const fixture = await createGate('turf', 'tok-1');
      buttonByText(fixture, 'Text a code').click();
      await settle(fixture);
      expect(alert(fixture)).toContain('Get the code by email instead.');

      verifyStart.mockResolvedValueOnce({ masked: 'j•••@example.com' });
      buttonByText(fixture, 'Email a code').click();
      await settle(fixture);
      expect(fixture.nativeElement.textContent).toContain('Enter the 6-digit code sent to j•••@example.com');
    });
  });

  it('tells a new person that a full link needs replacing, and still lets someone who joined sign in', async () => {
    getAccess.mockResolvedValue({ state: 'need_identity', organizerName: 'Avery', full: true });
    const fixture = await createGate('join', 'JOINCODE1');
    expect(fixture.nativeElement.textContent).toContain(
      'This link is full for new volunteers. Ask Avery for a new one.',
    );
    expect(fixture.nativeElement.querySelector('input[name="contact"]')).not.toBeNull();
  });

  // A04-8: the link of an archived campaign showed the ordinary sign-up form.
  it('says that the campaign is closed, and still lets an approved volunteer sign in', async () => {
    getAccess.mockResolvedValue({ state: 'need_identity', organizerName: 'Avery', closed: true });
    const fixture = await createGate('join', 'JOINCODE1');
    const text = String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');
    expect(text).toContain('This campaign is closed and takes no new volunteers. Ask Avery for a new link.');
    expect(fixture.nativeElement.querySelector('input[name="contact"]')).not.toBeNull();
  });

  it.each([
    ['an email address without its ending', 'dana@example', 'complete email address'],
    ['an email address without the @', 'dana.example.com', 'complete email address'],
    ['a mobile number without the area code', '555-0142', 'complete mobile number'],
  ])('does not ask the server for a code for %s, and says what is missing', async (_case, contact, message) => {
    getAccess.mockResolvedValue({ state: 'need_identity' });
    const fixture = await createGate('join', 'JOINCODE1');
    fixture.componentInstance['joinName'] = 'Dana';
    fixture.componentInstance['joinContact'] = contact;
    await fixture.componentInstance['submitIdentity'](new Event('submit'));
    await settle(fixture);
    expect(joinStart).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(message);
  });

  it('shows the reason when the link filled up before the code was entered', async () => {
    getAccess.mockResolvedValue({ state: 'need_identity' });
    joinStart.mockResolvedValue({ claim: 'claim-1', channel: 'email', masked: 'd•••@example.com' });
    const reason = 'This link is full. Ask your organizer for a new one.';
    verifyConfirm.mockRejectedValue(new CompanionApiError(reason, 409));
    const fixture = await createGate('join', 'JOINCODE1');
    const component = fixture.componentInstance;
    component['joinName'] = 'Dana';
    component['joinContact'] = 'dana@example.com';
    await component['submitIdentity'](new Event('submit'));
    component['codeValue'] = '654321';
    await component['confirm'](new Event('submit'));
    await settle(fixture);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(reason);
  });
});
