import type { AfterRestoreOptions } from './after-restore';

const STOPPED_FLAG = '--workers-stopped-at';
const RESTORED_FLAG = '--restored-to';
const APPLY_FLAG = '--apply';

/** In UTC and written with the Z, so that a local time is not taken for one. */
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;

function parseTime(flag: string, time: string | undefined): Date {
  if (!time || !UTC_TIME.test(time) || Number.isNaN(Date.parse(time))) {
    throw new Error(`${flag} is required, in UTC, such as 2026-01-31T14:05:00Z`);
  }
  return new Date(time);
}

/** Reads the arguments of `after-restore-cli.ts`. Anything it does not know stops the command. */
export function parseAfterRestoreArgs(args: readonly string[]): AfterRestoreOptions {
  let stopped: string | undefined;
  let restored: string | undefined;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === APPLY_FLAG) apply = true;
    else if (arg === STOPPED_FLAG && stopped === undefined) stopped = args[++i];
    else if (arg === RESTORED_FLAG && restored === undefined) restored = args[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { workersStoppedAt: parseTime(STOPPED_FLAG, stopped), restoredTo: parseTime(RESTORED_FLAG, restored), apply };
}
