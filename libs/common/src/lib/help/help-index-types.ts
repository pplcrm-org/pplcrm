/** What the CRM knows about a help article: enough to find it and to open its web page, without its text. */
export interface HelpIndexEntry {
  category: string;
  id: string;
  keywords: readonly string[];
  summary: string;
  title: string;
}
