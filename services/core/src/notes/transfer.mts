// Original core/notes/transfer.rs. Validated staging directory is renamed after all files/assets finish.
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {realpath, stat, access, mkdir, writeFile, copyFile, rm, rename} from 'node:fs/promises';
import path from 'node:path';
import type {AppStore} from '../storage/app-store.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {NoteTransferManager} from './transfer-manager.mts';
import {readText, jsonParse, type SqlRow} from './sql-values.mts';
const MAX_EXPORT_FILES = 2_000, MAX_EXPORT_TEXT_BYTES = 64 * 1024 * 1024;
interface NoteExportFile {readonly relativePath: string; readonly contents: string}
interface NoteExportAsset {readonly id: string; readonly relativePath: string}
export interface NoteExportRequest {readonly targetDirectory: string; readonly folderName: string; readonly manifestJson: string; readonly files: readonly NoteExportFile[]; readonly assets: readonly NoteExportAsset[]}
export interface NoteExportReport {readonly folderName: string; readonly fileCount: bigint; readonly assetCount: bigint}
export const NoteExportRequestSerde = defineSerde<NoteExportRequest>({kind: 'struct', denyUnknown: false, fields: {
  targetDirectory: {shape: {kind: 'string'}}, folderName: {shape: {kind: 'string'}}, manifestJson: {shape: {kind: 'string'}},
  files: {shape: {kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {
    relativePath: {shape: {kind: 'string'}}, contents: {shape: {kind: 'string'}},
  }}}}, assets: {shape: {kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {
    id: {shape: {kind: 'string'}}, relativePath: {shape: {kind: 'string'}},
  }}}},
}});
export const NoteExportReportSerde = defineSerde<NoteExportReport>({kind: 'struct', denyUnknown: false, fields: {
  folderName: {shape: {kind: 'string'}}, fileCount: {shape: {kind: 'usize'}}, assetCount: {shape: {kind: 'usize'}},
}});
export function safeRelativePath(value: string): string {
  const components = value.split(path.sep).filter(component => component !== '');
  // Rust Path::components drops trailing/repeated separators but retains a leading CurDir.
  if (value === '' || path.isAbsolute(value) || components.length === 0 || components.some((part, index) => part === '..' || part === '.' && index === 0)) throw new NotesError('InvalidInput', '导出相对路径无效');
  return value;
}
function validateRequest(request: NoteExportRequest): void {
  safeRelativePath(request.folderName);
  if (request.folderName.split(path.sep).filter(part => part !== '' && part !== '.').length !== 1) throw new NotesError('InvalidInput', '导出目录名称无效');
  if (request.files.length + request.assets.length > MAX_EXPORT_FILES || Buffer.byteLength(request.manifestJson) + request.files.reduce((size, file) => size + Buffer.byteLength(file.contents), 0) > MAX_EXPORT_TEXT_BYTES) throw new NotesError('InvalidInput', '导出内容超过 P0 安全上限');
  try {jsonParse(request.manifestJson);} catch {throw new NotesError('InvalidInput', '导出 manifest 无效');}
  for (const file of request.files) safeRelativePath(file.relativePath);
  for (const asset of request.assets) {safeRelativePath(asset.relativePath); if (!/^[0-9a-fA-F]{64}$/.test(asset.id)) throw new NotesError('InvalidInput', '导出附件 ID 无效');}
}
async function exists(filename: string): Promise<boolean> {try {await access(filename); return true;} catch {return false;}}
async function writeExport(store: AppStore, manager: NoteTransferManager, request: NoteExportRequest): Promise<NoteExportReport> {
  validateRequest(request); let target: string;
  try {target = await realpath(request.targetDirectory);} catch {throw new NotesError('InvalidInput', '所选导出目录不可用');}
  if (!(await stat(target)).isDirectory()) throw new NotesError('InvalidInput', '所选导出目标不是目录');
  const destination = path.join(target, request.folderName);
  if (await exists(destination)) throw new NotesError('InvalidInput', '同名导出目录已存在，不会覆盖');
  const temporary = path.join(target, `.note-export-${randomUUID()}.tmp`); await mkdir(temporary);
  try {
    manager.checkCancelled(); await writeFile(path.join(temporary, 'manifest.json'), request.manifestJson);
    for (const file of request.files) {
      manager.checkCancelled(); const output = path.join(temporary, safeRelativePath(file.relativePath));
      await mkdir(path.dirname(output), {recursive: true}); await writeFile(output, file.contents);
    }
    await store.query(async connection => {
      for (const asset of request.assets) {
        manager.checkCancelled(); const row = await connection.get('select relative_path from content_objects where sha256 = ?1', [asset.id]) as SqlRow | undefined;
        if (row === undefined) throw new NotesError('NotFound');
        const output = path.join(temporary, safeRelativePath(asset.relativePath)); await mkdir(path.dirname(output), {recursive: true});
        await copyFile(path.join(store.contentDirectory(), readText(row, 'relative_path')), output);
      }
    });
  } catch (cause) {await rm(temporary, {recursive: true, force: true}).catch(() => {}); throw cause;}
  await rename(temporary, destination);
  return {folderName: request.folderName, fileCount: BigInt(request.files.length + 1), assetCount: BigInt(request.assets.length)};
}
export function exportNotes(store: AppStore, manager: NoteTransferManager, request: NoteExportRequest): Promise<NoteExportReport> {
  return command(async () => {manager.begin(); try {return await store.blocking(owner => writeExport(owner, manager.clone(), request));} finally {manager.finish();}});
}
export function cancelNoteExport(manager: NoteTransferManager): boolean {return manager.cancel();}
