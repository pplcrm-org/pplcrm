import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPOSITORY = join(import.meta.dirname, '../../../..');

describe('motion.css', () => {
  for (const app of ['frontend', 'companion']) {
    it(`is loaded by the ${app} app`, () => {
      const styles = readFileSync(join(REPOSITORY, `apps/${app}/src/styles.css`), 'utf8');
      expect(styles).toContain("@import '../../../libs/uxcommon/src/styles/motion.css';");
    });
  }
});
