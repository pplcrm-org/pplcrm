import { Component, input, output } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanionSessionService } from '../gate/companion-api';
import { CompanionGate } from '../gate/companion-gate';
import { CheckinPage } from './checkin-page';
import { CHECKIN_COPY_KEY } from './checkin-storage';
import { CHECKIN_CODE, CHECKIN_SESSION, CheckinServer, guest } from './checkin-test-server';

/** Stands in for the volunteer gate, which has its own specs. The test decides when it lets the device through. */
@Component({ selector: 'pc-companion-gate', template: '<p data-gate>gate</p>' })
class GateStub {
  public readonly kind = input<string>();
  public readonly token = input<string | null>(null);
  public readonly waiting = input(0);
  public readonly openOffline = input<(() => boolean) | null>(null);
  public readonly ready = output<void>();
  public readonly refused = output<void>();
}

/** Event check-in as the door volunteer meets it on the phone. */
describe('CheckinPage', () => {
  let server: CheckinServer;
  let fixture: ComponentFixture<CheckinPage>;
  let host: HTMLElement;
  const navigate = vi.fn();
  const clearSession = vi.fn();
  const endSession = vi.fn();
  const sessionToken = vi.fn<() => string | null>();

  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const text = (): string => (host.textContent ?? '').replace(/\s+/g, ' ');
  const rowOf = (name: string): HTMLElement => {
    const found = [...host.querySelectorAll<HTMLElement>('li')].find((each) => each.textContent?.includes(name));
    if (!found) throw new Error(`no row for ${name} in: ${text()}`);
    return found;
  };
  const buttonIn = (within: HTMLElement, label: string): HTMLButtonElement => {
    const found = [...within.querySelectorAll('button')].find((each) => each.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`no button "${label}" in: ${within.textContent}`);
    return found;
  };
  const gate = (): GateStub => fixture.debugElement.children[0]?.componentInstance as GateStub;

  async function click(within: HTMLElement, label: string): Promise<void> {
    buttonIn(within, label).click();
    await settle();
  }

  async function type(name: string, value: string): Promise<void> {
    const field = host.querySelector<HTMLInputElement>(`[name="${name}"]`);
    if (!field) throw new Error(`no field ${name}`);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  }

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(CheckinPage);
    fixture.componentRef.setInput('code', CHECKIN_CODE);
    host = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  async function openList(): Promise<void> {
    await open();
    gate().ready.emit();
    await settle();
  }

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-06T18:30:00Z'));
    vi.resetAllMocks();
    server = new CheckinServer();
    vi.stubGlobal('fetch', server.fetch);
    sessionToken.mockReturnValue(CHECKIN_SESSION);
    navigate.mockResolvedValue(true);
    endSession.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: CompanionSessionService, useValue: { sessionToken, clearSession, endSession } },
        { provide: Router, useValue: { navigate } },
      ],
    });
    TestBed.overrideComponent(CheckinPage, {
      remove: { imports: [CompanionGate] },
      add: { imports: [GateStub] },
    });
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows no guest before the volunteer gate has let the device through', async () => {
    await open();

    expect(host.querySelector('[data-gate]')).not.toBeNull();
    expect(text()).not.toContain('Maria');
    expect(server.reads).toBe(0);
  });

  it('shows the event, the guests and how many have arrived', async () => {
    server.checkInElsewhere('2', 'Priya Nair', '2026-06-06T18:20:00.000Z');
    await openList();

    expect(text()).toContain('Spring gala');
    expect(text()).toContain('1 of 3 arrived');
    expect(rowOf('Sam Okafor').textContent).toContain('checked in by Priya Nair');
    // Somebody else's check-in is not this volunteer's to undo.
    expect(rowOf('Sam Okafor').querySelector('button')).toBeNull();
  });

  it('marks a guest as arrived with one tap and takes it back with Undo', async () => {
    await openList();

    await click(rowOf('Maria Lopez'), 'Check in');
    expect(text()).toContain('1 of 3 arrived');
    expect(server.guestById('1')?.status).toBe('attended');

    await click(rowOf('Maria Lopez'), 'Undo');
    expect(text()).toContain('0 of 3 arrived');
    expect(server.guestById('1')?.status).toBe('registered');
  });

  it('checks a guest in with no connection and says that it is saved on the phone', async () => {
    await openList();
    server.state = 'down';

    await click(rowOf('Maria Lopez'), 'Check in');

    expect(text()).toContain('1 of 3 arrived');
    expect(text()).toContain('No connection. 1 change is saved on this phone');
    expect(rowOf('Maria Lopez').textContent).toContain('saved on this phone');
    expect(server.guestById('1')?.status).toBe('registered');
  });

  it('narrows the list as a name is typed and offers a walk-in when nobody matches', async () => {
    await openList();

    await type('search', 'oka');
    expect(text()).toContain('Sam Okafor');
    expect(text()).not.toContain('Maria Lopez');

    await type('search', 'Noor Haddad');
    expect(text()).toContain('No guest matches “Noor Haddad”');
    await click(host, 'Add “Noor Haddad” as a walk-in');
    expect(host.querySelector<HTMLInputElement>('[name="first_name"]')?.value).toBe('Noor');
    expect(host.querySelector<HTMLInputElement>('[name="last_name"]')?.value).toBe('Haddad');
  });

  it('adds a walk-in with a name only, as arrived', async () => {
    await openList();
    await click(host, 'Add a walk-in');
    await type('first_name', 'Noor');
    host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();

    expect(text()).toContain('1 of 4 arrived');
    expect(server.guests.filter((entry) => entry.first_name === 'Noor')).toHaveLength(1);
  });

  it('asks for a first name before it adds a walk-in', async () => {
    await openList();
    await click(host, 'Add a walk-in');
    host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();

    expect(text()).toContain('Enter a first name.');
    expect(server.posts).toHaveLength(0);
  });

  it('warns that the event is full and will not add a walk-in', async () => {
    server.capacity = 3;
    await openList();

    expect(text()).toContain('The event is full: 3 of 3 places are taken.');
    await click(host, 'Add a walk-in');
    expect(text()).toContain('The event is full, so a walk-in cannot be added.');
    expect(buttonIn(host, 'Add and check in').disabled).toBe(true);
  });

  it('asks before it checks in a guest who cancelled when the event is full', async () => {
    server.capacity = 3;
    server.guests.push(guest('4', 'Ivo', 'Marsh', { status: 'cancelled' }));
    await openList();

    await click(rowOf('Ivo Marsh'), 'Check in');
    expect(text()).toContain('Ivo Marsh cancelled, and the event is full. Check in anyway?');
    expect(server.posts).toHaveLength(0);

    await click(rowOf('Ivo Marsh'), 'Check in anyway');
    expect(server.posts[0]?.ops[0]).toMatchObject({ payload: { registration_id: '4', over_capacity: true } });
    expect(server.guestById('4')?.status).toBe('attended');
  });

  it('says who checked a guest in first when this phone was second', async () => {
    await openList();
    server.state = 'down';
    await click(rowOf('Maria Lopez'), 'Check in');
    server.checkInElsewhere('1', 'Priya Nair', '2026-06-06T18:20:00.000Z');

    server.state = 'up';
    window.dispatchEvent(new Event('online'));
    await settle();
    await settle();

    expect(rowOf('Maria Lopez').textContent).toContain('checked in by Priya Nair');
  });

  it('removes the guest list and says so when staff have turned the link off', async () => {
    await openList();
    server.state = 404;

    await vi.advanceTimersByTimeAsync(30_000);
    await settle();

    expect(text()).toContain('This check-in link no longer works');
    expect(text()).not.toContain('Maria Lopez');
    expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
  });

  it('removes a guest list kept for a link the gate says does not work', async () => {
    await openList();
    fixture.destroy();
    expect(localStorage.getItem(CHECKIN_COPY_KEY)).not.toBeNull();

    await open();
    gate().refused.emit();

    expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
  });

  it('sends the volunteer back through the gate when the server no longer accepts the device', async () => {
    await openList();
    server.state = 401;

    await vi.advanceTimersByTimeAsync(30_000);
    await settle();

    expect(clearSession).toHaveBeenCalled();
    expect(host.querySelector('[data-gate]')).not.toBeNull();
    expect(text()).not.toContain('Maria Lopez');
  });

  it('will not end check-in on the phone while a check-in is still unsent', async () => {
    await openList();
    server.state = 'down';
    await click(rowOf('Maria Lopez'), 'Check in');

    await click(host, 'End check-in on this phone');

    expect(endSession).not.toHaveBeenCalled();
    expect(localStorage.getItem(CHECKIN_COPY_KEY)).not.toBeNull();
  });

  it('ends check-in on the phone: the guest list goes and the device is signed out', async () => {
    await openList();

    await click(host, 'End check-in on this phone');

    expect(endSession).toHaveBeenCalled();
    expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });
});
