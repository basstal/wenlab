import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const here = path.join(root, "tests");
const testFiles = [
  "test-docs-audit.mjs",
  "test-real-tools.mjs",
  "test-review-artifacts.mjs",
  "test-project-dictionary.mjs",
  "test-project-config.mjs",
  "test-init.mjs",
].map((file) => path.join(here, file));

const args = [
  "--test",
  "--experimental-test-coverage",
  "--test-coverage-include=src/core/**/*.mjs",
  "--test-coverage-lines=60",
  "--test-coverage-branches=50",
  "--test-coverage-functions=60",
  ...testFiles,
];

const result = spawnSync(process.execPath, args, {
  stdio: "inherit",
  cwd: root,
});

process.exitCode = result.status === null ? 1 : result.status;
