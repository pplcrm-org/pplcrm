import { describe, expect, it } from 'vitest';

import { attachmentDisposition } from './download-headers';

describe('attachmentDisposition', () => {
  /** The two names a browser can read from the header. */
  function namesIn(header: string): { ascii: string | undefined; unicode: string } {
    const match = /^attachment; filename="([^"\\]*)"; filename\*=UTF-8''([\w.~!#$&+^`|%-]*)$/.exec(header);
    return { ascii: match?.[1], unicode: decodeURIComponent(match?.[2] ?? '') };
  }

  it.each([
    ['report.csv', 'report.csv'],
    ['Été 2026.csv', '_t_ 2026.csv'],
    // Without the replacement a quote ends the name and the rest is read as a second setting.
    ['a"; filename="virus.exe', 'a_; filename=_virus.exe'],
    ['back\\slash.csv', 'back_slash.csv'],
    // A line break would start a new response header.
    ['a\r\nSet-Cookie: x=1.csv', 'a__Set-Cookie: x=1.csv'],
    ["it's (final)*.csv", "it's (final)*.csv"],
  ])('keeps %j whole for new browsers and safe for old ones', (filename, ascii) => {
    expect(namesIn(attachmentDisposition(filename))).toEqual({ ascii, unicode: filename });
  });

  it.each([null, undefined, '', '   '])('names a file that has no name (%j) "download"', (filename) => {
    expect(namesIn(attachmentDisposition(filename))).toEqual({ ascii: 'download', unicode: 'download' });
  });
});
