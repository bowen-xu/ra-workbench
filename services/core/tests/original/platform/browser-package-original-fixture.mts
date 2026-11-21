import {appStoreSourcesDefault} from '../../../src/storage/source-defaults.mts';
import {object as requireJsonObject} from "../serde-value.mts";
/** Complete original browser_connector/test_support.rs and actual_package_tests.rs fixtures. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {request as httpRequest} from 'node:http';
import {createConnection, createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Shared} from '../../../src/browser-connector/index.mts';
import {ReceiverIdentity, newConnectionToken} from '../../../src/browser-connector/identity.mts';
import {INSTANCE_HEADER, TOKEN_HEADER} from '../../../src/browser-connector/protocol.mts';
import {run} from '../../../src/browser-connector/server.mts';
import {dispatch} from '../../../src/app/browser-capture.mts';
import {AppStore} from '../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../src/storage/ports.mts';
import {RuntimeEvents} from '../../../src/runtime-events.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {RuntimePluginCatalog} from '../../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../../src/runtime-plugins/literature-trace/service.mts';
import type {NoteTraceBinding} from '../../../src/runtime-plugins/literature-trace/binding.mts';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {object, array} from './service-original-fixture.mts';
import {PDF, EXTRA_TEXT} from './browser-package-original-resources.mts';
export {INSTANCE_HEADER, TOKEN_HEADER, PDF, object, array};
export const actualPackage = {skip: 'requires the current independently built literature package'};
export const json = (value: JsonValue) => Buffer.from(encodeCanonicalJsonValue(value)).toString();
/** reqwest's builder is lowered through Node's direct HTTP client, never a synthesized response. */
class Request {
  private readonly headers: Record<string, string> = {}; private bytes: Buffer | undefined;
  constructor(private readonly url: string, private readonly timeout: number) {}
  header(key: string, value: string): this {this.headers[key] = value; return this;}
  json(value: JsonValue): this {this.bytes = Buffer.from(encodeCanonicalJsonValue(value)); this.headers['Content-Type'] = 'application/json'; return this;}
  body(value: string | Uint8Array): this {this.bytes = Buffer.from(value); return this;}
  async send(): Promise<{status: number; json(): JsonValue}> {
    return new Promise((resolve, reject) => {
      const request = httpRequest(this.url, {method: 'POST', headers: {...this.headers, 'Content-Length': String(this.bytes?.length ?? 0)}, signal: AbortSignal.timeout(this.timeout)}, response => {
        const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk)); response.once('error', reject);
        response.once('end', () => {const bytes = Buffer.concat(chunks); resolve({status: response.statusCode!, json: () => decodeJsonValue(bytes)});});
      }); request.once('error', reject); request.end(this.bytes);
    });
  }
}
class Client {constructor(private readonly timeout: number) {} post(url: string): Request {return new Request(url, this.timeout);}}
export class TestServer {
  private constructor(readonly shared: Shared, private readonly stop: () => void, private readonly task: Promise<void>, readonly token: string, readonly client: Client) {}
  static async startWithBinding(directory: string, binding: NoteTraceBinding | null): Promise<TestServer> {
    const content = path.join(directory, 'objects'); await fs.mkdir(content, {recursive: true}); const listener = createServer();
    await new Promise<void>((resolve, reject) => {listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve);}); const address = listener.address(); assert.ok(address !== null && typeof address !== 'string');
    const host = `127.0.0.1:${address.port}`, identity = await ReceiverIdentity.open(path.join(directory, 'receiver')), token = newConnectionToken();
    let store: AppStore;
    if (binding !== null) store = await AppStore.openWithPaths({dataDirectory: directory, agentConfigurationDirectory: path.join(directory, 'configuration')}, AppStorePorts.withEvents(new RuntimeEvents(() => {}), appStoreSourcesDefault()));
    else {const db = await openDatabase(path.join(directory, 'capture.sqlite3')); await migrate(db); store = await AppStore.forTest(db, content);}
    if (binding !== null) store = store.withNativeNoteTrace(binding); const wait = store.nativeNoteTrace() == null ? 10 : 70;
    const shared: Shared = {store, capture: dispatch, identity, environment: 'development', instanceId: randomUUID().replaceAll('-', ''), connectionToken: token, active: true, host, app: null, version: '0.8.0'};
    let stop!: () => void; const stopped = new Promise<void>(resolve => {stop = resolve;}), task = run(listener, shared, stopped); return new TestServer(shared, stop, task, token, new Client(wait * 1000));
  }
  post(route: string): Request {return this.client.post(`http://${this.shared.host}/connector/${route}`).header(TOKEN_HEADER, this.token).header(INSTANCE_HEADER, this.shared.instanceId).header('X-Zotero-Connector-API-Version', '3').header('X-Research-Assistant-Connector-API-Version', '2');}
  async oversizedPdfStatus(): Promise<string> {
    const socket = createConnection({host: '127.0.0.1', port: Number(this.shared.host.split(':')[1])});
    try {
      await new Promise<void>((resolve, reject) => {socket.once('connect', resolve); socket.once('error', reject);});
      const headers = `POST /connector/saveStandaloneAttachment?sessionID=oversized-pdf HTTP/1.1\r\nHost: ${this.shared.host}\r\nContent-Type: application/pdf\r\nX-Metadata: {"title":"oversized.pdf","contentType":"application/pdf"}\r\nContent-Length: ${64 * 1024 * 1024 + 1}\r\n${TOKEN_HEADER}: ${this.token}\r\n${INSTANCE_HEADER}: ${this.shared.instanceId}\r\nX-Zotero-Connector-API-Version: 3\r\nX-Research-Assistant-Connector-API-Version: 2\r\nConnection: close\r\n\r\n`;
      await new Promise<void>((resolve, reject) => socket.write(headers, cause => cause ? reject(cause) : resolve()));
      const response = await new Promise<Buffer>((resolve, reject) => {const chunks: Buffer[] = [], timer = setTimeout(() => reject(new Error('original five-second raw response timeout')), 5000); socket.on('data', chunk => chunks.push(chunk)); socket.once('error', cause => {clearTimeout(timer); reject(cause);}); socket.once('end', () => {clearTimeout(timer); resolve(Buffer.concat(chunks));});});
      return new TextDecoder('utf8', {fatal: true}).decode(response).split(/\r?\n/)[0]!;
    } finally {socket.destroy();}
  }
  shutdown(): Promise<void> {return this.close(false);} shutdownFenced(): Promise<void> {return this.close(true);}
  private async close(fenced: boolean): Promise<void> {
    this.stop(); await this.task; await this.shared.identity.waitForImports(); const binding = this.shared.store.nativeNoteTrace();
    if (binding != null) {await binding.service.shutdown(); const closed = this.shared.store.sharedAgentConnection().shutdown(); if (fenced) await assert.rejects(closed, (cause: unknown) => String(cause).includes('data_recovery_required')); else await closed;}
  }
}
export async function selected(): Promise<NoteTraceBinding> {
  const repository = fileURLToPath(new URL('../../../../../', import.meta.url)), temporary = await fs.realpath(path.join(repository, '.tmp')), configured = process.env.RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_ROOT; assert.ok(configured, 'explicit package root');
  assert.equal((await fs.lstat(configured)).isDirectory(), true); const root = await fs.realpath(configured); assert.ok(root.startsWith(temporary + path.sep) && root !== temporary);
  const key = process.env.RESEARCH_ASSISTANT_CONTEXT_METADATA_PACKAGE_KEY; assert.ok(key, 'exact package key'); assert.equal(key.length, 64); const catalog = new RuntimePluginCatalog(root).withNativeWritingPreview(true), listing = await catalog.discover(), package_ = listing.packages.find(item => item.packageKey === key);
  assert.ok(package_, 'exact package'); assert.equal(requireJsonObject(package_.manifest).id, 'literature_library'); const entry = object(requireJsonObject(package_.manifest).native).entry; assert.equal(typeof entry, 'string'); const resource = await catalog.resource(key, entry as string); assert.equal(Buffer.from(resource.bytes).subarray(0, 2).equals(Buffer.from('#!')), false);
  const service = new LiteratureTraceService(catalog); await service.browserCaptureDeclared(key); return {service, packageKey: key};
}
export function payload(): JsonValue {return {sessionID: 'capture', uri: 'https://example.org/paper', translatorID: 'fixture', translatorVersion: '1', items: [{id: 'parent', itemType: 'journalArticle', title: '  Ω Captured Paper  ', date: '2026-11-13', DOI: '10.1234/example', creators: [{firstName: 'Ada', lastName: 'Example', creatorType: 'author'}, {name: 'Fixture Consortium', creatorType: 'contributor'}], tags: ['Tag', 'TAG'], ISBN: '978-1 234', extra: {integer: 0xffff_ffff_ffff_ffffn, negativeZero: -0, optional: null, text: EXTRA_TEXT}, attachments: []}]};}
export async function save(server: TestServer, value: JsonValue): Promise<JsonValue> {const response = await server.post('saveItems').json(value).send(); assert.equal(response.status, 201); return response.json();}
export function metadata(id: string, parent: string): JsonValue {return {id, parentItemID: parent, title: 'Full Text.pdf', contentType: 'application/pdf', url: 'https://example.org/p.pdf'};}
export async function attach(server: TestServer, session: string, metadata: JsonValue): Promise<JsonValue> {const response = await server.post(`saveAttachment?sessionID=${session}`).header('Content-Type', 'application/pdf').header('X-Metadata', json(metadata)).body(PDF).send(); assert.equal(response.status, 201); return response.json();}
