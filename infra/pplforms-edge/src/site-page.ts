/*
 * The front page of an organization's address for search engines and link previews.
 *
 * The app's one HTML shell says `noindex`, because the staff app and the form pages are not search
 * content, and a crawler that reads `noindex` does not run the page's script. A published one-page
 * website is the exception: it is meant to be found. For the front page of an organization that has
 * one, the shell is served with indexing allowed and with the site's own title, description, picture
 * and canonical address in place of pplCRM's. Every other page keeps the shell as it is.
 */

/** What the backend's `GET /api/site` says about a published site, as far as the page head needs it. */
export interface SiteSummary {
  title: string;
  siteName: string;
  description: string;
  /** Address of the site's picture, or '' when it has none. */
  image: string;
  /** The one address search engines should list: the organization's own domain when it has one. */
  canonicalUrl: string;
}

/** Search engines show about this much of a description. */
const DESCRIPTION_MAX = 160;

const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Cut at a word where one is near, with an ellipsis. */
function shorten(value: string): string {
  if (value.length <= DESCRIPTION_MAX) return value;
  const cut = value.slice(0, DESCRIPTION_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > DESCRIPTION_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/** The summary of a site from the backend's answer, or null when the answer is not a site. */
export function readSiteSummary(data: unknown): SiteSummary | null {
  if (typeof data !== 'object' || data === null) return null;
  const raw = data as Record<string, unknown>;
  const content = typeof raw['content'] === 'object' && raw['content'] !== null ? raw['content'] : {};
  const texts = content as Record<string, unknown>;
  const orgName = text(raw['orgName']);
  const title = text(texts['name']) || orgName;
  const canonicalUrl = text(raw['canonicalUrl']);
  if (title === '' || !isHttpsUrl(canonicalUrl)) return null;
  const image = text(texts['photo_url']);
  return {
    title,
    siteName: orgName || title,
    // The same order as the page itself uses for its share card.
    description: shorten(text(texts['intro']) || text(texts['headline']) || text(texts['tagline']) || title),
    image: isHttpsUrl(image) ? image : '',
    canonicalUrl,
  };
}

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A `<meta>` of the shell by its `name` or `property`, however its attributes are laid out. */
const metaTag = (attr: 'name' | 'property', key: string): RegExp =>
  new RegExp(`<meta\\s+${attr}="${key.replace(/[.:]/g, '\\$&')}"[^>]*>`, 'i');

/**
 * The shell with the site's head. Returns null when the shell has no robots tag to change: then the
 * page could not be made indexable, and the caller serves it as it is.
 */
export function siteHead(shell: string, site: SiteSummary): string | null {
  const robots = metaTag('name', 'robots');
  if (!robots.test(shell) || !shell.includes('</head>')) return null;
  const title = escapeHtml(site.title);
  const description = escapeHtml(site.description);
  const canonical = escapeHtml(site.canonicalUrl);

  let html = shell.replace(robots, '<meta name="robots" content="index, follow" />');
  html = html.replace(/<title>[^<]*<\/title>/i, () => `<title>${title}</title>`);
  const replacements: [RegExp, string][] = [
    [metaTag('name', 'description'), `<meta name="description" content="${description}" />`],
    [metaTag('property', 'og:title'), `<meta property="og:title" content="${title}" />`],
    [metaTag('property', 'og:description'), `<meta property="og:description" content="${description}" />`],
    [metaTag('property', 'og:site_name'), `<meta property="og:site_name" content="${escapeHtml(site.siteName)}" />`],
    [metaTag('name', 'twitter:title'), `<meta name="twitter:title" content="${title}" />`],
    [metaTag('name', 'twitter:description'), `<meta name="twitter:description" content="${description}" />`],
  ];
  if (site.image) {
    const image = escapeHtml(site.image);
    replacements.push(
      [metaTag('property', 'og:image'), `<meta property="og:image" content="${image}" />`],
      [metaTag('name', 'twitter:image'), `<meta name="twitter:image" content="${image}" />`],
      // The size and the words are those of pplCRM's own card.
      [metaTag('property', 'og:image:width'), ''],
      [metaTag('property', 'og:image:height'), ''],
      [metaTag('property', 'og:image:alt'), ''],
      [metaTag('name', 'twitter:image:alt'), ''],
    );
  }
  // A function, so that a `$` in an organization's text is not read as a pattern.
  for (const [pattern, tag] of replacements) html = html.replace(pattern, () => tag);
  const added = `  <link rel="canonical" href="${canonical}" />\n    <meta property="og:url" content="${canonical}" />\n  </head>`;
  return html.replace('</head>', () => added);
}

/** `robots.txt` of an organization's address. What may be listed is decided page by page, in the head. */
export function robotsTxt(origin: string): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;
}

/** The sitemap of an organization's address: its front page, when that is the address to list. */
export function sitemapXml(origin: string, site: SiteSummary | null): string {
  const listed = site && new URL(site.canonicalUrl).origin === origin;
  const entry = listed ? `\n  <url><loc>${escapeHtml(site.canonicalUrl)}</loc></url>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entry}\n</urlset>\n`;
}
