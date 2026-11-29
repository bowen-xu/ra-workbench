import {execFile, execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {startElectronDevelopment, type DevelopmentEvent} from './electron-development.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const execFileAsync = promisify(execFile);
const samples = Number.parseInt(process.env.RA_STARTUP_SAMPLES ?? '5', 10);
if (!Number.isSafeInteger(samples) || samples < 3 || samples > 20) throw new Error('ELECTRON_STARTUP_SAMPLE_COUNT_INVALID');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('ELECTRON_STARTUP_PLATFORM_UNVERIFIED');

const preparationStarted = performance.now();
execFileSync(process.execPath, ['scripts/bundle-development.mts'], {cwd: root, stdio: 'ignore', env: {...process.env, CI: '1'}});
const preparationMs = performance.now() - preparationStarted;
const directory = path.join(root, '.tmp/stages-3/electron-startup'); await mkdir(directory, {recursive: true});

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => {
      const address = server.address(); if (address === null || typeof address === 'string') {server.close(); reject(new Error('ELECTRON_STARTUP_PORT_MISSING')); return;}
      server.close(cause => cause ? reject(cause) : resolve(address.port));
    });
  });
}

async function prepareProfile(profile: string): Promise<void> {
  const initialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
    paths: {data: path.join(profile, 'data'), configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'),
      resources: path.join(root, '.tmp/Research Assistant Dev.app/Contents/Resources/app'), development: profile}};
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify(initialization));
  const script = path.join(profile, 'prepare.mjs');
  await writeFile(script, `
    import {BootstrapResources} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/app/bootstrap-resources.mjs')).href)};
    import {sources} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/app/core-sources.mjs')).href)};
    import {RuntimeEvents} from ${JSON.stringify(pathToFileURL(path.join(root, 'services/core/lib/src/runtime-events.mjs')).href)};
    const options=${JSON.stringify(initialization)}, application={...options,appDataDirectory:()=>options.paths.data,appConfigurationDirectory:()=>options.paths.configuration,runtimeEvents:new RuntimeEvents(()=>undefined)};
    await using resources=new BootstrapResources();const store=await resources.openStore(application,sources()),database=await store.connection();
    try{await database.raw.run('update docling_settings set enabled=0 where id=1');}finally{await database.close();}
  `);
  const environment: NodeJS.ProcessEnv = {...process.env, RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: initialization.paths.data,
    RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY: path.join(profile, 'plugins'), ORT_DISABLE_TELEMETRY: '1'};
  delete environment.RESEARCH_ASSISTANT_SQLITE_LIBRARY; delete environment.RESEARCH_ASSISTANT_CREDENTIALS_PATH;
  execFileSync(process.execPath, ['--no-experimental-strip-types', script], {cwd: root, env: environment, stdio: 'ignore'});
}

