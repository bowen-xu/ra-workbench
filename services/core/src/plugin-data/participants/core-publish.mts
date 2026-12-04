/** Files a plugin generated in memory, published together as one new directory
 * in a user-chosen place: written and synced in a temporary directory beside
 * it, then renamed, so nothing half-written is ever left visible. */
import {randomUUID} from 'node:crypto';
import {mkdir, open, realpath, rename, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ParticipantError, requirePayloadObject, requirePayloadString} from './index.mts';
import {assertUnmanagedDestination, MAX_SINGLE_FILE_BYTES, pickAvailableDestination} from './core-destination.mts';

const MAX_PUBLISHED_FILES = 64;
const NAME_SEGMENT = /^[^/\\\0]{1,255}$/u;

export async function publishGeneratedDirectory(dataDirectory: string, payload: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
  const record = requirePayloadObject(payload, '生成文件发布请求无效。');
  const targetDirectory = requirePayloadString(record, 'targetDirectory', '目标发布目录无效。');
  const directoryName = requirePayloadString(record, 'directoryName', '发布目录名称无效。');
  const rawFiles = record.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > MAX_PUBLISHED_FILES
    || !NAME_SEGMENT.test(directoryName) || directoryName === '.' || directoryName === '..') {
    throw new ParticipantError('invalid_input', '发布目录或文件列表无效。');
  }
  const files: {readonly name: string; readonly bytes: Buffer}[] = [];
  const names = new Set<string>();
  let byteSize = 0;
  for (const item of rawFiles) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new ParticipantError('invalid_input', '发布文件无效。');
    const {name, text} = item as {name?: JsonValue; text?: JsonValue};
    if (typeof name !== 'string' || !NAME_SEGMENT.test(name) || name === '.' || name === '..' || names.has(name)) {
      throw new ParticipantError('invalid_input', '发布文件名称无效。');
    }
    if (typeof text !== 'string') throw new ParticipantError('invalid_input', '发布文件内容无效。');
    const bytes = Buffer.from(text, 'utf8');
    byteSize += bytes.byteLength;
    if (bytes.byteLength > MAX_SINGLE_FILE_BYTES || byteSize > MAX_SINGLE_FILE_BYTES) {
      throw new ParticipantError('file_too_large', '发布内容超过大小限制。');
    }
    names.add(name);
    files.push({name, bytes});
  }
  const target = assertUnmanagedDestination(dataDirectory, targetDirectory);
  const resolvedTarget = await realpath(target).catch(() => undefined);
  const targetInfo = resolvedTarget === undefined ? undefined : await stat(resolvedTarget).catch(() => undefined);
  if (targetInfo === undefined || !targetInfo.isDirectory()) throw new ParticipantError('not_found', '目标发布目录不存在。');
  const destination = await pickAvailableDestination(path.join(target, directoryName), false);
  const temporary = path.join(target, `.ra-publish-${randomUUID()}.tmp`);
  try {
    await mkdir(temporary);
    for (const file of files) {
      await using handle = await open(path.join(temporary, file.name), 'wx', 0o644);
      await handle.writeFile(file.bytes);
      await handle.sync();
    }
    // A stopped operation publishes nothing.
    if (signal?.aborted) throw new ParticipantError('operation_cancelled', '发布已取消。');
    await rename(temporary, destination);
  } catch (cause) {
    await rm(temporary, {recursive: true, force: true}).catch(() => undefined);
    if (cause instanceof ParticipantError) throw cause;
    throw new ParticipantError('storage_error', `发布目录写出失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  return {directoryPath: destination, fileCount: files.length, byteSize};
}
