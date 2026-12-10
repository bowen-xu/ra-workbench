// Closed system-document registry populated from enabled plugins; Core holds no domain prompts.
import {resolve} from 'node:path';
import {address} from '@research-assistant/agent-core/text-patch';
import {Template} from '@research-assistant/agent-core/prompt-template';
import {parseDocument} from '../agent/skills.mts';
import type {PluginSystemDocument} from '../plugin-data/system-documents.mts';

export type Definition = PluginSystemDocument;
export const EMPTY_DEFINITIONS: readonly Definition[] = Object.freeze([]);

const rootRegistries = new Map<string, readonly Definition[]>();

export function registerDefinitionsForRoot(root: string, definitions: readonly Definition[]): void {
  const key = resolve(root);
  if (definitions.length === 0) rootRegistries.delete(key);
  else rootRegistries.set(key, definitions);
}

export function definitionsForRoot(root: string): readonly Definition[] {
  return rootRegistries.get(resolve(root)) ?? EMPTY_DEFINITIONS;
}

export function definition(id: string, definitions: readonly Definition[] = EMPTY_DEFINITIONS): Definition {
  const value = definitions.find(item => item.id === id);
  if (!value) throw new Error('内置文档不存在');
  return value;
}

export function idFromPath(pathValue: string, definitions: readonly Definition[] = EMPTY_DEFINITIONS): string {
  if (/%(?:2f|5c)/iu.test(pathValue)) throw new Error('找不到文件对象');
  const parts = address.parse(pathValue);
  if (parts[0] !== 'agents') throw new Error('找不到文件对象');
  const value = definitions.find(item => item.assetPath === parts.slice(1).join('/'));
  if (!value) throw new Error('找不到文件对象');
  return value.id;
}

export function path(id: string, definitions: readonly Definition[] = EMPTY_DEFINITIONS): string {
  return address.object('agents', definition(id, definitions).assetPath.split('/'));
}

export function validate(id: string, text: string, definitions: readonly Definition[] = EMPTY_DEFINITIONS): void {
  const d = definition(id, definitions);
  if (text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '' || Buffer.byteLength(text) > 131072 || text.includes('\0')) {
    throw new Error('内置文档需为非空 UTF-8 文本，最多 128 KiB');
  }
  if (d.validateSkillName === true && d.skillPath !== null) {
    let parsed;
    try {parsed = parseDocument('application', d.skillPath, id, Buffer.from(text));}
    catch {throw new Error('技能元数据无效，请保留 name 与 description');}
    if (parsed.descriptor.name !== id) throw new Error('不能修改内置技能的 name 标识');
  }
  if (d.requiredTemplateVars !== undefined && d.requiredTemplateVars.length > 0) {
    const template = Template.parse(text);
    try {template.render(d.requiredTemplateVars.map(name => [name, ''] as const));}
    catch (cause) {throw new Error(`请保留提示词变量：${cause instanceof Error ? cause.message : String(cause)}`);}
  }
}
