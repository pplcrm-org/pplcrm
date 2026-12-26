/**
 * ESLint rule: no-raw-error-text
 *
 * A caught error's own text is written for developers: "Failed to fetch", "Cannot read properties of
 * undefined". A page must never show it. `getUserErrorMessage(err, 'We couldn’t save the list. Try again.')`
 * (apps/frontend/src/app/services/api/user-message.ts) shows the server's reason when the server wrote one
 * for people, and the page's own sentence in every other case.
 *
 * ──────────────── What it detects ────────────────
 *
 *   } catch (err) {
 *     // ❌ Flagged
 *     this.alerts.showError(err.message);
 *     this.alerts.showError(`Save failed: ${err}`);
 *     this.loadError.set(err instanceof Error ? err.message : 'We couldn’t load the list.');
 *     throw new Error(String(err));
 *
 *     // ✅ OK
 *     this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save the list. Try again.'));
 *     console.error(err);
 *   }
 *
 * A caught error is the parameter of a `catch` block, of the function given to `.catch(...)` or as the
 * second argument of `.then(...)`, or of a function named `error` or `onError` in an object. Its text is
 * followed through one or more local variables (`const text = err.message;`).
 *
 * The text counts as shown to the user when it reaches:
 *   - `showError`, `showWarn`, `showInfo` or `showSuccess`
 *   - `.set(...)` on something whose name contains "error", "message", "warning", "problem" or "failure",
 *     or an assignment to it
 *   - an object property with such a name (a dialog's `message`, a state object's `error`), except inside
 *     a `console` call
 *   - `new Error(...)`: `getUserErrorMessage` shows the text of a plain `Error` as it is, because pages
 *     write their own sentences there
 *   - the second argument of `getUserErrorMessage`, which is the page's own sentence
 *
 * ──────────────── What it cannot detect ────────────────
 *
 *   - `{{ err.message }}` in a template. Most of those are form field messages, which are fine.
 *   - Text returned from a function and shown by its caller.
 *
 * ──────────────── Options ────────────────
 *
 *   safeErrorClasses: string[]
 *     Error classes whose message is always written for people. Their text is allowed where the code has
 *     checked the class first: `err instanceof CompanionApiError ? err.message : '…'`.
 */
'use strict';

const SHOW_METHODS = new Set(['showError', 'showWarn', 'showInfo', 'showSuccess']);
const USER_TEXT_NAME = /error|message|warning|problem|failure/i;
const ERROR_CALLBACK_NAME = /^(error|onError)$/;
const USER_MESSAGE_FUNCTION = 'getUserErrorMessage';
/** The parts of an error that hold text. `err.completed` (a count) is not among them. */
const TEXT_PROPERTIES = new Set(['message', 'messageText', 'name', 'stack', 'cause', 'data', 'shape', 'toString']);
const TEXT_CONVERTERS = new Set(['String', 'JSON.stringify']);

/** Removes the TypeScript and optional-chain wrappers that do not change the value. */
function unwrap(node) {
  let current = node;
  while (
    current &&
    ['TSAsExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSSatisfiesExpression', 'ChainExpression'].includes(
      current.type,
    )
  ) {
    current = current.expression;
  }
  return current;
}

/** The name of an identifier, a property key or the last part of `a.b.name`; '' when there is none. */
function nameOf(node) {
  const target = unwrap(node);
  if (!target) return '';
  if (target.type === 'Identifier' || target.type === 'PrivateIdentifier') return target.name;
  if (target.type === 'Literal') return String(target.value);
  if (target.type === 'MemberExpression') return nameOf(target.property);
  return '';
}

/** `String` for `String(x)`, `JSON.stringify` for `JSON.stringify(x)`. */
function calleeText(callee) {
  const target = unwrap(callee);
  return target.type === 'MemberExpression' ? `${nameOf(target.object)}.${nameOf(target.property)}` : nameOf(target);
}

/** True when `fn` receives an error as its first parameter because of where it is written. */
function isErrorCallback(fn) {
  const parent = fn.parent;
  if (parent.type === 'Property' && parent.value === fn) return ERROR_CALLBACK_NAME.test(nameOf(parent.key));
  if (parent.type !== 'CallExpression') return false;
  const method = unwrap(parent.callee);
  if (method.type !== 'MemberExpression') return false;
  if (nameOf(method) === 'catch') return parent.arguments[0] === fn;
  return nameOf(method) === 'then' && parent.arguments[1] === fn;
}

/** `message` in `const { message: text } = err`: the property a destructured variable was taken from. */
function takesText(bindingName) {
  let node = bindingName;
  if (node.parent.type === 'AssignmentPattern') node = node.parent;
  return node.parent.type === 'Property' && TEXT_PROPERTIES.has(nameOf(node.parent.key));
}

