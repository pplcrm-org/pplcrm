#!/usr/bin/env node
/**
 * Writes the Cloudflare `_headers` file for one of the four static sites.
 *
 *   node tools/deploy/static-headers.mjs <app|forms|companion|website> <folder with the built site>
 *
 * deploy.yml runs this right before it publishes each site. The file is written then, and not kept
 * next to each app, for two reasons: `app` and `forms` publish the same folder but need different
 * framing rules, and the hashes of the inline scripts must match the HTML that was really built.
 *
 * The Content-Security-Policy is enforced: the browser blocks every script, request and frame from an
 * address that is not listed here. Adding an outside service to a site means adding its address to SITES.
 *
 * Script and style files keep Cloudflare's default cache time on purpose. A request for a script
 * that no longer exists is answered with index.html, so a long cache time would keep that wrong
 * answer in the visitor's browser for as long. In the CRM app the maps key is also written into the
 * scripts after their names are fixed, so a new key does not change the names there. (The companion's
 * scripts do get new names: inject-maps-key.mjs.)
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Cloudflare refuses longer lines. */
const MAX_LINE_LENGTH = 2000;

const API_ORIGIN = 'https://api.pplcrm.com';
// Imports, files and boundary maps go from the browser straight to this storage account
// (StorageService.generateWriteSasUrl). Its exact name, because anyone can own another one.
const UPLOAD_ORIGIN = 'https://pplcrmcadstorage.blob.core.windows.net';
// developers.google.com/maps/documentation/javascript/content-security-policy
const MAPS_SCRIPTS = ['https://*.googleapis.com', 'https://*.gstatic.com'];

// The bot check on the sign-up page. developers.cloudflare.com/turnstile/reference/content-security-policy
const BOT_CHECK = 'https://challenges.cloudflare.com';

// Cloudflare Web Analytics. Cloudflare adds the script to every page it serves; it reports to our own
// domain. Only the marketing site allows it (privacy policy): it sends the page address, and on the
// other sites that address can hold an access token.
const VISIT_COUNT = 'https://static.cloudflareinsights.com';

// The players the rich-text editor embeds; the same two that sanitize-html.pipe.ts lets through.
const VIDEO_PLAYERS = ['https://www.youtube.com', 'https://player.vimeo.com'];

const SITES = {
  // Nothing may show the CRM inside another page.
  app: {
    framable: false,
    maps: true,
    botCheck: true,
    videos: true,
    connect: [API_ORIGIN, UPLOAD_ORIGIN],
    geolocation: false,
  },
  // Same bundle on <org>.pplforms.com. Workspaces embed their forms in their own websites, so
  // framing stays allowed here.
  forms: { framable: true, maps: true, videos: true, connect: [], geolocation: false },
  companion: { framable: false, maps: true, connect: [], geolocation: true },
  // The pricing page asks this service for exchange rates when our own /api/geo-rates has no answer.
  website: { framable: false, maps: false, visitCount: true, connect: ['https://open.er-api.com'], geolocation: false },
};

export const SITE_NAMES = Object.keys(SITES);

/** The CSP source for every inline script the browser would run. Data blocks (JSON) are skipped. */
export function inlineScriptHashes(pages) {
  const hashes = new Set();
  for (const html of pages) {
    for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\ssrc\s*=/i.test(attributes)) continue;
      const type = /\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase();
      if (type && type !== 'text/javascript' && type !== 'module') continue;
      hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
    }
  }
  return [...hashes].sort();
}

export function buildHeaders(siteName, pages) {
  const site = SITES[siteName];
  if (!site) throw new Error(`Unknown site "${siteName}". Use one of: ${SITE_NAMES.join(', ')}.`);

  const botCheck = site.botCheck ? [BOT_CHECK] : [];
  const visitCount = site.visitCount ? [VISIT_COUNT] : [];
  const maps = site.maps ? MAPS_SCRIPTS : [];
  const policy = [
    "default-src 'self'",
    ['script-src', "'self'", ...inlineScriptHashes(pages), ...maps, ...botCheck, ...visitCount].join(' '),
    // Angular, the editor and Google Maps all set styles from scripts.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // Messages and newsletters show pictures from any site.
    "img-src 'self' data: blob: https:",
    ['connect-src', "'self'", ...site.connect, ...maps, ...(site.maps ? ['data:', 'blob:'] : [])].join(' '),
    ["frame-src 'self'", ...botCheck, ...(site.videos ? VIDEO_PLAYERS : [])].join(' '),
    "worker-src 'self' blob:",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    ...(site.framable ? [] : ["frame-ancestors 'none'"]),
  ].join('; ');

  const lines = [
    '/*',
    `  Content-Security-Policy: ${policy}`,
    ...(site.framable ? [] : ['  X-Frame-Options: DENY']),
    '  X-Content-Type-Options: nosniff',
    // Links hold access tokens, so other sites must never see the path. Google Maps needs the origin.
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Strict-Transport-Security: max-age=15552000',
    `  Permissions-Policy: camera=(), microphone=(), usb=(), geolocation=(${site.geolocation ? 'self' : ''})`,
    // Fonts and pictures whose names contain a hash of their content.
    '/media/*',
    '  Cache-Control: public, max-age=2592000',
  ];
  const tooLong = lines.find((line) => line.length > MAX_LINE_LENGTH);
  if (tooLong) {
    throw new Error(
      `Cloudflare allows ${MAX_LINE_LENGTH} characters in a line; this one has ${tooLong.length}: ${tooLong}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function htmlFiles(folder) {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.html'))
    .map((name) => readFileSync(join(folder, name), 'utf8'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [siteName, folder] = process.argv.slice(2);
  if (!siteName || !folder) throw new Error('Usage: static-headers.mjs <site> <folder>');
  const pages = htmlFiles(folder);
  if (pages.length === 0) throw new Error(`No HTML files in ${folder}`);
  writeFileSync(join(folder, '_headers'), buildHeaders(siteName, pages));
  process.stdout.write(`Wrote ${join(folder, '_headers')} for ${siteName} (${pages.length} HTML files read)\n`);
}
