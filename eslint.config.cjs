'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/'] },
  js.configs.recommended,
  {
    files: ['messenger-scroll-guard.user.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, GM_info: 'readonly' },
    },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'Facebook enforces Trusted Types: build DOM with createElement.' },
        { property: 'outerHTML', message: 'Facebook enforces Trusted Types: build DOM with createElement.' },
        { property: 'insertAdjacentHTML', message: 'Facebook enforces Trusted Types: build DOM with createElement.' },
      ],
      'no-eval': 'error',
      'no-implied-eval': 'error',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // page.evaluate() callbacks run in the browser
    files: ['test/**/*.cjs'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
