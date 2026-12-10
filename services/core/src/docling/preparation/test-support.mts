/** Original deterministic boundary: no daemon and no user PDF. */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import { ContextSourceProviders } from '../../agent/context-session/source-providers.mts';
import { AppStore } from '../../storage/app-store.mts';
import { migrate } from '../../storage/testing-migrations.mts';
import { DoclingError } from '../error.mts';
import { DoclingPreparation } from '../preparation.mts';
import type { AttachmentParser } from '../preparation.mts';
import { saveParseResponse } from '../repository.mts';

export class Semaphore {
  private permits = 0; private readonly waiters: (() => void)[] = [];
  add(permits = 1): void { for (let index = 0; index < permits; index += 1) { const wake = this.waiters.shift(); if (wake) wake(); else this.permits++; } }
  acquire(): Promise<void> { if (this.permits) { this.permits--; return Promise.resolve(); } return new Promise(resolve => this.waiters.push(resolve)); }
}

export interface FixtureAttachment {
  ownerId: string;
  contentSha256: string;
  trashed: boolean;
}

export class Parser implements AttachmentParser {
  calls = 0; readonly started = new Semaphore(); readonly release = new Semaphore(); fail = false;
  constructor(private readonly records: Map<string, FixtureAttachment>) {}
  install(store: AppStore): DoclingPreparation {
    const preparation = DoclingPreparation.withParser(this);
    if (!store.installDoclingPreparation(preparation)) throw new Error('fixture parser already installed');
    return preparation;
  }
  waitStarted(): Promise<void> { return this.started.acquire(); }
  async parse(store: AppStore, item: string, attachmentId: string) {
    this.calls++;
    const record = this.records.get(attachmentId);
    if (!record) throw new Error('fixture missing attachment');
    const hash = record.contentSha256;
    this.started.add(); await this.release.acquire();
    if (this.fail) throw new DoclingError('Request', 'synthetic private transport detail');
    const db = await store.connection();
    try {
      return await saveParseResponse(db.raw, { itemId: item, attachmentId, contentSha256: hash,
        serviceBaseUrl: 'fixture', doclingStatus: 'success', parseStatus: 'success',
        jsonContent: { texts: [{ self_ref: '#/texts/0', text: 'structured evidence', prov: [{ page_no: 1 }] }] },
        rawResponse: { status: 'success' }, errorMessage: null, processingTimeSeconds: null });
    } finally { await db.close(); }
  }
}

export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'docling-preparation-')); const content = join(root, 'objects'); await mkdir(content);
  const db = await sqlite3.open(':memory:'); await migrate(db);
  const initialHash = 'a'.repeat(64);
  await db.run("insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,?1,'application/pdf',1,'now')", [initialHash]);
  const records = new Map<string, FixtureAttachment>([
    ['pdf', { ownerId: 'item-1', contentSha256: initialHash, trashed: false }],
  ]);
  const providers = ContextSourceProviders.new(
    [{
      pluginId: 'sample_plugin',
      packageKey: 'b'.repeat(64),
      contextSources: [{ kind: 'note', descriptor: 'describe_attachment', descriptorCapability: 'sample.read' }],
    }],
    async read => {
      const payload = read.question as { kind: string; resourceId: string; memberId: string };
      const record = records.get(payload.memberId);
      const valid = record !== undefined && record.ownerId === payload.resourceId && !record.trashed;
      return {
        kind: payload.kind,
        resourceId: payload.resourceId,
        memberId: payload.memberId,
        descriptor: valid ? { memberId: payload.memberId, contentSha256: record.contentSha256 } : null,
      };
    },
  ).providers ?? undefined;
  const store = (await AppStore.forTest(db, content)).withContextSourceProviders(providers);
  const parser = new Parser(records), preparation = parser.install(store);
  return {
    root, db, store, parser, preparation, records,
    async setHash(id: string, hash: string) {
      await db.run("insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,?1,'application/pdf',1,'now')", [hash]);
      const rec = records.get(id); if (rec) rec.contentSha256 = hash;
    },
    trashOwner(ownerId: string) { for (const rec of records.values()) if (rec.ownerId === ownerId) rec.trashed = true; },
    async close() { await db.close(); await rm(root, { recursive: true, force: true }); },
  };
}
