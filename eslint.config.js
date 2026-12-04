import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/release/**", "**/node_modules/**", "**/.data/**", "apps/dashboard/src/components/**", "apps/dashboard/src/utils/**", "apps/dashboard/src/styles/**", "test-results/**", "playwright-report/**", ".claude/**", "**/*.mjs", "**/*.cjs"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off", // parsing untrusted CLI JSON and test fixtures
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-this-alias": "off",
      "@typescript-eslint/no-require-imports": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
);
