import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { env } from '../../../env';
import { logger } from '../../logger';
import type { ConnectorCaller } from './connector-caller';

const ROLE_NAMES: Readonly<Record<string, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  user: 'Editor',
  viewer: 'Viewer',
};

const connectionStatusSchema = z.strictObject({
  workspace: z.string(),
  signed_in_as: z.string(),
  role: z.string(),
  plan: z.string(),
  campaign: z.string().describe('The campaign this person works in, or "All campaigns"'),
});

/** The tools for one request. Built each time, because the server holds nothing between requests. */
function buildServer(caller: ConnectorCaller): McpServer {
  const server = new McpServer({ name: 'pplcrm', title: 'pplCRM', version: env.buildSha });

  server.registerTool(
    'check_connection',
    {
      title: 'Check the pplCRM connection',
      description:
        'Shows which pplCRM workspace is connected, who is signed in, their role, plan and campaign. ' +
        'Returns no supporter data.',
      inputSchema: z.strictObject({}),
      outputSchema: connectionStatusSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => {
      const status: z.infer<typeof connectionStatusSchema> = {
        workspace: caller.workspaceName,
        signed_in_as: caller.personName,
        role: ROLE_NAMES[caller.role] ?? 'Unknown',
        plan: caller.planName,
        campaign: caller.campaign?.name ?? 'All campaigns',
      };
      return { content: [{ type: 'text', text: JSON.stringify(status) }], structuredContent: status };
    },
  );

  return server;
}

/**
 * Answers one MCP request for `caller`. The handler serves both the 2026-07-28 protocol and the 2025
 * versions that Claude documents. There is nothing to subscribe to, so no stream is ever left open.
 */
export function answerMcpRequest(request: Request, body: unknown, caller: ConnectorCaller): Promise<Response> {
  const handler = createMcpHandler(() => buildServer(caller), {
    maxSubscriptions: 0,
    onerror: (err) => logger.warn({ err }, 'AI connector request failed'),
  });
  return handler.fetch(request, { parsedBody: body });
}
