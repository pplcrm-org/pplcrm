import { describe, expect, it, vi } from 'vitest';

import { escapeCsvCell } from '../../lib/csv';
import { CanvassingController } from './controller';

/**
 * Staff open the canvassing field-report CSV in a spreadsheet and team names are typed by users, so
 * its cells must use the shared `escapeCsvCell` guard. The report itself is stubbed: only the CSV
 * assembly is under test.
 */

const auth = { tenant_id: '1', user_id: '1', session_id: 's1' } as any;
const input = { range: '7d' } as any;

function exportWithTeams(teamNames: string[], byMode: object[] = []) {
  const controller = new CanvassingController();
  vi.spyOn(controller, 'getFieldReport').mockResolvedValue({
    doors: 10,
    conversations: 4,
    supportIds: 2,
    byTeam: teamNames.map((team_name) => ({ team_name, doors: 3, conversations: 2, supportIds: 1 })),
    byMode,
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

  it('splits the numbers by kind of outing when there was more than one, with who was reminded and who had voted already', async () => {
    const canvass = { mode: 'canvass', doors: 6, conversations: 3, supporter: 2, reminded: 0, already_voted: 0 };
    const gotv = { mode: 'gotv', doors: 4, conversations: 1, supporter: 0, reminded: 1, already_voted: 3 };
    const byMode = async (modes: object[]) =>
      (await exportWithTeams([], modes)).content.split('\n').filter((line) => line.startsWith('By mode'));
    expect(await byMode([canvass, gotv])).toEqual([
      'By mode,Every door,6,3,2',
      'By mode,Get out the vote,4,1,0',
      'By mode,Get out the vote: reminded,1,,',
      'By mode,Get out the vote: already voted,3,,',
    ]);
    expect(await byMode([canvass])).toEqual([]);
  });

  // Team names are typed by users, so a name that starts like a formula must be written as text.
  for (const name of ['=HYPERLINK("http://x","y")', '+SUM(1,1)', '-2+3', '@SUM(A1)']) {
    it(`neutralises a team name that begins with a formula character: ${name}`, async () => {
      const { content } = await exportWithTeams([name]);
      expect(content.split('\n')[2]).toBe(`By team,${escapeCsvCell(name)},3,2,1`);
    });
  }
});
