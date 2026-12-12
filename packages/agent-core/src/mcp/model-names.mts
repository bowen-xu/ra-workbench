// Codex codex-mcp/src/tools.rs and mcp/mod.rs adaptation, pinned e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0. Port of Workbench c54f796; host retains routing/discovery.
import { sha1 } from '@noble/hashes/legacy.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { compareRustStrings } from '../primitives.mts';

export const MAX_NAME = 64;
export const DELIMITER = '__';
export const HASH_LENGTH = 12;

export interface McpRawName {
  readonly server: string;
  readonly namespace: string;
  readonly callableName: string;
  readonly toolName: string;
  readonly connectorId: string | null;
}

export interface McpModelName {
  readonly raw: McpRawName;
  readonly namespace: string;
  readonly name: string;
}

interface Candidate {
  raw: McpRawName;
  namespace: string;
  name: string;
  namespaceId: string;
  toolId: string;
}

export function normalizeModelNames(rawTools: Iterable<McpRawName>, prefix: boolean, unprefixedServers: readonly string[]): McpModelName[] {
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const raw of rawTools) {
    const namespaceId = raw.server + '\0' + raw.namespace + '\0' + (raw.connectorId ?? '');
    const toolId = namespaceId + '\0' + raw.callableName + '\0' + raw.toolName;
    if (seen.has(toolId))
      continue;
    seen.add(toolId);
    let namespace = sanitize(raw.namespace);
    if (prefix && !unprefixedServers.includes(raw.server) && !namespace.startsWith('mcp__')) {
      namespace = 'mcp__' + namespace;
    }
    candidates.push({
      raw: structuredClone(raw),
      namespace,
      name: sanitize(raw.callableName),
      namespaceId,
      toolId,
    });
  }
  const namespaceIds = new Map<string, Set<string>>();
  for (const item of candidates) {
    const ids = namespaceIds.get(item.namespace) ?? new Set<string>();
    ids.add(item.namespaceId);
    namespaceIds.set(item.namespace, ids);
  }
  for (const item of candidates) {
    if ((namespaceIds.get(item.namespace)?.size ?? 0) > 1) {
      const suffix = hashSuffix(item.namespaceId);
      item.namespace = item.namespace.endsWith(DELIMITER) ? item.namespace.slice(0, -DELIMITER.length) + suffix + DELIMITER : item.namespace + suffix;
    }
  }
  const toolIds = new Map<string, Set<string>>();
  for (const item of candidates) {
    const key = JSON.stringify([item.namespace, item.name]);
    const ids = toolIds.get(key) ?? new Set<string>();
    ids.add(item.toolId);
    toolIds.set(key, ids);
  }
  for (const item of candidates) {
    if ((toolIds.get(JSON.stringify([item.namespace, item.name]))?.size ?? 0) > 1) {
      item.name += hashSuffix(item.toolId);
    }
  }
  candidates.sort((a, b) => compareRustStrings(a.toolId, b.toolId));
  const used = new Set<string>();
  return candidates.map(item => {
    const [namespace, name] = uniqueParts(item.namespace, item.name, item.toolId, used);
    return {
      raw: item.raw,
      namespace,
      name,
    };
  });
}
/** Internal exports permit the original same-package unit assertions. */
export function sanitize(input: string): string {
  const output = [...input].map(c => /^[a-zA-Z0-9_]$/u.test(c) ? c : '_').join('');
  return output === '' ? '_' : output;
}

export function hashSuffix(identity: string): string {
  return '_' + bytesToHex(sha1(new TextEncoder().encode(identity))).slice(0, HASH_LENGTH);
}

function uniqueParts(namespace: string, name: string, identity: string, used: Set<string>): readonly [string, string] {
  const flat = namespace + name;
  if (flat.length + DELIMITER.length <= MAX_NAME && !used.has(flat)) {
    used.add(flat);
    return [namespace, name];
  }
  let attempt = 0;
  for (;;) {
    const suffix = hashSuffix(attempt === 0 ? identity : identity + '\0' + attempt);
    const maxName = Math.max(0, MAX_NAME - namespace.length - DELIMITER.length);
    const newNamespace = maxName >= suffix.length ? namespace : [...namespace].slice(0, Math.max(0, MAX_NAME - suffix.length - DELIMITER.length)).join('');
    const newName = maxName >= suffix.length ? [...name].slice(0, maxName - suffix.length).join('') + suffix : suffix;
    if (!used.has(newNamespace + newName)) {
      used.add(newNamespace + newName);
      return [newNamespace, newName];
    }
    attempt = Math.min(4294967295, attempt + 1);
  }
}
