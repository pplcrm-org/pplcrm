import type { IAuthUser } from '@common';
import { describe, expect, it } from 'vitest';

import { addressLookupTiming, areaFilterNote } from './workspace-access';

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
