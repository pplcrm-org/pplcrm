/* -----------------  apps/companion/eslint.config.cjs  -------------- */
/* Angular-specific rules + selector prefixes for the companion app. */

const nx = require('@nx/eslint-plugin');
const angular = require('angular-eslint');

module.exports = [
  /* Angular rules + inline-template processing for TS files */
  ...nx.configs['flat/angular'],
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/directive-selector': ['error', { type: 'attribute', prefix: 'pc', style: 'camelCase' }],
      '@angular-eslint/component-selector': ['error', { type: 'element', prefix: 'pc', style: 'kebab-case' }],
      /* Enabled by the angular-eslint 22 presets but never enforced under the old FlatCompat
       * setup (lint was clean before the upgrade). Warn until the existing hits are cleaned up. */
      '@angular-eslint/no-input-rename': 'warn',
      '@angular-eslint/no-output-native': 'warn',
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      /* `@common` is the whole shared library: about 190 KB gzipped, on phones with a weak signal. */
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@common',
              message:
                'Import from @common/companion, and add the name to libs/common/src/companion.ts if it is missing.',
            },
          ],
        },
      ],
    },
  },

  /* Stand-alone HTML templates */
  ...nx.configs['flat/angular-template'],
  ...angular.configs.templateAccessibility.map((cfg) => ({ ...cfg, files: ['**/*.html'] })),
  {
    files: ['**/*.html'],
    rules: {
      '@angular-eslint/template/no-negated-async': 'error',
      '@angular-eslint/template/i18n': 'off',
      /* Accessibility/template rules the angular-eslint 22 presets now actually enforce; they were
       * configured before but never fired under the old FlatCompat setup. Warn until the existing
       * hits are cleaned up, then raise back to error. */
      '@angular-eslint/template/alt-text': 'warn',
      '@angular-eslint/template/click-events-have-key-events': 'warn',
      '@angular-eslint/template/eqeqeq': 'warn',
      '@angular-eslint/template/interactive-supports-focus': 'warn',
      '@angular-eslint/template/label-has-associated-control': 'warn',
      '@angular-eslint/template/mouse-events-have-key-events': 'warn',
      '@angular-eslint/template/no-autofocus': 'warn',
    },
  },
];
