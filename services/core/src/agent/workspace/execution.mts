// Original workspace/execution.rs, c54f796: persistent writer marker is outside the sandbox writable work directory.
import type { BigIntStats } from 'node:fs';
import { v4 as newUuid } from '../../runtime/uuid.mts';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory, NativeFile } from '../instructions/directory.mts';
import { ProcessError, ProcessSession, SupervisedProcess, type ProcessSpec, type ProcessLimits, type TerminalSize, type ProcessOutcome, type ProcessRetention } from '../process.mts';
import { LeaseError } from '../workspace.mts';
import { OwnershipLock, present } from './lease.mts';
import * as storage from './storage.mts';

export const MARKER = 'execution.json';

export class WorkspaceExecution implements ProcessRetention, AsyncDisposable {
  #closed = false;
  constructor(readonly directory: Directory, readonly lock: OwnershipLock, readonly marker: NativeFile, readonly work: string, readonly workIdentity: readonly [bigint, bigint]) { }
  static async begin(directory: Directory, lock: OwnershipLock, work: string): Promise<WorkspaceExecution> {
    try {
      if (await present(directory, MARKER))
        throw new LeaseError('Busy');
      const opened = await Directory.root(work);
      let workIdentity;
      try {
        workIdentity = await opened.identity();
      } finally {
        await opened.close();
      }
      let bytes;
      try {
        bytes = encodeCanonicalJsonValue({ schemaVersion: 1, executionId: newUuid() });
      } catch {
        throw new LeaseError('Invalid');
      }
      const marker = await storage.createFile(directory, MARKER, bytes, false);
      return new WorkspaceExecution(directory, lock, marker, work, workIdentity);
    } catch (cause) {
      await lock[Symbol.asyncDispose]();
      throw LeaseError.from(cause);
    }
  }
  workingDirectory(): string {
    return this.work;
  }
  async spawn(spec: ProcessSpec, limits: ProcessLimits, terminal: TerminalSize | null): Promise<ProcessSession> {
    await this.validateCwd(spec);
    return ProcessSession.spawnRetained(spec, limits, terminal, this);
  }
  async spawnHook(spec: ProcessSpec, limits: ProcessLimits) {
    await this.validateCwd(spec);
    const [process, input] = await SupervisedProcess.spawn(spec, limits);
    return [process.retain(this), input] as const;
  }
  async validateCwd(spec: ProcessSpec): Promise<void> {
    let actual: readonly [bigint, bigint] | null = null;
    let opened;
    try {
      opened = await Directory.root(this.work);
      actual = await opened.identity();
    } catch { }
    finally {
      await opened?.close();
    }
    if (spec.directory !== this.work || !ownedValueEqual(actual, this.workIdentity)) {
      throw new ProcessError('Invalid');
    }
  }
  async releaseAfterExit(outcome: ProcessOutcome): Promise<void> {
    if (!outcome.drained || outcome.exit === null)
      throw new LeaseError('Incomplete');
    const currentFile = await this.directory.configFile(MARKER);
    if (currentFile === null)
      throw new LeaseError('Conflict');
    let current;
    try {
      current = await currentFile.stat({ bigint: true }) as BigIntStats;
    } finally {
      await currentFile.close();
    }
    const held = await this.marker.stat({ bigint: true }) as BigIntStats;
    if (current.dev !== held.dev || current.ino !== held.ino) {
      throw new LeaseError('Conflict');
    }
    await storage.unlinkFile(this.directory, Buffer.from(MARKER));
    await storage.sync(this.directory);
  }
  async release(outcome: ProcessOutcome): Promise<void> {
    try {
      await this.releaseAfterExit(outcome);
    } catch {
      throw new ProcessError('ResourceRelease');
    } finally {
      await this.close();
    }
  }
  async close(): Promise<void> {
    if (this.#closed)
      return;
    this.#closed = true;
    try {
      await this.marker.close();
      await this.directory.close();
    } finally {
      await this.lock[Symbol.asyncDispose]();
    }
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}
