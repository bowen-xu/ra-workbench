// Original agent/git_version_commands.rs. Historical previews read the exact commit without an active-manuscript SQL query.
import {GitSha} from '@research-assistant/agent-core/git';
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/app-store.mts';
import {GitServiceError, GitWorkspaceService} from './git.mts';
export interface ReadFileRequest {manuscriptId: string; revision: string; relativePath: string;}
export interface HistoricalFile {schemaVersion: number; manuscriptId: string; revision: string; relativePath: string; kind: string; content: string | null; byteSize: bigint;}
export const ReadFileRequestSerde = defineSerde<ReadFileRequest>({kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}, revision: {shape: {kind: 'string'}}, relativePath: {shape: {kind: 'string'}}}});
export const HistoricalFileSerde = defineSerde<HistoricalFile>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, manuscriptId: {shape: {kind: 'uuid'}}, revision: {shape: {kind: 'string'}}, relativePath: {shape: {kind: 'string'}}, kind: {shape: {kind: 'string'}}, content: {shape: {kind: 'option', item: {kind: 'string'}}}, byteSize: {shape: {kind: 'usize'}}}});
export class HistoricalFileError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'ManuscriptNotFound' | 'NotAGitRepository' | 'FileNotFound' | 'GitUnavailable') {super(kind); this.name = 'HistoricalFileError';}
  toJSON(): string {return {InvalidInput: 'invalid_input', ManuscriptNotFound: 'manuscript_not_found', NotAGitRepository: 'not_a_git_repository', FileNotFound: 'file_not_found', GitUnavailable: 'git_unavailable'}[this.kind];}
}
async function readFile(store: AppStore, request: ReadFileRequest): Promise<HistoricalFile> {
  if (isNilUuid(request.manuscriptId)) throw new HistoricalFileError('InvalidInput');
  try {new GitSha(request.revision);} catch {throw new HistoricalFileError('InvalidInput');}
  if (Buffer.byteLength(request.relativePath) > 4096) throw new HistoricalFileError('InvalidInput');
  const sourceDirectory = store.writingSourceDirectory(); if (sourceDirectory == null) throw new HistoricalFileError('ManuscriptNotFound');
  let source; try {source = await sourceDirectory(store.manuscriptDirectory(), request.manuscriptId);} catch {throw new HistoricalFileError('ManuscriptNotFound');}
  const service = GitWorkspaceService.default(); let repository;
  try {repository = await service.inspect(source);} catch (cause) {throw new HistoricalFileError(cause instanceof GitServiceError && (cause.kind === 'Path' || cause.kind === 'Command') ? 'NotAGitRepository' : 'GitUnavailable');}
  let bytes; try {bytes = await service.showFile(repository, request.revision, request.relativePath);} catch (cause) {throw new HistoricalFileError(cause instanceof GitServiceError && cause.kind === 'Command' ? 'FileNotFound' : 'GitUnavailable');}
  let kind: string, content: string | null; try {content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); kind = 'text';} catch {kind = 'binary'; content = null;}
  return {schemaVersion: 1, manuscriptId: request.manuscriptId, revision: request.revision, relativePath: request.relativePath, kind, content, byteSize: BigInt(bytes.byteLength)};
}
export function agentReadManuscriptGitVersionFile(store: AppStore, request: ReadFileRequest): Promise<HistoricalFile> {return readFile(store.clone(), request);}

// Same Core bindings used by the original in-module regression tests.
export {readFile};
