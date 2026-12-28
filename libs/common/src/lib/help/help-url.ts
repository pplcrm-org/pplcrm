/** The Help Center: public pages on the website, one per article. */
const HELP_CENTER_URL = 'https://pplcrm.com/docs';

/** The web page of a help article, or of the whole Help Center when no article is given. */
export function helpUrl(articleId = ''): string {
  return articleId ? `${HELP_CENTER_URL}/${encodeURIComponent(articleId)}` : HELP_CENTER_URL;
}
