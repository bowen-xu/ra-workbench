// Original config/skills.rs: application-owned skill enablement and comment-preserving finite edit.
// Codex ConfigEdit::SetSkillConfig inspiration; selectors remain application-relative.
import { lstat, realpath, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseForESLint, getStaticTOMLValue, type AST } from 'toml-eslint-parser';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { hasControl } from '@research-assistant/agent-core/primitives';
import { InstructionReadError } from '../instructions.mts';
import { ConfigReadError, MAX_CONFIG_BYTES, readUserDocument, decodeDocument } from '../config.mts';

interface SkillConfig {
  source_id: string;
  enabled: boolean;
}
export const SkillsConfigSerde = defineSerde<{
  config: SkillConfig[];
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    config: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: true,
          fields: { source_id: { shape: { kind: 'string' } }, enabled: { shape: { kind: 'bool' } } },
        },
      },
      default: [],
    },
  },
});

export class SkillsConfig {
  constructor(readonly config: readonly SkillConfig[] = []) { }
  static fromWire(value: {
    config: SkillConfig[];
  }): SkillsConfig {
    return new SkillsConfig(value.config);
  }
  validate(): void {
    const sources = new Set<string>();
    if (this.config.length > 256)
      throw new ConfigReadError('Invalid');
    for (const entry of this.config) {
      if (!validSourceId(entry.source_id) || sources.has(entry.source_id)) {
        throw new ConfigReadError('Invalid');
      }
      sources.add(entry.source_id);
    }
  }
  intoRules(): SkillRules {
    return new SkillRules(new Map(this.config.map(entry => [entry.source_id, entry.enabled])));
  }
}

export class SkillRules {
  constructor(readonly rules = new Map<string, boolean>()) { }
  enabled(sourceId: string): boolean {
    return this.rules.get(sourceId) ?? true;
  }
}

export async function read(root: string): Promise<SkillRules> {
  return (await readUserDocument(root))?.[0].skills.intoRules() ?? new SkillRules();
}

export function validSourceId(value: string): boolean {
  const parts = value.split('/').filter(part => part !== '' && part !== '.');
  return Buffer.byteLength(value) <= 1024 && !hasControl(value) && !isAbsolute(value) && !value.startsWith('./') && parts.length >= 4 && parts[0] === '.agents' && parts[1] === 'skills' && parts.at(-1) === 'SKILL.md' && parts.every(part => part !== '..');
}

export async function validateRoot(root: string): Promise<string> {
  if (!isAbsolute(root)) {
    throw new ConfigReadError('Read', new InstructionReadError('InvalidScope'));
  }
  let stat;
  try {
    stat = await lstat(root);
  } catch {
    throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new ConfigReadError('Read', new InstructionReadError('InvalidScope'));
  }
  try {
    return await realpath(root);
  } catch {
    throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
  }
}

export async function setEnabled(root: string, sourceId: string, enabled: boolean): Promise<void> {
  if (!validSourceId(sourceId))
    throw new ConfigReadError('Invalid');
  root = await validateRoot(root);
  const path = join(root, 'agent/config.toml');
  let serialized: string;
  try {
    const bytes = await readFile(path);
    if (bytes.length > MAX_CONFIG_BYTES)
      throw new InstructionReadError('Budget');
    serialized = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
      serialized = '';
    } else {
      throw new ConfigReadError('Read', cause instanceof InstructionReadError ? cause : new InstructionReadError('Unavailable'));
    }
  }
  const original = serialized === '' ? 'schema_version = 1\n' : serialized;
  const output = apply(original, sourceId, enabled);
  if (output === null)
    return;
  if (Buffer.byteLength(output) > MAX_CONFIG_BYTES) {
    throw new ConfigReadError('Read', new InstructionReadError('Budget'));
  }
  const parsed = decodeDocument(output);
  if (parsed.schema_version !== 1)
    throw new ConfigReadError('Invalid');
  parsed.skills.validate();
  parsed.profiles.validate();
  await writeAtomically(path, Buffer.from(output));
}
const tableKeys = (table: AST.TOMLTable): string[] => getStaticTOMLValue(table.key);
const valueAt = (table: AST.TOMLTable, key: string): AST.TOMLKeyValue | undefined => table.body.find(node => {
  const keys = getStaticTOMLValue(node.key);
  return keys.length === 1 && keys[0] === key;
});
const replace = (source: string, range: readonly [number, number], text: string): string => source.slice(0, range[0]) + text + source.slice(range[1]);

