/**
 * Local ESLint plugin: pplcrm custom rules.
 *
 * Register as a plugin in eslint.config.cjs:
 *
 *   const localRules = require('./tools/eslint-rules');
 *   // then in a config object:
 *   plugins: { local: localRules },
 *   rules: { 'local/no-unscoped-db-query': 'error' }
 */
'use strict';

const noNewCrossModuleImport = require('./rules/no-new-cross-module-import.cjs');
const noNewRawTrpcError = require('./rules/no-new-raw-trpc-error.cjs');
const noRawErrorText = require('./rules/no-raw-error-text.cjs');
const noUnscopedDbQuery = require('./rules/no-unscoped-db-query.cjs');

module.exports = {
  rules: {
    'no-new-cross-module-import': noNewCrossModuleImport,
    'no-new-raw-trpc-error': noNewRawTrpcError,
    'no-raw-error-text': noRawErrorText,
    'no-unscoped-db-query': noUnscopedDbQuery,
  },
};
