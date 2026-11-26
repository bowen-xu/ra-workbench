import {lstat, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

export interface UpdateInstallPaths {readonly root: string; readonly current: string; readonly candidate: string; readonly backup: string}
export interface UpdateInstallReceipt {readonly root: string; readonly current: string; readonly candidate: string; readonly backup: string}
interface Journal {readonly phase: 'prepared' | 'swapped' | 'launching'; readonly current: string; readonly candidate: string; readonly backup: string}

function child(root: string, value: string): boolean {
  const parent = path.resolve(root), resolved = path.resolve(value);
  return path.dirname(resolved) === parent && resolved !== parent;
}

/** Resolve the sibling directory that owns an application bundle. This keeps
 * startup recovery independent of Electron's main-process updater module. */
export function installRootFromExecutable(executable: string): string {
  let candidate = path.resolve(executable);
  for (let index = 0; index < 5; index += 1) {
    if (candidate.endsWith('.app')) return path.dirname(candidate);
    candidate = path.dirname(candidate);
  }
  throw new Error('UPDATER_CURRENT_APP_INVALID');
}
async function directory(value: string, code: string): Promise<void> {
  const info = await lstat(value).catch(() => null);
  if (info === null || !info.isDirectory() || info.isSymbolicLink()) throw new Error(code);
}
function journalPath(paths: UpdateInstallPaths): string {return path.join(paths.root, '.update-install.json');}
function validatePaths(paths: UpdateInstallPaths): void {
  if (!path.isAbsolute(paths.root) || !child(paths.root, paths.current) || !child(paths.root, paths.candidate) || !child(paths.root, paths.backup)
    || new Set([paths.current, paths.candidate, paths.backup]).size !== 3) throw new Error('UPDATER_INSTALL_PATH_INVALID');
}
async function writeJournal(paths: UpdateInstallPaths, phase: Journal['phase']): Promise<void> {
  const target = journalPath(paths), temporary = `${target}.tmp`;
  await writeFile(temporary, JSON.stringify({phase, current: paths.current, candidate: paths.candidate, backup: paths.backup}) + '\n', {flag: 'wx'});
  await rename(temporary, target);
}
async function readJournal(root: string): Promise<Journal | null> {
  const target = path.join(root, '.update-install.json');
  let value: unknown;
  try {value = JSON.parse(await readFile(target, 'utf8'));} catch {return null;}
  if (value === null || typeof value !== 'object' || !('phase' in value) || !('current' in value) || !('candidate' in value) || !('backup' in value)
    || (value.phase !== 'prepared' && value.phase !== 'swapped' && value.phase !== 'launching')
    || typeof value.current !== 'string' || typeof value.candidate !== 'string' || typeof value.backup !== 'string') {
    throw new Error('UPDATER_INSTALL_JOURNAL_INVALID');
  }
  return value as Journal;
}

/** Atomically swaps a staged unpacked application directory and retains the old
 * directory until the caller confirms the new process. The running Electron
 * app must provide a path it is allowed to replace; this module never claims
 * that a signed archive has been installed by itself. */
export async function installDirectory(paths: UpdateInstallPaths): Promise<UpdateInstallReceipt> {
  validatePaths(paths); await mkdir(paths.root, {recursive: true}); await directory(paths.current, 'UPDATER_CURRENT_APP_MISSING'); await directory(paths.candidate, 'UPDATER_CANDIDATE_APP_INVALID');
  if (await lstat(paths.backup).catch(() => null) !== null || await lstat(journalPath(paths)).catch(() => null) !== null) throw new Error('UPDATER_INSTALL_TRANSACTION_BUSY');
  await writeJournal(paths, 'prepared');
  try {await rename(paths.current, paths.backup); await writeJournal(paths, 'swapped'); await rename(paths.candidate, paths.current); return paths;}
  catch (cause) {await recoverDirectory(paths).catch(() => undefined); throw cause;}
}

/** Confirm the new app and remove the retained old directory and journal. */
export async function confirmDirectory(receipt: UpdateInstallReceipt): Promise<void> {
  validatePaths(receipt); await directory(receipt.current, 'UPDATER_CURRENT_APP_MISSING'); await directory(receipt.backup, 'UPDATER_BACKUP_APP_MISSING');
  await rm(receipt.backup, {recursive: true, force: false}); await rm(journalPath(receipt), {force: true});
}

/** Restore the retained old app after a failed launch or health check. */
export async function rollbackDirectory(receipt: UpdateInstallReceipt): Promise<void> {
  validatePaths(receipt); await directory(receipt.backup, 'UPDATER_BACKUP_APP_MISSING');
  const failed = `${receipt.current}.failed-${process.pid}`;
  if (await lstat(receipt.current).catch(() => null) !== null) await rename(receipt.current, failed);
  try {await rename(receipt.backup, receipt.current); await rm(failed, {recursive: true, force: true}); await rm(journalPath(receipt), {force: true});}
  catch (cause) {if (await lstat(failed).catch(() => null) !== null && await lstat(receipt.current).catch(() => null) === null) await rename(failed, receipt.current).catch(() => undefined); throw cause;}
}

/** Recover a transaction left by a crashed installer before confirmation. */
export async function recoverDirectory(root: string | UpdateInstallPaths): Promise<'none' | 'rolledBack'> {
  const paths = typeof root === 'string' ? null : root, journal = await readJournal(typeof root === 'string' ? root : root.root); if (journal === null) return 'none';
  const selected: UpdateInstallPaths = paths ?? {root: typeof root === 'string' ? root : root.root, current: journal.current, candidate: journal.candidate, backup: journal.backup}; validatePaths(selected);
  if (await lstat(selected.backup).catch(() => null) === null) {
    await rm(selected.candidate, {recursive: true, force: true});
    await rm(journalPath(selected), {force: true}); return 'none';
  }
  const receipt: UpdateInstallReceipt = selected; await rollbackDirectory(receipt); return 'rolledBack';
}

/** Mark a swapped install as being tried by the next process. If the previous
 * process had already marked the same journal and then died, restore the old
 * app before allowing this process to continue. */
export async function beginPendingDirectory(root: string): Promise<'none' | 'marked' | 'rolledBack'> {
  const journal = await readJournal(root); if (journal === null) return 'none';
  const paths: UpdateInstallPaths = {root, current: journal.current, candidate: journal.candidate, backup: journal.backup}; validatePaths(paths);
  if (journal.phase === 'prepared') {await recoverDirectory(paths); return 'rolledBack';}
  if (journal.phase === 'launching') {await rollbackDirectory(paths); return 'rolledBack';}
  await writeJournal(paths, 'launching'); return 'marked';
}

/** Confirm a swap left by the previous process after the new app reached its
 * startup boundary. The journal is intentionally consumed only by the new
 * process; a failed installer remains recoverable instead of being reported
 * as a confirmed update. */
export async function confirmPendingDirectory(root: string): Promise<boolean> {
  const journal = await readJournal(root);
  if (journal === null) return false;
  await confirmDirectory({root, current: journal.current, candidate: journal.candidate, backup: journal.backup});
  return true;
}