export function apply(source: string, sourceId: string, enabled: boolean): string | null {
  let ast;
  try {
    ast = parseForESLint(source, { tomlVersion: '1.0' }).ast;
  } catch {
    throw new ConfigReadError('Invalid');
  }
  const body = ast.body[0].body;
  const tables = body.filter((node): node is AST.TOMLTable => node.type === 'TOMLTable');
  const skills = tables.find(table => table.kind === 'standard' && tableKeys(table).length === 1 && tableKeys(table)[0] === 'skills');
  const inline = body.find(node => node.type === 'TOMLKeyValue' && getStaticTOMLValue(node.key)[0] === 'skills');
  if (inline !== undefined)
    throw new ConfigReadError('Invalid');
  const entries = tables.filter(table => table.kind === 'array' && JSON.stringify(tableKeys(table)) === '["skills","config"]');
  if (skills === undefined && entries.length === 0 && enabled)
    return null;
  // Original toml_edit requires an ArrayOfTables, not a scalar/inline array in [skills].
  if (skills !== undefined && valueAt(skills, 'config') !== undefined) {
    throw new ConfigReadError('Invalid');
  }
  const existing = entries.find(table => {
    const node = valueAt(table, 'source_id');
    return node !== undefined && getStaticTOMLValue(node.value) === sourceId;
  });
  if (enabled) {
    if (existing === undefined)
      return null;
    let output = replace(source, existing.range, '');
    if (entries.length === 1 && skills !== undefined && skills.body.length === 0) {
      const shift = existing.range[0] < skills.range[0] ? existing.range[1] - existing.range[0] : 0;
      output = replace(output, [skills.range[0] - shift, skills.range[1] - shift], '');
    }
    return output;
  }
  if (existing !== undefined) {
    const field = valueAt(existing, 'enabled');
    if (field !== undefined && getStaticTOMLValue(field.value) === false) {
      return null;
    }
    if (field !== undefined)
      return replace(source, field.value.range, 'false');
    return replace(source, [existing.range[1], existing.range[1]], '\nenabled = false\n');
  }
  return source + (source.endsWith('\n') ? '' : '\n') + '\n[[skills.config]]\nsource_id = ' + JSON.stringify(sourceId) + '\nenabled = false\n';
}

export async function writeAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const parent = dirname(path);
  try {
    await mkdir(parent, { recursive: true });
    if (await realpath(parent) !== parent) {
      throw new InstructionReadError('InvalidScope');
    }
    try {
      const metadata = await lstat(path);
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        throw new InstructionReadError('InvalidScope');
      }
    } catch (cause) {
      if (!(typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT')) {
        throw cause;
      }
    }
    const temporary = join(parent, '.tmp-' + randomUUID());
    let file;
    try {
      file = await open(temporary, 'wx', 0o600);
      await file.writeFile(bytes);
      await file.sync();
      await file.close();
      file = undefined;
      await rename(temporary, path);
      const directory = await open(parent, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await file?.close();
      try {
        await unlink(temporary);
      } catch (cause) {
        if (!(typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT')) {
          throw cause;
        }
      }
    }
  } catch (cause) {
    throw new ConfigReadError('Read', cause instanceof InstructionReadError ? cause : new InstructionReadError('Unavailable'));
  }
}
