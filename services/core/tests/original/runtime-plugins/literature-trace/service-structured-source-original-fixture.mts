import {sqlText} from '../../sqlite-values.mts';
import {errorWire} from './fixture-values.mts';
import type {MutableDto} from "../../serde-value.mts";
import {copyDto} from "../../serde-value.mts";
import {object as requireJsonObject} from "../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** All original structured_source/tests/fixture.rs helpers; same canonical test policy owner. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import * as context from '@research-assistant/workbench-backend-sdk/paper-context';
import {encodePayload, PaperContextInputV1Serde, type PaperContextInputV1, type PaperContextDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AppStorePorts, type AppStoreSources} from '../../../../src/storage/ports.mts';
import {appStoreSourcesDefault} from '../../../../src/storage/source-defaults.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {authorizedPages, restrictItems} from '../../../../src/ai/structured-sources.mts';
import * as resourceGrants from '../../../../src/agent/context-session/resource-grants.mts';
import {insertIn} from '../../../../src/agent/repository/submissions.mts';
import {PaperContextResources} from '../../../../src/runtime-plugins/literature-context.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {literatureFixture, TempDir, readManifest, array} from '../native/package-original-fixture.mts';
import * as policy from '../../ai/authenticated-original/literature-context-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks} from './service-doi-original-fixture.mts';
import {rows} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {withDb} from './context-metadata-original/data.mts';
import {HOST, SQL} from './service-structured-source-original-resources.mts';
export {tasks, rows, withDb, policy, context, PaperContextResources, AppStore, appStoreSourcesDefault, encodePayload, decodeJsonValue, encodeJsonValue, randomUUID, fs, path, delay, SQL};
export type {Connection, TestContext, JsonValue, CatalogOutput, SubmissionRecord, ToolCall};
export const WAIT = 10000, json = (value: JsonValue) => Buffer.from(encodeJsonValue(value)).toString();
export const timed = <T,>(pending: Promise<T>) => timeout(pending, WAIT);
export interface Prepared {build: MutableDto<CatalogOutput>; project: MutableDto<CatalogOutput>; digest: MutableDto<CatalogOutput>; projection: context.SnapshotProjectionV1;}
export function outcome(input: PaperContextInputV1, decision: PaperContextDecisionV1): MutableDto<CatalogOutput> {return copyDto<CatalogOutput>({kind: 'paperContext', outcome: {input, decision}}, CatalogOutputSerde);}
export class Fixture {
  private constructor(readonly package_: TempDir, readonly data: TempDir, readonly control: TempDir, public store: AppStore, readonly service: LiteratureTraceService, public key: string, public record: SubmissionRecord, readonly call: ToolCall, readonly log: string, readonly releasePath: string) {}
  static new(t: TestContext) {return this.withSources(t, appStoreSourcesDefault());}
  static async withSources(t: TestContext, sources: AppStoreSources): Promise<Fixture> {
    const control = await TempDir.create(t), log = path.join(control.path, 'calls.log'), release = path.join(control.path, 'release'), {root: package_, catalog} = await literatureFixture(t, Buffer.from('#!/bin/sh\nexit 42\n')), directory = path.join(package_.path, 'writing'), manifestFile = path.join(directory, 'manifest.json'), manifest = await readManifest(manifestFile);
    array(manifest.provides).push(...['literature.paper-context', 'literature.paper-context-preview', 'literature.paper-context-prepare', 'literature.reading-evidence', 'literature.paper-retrieval-trace'].map(id => ({id, version: 1n}))); await fs.writeFile(manifestFile, encodeJsonValue(manifest));
    for (const name of ['attachments-paper-exists', 'attachments-all', 'attachments-exact', 'snapshot-load-header', 'snapshot-load-attachments', 'snapshot-load-items', 'snapshot-persist-find-hash', 'snapshot-membership', 'snapshot-item-geometry', 'snapshot-repair-delete-items', 'snapshot-repair-delete-attachments', 'snapshot-repair-delete-header', 'snapshot-persist-insert-header', 'snapshot-persist-insert-attachment', 'snapshot-persist-insert-item', 'preview-header', 'preview-items-budget', 'preview-attachments-budget', 'session-latest', 'session-summary']) {const file = `paper-context-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));}
    for (const name of ['snapshot-hash', 'snapshot-rows']) {const file = `reading-evidence-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));}
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, service = new LiteratureTraceService(catalog), data = await TempDir.create(t), store = await openWithSources(data.path, sources); await seed(store); const record = await submission(store, null), call: ToolCall = {namespace: null, rawArgumentsJson: null, callId: randomUUID(), name: 'research_read_source', arguments: {fileId: 'selected', view: 'structured'}};
    return new Fixture(package_, data, control, store, service, key, record, call, log, release);
  }
  db<T>(action: (db: Connection) => Promise<T>) {return withDb(this.store, action);}
  async buildInput(): Promise<context.PaperContextBuildInputV1> {const package_ = (await this.service.catalog.discover()).packages[0], resources = await PaperContextResources.load(this.service.catalog, requireFixtureValue(package_)); return this.db(async db => (await resources.captureBuild(db, 'paper', ['selected'])).input);}
  async buildOnly() {return (await buildResponse(await this.buildInput()))[0];}
  async prepared(): Promise<Prepared> {
    const [built, prepared] = await buildResponse(await this.buildInput()), pages = authorizedPages([['selected', 0]]); prepared.contextItems = copyDto(restrictItems(prepared.contextItems, pages));
    const input: context.SnapshotProjectionInputV1 = {paperId: 'paper', attachmentStatuses: prepared.attachmentStatuses, contextItems: prepared.contextItems, imageHashes: {}}, projection = await policy.project(input), projected = outcome({operation: 'project', cborBase64: encodePayload(input, context.SnapshotProjectionInputV1Serde)}, {status: 'projected', projectionCborBase64: encodePayload(projection, context.SnapshotProjectionV1Serde)});
    const digestInput: context.SnapshotDigestInputV1 = {paperId: 'paper', contextSchemaVersion: projection.contextSchemaVersion, attachments: structuredClone(projection.attachments), items: structuredClone(projection.items)}, digest = await policy.digest(digestInput);
    return {build: built, project: projected, digest: outcome({operation: 'digest', cborBase64: encodePayload(digestInput, context.SnapshotDigestInputV1Serde)}, {status: 'digested', contextHash: digest}), projection};
  }
  async configure(outputs: readonly CatalogOutput[], gate: number | null, transportFailure: boolean): Promise<void> {
    const slot = this.service.hostMutex.tryAcquire(); assert.ok(slot); try {assert.equal(this.service.host, null);} finally {slot.release();}
    const cases = outputs.map((output, index) => {const value = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(value.includes("'"), false); return `${index}) printf '%s' '${value}' > "$result";;`;}).join('\n'), wait = gate === null ? '' : `if [ "$number" = ${gate} ]; then while [ ! -f '${this.releasePath}' ]; do /bin/sleep 0.01; done; fi`;
    await fs.writeFile(path.join(this.package_.path, 'writing/host'), HOST.replaceAll('__LOG__', this.log).replaceAll('__GATE__', wait).replaceAll('__TRANSPORT__', transportFailure ? 'exit 42' : ':').replaceAll('__OUTPUTS__', cases)); this.key = requireFixtureValue((await this.service.catalog.discover()).packages[0]).packageKey; this.store = this.store.clone().withNativeNoteTrace({service: this.service, packageKey: this.key});
  }
  read() {return this.service.readStructuredSource(this.store.clone(), this.key, structuredClone(this.record), structuredClone(this.call));}
  spawn() {const service = this.service, store = this.store.clone(), key = this.key, record = structuredClone(this.record), call = structuredClone(this.call); return tasks.spawn(() => service.readStructuredSource(store, key, record, call));}
  release() {return fs.writeFile(this.releasePath, Buffer.alloc(0));}
  async lifecycle(): Promise<string> {try {return await fs.readFile(this.log, 'utf8');} catch {return '';}}
  async entered(index: number): Promise<boolean> {try {await timed((async () => {for (;;) {if ((await this.lifecycle()).split(/\r?\n/).some(line => line === `call ${index}`)) break; await delay(5);}})()); return true;} catch {return false;}}
  counts() {return this.db(counts);}
  async proof(): Promise<JsonValue> {return this.db(async db => {const raw = await scalar(db, SQL['tests/fixture.rs'][0]!, [this.record.conversation_id, this.record.request_id]); assert.equal(typeof raw, 'string'); return decodeJsonValue(Buffer.from(sqlText(raw)));});}
  rawParse(value: string) {return this.db(db => db.run(SQL['tests/fixture.rs'][1]!, [value]));}
  async snapshotSubmission(snapshot: string): Promise<void> {this.record = await submission(this.store, snapshot);}
}
export async function buildResponse(build: context.PaperContextBuildInputV1): Promise<readonly [MutableDto<CatalogOutput>, MutableDto<context.PreparedPaperContextV1>]> {const prepared = copyDto(await policy.build(build)); return [outcome({operation: 'build', cborBase64: encodePayload(build, context.PaperContextBuildInputV1Serde)}, {status: 'built', preparedCborBase64: encodePayload(prepared, context.PreparedPaperContextV1Serde)}), prepared];}
export function open(directory: string) {return openWithSources(directory, appStoreSourcesDefault());}
export function openWithSources(directory: string, sources: AppStoreSources): Promise<AppStore> {return AppStore.openWithPaths({dataDirectory: directory, agentConfigurationDirectory: path.join(directory, 'configuration')}, AppStorePorts.withEvents(new RuntimeEvents(() => {}), sources));}
export async function counts(db: Connection): Promise<readonly [bigint, bigint]> {return [await scalar(db, SQL['tests/fixture.rs'][2]!) as bigint, await scalar(db, SQL['tests/fixture.rs'][3]!) as bigint];}
export async function scalar(db: Connection, sql: string, args: readonly unknown[] = []) {const statement = await db.prepare(sql); try {return (await readArrayRows(statement, args))[0]![0];} finally {await statement.finalize();}}
export function submission(store: AppStore, snapshot: string | null): Promise<SubmissionRecord> {return withDb(store, async db => {const id = randomUUID(); await db.run(SQL['tests/fixture.rs'][4]!, [id]); await db.exec('BEGIN'); try {
  const grants = copyDto(await resourceGrants.grants(db, [{kind: 'paper', resourceId: 'paper', attachmentId: 'selected', pageIndex: 0}], null)); if (snapshot !== null) {const anchor = decodeJsonValue(Buffer.from(grants[0]!.anchor!)); requireJsonObject(anchor).sourceSnapshotId = snapshot; grants[0]!.anchor = json(anchor);}
  const input: SubmissionInput = {remoteCompactionV2: null, text: 'Read only granted PDF page', userInput: [], skillInstructions: [], model: {providerId: 'fixture-generation', modelId: 'fixture-v1', revision: null}, reasoningEffort: null, serviceTier: null, context: grants, instructions: [], instructionConfigs: [], skills: []}, record = await insertIn(db, id, randomUUID(), input); await db.exec('COMMIT'); return record;
  } catch (cause) {await db.exec('ROLLBACK'); throw cause;}});}
