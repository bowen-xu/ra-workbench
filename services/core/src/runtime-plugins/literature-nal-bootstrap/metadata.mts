// Original nal_bootstrap/metadata.rs. Readbacks retain database revision and timestamps.
import type {KnowledgeTerm, KnowledgeConcept} from '@research-assistant/workbench-backend-sdk/knowledge-snapshot';
import type {ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {Connection} from '../../storage/connection.mts';
import type {BootstrapResources} from './resources.mts';
import {CaptureError} from './error.mts';
import {Row, read} from './rows.mts';
export const TERM_CODECS: readonly ColumnCodec[] = ['String', 'String', 'String', 'String', 'String', 'I64', 'String', 'String'];
export function decodeTerm(rows: DataRows): KnowledgeTerm {const value = rows.rows[0]; if (value === undefined) throw new CaptureError('shape', 'missing-term'); const row = new Row(value); return {id: row.text(), text: row.text(), normalizedText: row.text(), language: row.text(), provenanceKind: row.text(), revision: row.integer(), createdAt: row.text(), updatedAt: row.text()};}
export async function readTermIn(resources: BootstrapResources, db: Connection, id: string): Promise<KnowledgeTerm> {return decodeTerm(await read(db, resources.term_read, [{kind: 'text', value: id}], 'firstOptional', TERM_CODECS));}
export function readConceptIn(resources: BootstrapResources, db: Connection, id: string): Promise<KnowledgeConcept> {return readConceptWith(resources, db, id, mappings => {const value = mappings.find(([, relation]) => relation === 'preferred'); if (value === undefined) throw new CaptureError('shape', 'missing-preferred-term'); return value[0];});}
export async function readConceptWith(resources: BootstrapResources, db: Connection, id: string, preferred: (mappings: readonly (readonly [string, string])[]) => string | Promise<string>): Promise<KnowledgeConcept> {
  const mainRows = await read(db, resources.concept_main, [{kind: 'text', value: id}], 'firstOptional', ['String', 'String', 'String', 'String', 'String', 'String', 'String', 'I64', 'I64', 'I64', 'String', 'String']); const value = mainRows.rows[0]; if (value === undefined) throw new CaptureError('shape', 'missing-concept'); const main = new Row(value);
  const termRows = await read(db, resources.concept_terms, [{kind: 'text', value: id}], 'all', ['String', 'String']), mappings = termRows.rows.map(row => {const r = new Row(row); return [r.text(), r.text()] as const;});
  const preferredId = await preferred(mappings), terms: KnowledgeTerm[] = []; for (const [termId] of mappings) terms.push(await readTermIn(resources, db, termId)); const preferredTerm = await readTermIn(resources, db, preferredId);
  return {id, preferredTerm, terms, label: main.text(), explanation: main.text(), disambiguation: main.text(), domain: main.text(), tradition: main.text(), period: main.text(), provenanceKind: main.text(), revision: main.integer(), definitionCount: main.integer(), sourceCount: main.integer(), createdAt: main.text(), updatedAt: main.text()};
}
