import fs from "node:fs/promises";
import path from "node:path";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import { ConfigReadError, ConfigSyntaxError, readYamlConfig } from "../core/read-yaml-config.mjs";
import { pathExists } from "../core/audit-runtime.mjs";

const markdownExtensions = new Set([".md", ".markdown"]);

// ---- process-level caches: Git roots, per-repository pointers and specs ----
const worktreeCache = new Map();
const pointerCache = new Map();
const specificationCache = new Map();

export function clearProjectL3Cache() {
  worktreeCache.clear();
  pointerCache.clear();
  specificationCache.clear();
}

function cacheKey(value) {
  return process.platform === "win32" ? String(value).toLowerCase() : String(value);
}

function toPosix(value) {
  return String(value).split(/[\\/]/).join("/");
}

function normalizePathText(value) {
  return String(value).replaceAll("\\", "/");
}

function failureText(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

/** Strip the Windows extended-length prefix and unify case for boundary checks. */
function canonicalReal(value) {
  let text = String(value)
    .replace(/^\\\\\?\\/, "")
    .replace(/\\$/, "");
  if (process.platform === "win32") {
    text = text.toLowerCase();
  }
  return text;
}

function realPathInside(root, candidate) {
  const rootText = canonicalReal(root);
  const candidateText = canonicalReal(candidate);
  if (rootText === candidateText) {
    return true;
  }
  const prefix = rootText.endsWith(path.sep) ? rootText : `${rootText}${path.sep}`;
  return candidateText.startsWith(prefix) && candidateText.length > prefix.length;
}

function describeDiagnostic(configPath, field, reason) {
  return { Path: configPath, Field: field, Reason: reason };
}

// ---- pointer validation (T011) ----

const unsupportedGlobCharacters = /[?[\]{}]/;

function commonPathError(raw, value, segments) {
  if (value.length === 0) {
    return "the path is empty";
  }
  if (/^\/|^[A-Za-z]:\//.test(value)) {
    return `'${raw}' is an absolute path, not a repository-relative path`;
  }
  for (const segment of segments) {
    if (segment === "") {
      return `'${raw}' contains an empty path segment`;
    }
    if (segment === ".") {
      return `'${raw}' contains a '.' path segment`;
    }
    if (segment === "..") {
      return `'${raw}' jumps outside the repository with '..'`;
    }
  }
  return null;
}

function validateIncludePattern(raw) {
  const value = normalizePathText(raw);
  const segments = value.split("/");
  const error = commonPathError(raw, value, segments);
  if (error) {
    return { error };
  }
  if (value.startsWith("!")) {
    return { error: `'${raw}' uses a negated glob, which is not supported` };
  }
  for (const segment of segments) {
    if (segment.includes("**") && segment !== "**") {
      return { error: `'${raw}' uses '**' inside a path segment; '**' must be a full segment` };
    }
    if (unsupportedGlobCharacters.test(segment)) {
      return { error: `'${raw}' uses unsupported glob syntax` };
    }
  }
  return { segments, value };
}

function validateSpecificationPath(raw) {
  const value = normalizePathText(raw);
  const segments = value.split("/");
  const error = commonPathError(raw, value, segments);
  if (error) {
    return { error };
  }
  if (value.startsWith("!")) {
    return { error: `'${raw}' uses a negated glob in the specification` };
  }
  if (unsupportedGlobCharacters.test(value) || value.includes("*")) {
    return { error: `'${raw}' uses unsupported glob syntax in the specification` };
  }
  const extension = path.posix.extname(value).toLowerCase();
  if (!markdownExtensions.has(extension)) {
    return { error: `'${raw}' must be a Markdown file with a .md or .markdown extension` };
  }
  return { segments, value };
}

async function loadRepositoryPointer(projectRoot) {
  const key = cacheKey(projectRoot);
  if (pointerCache.has(key)) {
    return pointerCache.get(key);
  }
  const configPath = path.join(projectRoot, ".wenlab", "l3.yaml");
  const loaded = {
    status: "not-configured",
    configPath,
    specification: null,
    include: [],
    diagnostic: null,
  };
  const finish = (result) => {
    pointerCache.set(key, result);
    return result;
  };
  try {
    if (await pathExists(configPath, "file")) {
      let realRoot = null;
      try {
        realRoot = canonicalReal(await fs.realpath(projectRoot));
      } catch {
        realRoot = null;
      }
      let realConfig = null;
      try {
        realConfig = canonicalReal(await fs.realpath(configPath));
      } catch {
        realConfig = null;
      }
      if (realRoot && realConfig && !realPathInside(realRoot, realConfig)) {
        return finish({
          ...loaded,
          status: "error",
          diagnostic: describeDiagnostic(
            configPath,
            "config",
            `L3 config resolves outside the repository: ${realConfig}`
          ),
        });
      }
    }
    let data;
    try {
      data = await readYamlConfig(configPath);
    } catch (failure) {
      if (failure instanceof ConfigReadError || failure instanceof ConfigSyntaxError) {
        return finish({
          ...loaded,
          status: "error",
          diagnostic: describeDiagnostic(configPath, "config", failure.reason),
        });
      }
      throw failure;
    }
    if (data === null) {
      return finish(loaded);
    }
    if (Object.keys(data).length === 0) {
      return finish(loaded);
    }
    for (const keyName of Object.keys(data)) {
      if (keyName !== "specification" && keyName !== "include") {
        return finish({
          ...loaded,
          status: "error",
          diagnostic: describeDiagnostic(
            configPath,
            keyName,
            `unsupported key '${keyName}' in the L3 pointer`
          ),
        });
      }
    }
    if (!Object.hasOwn(data, "specification")) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(
          configPath,
          "specification",
          "the specification field is required when the L3 pointer is enabled"
        ),
      });
    }
    if (typeof data.specification !== "string") {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(
          configPath,
          "specification",
          "the specification must be a string"
        ),
      });
    }
    if (data.specification.length === 0) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(
          configPath,
          "specification",
          "the specification path must not be empty"
        ),
      });
    }
    const specificationCheck = validateSpecificationPath(data.specification);
    if (specificationCheck.error) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(configPath, "specification", specificationCheck.error),
      });
    }
    if (!Object.hasOwn(data, "include")) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(
          configPath,
          "include",
          "the include field is required when the L3 pointer is enabled"
        ),
      });
    }
    if (!Array.isArray(data.include)) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(configPath, "include", "the include field must be an array"),
      });
    }
    if (data.include.length === 0) {
      return finish({
        ...loaded,
        status: "error",
        diagnostic: describeDiagnostic(
          configPath,
          "include",
          "the include field must contain at least one pattern"
        ),
      });
    }
    const include = [];
    for (let index = 0; index < data.include.length; index += 1) {
      const entry = data.include[index];
      if (typeof entry !== "string") {
        return finish({
          ...loaded,
          status: "error",
          diagnostic: describeDiagnostic(
            configPath,
            `include[${index}]`,
            "each include pattern must be a string"
          ),
        });
      }
      const patternCheck = validateIncludePattern(entry);
      if (patternCheck.error) {
        return finish({
          ...loaded,
          status: "error",
          diagnostic: describeDiagnostic(configPath, `include[${index}]`, patternCheck.error),
        });
      }
      include.push(patternCheck.segments);
    }
    return finish({
      ...loaded,
      status: "ok",
      specification: specificationCheck.value,
      include,
    });
  } catch (failure) {
    return finish({
      ...loaded,
      status: "error",
      diagnostic: describeDiagnostic(configPath, "config", failureText(failure)),
    });
  }
}

