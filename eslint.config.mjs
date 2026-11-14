// Wenlab source-quality gate: ESLint flat config.
// Base rules from js.configs.recommended plus project-specific architecture constraints.
import js from "@eslint/js";
import globals from "globals";

// Prefer spawn/execFile with an explicit argument array over shell command strings
// (exec/execSync re-parse a command string and are an injection/reliability risk).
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
      // Baseline style rules
      eqeqeq: ["error", "always"],
      curly: ["error", "all"],
      "no-var": "error",
      "prefer-const": "error",
      "no-duplicate-imports": "error",

      // Potential bugs
      "no-unsafe-optional-chaining": "error",
      "no-constant-binary-expression": "error",

      // Dynamic code evaluation
      "no-eval": "error",
      "no-new-func": "error",
      "no-implied-eval": "error",

      // CLI programs should set process.exitCode instead of calling process.exit
      "no-process-exit": "error",

      // Ban unsafe shell-string APIs everywhere
      "no-restricted-imports": [
        "error",
        {
          paths: childProcessRestrictions,
        },
      ],
    },
  },

  // Architecture: core must not depend on CLI, context, environment or formatting.
  // (core may still use src/review, which is part of the audit flow.)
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

  // Architecture: CLI must stay a thin top layer over core; no Cli -> middle-layer imports.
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

  // Architecture: middle/bottom layers must not depend on the CLI top layer.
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
