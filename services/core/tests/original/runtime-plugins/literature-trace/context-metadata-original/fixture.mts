import {type MutableDto} from '../../../serde-value.mts';
import {sqlInteger} from '../../../sqlite-values.mts';
import {must} from '../../../agent/model-contracts-original/fixture.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Complete original context_metadata/tests/fixture.rs. Only the original finite host replies are synthetic. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parse as parseUuid} from 'uuid';
import {setTimeout as sleep} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolExecutor, ToolOutput} from '@research-assistant/agent-core/runner';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {ContextMetadataInputV1Serde} from '@research-assistant/workbench-backend-sdk/context-metadata';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {LiteratureTraceService} from '../../../../../src/runtime-plugins/literature-trace/service.mts';
import type {RuntimePluginCatalog} from '../../../../../src/runtime-plugins/index.mts';
import {ContextMetadataResources} from '../../../../../src/runtime-plugins/context-metadata.mts';
import {OwnedSubmissionTools} from '../../../../../src/agent/source-tools.mts';
import * as resourceGrants from '../../../../../src/agent/context-session/resource-grants.mts';
import type {Resource} from '../../../../../src/agent/context-session/sources.mts';
import {registration} from '../../../../../src/agent/context-session/resource-tools.mts';
import {literatureFixture, TempDir, readManifest, array} from '../../native/package-original-fixture.mts';
import {closeFixtureDatabase} from '../../../database-fixture-owner.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {timeout} from '../service-original-fixture.mts';
import {tasks} from '../service-nal-lifecycle-original-fixture.mts';
import * as data from './data.mts';
import {HOST, SQL} from './resources.mts';
export {data, tasks, timeout, TempDir};
export const WAIT = 10000;
export class Fixture {
  private constructor(readonly package_: TempDir, readonly _data: TempDir, readonly _control: TempDir, public store: data.AppStore, private projection: data.OpenedStore['projection'], public service: LiteratureTraceService, public key: string, public record: SubmissionRecord, readonly note: string, readonly portrait: string, readonly log: string, readonly releaseFile: string) {}
  static create(t: TestContext) {return this.forPaper(t, 'paper');}
  static async forPaper(t: TestContext, paper: string): Promise<Fixture> {
    const control = await TempDir.create(t), log = path.join(control.path, 'calls.log'), releaseFile = path.join(control.path, 'release'), {root: package_, catalog} = await literatureFixture(t, Buffer.from('#!/bin/sh\nexit 42\n'));
    const directory = path.join(package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(must(manifest.provides)).push({id: 'literature.context-metadata', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    for (const name of ['header', 'creators', 'identifiers']) {const file = `context-metadata-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));}
    const key = must((await catalog.discover()).packages[0]).packageKey, service = new LiteratureTraceService(catalog), directory_ = await TempDir.create(t), opened = await data.open(directory_.path), store = opened.store, [note, portrait] = await data.seed(store, paper), record = await data.submission(store, [{kind: 'paperMetadata', resourceId: paper}]);
    const fixture = new Fixture(package_, directory_, control, store, opened.projection, service, key, record, note, portrait, log, releaseFile);
    t.after(async () => {
      try {await fixture.service.shutdown();} catch {}
      try {await closeFixtureDatabase(fixture.store.sharedAgentConnection());} catch {}
      fixture.projection.close();
      try {await fixture.service.catalog[Symbol.asyncDispose]();} catch {}
    });
    return fixture;
  }
  async mixed(noteFirst: boolean): Promise<void> {
    parseUuid(this.note); const note: Resource = {kind: 'note', resourceId: this.note}, metadata: Resource = {kind: 'paperMetadata', resourceId: 'paper'}, portrait: Resource = {kind: 'paperPortrait', resourceId: 'paper'};
    this.record = await data.submission(this.store, noteFirst ? [note, metadata, portrait] : [metadata, note, portrait]);
  }
  async budgetNotes(): Promise<void> {const second = await data.budgetNotes(this.store, this.note); parseUuid(this.note); parseUuid(second); this.record = await data.submission(this.store, [{kind: 'note', resourceId: this.note}, {kind: 'note', resourceId: second}, {kind: 'paperMetadata', resourceId: 'paper'}, {kind: 'paperPortrait', resourceId: 'paper'}]);}
  async response(): Promise<MutableDto<Extract<CatalogOutput, {kind: 'contextMetadata'}>>> {
    const selected = must((await this.service.catalog.discover()).packages[0]), resources = await ContextMetadataResources.load(this.service.catalog, selected), captured = await data.withDb(this.store, db => resources.capture(db, 'paper')); assert.equal(captured.input.paperId, 'paper');
    const base = captured.input.base; assert.ok(base !== null && typeof base === 'object' && !Array.isArray(base)); const body = {...base, creators: captured.input.creators, identifiers: captured.input.identifiers}, bodyJson = Buffer.from(encodeJsonValue(body)).toString();
    return {kind: 'contextMetadata', outcome: {input: {cborBase64: encodePayload(captured.input, ContextMetadataInputV1Serde)}, decision: {status: 'projected', bodyJson}}};
  }
  async configure(outputs: readonly CatalogOutput[], gate: number | null, fail: boolean): Promise<void> {
    const slot = this.service.hostMutex.tryAcquire(); assert.ok(slot); try {assert.equal(this.service.host, null);} finally {slot.release();}
    const cases = outputs.map((output, index) => {const value = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(value.includes("'"), false); return `${index}) printf '%s' '${value}' > "$result";;`;}).join('\n');
    const pause = gate === null ? '' : `if [ "$number" = ${gate} ]; then while [ ! -f '${this.releaseFile}' ]; do /bin/sleep 0.01; done; fi`, host = HOST.replaceAll('__LOG__', this.log).replace('__GATE__', pause).replace('__TRANSPORT__', fail ? 'exit 42' : ':').replace('__OUTPUTS__', cases);
    await fs.writeFile(path.join(this.package_.path, 'writing/host'), host); await this.bind();
  }
  async bind(): Promise<void> {this.key = must((await this.service.catalog.discover()).packages[0]).packageKey; this.store = this.store.clone().withNativeNoteTrace({service: this.service, packageKey: this.key});}
  replaceStore(opened: data.OpenedStore): void {
    const previous = this.projection;
    this.store = opened.store;
    this.projection = opened.projection;
    previous.close();
  }
  async bindActualPackage(catalog: RuntimePluginCatalog, key: string): Promise<void> {
    const previous = this.service.catalog;
    const slot = this.service.hostMutex.tryAcquire(); assert.ok(slot); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.store.paperMetadataSource(), null);
    if (previous !== catalog) await previous[Symbol.asyncDispose]();
    this.service = new LiteratureTraceService(catalog); this.key = key; this.store = this.store.clone().withNativeNoteTrace({service: this.service, packageKey: this.key});
  }
  async executor(): Promise<ToolExecutor> {const frozen = new OwnedSubmissionTools(structuredClone(this.record)), entry = new OwnedToolRegistration(frozen.definitions(), frozen); return (await registration(this.store.clone(), structuredClone(this.record), entry)).intoParts()[1];}
  async execute(call: ToolCall): Promise<ToolOutput> {return (await this.executor()).authorizeAndExecute(call);}
  async spawn(call: ToolCall) {const executor = await this.executor(); return tasks.spawn(() => executor.authorizeAndExecute(call));}
  metadataRead(): Omit<ToolCall, 'arguments'> & {arguments: Record<string, JsonValue>} {const source = this.record.input.context.find(source => resourceGrants.resource(source)?.kind === 'paperMetadata'); assert.ok(source); return call('research_read_source', {sourceId: source.sourceId});}
  search(): Omit<ToolCall, 'arguments'> & {arguments: Record<string, JsonValue>} {return call('research_search_sources', {query: 'Ω'});}
  changeNote(body: string) {const content = Buffer.from(encodeJsonValue({kind: 'inline', items: [{type: 'text', text: body, styles: []}]})).toString(); return data.withDb(this.store, db => db.run(SQL.fixture[0]!, [content, body, this.note]));}
  async lifecycle(): Promise<string> {try {return await fs.readFile(this.log, 'utf8');} catch {return '';}}
  async calls(): Promise<number> {return (await this.lifecycle()).split(/\r?\n/).filter(line => line.startsWith('call ')).length;}
  release() {return fs.writeFile(this.releaseFile, new Uint8Array());}
  async entered(index: number): Promise<boolean> {try {await timeout((async () => {for (;;) {if ((await this.lifecycle()).split(/\r?\n/).some(line => line === `call ${index}`)) break; await sleep(5);}})(), WAIT); return true;} catch {return false;}}
  proofs(): Promise<bigint> {return data.withDb(this.store, async db => {const statement = await db.prepare(SQL.fixture[1]!); try {const count = (await readArrayRows(statement, [this.record.conversation_id, this.record.request_id]))[0]![0]; return sqlInteger(count);} finally {await statement.finalize();}});}
}
export function call<T extends JsonValue>(name: string, arguments_: T): Omit<ToolCall, 'arguments'> & {arguments: T} {return {namespace: null, rawArgumentsJson: null, callId: randomUUID(), name, arguments: arguments_};}
