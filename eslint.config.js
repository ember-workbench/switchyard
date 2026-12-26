import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'test-app/dist-jig/**',
      'docs/site/stories/**',
      '**/declarations/**',
      '**/.generated/**',
      // Built by packages/cli/lib/build-registry.mjs: copies of the package sources.
      'packages/cli/registry/**',
      // Ember build tooling, kept as ember-cli generates it.
      'test-app/config/**',
      'test-app/*.{mjs,cjs}',
      'docs-app/config/**',
      'docs-app/*.{mjs,cjs}',
      '**/*.d.ts',
      '.claude/**',
      // Standalone StackBlitz apps, each with its own tooling.
      'examples/**',
      'docs/**',
      // The site assembled for a local preview (CONTRIBUTING.md, The website).
      '_site/**',
      // The shared Ember Workbench footer, written by scripts/workbench-footer/footer.mjs.
      'scripts/workbench-footer/**',
      'scripts/release-kit/**',
      'docs-app/app/components/workbench-footer.gts',
      'docs-app/app/components/workbench-header.gts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "BinaryExpression > UnaryExpression[operator='typeof']",
          message: 'Check types with @sindresorhus/is (isString, isFunction, …), not typeof.',
        },
      ],
    },
  },
  {
    // Tests and build tooling are outside the publishable projects on purpose, so type-aware
    // linting is pointed at a project that includes them.
    files: [
      '*.config.ts',
      'eslint.config.js',
      'packages/*/tsup.config.ts',
      'packages/*/vitest.config.ts',
      'packages/*/rollup.config.mjs',
      'packages/*/tests/**/*.ts',
      'packages/*/tests/**/*.tsx',
      'scripts/*.mjs',
      // Machine designs: the starter that `switchyard design new` copies, and the guide's examples.
      'packages/cli/assets/design/template/*.ts',
      'docs-app/designs/**/*.ts',
      // The Ember addon's entry points: plain JS that Ember's build loads.
      'packages/*/addon-main.cjs',
      'packages/*/app/**/*.js',
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.tools.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Legacy-decorator fixtures typecheck under their own project (experimentalDecorators).
    files: ['packages/*/tests/**/*.legacy.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.legacy.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // ember-cli loads addon-main.cjs with require(), so it is CommonJS.
    files: ['packages/*/addon-main.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'writable', __dirname: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // The copy engine of the CLI and its node:test files: plain Node modules, the same in each
    // Ember Workbench library. No type information, so no project.
    files: ['packages/cli/lib/*.mjs', 'packages/cli/tests/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false },
      globals: { console: 'readonly', process: 'readonly' },
    },
  },
  {
    files: ['scripts/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', fetch: 'readonly', process: 'readonly' },
    },
  },
)
