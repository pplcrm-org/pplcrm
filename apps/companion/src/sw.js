/* global self, caches, fetch, Response, URL, setTimeout, clearTimeout */
/**
 * Companion service worker.
 *
 * Runs in the ServiceWorkerGlobalScope, not the window — hence the `global` declaration above,
 * which is how a flat ESLint config learns about `self`/`caches`/`fetch` here. It is plain JS on
 * purpose: it is copied verbatim to the output root as an asset, never bundled.
 *
 * Its one job: the app's own files load with no signal, so that a volunteer who reloads in a dead
 * zone gets the app back. What the app then shows (the turf copy, the unsent results) is the app's
 * business — nothing from `/api/` and no page address is ever stored here.
 *
 * Deliberately hand-written rather than @angular/service-worker: ngsw needs a build-time asset
 * manifest, and this app's need is narrower.
 *
 * How it stays correct across releases:
 * - A page load asks the network first, so a new release is used as soon as there is signal. The
 *   stored page is used only when the network fails or takes longer than NAVIGATION_WAIT_MS.
 * - File names contain a hash of their content, so a stored file is never out of date. The deploy keeps
 *   this true when it writes the maps key into the scripts (tools/deploy/inject-maps-key.mjs).
 * - A release is stored as a whole: all its files first, the page last. A download that breaks off
 *   leaves the previous release in place, complete.
 */

// Bump to evict everything from older builds.
const CACHE = 'pplcrm-companion-v3';
/** The one stored page. Every route of the app is this same page. */
const PAGE_KEY = '/index.html';
/** The file list of the stored release, so the next one can delete what is no longer used. */
const FILES_KEY = '/__release-files';
/** How long a page load may take before the stored page is shown instead. */
const NAVIGATION_WAIT_MS = 4000;

/**
 * The names the build gives its files: `chunk-HASH.js`, `styles-HASH.css`, and fonts under
 * `media/`. Only these, because a name that is not a real file would keep a release from storing.
 */
const BUILD_FILE = /(?:media\/[\w-]+|chunk|main|polyfills|styles)-[\w-]{8}\.(?:js|css|woff2)/g;
/** Icons are separate files, named in the scripts. */
const ICON_FILE = /assets\/icons\/[\w-]+\.svg/g;

/** Requests that must always reach the network. A stored answer could be out of date or private. */
function isApiRequest(url) {
  return url.pathname.startsWith('/api/');
}

/** Same-origin static files. */
function isCacheableAsset(url) {
  return (
    url.origin === self.location.origin &&
    /\.(?:js|css|woff2?|ttf|png|jpe?g|svg|webp|ico|webmanifest)$/i.test(url.pathname)
  );
}

function isPage(response) {
  return (response.headers.get('content-type') ?? '').includes('text/html');
}

/**
 * Whether an answer for a file is really that file. The server answers an unknown address with the
 * app page and status 200, so during a release a script can come back as HTML. Storing that would
 * break the app until the cache is cleared.
 */
function isRealFile(response) {
  return response.ok && response.type === 'basic' && !isPage(response);
}

/** Store every file the page leads to, following the names found in each script and stylesheet. */
async function storeFiles(cache, html) {
  const done = new Set();
  let next = [...new Set(html.match(BUILD_FILE) ?? [])];
  while (next.length > 0) {
    const found = new Set();
    await Promise.all(
      next.map(async (file) => {
        done.add(file);
        const path = `/${file}`;
        let response = await cache.match(path);
        if (!response) {
          response = await fetch(path);
          if (!isRealFile(response)) throw new Error(`Could not store ${path}`);
          await cache.put(path, response.clone());
        }
        if (!/\.(?:js|css)$/.test(file)) return;
        const text = await response.text();
        for (const name of text.match(BUILD_FILE) ?? []) found.add(name);
      }),
    );
    next = [...found].filter((file) => !done.has(file));
  }
  return [...done].map((file) => `/${file}`);
}

/** Store a release: its files, then the page. Throws, leaving the old page in place, if any is missing. */
async function storeRelease(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const stored = await cache.match(PAGE_KEY);
  if (stored && (await stored.text()) === html) return;
  const files = await storeFiles(cache, html);
  const previous = (await (await cache.match(FILES_KEY))?.json()) ?? [];
  await cache.put(FILES_KEY, new Response(JSON.stringify(files)));
  await cache.put(PAGE_KEY, response);
  // The previous release's files stay for one release more: a page opened before may need them.
  const keep = new Set([...files, ...previous]);
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (/-[\w-]{8}\.(?:js|css|woff2)$/.test(path) && !keep.has(path)) await cache.delete(request);
  }
}

/** Icons the scripts name. One that is missing is not a reason to refuse the release. */
async function storeIcons() {
  const cache = await caches.open(CACHE);
  const files = (await (await cache.match(FILES_KEY))?.json()) ?? [];
  const icons = new Set();
  for (const file of files.filter((path) => path.endsWith('.js'))) {
    const script = await cache.match(file);
    for (const icon of (await script?.text())?.match(ICON_FILE) ?? []) icons.add(`/${icon}`);
  }
  for (const icon of icons) {
    if (await cache.match(icon)) continue;
    const response = await fetch(icon);
    if (isRealFile(response)) await cache.put(icon, response);
  }
}

async function update(response) {
  try {
    await storeRelease(response);
    await storeIcons();
  } catch {
    // Not complete. The next page load tries again.
  }
}

/** Network first, then the stored page when the network fails or is slow. */
async function openPage(event) {
  const network = fetch(event.request).then((response) => {
    if (response.ok && response.type === 'basic' && !response.redirected && isPage(response)) {
      event.waitUntil(update(response.clone()));
    }
    return response;
  });
  // Keeps the worker alive, so that a slow answer still updates the stored release.
  event.waitUntil(network.catch(() => undefined));
  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(resolve, NAVIGATION_WAIT_MS);
  });
  const first = await Promise.race([network.catch(() => undefined), slow]);
  clearTimeout(timer);
  // A failing server (5xx) is no better than no answer: the app can still open what it has.
  if (first && first.status < 500) return first;
  return (await caches.match(PAGE_KEY)) ?? first ?? network;
}

/**
 * `ignoreVary`: a file is the same for whoever asks. A server or proxy that adds `Vary: Origin` would
 * otherwise hide the stored scripts and fonts, because the browser asks for those with other headers
 * than this worker stored them with, and the app would open as a blank page.
 */
async function openFile(request) {
  const stored = await caches.match(request, { ignoreVary: true });
  if (stored) return stored;
  const response = await fetch(request);
  if (isRealFile(response)) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

self.addEventListener('install', (event) => {
  // The page that registers this worker loaded its files before the worker existed, so they are
  // all fetched here. '/' rather than '/index.html', which the server redirects.
  event.waitUntil(
    fetch('/')
      .then((response) => (response.ok && isPage(response) ? update(response) : undefined))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (isApiRequest(url)) return; // straight to the network, always

  if (request.mode === 'navigate') event.respondWith(openPage(event));
  else if (isCacheableAsset(url)) event.respondWith(openFile(request));
});
