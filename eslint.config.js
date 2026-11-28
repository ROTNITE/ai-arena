import js from '@eslint/js';
import ts from 'typescript-eslint';

export default [
  { ignores: ['dist/**', 'playwright-report/**', 'test-results/**', 'coverage/**'] },
  { ...js.configs.recommended, files: ['**/*.js'] },
  ...ts.configs.recommended,
];
