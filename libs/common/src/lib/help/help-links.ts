/**
 * Route classification for the pages and Markdown files of the website.
 *
 * `parseHelpInline` only emits links whose target starts with `/`, so every
 * route reaching `classifyHelpRoute` is an internal one. This splits those
 * into links to the website's docs pages and links that open the CRM.
 */

export type HelpRouteTarget =
  | { kind: 'help'; id: string } // an in-help article link, e.g. /help/dashboard -> id 'dashboard'
  | { kind: 'help-home' } // the list of articles, /help
  | { kind: 'app'; path: string }; // any other internal app route, e.g. /people

const HELP_HOME_ROUTE = /^\/help\/?$/;
const HELP_ROUTE = /^\/help\/(.+)$/;

/**
 * Classifies an internal route (always starting with `/`): `/help/:id` links
 * become `{ kind: 'help', id }`, `/help` becomes `{ kind: 'help-home' }`, everything else `{ kind: 'app', path }`.
 */
export function classifyHelpRoute(route: string): HelpRouteTarget {
  const id = HELP_ROUTE.exec(route)?.[1];
  if (id !== undefined) {
    return { kind: 'help', id };
  }
  if (HELP_HOME_ROUTE.test(route)) return { kind: 'help-home' };
  return { kind: 'app', path: route };
}
