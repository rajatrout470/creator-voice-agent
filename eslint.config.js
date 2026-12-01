import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/** Layering rules from PLAN.md section 3. Covers static, dynamic and type imports. */
function forbidImports(groups, message) {
  const source = groups.map((g) => g.replaceAll('/', '\\u002F')).join('|');
  const regex = `^(${source})(\\u002F|$)`;
  return {
    'no-restricted-syntax': [
      'error',
      ...[
        'ImportDeclaration',
        'ExportNamedDeclaration',
        'ExportAllDeclaration',
        'ImportExpression',
        'TSImportType',
      ].map((node) => ({ selector: `${node}[source.value=/${regex}/]`, message })),
      { selector: `CallExpression[callee.name='require'][arguments.0.value=/${regex}/]`, message },
    ],
  };
}

const TYPEORM = ['typeorm', '@nestjs/typeorm'];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.turbo/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { 'no-console': 'error' } },
  {
    files: ['**/*.ts'],
    ignores: ['packages/db/**'],
    rules: forbidImports(TYPEORM, 'Only packages/db may import TypeORM.'),
  },
  {
    files: ['packages/core/**/*.ts', 'packages/integrations/**/*.ts'],
    rules: forbidImports(
      [...TYPEORM, '@cva/db'],
      'Depend on repository interfaces, not on the database layer.',
    ),
  },
  {
    files: ['packages/engine/**/*.ts', 'apps/agent-worker/**/*.ts'],
    rules: forbidImports(
      [...TYPEORM, '@cva/db', '@cva/core'],
      'The engine and agent worker must stay independent of the database and domain services.',
    ),
  },
  prettier,
);
