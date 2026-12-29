import { describe, it, expect } from 'vitest';
import { assertSafeStorageKey, sanitizeFilename, MAX_FILENAME_LENGTH } from './storage-key';

describe('sanitizeFilename', () => {
  it('keeps an ordinary filename intact', () => {
    expect(sanitizeFilename('quarterly-report.pdf')).toBe('quarterly-report.pdf');
  });

  // The filename is interpolated into a tenant-prefixed blob key, so anything that
  // introduces path structure would escape that prefix.
  it.each([
    ['../../../etc/passwd', 'passwd'],
    ['..\\..\\windows\\system32\\config', 'config'],
    ['/absolute/path/file.txt', 'file.txt'],
    ['subdir/nested.csv', 'nested.csv'],
  ])('reduces %s to a single path component', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('never returns a value containing a separator or traversal', () => {
    for (const input of ['../a', 'a/../../b', './../x', 'a\\b\\c']) {
      const result = sanitizeFilename(input);
      expect(result).not.toContain('/');
      expect(result).not.toContain('\\');
      expect(result).not.toContain('..');
    }
  });

  it('strips control characters', () => {
    expect(sanitizeFilename('re\u0000port.pdf')).toBe('report.pdf');
  });

  it('replaces characters outside the safe set', () => {
    expect(sanitizeFilename('a b&c;d.txt')).toBe('a_b_c_d.txt');
  });

  it('never produces a dotfile or an empty name', () => {
    expect(sanitizeFilename('...')).toBe('file');
    expect(sanitizeFilename('.hidden')).toBe('hidden');
    expect(sanitizeFilename('')).toBe('file');
    expect(sanitizeFilename('   ')).toBe('file');
    expect(sanitizeFilename('/')).toBe('file');
  });

  it('caps the length', () => {
    expect(sanitizeFilename('a'.repeat(5000)).length).toBe(MAX_FILENAME_LENGTH);
  });
});

describe('assertSafeStorageKey', () => {
  // Each of these addresses a different blob than its text names once it is put into a URL.
  it.each([
    'emails/attachments/1_a/../../../catalog/boundaries/x.geojson',
    '../other/x',
    'uploads/..',
    'uploads/./x',
    'uploads//x',
    '/uploads/x',
    'uploads/x/',
    'uploads\\x',
    '',
  ])('refuses %j', (key) => {
    expect(() => assertSafeStorageKey(key)).toThrow(/storage key/);
  });

  // Keys that are in use, including earlier email attachments whose names were stored as received.
  it.each([
    'emails/attachments/0b6f6c0e-6a0c-4e0b-9c51-0a6f3a1f7f55_Annual report (final) v2..pdf',
    'emails/attachments/0b6f6c0e-6a0c-4e0b-9c51-0a6f3a1f7f55_résumé & notes.docx',
    'emails/attachments/0b6f6c0e-6a0c-4e0b-9c51-0a6f3a1f7f55_...hidden',
    'emails/bodies/0b6f6c0e-6a0c-4e0b-9c51-0a6f3a1f7f55.html',
    'uploads/123/0b6f6c0e_file.txt',
    'exports/123/456.csv',
    'catalog/boundaries/ca-federal-2023.geojson',
    'avatars/1/2/abc.png',
  ])('allows %j', (key) => {
    expect(() => assertSafeStorageKey(key)).not.toThrow();
  });
});
