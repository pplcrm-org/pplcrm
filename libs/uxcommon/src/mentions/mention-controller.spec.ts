import type { IAuthUser } from '../../../common/src/lib/auth';
import { describe, expect, it } from 'vitest';

import { MentionController } from './mention-controller';

const user = (id: string, first_name: string, email = `${id}@campaign.ca`): IAuthUser =>
  ({ id, first_name, email }) as IAuthUser;

const JOSE = user('u1', 'Jos\u00e9');
const MARY_ANN = user('u2', 'Mary Ann');
const MARY = user('u3', 'Mary');
const SARAH = user('u4', 'Sarah', 'sarah.jones@campaign.ca');

/** The ids offered with the caret at the end of `text`, or null when the list is closed. */
function offered(controller: MentionController, text: string): string[] | null {
  controller.updateFromInput(text, text.length);
  return controller.open() ? controller.candidates().map((u) => u.id) : null;
}

// mail2-8: the list closed at an accented letter and at the space inside a first name.
describe('MentionController while typing', () => {
  it.each([
    ['an accented letter', 'Hi @Jos\u00e9', ['u1']],
    ['the same letter typed as two characters', 'Hi @Jose\u0301', ['u1']],
    ['a space inside a first name', 'Hi @Mary A', ['u2']],
    ['part of an email address', 'Hi @sarah.j', ['u4']],
  ])('stays open for %s', (_label, text, ids) => {
    expect(offered(new MentionController(() => [JOSE, MARY_ANN, SARAH]), text)).toEqual(ids);
  });

  it.each([
    ['text after a name', '@Mary is'],
    ['an @ that follows an accented letter', '\u00e9@Mary'],
    ['an email address', 'jo@Mary'],
    ['a new line', '@Mary\nA'],
    ['only an @', 'Hi @'],
  ])('is closed for %s', (_label, text) => {
    expect(offered(new MentionController(() => [JOSE, MARY_ANN, SARAH]), text)).toBeNull();
  });

  it('stays closed after choosing a name that begins a longer one, until more is typed', () => {
    const controller = new MentionController(() => [MARY, MARY_ANN]);
    expect(offered(controller, '@Mar')).toEqual(['u3', 'u2']);

    const { text, caret } = controller.select(MARY, '@Mar');
    expect(text).toBe('@Mary ');
    controller.updateFromInput(text, caret);
    expect(controller.open()).toBe(false);

    expect(offered(controller, '@Mary A')).toEqual(['u2']);
  });

  it('replaces everything typed since the @ when a name with a space is chosen', () => {
    const controller = new MentionController(() => [MARY_ANN]);
    offered(controller, 'Hi @Mary A');
    expect(controller.select(MARY_ANN, 'Hi @Mary A').text).toBe('Hi @Mary Ann ');
  });
});
