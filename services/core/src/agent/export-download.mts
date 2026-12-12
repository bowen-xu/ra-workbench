// Original core/agent/export_download.rs, c54f796. Destination and bytes stay in the trusted host.
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodePrettyJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ConversationExportSerde, type ConversationExport } from '@research-assistant/agent-core/conversation';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { OwnedTask } from '../runtime-plugins/native/owned-task.mts';
import { writeNewFile } from '../export-file.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { ExportCommandError, type ExportRequest } from './export-commands.mts';

export interface DownloadResponse {
  schemaVersion: number;
  conversationId: string;
  watermark: bigint;
  destinationPath: string;
  byteSize: bigint;
}
export const DownloadResponseSerde = defineSerde<DownloadResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    watermark: { shape: { kind: 'u64' } },
    destinationPath: { shape: { kind: 'string' } },
    byteSize: { shape: { kind: 'u64' } },
  },
});

export interface DownloadPlatform {
  downloadDirectory(): Promise<string>;
}

export async function agentDownloadConversation(app: DownloadPlatform, catalog: SqliteConversationCatalog, request: ExportRequest): Promise<DownloadResponse> {
  const id = request.identity();
  let directory;
  try {
    directory = await app.downloadDirectory();
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  let snapshot;
  try {
    snapshot = await catalog.exportSnapshot(id);
  } catch (cause) {
    throw ExportCommandError.from(cause);
  }
  const worker = new OwnedTask(async () => {
    try {
      return { ok: true as const, value: await download(directory, snapshot) };
    } catch (cause) {
      if (cause instanceof ExportCommandError) {
        return { ok: false as const, error: cause };
      }
      throw cause;
    }
  });
  let result;
  try {
    result = await worker.take();
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  if (!result.ok)
    throw result.error;
  return result.value;
}

export function filenameStem(title: string): string {
  const clean = [...title].map(c => /\p{Cc}/u.test(c) || '\\/:*?"<>|'.includes(c) ? '-' : c).join('');
  let stem = rustTrim(clean).replace(/^\.+/u, '').replace(/[. ]+$/u, '');
  if (stem === '')
    stem = 'conversation';
  const prefix = stem.split('.')[0]!.replace(/[A-Z]/g, c => c.toLowerCase());
  if (['con', 'prn', 'aux', 'nul'].includes(prefix) || /^(com|lpt)[1-9]$/.test(prefix)) {
    stem = '_' + stem;
  }
  const characters = [...stem];
  while (Buffer.byteLength(characters.join('')) > 200)
    characters.pop();
  return characters.join('');
}

export async function download(directory: string, snapshot: ConversationExport): Promise<DownloadResponse> {
  try {
    directory = await realpath(directory);
    if (!(await stat(directory)).isDirectory())
      throw new Error();
  } catch {
    throw new ExportCommandError('Unavailable');
  }
  const stem = filenameStem(snapshot.conversation.title);
  let bytes: Uint8Array;
  try {
    const serialized = encodePrettyJsonValue(decodeJsonValue(ConversationExportSerde.encode(snapshot)));
    bytes = Buffer.concat([serialized, Buffer.from('\n')]);
  } catch {
    throw new ExportCommandError('Corrupt');
  }
  for (let index = 0; index < 10000; index++) {
    const filename = index === 0 ? `${stem}.json` : `${stem} (${index}).json`;
    const destination = path.join(directory, filename);
    if (Buffer.from(destination).toString('utf8') !== destination) {
      throw new ExportCommandError('Unavailable');
    }
    try {
      await writeNewFile(destination, bytes);
      return {
        schemaVersion: 1,
        conversationId: snapshot.conversation.id,
        watermark: snapshot.watermark,
        destinationPath: destination,
        byteSize: BigInt(bytes.length),
      };
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST')
        continue;
      throw new ExportCommandError('Unavailable');
    }
  }
  throw new ExportCommandError('Unavailable');
}
