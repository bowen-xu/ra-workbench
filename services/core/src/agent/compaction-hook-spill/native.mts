// Original compaction_hook_spill/native.rs, c54f796. Immutable bytes use the App content owner and original staging recovery journal.
import { realpath } from 'node:fs/promises';
import { v4 as newUuid } from '../../runtime/uuid.mts';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import { isNilUuid, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { readShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../storage/app-store.mts';
import type { Connection } from '../../storage/connection.mts';
import * as hookSpills from '../repository/hook-spills.mts';
import { ProposalObjects, fileVersion, objectStaging } from '../workspace.mts';
import { charBoundary, type HookArtifactRead, type HookArtifactAuthority, type HookArtifactReader, type HookArtifactSlice } from '../compaction-hook-spill.mts';
import { HookSpillStore } from './store.mts';

async function connection<T>(store: AppStore, body: (db: Connection) => Promise<T>): Promise<T> {
  const guard = await store.connection();
  try {
    return await body(guard.raw);
  } finally {
    await guard.close();
  }
}

async function immediate<T>(db: Connection, body: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN IMMEDIATE');
  try {
    const value = await body();
    await db.exec('COMMIT');
    return value;
  } catch (cause) {
    await db.exec('ROLLBACK');
    throw cause;
  }
}

export class NativeHookSpillStore extends HookSpillStore implements HookArtifactReader {
  constructor(readonly store: AppStore) {
    super();
  }
  static new(store: AppStore) {
    return new NativeHookSpillStore(store);
  }
  async saveFull(request: hooks.CompactionHookRequest, text: string): Promise<string> {
    try {
      if (utf8Length(text) > 32n * 1024n * 1024n)
        throw new hooks.HookContextError();
      return await this.store.withContentWrite(async () => {
        let objects: ProposalObjects | undefined;
        try {
          await connection(this.store, db => hookSpills.validateRequest(db, request));
          await this.store.ensureContentImportCapacity(utf8Length(text));
          objects = await ProposalObjects.open(await realpath(this.store.contentDirectory()));
          const bytes = Buffer.from(text), version = fileVersion(bytes, false);
          await objectStaging.stage(this.store, objects, version, bytes);
          const id = newUuid();
          await connection(this.store, db => immediate(db, () => hookSpills.saveReceipt(db, request, id, version)));
          return hookSpills.locator(id);
        } finally {
          await objects?.close();
        }
      });
    } catch {
      throw new hooks.HookContextError();
    }
  }
  save(request: hooks.CompactionHookRequest, text: string) {
    return this.saveFull(request, text);
  }
  override async recordPreview(request: hooks.CompactionHookRequest, locator: string, preview: string): Promise<void> {
    try {
      const id = parseLocator(locator);
      await connection(this.store, db => immediate(db, () => hookSpills.bindPreview(db, request, id, preview)));
    } catch {
      throw new hooks.HookContextError();
    }
  }
  async read(request: HookArtifactRead, authority: HookArtifactAuthority): Promise<HookArtifactSlice> {
    let content;
    let objects: ProposalObjects | undefined;
    try {
      if (request.limit < 4n || request.limit > 65536n || isNilUuid(request.artifact_id)) {
        throw new hooks.HookContextError();
      }
      await authority(request.submission);
      content = await this.store.contentRead();
      const resolve = () => connection(this.store, db => hookSpills.resolve(db, request.submission.conversation_id, request.artifact_id, request.submission.input.model, request.through));
      const [version, path] = await resolve();
      if (version.byte_size > 32n * 1024n * 1024n)
        throw new hooks.HookContextError();
      objects = await ProposalObjects.open(await realpath(this.store.contentDirectory()));
      const bytes = await objects.readRegistered(version, path);
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (request.offset > BigInt(bytes.length) || !charBoundary(bytes, Number(request.offset))) {
        throw new hooks.HookContextError();
      }
      let end = Number(request.offset + request.limit > BigInt(bytes.length) ? BigInt(bytes.length) : request.offset + request.limit);
      while (!charBoundary(bytes, end))
        end--;
      const response = {
        text: Buffer.from(bytes.subarray(Number(request.offset), end)).toString('utf8'),
        total_bytes: BigInt(bytes.length),
        next_offset: end < bytes.length ? BigInt(end) : null,
        sha256: version.sha256,
      };
      if (!ownedValueEqual(await resolve(), [version, path])) {
        throw new hooks.HookContextError();
      }
      await authority(request.submission);
      return response;
    } catch {
      throw new hooks.HookContextError();
    } finally {
      await objects?.close();
      content?.release();
    }
  }
}

export function parseLocator(locator: string): string {
  try {
    if (!locator.startsWith('hook-artifact://'))
      throw new hooks.HookContextError();
    const id = readShape({ kind: 'uuid' }, locator.slice('hook-artifact://'.length)) as string;
    if (hookSpills.locator(id) !== locator || isNilUuid(id)) {
      throw new hooks.HookContextError();
    }
    return id;
  } catch {
    throw new hooks.HookContextError();
  }
}
