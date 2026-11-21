// Original validation/evidence.rs. Bounded diagnostics bind each field/quote to its actual authorized evidence.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import type {AiEvidenceItem} from '../../ai/model.mts';
import {Failure} from '../../ai/structured-resource-validation/flow.mts';
import {evidenceWith, type ReadingValidationEvidence} from '../../ai/structured-resource-validation.mts';
import type {Resource, ValidationIssue} from '../model.mts';
import {encode} from '../index.mts';
import {fields} from '../content.mts';
import {array, field, get, string} from '../json-values.mts';
export async function validateFieldSourcesWith(reading: ReadingValidationEvidence, db: Connection, resource: Resource, value: JsonValue, sources: ReadonlyMap<string, readonly string[]>): Promise<void> {
  const paper = resource.paperId ?? '';
  for (const [key, fieldValue] of fields({some: value})) {
    const [collection, identity] = resource.kind === 'portrait' ? ['claims', 'id'] : ['fields', 'field'], position = (array(field(value, collection!)) ?? []).findIndex(value => field(value, identity!) === key), basePath = `$.${collection}[${position < 0 ? 0 : position}]`;
    let evidence: AiEvidenceItem[] = [];
    for (const source of sources.get(key) ?? []) {try {evidence.push(...(await evidenceWith(reading, db, paper, source)).items);} catch (cause) {throw (cause as Failure<string>).mapError(message => ({path: basePath, code: 'invalid_evidence', message} satisfies ValidationIssue));}}
    if (evidence.length === 0 && (sources.get(key)?.length ?? 0) === 0) {try {evidence = [...(await evidenceWith(reading, db, paper, null)).items];} catch (cause) {throw (cause as Failure<string>).mapError(message => ({path: basePath, code: 'invalid_evidence', message} satisfies ValidationIssue));}}
    const statements = array(field(fieldValue, 'statements')) ?? [structuredClone(fieldValue)];
    for (const [statementIndex, statement] of statements.entries()) {
      const path = resource.kind === 'portrait' ? basePath : `${basePath}.statements[${statementIndex}]`, ids = array(field(statement, 'evidenceItemIds'));
      if (ids !== null) for (const id of ids) if (!evidence.some(item => string(id) !== null && item.citationKey === string(id))) throw Failure.original({path: `${path}.evidenceItemIds`, code: 'invalid_evidence', message: `字段${key}引用了本字段允许范围外的来源${encode(id)}`} satisfies ValidationIssue);
      const quotes = array(get(statement, 'evidenceQuotes') === undefined ? get(statement, 'evidence') : get(statement, 'evidenceQuotes')), quoteKey = get(statement, 'evidenceQuotes') === undefined ? 'evidence' : 'evidenceQuotes';
      for (const [quoteIndex, quote] of (quotes ?? []).entries()) {
        const originals = evidence.filter(item => field(quote, 'evidenceItemId') === item.citationKey).map(item => item.quoteExact);
        try {validateQuote(key, quote, originals);} catch (cause) {throw Failure.original({path: `${path}.${quoteKey}[${quoteIndex}].${originals.length === 0 ? 'evidenceItemId' : 'quote'}`, code: 'invalid_evidence', message: String(cause)} satisfies ValidationIssue);}
      }
    }
  }
}
export function validateQuote(field_: string, quote: JsonValue, originals: readonly string[]): void {
  const fieldName = diagnosticExcerpt(field_, 64), id = diagnosticExcerpt(string(field(quote, 'evidenceItemId')) ?? '<非字符串>', 80);
  if (originals.length === 0) throw `字段${fieldName}的证据 ID ${id} 不在当前字段允许的原文证据范围内；请重新读取已授权来源，使用工具返回的 evidenceItemId，不要根据页码猜测 ID。`;
  const text = string(field(quote, 'quote'));
  if (text === null || !originals.some(original => original.includes(text))) throw `字段${fieldName}的证据 ID ${id} 有效，但 quote 不是该证据 quoteExact 的逐字连续子串。提交引文片段：${diagnosticExcerpt(text ?? '<非字符串>', 200)}；对应原文开头片段（不代表最近匹配）：${diagnosticExcerpt(originals[0]!, 200)}。请读取该 ID 对应的 quoteExact 并直接复制，保留空白、换行、断词和字符；勿改写、拼接或只缩成不能支持判断的单词。`;
}
function diagnosticExcerpt(text: string, limit: number): string {let encoded = ''; try {encoded = encode(text);} catch { /* Original serde_json::to_string(...).unwrap_or_default(). */ } const chars = [...encoded], prefix = chars.slice(0, limit).join(''); return chars.length > limit ? `${prefix}…（已截断，原行 ${[...text].length} 字符）` : prefix;}
