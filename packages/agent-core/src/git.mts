// Port of agent-core/src/git.rs at Workbench c54f796.
// Adapted from OpenAI Codex git-utils e363b08c9175ac1cbe5893615dd2cb9ddf95043b, Apache-2.0.
// Pure parsers; filesystem and command execution remain with the original host.
import { compareRustStrings, hasControl, rustTrim, utf8Length } from './primitives.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { GitShaSerde as WireGitShaSerde, GitRepositorySerde as WireGitRepositorySerde, GitWorktreeSerde as WireGitWorktreeSerde, GitCommitSummarySerde as WireGitCommitSummarySerde } from './git.wire.mts';
import type { GitRepository as WireGitRepository, GitWorktree as WireGitWorktree, GitCommitSummary as WireGitCommitSummary } from './git.wire.mts';

export { GitChangeKindSerde, GitStatusEntrySerde } from './git.wire.mts';
const SERIALIZED_GIT_SHA = Symbol('original transparent GitSha deserialization');
const MESSAGES = {
  NotRepository: 'not a git repository',
  Invalid: 'invalid git value',
  Malformed: 'git output is malformed',
} as const;

export class GitError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: GitError['code']) {
    super(MESSAGES[code]);
    this.name = 'GitError';
    this.code = code;
  }
}

export class GitSha {
  readonly #value: string;
  constructor(input: string, serialized?: typeof SERIALIZED_GIT_SHA) {
    if (serialized === SERIALIZED_GIT_SHA) {
      this.#value = input;
      return;
    }
    const value = rustTrim(input);
    if (value.length !== 40 && value.length !== 64 || /[^0-9a-fA-F]/u.test(value)) {
      throw new GitError('Invalid');
    }
    this.#value = value.toLowerCase();
  }
  asStr(): string {
    return this.#value;
  }
  toJSON(): string {
    return this.#value;
  }
  // Rust derives transparent Deserialize; it does not call the validating new().
  static fromSerialized(value: string): GitSha {
    return new GitSha(value, SERIALIZED_GIT_SHA);
  }
}

export interface GitRepository {
  readonly root: string;
  readonly git_dir: string;
  readonly worktree: string | null;
  readonly head: GitSha | null;
  readonly branch: string | null;
  readonly remotes: ReadonlyMap<string, string>;
}

export interface GitWorktree {
  path: string;
  head: GitSha | null;
  branch: string | null;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitCommitSummary {
  readonly sha: GitSha;
  readonly timestamp_unix_seconds: bigint;
  readonly subject: string;
}
export type GitChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface GitStatusEntry {
  readonly path: string;
  readonly original_path: string | null;
  readonly kind: GitChangeKind;
  readonly staged: boolean;
  readonly unstaged: boolean;
}
export const GitShaSerde = defineSerde<GitSha>({
  kind: 'transform',
  shape: WireGitShaSerde.shape,
  decode(value) {
    return GitSha.fromSerialized(value as string);
  },
  encode(value) {
    return (value as GitSha).asStr();
  },
});
export const GitRepositorySerde = defineSerde<GitRepository>({
  kind: 'transform',
  shape: WireGitRepositorySerde.shape,
  decode(value) {
    const wire = value as WireGitRepository;
    return {
      ...wire,
      head: wire.head === null ? null : GitSha.fromSerialized(wire.head),
      remotes: new Map(Object.entries(wire.remotes)),
    };
  },
  encode(value) {
    const repository = value as GitRepository;
    return {
      ...repository,
      head: repository.head?.asStr() ?? null,
      remotes: Object.fromEntries([...repository.remotes].sort(([a], [b]) => compareRustStrings(a, b))),
    };
  },
});
export const GitWorktreeSerde = defineSerde<GitWorktree>({
  kind: 'transform',
  shape: WireGitWorktreeSerde.shape,
  decode(value) {
    const wire = value as WireGitWorktree;
    return { ...wire, head: wire.head === null ? null : GitSha.fromSerialized(wire.head) };
  },
  encode(value) {
    const worktree = value as GitWorktree;
    return { ...worktree, head: worktree.head?.asStr() ?? null };
  },
});
export const GitCommitSummarySerde = defineSerde<GitCommitSummary>({
  kind: 'transform',
  shape: WireGitCommitSummarySerde.shape,
  decode(value) {
    const wire = value as WireGitCommitSummary;
    return { ...wire, sha: GitSha.fromSerialized(wire.sha) };
  },
  encode(value) {
    const summary = value as GitCommitSummary;
    return { ...summary, sha: summary.sha.asStr() };
  },
});

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new GitError('Malformed');
  }
}

