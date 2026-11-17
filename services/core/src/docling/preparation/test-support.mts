/** Original deterministic boundary: no daemon and no user PDF. */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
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
export class Parser implements AttachmentParser {
  calls = 0; readonly started = new Semaphore(); readonly release = new Semaphore(); fail = false;
  install(store: AppStore): DoclingPreparation {
    const preparation = DoclingPreparation.withParser(this);
    if (!store.installDoclingPreparation(preparation)) throw new Error('fixture parser already installed');
    return preparation;
  }
  waitStarted(): Promise<void> { return this.started.acquire(); }
  async parse(store: AppStore, item: string, attachment: string) {
    this.calls++;
    const guard = await store.connection(); let hash: string;
    try {
      const row = await guard.raw.get<{ content_sha256: string }>('select content_sha256 from attachments where id=?1', [attachment]);
      if (!row) throw new Error('fixture missing attachment'); hash = row.content_sha256;
    } finally { await guard.close(); }
    this.started.add(); await this.release.acquire();
    if (this.fail) throw new DoclingError('Request', 'synthetic private transport detail');
    const db = await store.connection();
    try {
      return await saveParseResponse(db.raw, { itemId: item, attachmentId: attachment, contentSha256: hash,
        serviceBaseUrl: 'fixture', doclingStatus: 'success', parseStatus: 'success',
        jsonContent: { texts: [{ self_ref: '#/texts/0', text: 'structured evidence', prov: [{ page_no: 1 }] }] },
        rawResponse: { status: 'success' }, errorMessage: null, processingTimeSeconds: null });
    } finally { await db.close(); }
  }
}
export async function attachment(store: AppStore, item: string, id: string, hash: string): Promise<void> {
  const db = await store.connection();
  try {
    await db.raw.run("insert or ignore into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,?1,'application/pdf',1,'now')", [hash]);
    await db.raw.run("insert into attachments(id,item_id,content_sha256,display_name,created_at) values (?1,?2,?3,'fixture.pdf','now')", [id, item, hash]);
  } finally { await db.close(); }
}
export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'docling-preparation-')); const content = join(root, 'objects'); await mkdir(content);
  const db = await sqlite3.open(':memory:'); await migrate(db);
  await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values ('paper','document','Fixture','now','now')");
  const store = await AppStore.forTest(db, content); await attachment(store, 'paper', 'pdf', 'a'.repeat(64));
  const parser = new Parser(), preparation = parser.install(store);
  return { root, db, store, parser, preparation, async close() { await db.close(); await rm(root, { recursive: true, force: true }); } };
}
