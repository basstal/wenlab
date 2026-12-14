// Coverage gate for src/core.
//
// Thresholds are set to the initial Phase-2 baseline (line 60 / branch 50 /
// function 60) which is intentionally below the measured baseline, so the gate
// blocks regressions without failing on the current state. Coverage is limited
// to src/core; CLI wrappers, formatting and review modules are not gated.
//
// Implementation note: node:test run({ ...coverage thresholds }) hangs on
// Node 22.19 when test files run as child processes, so the supported CLI flags
// are used instead and the child exit code is propagated.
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
