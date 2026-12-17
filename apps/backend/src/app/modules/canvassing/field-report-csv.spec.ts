import { describe, expect, it, vi } from 'vitest';

import { escapeCsvCell } from '../../lib/csv';
import { CanvassingController } from './controller';

/**
 * The canvassing field-report CSV export builds its cells with a local `esc` function. The shared
 * helper `lib/csv.ts` neutralises spreadsheet formulas (a cell starting `=`, `+`, `-`, `@` gets a
 * leading single quote); this export is opened by staff in a spreadsheet and team names are
 * user-typed, so it needs the same guard. The report itself is stubbed — only the CSV assembly is
 * under test.
 */

const auth = { tenant_id: '1', user_id: '1', session_id: 's1' } as any;
const input = { range: '7d' } as any;

function exportWithTeams(teamNames: string[]) {
  const controller = new CanvassingController();
  vi.spyOn(controller, 'getFieldReport').mockResolvedValue({
    doors: 10,
    conversations: 4,
    supportIds: 2,
    byTeam: teamNames.map((team_name) => ({ team_name, doors: 3, conversations: 2, supportIds: 1 })),
    byMode: [],
    perDay: [],
  } as any);
  return controller.exportFieldReportCsv(auth, input);
}

describe('canvassing field-report CSV export', () => {
  it('has the expected header row and totals row', async () => {
    const { filename, content } = await exportWithTeams([]);
    const lines = content.split('\n');
    expect(filename).toBe('canvass-field-report-7d.csv');
    expect(lines[0]).toBe('Section,Key,Doors,Conversations,Support IDs');
    expect(lines[1]).toBe('Totals,all,10,4,2');
  });

  it('quotes and escapes a team name containing a comma and a double quote', async () => {
    const { content } = await exportWithTeams(['Ward 4, "North" crew']);
    expect(content.split('\n')[2]).toBe('By team,"Ward 4, ""North"" crew",3,2,1');
  });

  // KNOWN DEFECT (field-report export audit) — the export's local `esc` has no spreadsheet-formula
  // guard, so a team name starting with = + - @ is written verbatim and runs as a formula when the
  // CSV is opened. Asserts the correct behaviour (same neutralising as lib/csv.ts); expected to
  // fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  for (const name of ['=HYPERLINK("http://x","y")', '+SUM(1,1)', '-2+3', '@SUM(A1)']) {
    it.fails(`neutralises a team name that begins with a formula character: ${name}`, async () => {
      const { content } = await exportWithTeams([name]);
      expect(content.split('\n')[2]).toBe(`By team,${escapeCsvCell(name)},3,2,1`);
    });
  }
});