function isInside(node, container) {
  return node.range[0] >= container.range[0] && node.range[1] <= container.range[1];
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: "Disallow showing a caught error's own text to the user",
    },
    schema: [
      {
        type: 'object',
        properties: {
          safeErrorClasses: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      rawErrorText:
        "This shows the text of a caught error, which is written for developers. Say what failed in the page's own " +
        "words: getUserErrorMessage(err, 'We couldn’t … Try again.'). It adds the server's reason when there is one.",
    },
  },

  create(context) {
    const { sourceCode } = context;
    const safeErrorClasses = new Set((context.options[0] && context.options[0].safeErrorClasses) || []);

    function definitionOf(identifier) {
      let scope = sourceCode.getScope(identifier);
      while (scope) {
        const variable = scope.set.get(identifier.name);
        if (variable) return variable.defs[0] || null;
        scope = scope.upper;
      }
      return null;
    }

    /**
     * What a variable holds: 'error' for the caught error itself, 'text' for text taken from it, null
     * for anything else. `seen` stops a variable that is defined through itself.
     */
    function heldBy(identifier, seen) {
      const def = definitionOf(identifier);
      if (!def || seen.has(def)) return null;
      const next = new Set(seen).add(def);

      if (def.type === 'CatchClause') return heldByBinding(def.name, def.node.param);
      if (def.type === 'Parameter') {
        const first = def.node.params[0];
        if (!first || !isInside(def.name, first) || !isErrorCallback(def.node)) return null;
        return heldByBinding(def.name, first);
      }
      if (def.type !== 'Variable' || !def.node.init) return null;
      if (isCaughtError(def.node.init, next)) return heldByBinding(def.name, def.node.id);
      if (def.node.id.type !== 'Identifier') return null;
      return findRawText(def.node.init, next) ? 'text' : null;
    }

    /** The same answer for a variable that receives a caught error through `pattern`. */
    function heldByBinding(name, pattern) {
      if (pattern.type === 'Identifier') return 'error';
      return takesText(name) ? 'text' : null;
    }

    function isCaughtError(node, seen) {
      const target = unwrap(node);
      return target.type === 'Identifier' && heldBy(target, seen) === 'error';
    }

    /** True when a check around `node` has shown that the error belongs to a class with safe text. */
    function isCheckedSafe(node) {
      for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
        const branches = parent.type === 'ConditionalExpression' || parent.type === 'IfStatement';
        if (branches && parent.consequent === child && testsSafeClass(parent.test)) return true;
        if (parent.type === 'LogicalExpression' && parent.operator === '&&' && parent.right === child) {
          if (testsSafeClass(parent.left)) return true;
        }
      }
      return false;
    }

    function testsSafeClass(test) {
      const target = unwrap(test);
      if (target.type === 'LogicalExpression' && target.operator === '&&') {
        return testsSafeClass(target.left) || testsSafeClass(target.right);
      }
      return (
        target.type === 'BinaryExpression' &&
        target.operator === 'instanceof' &&
        safeErrorClasses.has(nameOf(target.right))
      );
    }

    function firstRawText(nodes, seen) {
      for (const node of nodes) {
        const found = findRawText(node, seen);
        if (found) return found;
      }
      return null;
    }

    /** The error itself put into a string (`${err}`, `'x' + err`), or raw text inside `node`. */
    function findInString(node, seen) {
      return isCaughtError(node, seen) && !isCheckedSafe(node) ? node : findRawText(node, seen);
    }

    /** The part of `node` that takes its value from a caught error's own text; null when there is none. */
    function findRawText(node, seen = new Set()) {
      const target = unwrap(node);
      if (!target) return null;
      switch (target.type) {
        case 'Identifier':
          return heldBy(target, seen) === 'text' && !isCheckedSafe(target) ? target : null;
        case 'MemberExpression':
          if (isCaughtError(target.object, seen)) {
            return TEXT_PROPERTIES.has(nameOf(target.property)) && !isCheckedSafe(target) ? target : null;
          }
          return findRawText(target.object, seen);
        case 'ConditionalExpression':
          return firstRawText([target.consequent, target.alternate], seen);
        case 'LogicalExpression':
          return firstRawText([target.left, target.right], seen);
        case 'BinaryExpression':
          if (target.operator !== '+') return null;
          return findInString(target.left, seen) || findInString(target.right, seen);
        case 'TemplateLiteral':
          for (const expression of target.expressions) {
            const found = findInString(expression, seen);
            if (found) return found;
          }
          return null;
        case 'CallExpression': {
          if (TEXT_CONVERTERS.has(calleeText(target.callee))) {
            return target.arguments[0] ? findInString(target.arguments[0], seen) : null;
          }
          // `err.toString()`, `err.message.trim()`. Any other function may translate the error, so it is trusted.
          const callee = unwrap(target.callee);
          return callee.type === 'MemberExpression' ? findRawText(callee, seen) : null;
        }
        default:
          return null;
      }
    }

    function report(node) {
      if (node) context.report({ node, messageId: 'rawErrorText' });
    }

    function isInConsoleCall(node) {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.type !== 'CallExpression') continue;
        const callee = unwrap(parent.callee);
        if (callee.type === 'MemberExpression' && nameOf(callee.object) === 'console') return true;
      }
      return false;
    }

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        const name = nameOf(callee);
        if (name === USER_MESSAGE_FUNCTION) {
          report(findRawText(node.arguments[1]));
          return;
        }
        if (callee.type !== 'MemberExpression' || !node.arguments[0]) return;
        if (SHOW_METHODS.has(name)) report(findInString(node.arguments[0], new Set()));
        else if (name === 'set' && USER_TEXT_NAME.test(nameOf(callee.object))) report(findRawText(node.arguments[0]));
      },
      AssignmentExpression(node) {
        if (unwrap(node.left).type === 'MemberExpression' && USER_TEXT_NAME.test(nameOf(node.left))) {
          report(findRawText(node.right));
        }
      },
      Property(node) {
        if (node.parent.type !== 'ObjectExpression' || node.computed || !USER_TEXT_NAME.test(nameOf(node.key))) return;
        const found = findRawText(node.value);
        if (found && !isInConsoleCall(node)) report(found);
      },
      NewExpression(node) {
        if (nameOf(node.callee) === 'Error' && node.arguments[0]) report(findInString(node.arguments[0], new Set()));
      },
    };
  },
};
