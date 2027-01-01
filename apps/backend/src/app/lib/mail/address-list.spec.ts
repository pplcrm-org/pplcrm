import { describe, expect, it } from 'vitest';
import { bracketedAddress, nameBeforeAddress, splitAddressList, storedSenderName } from './address-list';

describe('splitAddressList', () => {
  it('splits at commas and leaves a comma inside quotes alone', () => {
    expect(splitAddressList('"Roe, Jane" <jane@example.org>, bob@example.org,, Ann <ann@example.org>')).toEqual([
      '"Roe, Jane" <jane@example.org>',
      'bob@example.org',
      'Ann <ann@example.org>',
    ]);
  });

  it('reads an escaped quote as part of the name', () => {
    expect(splitAddressList('"Jane \\"JJ, Jr\\" Roe" <jane@example.org>, bob@example.org')).toEqual([
      '"Jane \\"JJ, Jr\\" Roe" <jane@example.org>',
      'bob@example.org',
    ]);
  });

  it('keeps every address when a quote is never closed', () => {
    expect(splitAddressList('"Jane <jane@example.org>, bob@example.org, ann@example.org')).toEqual([
      '"Jane <jane@example.org>',
      'bob@example.org',
      'ann@example.org',
    ]);
  });

  // With the regular expression used before, this header needed several minutes.
  it('splits a header with 50,000 addresses', () => {
    const header = Array.from({ length: 50_000 }, (_, i) => `"Last${i}, First${i}" <p${i}@example.org>`).join(', ');
    expect(splitAddressList(header)).toHaveLength(50_000);
  }, 20_000);
});

describe('bracketedAddress', () => {
  it('returns the address between angle brackets', () => {
    expect(bracketedAddress('Jane <jane@example.org>')).toBe('jane@example.org');
    expect(bracketedAddress('<> Jane <jane@example.org>')).toBe('jane@example.org');
    expect(bracketedAddress('jane@example.org')).toBeNull();
  });

  // With the regular expression used before, a million brackets needed several minutes.
  it('answers for a million brackets that are never closed', () => {
    expect(bracketedAddress('<'.repeat(1_000_000))).toBeNull();
  }, 20_000);
});

describe('nameBeforeAddress', () => {
  it('reads the name, with or without quotes', () => {
    expect(nameBeforeAddress('Jane Roe <jane@example.org>')).toBe('Jane Roe');
    expect(nameBeforeAddress('"Roe, Jane" <jane@example.org>')).toBe('Roe, Jane');
    expect(nameBeforeAddress('"Jane \\"JJ\\" Roe" <jane@example.org>')).toBe('Jane "JJ" Roe');
  });

  it('is null when there is no name', () => {
    expect(nameBeforeAddress('<jane@example.org>')).toBeNull();
    expect(nameBeforeAddress('"" <jane@example.org>')).toBeNull();
    expect(nameBeforeAddress('jane@example.org')).toBeNull();
  });
});

describe('storedSenderName', () => {
  it('drops a name that is empty or repeats the address', () => {
    expect(storedSenderName(' Jane Roe ', 'jane@example.org')).toBe('Jane Roe');
    expect(storedSenderName('Jane@Example.org', 'jane@example.org')).toBeNull();
    expect(storedSenderName('  ', 'jane@example.org')).toBeNull();
    expect(storedSenderName(undefined, null)).toBeNull();
  });

  it('keeps at most 200 characters', () => {
    expect(storedSenderName('a'.repeat(200), null)).toHaveLength(200);
    expect(storedSenderName('a'.repeat(201), null)).toHaveLength(200);
  });
});
