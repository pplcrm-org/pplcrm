import { describe, expect, it } from 'vitest';
import { html } from '../../lib/html-escape';
import { NO_TASK_DETAILS, taskEmailDetails } from './task-email-details';

describe('taskEmailDetails', () => {
  it('keeps the editor formatting as markup in the HTML form', () => {
    const details = taskEmailDetails('<p>Call <strong>Dana</strong> about <em>signs</em></p>');
    const rendered = String(html`<div>${details.html}</div>`);
    expect(rendered).toBe('<div><p>Call <strong>Dana</strong> about <em>signs</em></p></div>');
    expect(rendered).not.toContain('&lt;');
  });

  it('removes scripts and event-handler attributes before the markup is trusted', () => {
    const details = taskEmailDetails(
      '<p>Hi</p><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">x</a>',
    );
    const rendered = String(details.html);
    expect(rendered).not.toContain('<script');
    expect(rendered).not.toContain('onerror');
    expect(rendered).not.toContain('javascript:');
    expect(rendered).toContain('<p>Hi</p>');
  });

  it('gives a plain-text form with no tags', () => {
    const details = taskEmailDetails(
      '<p>Call <strong>Dana</strong></p><ul><li>Bring signs</li></ul><script>x()</script>',
    );
    expect(details.text).not.toMatch(/<[^>]+>/);
    expect(details.text).toContain('Call Dana');
    expect(details.text).toContain('- Bring signs');
    expect(details.text).not.toContain('x()');
  });

  // G4-1: the New task page stores the description as it was typed.
  it('keeps the lines and the text between angle brackets of a description typed as plain text', () => {
    const details = taskEmailDetails('Reply to Ann Lee <ann@example.org>\nBook the hall');
    expect(String(details.html)).toBe('<p>Reply to Ann Lee &lt;ann@example.org&gt;<br>Book the hall</p>');
    expect(details.text).toBe('Reply to Ann Lee <ann@example.org>\nBook the hall');
  });

  it.each([null, undefined, '', '<p></p>', '<script>alert(1)</script>'])(
    'shows "None" for an empty description (%s)',
    (value) => {
      const details = taskEmailDetails(value);
      expect(String(details.html)).toBe(NO_TASK_DETAILS);
      expect(details.text).toBe(NO_TASK_DETAILS);
    },
  );
});
