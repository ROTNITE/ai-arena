import js from '@eslint/js';
import ts from 'typescript-eslint';

export default [
  { ignores: ['dist/**', 'playwright-report/**', 'test-results/**', 'coverage/**', 'packages/core/src/cubic-engine.js'] },
  { ...js.configs.recommended, files: ['**/*.js'] },
  ...ts.configs.recommended,
];
