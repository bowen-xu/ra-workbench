// Streaming JSON payload reader shared by active native host profiles.
import path from 'node:path';
import {constants, readSync} from 'node:fs';
import {open} from 'node:fs/promises';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {readJson, PayloadError} from '@research-assistant/workbench-backend-sdk/streaming-payload';
import type {SnapshotRef} from '@research-assistant/workbench-backend-sdk/native-snapshot';
import {NativeHostError} from '../diagnostics.mts';
import type {NativeProfile} from '../profile.mts';
import {deadline, NativeWaitTimeout} from '../owned-task.mts';
import type {NativeHost} from '../transport.mts';

function ioKind(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return code === 'ENOENT' ? 'NotFound' : code === 'EACCES' || code === 'EPERM' ? 'PermissionDenied' : code === 'EISDIR' ? 'IsADirectory' : code === 'ELOOP' ? 'FilesystemLoop' : 'Other';
}

export async function readPayload<T>(directory: string, reference: SnapshotRef, profile: NativeProfile, label: string, codec: Serde<T>): Promise<T> {
  const invalid = () => NativeHostError.forProfile(profile, 'plugin_host_payload_invalid', `${label}的内容、长度或摘要无效。`).package(reference.packageKey);
  const ioFailure = (cause: unknown) => {const error = invalid(); error.message = `${label}读取失败：${ioKind(cause)}`; return error;};
  let file; try {file = await open(path.join(directory, reference.relativeHandle), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);} catch (cause) {throw ioFailure(cause);}
  try {
    let metadata; try {metadata = await file.stat({bigint: true});} catch (cause) {throw ioFailure(cause);}
    if (!metadata.isFile() || metadata.size !== reference.byteSize) throw invalid();
    try {return readJson({read(buffer) {try {return readSync(file.fd, buffer);} catch (cause) {throw Object.assign(new Error('native payload read'), {kind: ioKind(cause)});}}}, reference.byteSize, reference.sha256, codec);}
    catch (cause) {
      const error = invalid(); if (cause instanceof PayloadError) {
        const failure = cause.failure;
        if (failure.kind === 'Io' || failure.kind === 'Invalid' && failure.ioKind !== null) error.message = `${label}读取失败：${failure.ioKind}`;
        else if (failure.kind === 'Invalid') error.message = `${label}解析失败：${failure.category}（行${failure.line}，列${failure.column}）。`;
      }
      throw error;
    }
  } finally {await file.close();}
}

export async function finishPayloadRead(host: NativeHost): Promise<void> {
  const task = host.outputReading; if (task === null) return;
  try {await deadline(2000, signal => task.take(signal)); host.outputReading = null;}
  catch (cause) {host.outputReading = null; if (cause instanceof NativeWaitTimeout) {task.abort(); host.inputCleanup.record('TimedOut');} else host.inputCleanup.record('Other');}
}
