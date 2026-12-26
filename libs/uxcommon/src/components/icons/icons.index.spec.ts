import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { icons } from './icons.index';

/** Where the CRM keeps the files; the companion app is built with the same folder. */
const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../../../apps/frontend/src');

describe('the list of icons', () => {
  it('names a file that exists for every icon', () => {
    const missing = Object.entries(icons).filter(([name, path]) => name !== 'none' && !existsSync(join(APP, path)));
    expect(missing).toEqual([]);
  });
});
