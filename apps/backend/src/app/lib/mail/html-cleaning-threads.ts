import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, type WorkerOptions } from 'node:worker_threads';

import { InternalError, TooManyRequestsError } from '../../errors/app-errors';
import { logger } from '../../logger';
import type { CleaningMode } from './html-cleaning';

/** What a thread is sent. It works on one text at a time. */
export interface CleaningRequest {
  mode: CleaningMode;
  html: string;
}

/** What a thread sends back: once that it has started, then one answer to each request. */
export type CleaningAnswer =
  | { kind: 'ready' }
  /** `html` is null when the text is over the limits of `isHtmlTooComplex`. */
  | { kind: 'cleaned'; html: string | null }
  | { kind: 'failed'; reason: string };

/** Who a text is cleaned for. */
export interface CleaningCaller {
  tenantId: string;
  /**
   * A request is refused while too many texts wait. A job is not: it waits for each text before it
   * goes on to the next, so the number of jobs running at once is the limit.
   */
  from: 'request' | 'job';
}

/**
 * The longest that cleaning one text may take. An ordinary email of 1 MB takes less than a second.
 * The limits in `isHtmlTooComplex` cannot hold every kind of slow HTML: one unknown element around
 * 20,000 line breaks (78 KB) needs 13 seconds, and twice as many need four times as long.
 */
const MAX_CLEANING_MS = 5_000;

/** How long a new thread may take until it is ready. It takes one to two seconds on a busy computer. */
const MAX_START_MS = 60_000;

/**
 * One thread is kept. The second starts when a text waits while the first is busy, and ends when it has
 * had nothing to do for this long. Waiting, a thread takes about 50 MB of the container's 1 GiB.
 */
const MAX_THREADS = 2;
const SPARE_THREAD_IDLE_MS = 60_000;

/**
 * The heap of one thread. The largest text within the limits (150,000 parts, 10 MB) needs about 220 MB.
 * A text that needs more ends its thread, not the process, and is treated like one that takes too long.
 */
const MAX_THREAD_HEAP_MB = 256;

/** How many texts, and how many characters, may wait: for one workspace, and for all of them. */
export const MAX_WAITING_TEXTS_PER_WORKSPACE = 20;
export const MAX_WAITING_TEXTS = 100;
const MAX_WAITING_CHARS_PER_WORKSPACE = 20_000_000;
const MAX_WAITING_CHARS = 60_000_000;

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The file of a thread's program and how Node must run it. */
function threadProgram(): { file: string; options: WorkerOptions } {
  // In the bundle this module is part of main.js, and the program is the file next to it.
  const built = path.join(HERE, 'html-cleaning.worker.js');
  if (existsSync(built)) return { file: built, options: {} };
  // From source (tests, scripts) the program is TypeScript, which a new thread reads through tsx.
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  return {
    file: path.join(HERE, '../../../html-cleaning.worker.ts'),
    options: { execArgv: ['--import', tsx] },
  };
}

interface Task extends CleaningRequest {
  tenantId: string;
  resolve(html: string | null): void;
  reject(err: Error): void;
}

interface Thread {
  worker: Worker;
  isReady: boolean;
  task: Task | null;
  timer: NodeJS.Timeout | null;
}

/**
 * Cleans HTML in threads of their own, so that a slow text does not stop the thread that answers every
 * request and health check and runs every job.
 *
 * Workspaces take turns, and no more than one text of a workspace is cleaned at a time. With two
 * threads, the slow texts of one workspace therefore never hold up another.
 */
export class HtmlCleaningThreads {
  private readonly limitMs: number;
  private readonly spareIdleMs: number;
  private readonly heapMb: number;
  private readonly threads = new Set<Thread>();
  /** The texts that wait, by workspace. The workspace whose turn is next comes first. */
  private readonly waiting = new Map<string, Task[]>();
  private isClosed = false;

  constructor(options: { limitMs?: number; spareIdleMs?: number; heapMb?: number } = {}) {
    this.limitMs = options.limitMs ?? MAX_CLEANING_MS;
    this.spareIdleMs = options.spareIdleMs ?? SPARE_THREAD_IDLE_MS;
    this.heapMb = options.heapMb ?? MAX_THREAD_HEAP_MB;
  }

  public get threadCount(): number {
    return this.threads.size;
  }

  /** The cleaned HTML, or null when it is over a limit, or takes too long or too much memory. */
  public clean(mode: CleaningMode, html: string, caller: CleaningCaller): Promise<string | null> {
    if (this.isClosed) return Promise.reject(new InternalError('The server is stopping. Try again in a minute.'));
    const tenantId = String(caller.tenantId);
    if (caller.from === 'request' && !this.hasPlaceFor(tenantId, html)) {
      return Promise.reject(new TooManyRequestsError('Too many messages are being processed. Try again in a minute.'));
    }
    return new Promise((resolve, reject) => {
      const task: Task = { mode, html, tenantId, resolve, reject };
      const own = this.waiting.get(tenantId);
      if (own) own.push(task);
      else this.waiting.set(tenantId, [task]);
      this.assignWaiting();
    });
  }

  /** Ends the threads. Texts that wait or are being cleaned are refused. */
  public async close(): Promise<void> {
    this.isClosed = true;
    const stopped = new InternalError('The server is stopping. Try again in a minute.');
    for (const tasks of this.waiting.values()) for (const task of tasks) task.reject(stopped);
    this.waiting.clear();
    const threads = [...this.threads];
    for (const thread of threads) this.release(thread)?.reject(stopped);
    await Promise.all(threads.map((thread) => thread.worker.terminate()));
  }

