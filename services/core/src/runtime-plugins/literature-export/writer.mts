// Original writer.rs. Exclusive synced files, original temporary directory and rename publication.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {randomUUID} from 'node:crypto';
import {MAX_EXPORT_BYTES, type PreparedResearchExportV1} from '@research-assistant/workbench-backend-sdk/research-export';
import {ResearchExportError, type ResearchExportReport} from './index.mts';
import type {ResearchExportManager} from './manager.mts';
export async function writeExport(targetDirectory: string, bundle: PreparedResearchExportV1, manager: ResearchExportManager): Promise<ResearchExportReport> {
  manager.checkCancelled(); let target: string; try {target = await fs.realpath(targetDirectory);} catch {throw new ResearchExportError('InvalidTarget');} let valid: boolean; try {valid = (await fs.stat(target)).isDirectory();} catch {valid = false;} if (!valid) throw new ResearchExportError('InvalidTarget');
  const manifest = Buffer.from(bundle.manifestJson), markdown = Buffer.from(bundle.markdown); if (manifest.length + markdown.length > MAX_EXPORT_BYTES) throw new ResearchExportError('TooLarge'); const folderName = exportFolderName(bundle.exportedAt), destination = path.join(target, folderName); let exists = false; try {await fs.stat(destination); exists = true;} catch {} if (exists) throw new ResearchExportError('DestinationExists');
  const temporary = path.join(target, `.research-export-${randomUUID()}.tmp`); try {await fs.mkdir(temporary);} catch (cause) {throw new ResearchExportError('Io', cause);}
  try {await writeNew(path.join(temporary, 'manifest.json'), manifest); manager.checkCancelled(); await writeNew(path.join(temporary, 'research-knowledge.md'), markdown); manager.checkCancelled(); await fs.rename(temporary, destination);} catch (cause) {await fs.rm(temporary, {recursive: true, force: true}).catch(() => {}); throw cause instanceof ResearchExportError ? cause : new ResearchExportError('Io', cause);}
  return {folderName, fileCount: 2n, objectCount: bundle.objectCount, sourceCount: bundle.sourceCount};
}
async function writeNew(filePath: string, bytes: Uint8Array): Promise<void> {let file; try {file = await fs.open(filePath, 'wx'); await file.writeFile(bytes); await file.sync();} catch (cause) {throw new ResearchExportError('Io', cause);} finally {if (file !== undefined) await file.close().catch(() => {});}}
function exportFolderName(exportedAt: string): string {return 'research-assistant-knowledge-' + [...exportedAt].map(value => value === ':' || value === '.' ? '-' : value).join('');}
