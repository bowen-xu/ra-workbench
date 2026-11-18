/** Original tests/provenance.rs candidate/candidate_fixture/adopt helpers; all SQL and payload materialization. */
import {database, paper, reading, draft, decision, structured as s, hbsSources as h, sql, json, parse, object, array, at, type Connection, type JsonValue} from './remaining-original-fixture.mts';
import {importedTemplate} from '../../../src/structured-resources/legacy.mts';
export async function candidateFixture(db: Connection, id: string, quote: string, field: string, custom: JsonValue | null = null): Promise<void> {
  const sha = 'a'.repeat(64); await db.run(sql('provenance', 11), [id, sha]); await db.run(sql('provenance', 12), [id, sha, quote]); await db.run(sql('provenance', 13), [id, sha]); await db.run(sql('provenance', 14), [id, sha, quote]);
  const value = parse(reading('占位内容。')), entries = array(object(value).fields);
  for (let index = 0; index < entries.length; index++) {const entry = entries[index]!; entries[index] = at(entry, 'field') === field ? {field, status: 'filled', statements: [{id: 'statement', text: quote, epistemicRole: 'source_paraphrase', evidenceItemIds: ['P1-T1'], evidenceQuotes: [{evidenceItemId: 'P1-T1', quote}]}]} : {field: at(entry, 'field'), status: 'not_found', statements: []};}
  const body = custom ?? value, raw = json(body), digest = s.hash(raw); await db.run(sql('provenance', 15), [id, digest, at(body, 'kind')]); await db.run(sql('provenance', 16), [id, raw, digest]);
}
export function candidate(db: Connection, id: string, quote: string, field: string): Promise<void> {return candidateFixture(db, id, quote, field);}
export async function adopt(db: Connection, resource: s.Resource, fields: string[], request: string): Promise<s.Resource> {
  const template = await importedTemplate(db, request, request, fields.map(id => ({id, title: id, question: id})));
  return h.adopt(db, {paperId: 'paper', templateId: template.id, templateRevision: template.revision, expectedRevision: resource.revision, confirmed: true, requestId: request});
}
