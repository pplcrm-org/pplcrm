const nx = require('@nx/eslint-plugin');
const path = require('path');

module.exports = [
  ...nx.configs['flat/angular'],
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: [
          path.resolve(__dirname, 'tsconfig.lib.json'),
          path.resolve(__dirname, 'tsconfig.spec.json'),
          path.resolve(__dirname, '../../tsconfig.base.json'),
        ],
        sourceType: 'module',
      },
    },
    rules: {
      '@angular-eslint/directive-selector': ['error', { type: 'attribute', prefix: 'pc', style: 'camelCase' }],
      '@angular-eslint/component-selector': ['error', { type: 'element', prefix: 'pc', style: 'kebab-case' }],
      /* Enabled by the angular-eslint 22 presets but never enforced under the old FlatCompat
       * setup (lint was clean before the upgrade). Warn until the existing hits are cleaned up. */
      '@angular-eslint/no-input-rename': 'warn',
      '@angular-eslint/no-output-native': 'warn',
    },
  },

  ...nx.configs['flat/angular-template'],
  {
    files: ['**/*.html'],
    rules: {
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
