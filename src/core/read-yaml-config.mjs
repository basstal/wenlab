import fs from "node:fs/promises";
import { parseDocument } from "yaml";

export class ConfigReadError extends Error {
  constructor(configPath, cause) {
    super(`Cannot read YAML config ${configPath}: ${cause}`);
    this.name = "ConfigReadError";
    this.path = configPath;
    this.reason = `cannot read ${configPath}: ${cause}`;
  }
}

export class ConfigSyntaxError extends Error {
  constructor(configPath, reason) {
    super(`Invalid YAML config ${configPath}: ${reason}`);
    this.name = "ConfigSyntaxError";
    this.path = configPath;
    this.reason = reason;
  }
}

function failureMessage(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

function describeIllegalNode(node) {
  if (node.constructor?.name === "Alias") {
    return `alias '*${node.source}' is not allowed`;
  }
  if (node.anchor !== undefined) {
    return `anchor '&${node.anchor}' is not allowed`;
  }
  if (node.tag !== undefined) {
    return `tag '${node.tag}' is not allowed`;
  }
  return null;
}

function findIllegalSyntax(node) {
  if (!node) {
    return null;
  }
  const illegal = describeIllegalNode(node);
  if (illegal) {
    return illegal;
  }
  if (node.constructor?.name === "YAMLMap") {
    for (const item of node.items) {
      const found = findIllegalSyntax(item.key) ?? findIllegalSyntax(item.value);
      if (found) {
        return found;
      }
    }
  } else if (node.constructor?.name === "YAMLSeq") {
    for (const item of node.items) {
      const found = findIllegalSyntax(item);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

/**
 * Strictly read a UTF-8 YAML file that must contain a single mapping document.
 *
 * - Returns null when the file does not exist (not configured).
 * - Throws ConfigReadError when the file exists but cannot be read.
 * - Throws ConfigSyntaxError when the content is invalid: parse errors,
 *   duplicate keys, explicit tags, anchors or aliases, multiple documents,
 *   or a top level that is not a mapping.
 *
 * Field-level validation is intentionally left to each consuming module.
 */
export async function readYamlConfig(configPath) {
  let source;
  try {
    source = await fs.readFile(configPath, "utf8");
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      return null;
    }
    throw new ConfigReadError(configPath, failureMessage(failure));
  }
  let document;
  try {
    document = parseDocument(source);
  } catch (failure) {
    throw new ConfigSyntaxError(configPath, `not valid YAML: ${failureMessage(failure)}`);
  }
  if (document.errors.length) {
    throw new ConfigSyntaxError(
      configPath,
      `not valid YAML: ${document.errors.map((error) => error.message).join("; ")}`
    );
  }
  if (!document.contents || document.contents.constructor?.name !== "YAMLMap") {
    throw new ConfigSyntaxError(configPath, "the file must contain a single mapping document");
  }
  const illegal = findIllegalSyntax(document.contents);
  if (illegal) {
    throw new ConfigSyntaxError(configPath, illegal);
  }
  let value;
  try {
    value = document.toJS();
  } catch (failure) {
    throw new ConfigSyntaxError(
      configPath,
      `cannot construct the configuration: ${failureMessage(failure)}`
    );
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value instanceof Map ||
    value instanceof Set
  ) {
    throw new ConfigSyntaxError(configPath, "the file must contain a single mapping document");
  }
  return value;
}