async function directoryBytes(directory: string): Promise<number> {
  let total = 0; for (const entry of await readdir(directory, {withFileTypes: true})) {const target = path.join(directory, entry.name); if (entry.isDirectory()) total += await directoryBytes(target); else if (entry.isFile()) total += (await stat(target)).size;}
  return total;
}
interface ProcessTreeSample {readonly processCount: number; readonly rssBytes: number; readonly virtualBytes: number;}
async function processTreeSample(rootPid: number | undefined): Promise<ProcessTreeSample | undefined> {
  if (rootPid === undefined) return undefined;
  try {
    const {stdout} = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,vsz='], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
    const rows = new Map<number, {readonly parent: number; readonly rss: number; readonly virtual: number}>();
    for (const line of stdout.split('\n')) {
      const fields = line.trim().split(/\s+/u); if (fields.length < 4) continue;
      const pid = Number(fields[0]), parent = Number(fields[1]), rss = Number(fields[2]), virtual = Number(fields[3]);
      if ([pid, parent, rss, virtual].every(Number.isSafeInteger)) rows.set(pid, {parent, rss: rss * 1024, virtual: virtual * 1024});
    }
    const descendants = new Set<number>([rootPid]);
    let changed = true;
    while (changed) {changed = false; for (const [pid, row] of rows) if (descendants.has(row.parent) && !descendants.has(pid)) {descendants.add(pid); changed = true;}}
    let rssBytes = 0, virtualBytes = 0, processCount = 0;
    for (const pid of descendants) {const row = rows.get(pid); if (!row) continue; processCount++; rssBytes += row.rss; virtualBytes += row.virtual;}
    return {processCount, rssBytes, virtualBytes};
  } catch {return undefined;}
}
async function oneSample(): Promise<{readonly supervisorPreparationMs: number; readonly coreReadyMs: number; readonly rendererMountedMs: number; readonly noteEditableMs: number; readonly gracefulExitMs: number; readonly mainRssBytes: number; readonly mainHeapUsedBytes: number; readonly profileBytes: number; readonly processTreePeak: ProcessTreeSample; readonly processTreeSamples: number}> {
  const profile = await mkdtemp(path.join(directory, 'profile-')); let owner: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
  let rootPid: number | undefined, sampling = true;
  const processSamples: ProcessTreeSample[] = [];
  const sampler = (async () => {while (sampling) {const sample = await processTreeSample(rootPid); if (sample !== undefined) processSamples.push(sample); await sleep(100);}})();
  try {
    await prepareProfile(profile); const port = await freePort(), started = performance.now(), startedWall = Date.now(); let ready: DevelopmentEvent | undefined;
    const event = Promise.withResolvers<DevelopmentEvent>();
    owner = await startElectronDevelopment({root, profile, port, verify: true, onEvent: value => {if (value.kind === 'ready') {rootPid = value.processId; ready = value; event.resolve(value);}}});
    await Promise.race([event.promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ELECTRON_STARTUP_READY_TIMEOUT')), 120_000))]);
    if (ready === undefined) throw new Error('ELECTRON_STARTUP_READY_MISSING');
    if (ready.launchStartedAtMs === undefined || ready.coreReadyAtMs === undefined) throw new Error('ELECTRON_STARTUP_TIMESTAMP_MISSING');
    const supervisorPreparationMs = ready.launchStartedAtMs - startedWall, coreReadyMs = ready.coreReadyAtMs - ready.launchStartedAtMs;
    await owner.verify('status'); const rendererMountedMs = Date.now() - ready.launchStartedAtMs;
    await owner.verify('note-editable'); const noteEditableMs = Date.now() - ready.launchStartedAtMs;
    const resources = await owner.verify('resource-usage') as {mainRssBytes: number; mainHeapUsedBytes: number};
    const profileBytes = await directoryBytes(profile);
    sampling = false; await sampler;
    const closing = performance.now(); await owner.close(); const gracefulExitMs = performance.now() - closing;
    const processTreePeak = processSamples.reduce<ProcessTreeSample>((peak, sample) => ({
      processCount: Math.max(peak.processCount, sample.processCount),
      rssBytes: Math.max(peak.rssBytes, sample.rssBytes), virtualBytes: Math.max(peak.virtualBytes, sample.virtualBytes),
    }), {processCount: 0, rssBytes: 0, virtualBytes: 0});
    return {supervisorPreparationMs, coreReadyMs, rendererMountedMs, noteEditableMs, gracefulExitMs,
      mainRssBytes: resources.mainRssBytes, mainHeapUsedBytes: resources.mainHeapUsedBytes, profileBytes,
      processTreePeak, processTreeSamples: processSamples.length};
  } finally {
    sampling = false; await sampler;
    if (owner !== undefined) await owner.close().catch(() => undefined);
    await rm(profile, {recursive: true, force: true});
  }
}

const samplesMs: Awaited<ReturnType<typeof oneSample>>[] = [];
for (let index = 0; index < samples; index += 1) samplesMs.push(await oneSample());
function percentile(values: readonly number[], p: number): number {const sorted = [...values].sort((a, b) => a - b); return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]!;}
const summarize = (values: readonly number[]) => ({minMs: Math.min(...values), p50Ms: percentile(values, .5), p95Ms: percentile(values, .95), maxMs: Math.max(...values)});
const result = {schemaVersion: 1, status: 'passed', date: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version,
  cpu: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length, preparationMs, samples: samplesMs,
  summary: {count: samples, supervisorPreparation: summarize(samplesMs.map(value => value.supervisorPreparationMs)), coreReady: summarize(samplesMs.map(value => value.coreReadyMs)),
    rendererMounted: summarize(samplesMs.map(value => value.rendererMountedMs)), noteEditable: summarize(samplesMs.map(value => value.noteEditableMs)),
    gracefulExit: summarize(samplesMs.map(value => value.gracefulExitMs)), mainRssBytes: summarize(samplesMs.map(value => value.mainRssBytes)),
    mainHeapUsedBytes: summarize(samplesMs.map(value => value.mainHeapUsedBytes)), profileBytes: summarize(samplesMs.map(value => value.profileBytes)),
    processTreePeakRssBytes: summarize(samplesMs.map(value => value.processTreePeak.rssBytes)),
    processTreePeakVirtualBytes: summarize(samplesMs.map(value => value.processTreePeak.virtualBytes)),
    processTreePeakCount: summarize(samplesMs.map(value => value.processTreePeak.processCount)),
    processTreeSampleCount: summarize(samplesMs.map(value => value.processTreeSamples))}};
console.log(JSON.stringify(result));
