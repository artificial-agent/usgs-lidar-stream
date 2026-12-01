// @ts-check
/**
 * ESLint settings for the whole repository. The file eslint.config.js at the
 * repository root loads this file.
 *
 * Why a separate npm workspace: typescript-eslint 8 needs the JavaScript API of
 * TypeScript, which TypeScript 7 does not have. The project type-checks with
 * TypeScript 7 (the root `tsc`). This workspace keeps TypeScript 6.0 for the lint
 * tools only. The override of ts-api-utils in the root package.json keeps that
 * package in this workspace too. Remove the workspace when typescript-eslint
 * supports TypeScript 7.
 */
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig(
  globalIgnores(['dist/', 'test-results/', 'playwright-report/', 'public/', '.claude/']),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      // The TypeScript files of tsconfig.json get type information from TypeScript 6.
      parserOptions: { projectService: true, tsconfigRootDir: repoRoot },
    },
  },
  // Plain JavaScript files (Node scripts, these settings) are not in tsconfig.json.
  { files: ['**/*.{js,mjs,cjs}'], extends: [tseslint.configs.disableTypeChecked] },
  { files: ['src/**'], languageOptions: { globals: { ...globals.browser, ...globals.worker } } },
  { files: ['scripts/**', 'tools/**', 'tests/**', '*.config.{js,ts}'], languageOptions: { globals: globals.node } },
  // The measurement script also runs functions in the page (Playwright page.evaluate).
  { files: ['scripts/perf.mjs'], languageOptions: { globals: globals.browser } },
  // Prettier does the formatting: turn off the ESLint rules that compete with it.
  prettier,
);
