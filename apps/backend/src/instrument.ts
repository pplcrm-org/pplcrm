import * as Sentry from '@sentry/node';

import { scrubEventLinkTokens } from './app/lib/link-tokens';

// Sentry must initialize before anything it instruments, so this module is the FIRST import in
// main.ts. It reads process.env raw (not ./env) — importing ./env here would run its
// throw-on-invalid Zod parse before Sentry can capture anything, and would drag app modules into
// the pre-instrumentation import graph. link-tokens.ts imports nothing.
//
// Errors-only to start (tracesSampleRate 0); no PII: error reports carry technical failure
// details, never workspace records — that is what the privacy policy promises (see
// apps/website/src/app/legal/privacy-content.ts, subprocessors), so the scrubbing in beforeSend
// is a product commitment, not a nicety.
Sentry.init({
  dsn: process.env['SENTRY_DSN'],
  enabled: Boolean(process.env['SENTRY_DSN']),
  environment: process.env['NODE_ENV'] ?? 'development',
  tracesSampleRate: 0,
  // Sentry 11 replaced `sendDefaultPii` with `dataCollection`, and an UNSET `dataCollection`
  // collects user info, cookies, bodies, query params and DB/queue/AI payloads by default. Every
  // category is listed explicitly so a future default change cannot widen what we send.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: {
        deny: [
          'cookie',
          'authorization',
          'x-companion-session',
          'x-forwarded-for',
          'x-real-ip',
          'cf-connecting-ip',
          'true-client-ip',
          'x-pplcrm-edge-secret',
          'x-pplcrm-visitor-ip',
          'forwarded',
          'via',
        ],
      },
      response: { deny: ['set-cookie'] },
    },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
  },
  beforeSend(event) {
    if (event.request) {
      delete event.request.cookies;
      delete event.request.data;
      if (event.request.headers) {
        delete event.request.headers['cookie'];
        delete event.request.headers['authorization'];
        delete event.request.headers['x-companion-session'];
        delete event.request.headers['x-pplcrm-edge-secret'];
        delete event.request.headers['x-pplcrm-visitor-ip'];
      }
    }
    if (event.user) {
      delete event.user.email;
      delete event.user.ip_address;
      delete event.user.username;
    }
    // Volunteer, donor, unsubscribe, sign-in and download links: the code in them is a credential.
    scrubEventLinkTokens(event);
    return event;
  },
});