function records(bytes: Uint8Array): Uint8Array[] {
  const result: Uint8Array[] = [];
  let start = 0;
  for (let index = 0; index <= bytes.length; index++) {
    if (index !== bytes.length && bytes[index] !== 0)
      continue;
    if (index > start)
      result.push(bytes.subarray(start, index));
    start = index + 1;
  }
  return result;
}

function splitN(text: string, count: number): string[] {
  const fields: string[] = [];
  let remaining = text;
  while (fields.length < count - 1) {
    const space = remaining.indexOf(' ');
    if (space < 0)
      break;
    fields.push(remaining.slice(0, space));
    remaining = remaining.slice(space + 1);
  }
  fields.push(remaining);
  return fields;
}

function validateRelativePath(value: string): void {
  if (value === '' || value.startsWith('/') || value.includes('\0')
    || value.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new GitError('Invalid');
  }
}

function kindFromXy(xy: string): GitChangeKind {
  if (xy.includes('U'))
    return 'conflicted';
  if (xy.includes('A'))
    return 'added';
  if (xy.includes('D'))
    return 'deleted';
  if (xy.includes('R'))
    return 'renamed';
  if (xy.includes('M') || xy.includes('T'))
    return 'modified';
  throw new GitError('Malformed');
}

export function parseStatusPorcelainV2(output: Uint8Array): readonly [string | null, GitStatusEntry[]] {
  const rows = records(output);
  let branch: string | null = null;
  const entries: GitStatusEntry[] = [];
  let index = 0;
  const prefix = '# branch.head ';
  while (index < rows.length) {
    const record = rows[index++];
    if (record === undefined)
      throw new GitError('Malformed');
    if (record.length >= 14 && [...prefix].every((character, offset) => record[offset] === character.charCodeAt(0))) {
      branch = decode(record.subarray(14));
      continue;
    }
    if (record[0] === 35)
      continue;
    if (record[0] === 63) {
      const name = decode(record.subarray(2));
      validateRelativePath(name);
      entries.push({
        path: name,
        original_path: null,
        kind: 'untracked',
        staged: false,
        unstaged: true,
      });
      continue;
    }
    if (record[0] !== 49 && record[0] !== 50 && record[0] !== 117) {
      throw new GitError('Malformed');
    }
    const fields = splitN(decode(record), record[0] === 50 ? 10 : 9);
    const tag = fields[0];
    const xy = fields[1];
    const name = fields.at(-1);
    if (xy === undefined || utf8Length(xy) !== 2n || name === undefined) {
      throw new GitError('Malformed');
    }
    validateRelativePath(name);
    let kind: GitChangeKind;
    let original_path: string | null = null;
    if (tag === 'u') {
      kind = 'conflicted';
    } else if (tag === '2') {
      const original = rows[index++];
      if (original === undefined)
        throw new GitError('Malformed');
      original_path = decode(original);
      validateRelativePath(original_path);
      kind = 'renamed';
    } else {
      kind = kindFromXy(xy);
    }
    entries.push({
      path: name,
      original_path,
      kind,
      staged: xy.charCodeAt(0) !== 46,
      unstaged: xy.charCodeAt(1) !== 46,
    });
  }
  return [branch, entries];
}

function lines(value: string): string[] {
  if (value === '')
    return [];
  const chunks = value.split('\n');
  const result = chunks.map((line, index) => index < chunks.length - 1 && line.endsWith('\r') ? line.slice(0, -1) : line);
  if (value.endsWith('\n'))
    result.pop();
  return result;
}

export function parseRemoteUrls(output: string): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of lines(output)) {
    const fields = rustTrim(line).split(/\p{White_Space}+/u);
    const [name, url, kind] = fields;
    if (name !== undefined && url !== undefined && kind === '(fetch)' && !remotes.has(name)) {
      remotes.set(name, url);
    }
  }
  return new Map([...remotes].sort(([left], [right]) => compareRustStrings(left, right)));
}

