import { describe, expect, it } from 'vitest';

import { classifyChunkRows, pairPersonsWithTags, SKIP_REASONS_CAP } from './persons-import.stages';
import type { ChunkTally, InsertedPerson, PersonsImportRun } from './persons-import.stages';

const newRun = (): PersonsImportRun =>
  ({ results: { inserted: 0, errors: 0, households_created: 0, skipped: 0, merged: 0 }, skipReasons: [] }) as never;

describe('people in a batch of an import file', () => {
  // Somebody else added a person of the file after the import looked who is on file. The database then
  // leaves that row out, so the stored people no longer stand at the same place as the rows.
  it('gives everybody the tags of their own row when one row was left out, and names that row', () => {
    const attemptEntries = classifyChunkRows(
      [
        { first_name: 'Ann', email: 'ann@example.com', tags: 'donor' },
        { first_name: 'Ben', email: 'ben@example.com', tags: 'volunteer' },
        { first_name: 'Cara', tags: 'member' },
      ],
      0,
      newRun(),
    );
    const tally: ChunkTally = { householdsCreatedDelta: 0, skippedDelta: 0, chunkSkipReasons: [] };
    const paired = pairPersonsWithTags({
      tags: ['imported'],
      tagRecords: ['imported', 'donor', 'volunteer', 'member'].map((name) => ({ name, id: name })),
      insertedPersons: [
        { id: '20', first_name: 'Ben', email: 'ben@example.com' },
        { id: '30', first_name: 'Cara', email: null },
      ] as InsertedPerson[],
      attemptEntries,
      mergeEntries: [],
      skipReasons: [],
      tally,
    });

    expect([...paired].map(([id, tags]) => [id, tags.map((tag) => tag.name)])).toEqual([
      ['20', ['imported', 'volunteer']],
      ['30', ['imported', 'member']],
    ]);
    expect(tally).toMatchObject({
      skippedDelta: 1,
      chunkSkipReasons: [
        { row: 1, email: 'ann@example.com', reason: 'Matches a person you already have (duplicate email address)' },
      ],
    });
  });

  it('counts every row it leaves out, also when it keeps no more reasons', () => {
    const run = newRun();
    const blank = Array.from({ length: SKIP_REASONS_CAP + 3 }, () => ({ first_name: '' }));
    expect(classifyChunkRows(blank, 0, run)).toEqual([]);
    expect(run.results.skipped).toBe(SKIP_REASONS_CAP + 3);
    expect(run.skipReasons).toHaveLength(SKIP_REASONS_CAP);
  });
});
