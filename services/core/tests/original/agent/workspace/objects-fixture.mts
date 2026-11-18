// Original workspace/objects/tests.rs fixture/version. Real object and directory owners.
import {randomUUID, createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {ProposalObjects} from '../../../../src/agent/workspace/objects.mts';
import {LeaseError} from '../../../../src/agent/workspace.mts';
import type {FileVersion} from '@research-assistant/agent-core/workspace';
export {fs, path, ProposalObjects, LeaseError};
export const bytes = (value: string | Uint8Array): Buffer => Buffer.from(value);
export function version(value: string | Uint8Array): FileVersion {const data = bytes(value); return {sha256: createHash('sha256').update(data).digest('hex'), byte_size: BigInt(data.length), executable: true};}
export const error = (code: LeaseError['code']) => (cause: unknown): boolean => cause instanceof LeaseError && cause.code === code;
export class Fixture implements AsyncDisposable {
  private readonly opened: ProposalObjects[] = [];
  private constructor(readonly root: string) {}
  static async new(): Promise<Fixture> {const root = path.join(tmpdir(), `agent-proposal-objects-${randomUUID()}`); await fs.mkdir(root); return new Fixture(await fs.realpath(root));}
  join(relative: string): string {return path.join(this.root, relative);}
  async objects(): Promise<ProposalObjects> {const objects = await ProposalObjects.open(this.root); this.opened.push(objects); return objects;}
  async [Symbol.asyncDispose](): Promise<void> {for (const owner of this.opened.reverse()) await owner.close(); await fs.rm(this.root, {recursive: true});}
}
