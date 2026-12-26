import { describe, expect, it } from 'vitest';

import { html } from './html-escape';
import { publicButtonForm, renderPublicMessage, renderPublicPage } from './public-page-shell';

describe('the frame of the pages the server sends', () => {
  it('names the organization on the page and in the browser tab', () => {
    const page = renderPublicPage({ title: 'Give today', orgName: 'Riverton Tenants', body: html`<p>Body</p>` });
    expect(page).toContain('<title>Give today · Riverton Tenants</title>');
    expect(page.split('<main>')[1]).toContain('Riverton Tenants');
    expect(page).toContain('<p>Body</p>');
  });

  it('leaves the organization out when it is not known', () => {
    const page = renderPublicPage({ title: 'Something went wrong', orgName: null, body: html`` });
    expect(page).toContain('<title>Something went wrong</title>');
    expect(page).not.toContain('class="org"');
  });

  it('escapes the title, the organization, the texts and the links', () => {
    const attack = '"><script>alert(1)</script>';
    const page = renderPublicMessage({
      heading: attack,
      orgName: attack,
      paragraphs: [attack],
      links: [{ label: attack, href: attack }],
      extra: publicButtonForm({
        method: 'POST',
        action: attack,
        buttons: [{ label: attack, name: 'x', value: attack }],
      }),
    });
    expect(page).not.toContain('<script>');
    expect(page).not.toContain('"><script');
  });

  it('loads nothing from another site', () => {
    const page = renderPublicPage({ title: 'T', orgName: 'O', body: html``, scriptSrc: '/api/forms/donation-page.js' });
    const loaded = [...page.matchAll(/(?:src|<link[^>]*href)="([^"]*)"/g)].map((match) => match[1]);
    expect(loaded).toEqual(['/api/forms/donation-page.js']);
  });

  it('shows only the paragraphs that have a text', () => {
    const page = renderPublicMessage({ heading: 'Thank you!', paragraphs: ['First.', null, undefined, '', 'Second.'] });
    expect([...page.matchAll(/<p>([^<]*)<\/p>/g)].map((match) => match[1])).toEqual(['First.', 'Second.']);
  });
});
