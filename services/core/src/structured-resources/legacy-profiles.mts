// Original legacy_profiles.rs. Every approved deployed Reading Profile version retains an exact independent template mapping.
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import {Error, decode, encode, encodeOption, hash} from './index.mts';
import type {Resource} from './model.mts';
import * as repository from './repository.mts';
import {SQL} from './original-sql.mts';
import {query, required, optional, execute, text, integer, boolean} from './sql-values.mts';
import {field, int64, string} from './json-values.mts';
export function definition(id: string): JsonValue {
  const definitions: Record<string, readonly [string, string]> = {
    research_question: ['研究问题', '论文试图回答的研究问题、目标与需求是什么？'], approach: ['方法／论证路径', '论文采用何种方法、系统设计或论证路径来回答研究问题？'], key_result: ['关键结果', '论文报告哪些主要结果及其原文证据？'], conclusion: ['结论', '作者据现有证据提出哪些结论及其适用范围？'], limitation: ['局限', '论文承认或原文证据明确支持哪些局限？'], open_question: ['开放问题', '论文提出哪些尚待解决的问题或后续研究方向？'], argument: ['核心论证', '论文的核心论题、前提、推论及论证链条是什么？'], objection: ['异议／反例', '论文讨论哪些异议、反例及其针对的主张？'], response: ['回应', '论文如何回应这些异议或反例？'], other: ['其他', '需要保留的其他原文信息与人工研究记录是什么？'],
  };
  const entry = definitions[id]; if (entry === undefined) throw new Error('Invalid', `旧阅读框架含未知字段${id}`); return {id, title: entry[0], question: entry[1]};
}
export async function importAll(db: Connection): Promise<void> {
  const profiles = await query(db, SQL['legacy_profiles.rs']![0]!, [], row => [text(row, 0), integer(row, 1), text(row, 2), text(row, 3), text(row, 4), text(row, 5)] as const);
  for (const [id, version, kind, label, description, raw] of profiles) {
    const key = `reading-profile:${id}`; if (await required(db, SQL['legacy_profiles.rs']![1]!, [key, version], row => boolean(row, 0))) continue;
    const fieldIds = decode(raw, repository.StringArraySerde), fields = fieldIds.map(definition), resourceId = await optional(db, SQL['legacy_profiles.rs']![2]!, [key], row => text(row, 0)) ?? randomUUID();
    await execute(db, SQL['legacy_profiles.rs']![3]!, [resourceId, label]); const target = await repository.get(db, resourceId); target.revision++; target.content = {some: {kind: 'reading_template_v1', schemaVersion: 1n, name: label, fields}}; target.reviewBaseline = structuredClone(target.content); target.reviewedFieldIds = [];
    await repository.persistRevision(db, target, 'migration', null, []); await execute(db, SQL['legacy_profiles.rs']![4]!, [target.id, label]);
    const audit = {source: {id, version, profileKind: kind, label, description, fieldKinds: fieldIds}, templateResourceId: target.id, templateResourceRevision: target.revision, definitionHash: hash(encodeOption(target.content))};
    await execute(db, SQL['legacy_profiles.rs']![5]!, [key, version, target.id, encode(audit)]);
  }
}
export async function resolve(db: Connection, id: string, version: bigint): Promise<Resource> {
  const raw = await optional(db, SQL['legacy_profiles.rs']![6]!, [`reading-profile:${id}`, version], row => text(row, 0)); if (raw === null) throw new Error('Invalid', `旧阅读框架${id}@${version}没有准确版本映射`);
  const audit = decode(raw), resourceId = string(field(audit, 'templateResourceId')), revision = int64(field(audit, 'templateResourceRevision'));
  if (resourceId === null) throw new Error('Invalid', '旧框架映射身份无效'); if (revision === null) throw new Error('Invalid', '旧框架映射版本无效'); return repository.getVersion(db, resourceId, revision);
}
