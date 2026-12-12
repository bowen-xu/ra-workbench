// Original skills.rs metadata framing; adapted Codex e363b08c, Copyright 2025 OpenAI, Apache-2.0.
import { createHash } from 'node:crypto';
import { parseDocument as parseYamlDocument, isAlias, isMap, isSeq, isScalar, type Node } from 'yaml';
import { validateSkillDescriptor, type SkillDescriptor, type LoadedSkill } from '@research-assistant/agent-core/skills';

export * as application from './skills/application.mts';
export * as bundled from './skills/bundled.mts';
export * as discovery from './skills/discovery.mts';
export * as files from './skills/files.mts';
export * as importing from './skills/import.mts';
export * as injection from './skills/injection.mts';
export * as packages from './skills/packages.mts';
export * as resources from './skills/resources.mts';
export * as steering from './skills/steering.mts';
export * as tools from './skills/tools.mts';
const MESSAGES = {
  Budget: 'skill document exceeds its byte limit',
  Encoding: 'skill document must be UTF-8',
  Invalid: 'skill frontmatter or metadata is invalid',
};

export class SkillParseError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'SkillParseError';
  }
}

export interface ParsedSkill {
  descriptor: SkillDescriptor;
  loaded: LoadedSkill;
}
const MAX_SKILL_DOCUMENT_BYTES = 1024 * 1024;
const MAX_FRONTMATTER_BYTES = 65_536;
const MAX_YAML_NODES = 2048;
const MAX_YAML_EVENTS = 8192;
const MAX_YAML_DEPTH = 16;

const ALLOWED_YAML_TAGS = new Set([
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:null',
  'tag:yaml.org,2002:map',
  'tag:yaml.org,2002:seq',
]);

const trimUnicodeWhitespace = (text: string): string =>
  text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

const collapseToSingleLine = (value: string): string =>
  trimUnicodeWhitespace(value).split(/\p{White_Space}+/u).join(' ');

function splitFrontmatter(text: string): { readonly frontmatter: string; readonly body: string } {
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const first = lines[0];
  if (first === undefined || trimUnicodeWhitespace(first) !== '---') {
    throw new SkillParseError('Invalid');
  }

  const start = first.length;
  let offset = start;
  let end: number | undefined;
  let bodyStart: number | undefined;

  for (const line of lines.slice(1)) {
    if (Buffer.byteLength(text.slice(start, offset)) > MAX_FRONTMATTER_BYTES) {
      throw new SkillParseError('Budget');
    }
    if (trimUnicodeWhitespace(line) === '---') {
      end = offset;
      bodyStart = offset + line.length;
      break;
    }
    offset += line.length;
  }

  if (end === undefined || bodyStart === undefined) {
    throw new SkillParseError('Invalid');
  }
  const frontmatter = text.slice(start, end);
  if (Buffer.byteLength(frontmatter) > MAX_FRONTMATTER_BYTES) {
    throw new SkillParseError('Budget');
  }
  return { frontmatter, body: text.slice(bodyStart) };
}

export function parseDocument(
  environment: string,
  source: string,
  defaultName: string,
  bytes: Uint8Array,
): ParsedSkill {
  if (bytes.length > MAX_SKILL_DOCUMENT_BYTES) {
    throw new SkillParseError('Budget');
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SkillParseError('Encoding');
  }

  const { frontmatter, body } = splitFrontmatter(text);
  const metadata = parseYaml(frontmatter);
  if (
    !isMetadata(metadata) ||
    typeof metadata.description !== 'string' ||
    (metadata.name !== undefined && metadata.name !== null && typeof metadata.name !== 'string')
  ) {
    throw new SkillParseError('Invalid');
  }

  const normalizedName = typeof metadata.name === 'string' ? collapseToSingleLine(metadata.name) : '';
  const identity = {
    environment_id: environment,
    source_id: source,
    revision: createHash('sha256').update(bytes).digest('hex'),
  };
  const descriptor: SkillDescriptor = {
    identity,
    name: normalizedName !== '' ? normalizedName : collapseToSingleLine(defaultName),
    description: collapseToSingleLine(metadata.description),
    allow_implicit_invocation: true,
  };

  try {
    validateSkillDescriptor(descriptor);
  } catch {
    throw new SkillParseError('Invalid');
  }

  if (trimUnicodeWhitespace(body) === '' || body.includes('\0')) {
    throw new SkillParseError('Invalid');
  }
  return { descriptor, loaded: { identity: { ...identity }, body } };
}

/** Parse one bounded YAML document; tags/anchors/aliases/merge keys never register capabilities. */
export function parseYaml(text: string): unknown {
  if (Buffer.byteLength(text) > MAX_FRONTMATTER_BYTES) {
    throw new SkillParseError('Budget');
  }
  try {
    const document = parseYamlDocument(text, {
      strict: true,
      uniqueKeys: true,
      version: '1.2',
      merge: false,
      intAsBigInt: true,
    });
    if (document.errors.length > 0) {
      throw new SkillParseError('Invalid');
    }

    const counters = { nodes: 0, events: 0, scalarBytes: 0 };
    assertSafeYamlNode(document.contents, 0, counters);
    return document.toJS({ maxAliasCount: 0, mapAsMap: false });
  } catch (cause) {
    if (cause instanceof SkillParseError) {
      throw cause;
    }
    throw new SkillParseError('Invalid');
  }
}

function assertSafeYamlNode(
  node: unknown,
  depth: number,
  counters: { nodes: number; events: number; scalarBytes: number },
): void {
  if (node === null || node === undefined) {
    return;
  }
  if (
    ++counters.nodes > MAX_YAML_NODES ||
    ++counters.events > MAX_YAML_EVENTS ||
    depth > MAX_YAML_DEPTH ||
    isAlias(node)
  ) {
    throw new SkillParseError('Invalid');
  }

  const item = node as Node & { anchor?: string };
  if (item.anchor || (item.tag && !ALLOWED_YAML_TAGS.has(item.tag))) {
    throw new SkillParseError('Invalid');
  }

  if (isMap(item)) {
    for (const pair of item.items) {
      if (isScalar(pair.key) && pair.key.value === '<<') {
        throw new SkillParseError('Invalid');
      }
      assertSafeYamlNode(pair.key, depth + 1, counters);
      assertSafeYamlNode(pair.value, depth + 1, counters);
    }
    counters.events++;
  } else if (isSeq(item)) {
    for (const value of item.items) {
      assertSafeYamlNode(value, depth + 1, counters);
    }
    counters.events++;
  } else if (isScalar(item)) {
    counters.scalarBytes += Buffer.byteLength(item.source ?? String(item.value ?? ''));
    if (counters.scalarBytes > MAX_FRONTMATTER_BYTES) {
      throw new SkillParseError('Invalid');
    }
  } else {
    throw new SkillParseError('Invalid');
  }
}

function isMetadata(value: unknown): value is {
  name?: unknown;
  description?: unknown;
} {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
