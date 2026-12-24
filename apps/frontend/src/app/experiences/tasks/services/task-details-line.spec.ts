import { describe, expect, it } from 'vitest';

import { taskDetailsLine } from './task-details-line';

// frontend-b-11: the task list and board printed the editor's HTML as text.
describe('taskDetailsLine', () => {
  it.each([
    ['<p>Waiting on the <strong>printer</strong> quote</p><p>More</p>', 'Waiting on the printer quote'],
    ['<p></p><p>Second paragraph</p>', 'Second paragraph'],
    ['<p>Before<br>After</p>', 'Before'],
    ['<ul><li><p>One</p></li><li><p>Two</p></li></ul>', 'One'],
    ['<p>Tom &amp; Jerry</p>', 'Tom & Jerry'],
    ['Waiting on the printer quote', 'Waiting on the printer quote'],
    ['First line\nSecond line', 'First line'],
    ['Reply to Ann Lee <ann@example.org>\nBook the hall', 'Reply to Ann Lee <ann@example.org>'],
  ])('reads the first line of %s', (details, line) => {
    expect(taskDetailsLine(details)).toBe(line);
  });

  it.each([null, '', '<p></p>', '<p><img src="x.png"></p>'])('has no line for %s', (details) => {
    expect(taskDetailsLine(details)).toBeNull();
  });

  it('cuts a line longer than 80 characters, counting only the text', () => {
    expect(taskDetailsLine(`<p><em>${'a'.repeat(80)}</em></p>`)).toBe('a'.repeat(80));
    expect(taskDetailsLine(`<p><em>${'a'.repeat(81)}</em></p>`)).toBe(`${'a'.repeat(80)}…`);
  });
});
