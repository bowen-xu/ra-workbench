// Original legacy/quotes.rs. Each imported field resolves quotes only through its own frozen sources; installation is atomic in memory.
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {explicitEvidence, ExplicitEvidenceError, type ExplicitReadingEvidence} from '../../ai/structured-resource-validation/explicit.mts';
import {Error} from '../index.mts';
import {array, field, get, object, sorted, string} from '../json-values.mts';
type Quotes = Map<string, Set<string>>;
export async function fill(reading: ExplicitReadingEvidence, db: Connection, paper: string, content: JsonValue, fieldSources: ReadonlyMap<string, readonly string[]>): Promise<JsonValue> {
  return fillWith(content, fieldSources, async source => {try {return (await explicitEvidence(reading, db, paper, source)).items.map(item => [item.citationKey, item.quoteExact] as const);} catch (cause) {if (cause instanceof ExplicitEvidenceError) throw Error.fromEvidence(cause); throw cause;}});
}
export async function fillWith(content: JsonValue, fieldSources: ReadonlyMap<string, readonly string[]>, load: (source: string) => Promise<readonly (readonly [string, string])[]>): Promise<JsonValue> {
  const candidate = structuredClone(content), cache = new Map<string, readonly (readonly [string, string])[]>();
  for (const property of ['fields', 'retainedFields']) {
    const value = get(candidate, property); if (value === undefined) continue; const fields = array(value); if (fields === null) throw invalid();
    for (const field_ of fields) {
      const id = string(field(field_, 'field')); if (id === null) throw invalid(); const keys = property === 'retainedFields' ? [`$retained:${id}`, id] : [id, `$retained:${id}`], sourceKey = keys.find(key => fieldSources.has(key)), sources = sourceKey === undefined ? undefined : fieldSources.get(sourceKey); let quotes: Quotes | null = null;
      const statements = array(field(field_, 'statements')); if (statements === null) throw invalid();
      for (const statement of statements) {
        const values = array(field(statement, 'evidenceItemIds')); if (values === null) throw invalid(); const ids = values.map(value => {const id = string(value); if (id === null) throw invalid(); return id;}); if (ids.length === 0) continue;
        if (quotes === null) {if (sources === undefined || sources.length === 0) throw new Error('Invalid', `字段${id}缺少可恢复引用的冻结来源；旧数据未改动`); quotes = new Map(); for (const source of sources) {if (!cache.has(source)) cache.set(source, await load(source)); for (const [citation, quote] of cache.get(source)!) {if (!quotes.has(citation)) quotes.set(citation, new Set()); quotes.get(citation)!.add(quote);}}}
        fillStatement(statement, ids, quotes);
      }
    }
  }
  return candidate;
}
function fillStatement(statement: JsonValue, ids: readonly string[], scoped: Quotes): void {
  const exact = new Map<string, string>();
  for (const id of ids) {const quotes = scoped.get(id); if (quotes === undefined) throw new Error('Invalid', `引用${id}不在本字段的冻结来源中；旧数据未改动`); const quote = sorted(quotes)[0]; if (quote === undefined || quotes.size !== 1 || rustTrim(quote) === '') throw new Error('Invalid', `引用${id}的冻结原文缺失或存在歧义；旧数据未改动`); if (exact.has(id)) throw invalid(); exact.set(id, quote);}
  const value = get(statement, 'evidenceQuotes'); if (value !== undefined && value !== null && !Array.isArray(value)) throw invalid(); const supplied = Array.isArray(value) ? structuredClone(value) : [], seen = new Set<string>();
  for (const entry of supplied) {const id = string(field(entry, 'evidenceItemId')), quote = string(field(entry, 'quote')); if (id === null || quote === null) throw invalid(); if (seen.has(id) || rustTrim(quote) === '' || !exact.get(id)?.includes(quote)) throw new Error('Invalid', `引用${id}的摘录不是对应冻结原文的连续片段；旧数据未改动`); seen.add(id);}
  for (const id of ids) if (!seen.has(id)) supplied.push({evidenceItemId: id, quote: exact.get(id)!}); const row = object(statement); if (row === null) throw invalid(); row.evidenceQuotes = supplied;
}
function invalid(): Error {return new Error('Invalid', '旧结构化阅读引用格式无效；旧数据未改动');}