  /** One text may always wait, however long it is. */
  private hasPlaceFor(tenantId: string, html: string): boolean {
    const charsOf = (tasks: Task[]): number => tasks.reduce((sum, task) => sum + task.html.length, 0);
    const own = this.waiting.get(tenantId) ?? [];
    if (own.length === 0 && this.waiting.size === 0) return true;
    const all = [...this.waiting.values()].flat();
    if (own.length >= MAX_WAITING_TEXTS_PER_WORKSPACE || all.length >= MAX_WAITING_TEXTS) return false;
    if (own.length > 0 && charsOf(own) + html.length > MAX_WAITING_CHARS_PER_WORKSPACE) return false;
    return charsOf(all) + html.length <= MAX_WAITING_CHARS;
  }

  private assignWaiting(): void {
    while (!this.isClosed) {
      const idle = [...this.threads].find((thread) => thread.task === null);
      if (!idle && this.threads.size >= MAX_THREADS) return;
      const task = this.takeNext();
      if (!task) return;
      let thread = idle;
      try {
        thread ??= this.start();
      } catch (err) {
        logger.error({ err }, 'A thread for cleaning HTML could not be started');
        task.reject(new InternalError(undefined, undefined, { cause: err }));
        continue;
      }
      this.give(thread, task);
    }
  }

  /** The oldest text of the first workspace in line that has none being cleaned. */
  private takeNext(): Task | null {
    const served = new Set([...this.threads].map((thread) => thread.task?.tenantId));
    for (const [tenantId, tasks] of this.waiting) {
      if (served.has(tenantId)) continue;
      const task = tasks.shift();
      // Back in at the end, if it has more.
      this.waiting.delete(tenantId);
      if (tasks.length > 0) this.waiting.set(tenantId, tasks);
      if (task) return task;
    }
    return null;
  }

  private start(): Thread {
    const { file, options } = threadProgram();
    const worker = new Worker(file, { ...options, resourceLimits: { maxOldGenerationSizeMb: this.heapMb } });
    const thread: Thread = { worker, isReady: false, task: null, timer: null };
    this.threads.add(thread);
    worker.on('message', (answer: CleaningAnswer) => this.onAnswer(thread, answer));
    worker.on('error', (err: unknown) => this.onEnded(thread, err));
    worker.on('exit', (code) => this.onEnded(thread, new Error(`The thread ended with code ${code}`)));
    return thread;
  }

  private give(thread: Thread, task: Task): void {
    thread.task = task;
    // The process must not end while somebody waits for an answer, and must not stay for an idle thread.
    thread.worker.ref();
    this.setTimer(thread, thread.isReady ? this.limitMs : MAX_START_MS);
    const request: CleaningRequest = { mode: task.mode, html: task.html };
    thread.worker.postMessage(request);
  }

  private setTimer(thread: Thread, ms: number): void {
    if (thread.timer) clearTimeout(thread.timer);
    thread.timer = setTimeout(() => {
      // When this thread was held up itself, the answer may have arrived and be read only after the
      // timers. It is read before what setImmediate runs.
      const { task } = thread;
      setImmediate(() => {
        if (thread.task === task && this.threads.has(thread)) this.onTimeUp(thread);
      });
    }, ms);
  }

  private onTimeUp(thread: Thread): void {
    const { isReady } = thread;
    const task = this.release(thread);
    this.end(thread);
    if (isReady) task?.resolve(null);
    else
      task?.reject(new InternalError(undefined, undefined, { cause: new Error('The thread did not start in time') }));
    this.assignWaiting();
  }

  private onAnswer(thread: Thread, answer: CleaningAnswer): void {
    if (!this.threads.has(thread)) return;
    if (answer.kind === 'ready') {
      thread.isReady = true;
      // The time for a text counts from here, without the start of the thread.
      if (thread.task) this.setTimer(thread, this.limitMs);
      return;
    }
    const { task } = thread;
    this.becomeIdle(thread);
    if (answer.kind === 'cleaned') task?.resolve(answer.html);
    else task?.reject(new InternalError(undefined, undefined, { cause: new Error(answer.reason) }));
    this.assignWaiting();
  }

  /** The thread ended by itself: a crash, or more memory than it may use. The next text starts another. */
  private onEnded(thread: Thread, err: unknown): void {
    if (!this.threads.has(thread)) return;
    const task = this.release(thread);
    if (err instanceof Error && 'code' in err && err.code === 'ERR_WORKER_OUT_OF_MEMORY') {
      logger.warn('Cleaning one HTML text needed more memory than allowed; the thread was ended');
      task?.resolve(null);
    } else {
      logger.error({ err }, 'A thread for cleaning HTML ended unexpectedly');
      task?.reject(new InternalError(undefined, undefined, { cause: err }));
    }
    this.assignWaiting();
  }

  private becomeIdle(thread: Thread): void {
    thread.task = null;
    thread.worker.unref();
    if (thread.timer) clearTimeout(thread.timer);
    thread.timer = setTimeout(() => {
      if (thread.task || this.threads.size < MAX_THREADS || !this.threads.has(thread)) return;
      this.release(thread);
      this.end(thread);
    }, this.spareIdleMs);
    thread.timer.unref();
  }

  /** Stops counting on this thread. Returns the text it was working on. */
  private release(thread: Thread): Task | null {
    const { task } = thread;
    thread.task = null;
    if (thread.timer) clearTimeout(thread.timer);
    thread.timer = null;
    this.threads.delete(thread);
    return task;
  }

  private end(thread: Thread): void {
    thread.worker.terminate().catch((err: unknown) => logger.error({ err }, 'A cleaning thread could not be ended'));
  }
}
