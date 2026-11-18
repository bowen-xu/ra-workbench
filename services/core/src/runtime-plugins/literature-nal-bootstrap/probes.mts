// Original probes.rs. Recapture R0 in the same short R1 transaction before derived probes.
import {isDeepStrictEqual as equal} from 'node:util';
import type {DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {SourceProbe, BootstrapSourceV1, BootstrapProbeFactsV1, BootstrapProbePreparationV1, BootstrapIdentitiesV1, BootstrapPhaseV1, ConceptIntentV1, TermLookupFactV1, ConceptIdentitySlotsV1, ExistingGenerationV1, ConceptSemanticFactV1, TermLookupKeyV1, ConceptCallKeyV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {Connection} from '../../storage/connection.mts';
import type {AcceptedDataResource} from '../data.mts';
import {Context, PreparedBootstrapSource, first, probe, skipped} from './capture.mts';
import {CaptureError} from './error.mts';
import {TERM_CODECS, decodeTerm} from './metadata.mts';
import type {ReadSet} from './readset.mts';
import type {BootstrapResources} from './resources.mts';
import {Row} from './rows.mts';
export class PreparedBootstrapFacts {
  constructor(readonly source: BootstrapSourceV1, readonly facts: BootstrapProbeFactsV1, readonly reads: ReadSet) {}
  recheckIn(db: Connection) {return this.reads.recheckIn(db);}
  requirePhaseIn(db: Connection, phase: BootstrapPhaseV1) {return this.reads.requirePhaseIn(db, phase);}
  requireProbeIn(db: Connection, phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[]) {return this.reads.requireProbeIn(db, phase, resource, arguments_);}
  checkSourceRows(phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[], actual: DataRows) {return this.reads.checkSourceRows(phase, resource, arguments_, actual);}
}
export async function captureProbesIn(resources: BootstrapResources, db: Connection, previous: PreparedBootstrapSource, preparation: BootstrapProbePreparationV1, identities: BootstrapIdentitiesV1): Promise<PreparedBootstrapFacts> {
  const coherent = await resources.captureSource(db); previous.sameCapture(coherent); validateBindings(coherent.source, preparation, identities); const c = new Context(db, coherent.reads), terms: TermLookupFactV1[] = [];
  for (const key of preparation.termKeys) {
    let result: SourceProbe<TermLookupFactV1['result'] extends SourceProbe<infer T> ? T : never>, failurePhase: BootstrapPhaseV1 | null = null, id: string | null;
    try {id = await c.read('termLookup', resources.term_lookup, [text(key.normalizedText), text(key.language)], 'firstOptional', ['String'], rows => rows.rows[0] === undefined ? null : new Row(rows.rows[0]).text());}
    catch (cause) {if (!(cause instanceof CaptureError)) throw cause; result = {state: 'deferred'}; failurePhase = 'termLookup'; terms.push({key, result, failurePhase}); continue;}
    if (id !== null) {try {result = {state: 'available', value: await c.read('termReadback', resources.term_read, [text(id)], 'firstOptional', TERM_CODECS, decodeTerm)};} catch (cause) {if (!(cause instanceof CaptureError)) throw cause; result = {state: 'deferred'}; failurePhase = 'termReadback';}}
    else result = {state: 'available', value: null}; terms.push({key, result, failurePhase});
  }
  let generation: SourceProbe<ExistingGenerationV1 | null>, nextGeneration: SourceProbe<bigint>;
  if (preparation.semanticSpace.state === 'available' && preparation.semanticSpace.value !== null) {
    const space = preparation.semanticSpace.value, args = [text(space.id), text(preparation.semanticNamespace)]; generation = await probe(() => c.read('activeGeneration', resources.generation_active, args, 'firstOptional', ['String', 'I64'], rows => {const value = rows.rows[0]; if (value === undefined) return null; const row = new Row(value); return {id: row.text(), embeddingSpaceId: space.id, generation: row.integer()};}));
    nextGeneration = generation.state === 'available' && generation.value === null ? await probe(() => c.read('nextGeneration', resources.generation_next, args, 'firstRequired', ['I64'], rows => first(rows).integer())) : skipped();
  } else {generation = skipped(); nextGeneration = skipped();}
  const concepts: ConceptSemanticFactV1[] = [];
  for (let i = 0; i < preparation.concepts.length; i++) {const intent = preparation.concepts[i]!, slots = identities.concepts[i]!, lang = language(intent, terms);
    const representation = lang === null ? skipped<string | null>() : await probe(() => c.read('representationLookup', resources.representation_lookup, [text(slots.conceptId), {kind: 'integer', value: 1n}, text(lang), text(preparation.representationRenderVersion)], 'firstOptional', ['String'], rows => rows.rows[0] === undefined ? null : new Row(rows.rows[0]).text()));
    const queueJob = await captureJob(resources, c, preparation, identities, slots, generation, nextGeneration, representation); concepts.push({key: intent.key, representation, queueJob});
  }
  return new PreparedBootstrapFacts(coherent.source, {terms, generation, nextGeneration, concepts}, coherent.reads);
}
function text(value: string): DataValue {return {kind: 'text', value};}
function language(intent: ConceptIntentV1, facts: readonly TermLookupFactV1[]): string | null {
  if (intent.term.kind !== 'prepared') return null; const {normalizedText, language} = intent.term, fact = facts.find(fact => equal(fact.key, {normalizedText, language})); if (fact === undefined) throw new CaptureError('shape', 'term-fact-binding'); if (fact.result.state !== 'available') return null; return fact.result.value?.language ?? language;
}
async function captureJob(resources: BootstrapResources, c: Context, preparation: BootstrapProbePreparationV1, identities: BootstrapIdentitiesV1, slots: ConceptIdentitySlotsV1, generation: SourceProbe<ExistingGenerationV1 | null>, next: SourceProbe<bigint>, representation: SourceProbe<string | null>): Promise<SourceProbe<string | null>> {
  if (preparation.semanticSpace.state !== 'available' || preparation.semanticSpace.value === null) return skipped(); const space = preparation.semanticSpace.value; let generationId: string;
  if (generation.state === 'available' && generation.value !== null) generationId = generation.value.id;
  else if (generation.state === 'available' && generation.value === null && next.state === 'available') {if (identities.generationId === null) throw new CaptureError('shape', 'generation-slot-binding'); generationId = identities.generationId;} else return skipped();
  let representationId: string; if (representation.state === 'available') representationId = representation.value ?? slots.representationId; else return skipped();
  return probe(() => c.read('queueLookup', resources.embedding_job_lookup, [text(representationId), text(space.id), text(generationId)], 'firstOptional', ['String'], rows => rows.rows[0] === undefined ? null : new Row(rows.rows[0]).text()));
}
function validateBindings(source: BootstrapSourceV1, preparation: BootstrapProbePreparationV1, identities: BootstrapIdentitiesV1): void {
  if (preparation.concepts.length !== identities.concepts.length || preparation.statementCount !== BigInt(identities.statementIds.length)) throw new CaptureError('shape', 'identity-slot-count');
  const seen: ConceptCallKeyV1[] = [], termKeys: TermLookupKeyV1[] = [];
  for (let i = 0; i < preparation.concepts.length; i++) {const concept = preparation.concepts[i]!, slots = identities.concepts[i]!; if (!equal(concept.key, slots.key) || seen.some(key => equal(key, concept.key))) throw new CaptureError('shape', 'concept-slot-binding'); seen.push(concept.key);
    if (concept.key.kind === 'collection' && !(source.collections.state === 'available' && source.collections.value.some(row => row.id === concept.key.sourceId))) throw new CaptureError('shape', 'collection-source-binding');
    if (concept.key.kind === 'typePredicate' && !(source.relationTypes.state === 'available' && source.relationTypes.value.some(row => row.id === concept.key.sourceId))) throw new CaptureError('shape', 'relation-type-source-binding');
    if (concept.term.kind === 'prepared') {const key = {normalizedText: concept.term.normalizedText, language: concept.term.language}; if (!termKeys.some(value => equal(value, key))) termKeys.push(key);}
  }
  if (!equal(termKeys, preparation.termKeys)) throw new CaptureError('shape', 'term-probe-binding');
}
