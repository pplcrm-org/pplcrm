import * as parser from '@typescript-eslint/parser';
import { Linter, type Rule } from 'eslint';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/** `local/no-raw-error-text`: a page never shows the text of a caught error, see user-message.ts. */

const requireCjs = createRequire(import.meta.url);
const rule = requireCjs('../../../../../../tools/eslint-rules/rules/no-raw-error-text.cjs') as Rule.RuleModule;

/** The source text of every part of `code` that the rule reports. */
function reported(code: string): string[] {
  const messages = new Linter().verify(code, [
    {
      languageOptions: { parser },
      plugins: { local: { rules: { 'no-raw-error-text': rule } } },
      rules: { 'local/no-raw-error-text': ['error', { safeErrorClasses: ['CompanionApiError'] }] },
    },
  ]);
  const lines = code.split('\n');
  return messages.map((message) => {
    if (message.ruleId === null) throw new Error(`The test code cannot be read: ${message.message}`);
    return (lines[message.line - 1] ?? '').slice(message.column - 1, (message.endColumn ?? 0) - 1);
  });
}

const inCatch = (statement: string): string => `try { save(); } catch (err) { ${statement} }`;

describe('local/no-raw-error-text', () => {
  it.each([
    ['an error pop-up', 'alerts.showError(err.message);', 'err.message'],
    ['a warning pop-up', 'alerts.showWarn(err.message);', 'err.message'],
    ['the error put into a sentence', 'alerts.showError(`Save failed: ${err}`);', 'err'],
    ['the error added to a sentence', "alerts.showError('Save failed: ' + err);", 'err'],
    ['the error turned into text', 'alerts.showError(String(err));', 'err'],
    ['the error with its type changed', 'alerts.showError((err as Error).message);', '(err as Error).message'],
    ['text changed before it is shown', 'alerts.showError(err.message.trim());', 'err.message'],
    [
      'the old pattern with a fallback',
      "alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to save');",
      'err.message',
    ],
    ['a message on the page', 'this.loadError.set(err.message);', 'err.message'],
    ['a page state', "this.run.set({ status: 'error', message: err.message });", 'err.message'],
    ['a field of the page', 'this.errorText = err.message;', 'err.message'],
    ['a dialog', 'dialogs.confirm({ title: "Stop?", message: err.message });', 'err.message'],
    ['a new plain error', 'throw new Error(err.message);', 'err.message'],
    ["the page's own sentence", 'alerts.showError(getUserErrorMessage(err, err.message));', 'err.message'],
    ['a local variable', "const text = err.message || 'Failed'; alerts.showError(text);", 'text'],
    ['a destructured variable', 'const { message } = err; alerts.showError(message);', 'message'],
  ])('reports error text that reaches %s', (_where, statement, text) => {
    expect(reported(inCatch(statement))).toEqual([text]);
  });

  it.each([
    ['.catch()', 'save().catch((err) => alerts.showError(err.message));'],
    ['the second function of .then()', 'save().then(done, (err) => alerts.showError(err.message));'],
    ['an onError function', 'createLoader({ onError: (err) => alerts.showError(err.message) });'],
    ['an observer', 'save$.subscribe({ error: (err) => alerts.showError(err.message) });'],
  ])('knows that the parameter of %s is an error', (_where, code) => {
    expect(reported(code)).toEqual(['err.message']);
  });

  it.each([
    ['the shared function', "alerts.showError(getUserErrorMessage(err, 'We couldn’t save the list. Try again.'));"],
    ['a sentence of the page', "alerts.showError('We couldn’t save the list. Try again.');"],
    ['a count that an error carries', 'alerts.showError(`${err.completed} people were already deleted.`);'],
    ['a check of the error text', "if (err.message.includes('No account')) alerts.showInfo('Connect an account.');"],
    ['the developer console', 'console.error({ message: err.message });'],
    ['the error kept for later', 'this.lastError.set(err);'],
    ['a class whose text is for people', "this.error.set(err instanceof CompanionApiError ? err.message : 'Failed');"],
    ['the same check as a statement', 'if (err instanceof CompanionApiError) this.error.set(err.message);'],
  ])('accepts %s', (_what, statement) => {
    expect(reported(inCatch(statement))).toEqual([]);
  });

  it('accepts the message of something that is not a caught error', () => {
    expect(reported('const result = check(file); if (!result.ok) this.fileError.set(result.message);')).toEqual([]);
  });

  it('reports the branch that a class check does not cover', () => {
    const statement = "this.error.set(err instanceof CompanionApiError ? 'Refused' : err.message);";
    expect(reported(inCatch(statement))).toEqual(['err.message']);
  });
});
