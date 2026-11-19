// Original state_load.rs. Complete primitive statement rows, then fact JSON, then annotation/rule SQL.
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {BootstrapPhaseV1, RawNalStateV1, RawNalStatementV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {NalTermSerde, type NalConcept, type NalStatement} from '@research-assistant/workbench-backend-sdk/nal-state';
import type {NalAnnotation} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import type {ColumnCodec, RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {AcceptedDataResource} from '../data.mts';
import {CaptureError} from './error.mts';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {first} from './capture.mts';
import {Row} from './rows.mts';
export interface NalLoadResources {revision: AcceptedDataResource; concepts: AcceptedDataResource; statements: AcceptedDataResource; annotations: AcceptedDataResource; rules: AcceptedDataResource}
export interface DecodedNalState {raw: RawNalStateV1; statements: NalStatement[]}
export class CompleteNalLoadError<E = unknown> extends Error {
  constructor(readonly kind: 'Read' | 'Capture' | 'Structure', override readonly cause: E | CaptureError | unknown, readonly phase?: BootstrapPhaseV1) {super('complete nal load failed'); this.name = 'CompleteNalLoadError';}
}
export async function loadComplete<E>(resources: NalLoadResources, read: (phase: BootstrapPhaseV1, resource: AcceptedDataResource, policy: RowPolicy, codecs: readonly ColumnCodec[]) => Promise<DataRows>): Promise<DecodedNalState> {
  async function get(phase: BootstrapPhaseV1, resource: AcceptedDataResource, policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {try {return await read(phase, resource, policy, codecs);} catch (cause) {throw new CompleteNalLoadError<E>('Read', cause);}}
  function decode<T>(phase: BootstrapPhaseV1, callback: () => T): T {try {return callback();} catch (cause) {if (!(cause instanceof CaptureError)) throw cause; throw new CompleteNalLoadError('Capture', cause, phase);}}
  const revisionRows = await get('stateRevision', resources.revision, 'firstRequired', ['I64']), revision = decode('stateRevision', () => first(revisionRows).integer());
  const conceptRows = await get('stateConcepts', resources.concepts, 'all', ['String', 'String', 'String', 'I64', 'String']);
  const concepts: NalConcept[] = decode('stateConcepts', () => conceptRows.rows.map(value => {const row = new Row(value); return {id: row.text(), label: row.text(), explanation: row.text(), revision: row.integer(), conceptKind: row.text()};}));
  const statementRows = await get('stateStatements', resources.statements, 'all', ['String', 'String', 'String', 'String']);
  const rawStatements: RawNalStatementV1[] = decode('stateStatements', () => statementRows.rows.map(value => {const row = new Row(value); return {id: row.text(), subjectJson: row.text(), predicateJson: row.text(), origin: row.text()};}));
  let statements: NalStatement[]; try {statements = rawStatements.map(row => ({id: row.id, subject: NalTermSerde.decode(Buffer.from(row.subjectJson)), predicate: NalTermSerde.decode(Buffer.from(row.predicateJson)), origin: row.origin}));} catch (cause) {if (!(cause instanceof SerdeError)) throw cause; throw new CompleteNalLoadError('Structure', cause);}
  const annotationRows = await get('stateAnnotations', resources.annotations, 'all', ['String', 'String', 'String', 'String']);
  const annotations: NalAnnotation[] = decode('stateAnnotations', () => annotationRows.rows.map(value => {const row = new Row(value); return {id: row.text(), targetKind: row.text(), targetId: row.text(), notePageId: row.text()};}));
  const ruleRows = await get('stateRules', resources.rules, 'all', ['String']), relationConceptIds = decode('stateRules', () => ruleRows.rows.map(row => new Row(row).text()));
  return {raw: {revision, concepts, statements: rawStatements, annotations, relationConceptIds}, statements};
}
