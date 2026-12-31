/**
 * The program of one HTML cleaning thread. `app/lib/mail/html-cleaning-threads.ts` starts it and says
 * how. It is an entry point of its own in `project.json`, because a thread is started from a file, and
 * stands beside main.ts so that the build puts the two files side by side.
 */
import { parentPort } from 'node:worker_threads';
import { cleanHtml } from './app/lib/mail/html-cleaning';
import type { CleaningAnswer, CleaningRequest } from './app/lib/mail/html-cleaning-threads';

const port = parentPort;
if (!port) throw new Error('html-cleaning.worker runs only as a thread.');

const answer = (message: CleaningAnswer): void => port.postMessage(message);

port.on('message', ({ mode, html }: CleaningRequest) => {
  try {
    answer({ kind: 'cleaned', html: cleanHtml(mode, html) });
  } catch (err) {
    // The text of the error only: an error of the HTML library cannot be sent to another thread.
    answer({ kind: 'failed', reason: err instanceof Error ? err.message : String(err) });
  }
});

answer({ kind: 'ready' });
