/** Ranking shared by the search of whole articles (website) and of the article index (CRM). */

export interface HelpSearchText {
  /** The article's full text; left out where only the index is available. */
  body?: string;
  category: string;
  keywords: readonly string[];
  summary: string;
  title: string;
}

const SCORE_TITLE = 40;
const SCORE_TITLE_WORD_START = 10;
const SCORE_KEYWORD = 25;
const SCORE_SUMMARY = 15;
const SCORE_CATEGORY = 10;
const SCORE_BODY = 8;
const SCORE_PHRASE_IN_TITLE = 30;

export function normalizeHelpText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function helpSearchTerms(query: string): string[] {
  return normalizeHelpText(query).split(' ').filter(Boolean);
}

/** Does `haystack` contain `term` starting at a word boundary? */
function hasWordStart(haystack: string, term: string): boolean {
  const at = haystack.indexOf(term);
  if (at === -1) return false;
  if (at === 0) return true;
  return !/[a-z0-9]/.test(haystack.charAt(at - 1));
}

/** How well a text matches the query; 0 unless every term is found somewhere in it. */
export function scoreHelpText(text: HelpSearchText, query: string): number {
  const terms = helpSearchTerms(query);
  const title = normalizeHelpText(text.title);
  const summary = normalizeHelpText(text.summary);
  const keywords = text.keywords.map(normalizeHelpText);
  const category = normalizeHelpText(text.category);
  const body = normalizeHelpText(text.body ?? '');

  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += SCORE_TITLE + (hasWordStart(title, term) ? SCORE_TITLE_WORD_START : 0);
    else if (keywords.some((k) => k.includes(term))) score += SCORE_KEYWORD;
    else if (summary.includes(term)) score += SCORE_SUMMARY;
    else if (category.includes(term)) score += SCORE_CATEGORY;
    else if (body.includes(term)) score += SCORE_BODY;
    else return 0;
  }
  if (terms.length > 1 && title.includes(normalizeHelpText(query))) score += SCORE_PHRASE_IN_TITLE;
  return score;
}
