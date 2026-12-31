const TIME_FLAG = '--workers-stopped-at';
const APPLY_FLAG = '--apply';

/** In UTC and written with the Z, so that a local time is not taken for one. */
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;

/** Reads the arguments of `after-restore-cli.ts`. Anything it does not know stops the command. */
export function parseAfterRestoreArgs(args: readonly string[]): { workersStoppedAt: Date; apply: boolean } {
  let time: string | undefined;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === APPLY_FLAG) apply = true;
    else if (arg === TIME_FLAG && time === undefined) time = args[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!time || !UTC_TIME.test(time) || Number.isNaN(Date.parse(time))) {
    throw new Error(`${TIME_FLAG} is required, in UTC, such as 2026-01-31T14:05:00Z`);
  }
  return { workersStoppedAt: new Date(time), apply };
}
