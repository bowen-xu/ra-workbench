import { integer as sqlInteger, text as sqlText } from '../storage/sql-values.mts';
// Original agent/evidence_images.rs, c54f796. Binary content stays in the existing content-addressed store.
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { SubmissionError, evidenceImageValidatesBytes, type EvidenceImage } from '@research-assistant/agent-api';
import type { AppStore } from '../storage/index.mts';
import { Directory, readBoundedFile } from './instructions/directory.mts';
import { commandWorker } from './resource-command-worker.mts';

export interface PinRequest {
  assetId: string;
  mediaType: string;
  byteSize: bigint;
}
export const PinRequestSerde = defineSerde<PinRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    assetId: { shape: { kind: 'string' } },
    mediaType: { shape: { kind: 'string' } },
    byteSize: { shape: { kind: 'usize' } },
  },
});

export async function agentPinEvidenceImage(store: AppStore, request: PinRequest): Promise<EvidenceImage> {
  const result = await commandWorker(async () => {
    try {
      if (!/^[0-9a-f]{64}$/u.test(request.assetId) || request.byteSize === 0n || request.byteSize > 524288n || !['image/png', 'image/jpeg', 'image/webp'].includes(request.mediaType)) {
        throw new SubmissionError('InvalidInput');
      }
      let content;
      try {
        content = await store.contentRead();
      } catch {
        throw new SubmissionError('Unavailable');
      }
      try {
        let guard;
        try {
          guard = await store.connection();
        } catch {
          throw new SubmissionError('Unavailable');
        }
        try {
          const image: EvidenceImage = {
            assetId: request.assetId,
            captureId: randomUUID(),
            mediaType: request.mediaType,
            byteSize: request.byteSize,
          };
          let existing;
          try {
            existing = await guard.raw.get('select mime_type,byte_size from content_objects where sha256=?1', [image.assetId]);
          } catch {
            throw new SubmissionError('Unavailable');
          }
          if (existing === undefined || existing.mime_type !== image.mediaType || sqlInteger(existing.byte_size) !== image.byteSize) {
            throw new SubmissionError('InvalidInput');
          }
          try {
            await guard.raw.run('insert into agent_evidence_images(id,content_sha256,media_type,byte_size,draft_held) values(?1,?2,?3,?4,1)', [image.captureId, image.assetId, image.mediaType, image.byteSize]);
          } catch {
            throw new SubmissionError('Unavailable');
          }
          return { ok: true, value: image } as const;
        } finally {
          await guard.close();
        }
      } finally {
        content.release();
      }
    } catch (error) {
      return { ok: false, error } as const;
    }
  }, () => '图片引用存储不可用');
  if (!result.ok)
    throw '无法保留图片快照，请重新选择图片';
  return result.value;
}

export async function read(store: AppStore, image: EvidenceImage): Promise<Uint8Array> {
  let content;
  try {
    content = await store.contentRead();
  } catch {
    throw new SubmissionError('Unavailable');
  }
  try {
    let guard;
    try {
      guard = await store.connection();
    } catch {
      throw new SubmissionError('Unavailable');
    }
    let path: string;
    try {
      let row;
      try {
        row = await guard.raw.get('select c.relative_path from agent_evidence_images e join content_objects c on c.sha256=e.content_sha256 where e.id=?1 and e.content_sha256=?2 and e.media_type=?3 and e.byte_size=?4', [image.captureId, image.assetId, image.mediaType, image.byteSize]);
      } catch {
        throw new SubmissionError('Unavailable');
      }
      if (row === undefined)
        throw new SubmissionError('NotFound');
      path = sqlText(row.relative_path);
    } finally {
      await guard.close();
    }
    const components = path.split('/'), name = components.pop();
    if (name === undefined)
      throw new SubmissionError('Corrupt');
    let root: string;
    try {
      root = await realpath(store.contentDirectory());
    } catch {
      throw new SubmissionError('Unavailable');
    }
    let directory: Directory;
    try {
      directory = await Directory.root(root);
    } catch {
      throw new SubmissionError('Unavailable');
    }
    try {
      for (const parent of components) {
        let child;
        try {
          child = await directory.child(parent);
        } catch {
          throw new SubmissionError('Corrupt');
        }
        await directory.close();
        directory = child;
      }
      let file;
      try {
        file = await directory.configFile(name);
      } catch {
        throw new SubmissionError('Corrupt');
      }
      if (file === null)
        throw new SubmissionError('NotFound');
      try {
        if (image.byteSize > 524288n)
          throw new SubmissionError('Corrupt');
        let size: bigint;
        try {
          size = (await file.stat({ bigint: true })).size;
        } catch {
          throw new SubmissionError('Unavailable');
        }
        if (size !== image.byteSize)
          throw new SubmissionError('Corrupt');
        let bytes: Uint8Array;
        try {
          bytes = await readBoundedFile(file, Number(image.byteSize + 1n));
        } catch {
          throw new SubmissionError('Unavailable');
        }
        if (!evidenceImageValidatesBytes(image, bytes)) {
          throw new SubmissionError('Corrupt');
        }
        return bytes;
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
  } finally {
    content.release();
  }
}

export async function agentReadEvidenceImage(store: AppStore, request: EvidenceImage): Promise<Uint8Array> {
  const result = await commandWorker(async () => {
    try {
      return { ok: true, value: await read(store, request) } as const;
    } catch (error) {
      return { ok: false, error } as const;
    }
  }, () => '图片快照读取失败');
  if (!result.ok)
    throw '图片快照不可用或已损坏';
  return result.value;
}

export async function agentReleaseEvidenceImage(store: AppStore, captureId: string): Promise<void> {
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw '图片引用存储不可用';
  }
  try {
    try {
      await guard.raw.run('update agent_evidence_images set draft_held=0 where id=?1', [captureId]);
    } catch {
      throw '图片引用存储不可用';
    }
  } finally {
    await guard.close();
  }
}

export async function reconcileDrafts(store: AppStore, captureIds: readonly string[]): Promise<void> {
  if (captureIds.length > 65536)
    throw '图片草稿数量过大';
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw '图片引用存储不可用';
  }
  try {
    const db = guard.raw;
    try {
      await db.exec('BEGIN DEFERRED');
    } catch {
      throw '图片引用存储不可用';
    }
    try {
      try {
        await db.run('update agent_evidence_images set draft_held=0', []);
        for (const id of captureIds) {
          await db.run('update agent_evidence_images set draft_held=1 where id=?1', [id]);
        }
        await db.run('delete from content_object_gc_candidates where content_sha256 in(select content_sha256 from content_object_references)', []);
        await db.exec('COMMIT');
      } catch {
        throw '图片引用存储不可用';
      }
    } catch (cause) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original transaction drop cleanup. */
        /* Original transaction drop cleanup. */
      }
      throw cause;
    }
  } finally {
    await guard.close();
  }
}
export const agentReconcileEvidenceDrafts = reconcileDrafts;