// ---- matching (T012) ----

function isHiddenSegment(segment) {
  return segment.length > 0 && segment.startsWith(".");
}

function segmentTextMatches(atom, segment) {
  let source = "";
  for (const character of atom) {
    if (character === "*") {
      source += "[^/]*";
    } else {
      source += character.replace(/[.+^$()|[\]{}]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, "i").test(segment);
}

function segmentMatches(atom, segment) {
  if (isHiddenSegment(segment) && !atom.startsWith(".")) {
    return false;
  }
  return segmentTextMatches(atom, segment);
}

function matchSegments(candidate, pattern, candidateIndex = 0, patternIndex = 0) {
  if (patternIndex === pattern.length) {
    return candidateIndex === candidate.length;
  }
  if (pattern[patternIndex] === "**") {
    if (matchSegments(candidate, pattern, candidateIndex, patternIndex + 1)) {
      return true;
    }
    if (candidateIndex < candidate.length && !isHiddenSegment(candidate[candidateIndex])) {
      return matchSegments(candidate, pattern, candidateIndex + 1, patternIndex);
    }
    return false;
  }
  if (candidateIndex >= candidate.length) {
    return false;
  }
  if (!segmentMatches(pattern[patternIndex], candidate[candidateIndex])) {
    return false;
  }
  return matchSegments(candidate, pattern, candidateIndex + 1, patternIndex + 1);
}

/**
 * Match a complete repository-relative file path against validated include
 * patterns. `*` stays inside one path segment, `**` spans whole segments only,
 * matching is case-insensitive and hidden segments require an explicit dot.
 */
export function matchProjectL3Path(relativePosixPath, patterns) {
  const candidate = relativePosixPath.split("/").filter(Boolean);
  for (const pattern of patterns) {
    if (matchSegments(candidate, pattern)) {
      return true;
    }
  }
  return false;
}

// ---- specification verification (T012) ----

async function verifySpecification(projectRoot, specification) {
  const key = `${cacheKey(projectRoot)}\0${specification}`;
  if (specificationCache.has(key)) {
    return specificationCache.get(key);
  }
  const specificationPath = path.join(projectRoot, ...specification.split("/"));
  const result = await doVerifySpecification(projectRoot, specificationPath);
  specificationCache.set(key, result);
  return result;
}

async function doVerifySpecification(projectRoot, specificationPath) {
  let realRoot;
  try {
    realRoot = canonicalReal(await fs.realpath(projectRoot));
  } catch {
    return {
      ok: false,
      reason: `cannot resolve the repository root: ${projectRoot}`,
    };
  }
  let realSpec;
  try {
    realSpec = canonicalReal(await fs.realpath(specificationPath));
  } catch {
    return {
      ok: false,
      reason: `L3 specification file does not exist: ${specificationPath}`,
    };
  }
  try {
    const stat = await fs.stat(specificationPath);
    if (!stat.isFile()) {
      return {
        ok: false,
        reason: `L3 specification is not a readable file: ${specificationPath}`,
      };
    }
  } catch (failure) {
    return {
      ok: false,
      reason: `L3 specification is not readable: ${specificationPath} (${failureText(failure)})`,
    };
  }
  if (!realPathInside(realRoot, realSpec)) {
    return {
      ok: false,
      reason: `L3 specification resolves outside the repository: ${specificationPath} -> ${realSpec}`,
    };
  }
  return { ok: true, specificationPath };
}

// ---- per-document evaluation ----

/** Resolve the nearest existing ancestor directory of a planned file. */
export async function findNearestExistingParent(documentPath) {
  let anchor = path.dirname(documentPath);
  while (!(await pathExists(anchor, "directory"))) {
    const parent = path.dirname(anchor);
    if (parent === anchor) {
      break;
    }
    anchor = parent;
  }
  return anchor;
}

async function locateDocumentRoot(documentPath, git) {
  const anchor = await findNearestExistingParent(documentPath);
  const key = cacheKey(anchor);
  if (worktreeCache.has(key)) {
    return worktreeCache.get(key);
  }
  const located = await locateWorktreeRoot(anchor, { git });
  worktreeCache.set(key, located);
  return located;
}

/**
 * Evaluate project L3 for a list of absolute document paths. Returns one
 * result per input in the same order. `contextRoot` supplies the repository
 * relative base only when a document has no Git work tree.
 */
export async function evaluateProjectL3({ documentPaths, contextRoot, git = "git" }) {
  const results = [];
  for (const documentPath of documentPaths) {
    results.push(
      await evaluateDocument({
        documentPath,
        contextRoot,
        git,
      })
    );
  }
  return results;
}

async function evaluateDocument({ documentPath, contextRoot, git }) {
  const absolute = path.resolve(documentPath);
  const located = await locateDocumentRoot(absolute, git);
  if (!located.inGit) {
    return {
      path: toPosix(path.relative(contextRoot, absolute)),
      documentPath: absolute,
      projectRoot: null,
      configPath: null,
      status: "not-configured",
      specificationPath: null,
      diagnostic: null,
    };
  }
  const projectRoot = located.root;
  const pointer = await loadRepositoryPointer(projectRoot);
  const relativePath = toPosix(path.relative(projectRoot, absolute));
  const entry = {
    path: relativePath,
    documentPath: absolute,
    projectRoot,
    configPath: pointer.configPath,
    status: null,
    specificationPath: null,
    diagnostic: null,
  };
  if (pointer.status === "not-configured") {
    entry.status = "not-configured";
    return entry;
  }
  if (pointer.status === "error") {
    entry.status = "error";
    entry.diagnostic = pointer.diagnostic;
    return entry;
  }
  if (!matchProjectL3Path(relativePath, pointer.include)) {
    entry.status = "unmatched";
    return entry;
  }
  const verification = await verifySpecification(projectRoot, pointer.specification);
  if (!verification.ok) {
    entry.status = "error";
    entry.diagnostic = describeDiagnostic(
      path.join(projectRoot, ...pointer.specification.split("/")),
      "specification",
      verification.reason
    );
    return entry;
  }
  entry.status = "matched";
  entry.specificationPath = verification.specificationPath;
  return entry;
}
