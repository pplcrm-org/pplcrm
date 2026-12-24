import { Script, createContext } from 'vm';

/** Node's error when a script is stopped because of its `timeout`. */
const STOPPED_CODE = 'ERR_SCRIPT_EXECUTION_TIMEOUT';

const context: { work: (() => unknown) | null } = { work: null };
createContext(context);
const script = new Script('work()');

/**
 * Runs `work`, which must not be asynchronous, and stops it after `limitMs`. Returns null when it was
 * stopped, otherwise its result; an error of its own is thrown on.
 *
 * A timer cannot stop work that never gives the thread back. The `timeout` of Node's `vm` module can:
 * another thread watches the time. The work is stopped at any point, without its `finally` blocks, so
 * whatever it was changing must not be used afterwards.
 */
export function runWithinTime<T>(limitMs: number, work: () => T): { value: T } | null {
  let done: { value: T } | null = null;
  context.work = () => {
    done = { value: work() };
  };
  try {
    script.runInContext(context, { timeout: limitMs });
    return done;
  } catch (err) {
    // Not an instance of our own Error class: Node makes it in the context of the script.
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === STOPPED_CODE) return null;
    throw err;
  } finally {
    context.work = null;
  }
}
