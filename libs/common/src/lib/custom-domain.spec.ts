import { describe, expect, it } from 'vitest';

import { CUSTOM_DOMAIN_ADDON, customDomainAddonIsOn, customDomainPriceLabel } from './billing/plans';
import {
  ConnectCustomDomainObj,
  CUSTOM_DOMAIN_MAX,
  CUSTOM_DOMAIN_PROBLEM_MESSAGES,
  customDomainProblem,
  customDomainRecordName,
  normCustomDomain,
} from './custom-domain';

describe('a workspace’s own domain', () => {
  it.each([
    ['https://WWW.Example.org/', 'www.example.org'],
    ['  give.example.org.  ', 'give.example.org'],
    ['http://www.example.org', 'www.example.org'],
    ['www.example.org', 'www.example.org'],
  ])('reads %j as %s', (typed, host) => expect(normCustomDomain(typed)).toBe(host));

  it.each(['www.example.org', 'give.riverside-church.org', 'a.b.example.co.uk', 'www.1stchurch.org'])(
    'accepts %s',
    (host) => expect(customDomainProblem(host)).toBeNull(),
  );

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['example.org', 'bare'],
    ['localhost', 'ours'],
    ['www.pplcrm.com', 'ours'],
    ['riverside.pplforms.com', 'ours'],
    ['pplforms.com', 'ours'],
    ['www.example.org/give', 'characters'],
    ['www.exa mple.org', 'characters'],
    ['www.example.org:8080', 'characters'],
    ['-www.example.org', 'characters'],
    ['www..example.org', 'characters'],
    ['192.168.1.10', 'characters'],
    ['www.example.123', 'characters'],
    ['someone@example.org', 'characters'],
  ] as const)('refuses %j as %s', (host, problem) => expect(customDomainProblem(host)).toBe(problem));

  it('is not misled by a domain that only ends like ours', () => {
    expect(customDomainProblem('www.notpplforms.com')).toBeNull();
  });

  it('accepts the longest host name DNS allows, and refuses one character more', () => {
    const label = 'a'.repeat(61);
    const longest = `${label}.${label}.${label}.${'b'.repeat(CUSTOM_DOMAIN_MAX - 3 * 62 - 4)}.org`;
    expect(longest).toHaveLength(CUSTOM_DOMAIN_MAX);
    expect(customDomainProblem(longest)).toBeNull();
    expect(customDomainProblem(`a${longest}`)).toBe('long');
  });

  it('refuses a part of a name longer than 63 characters', () => {
    expect(customDomainProblem(`${'a'.repeat(63)}.example.org`)).toBeNull();
    expect(customDomainProblem(`${'a'.repeat(64)}.example.org`)).toBe('characters');
  });

  it.each([
    ['www.example.org', 'www'],
    ['give.example.org', 'give'],
    ['a.b.example.org', 'a.b'],
  ])('the DNS record of %s is named %s', (host, name) => expect(customDomainRecordName(host)).toBe(name));

  it('the schema stores the host name as it is read, and gives the reason for a refusal', () => {
    expect(ConnectCustomDomainObj.parse({ domain: 'https://WWW.Example.org/' })).toEqual({ domain: 'www.example.org' });
    const refused = ConnectCustomDomainObj.safeParse({ domain: 'example.org' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(CUSTOM_DOMAIN_PROBLEM_MESSAGES.bare);
  });
});

describe('the Custom domain add-on', () => {
  it('costs $10 a month, or ten months’ price for a year', () => {
    expect(CUSTOM_DOMAIN_ADDON.monthlyPrice).toBe(10);
    expect(customDomainPriceLabel('month')).toBe('$10 a month');
    expect(customDomainPriceLabel('year')).toBe('$100 a year');
  });

  it.each([
    ['active', true],
    ['trialing', true],
    ['past_due', true],
    ['incomplete', false],
    ['canceled', false],
    [null, false],
    [undefined, false],
  ])('with status %s it is on: %s', (status, on) => expect(customDomainAddonIsOn(status)).toBe(on));
});
