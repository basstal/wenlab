import js from "@eslint/js";
import globals from "globals";

const childProcessRestrictions = [
  {
    name: "node:child_process",
    importNames: ["exec", "execSync"],
    message: "Use spawn or execFile with explicit arguments instead of shell command strings.",
  },
  {
    name: "child_process",
    importNames: ["exec", "execSync"],
    message: "Use spawn or execFile with explicit arguments instead of shell command strings.",
  },
];

export default [
  {
    ignores: [
      "node_modules/**",
      "bin/**",
      "docs/**",
      ".wenlab/**",
      ".tmp/**",
      ".git/**",
      "coverage/**",
      "dist/**",
      "output/**",
      "*.zip",
      "package-lock.json",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.nodeBuiltin,
    },
    rules: {
      eqeqeq: ["error", "always"],
      curly: ["error", "all"],
      "no-var": "error",
      "prefer-const": "error",
      "no-duplicate-imports": "error",

      "no-unsafe-optional-chaining": "error",
      "no-constant-binary-expression": "error",

      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-eval": "error",
      "no-new-func": "error",
      "no-implied-eval": "error",

      "no-process-exit": "error",

      "no-restricted-imports": [
        "error",
        {
          paths: childProcessRestrictions,
        },
      ],
    },
  },

  {
    files: ["src/core/**/*.mjs"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: childProcessRestrictions,
          patterns: [
            {
              group: [
                "**/cli/**",
                "**/context/**",
                "**/environment/**",
                "**/formatting/**",
                "**/scripts/**",
              ],
              message:
                "Core must not depend on CLI entry, context, environment or formatting modules.",
            },
          ],
        },
      ],
    },
  },

  {
    files: ["src/cli/**/*.mjs"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: childProcessRestrictions,
          patterns: [
            {
              group: [
                "**/context/**",
                "**/environment/**",
                "**/formatting/**",
                "**/review/**",
                "**/scripts/**",
              ],
              message: "CLI must not depend on context, environment, formatting or review modules.",
            },
          ],
        },
      ],
    },
  },

  {
    files: [
      "src/context/**/*.mjs",
      "src/environment/**/*.mjs",
      "src/formatting/**/*.mjs",
      "src/review/**/*.mjs",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: childProcessRestrictions,
          patterns: [
            {
              group: ["**/cli/**", "**/scripts/**"],
              message:
                "Context, environment, formatting and review modules must not depend on CLI or scripts.",
            },
          ],
        },
      ],
    },
  },
];