export function parseWorktreePorcelain(output: string): GitWorktree[] {
  const result: GitWorktree[] = [];
  let current: GitWorktree | null = null;
  for (const line of lines(output)) {
    if (line === '') {
      if (current !== null) {
        result.push(current);
        current = null;
      }
      continue;
    }
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1);
    if (key === 'worktree') {
      if (current !== null)
        result.push(current);
      if (value === '' || hasControl(value))
        throw new GitError('Malformed');
      current = {
        path: value,
        head: null,
        branch: null,
        bare: false,
        locked: false,
        prunable: false,
      };
    } else if (key === 'detached') {
      continue;
    } else {
      if (key === 'detached')
        continue;
      if (current === null)
        throw new GitError('Malformed');
      if (key === 'HEAD') {
        current.head = new GitSha(value);
      } else if (key === 'branch') {
        if (!value.startsWith('refs/heads/'))
          throw new GitError('Malformed');
        const branch = value.slice(11);
        if (branch === '' || hasControl(branch))
          throw new GitError('Malformed');
        current.branch = branch;
      } else if (key === 'bare') {
        current.bare = true;
      } else if (key === 'locked') {
        current.locked = true;
      } else if (key === 'prunable') {
        current.prunable = true;
      } else {
        throw new GitError('Malformed');
      }
    }
  }
  if (current !== null)
    result.push(current);
  if (result.length === 0)
    throw new GitError('Malformed');
  return result;
}

export function parseLogRecords(output: Uint8Array): GitCommitSummary[] {
  const fields = records(output).filter(record => !record.every(byte => [9, 10, 12, 13, 32].includes(byte)));
  const commits: GitCommitSummary[] = [];
  for (let index = 0; index < fields.length; index += 3) {
    const a = fields[index];
    const b = fields[index + 1];
    const c = fields[index + 2];
    if (a === undefined || b === undefined || c === undefined) {
      throw new GitError('Malformed');
    }
    const sha = new GitSha(decode(a));
    const timestamp = decode(b);
    const digits = timestamp.startsWith('+') || timestamp.startsWith('-') ? timestamp.slice(1) : timestamp;
    if (digits === '' || /[^0-9]/u.test(digits))
      throw new GitError('Malformed');
    const timestamp_unix_seconds = BigInt(timestamp);
    if (timestamp_unix_seconds < -(1n << 63n) || timestamp_unix_seconds > (1n << 63n) - 1n) {
      throw new GitError('Malformed');
    }
    const subject = decode(c);
    if (subject === '' || utf8Length(subject) > 4096n || hasControl(subject)) {
      throw new GitError('Malformed');
    }
    commits.push({
      sha,
      timestamp_unix_seconds,
      subject,
    });
  }
  return commits;
}

function asciiLowercase(value: string): string {
  return value.replace(/[A-Z]/gu, character => character.toLowerCase());
}

function canonicalHostPath(host: string, name: string, supportedScheme: boolean): string | null {
  if (host === '' || !supportedScheme && name === '')
    return null;
  const parts = name.replace(/^\/+|\/+$/gu, '').split('/').filter(part => part !== '');
  if (parts.length < 2 || parts.some(part => part === '.' || part === '..')) {
    return null;
  }
  host = asciiLowercase(host.slice(host.lastIndexOf('@') + 1));
  const pathname = parts.join('/');
  return `${host}/${host === 'github.com' ? asciiLowercase(pathname) : pathname}`;
}

export function canonicalizeRemoteUrl(input: string): string | null {
  let value = rustTrim(input).replace(/\/+$/u, '');
  if (value.endsWith('.git'))
    value = value.slice(0, -4);
  const separator = value.indexOf('://');
  if (separator >= 0) {
    const scheme = value.slice(0, separator);
    const rest = value.slice(separator + 3);
    const slash = rest.indexOf('/');
    if (slash < 0)
      return null;
    return canonicalHostPath(rest.slice(0, slash), rest.slice(slash + 1), ['http', 'https', 'ssh', 'git'].includes(scheme));
  }
  const colon = value.indexOf(':');
  if (colon < 0)
    return null;
  const host = value.slice(0, colon);
  return canonicalHostPath(host.slice(host.lastIndexOf('@') + 1), value.slice(colon + 1), false);
}

export function validateBranchName(value: string): void {
  if (value === '' || utf8Length(value) > 255n || value.startsWith('-') || value.endsWith('.')
    || value.includes('..') || value.includes('@{') || hasControl(value) || /\p{White_Space}/u.test(value)
    || value.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new GitError('Invalid');
  }
}
