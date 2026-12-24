import { describe, expect, it } from 'vitest';

import { taskDetailsHtml } from './task-details';

describe('taskDetailsHtml', () => {
  it.each([
    ['Call Ann\nBook the hall', '<p>Call Ann<br>Book the hall</p>'],
    ['Flagged at the door:\r\n\r\nMoved away', '<p>Flagged at the door:</p><p>Moved away</p>'],
    ['Ann Lee <ann@example.org>', '<p>Ann Lee &lt;ann@example.org&gt;</p>'],
    ['<a@example.org> wrote & asked', '<p>&lt;a@example.org&gt; wrote &amp; asked</p>'],
    ['a < b', '<p>a &lt; b</p>'],
  ])('keeps the lines and the text between angle brackets of plain text: %j', (details, html) => {
    expect(taskDetailsHtml(details)).toBe(html);
  });

  it.each([
    '<p>Call <strong>Dana</strong></p>',
    '<h2 style="text-align: center">Plan</h2><p>One</p>',
    '<ul><li><p>One</p></li></ul>',
    '<div data-youtube-video=""><iframe src="https://www.youtube.com/embed/x"></iframe></div>',
    '<hr>',
  ])('leaves HTML from the editor as it is: %s', (details) => {
    expect(taskDetailsHtml(details)).toBe(details);
  });

  it.each([null, undefined, '', '  \n '])('is empty for %j', (details) => {
    expect(taskDetailsHtml(details)).toBe('');
  });
});
