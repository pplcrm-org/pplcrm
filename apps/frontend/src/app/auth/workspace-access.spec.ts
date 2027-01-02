import type { IAuthUser } from '@common';
import { describe, expect, it } from 'vitest';

import { addressLookupTiming, areaFilterNote, workspaceLooksUpCompanies } from './workspace-access';

describe('addressLookupTiming', () => {
  it.each([
    [{ tenant_plan: 'movement' }, 'when_opened'],
    [{ tenant_plan: 'movement', tenant_campaign_addon: true }, 'always'],
    [{ tenant_plan: 'grassroots', tenant_campaign_addon: true }, 'always'],
    [{ tenant_plan: 'free', tenant_demo_mode_at: new Date() }, 'always'],
    [{ tenant_plan: 'grassroots' }, 'never'],
  ])('%o is %s, and only "when_opened" has a note beside filters by area', (user, timing) => {
    expect(addressLookupTiming(user as unknown as IAuthUser)).toBe(timing);
    expect(areaFilterNote(user as unknown as IAuthUser) !== null).toBe(timing === 'when_opened');
  });
});

describe('workspaceLooksUpCompanies', () => {
  it.each([
    [{ tenant_plan: 'movement' }, true],
    [{ tenant_plan: 'free', tenant_demo_mode_at: new Date() }, true],
    [{ tenant_plan: 'grassroots' }, false],
    // The add-on brings campaign tools, not company lookups.
    [{ tenant_plan: 'grassroots', tenant_campaign_addon: true }, false],
  ])('%o: %s', (user, allowed) => {
    expect(workspaceLooksUpCompanies(user as unknown as IAuthUser)).toBe(allowed);
  });
});
