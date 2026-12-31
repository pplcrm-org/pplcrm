import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooManyRequestsError } from '../../errors/app-errors';
import {
  type CleaningCaller,
  HtmlCleaningThreads,
  MAX_WAITING_TEXTS,
  MAX_WAITING_TEXTS_PER_WORKSPACE,
} from './html-cleaning-threads';

/** Each test starts threads, which read the HTML library again. */
const TIME_ALLOWED_MS = 60_000;

/** Within the counted limits, and needs minutes: only the time limit stops it. */
const SLOW = `<foo>${'<br>'.repeat(60_000)}`;
const request = (tenantId: string): CleaningCaller => ({ tenantId, from: 'request' });
const job = (tenantId: string): CleaningCaller => ({ tenantId, from: 'job' });

describe('HtmlCleaningThreads', () => {
  let threads: HtmlCleaningThreads;
  /** Texts still waiting when a test closes the threads are refused, which is not what it is about. */
  const ignore = (text: Promise<unknown>): void => void text.catch(() => undefined);

  afterEach(() => threads.close());

  it(
    'cleans an ordinary text of another workspace while one workspace has several slow ones',
    async () => {
      threads = new HtmlCleaningThreads({ limitMs: 1_500 });
      const done: string[] = [];
      const slow = [1, 2, 3].map((n) =>
        threads.clean('fragment', SLOW, job('1')).then((html) => done.push(`slow ${n}: ${html}`)),
      );
      // Both threads run when these are timed: the start of a thread is not part of the comparison.
      await threads.clean('fragment', '<p onclick="x()">a</p>', job('2'));
      const before = done.length;
      for (let i = 0; i < 20; i++) {
        expect(await threads.clean('fragment', `<p onclick="x()">${i}</p>`, job('2'))).toBe(`<p>${i}</p>`);
      }
      // Twenty ordinary texts passed in less than the time of two slow ones.
      expect(done.length - before).toBeLessThan(2);
      await Promise.all(slow);
      expect(done).toEqual(['slow 1: null', 'slow 2: null', 'slow 3: null']);
      expect(threads.threadCount).toBeLessThanOrEqual(2);
    },
    TIME_ALLOWED_MS,
  );

  it(
    'cleans one text of a workspace at a time, in order, and lets workspaces take turns',
    async () => {
      threads = new HtmlCleaningThreads({ limitMs: 1_000 });
      const done: string[] = [];
      const add = (tenantId: string, name: string, html = `<p>${name}</p>`): Promise<unknown> =>
        threads.clean('fragment', html, request(tenantId)).then(() => done.push(name));
      // Two workspaces keep both threads busy while the others line up.
      const all = [add('1', '1a', SLOW), add('2', '2a', SLOW)];
      expect(threads.threadCount).toBe(2);
      all.push(add('3', '3a'), add('3', '3b'), add('3', '3c'), add('4', '4a'));
      await Promise.all(all);
      const at = (name: string): number => done.indexOf(name);
      expect(at('4a')).toBeLessThan(at('3c'));
      expect([at('3a'), at('3b'), at('3c')]).toEqual([at('3a'), at('3b'), at('3c')].sort((a, b) => a - b));
    },
    TIME_ALLOWED_MS,
  );

  it('refuses a request when its workspace has too many texts waiting, but not a job or another workspace', async () => {
    threads = new HtmlCleaningThreads();
    ignore(threads.clean('fragment', SLOW, request('1')));
    for (let i = 0; i < MAX_WAITING_TEXTS_PER_WORKSPACE - 1; i++) ignore(threads.clean('fragment', 'x', request('1')));

    const last = threads.clean('fragment', 'x', request('1'));
    ignore(last);
    await expect(threads.clean('fragment', 'x', request('1'))).rejects.toBeInstanceOf(TooManyRequestsError);

    const outcome = vi.fn();
    threads.clean('fragment', 'x', job('1')).catch(outcome);
    ignore(threads.clean('fragment', 'x', request('2')));
    last.catch(outcome);
    await Promise.resolve();
    expect(outcome).not.toHaveBeenCalled();
  });

  it('refuses a request when too many texts wait in all workspaces together', async () => {
    threads = new HtmlCleaningThreads();
    // Two texts are being cleaned, the others wait.
    ignore(threads.clean('fragment', SLOW, request('1')));
    ignore(threads.clean('fragment', SLOW, request('2')));
    for (let i = 0; i < MAX_WAITING_TEXTS - 1; i++) {
      ignore(threads.clean('fragment', 'x', request(String(1 + (i % 10)))));
    }
    const refused = vi.fn();
    threads.clean('fragment', 'x', request('90')).catch(refused);
    await Promise.resolve();
    expect(refused).not.toHaveBeenCalled();
    await expect(threads.clean('fragment', 'x', request('91'))).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('refuses a request when the texts of its workspace that wait are too long together', async () => {
    threads = new HtmlCleaningThreads();
    const large = 'x'.repeat(10_000_000);
    ignore(threads.clean('fragment', SLOW, request('1')));
    ignore(threads.clean('fragment', large, request('1')));
    const refused = vi.fn();
    threads.clean('fragment', large, request('1')).catch(refused);
    await Promise.resolve();
    expect(refused).not.toHaveBeenCalled();
    await expect(threads.clean('fragment', 'x', request('1'))).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it(
    'gives null for a text that needs more memory than a thread may use, and cleans the next',
    async () => {
      threads = new HtmlCleaningThreads({ heapMb: 110 });
      const large = `<table>${'<tr><td>c</td></tr>'.repeat(49_000)}</table>`;
      expect(await threads.clean('fragment', large, job('1'))).toBeNull();
      expect(await threads.clean('fragment', '<p onclick="x()">a</p>', job('1'))).toBe('<p>a</p>');
    },
    TIME_ALLOWED_MS,
  );

  it(
    'has room for the largest text within the counted limits',
    async () => {
      threads = new HtmlCleaningThreads({ limitMs: 30_000 });
      const large = `<table><tbody>${`<tr><td>${'ä'.repeat(185)}</td></tr>`.repeat(49_000)}</tbody></table>`;
      const cleaned = await threads.clean('fragment', large, job('1'));
      expect(cleaned === large).toBe(true);
    },
    TIME_ALLOWED_MS,
  );

  it(
    'reports an error when a thread crashes, and cleans the next text',
    async () => {
      threads = new HtmlCleaningThreads();
      const interrupted = threads.clean('fragment', SLOW, job('1'));
      const [thread] = [...(threads as any).threads];
      void thread.worker.terminate();
      await expect(interrupted).rejects.toThrow('Something went wrong');
      expect(await threads.clean('fragment', '<p onclick="x()">a</p>', job('1'))).toBe('<p>a</p>');
    },
    TIME_ALLOWED_MS,
  );

  it(
    'ends the second thread when it has nothing to do, and keeps the first',
    async () => {
      threads = new HtmlCleaningThreads({ spareIdleMs: 50 });
      await Promise.all([threads.clean('fragment', 'a', job('1')), threads.clean('fragment', 'b', job('2'))]);
      await vi.waitFor(() => expect(threads.threadCount).toBe(1), { timeout: 10_000 });
      expect(await threads.clean('fragment', '<p onclick="x()">a</p>', job('1'))).toBe('<p>a</p>');
    },
    TIME_ALLOWED_MS,
  );

  it('refuses what waits when it closes, and every text after that', async () => {
    threads = new HtmlCleaningThreads();
    const running = threads.clean('fragment', SLOW, job('1'));
    const waiting = threads.clean('fragment', 'x', job('1'));
    const outcomes = Promise.allSettled([running, waiting]);
    await threads.close();
    expect((await outcomes).map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
    await expect(threads.clean('fragment', 'x', job('1'))).rejects.toThrow('stopping');
    expect(threads.threadCount).toBe(0);
  });
});
