import { spawn } from "node:child_process";
import path from "node:path";

function terminateProcess(child) {
  if (!child.pid) {
    return;
  }
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.unref();
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // The process may already have exited.
  }
}

/** Run a Git or any short-lived command with only Node.js built-ins. */
async function runGit({ command, args = [], timeoutSeconds = 30, cwd } = {}) {
  return await new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";
    const child = spawn(command, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timeoutMs = Math.min(
      Math.max(1, Math.trunc(timeoutSeconds * 1000)),
      Math.trunc(2_147_483_647 / 1000) * 1000
    );
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcess(child);
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? (timedOut ? 1 : 0),
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

/**
 * Locate the Git work tree containing a directory.
 *
 * Returns `{ git, inGit, root }` where `root` is the resolved top-level
 * directory when the scope is inside a work tree and `null` otherwise.
 * `runProcess` may be injected to route through a runtime or profiler; it must
 * accept the same options shape and return `{ exitCode, stdout, stderr, timedOut }`.
 */
export async function locateWorktreeRoot(
  scopeDirectory,
  { git = "git", runProcess = runGit, cwd, timeoutSeconds = 30 } = {}
) {
  const result = await runProcess({
    command: git,
    args: ["-C", scopeDirectory, "rev-parse", "--show-toplevel"],
    timeoutSeconds,
    cwd,
  });
  const inGit =
    result.exitCode === 0 && !result.timedOut && Boolean(String(result.stdout ?? "").trim());
  return {
    git,
    inGit,
    root: inGit ? path.resolve(String(result.stdout).trim().split(/\r?\n/)[0]) : null,
  };
}

/** Resolve the effective document root for a scope directory. */
export function effectiveRoot(scopeDirectory, located) {
  return located.inGit ? located.root : path.resolve(scopeDirectory);
}

/** Throw when a scope lies outside its resolved document root. */
export function assertInsideWorktree(scope, docRoot) {
  const relative = path.relative(docRoot, scope);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Path is outside its Git work tree: ${scope}`);
  }
}

/** Compare two resolved paths, case-insensitively on Windows. */
export function sameResolvedPath(left, right) {
  const a = path.resolve(left).replace(/[\\/]+$/, "");
  const b = path.resolve(right).replace(/[\\/]+$/, "");
  if (process.platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}
