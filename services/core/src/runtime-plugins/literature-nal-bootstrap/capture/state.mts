// Original capture/state.rs. Fact JSON intentionally stays raw until the original load point.
import type {RawNalStateV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {BootstrapResources} from '../resources.mts';
import {Context, first, texts} from '../capture.mts';
import {Row} from '../rows.mts';
export async function capture(resources: BootstrapResources, c: Context): Promise<RawNalStateV1> {
  const revision = await c.read('stateRevision', resources.state_revision, [], 'firstRequired', ['I64'], rows => first(rows).integer());
  const concepts = await c.read('stateConcepts', resources.state_concepts, [], 'all', ['String', 'String', 'String', 'I64', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), label: r.text(), explanation: r.text(), revision: r.integer(), conceptKind: r.text()};}));
  const statements = await c.read('stateStatements', resources.state_statements, [], 'all', ['String', 'String', 'String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), subjectJson: r.text(), predicateJson: r.text(), origin: r.text()};}));
  const annotations = await c.read('stateAnnotations', resources.state_annotations, [], 'all', ['String', 'String', 'String', 'String'], rows => rows.rows.map(row => {const r = new Row(row); return {id: r.text(), targetKind: r.text(), targetId: r.text(), notePageId: r.text()};}));
  const relationConceptIds = await c.read('stateRules', resources.state_rules, [], 'all', ['String'], texts);
  return {revision, concepts, statements, annotations, relationConceptIds};
}
