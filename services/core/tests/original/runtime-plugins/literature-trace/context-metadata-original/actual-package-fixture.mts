import {closeFixtureDatabase} from '../../../database-fixture-owner.mts';
import {isFixtureJson} from '../fixture-values.mts';
import {CandidateValidationErrorSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {BoundaryFailure} from '../../../../../src/hbs-storage/boundary.mts';
import {object as requireJsonObject} from "../../../serde-value.mts";
/** Complete original actual_package.rs helper bodies. Only explicit already-built controlled artifacts are selected. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {candidatePayloadKind} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {PaperTemplateRef, AiOverviewProfileContext} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {RuntimePluginCatalog} from '../../../../../src/runtime-plugins/index.mts';
import {acceptContextMetadata} from '../../../../../src/runtime-plugins/native/package.mts';
import {PaperContextResources} from '../../../../../src/runtime-plugins/literature-context.mts';
import {ContextMetadataResources} from '../../../../../src/runtime-plugins/context-metadata.mts';
import type {Connection} from '../../../../../src/storage/connection.mts';
import {AiError} from '../../../../../src/ai/error.mts';
import {PreparedPaperContext} from '../../../../../src/ai/paper-reading-contracts.mts';
import type {AiEvidenceBundle} from '../../../../../src/ai/candidate-contracts.mts';
import {CandidateValidationFacts, type PreparedCandidate} from '../../../../../src/ai/generation-policy.mts';
import {TemplateFacts} from '../../../../../src/ai/template-facts.mts';
import type {JsonCredentialStore} from '../../../../../src/ai/index.mts';
import type {AiTaskSpecDraft, AiTaskPreview} from '../../../../../src/ai/generation-support.mts';
import {previewForTest} from './overview-preview-original.mts';
import * as resourceGrants from '../../../../../src/agent/context-session/resource-grants.mts';
import {AppStore} from '../../../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../../../src/storage/ports.mts';
import {appStoreSourcesDefault} from '../../../../../src/storage/source-defaults.mts';
import {RuntimeEvents} from '../../../../../src/runtime-events.mts';
import {Fixture} from './fixture.mts';
import {withDb} from './data.mts';
import {tasks} from '../service-nal-lifecycle-original-fixture.mts';
import * as protocol from './protocol.mts';
export const ROOT_ENV = 'RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_ROOT', KEY_ENV = 'RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_KEY';
const descendant = (selected: string, root: string): boolean => {const relative = path.relative(root, selected); return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);};
export async function actualPackage(): Promise<readonly [RuntimePluginCatalog, string]> {
  // The migrated Workbench owns its .tmp, preserving the owner's independent subproject boundary.
  const repository = await fs.realpath(fileURLToPath(new URL('../../../../../../../', import.meta.url))), temporary = await fs.realpath(path.join(repository, '.tmp'));
  const suppliedRoot = process.env[ROOT_ENV], suppliedKey = process.env[KEY_ENV]; let selected: string, requestedKey: string | null, selectedPackage: string | null;
  if (suppliedRoot !== undefined && suppliedKey !== undefined) {selected = suppliedRoot; requestedKey = suppliedKey; selectedPackage = null;}
  else if (suppliedRoot === undefined && suppliedKey === undefined) {const candidate = process.env.RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE; assert.ok(candidate, 'select explicit context root/key or a literature test package'); assert.equal((await fs.lstat(candidate)).isDirectory(), true); const real = await fs.realpath(candidate); assert.ok(descendant(real, temporary)); selected = path.dirname(real); requestedKey = null; selectedPackage = real;}
  else assert.fail('context metadata package root and key must be provided together');
  assert.equal((await fs.lstat(selected)).isDirectory(), true, 'package root must be a real directory'); const root = await fs.realpath(selected); assert.ok(descendant(root, temporary), 'only an explicit repository .tmp descendant is accepted');
  const catalog = new RuntimePluginCatalog(root).withNativeWritingPreview(true), listing = await catalog.discover(); let key: string;
  if (requestedKey !== null) key = requestedKey;
  else {assert.ok(selectedPackage); const snapshots = await catalog.shared.snapshots.run(async values => new Map(values)); const found = listing.packages.find(item => snapshots.get(item.packageKey)?.realDirectory === selectedPackage); assert.ok(found, 'exact selected package directory must be present'); key = found.packageKey;}
  assert.ok(/^[0-9a-f]{64}$/.test(key)); const selected_ = listing.packages.find(item => item.packageKey === key); assert.ok(selected_, 'exact requested package must be present'); assert.equal(requireJsonObject(selected_.manifest).id, 'literature_library'); const entry = requireJsonObject(requireJsonObject(selected_.manifest).native).entry; assert.ok(typeof entry === 'string'); const bytes = (await catalog.resource(key, entry)).bytes;
  // The migrated independent host is a bundled Node executable script. The
  // old Rust acceptance used a native binary, while the source-transfer shell
  // fixture is explicitly `#!/bin/sh`; accept only the Node host boundary here.
  assert.equal(Buffer.from(bytes).subarray(0, 19).equals(Buffer.from('#!/usr/bin/env node')), true, 'the explicit acceptance requires the compiled Node host, not the shell fixture');
  await acceptContextMetadata(catalog, key); return [catalog, key];
}
export async function preparedContext(db: Connection, paper: string, attachments: readonly string[]): Promise<PreparedPaperContext> {
  const [catalog, key] = await actualPackage(), selected = (await catalog.discover()).packages.find(item => item.packageKey === key); assert.ok(selected, 'exact selected context package'); let resources: PaperContextResources;
  try {resources = await PaperContextResources.load(catalog, selected);} catch (cause) {throw new AiError('InvalidInput', String(cause));}
  let captured; try {captured = await resources.captureBuild(db, paper, attachments);} catch (cause) {assert.ok(cause instanceof BoundaryFailure);throw new AiError('InvalidInput', String(cause.failure.error));} return PreparedPaperContext.from(await protocol.buildContext(captured.input));
}
export function metadataRecord(record: SubmissionRecord, body: string): SubmissionRecord {const source = record.input.context.find(source => resourceGrants.resource(source)?.kind === 'paperMetadata'); assert.ok(source); return {...structuredClone(record), input: {...structuredClone(record.input), context: [{...structuredClone(source), text: body}]}};}
export function compareRead(actual: Readonly<Record<string, JsonValue>>, expected: Readonly<Record<string, JsonValue>>): void {for (const field of ['text', 'sourceId', 'turnId', 'readViewId', 'contentSliceHash', 'startChar', 'endChar', 'totalChars', 'nextChar']) assert.deepEqual(actual[field], expected[field], `Core source-tool field ${field}`);}
export async function reopenActualFixture(f: Fixture, fenced: boolean): Promise<Fixture> {
  await f.service.shutdown(); let shutdownError: unknown; try {await f.store.sharedAgentConnection().shutdown();} catch (cause) {shutdownError = cause;}
  if (fenced) {assert.notEqual(shutdownError, undefined); assert.ok(String(shutdownError).includes('data_recovery_required'));} else if (shutdownError !== undefined) throw shutdownError;
  await closeFixtureDatabase(f.store.sharedAgentConnection()); f.store = await AppStore.openWithPaths({dataDirectory: f._data.path, agentConfigurationDirectory: path.join(f._data.path, 'configuration')}, AppStorePorts.withEvents(new RuntimeEvents(() => undefined), appStoreSourcesDefault())); const [catalog, key] = await actualPackage(); await f.bindActualPackage(catalog, key); return f;
}
function candidateQuotes(bundle: AiEvidenceBundle) {return bundle.items.map(item => ({citationKey: item.citationKey, quoteExact: item.quoteExact}));}
function encodeCandidate(payload: Parameters<typeof CandidatePayloadSerde.encode>[0]): string {try {return encodePayload(payload, CandidatePayloadSerde);} catch {throw new AiError('TemporaryUnavailable');}}
export async function preparedCandidate(db: Connection, run: string, bundle: AiEvidenceBundle, content: string): Promise<PreparedCandidate> {
  try {const keys = new Set(bundle.items.map(item => item.citationKey)), payload = await protocol.decodeCandidateContent(content, keys), encoded = encodeCandidate(payload), facts = new CandidateValidationFacts(db), [taskKind, suggestionKind] = await facts.runOutput(run);
    await protocol.validateCandidate({kind: 'kindAndQuotes', payloadCborBase64: encoded, taskKind, suggestionKind, evidence: candidateQuotes(bundle)}); await protocol.validateCandidate({kind: 'profile', payloadCborBase64: encoded, profile: await facts.overviewProfile(run)}); const canonicalJson = await protocol.prepared({kind: 'finalize', payloadCborBase64: encoded, matrix: await facts.matrixContext(run)}); return {kind: candidatePayloadKind(payload), canonicalJson};
  } catch (cause) {if (cause instanceof AiError) throw cause; if(!isFixtureJson(cause))throw cause; throw AiError.fromCandidateValidation(CandidateValidationErrorSerde.decode(encodeJsonValue(cause)));}
}
export async function preparedPreview(db: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft): Promise<AiTaskPreview> {const [catalog, key] = await actualPackage(); return previewForTest(db, credentials, draft, catalog, key);}
export async function preparedTemplate(db: Connection, paper: string, reference: PaperTemplateRef): Promise<AiOverviewProfileContext> {
  try {const facts = new TemplateFacts(db); let input;
    if ('templateResourceId' in reference) {const [selectionRevision, binding] = await facts.readingTemplate(paper); await protocol.template({kind: 'resourceBinding', reference: structuredClone(reference), selectionRevision, binding}); input = {kind: 'resourceContent', paperId: paper, reference: structuredClone(reference), selectionRevision, raw: await facts.resourceRevision(reference)} as const;}
    else {await protocol.template({kind: 'legacyAvailability', managedResources: await facts.managedResources()}); await protocol.template({kind: 'legacyIdentity', reference: structuredClone(reference), latest: await facts.latestPortrait(paper, 'paper_portrait_v1')}); input = await facts.legacyContent(paper, reference);}
    const resolved = await protocol.template(input); if (resolved === null) throw new AiError('TemporaryUnavailable'); return resolved;
  } catch (cause) {if (cause instanceof AiError) throw cause; throw AiError.fromAnalysisWorkflow(cause);}
}
/** Original debug + development-data helper; its original test callers retain that profile gate. */
export async function preparedRevision(db: Connection, run: string, id: string, kind: string, bundle: AiEvidenceBundle, value: JsonValue): Promise<PreparedCandidate> {
  try {const keys = new Set(bundle.items.map(item => item.citationKey)), payload = await protocol.decodeCandidateValue(value, keys), encoded = encodeCandidate(payload); await protocol.validateCandidate({kind: 'revisionQuotesAndKind', payloadCborBase64: encoded, candidateKind: kind, evidence: candidateQuotes(bundle)});
    const facts = new CandidateValidationFacts(db); await protocol.validateCandidate({kind: 'profile', payloadCborBase64: encoded, profile: await facts.overviewProfile(run)}); await protocol.validateCandidate({kind: 'revisionMatrix', payloadCborBase64: encoded, matrix: await facts.matrixContext(run)}); const canonicalJson = await protocol.prepared({kind: 'revisionConfirmedFields', payloadCborBase64: encoded, activeFields: await facts.activeConfirmedFields(id)}); return {kind: candidatePayloadKind(payload), canonicalJson};
  } catch (cause) {if (cause instanceof AiError) throw cause; if(!isFixtureJson(cause))throw cause; throw AiError.fromCandidateValidation(CandidateValidationErrorSerde.decode(encodeJsonValue(cause)));}
}
export async function expectedMetadata(db: Connection, paper: string): Promise<string> {const [catalog, key] = await actualPackage(), selected = (await catalog.discover()).packages.find(item => item.packageKey === key); assert.ok(selected); const resources = await ContextMetadataResources.load(catalog, selected), captured = await resources.capture(db, paper); return protocol.metadata(captured.input);}
export {Fixture, withDb};
