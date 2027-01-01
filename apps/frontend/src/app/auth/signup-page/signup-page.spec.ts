import { Location } from '@angular/common';
import { Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ADDRESS_CHECK_PAUSE_MS } from 'apps/frontend/src/app/shared/workspace-address-check';
import { SignUpPage } from './signup-page';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * A change event carrying a real `<select>`, because every picker on this page narrows with
 * `instanceof HTMLSelectElement` before reading the value.
 *
 * The option has to be appended: setting `.value` on a `<select>` with no children silently
 * leaves it empty, so a stubbed element would make every one of these assertions pass by
 * accident — including the ones that are meant to prove an unknown value is rejected.
 */
function changeEventFromSelect(value: string): Event {
  const select = document.createElement('select');
  const option = document.createElement('option');
  option.value = value;
  select.appendChild(option);
  select.value = value;

  const event = new Event('change');
  Object.defineProperty(event, 'target', { value: select });
  return event;
}

/** A complete, valid step 1. Everything after step 1 is optional by design. */
const VALID_ACCOUNT = {
  organization: 'Acme Corp',
  slug: 'acme-corp',
  email: 'test@example.com',
  password: 'validPassword123',
  first_name: 'John',
  middle_names: '',
  last_name: 'Doe',
  terms: 'true',
  mode: null,
  data_region: 'any',
} as const;

@Component({ template: '' })
class EmptyPage {}

