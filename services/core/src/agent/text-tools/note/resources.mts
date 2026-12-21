import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original resource/asset ceilings and bounded import publication.
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { NoteDocumentBlock } from '../../../notes/model.mts';
import { NoteAssetManager } from '../../../notes/assets.mts';
import { importNoteAssetFrom } from '../../../notes/assets.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { NoteBackend } from '../note.mts';
import type { PendingNote } from './storage.mts';
import * as resourceGrants from '../../context-session/resource-grants.mts';
import * as groupScope from '../../context-session/group-scope.mts';
import { isAttachmentResource, isSourceGroup } from '../../context-session/sources/contracts.mts';
import { field, object, requireObject } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

export function assets(blocks: readonly NoteDocumentBlock[]): Set<string> {
  const found = new Set<string>();
  for (const block of blocks) {
    const id = field(block.content, 'assetId');
    if (field(block.content, 'kind') === 'asset' && typeof id === 'string')
      found.add(id);
    for (const id of assets(block.children))
      found.add(id);
  }
  return new Set([...found].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

export function references(blocks: readonly NoteDocumentBlock[]): [string, string][] {
  const result = new Map<string, [string, string]>();
  const add = (kind: JsonValue | undefined, id: JsonValue | undefined) => {
    const pair: [string, string] = [typeof kind === 'string' ? kind : '', typeof id === 'string' ? id : ''];
    result.set(pair[0] + '\0' + pair[1], pair);
  };
  function inline(value: JsonValue) {
    if (Array.isArray(value)) {
      value.forEach(inline);
    } else if (isJsonObject(value)) {
      if (value.type === 'mention')
        add(value.targetKind, value.targetId);
      Object.values(value).forEach(inline);
    }
  }
  for (const block of blocks) {
    if (field(block.content, 'kind') === 'reference' && block.type !== 'childPage') {
      add(field(block.content, 'targetKind'), field(block.content, 'targetId'));
    }
    inline(block.content);
    for (const [kind, id] of references(block.children))
      add(kind, id);
  }
  return [...result.values()].sort(([ak, ai], [bk, bi]) => Buffer.compare(Buffer.from(ak), Buffer.from(bk)) || Buffer.compare(Buffer.from(ai), Buffer.from(bi)));
}

export async function authorizedAttachment(backend: NoteBackend, db: Connection, id: string): Promise<string> {
  const image = backend.record.input.userInput.flatMap(input => input.type === 'annotation' && input.image !== null ? [input.image] : []).find(image => image.captureId === id);
  const sql = TEXT_SQL['note/resources.rs:authorized_attachment'];
  if (image) {
    const row = await db.get(sql[0], [id, image.assetId, image.mediaType, image.byteSize]);
    if (row && Boolean(Object.values(row)[0]))
      return image.assetId;
    throw new Error('captured image handle changed or expired');
  }
  const observed = backend.noteTargets?.importedMembers?.get(id);
  if (observed === undefined || observed instanceof Error || observed === null) {
    throw new Error('import source is unavailable');
  }
  const item = observed.ownerId, contentSha256 = observed.contentSha256;
  let allowed = false;
  for (const source of backend.record.input.context) {
    const resource = resourceGrants.resource(source);
    if (resource !== null && isAttachmentResource(resource) && resource.resourceId === item && resource.attachmentId === id) {
      allowed = true;
    } else if (resource !== null && isSourceGroup(resource)) {
      try {
        if ((await groupScope.parts(db, resource, null, backend.inventories, backend.labels, backend.ownership)).some(part => part.selected && isAttachmentResource(part.resource) && part.resource.attachmentId === id)) {
          allowed = true;
        }
      } catch { }
    }
  }
  if (!allowed) {
    throw new Error('attachment import source is outside readable context');
  }
  if (contentSha256 !== undefined)
    return contentSha256;
  const content = await db.get(sql[1], [id]);
  if (!content)
    throw new Error('attachment object is unavailable');
  return String(content.content_sha256);
}

export async function validate(backend: NoteBackend, db: Connection, group: readonly PendingNote[]) {
  const knownAssets = new Set<string>();
  const knownReferences = new Set<string>();
  const key = (kind: string, id: string) => kind + '\0' + id;
  for (const note of group) {
    if (note.baseline === null && note.candidate) {
      knownReferences.add(key('note_page', note.candidate.pageId));
    }
    if (note.baseline) {
      for (const asset of assets(note.baseline.document.blocks))
        knownAssets.add(asset);
      for (const [kind, id] of references(note.baseline.document.blocks)) {
        knownReferences.add(key(kind, id));
      }
    }
  }
  const sql = TEXT_SQL['note/resources.rs:validate'];
  for (const note of group) {
    const after = note.candidate;
    if (!after)
      continue;
    for (const asset of assets(after.document.blocks)) {
      if (asset.startsWith('import://')) {
        await authorizedAttachment(backend, db, asset.slice(9));
        continue;
      }
      if (!/^[a-fA-F0-9]{64}$/.test(asset))
        throw new Error('invented asset handle');
      const exists = await db.get(sql[0], [asset]);
      if (!exists || !Boolean(Object.values(exists)[0])) {
        throw new Error('asset is unavailable');
      }
      if (!knownAssets.has(asset)) {
        const pages = await db.all(sql[1], [asset]);
        let readable = false;
        for (const row of pages) {
          try {
            await backend.authorize(db, String(row.page_id), false);
            readable = true;
            break;
          } catch { }
        }
        if (!readable) {
          const held = await db.get(sql[2], [backend.record.conversation_id, asset]);
          if (!held || !Boolean(Object.values(held)[0])) {
            throw new Error('asset is outside the readable context');
          }
        }
      }
    }
    for (const [kind, id] of references(after.document.blocks)) {
      if (knownReferences.has(key(kind, id)))
        continue;
      let allowed = false;
      if (kind === 'reading_note') {
        try {
          let pageId: string | null;
          const observedPage = backend.noteTargets?.blockPages?.get(id);
          if (observedPage !== undefined) {
            if (observedPage instanceof Error)
              throw observedPage;
            pageId = observedPage;
          } else {
            const row = await db.get(sql[3], [id]);
            pageId = row ? String(row.page_id) : null;
          }
          if (pageId !== null) {
            await backend.authorize(db, pageId, false);
            allowed = true;
          }
        } catch { }
      } else if (kind === 'note_page') {
        try {
          await backend.authorize(db, id, false);
          allowed = true;
        } catch { }
      } else {
        allowed = backend.record.input.context.some(source => source.resourceId === id && source.kind === kind);
      }
      if (!allowed)
        throw new Error('new reference target is outside readable context');
    }
  }
}

export async function retainAssets(db: Connection, conversation: string, note: PendingNote) {
  const page = note.candidate ?? note.baseline;
  if (!page)
    throw new Error('missing note');
  const sql = TEXT_SQL['note/resources.rs:retain_assets'];
  await db.run(sql[0], [conversation, page.pageId]);
  const ids = new Set<string>();
  for (const document of [note.baseline, note.candidate]) {
    if (document)
      for (const asset of assets(document.document.blocks))
        ids.add(asset);
  }
  for (const asset of [...ids].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    await db.run(sql[1], [conversation, page.pageId, asset]);
  }
}

export async function checkImports(backend: NoteBackend, db: Connection, note: PendingNote) {
  const used = note.candidate ? assets(note.candidate.document.blocks) : new Set<string>();
  for (const [id, hash] of note.imports) {
    if (used.has(hash) && await authorizedAttachment(backend, db, id) !== hash) {
      throw new Error('import source version changed; regenerate the proposal');
    }
  }
}

export async function importAssets(backend: NoteBackend, group: PendingNote[]) {
  async function visit(blocks: readonly NoteDocumentBlock[], imports: [string, string][]) {
    for (const block of blocks) {
      const handle = field(block.content, 'assetId');
      if (typeof handle === 'string' && handle.startsWith('import://')) {
        const id = handle.slice(9);
        const db = await backend.store.connection();
        let hash: string;
        try {
          hash = await authorizedAttachment(backend, db.raw, id);
        } finally {
          await db.close();
        }
        if (!/^[a-fA-F0-9]{64}$/.test(hash))
          throw new Error('invalid object handle');
        const read = await backend.store.contentRead();
        let bytes: Buffer;
        try {
          // The canonical `aa/bb/<sha256>` layout, then the single-level
          // `aa/<sha256>` that earlier plugin imports recorded.
          let path: string | undefined, metadata;
          for (const candidate of [join(backend.store.contentDirectory(), hash.slice(0, 2), hash.slice(2, 4), hash),
            join(backend.store.contentDirectory(), hash.slice(0, 2), hash)]) {
            metadata = await lstat(candidate).catch(() => undefined);
            if (metadata !== undefined) {path = candidate; break;}
          }
          if (path === undefined || metadata === undefined) throw new Error('import source unavailable');
          if (!metadata.isFile() || metadata.size > 16 * 1024 * 1024) {
            throw new Error('import source exceeds limits or is not a regular object');
          }
          try {
            bytes = await readFile(path);
          } catch {
            throw new Error('import source unavailable');
          }
        } finally {
          read.release();
        }
        if (createHash('sha256').update(bytes).digest('hex') !== hash) {
          throw new Error('import source hash changed');
        }
        const request = {
          bytes,
          displayName: typeof field(block.content, 'displayName') === 'string' ? field(block.content, 'displayName') as string : '',
          mimeType: typeof field(block.content, 'mimeType') === 'string' ? field(block.content, 'mimeType') as string : '',
        };
        const asset = await importNoteAssetFrom(backend.store, new NoteAssetManager(), request);
        imports.push([id, hash]);
        Object.assign(requireObject(block.content), {
          assetId: asset.id,
          displayName: asset.displayName,
          mimeType: asset.mimeType,
        });
      }
      await visit(block.children, imports);
    }
  }
  for (const note of group) {
    if (note.candidate)
      await visit(note.candidate.document.blocks, note.imports);
  }
}
