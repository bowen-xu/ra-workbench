import {fixtureLifetime,ownFixtureStore,ownFixtureService} from './save-original-platform-node.mts';
import {must} from '../../agent/model-contracts-original/fixture.mts';
import {typedArrayRows as readArrayRows} from '../../sqlite-values.mts';
/** Full original structured_hbs/tests/fixture.rs; shared original policies remain their existing owner. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {decodeJsonValue, encodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {StructuredValidationInputV1} from '@research-assistant/workbench-backend-sdk/structured-validation';
import {CAPABILITY_ID as REVIEW_CAPABILITY} from '@research-assistant/workbench-backend-sdk/review-selection';
import {CAPABILITY_ID as TEMPLATE_CAPABILITY} from '@research-assistant/workbench-backend-sdk/editable-template';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AppStorePorts, type AppStorePaths} from '../../../../src/storage/ports.mts';
import {appStoreSourcesDefault} from '../../../../src/storage/source-defaults.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import * as resources from '../../../../src/structured-resources.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import * as selection from '../../../../src/runtime-plugins/literature-trace/service/structured-hbs/selection.mts';
import {literatureFixture, TempDir, readManifest, array} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks} from './service-doi-original-fixture.mts';
import {locked, rows} from './service-nal-lifecycle-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import * as testSources from '../../hbs-storage/test-sources.mts';
import {HOST, SQL} from './service-structured-hbs-original-resources.mts';
export {RuntimeEvents, resources, selection, testSources, tasks, locked, rows, timeout, SQL, encodeJsonValue, decodeJsonValue};
export type {JsonValue, CatalogOutput, Connection};
export const json = (value: JsonValue) => Buffer.from(encodeCanonicalJsonValue(value)).toString();
export function portrait(index: number): JsonValue {return {kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: `Synthetic coverage ${index}`, claims: ['genre', 'mode', 'paradigm'].map((dimension, i) => ({id: `claim_${i}`, dimension, label: 'Uncertain', description: 'Original synthetic description.', certainty: 'uncertain', evidence: []})), template: [{id: 'model', title: 'Model', question: 'What model?', claimIds: ['claim_1']}]};}
export function checkpoint(values: readonly JsonValue[]): JsonValue {return {format: 1n, kind: 'structured', content: values[0]!, ancestor: values[1]!, baselineAncestor: values[2]!, observed: {version: 0n, saved: values[3]!, baseline: values[4]!}, reviewAncestor: values[5]!, ordinary: []};}
export function input(value: JsonValue): StructuredValidationInputV1 {return {target: 'portrait', candidateJson: json(value), evidence: []};}
function outputs(values: readonly CatalogOutput[]): string {return values.map((value, index) => {const output = Buffer.from(CatalogOutputSerde.encode(value)).toString(); assert.equal(output.includes("'"), false); return `${index}) printf '%s' '${output}' > "$result";;`;}).join('\n');}
export class Fixture {
  private constructor(readonly logRoot: TempDir, readonly package_: TempDir, readonly data: TempDir, readonly store: AppStore, readonly service: LiteratureTraceService, public id: string, public key: string, readonly log: string) {}
  static async new(t: TestContext, values: readonly JsonValue[], rejected: boolean, events: RuntimeEvents) {
    const lifetime=fixtureLifetime(t);
    // Original finite frames test the real owner/transaction path; no domain policy is recreated here.
    const replies: CatalogOutput[] = values.map(value => ({kind: 'structuredValidation', outcome: rejected ? {status: 'rejected', input: input(value), error: {kind: 'validation', detail: {path: '$.claims[0]', message: 'Original synthetic policy rejection'}}} : {status: 'validated', input: input(value), canonicalJson: json(value)}}));
    const logRoot = lifetime.use(await TempDir.create()), log = path.join(logRoot.path, 'lifecycle.log'), host = HOST.replaceAll('__LOG__', log).replaceAll('__OUTPUTS__', outputs(replies)), {root: package_, catalog} = await literatureFixture(t, Buffer.from(host)), directory = path.join(package_.path, 'writing'), manifest = path.join(directory, 'manifest.json'), value = await readManifest(manifest); array(value.provides).push({id: 'literature.structured-validation', version: 1n}, {id: 'literature.reading-evidence', version: 1n}); await fs.writeFile(manifest, encodeJsonValue(value));
    for (const name of ['snapshot-hash', 'snapshot-rows', 'validation-latest']) {const file = `reading-evidence-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));}
    const key = must((await catalog.discover()).packages[0]).packageKey, data = lifetime.use(await TempDir.create()), store = await ownFixtureStore(lifetime,{dataDirectory: data.path, agentConfigurationDirectory: path.join(data.path, 'configuration')} satisfies AppStorePaths, AppStorePorts.withEvents(events, appStoreSourcesDefault()));
    let id: string; const db = await store.connection(); try {await db.raw.run(SQL['tests/fixture.rs'][0]!); const reading = await selection.select(catalog, key); await resources.importStartupWithEvidence(reading, db.raw, {catalog: null, presentations: [], contexts: []}, null); id = (await resources.findByPaper(db.raw, 'paper', 'portrait'))!.id;} finally {await db.close();}
    return new Fixture(logRoot, package_, data, store, ownFixtureService(lifetime,catalog), id!, key, log);
  }
  read<T>(action: (db: Connection) => Promise<T>) {return withStore(this.store, action);}
  async lifecycle(): Promise<string> {try {return await fs.readFile(this.log, 'utf8');} catch {return '';}}
  async responses(values: readonly CatalogOutput[]): Promise<void> {
    const slot = this.service.hostMutex.tryAcquire(); assert.ok(slot); try {assert.equal(this.service.host, null);} finally {slot.release();} const directory = path.join(this.package_.path, 'writing'); await fs.writeFile(path.join(directory, 'host'), HOST.replaceAll('__LOG__', this.log).replaceAll('__OUTPUTS__', outputs(values)));
    for (const [kind, capability] of [['unreviewedFields', REVIEW_CAPABILITY], ['editableTemplate', TEMPLATE_CAPABILITY]] as const) if (values.some(value => value.kind === kind)) {const file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: capability, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));}
    this.key = must((await this.service.catalog.discover()).packages[0]).packageKey;
  }
}
export async function withStore<T>(store: AppStore, action: (db: Connection) => Promise<T>): Promise<T> {const db = await store.connection(); try {return await action(db.raw);} finally {await db.close();}}
export async function scalar(db: Connection, sql: string, values: readonly unknown[] = []): Promise<unknown> {const statement = await db.prepare(sql); try {return (await readArrayRows(statement, values))[0]![0];} finally {await statement.finalize();}}
export async function hostAbsent(fixture: Fixture): Promise<void> {const slot = await fixture.service.hostMutex.acquire(); try {assert.equal(fixture.service.host, null);} finally {slot.release();}}
export async function calls(fixture: Fixture): Promise<number> {return (await fixture.lifecycle()).split(/\r?\n/).filter(line => line.startsWith('call ')).length;}
