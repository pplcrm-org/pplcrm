import { env } from '../../../env';

/**
 * Fixed addresses and names of the AI connector (docs/spec/ai-connector.md).
 *
 * This module is the SPIKE described there: it proves sign-in and the protocol with one tool that
 * returns no supporter data. It is off unless AI_CONNECTOR_ENABLED is 'true'.
 */

/** The API's own origin. It is both the OAuth issuer and the server that holds the data. */
export const CONNECTOR_ISSUER = new URL(env.apiUrl).origin;

/** What the person types into their AI app, and the only audience a token is issued for. */
export const CONNECTOR_RESOURCE = `${CONNECTOR_ISSUER}/mcp`;

export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource/mcp';
export const RESOURCE_METADATA_URL = `${CONNECTOR_ISSUER}${RESOURCE_METADATA_PATH}`;

export const READ_SCOPE = 'workspace:read';
/** Claude asks for a refresh token only when the authorization server lists this scope. */
export const OFFLINE_SCOPE = 'offline_access';

/** `resource` as sent by a client: the same address with or without a trailing slash. */
export function isConnectorResource(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}` === CONNECTOR_RESOURCE && !url.search && !url.hash;
}
