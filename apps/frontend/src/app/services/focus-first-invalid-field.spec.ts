import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { focusFirstInvalidField } from './focus-first-invalid-field';

describe('focusFirstInvalidField', () => {
  let root: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.body.appendChild(document.createElement('div'));
  });
  afterEach(() => {
    vi.useRealTimers();
    root.remove();
  });

  const focused = (html: string): string | undefined => {
    root.innerHTML = html;
    focusFirstInvalidField(root);
    vi.runAllTimers();
    return document.activeElement?.id;
  };

  it.each([
    ['a text field', '<input id="a" /><input id="b" aria-invalid="true" /><input id="c" aria-invalid="true" />'],
    ['a dropdown', '<input id="a" /><select id="b" aria-invalid="true"></select>'],
    ['a text area', '<textarea id="b" class="textarea-error"></textarea>'],
    ['a field in a marked box', '<div class="input-error"><input id="b" /></div>'],
    [
      'the next one when the first is off',
      '<input disabled aria-invalid="true" /><input id="b" aria-invalid="true" />',
    ],
  ])('goes to %s', (_what, html) => {
    expect(focused(html)).toBe('b');
  });

  it('opens the closed sections around the field', () => {
    const html = '<details><details><input id="b" aria-invalid="true" /></details></details>';
    expect(focused(html)).toBe('b');
    expect([...root.querySelectorAll('details')].map((d) => d.open)).toEqual([true, true]);
  });
});
