import { describe, expect, it } from 'vitest';

import { signUpInputObj } from './auth';
import {
  ChangeWorkspaceAddressObj,
  CheckWorkspaceAddressObj,
  WORKSPACE_ADDRESS_CHANGES_MAX,
  WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS,
  WORKSPACE_ADDRESS_MAX,
  WORKSPACE_ADDRESS_MIN,
  WORKSPACE_ADDRESS_PROBLEM_MESSAGES,
  normFormerWorkspaceAddresses,
  suggestWorkspaceAddress,
  workspaceAddressChangesLeft,
  workspaceAddressProblem,
} from './workspace-address';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('the address of a workspace', () => {
  describe('what may be written', () => {
    it.each([
      ['grace-chapel', null],
      ['vote2027', null],
      ['a'.repeat(WORKSPACE_ADDRESS_MIN), null],
      ['a'.repeat(WORKSPACE_ADDRESS_MAX), null],
      ['  Grace-Chapel ', null],
      ['', 'empty'],
      ['   ', 'empty'],
      ['a'.repeat(WORKSPACE_ADDRESS_MIN - 1), 'short'],
      ['a'.repeat(WORKSPACE_ADDRESS_MAX + 1), 'long'],
      ['grace chapel', 'characters'],
      ['grace_chapel', 'characters'],
      ['grace.chapel', 'characters'],
      ['-grace', 'characters'],
      ['grace-', 'characters'],
      ['grace--chapel', 'characters'],
      ['église', 'characters'],
      ['www', 'reserved'],
      ['API', 'reserved'],
      ['pplcrm', 'reserved'],
      ['sites', 'reserved'],
    ])('%j is %s', (value, problem) => {
      expect(workspaceAddressProblem(value)).toBe(problem);
    });
  });

  describe('a suggestion from the name of the organization', () => {
    it.each([
      ['Riverside Community Church', 'riverside-community-church'],
      ['Église Saint-Jean', 'eglise-saint-jean'],
      ['  Vote Dana! 2027 ', 'vote-dana-2027'],
      // Nothing usable, too short, or a name that nobody may take: the person chooses.
      ['', ''],
      ['★★★', ''],
      ['AB', ''],
      ['Admin', ''],
    ])('%j gives %j', (name, address) => {
      expect(suggestWorkspaceAddress(name)).toBe(address);
    });

    it('is never longer than an address may be', () => {
      const address = suggestWorkspaceAddress('The Very Long Name Of A Riding Association In Northern Ontario');
      expect(address.length).toBeLessThanOrEqual(WORKSPACE_ADDRESS_MAX);
      expect(workspaceAddressProblem(address)).toBeNull();
    });
  });

  describe('what the server takes', () => {
    it('stores a chosen address trimmed and in lower case', () => {
      expect(ChangeWorkspaceAddressObj.parse({ slug: ' Grace-Chapel ' })).toEqual({ slug: 'grace-chapel' });
    });

    it.each([
      ['ab', WORKSPACE_ADDRESS_PROBLEM_MESSAGES.short],
      ['grace chapel', WORKSPACE_ADDRESS_PROBLEM_MESSAGES.characters],
      ['api', WORKSPACE_ADDRESS_PROBLEM_MESSAGES.reserved],
    ])('refuses to change to %j, and says why', (slug, message) => {
      const result = ChangeWorkspaceAddressObj.safeParse({ slug });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.message)).toEqual([message]);
    });

    it('checks any text, so that a half-typed address gets an answer and not an error', () => {
      expect(CheckWorkspaceAddressObj.safeParse({ slug: 'gr' }).success).toBe(true);
      expect(CheckWorkspaceAddressObj.safeParse({ slug: 'x'.repeat(200) }).success).toBe(true);
      expect(CheckWorkspaceAddressObj.safeParse({ slug: 'x'.repeat(201) }).success).toBe(false);
      expect(CheckWorkspaceAddressObj.safeParse({}).success).toBe(false);
    });

    it('takes a sign-up with a well-formed address or with none', () => {
      const account = {
        organization: 'Grace Chapel',
        email: 'a@example.com',
        password: 'long-enough',
        first_name: 'Ann',
      };
      expect(signUpInputObj.parse(account).slug).toBeUndefined();
      expect(signUpInputObj.parse({ ...account, slug: 'Grace-Chapel' }).slug).toBe('grace-chapel');
      expect(signUpInputObj.safeParse({ ...account, slug: 'grace chapel' }).success).toBe(false);
      expect(signUpInputObj.safeParse({ ...account, slug: 'api' }).success).toBe(false);
    });
  });

  describe('how many changes are left', () => {
    const now = new Date('2027-03-01T12:00:00Z');
    const at = (daysAgo: number): string => new Date(now.getTime() - daysAgo * DAY_MS).toISOString();
    const former = (...daysAgo: number[]) => daysAgo.map((days, index) => ({ slug: `old-${index}`, at: at(days) }));

    it('is all of them for a workspace that never changed', () => {
      expect(workspaceAddressChangesLeft([], now)).toBe(WORKSPACE_ADDRESS_CHANGES_MAX);
    });

    it('goes down with each change inside the window, and not below none', () => {
      expect(workspaceAddressChangesLeft(former(1), now)).toBe(WORKSPACE_ADDRESS_CHANGES_MAX - 1);
      expect(workspaceAddressChangesLeft(former(1, 2, 3), now)).toBe(0);
      expect(workspaceAddressChangesLeft(former(1, 2, 3, 4, 5), now)).toBe(0);
    });

    it('stops counting a change when the window has passed', () => {
      const window = WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS;
      expect(workspaceAddressChangesLeft(former(window - 0.01, 1, 2), now)).toBe(0);
      expect(workspaceAddressChangesLeft(former(window, 1, 2), now)).toBe(1);
      expect(workspaceAddressChangesLeft(former(window + 1, window + 2, 2), now)).toBe(2);
    });
  });

  describe('the former addresses as stored', () => {
    it('reads the list and leaves out what is not an address', () => {
      const good = { slug: 'grace-chapel', at: '2027-01-02T10:00:00.000Z' };
      expect(normFormerWorkspaceAddresses([good, null, 'x', { slug: '' }, { slug: 'a', at: 5 }])).toEqual([good]);
    });

    it.each([[null], [undefined], ['[]'], [{}]])('reads %j as none', (value) => {
      expect(normFormerWorkspaceAddresses(value)).toEqual([]);
    });
  });
});
