import {createHash, randomUUID} from 'node:crypto';
import {chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

interface FileHash {readonly path: string; readonly sha256: string; readonly mode: number}
interface Receipt {readonly version: 1; readonly configuration: string; readonly outputDirectory: string; readonly sources: readonly string[]; readonly outputs: readonly FileHash[]; readonly buildInfo: string}
interface Project {
  readonly root: string;
  readonly key: string;
  readonly configuration: string;
  readonly sourceDirectories: readonly string[];
  readonly outputDirectory: string;
  compile(buildInfo: string): void | Promise<void>;
  prepareResources?(): Promise<void>;
}
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const code = (cause: unknown, value: string): boolean => cause instanceof Error && 'code' in cause && cause.code === value;

async function files(directory: string, prefix = ''): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) result.push(...await files(path.join(directory, entry.name), relative + '/'));
    else if (entry.isFile()) result.push(relative);
    else throw new Error('CORE_BUILD_FILE_TYPE_INVALID: ' + relative);
  }
  return result.sort();
}
async function hashes(directory: string): Promise<FileHash[]> {
  const names = await files(directory), result: FileHash[] = [];
  for (let offset = 0; offset < names.length; offset += 32) {
    result.push(...await Promise.all(names.slice(offset, offset + 32).map(async file => {
      const location = path.join(directory, file);
      return {path: file, sha256: digest(await readFile(location)), mode: (await stat(location)).mode & 0o777};
    })));
  }
  return result;
}
async function sourceInventory(project: Project): Promise<string[]> {
  const result: string[] = [];
  for (const directory of project.sourceDirectories) {
    for (const file of await files(path.join(project.root, directory))) {
      result.push(directory + '/' + file);
    }
  }
  return result.sort();
}
/** Preserve unchanged resource bytes and timestamps alongside compiler output. */
export async function writeChanged(file: string, bytes: Uint8Array, mode?: number): Promise<void> {
  let changed = true;
  try {changed = !Buffer.from(await readFile(file)).equals(bytes);}
  catch (cause) {if (!code(cause, 'ENOENT')) throw cause;}
  if (changed) {await mkdir(path.dirname(file), {recursive: true}); await writeFile(file, bytes);}
  if (mode !== undefined && ((await stat(file)).mode & 0o777) !== mode) await chmod(file, mode);
}
export async function copyCoreResources(source: string, destination: string): Promise<void> {
  for (const file of await files(source)) {
    if (!/\.(?:[cm]?ts|tsx)$/u.test(file)) {
      const location = path.join(source, file);
      await writeChanged(path.join(destination, file), await readFile(location), (await stat(location)).mode & 0o777);
    }
  }
}

/** Compiler state is reusable only with the exact complete output it describes.
 * Inventories reset removed-source outputs; TypeScript tracks source/config and
 * declaration content changes. Cache data is never part of application runtime. */
export async function emitIncrementalProject(project: Project): Promise<{readonly reused: boolean; readonly elapsedMs: number}> {
  if (!/^[a-z0-9-]+$/u.test(project.key)) throw new Error('CORE_BUILD_CACHE_KEY_INVALID');
  const started = performance.now(), directory = path.join(project.root, '.cache/core-build');
  await mkdir(directory, {recursive: true});
  const receiptFile = path.join(directory, project.key + '.json');
  const buildInfo = path.join(directory, project.key + '.tsbuildinfo');
  const output = path.join(project.root, project.outputDirectory), sources = await sourceInventory(project);
  let reused = false;
  try {
    const receipt: unknown = JSON.parse(await readFile(receiptFile, 'utf8'));
    if (typeof receipt === 'object' && receipt !== null && 'version' in receipt && receipt.version === 1
      && 'configuration' in receipt && receipt.configuration === project.configuration
      && 'outputDirectory' in receipt && receipt.outputDirectory === project.outputDirectory
      && 'sources' in receipt && JSON.stringify(receipt.sources) === JSON.stringify(sources)
      && 'buildInfo' in receipt && receipt.buildInfo === digest(await readFile(buildInfo))
      && 'outputs' in receipt && JSON.stringify(receipt.outputs) === JSON.stringify(await hashes(output))) reused = true;
  } catch (cause) {if (!code(cause, 'ENOENT') && !(cause instanceof SyntaxError)) throw cause;}
  if (!reused) {
    await rm(output, {recursive: true, force: true});
    await rm(buildInfo, {force: true});
  }
  // A failing compiler never publishes a receipt or restarts a runtime. Retain
  // its nonzero status; the next invocation checks prior output before reuse.
  await project.compile(buildInfo);
  await project.prepareResources?.();
  const receipt: Receipt = {version: 1, configuration: project.configuration, outputDirectory: project.outputDirectory, sources,
    outputs: await hashes(output), buildInfo: digest(await readFile(buildInfo))};
  const temporary = receiptFile + '.' + randomUUID() + '.tmp';
  try {await writeFile(temporary, JSON.stringify(receipt) + '\n', {flag: 'wx'}); await rename(temporary, receiptFile);}
  finally {await rm(temporary, {force: true});}
  return {reused, elapsedMs: performance.now() - started};
}

/** Both clean and incremental Core builds own the same physical outputs. */
export async function withCoreBuildLock<T>(root: string, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const directory = path.join(root, '.cache/core-build'); await mkdir(directory, {recursive: true});
  const file = path.join(directory, 'build.lock');
  let owner;
  try {owner = await open(file, 'wx');}
  catch (cause) {if (code(cause, 'EEXIST')) throw new Error('CORE_BUILD_LOCK_PRESENT: ' + file, {cause}); throw cause;}
  const identity = await owner.stat();
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('CORE_BUILD_CANCELLED'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  let failed: {cause: unknown} | undefined;
  try {await owner.writeFile(JSON.stringify({pid: process.pid}) + '\n'); const result = await action(controller.signal); controller.signal.throwIfAborted(); return result;}
  catch (cause) {failed = {cause}; throw cause;}
  finally {
    try {
      await owner.close();
      const current = await stat(file);
      if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error('CORE_BUILD_LOCK_REPLACED');
      await rm(file);
    } catch (cleanup) {
      if (failed !== undefined) throw new AggregateError([failed.cause, cleanup], 'CORE_BUILD_LOCK_CLEANUP_FAILED', {cause: failed.cause});
      throw cleanup;
    } finally {
      process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    }
  }
}
