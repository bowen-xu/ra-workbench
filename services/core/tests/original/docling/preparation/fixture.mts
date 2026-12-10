/** Complete original preparation/test_support.rs and tests.rs::fixture. */
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {ContextSourceProviders} from '../../../../src/agent/context-session/source-providers.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {DoclingError} from '../../../../src/docling/error.mts';
import {ParseControl} from '../../../../src/docling/task-control.mts';
import {DoclingPreparation, currentHash} from '../../../../src/docling/preparation.mts';
import type {AttachmentParser} from '../../../../src/docling/preparation.mts';
import {saveParseResponse} from '../../../../src/docling/repository.mts';

/** Original test-owned zero-permit semaphore; no production work is faked. */
export class Semaphore {
  private permits = 0;
  private readonly waiters: (() => void)[] = [];
  add(permits = 1): void {
    for (let index = 0; index < permits; index++) {
      const waiter = this.waiters.shift();
      if (waiter === undefined) this.permits++; else waiter();
    }
  }
  acquire(): Promise<void> {
    if (this.permits > 0) {this.permits--; return Promise.resolve();}
    return new Promise(resolve => this.waiters.push(resolve));
  }
}

export class Parser implements AttachmentParser {
  calls = 0;
  readonly started = new Semaphore();
  readonly release = new Semaphore();
  fail = false;
  install(store: AppStore): DoclingPreparation {
    const preparation = DoclingPreparation.withParser(this);
    assert.equal(store.installDoclingPreparation(preparation), true);
    return preparation;
  }
  waitStarted(): Promise<void> {return this.started.acquire();}
  parse(store: AppStore, item: string, attachment: string) {return this.parseControlled(store, item, attachment, new ParseControl());}
  async parseControlled(store: AppStore, item: string, attachment: string, control: ParseControl) {
    this.calls++;
    // Keep the original ownership/hash producer. It is currently private and
    // remains an explicit central-repair export gate, not a raw-SQL substitute.
    const hash = await currentHash(store, item, attachment);
    this.started.add();
    // Rust drops this pending future when its final owner leaves. Node must
    // express that ownership explicitly before any database effect can resume.
    await Promise.race([this.release.acquire(), control.cancelled().then(() => {throw new DoclingError('Cancelled');})]);
    if (control.isCancelled()) throw new DoclingError('Cancelled');
    if (this.fail) throw new DoclingError('Request', 'synthetic private transport detail');
    const db = await store.connection();
    try {
      return await saveParseResponse(db.raw, {itemId: item, attachmentId: attachment, contentSha256: hash,
        serviceBaseUrl: 'fixture', doclingStatus: 'success', parseStatus: 'success',
        jsonContent: {texts: [{self_ref: '#/texts/0', text: 'structured evidence', prov: [{page_no: 1n}]}]},
        rawResponse: {status: 'success'}, errorMessage: null, processingTimeSeconds: null});
    } finally {await db.close();}
  }
}

/** Original select polls the synchronous Rust capture before yielding. Node's
 * SQL capture awaits its worker, so observe the same manager's actual admission. */
export async function waitForWaiters(preparation: DoclingPreparation, count: number): Promise<void> {
  const deadline = performance.now() + 5000;
  for (;;) {
    const flights: unknown = Reflect.get(preparation, 'flights'); assert.ok(flights instanceof Map);
    let waiters = 0;
    for (const value of flights.values()) {
      assert.ok(typeof value === 'object' && value !== null && 'waiters' in value && typeof value.waiters === 'number');
      waiters += value.waiters;
    }
    if (waiters === count) return;
    assert.ok(performance.now() < deadline, 'original shared conversion admission deadline');
    await yieldNow();
  }
}

export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'docling-preparation-original-'));
  const db = await openFixtureConnection(':memory:');
  await migrate(db);
  const objects = join(root, 'objects'); await mkdir(objects);
  const activeItems = new Set<string>(['item-1']);
  const hashes = new Map<string, string>([['item-1:pdf', 'a'.repeat(64)]]);
  await db.run("insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,?1,'application/pdf',1,'now')", ['a'.repeat(64)]);
  await db.run("insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,?1,'application/pdf',1,'now')", ['b'.repeat(64)]);
  const providers = ContextSourceProviders.new([{
    pluginId: 'sample-docling-source',
    packageKey: 'a'.repeat(64),
    contextSources: [{kind: 'note', operation: 'read_context', descriptor: 'read_descriptor', descriptorCapability: 'sample.docling'}],
  }], async call => {
    const p = call.question as {kind: string; resourceId: string; memberId: string};
    const hash = activeItems.has(p.resourceId) ? hashes.get(`${p.resourceId}:${p.memberId}`) ?? null : null;
    return {
      kind: p.kind,
      resourceId: p.resourceId,
      memberId: p.memberId,
      descriptor: hash === null ? null : {memberId: p.memberId, displayName: 'fixture.pdf', contentSha256: hash},
    };
  }).providers!;
  const store = (await AppStore.forTest(db, objects)).withContextSourceProviders(providers);
  const parser = new Parser(), preparation = parser.install(store);
  return {
    root, store, parser, preparation, db,
    setHash(item: string, id: string, hash: string) {hashes.set(`${item}:${id}`, hash);},
    trashItem(item: string) {activeItems.delete(item);},
    async close() {await store.sharedAgentConnection().close(); await rm(root, {recursive: true, force: true});},
  };
}
