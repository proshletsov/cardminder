// ESLint (flat config). Проверка на реальные ошибки (no-undef, no-unused-vars,
// no-dupe-keys) без стилистики — стилистику берёт Prettier.
import js from '@eslint/js';
import globals from 'globals';

const baseRules = {
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'no-useless-catch': 'off',
  'no-constant-condition': 'off',
  'no-useless-assignment': 'off',
};

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'dist-pwa/**',
      'notes/**',
      'android/**',
      '.tgcloud/**',
      'webapp/app.js', // сгенерированный бандл (scripts/build-app.mjs)
    ],
  },
  js.configs.recommended,
  {
    files: ['webapp/src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: baseRules,
  },
  {
    files: ['scripts/**/*.mjs', 'standalone/**/*.{js,mjs}', 'tgcloud/lib/**/*.js', 'tests/**/*.mjs', 'playwright.config.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      ...baseRules,
      'no-console': 'off',
    },
  },
];