export function seed(store: AppStore): Promise<void> {return withDb(store, async db => {await db.run(SQL['tests/fixture.rs'][5]!); for (const [file, hash, text] of [['selected', 'a'.repeat(64), 'Authorized source'], ['unselected', 'b'.repeat(64), 'Unshared secret']] as const) {await db.run(SQL['tests/fixture.rs'][6]!, [hash, `${file}.pdf`]); await db.run(SQL['tests/fixture.rs'][7]!, [file, hash, `${file}.pdf`]); const raw = {pages: {'1': {page_no: 1n, size: {width: 200, height: 400}}, '2': {page_no: 2n, size: {width: 200, height: 400}}}, texts: [{self_ref: '#/texts/0', text, prov: [{page_no: 1n, bbox: {l: 20, t: 40, r: 120, b: 80}}]}, {self_ref: '#/texts/1', text: 'Ungranted page', prov: [{page_no: 2n, bbox: {l: 20, t: 40, r: 120, b: 80}}]}]}; await db.run(SQL['tests/fixture.rs'][8]!, [`parse-${file}`, file, hash, json(raw)]);}});}
export async function callCount(f: Fixture): Promise<number> {return (await f.lifecycle()).split(/\r?\n/).filter(line => line.startsWith('call ')).length;}
export async function hostAbsent(f: Fixture): Promise<void> {const slot = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {slot.release();}}
export async function awaitOwner(f: Fixture): Promise<void> {await timed((async () => {for (;;) {const guard = f.service.doiOperations.tryWrite(); if (guard !== null) {guard.release(); break;} await delay(5);}})());}
export async function errorOf<T>(pending: Promise<T>): Promise<unknown> {try {await pending;} catch (cause) {return cause;} return assert.fail('original expected error');}
export const wire = errorWire;
