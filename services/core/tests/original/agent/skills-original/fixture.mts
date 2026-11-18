/** Original skill TempDir / write fixtures and exact nested error variants. */
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {SkillError} from '@research-assistant/agent-core/skills';
import {InstructionReadError} from '../../../../src/agent/instructions.mts';
import {SkillReadError} from '../../../../src/agent/skills/files.mts';
import {temporaryDirectory} from '../../platform/service-original-fixture.mts';
export {SkillError, InstructionReadError, SkillReadError};
export {mkfifo} from '../../runtime-plugins/native/staging-platform-node.mts';
export const unix = {skip: process.platform === 'win32'};
export const allow = () => {};
export async function canonicalDirectory(t: TestContext): Promise<string> {return fs.realpath(await temporaryDirectory(t));}
export async function writeProofread(root: string, body: string): Promise<void> {await fs.mkdir(path.join(root, 'proofread'), {recursive: true}); await fs.writeFile(path.join(root, 'proofread/SKILL.md'), `---\ndescription: Review prose\n---\n${body}`);}
export async function skill(root: string, folder: string): Promise<void> {await fs.mkdir(path.join(root, folder), {recursive: true}); await fs.writeFile(path.join(root, folder, 'SKILL.md'), '---\ndescription: Review\n---\nBody');}
export function instructionFailure(kind: 'Unauthorized' | 'Budget') {return (cause: unknown): boolean => cause instanceof SkillReadError && cause.kind === 'Read' && cause.original instanceof InstructionReadError && cause.original.kind === kind;}
export function selectionFailure(code: 'Stale' | 'ExplicitRequired' | 'Budget') {return (cause: unknown): boolean => cause instanceof SkillReadError && cause.kind === 'Selection' && cause.original instanceof SkillError && cause.original.code === code;}
export function missing(cause: unknown): boolean {return cause instanceof SkillReadError && cause.kind === 'NotFound';}
