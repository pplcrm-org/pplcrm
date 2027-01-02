import { describe, expect, it } from 'vitest';

import { readSiteSummary, robotsTxt, siteHead, sitemapXml, type SiteSummary } from './site-page';

/** The parts of the app's HTML shell that the head of a website replaces. */
const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>People CRM for your campaigns</title>
    <meta
      name="description"
      content="One list for constituents, voters, donors and volunteers."
    />
    <meta name="robots" content="noindex, follow" />
    <meta property="og:site_name" content="pplCRM" />
    <meta property="og:title" content="pplCRM — Know your neighbours" />
    <meta
      property="og:description"
      content="One list."
    />
    <meta property="og:image" content="https://pplcrm.com/assets/og-card.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:alt" content="pplCRM — know your neighbours." />
    <meta name="twitter:title" content="pplCRM — Know your neighbours" />
    <meta name="twitter:image" content="https://pplcrm.com/assets/og-card.png" />
  </head>
  <body><pc-root></pc-root></body>
</html>`;

const SITE: SiteSummary = {
  title: 'Grace Chapel',
  siteName: 'Grace Chapel of Riverside',
  description: 'Sundays at 10, and everyone is welcome.',
  image: '',
  canonicalUrl: 'https://grace.pplforms.com/',
};

describe('the head of a published website', () => {
  it('lets search engines list the page, under the site’s own name and address', () => {
    const html = siteHead(SHELL, SITE) ?? '';
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).not.toContain('noindex');
    expect(html).toContain('<title>Grace Chapel</title>');
    expect(html).toContain('<meta name="description" content="Sundays at 10, and everyone is welcome." />');
    expect(html).toContain('<meta property="og:title" content="Grace Chapel" />');
    expect(html).toContain('<meta property="og:site_name" content="Grace Chapel of Riverside" />');
    expect(html).toContain('<link rel="canonical" href="https://grace.pplforms.com/" />');
    expect(html).toContain('<meta property="og:url" content="https://grace.pplforms.com/" />');
    expect(html).not.toContain('Know your neighbours');
    // The page itself is untouched.
    expect(html).toContain('<body><pc-root></pc-root></body>');
  });

  it('keeps pplCRM’s share picture for a site without one, and uses the site’s own when it has one', () => {
    expect(siteHead(SHELL, SITE)).toContain('https://pplcrm.com/assets/og-card.png');
    const html = siteHead(SHELL, { ...SITE, image: 'https://api.example.com/img/1.png' }) ?? '';
    expect(html).toContain('<meta property="og:image" content="https://api.example.com/img/1.png" />');
    expect(html).toContain('<meta name="twitter:image" content="https://api.example.com/img/1.png" />');
    expect(html).not.toContain('og-card.png');
    expect(html).not.toContain('og:image:width');
    expect(html).not.toContain('og:image:alt');
  });

  it('writes an organization’s text as text, never as markup or as a pattern', () => {
    const html =
      siteHead(SHELL, { ...SITE, title: '</title><script>alert(1)</script>', description: 'A "quoted" $& $1 <b>' }) ??
      '';
    expect(html).not.toContain('<script>');
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>');
    expect(html).toContain('content="A &quot;quoted&quot; $&amp; $1 &lt;b&gt;"');
  });

  it('gives nothing for a shell it cannot make listable', () => {
    expect(siteHead(SHELL.replace('<meta name="robots" content="noindex, follow" />', ''), SITE)).toBeNull();
  });
});

describe('what the backend says about a site', () => {
  const answer = {
    orgName: 'Grace Chapel of Riverside',
    canonicalUrl: 'https://grace.pplforms.com/',
    content: { name: 'Grace Chapel', intro: 'Sundays at 10,\n and everyone is welcome.', photo_url: '' },
  };

  it('is read into a title, a one-line description and the address to list', () => {
    expect(readSiteSummary(answer)).toEqual(SITE);
  });

  it('names the site after the organization when the site has no name of its own', () => {
    expect(readSiteSummary({ ...answer, content: {} })).toMatchObject({
      title: 'Grace Chapel of Riverside',
      description: 'Grace Chapel of Riverside',
    });
  });

  it('describes the site by its intro, then its headline, then its tagline', () => {
    const content = { name: 'Grace', headline: 'A headline', tagline: 'A tagline' };
    expect(readSiteSummary({ ...answer, content })?.description).toBe('A headline');
    expect(readSiteSummary({ ...answer, content: { name: 'Grace', tagline: 'A tagline' } })?.description).toBe(
      'A tagline',
    );
  });

  it('keeps a description of 160 characters and cuts a longer one at a word', () => {
    const exact = 'a'.repeat(160);
    expect(readSiteSummary({ ...answer, content: { intro: exact } })?.description).toBe(exact);
    const long = `${'word '.repeat(40)}end`;
    const cut = readSiteSummary({ ...answer, content: { intro: long } })?.description ?? '';
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(cut.endsWith('word…')).toBe(true);
  });

  it('takes a picture only from an https address', () => {
    const withPicture = (photo_url: string): string | undefined =>
      readSiteSummary({ ...answer, content: { ...answer.content, photo_url } })?.image;
    expect(withPicture('https://api.example.com/img/1.png')).toBe('https://api.example.com/img/1.png');
    expect(withPicture('javascript:alert(1)')).toBe('');
    expect(withPicture('http://api.example.com/img/1.png')).toBe('');
  });

  it.each([
    ['nothing', null],
    ['a text', 'site'],
    ['no name at all', { canonicalUrl: 'https://grace.pplforms.com/', content: {} }],
    ['no address to list', { orgName: 'Grace', content: {} }],
    ['an address that is not https', { orgName: 'Grace', canonicalUrl: 'javascript:alert(1)', content: {} }],
  ])('is not a site when it holds %s', (_case, value) => {
    expect(readSiteSummary(value)).toBeNull();
  });
});

describe('robots.txt and the sitemap of an organization’s address', () => {
  it('lets crawlers in and points them at the sitemap', () => {
    expect(robotsTxt('https://grace.pplforms.com')).toBe(
      'User-agent: *\nAllow: /\n\nSitemap: https://grace.pplforms.com/sitemap.xml\n',
    );
  });

  it('lists the front page of an address with a published website', () => {
    expect(sitemapXml('https://grace.pplforms.com', SITE)).toContain(
      '<url><loc>https://grace.pplforms.com/</loc></url>',
    );
  });

  it('lists nothing without a website, or at an address that is not the one to list', () => {
    expect(sitemapXml('https://grace.pplforms.com', null)).not.toContain('<url>');
    const ownDomain = { ...SITE, canonicalUrl: 'https://www.gracechapel.example/' };
    expect(sitemapXml('https://grace.pplforms.com', ownDomain)).not.toContain('<url>');
    expect(sitemapXml('https://www.gracechapel.example', ownDomain)).toContain(
      '<loc>https://www.gracechapel.example/</loc>',
    );
  });
});
