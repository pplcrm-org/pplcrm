import { describe, expect, it } from 'vitest';

import type { IAuthUser } from '../../../common/src/lib/auth';
import { MentionifyPipe } from './mention.pipe';

const pipe = new MentionifyPipe();
const users = [{ id: '1', first_name: 'Ann', email: 'ann@example.com' } as IAuthUser];

describe('MentionifyPipe', () => {
  it('escapes the whole comment so markup in it is shown as text', () => {
    const out = pipe.transform('<img src="https://evil.example/x.png"> <a href="x">click</a>', users);
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<a ');
    expect(out).toContain('&lt;img src=&quot;https://evil.example/x.png&quot;&gt;');
  });

  it('still marks up a known mention', () => {
    expect(pipe.transform('hi @ann', users)).toBe(
      'hi <span data-mention="1" class="inline font-bold hover:cursor-pointer">@Ann</span>',
    );
  });

  it('marks up a mention that follows an escaped character', () => {
    expect(pipe.transform('"@ann"', users)).toContain('&quot;<span data-mention="1"');
  });

  // Sweep finding mail-jobs-8.
  it('marks up names with a space, an accent or an apostrophe, and a name before a full stop', () => {
    const people = ['Mary', 'Mary Ann', 'José', "O'Brien"].map(
      (first_name, i) => ({ id: String(i), first_name, email: `user${i}@example.com` }) as IAuthUser,
    );
    const mark = (name: string): string =>
      `<span data-mention="1" class="inline font-bold hover:cursor-pointer">@${name}</span>`;

    expect(pipe.transform("@mary ann, @josé and @o'brien.", people)).toBe(
      `${mark('Mary Ann')}, ${mark('José')} and ${mark('O&#39;Brien')}.`,
    );
    expect(pipe.transform('line\n@José', people)).toBe(`line ${mark('José')}`);
  });

  it('keeps markup around a mention escaped', () => {
    expect(pipe.transform('<img src=x>@ann<img src=y>', users)).toBe(
      '&lt;img src=x&gt;<span data-mention="1" class="inline font-bold hover:cursor-pointer">@Ann</span>&lt;img src=y&gt;',
    );
  });

  it('leaves unknown mentions and ampersands as escaped text, and turns newlines into <br>', () => {
    expect(pipe.transform('a & b\n@nobody', users)).toBe('a &amp; b @nobody');
    expect(pipe.transform('line1\nline2', users)).toBe('line1<br>line2');
  });
});