describe('SignUpPage', () => {
  let component: SignUpPage;
  let fixture: ComponentFixture<SignUpPage>;

  let mockAuthSvc: any;
  let mockAlertSvc: any;

  /** Fill step 1 the way a user would have to before any later step is reachable. */
  function fillAccount(overrides: Record<string, unknown> = {}): void {
    component['signUpData'].set({ ...VALID_ACCOUNT, ...overrides });
    fixture.detectChanges();
  }

  /** Walk to the last step with a chosen organization type, as a user clicking Continue would. */
  function walkToLastStep(mode = 'campaign'): void {
    fillAccount();
    component['next']();
    component['onModeChange'](changeEventFromSelect(mode));
    component['next']();
    fixture.detectChanges();
  }

  /** Puts the page in the document, because only a field in the document can hold the cursor. */
  function showPage(): HTMLElement {
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
  }

  function clickButton(text: string): void {
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
    const button = buttons.find((b) => b.textContent?.includes(text) && b.type === 'submit');
    if (!button) throw new Error(`No button "${text}"`);
    button.click();
  }

  /** The field a visible label belongs to. */
  function fieldLabelled(text: string): HTMLInputElement {
    const labels: HTMLLabelElement[] = Array.from(fixture.nativeElement.querySelectorAll('label[for]'));
    const label = labels.find((l) => l.textContent?.trim().startsWith(text));
    const field = label && fixture.nativeElement.querySelector(`[id="${label.htmlFor}"]`);
    if (!field) throw new Error(`No field labelled "${text}"`);
    return field;
  }

  /** The messages under the fields, in page order. */
  function messages(): string[] {
    const fields: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('[aria-invalid="true"]'));
    return fields.map((field) => {
      const ids = (field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      const texts = ids.map((id) => fixture.nativeElement.querySelector(`[id="${id}"]`)?.textContent?.trim());
      return texts.at(-1) ?? '';
    });
  }

  afterEach(() => fixture.nativeElement.remove());

  beforeEach(async () => {
    mockAuthSvc = {
      signUp: vi.fn().mockResolvedValue({ user: { first_name: 'John' }, approvalPending: false }),
      signUpBotCheckKey: vi.fn().mockResolvedValue(null),
      checkWorkspaceAddress: vi.fn((slug: string) => Promise.resolve({ available: true, slug })),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      alertList: vi.fn().mockReturnValue([]),
    };

    await TestBed.configureTestingModule({
      imports: [SignUpPage],
      providers: [
        provideRouter([{ path: '', component: EmptyPage }]),
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: AlertService, useValue: mockAlertSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SignUpPage);
    component = fixture.componentInstance;
  });

  describe('bot check', () => {
    it('sends nothing until the check has passed, then sends its token', async () => {
      component['botCheckKey'].set('site-key');
      fillAccount();

      await component.join();
      expect(mockAuthSvc.signUp).not.toHaveBeenCalled();
      expect(component['step']()).toBe(3);
      expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringMatching(/security check/));

      component['botCheckToken'].set('passed');
      await component.join();
      expect(mockAuthSvc.signUp).toHaveBeenCalledWith(expect.objectContaining({ bot_check_token: 'passed' }));
    });

    it('asks for a new token after a refused sign-up, because a token works once', async () => {
      let passed: (token: string) => void = () => undefined;
      const turnstile = {
        render: vi.fn((_element: HTMLElement, options: { callback: (token: string) => void }) => {
          passed = options.callback;
          return 'widget-1';
        }),
        reset: vi.fn(),
        remove: vi.fn(),
      };
      vi.stubGlobal('turnstile', turnstile);
      component['botCheckKey'].set('site-key');
      walkToLastStep();
      fixture.detectChanges();
      await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
      passed('first');
      mockAuthSvc.signUp.mockRejectedValueOnce(new Error('That email address is already in use.'));

      await component.join();
      expect(turnstile.reset).toHaveBeenCalledWith('widget-1');
      await component.join();
      expect(mockAuthSvc.signUp).toHaveBeenCalledTimes(1);

      passed('second');
      await component.join();
      expect(mockAuthSvc.signUp).toHaveBeenLastCalledWith(expect.objectContaining({ bot_check_token: 'second' }));
      vi.unstubAllGlobals();
    });

    it('is not needed while the check is off', async () => {
      fillAccount();
      await component.join();
      expect(mockAuthSvc.signUp).toHaveBeenCalledTimes(1);
      expect(mockAuthSvc.signUp.mock.calls[0][0]).not.toHaveProperty('bot_check_token');
    });
  });

  // ============================ STEP 1 — the only blocking step ============================

  it('should refuse to leave step 1 while the account fields are incomplete', () => {
    component['next']();

    expect(component['step']()).toBe(1);
    expect(mockAuthSvc.signUp).not.toHaveBeenCalled();
  });

  it('names what is missing at each field and moves the cursor to the first one', async () => {
    const page = showPage();
    expect(page.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);

    clickButton('Continue');
    await settle();

    expect(messages()).toEqual([
      'Enter your first name.',
      'Enter your organization’s name, or “Self” if you work alone.',
      'Enter an address.',
      'Enter your email address.',
      'Choose a password with at least 8 characters.',
    ]);
    expect(document.activeElement).toBe(fieldLabelled('First name'));
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  it('gives every field of step 1 a visible label and the name the browser fills it by', () => {
    showPage();

    expect(fieldLabelled('First name').getAttribute('autocomplete')).toBe('given-name');
    expect(fieldLabelled('Organization name').getAttribute('autocomplete')).toBe('organization');
    expect(fieldLabelled('Email address').getAttribute('autocomplete')).toBe('email');
    expect(fieldLabelled('Password').getAttribute('autocomplete')).toBe('new-password');
  });

  describe('the web address', () => {
    /** Types into a field the way a person does: the value, then the event the form listens for. */
    function type(label: string, value: string): void {
      const field = fieldLabelled(label);
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    }
    const status = (): string =>
      fixture.nativeElement.querySelector('[data-testid="address-status"]')?.textContent?.trim() ?? '';
    /** Long enough for the pause before the server is asked. */
    const afterThePause = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, ADDRESS_CHECK_PAUSE_MS + 50));
      fixture.detectChanges();
    };

    it('follows the organization name and says that it is available', async () => {
      showPage();
      expect(fixture.nativeElement.textContent).toContain('You can change it later in Workspace settings.');
      type('Organization name', 'Riverside Community Church');

      expect(fieldLabelled('Your web address').value).toBe('riverside-community-church');
      expect(fixture.nativeElement.textContent).toContain('.localhost');
      expect(status()).toBe('Checking…');

      await afterThePause();
      expect(mockAuthSvc.checkWorkspaceAddress.mock.calls).toEqual([['riverside-community-church']]);
      expect(status()).toBe('This address is available.');
    });

    it('says under the box that the suggested address is taken, before Continue is pressed', async () => {
      mockAuthSvc.checkWorkspaceAddress.mockResolvedValue({
        available: false,
        slug: 'riverside',
        message: 'That address is already in use. Try another.',
      });
      showPage();
      type('Organization name', 'Riverside');
      await afterThePause();

      expect(messages()).toEqual(['That address is already in use. Try another.']);
    });

    it('keeps an address the person wrote when the name changes, until they empty it', async () => {
      showPage();
      type('Organization name', 'Riverside Community Church');
      type('Your web address', 'riverside');
      type('Organization name', 'Riverside Community Church of Ottawa');
      expect(fieldLabelled('Your web address').value).toBe('riverside');

      type('Your web address', '');
      type('Organization name', 'Riverside');
      expect(fieldLabelled('Your web address').value).toBe('riverside');
    });

    it('says what is wrong with the writing, and does not leave the step', async () => {
      showPage();
      fillAccount();
      type('Your web address', 'riverside church');
      clickButton('Continue');
      await settle();

      expect(messages()).toEqual(['Use only letters, numbers and hyphens, with no hyphen at the start or the end.']);
      expect(component['step']()).toBe(1);
      expect(mockAuthSvc.checkWorkspaceAddress).not.toHaveBeenCalled();
    });

    it('does not leave the step with an address that is taken', async () => {
      mockAuthSvc.checkWorkspaceAddress.mockResolvedValue({
        available: false,
        slug: 'riverside',
        message: 'That address is already in use. Try another.',
      });
      showPage();
      fillAccount();
      type('Your web address', 'riverside');
      // Continue is pressed before the pause has passed: the step waits for the answer.
      clickButton('Continue');
      await settle();

      expect(mockAuthSvc.checkWorkspaceAddress).toHaveBeenCalledTimes(1);
      expect(messages()).toEqual(['That address is already in use. Try another.']);
      expect(component['step']()).toBe(1);
      expect(status()).toBe('');
    });

    it('goes on once the answer says the address is free', async () => {
      showPage();
      fillAccount();
      type('Your web address', 'riverside');
      clickButton('Continue');
      await settle();
      expect(component['step']()).toBe(2);
    });

    it('sends the address with the sign-up', async () => {
      walkToLastStep();
      await component.join();
      expect(mockAuthSvc.signUp).toHaveBeenCalledWith(expect.objectContaining({ slug: 'acme-corp' }));
    });

    it('returns to the first step when the address was taken in the meantime', async () => {
      mockAuthSvc.signUp.mockRejectedValue(new Error('That address is already in use. Try another.'));
      walkToLastStep();
      await component.join();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('That address is already in use. Try another.');
      expect(component['step']()).toBe(1);
    });
  });

  it('should move to step 2 once the account fields are filled', () => {
    fillAccount();

    component['next']();

    expect(component['step']()).toBe(2);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  // Reaching the submit with step 1 incomplete means the step rail was used to jump back, so
  // the user is sent to the step that actually needs work rather than shown a dead end.
  it('should block join and return to step 1 when the account fields are incomplete', async () => {
    component['step'].set(3);

    await component.join();

    expect(component['step']()).toBe(1);
    expect(mockAuthSvc.signUp).not.toHaveBeenCalled();
  });

  // ======================= The steps in the browser history =======================

  it('goes back to the previous step with the browser, and keeps the answers', async () => {
    TestBed.inject(Router).initialNavigation(); // listen to the browser's Back, as the app does
    showPage();
    fillAccount();
    clickButton('Continue');
    await settle();
    expect(TestBed.inject(Router).url).toBe('/?step=2');

    TestBed.inject(Location).back();
    await settle();

    expect(component['step']()).toBe(1);
    expect(fieldLabelled('First name').value).toBe('John');

    TestBed.inject(Location).forward();
    await settle();
    expect(component['step']()).toBe(2);
  });

  it('starts at step 1 when the page is opened at the address of a later step', async () => {
    showPage();

    await TestBed.inject(Router).navigateByUrl('/?step=3');
    await settle();

    expect(component['step']()).toBe(1);
    expect(TestBed.inject(Router).url).toBe('/');
  });

  // ======================= STEP 2 — what you organize, and the race =======================

  // The org type seeds starter tags, forms and the demo dataset inside the signup transaction,
  // so it has to be answered before the transaction runs. It is still not a wall: the step says
  // so and offers a skip, which leaves the server's own default to apply.
  it('should ask for the organization type before continuing, and name the skip', async () => {
    fillAccount();
    component['next']();
    showPage();

    clickButton('Continue');
    await settle();

    const select = fieldLabelled('What kind of organization is this?');
    expect(messages()).toEqual(['Choose what kind of organization this is, or press “Skip for now”.']);
    expect(select.getAttribute('aria-describedby')).toBe('signup-mode-error');
    expect(document.activeElement).toBe(select);
    expect(component['step']()).toBe(2);
    expect(component['submitAttempted']()).toBe(true);
  });

  it('should let the organization step be skipped without answering anything', () => {
    fillAccount();
    component['next']();

    component['skipOrganizationStep']();

    expect(component['step']()).toBe(3);
    expect(component['signUpData']().mode).toBeNull();
    expect(component['jurisdiction']()).toBeNull();
  });

  it('should ask a church no electoral questions at all', () => {
    fillAccount();
    component['next']();

    component['onModeChange'](changeEventFromSelect('church'));

    expect(component['isElectoral']()).toBe(false);
  });

  it('should ask a campaign about the office it is contesting', () => {
    fillAccount();
    component['next']();

    component['onModeChange'](changeEventFromSelect('campaign'));

    expect(component['isElectoral']()).toBe(true);
  });

  it('should render no electoral question on screen for a church', () => {
    fillAccount();
    component['next']();
    component['onModeChange'](changeEventFromSelect('church'));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('What you organize');
    expect(text).not.toContain('Which country?');
  });

  it('should render the country question on screen for a campaign', () => {
    fillAccount();
    component['next']();
    component['onModeChange'](changeEventFromSelect('campaign'));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Which country?');
    // Nothing below it until the country is answered.
    expect(text).not.toContain('Which level of government?');
  });

  it('should reveal the level of government only after a country is chosen', () => {
    fillAccount();
    component['next']();
    component['onModeChange'](changeEventFromSelect('campaign'));
    component['onCountryChange'](changeEventFromSelect('CA'));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Which level of government?');
    expect(text).toContain('Canada — federal');
  });

  it('should offer only the levels of government that exist in the chosen country', () => {
    component['onCountryChange'](changeEventFromSelect('CA'));
    expect(component['levels']()).toEqual(['ca_federal', 'ca_provincial', 'ca_municipal']);

    component['onCountryChange'](changeEventFromSelect('US'));
    expect(component['levels']()).toEqual(['us_federal', 'us_state', 'us_local']);
  });

  // "Somewhere else" is a real answer covering school boards, band councils and countries we do
  // not model, so it resolves straight to a jurisdiction rather than leaving the question open.
  it('should treat "somewhere else" as the other jurisdiction with no level to pick', () => {
    component['onCountryChange'](changeEventFromSelect('other'));

    expect(component['jurisdiction']()).toBe('other');
    expect(component['levels']()).toEqual([]);
  });

  // Only a US state legislature has two elected chambers drawn on two different maps.
  it('should ask which chamber only for a US state race', () => {
    component['onCountryChange'](changeEventFromSelect('US'));

    component['onLevelChange'](changeEventFromSelect('us_federal'));
    expect(component['showChamber']()).toBe(false);

    component['onLevelChange'](changeEventFromSelect('us_state'));
    expect(component['showChamber']()).toBe(true);
  });

  // Every seat in the House of Commons is contested in a riding, so offering at-large there
  // would be offering an answer that cannot be true.
  it('should offer at-large only where that jurisdiction has such seats', () => {
    component['onCountryChange'](changeEventFromSelect('CA'));
    component['onLevelChange'](changeEventFromSelect('ca_federal'));
    expect(component['showAtLarge']()).toBe(false);

    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_federal'));
    expect(component['showAtLarge']()).toBe(true);
  });

  it('should name the seat with the word the chosen region actually uses', () => {
    component['onCountryChange'](changeEventFromSelect('CA'));
    component['onLevelChange'](changeEventFromSelect('ca_provincial'));

    component['onOfficeRegionChange'](changeEventFromSelect('ON'));
    expect(component['seatLabel']()).toBe('Riding');

    component['onOfficeRegionChange'](changeEventFromSelect('AB'));
    expect(component['seatLabel']()).toBe('Constituency');
  });

  // Six states elect their single member of the US House statewide. There is no district there
  // to name, so at-large is offered already chosen and any typed seat name is dropped with it.
  it('should default a US House race in an at-large state to at-large', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_federal'));
    component['officeData'].update((o) => ({ ...o, seat_name: 'WY-1' }));

    component['onOfficeRegionChange'](changeEventFromSelect('WY'));

    expect(component['atLargeIsLikely']()).toBe(true);
    expect(component['seatType']()).toBe('at_large');
    expect(component['officeData']().seat_name).toBe('');
    expect(component['showSeatName']()).toBe(false);
  });

  it('should not default to at-large in a state that has districts', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_federal'));

    component['onOfficeRegionChange'](changeEventFromSelect('OH'));

    expect(component['atLargeIsLikely']()).toBe(false);
    expect(component['seatType']()).toBe('district');
  });

  // The reverse: the automatic at-large is only ever a suggestion for the single-district state
  // that prompted it. Kept after a switch to Ohio it would be the wrong default for a House race.
  it('should withdraw the automatic at-large when the state changes to one with districts', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_federal'));
    component['onOfficeRegionChange'](changeEventFromSelect('WY'));
    expect(component['seatType']()).toBe('at_large');

    component['onOfficeRegionChange'](changeEventFromSelect('OH'));

    expect(component['seatType']()).toBe('district');
  });

  it('should never withdraw an at-large the user chose by hand', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_federal'));
    component['onOfficeRegionChange'](changeEventFromSelect('OH'));
    // A Senate race in Ohio: at-large is the user's own answer, not this page's suggestion.
    component['onSeatTypeChange'](changeEventFromSelect('at_large'));

    component['onOfficeRegionChange'](changeEventFromSelect('PA'));

    expect(component['seatType']()).toBe('at_large');
  });

  // A contradictory answer set is the one thing the server rejects, so an answer that no longer
  // applies is cleared the moment the answer above it changes.
  it('should clear the answers below when the level of government changes', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_state'));
    component['onOfficeRegionChange'](changeEventFromSelect('OH'));
    component['onChamberChange'](changeEventFromSelect('upper'));
    component['officeData'].update((o) => ({ ...o, seat_name: 'District 3' }));

    component['onLevelChange'](changeEventFromSelect('us_local'));

    expect(component['officeRegion']()).toBe('');
    expect(component['chamber']()).toBeNull();
    expect(component['officeData']().seat_name).toBe('');
  });

  it('should drop the seat name as soon as the seat is at-large', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_local'));
    component['officeData'].update((o) => ({ ...o, seat_name: 'Ward 4' }));

    component['onSeatTypeChange'](changeEventFromSelect('at_large'));

    expect(component['seatType']()).toBe('at_large');
    expect(component['officeData']().seat_name).toBe('');
  });

  // A statewide office — governor, attorney general — sits in neither chamber, so the chamber
  // question disappears and a chamber chosen for a district seat cannot ride along.
  it('should hide the chamber question and drop its answer for a statewide office', () => {
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_state'));
    component['onChamberChange'](changeEventFromSelect('upper'));
    expect(component['showChamber']()).toBe(true);

    component['onSeatTypeChange'](changeEventFromSelect('at_large'));

    expect(component['showChamber']()).toBe(false);
    expect(component['chamber']()).toBeNull();
  });

  it('should forget the race entirely when the organization type stops holding elections', () => {
    fillAccount();
    component['next']();
    component['onModeChange'](changeEventFromSelect('campaign'));
    component['onCountryChange'](changeEventFromSelect('CA'));
    component['onLevelChange'](changeEventFromSelect('ca_federal'));

    component['onModeChange'](changeEventFromSelect('church'));

    expect(component['jurisdiction']()).toBeNull();
    expect(component['isElectoral']()).toBe(false);
  });

  // ================================ Moving between steps ================================

  it('should keep every answer when stepping back and forward again', () => {
    walkToLastStep();
    component['contactData'].update((c) => ({ ...c, organization_phone: '613-555-0100' }));

    component['back']();
    component['back']();

    expect(component['step']()).toBe(1);
    expect(component['signUpData']().organization).toBe('Acme Corp');
    expect(component['signUpData']().mode).toBe('campaign');
    expect(component['contactData']().organization_phone).toBe('613-555-0100');
  });

  it('shows the steps in the house stepper: a passed one opens again, a later one is locked', () => {
    fillAccount();
    component['next']();
    fixture.detectChanges();
    const steps = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('pc-stepper button')];
    expect(steps.map((s) => s.disabled)).toEqual([false, false, true]);
    expect(steps[1]?.getAttribute('aria-current')).toBe('step');
    expect(steps[2]?.title).toBe('Finish the current step first');

    steps[0]?.click();
    expect(component['step']()).toBe(1);
  });

  it('should allow reopening a step already passed, but not one still ahead', () => {
    fillAccount();
    component['next']();

    expect(component['canReachStep'](1)).toBe(true);
    expect(component['canReachStep'](3)).toBe(false);

    component['goToStep'](3);
    expect(component['step']()).toBe(2);

    component['goToStep'](1);
    expect(component['step']()).toBe(1);
  });

  // ========================= STEP 3 — contact details and residency =========================

  // Unlike the org type, residency starts answered — with "no preference", which is free and
  // true. Defaulting to a region would present a paid choice as already made, and would warn
  // every user who never touched the picker.
  it('should default to no region preference and show no notice', () => {
    expect(component['signUpData']().data_region).toBe('any');
    expect(component['regionPreferenceStated']()).toBe(false);
    expect(component['regionNotLiveYet']()).toBe(false);
    expect(component['chosenRegionLabel']()).toBe('Does not matter');
  });

  // Naming any region at all is the part that needs the paid plan, so Canada — which is where
  // the data goes regardless — must still raise the plan notice.
  it('should flag the plan requirement for every named region, including the one we run in', () => {
    component['onRegionChange'](changeEventFromSelect('ca'));

    expect(component['regionPreferenceStated']()).toBe(true);
    expect(component['regionNotLiveYet']()).toBe(false);
    expect(component['residencyMinPlanName']).toBe('Movement');
  });

  // The form must not imply a residency the infrastructure cannot deliver. Picking a region
  // with no hosting yet has to raise both notices, not pass silently.
  it('should flag a chosen region that has no hosting yet', () => {
    component['onRegionChange'](changeEventFromSelect('us'));

    expect(component['signUpData']().data_region).toBe('us');
    expect(component['regionPreferenceStated']()).toBe(true);
    expect(component['regionNotLiveYet']()).toBe(true);
    expect(component['chosenRegionLabel']()).toBe('United States');
    // What the notice promises: the data actually goes to the region we run in.
    expect(component['actualRegionLabel']()).toBe('Canada');
  });

  it('should describe the choice under the picker', () => {
    expect(component['chosenRegionDescription']()).toContain('Canada');

    component['onRegionChange'](changeEventFromSelect('eu'));

    expect(component['chosenRegionDescription']()).toContain('European Union');
  });

  // The plan notice names the plan; a wrong or missing name would be a false statement about
  // what the user has to buy.
  it('should render the plan requirement and the availability note together', () => {
    walkToLastStep();
    component['onRegionChange'](changeEventFromSelect('eu'));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Movement');
    expect(text).toContain('European Union hosting is also not open yet');
  });

  it('should show no residency notice at all while no region is named', () => {
    walkToLastStep();

    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('Movement');
  });

  it('should ignore an unrecognised region rather than storing it', () => {
    component['onRegionChange'](changeEventFromSelect('uk'));

    expect(component['signUpData']().data_region).toBe('any');
  });

  // A malformed public address would be rejected by the server after the whole wizard had been
  // filled in. Leaving it blank stays free; only text that is not an address is refused.
  it('should refuse a malformed public contact email and return to that step', async () => {
    walkToLastStep();
    component['contactData'].update((c) => ({ ...c, organization_contact_email: 'not-an-email' }));
    component['step'].set(1);

    showPage();

    await component.join();
    await settle();

    expect(component['step']()).toBe(3);
    expect(messages()).toEqual(['Enter a complete email address, like name@example.com, or leave this empty.']);
    expect(document.activeElement).toBe(fieldLabelled('Public contact email (optional)'));
    expect(mockAuthSvc.signUp).not.toHaveBeenCalled();
  });

  // ============================ Submitting — one call, at the end ============================

  it('should submit form and redirect to signin with verificationPending when valid', async () => {
    mockAuthSvc.signUp.mockResolvedValue({
      user: { first_name: 'John', email: 'test@example.com' },
      approvalPending: false,
    });

    const mockRouter = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true as any);

    walkToLastStep();
    expect(component.form().valid()).toBe(true);

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith({
      organization: 'Acme Corp',
      slug: 'acme-corp',
      email: 'test@example.com',
      password: 'validPassword123',
      first_name: 'John',
      middle_names: '',
      last_name: 'Doe',
      terms: 'true',
      mode: 'campaign',
      data_region: 'any',
      organization_address: null,
      organization_phone: null,
      organization_contact_email: null,
    });
    expect(navigateSpy).toHaveBeenCalledWith(['/signin'], {
      queryParams: { verificationPending: 'true', email: 'test@example.com' },
    });
  });

  it('should show error if signup returns no user', async () => {
    mockAuthSvc.signUp.mockResolvedValue({ user: null, approvalPending: false });

    walkToLastStep();
    await component.join();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('We couldn’t create your account. Try again.');
  });

  it('should show error if signup throws exception', async () => {
    const errorMsg = 'That email address is already in use.';
    mockAuthSvc.signUp.mockRejectedValue(new Error(errorMsg));

    walkToLastStep();
    await component.join();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(errorMsg);
  });

  // Closed beta: signup succeeds but issues no session, so the page must route to the waitlist
  // panel rather than treat "no user" as a failure.
  it('should redirect to signin with approvalPending when the workspace awaits beta approval', async () => {
    mockAuthSvc.signUp.mockResolvedValue({ user: null, approvalPending: true });
    const navigateSpy = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);

    walkToLastStep();
    await component.join();

    expect(navigateSpy).toHaveBeenCalledWith(['/signin'], {
      queryParams: { approvalPending: 'true', email: 'test@example.com' },
    });
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  // Residency is decided when the workspace is provisioned, so it has to leave the form with
  // the rest of the signup payload rather than being set afterwards.
  it('should send the chosen data region to signUp', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);

    walkToLastStep();
    component['onRegionChange'](changeEventFromSelect('eu'));

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(expect.objectContaining({ data_region: 'eu' }));
  });

  it('should call join only once on form submit via button click', async () => {
    walkToLastStep();

    const joinSpy = vi.spyOn(component, 'join');
    const buttonEl = fixture.nativeElement.querySelector('button[type="submit"]');
    buttonEl.click();
    fixture.detectChanges();

    expect(joinSpy).toHaveBeenCalledTimes(1);
  });

  // A church has no race, so the payload must carry no office fields at all rather than empty
  // ones — the server reads a present-but-empty office block differently from an absent one.
  it('should send no office fields for an organization that holds no elections', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    walkToLastStep('church');

    await component.join();

    const payload = mockAuthSvc.signUp.mock.calls[0][0];
    expect(payload.mode).toBe('church');
    expect(payload).not.toHaveProperty('jurisdiction');
    expect(payload).not.toHaveProperty('seat_type');
  });

  it('should send the office answers a campaign gave', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    walkToLastStep();
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_state'));
    component['onOfficeRegionChange'](changeEventFromSelect('OH'));
    component['onChamberChange'](changeEventFromSelect('lower'));
    component['officeData'].set({
      office_locality: '',
      seat_name: ' District 3 ',
      office_title: 'State Representative',
    });

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        jurisdiction: 'us_state',
        office_region: 'OH',
        // us_state does not ask for a locality, so nothing is claimed about one.
        office_locality: null,
        chamber: 'lower',
        seat_type: 'district',
        seat_name: 'District 3',
        office_title: 'State Representative',
      }),
    );
  });

  it('should send no chamber with a statewide office, which sits in neither one', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    walkToLastStep();
    component['onCountryChange'](changeEventFromSelect('US'));
    component['onLevelChange'](changeEventFromSelect('us_state'));
    component['onOfficeRegionChange'](changeEventFromSelect('AZ'));
    component['onChamberChange'](changeEventFromSelect('upper'));
    component['onSeatTypeChange'](changeEventFromSelect('at_large'));

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(
      expect.objectContaining({ jurisdiction: 'us_state', seat_type: 'at_large', chamber: null }),
    );
  });

  // Skipping step 2 records nothing, which leaves the server's own default org type to apply.
  it('should fall back to the default organization type when step 2 was skipped', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    fillAccount();
    component['next']();
    component['skipOrganizationStep']();

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(expect.objectContaining({ mode: 'office' }));
  });

  it('should clear the contact answers and still create the workspace when step 3 is skipped', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    walkToLastStep();
    component['contactData'].set({
      organization_address: '12 Main St',
      organization_phone: '613-555-0100',
      organization_contact_email: 'office@example.com',
    });

    await component['skipContactStep']();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_address: null,
        organization_phone: null,
        organization_contact_email: null,
      }),
    );
  });

  it('should send the contact answers that were given', async () => {
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true as any);
    walkToLastStep();
    component['onAddressTextChange']('12 Main St, Ottawa');
    component['contactData'].update((c) => ({ ...c, organization_contact_email: 'office@example.com' }));

    await component.join();

    expect(mockAuthSvc.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_address: '12 Main St, Ottawa',
        organization_contact_email: 'office@example.com',
      }),
    );
  });
});

// The marketing site's audience pages carry the answer through for free, so a visitor arriving
// from one of them finds step 2's first question already answered.
describe('SignUpPage with a ?for= hint', () => {
  async function createWith(forParam: string): Promise<SignUpPage> {
    await TestBed.configureTestingModule({
      imports: [SignUpPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { signUp: vi.fn() } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), alertList: () => [] } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap({ for: forParam }) },
            queryParamMap: of(convertToParamMap({ for: forParam })),
          },
        },
      ],
    }).compileComponents();

    return TestBed.createComponent(SignUpPage).componentInstance;
  }

  it('should pre-answer the organization type from a recognised hint', async () => {
    const component = await createWith('church');

    expect(component['signUpData']().mode).toBe('church');
    expect(component['isElectoral']()).toBe(false);
  });

  it('should leave the organization type unanswered for an unrecognised hint', async () => {
    const component = await createWith('sailing-club');

    expect(component['signUpData']().mode).toBeNull();
  });
});
