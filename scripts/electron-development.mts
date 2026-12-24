import {constants} from 'node:fs';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, open, readFile, realpath, rm, type FileHandle} from 'node:fs/promises';
import {createServer as createNetServer} from 'node:net';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer} from 'vite';
import {lockDescriptor} from '../packages/node-runtime/src/file-lock.mts';
import {buildDesktopDevelopmentGeneration} from './desktop-development-generation.mts';
import {desktopDevelopmentLauncher} from './desktop-development-launcher.mts';
import {DesktopDevelopmentSupervisor, type DevelopmentApplication} from './desktop-development-supervisor.mts';

const DEFAULT_DEVELOPMENT_PORT = 5173;
const PORT_PROBE_ATTEMPTS = 100;
const AUTO_PORT_LISTEN_RETRIES = 5;

async function tryBindDevelopmentPort(port: number): Promise<number | undefined> {
  const probe = createNetServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    const address = probe.address();
    return address !== null && typeof address !== 'string' ? address.port : undefined;
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && (cause.code === 'EADDRINUSE' || cause.code === 'EACCES')) return undefined;
    throw cause;
  } finally {
    await new Promise<void>(resolve => {
      if (!probe.listening) resolve();
      else probe.close(() => resolve());
    });
  }
}

/** Pick the first free loopback port starting from `preferred`, falling back
 * to an OS-assigned ephemeral port if the sequential range is occupied. */
export async function selectDevelopmentPort(preferred = DEFAULT_DEVELOPMENT_PORT, attempts = PORT_PROBE_ATTEMPTS): Promise<number> {
  for (let offset = 0; offset < attempts; offset += 1) {
    const candidate = preferred + offset;
    if (candidate > 65535) break;
    const bound = await tryBindDevelopmentPort(candidate);
    if (bound !== undefined) return bound;
  }
  const ephemeral = await tryBindDevelopmentPort(0);
  if (ephemeral === undefined) throw new Error('DESKTOP_DEV_PORT_UNAVAILABLE');
  return ephemeral;
}

function parseOptionalCdpPort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!/^\d{4,5}$/u.test(trimmed)) throw new Error('DESKTOP_DEV_CDP_PORT_INVALID');
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1024 || parsed > 65535) throw new Error('DESKTOP_DEV_CDP_PORT_INVALID');
  return parsed;
}

function isPortInUseError(cause: unknown): boolean {
  if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'EADDRINUSE') return true;
  return cause instanceof Error && /Port \d+ is already in use/u.test(cause.message);
}

export interface DevelopmentEvent {readonly kind: 'ready' | 'build-error'; readonly generation?: string; readonly processId?: number; readonly coreProcessId?: number; readonly launchStartedAtMs?: number; readonly coreReadyAtMs?: number; readonly message?: string}
export interface ElectronDevelopmentOptions {
  readonly root?: string;
  readonly profile?: string;
  readonly port?: number;
  readonly verify?: boolean;
  readonly onEvent?: (event: DevelopmentEvent) => void;
}

/** One advisory owner per shared development profile, across independent
 * supervisors (including separate side chats). The kernel releases it if a
 * supervisor is terminated before its normal close path runs. */
export async function acquireDevelopmentProfileLock(profile: string): Promise<FileHandle> {
  const file = await open(path.join(profile, '.supervisor.lock'), constants.O_RDWR | constants.O_CREAT, 0o600);
  try {await lockDescriptor(file.fd, 'exclusive', true); return file;}
  catch (cause) {await file.close(); throw Object.assign(new Error('DESKTOP_DEV_PROFILE_BUSY', {cause}), {code: 'DESKTOP_DEV_PROFILE_BUSY'});}
}

export async function startElectronDevelopment(options: ElectronDevelopmentOptions = {}) {
  const root = await realpath(options.root ?? fileURLToPath(new URL('../', import.meta.url)));
  const explicitPort = options.port;
  if (explicitPort !== undefined && (!Number.isSafeInteger(explicitPort) || explicitPort < 1024 || explicitPort > 65535)) {
    throw new Error('DESKTOP_DEV_PORT_INVALID');
  }
  const profile = path.resolve(options.profile ?? path.join(root, '.tmp/desktop-development/profile'));
  await mkdir(profile, {recursive: true});
  if (!(await realpath(profile)).startsWith(await realpath(path.join(root, '.tmp')) + path.sep)) throw new Error('DESKTOP_DEV_PROFILE_DENIED');
  const profileLock = await acquireDevelopmentProfileLock(profile);
  let metadata: {version: string};
  try {metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {version: string};}
  catch (cause) {await profileLock.close(); throw cause;}
  let port = explicitPort ?? await selectDevelopmentPort();
  let renderer = `http://127.0.0.1:${port}`;
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  const maxAttempts = explicitPort === undefined ? AUTO_PORT_LISTEN_RETRIES : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    renderer = `http://127.0.0.1:${port}`;
    let candidate: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      candidate = await createServer({root: path.join(root, 'apps/web'), configFile: path.join(root, 'apps/web/vite.config.ts'),
        mode: 'desktop-development', envDir: false, clearScreen: false, cacheDir: path.join(root, '.cache/vite-desktop-development'),
        define: {__APP_VERSION__: JSON.stringify(metadata.version)}, server: {host: '127.0.0.1', port, strictPort: true,
          cors: {origin: renderer}, ws: {host: '127.0.0.1', clientPort: port, protocol: 'ws'},
          fs: {deny: ['**/confidential/**', '**/.git/**', '**/.env*', '**/*.{crt,pem}', '**/id_rsa*']},
          watch: {ignored: ['**/.tmp/**', '**/.cache/**']},
        }});
      await candidate.listen();
      server = candidate;
      break;
    } catch (cause) {
      await candidate?.close();
      if (explicitPort === undefined && attempt + 1 < maxAttempts && isPortInUseError(cause)) {
        port = await selectDevelopmentPort(port + 1);
        continue;
      }
      await profileLock.close();
      throw cause;
    }
  }
  if (server === undefined) {await profileLock.close(); throw new Error('DESKTOP_DEV_PORT_UNAVAILABLE');}
  if (explicitPort === undefined && port !== DEFAULT_DEVELOPMENT_PORT) {
    console.log(`[desktop-development] port ${DEFAULT_DEVELOPMENT_PORT} in use; using ${renderer}`);
  }
  const activeServer = server;
  const finished = Promise.withResolvers<number>();
  let check: ((action: string, pageId?: string, payload?: Record<string, unknown>) => Promise<unknown>) | undefined;
  let closing: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined, sdkTimer: ReturnType<typeof setTimeout> | undefined;
  let sdkRestarting: Promise<void> | undefined, pendingSdkRestart = false, stopRequested = false;
  const emit = (event: DevelopmentEvent) => {console.log('[desktop-development] ' + JSON.stringify(event)); options.onEvent?.(event);};
  const supervisor = new DesktopDevelopmentSupervisor<string>({
    build: () => buildDesktopDevelopmentGeneration(root),
    discard: generation => rm(generation, {recursive: true, force: true}),
    report: cause => emit({kind: 'build-error', message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_BUILD_FAILED'}),
    async launch(generation): Promise<DevelopmentApplication> {
      const executable = await desktopDevelopmentLauncher(root, generation);
      const launchStartedAtMs = Date.now();
      // The market offers packages for installation. It is never scanned as a
      // directory of unpacked plugins. A market service can be tried instead.
      const service = process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY === undefined && process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_URL !== undefined;
      const pluginMarket = path.resolve(process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY ?? path.join(root, 'dist/plugins'));
      if (!service) await mkdir(pluginMarket, {recursive: true});
      const environment: NodeJS.ProcessEnv = {...process.env, RA_DEVELOPMENT_DATA_DIRECTORY: profile,
        RA_DESKTOP_DEVELOPMENT_GENERATION: generation, RA_DESKTOP_RENDERER_URL: renderer,
        RESEARCH_ASSISTANT_DEVELOPMENT_LAUNCH_STARTED_AT: String(launchStartedAtMs),
        RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: path.join(profile, 'data'),
        RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY: path.join(profile, 'plugins'),
        ...(service ? {} : {RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY: pluginMarket}), ORT_DISABLE_TELEMETRY: '1'};
      delete environment.ELECTRON_RUN_AS_NODE; delete environment.RA_MIGRATION_VERIFY;
      const cdpPort = parseOptionalCdpPort(process.env.RA_DESKTOP_CDP_PORT);
      if (cdpPort !== undefined) {
        console.log(`[desktop-development] remote debugging enabled on http://127.0.0.1:${cdpPort}`);
      }
      const child = spawn(executable, [
        ...(cdpPort === undefined ? [] : [`--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1']),
        generation,
        '--desktop-development',
        ...(options.verify ? ['--verify-desktop-development'] : []),
      ],
        {cwd: root, env: environment, detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
      const ready = Promise.withResolvers<void>(), exit = Promise.withResolvers<number>();
      const checks = new Map<string, {resolve(value: unknown): void; reject(cause: unknown): void}>();
      const quits = new Map<string, {resolve(): void; reject(cause: unknown): void}>();
      check = (action, pageId, payload) => {
        if (!options.verify) return Promise.reject(new Error('DESKTOP_DEV_CHECK_DISABLED'));
        return new Promise((resolve, reject) => {
          const id = randomUUID(); checks.set(id, {resolve, reject});
          child.send({kind: 'development-check', id, action, ...(pageId === undefined ? {} : {pageId}), ...payload}, cause => {if (cause) {checks.delete(id); reject(cause);}});
        });
      };
      let requested = false;
      child.once('error', cause => {ready.reject(cause); exit.resolve(1); finished.resolve(1);});
      child.once('exit', (code, signal) => {
        const status = code ?? 1; exit.resolve(status);
        ready.reject(new Error(`DESKTOP_DEV_ELECTRON_EXITED: ${code ?? signal}`));
        for (const request of checks.values()) request.reject(new Error('DESKTOP_DEV_CHECK_PROCESS_EXITED')); checks.clear();
        for (const request of quits.values()) {if (status === 0 && requested) request.resolve(); else request.reject(new Error('DESKTOP_DEV_QUIT_PROCESS_EXITED: ' + status));} quits.clear();
        if (!requested || stopRequested) finished.resolve(status);
      });
      child.on('message', (value: unknown) => {
        if (value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'development-quit-result' && 'id' in value && typeof value.id === 'string') {
          const request = quits.get(value.id); quits.delete(value.id);
          if ('ok' in value && value.ok === true) request?.resolve();
          else request?.reject(new Error('message' in value && typeof value.message === 'string' ? value.message : 'DESKTOP_DEV_QUIT_FAILED'));
          return;
        }
        if (value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'development-check-result' && 'id' in value && typeof value.id === 'string') {
          const request = checks.get(value.id); checks.delete(value.id);
          if (value !== null && 'ok' in value && value.ok === true && 'result' in value) request?.resolve(value.result);
          else request?.reject(new Error('message' in value && typeof value.message === 'string' ? value.message : 'DESKTOP_DEV_CHECK_FAILED'));
          return;
        }
        if (value === null || typeof value !== 'object' || !('kind' in value) || value.kind !== 'development-ready'
          || !('processId' in value) || typeof value.processId !== 'number' || !('coreProcessId' in value) || typeof value.coreProcessId !== 'number'
          || !('launchStartedAtMs' in value) || typeof value.launchStartedAtMs !== 'number'
          || !('coreReadyAtMs' in value) || typeof value.coreReadyAtMs !== 'number') return;
        emit({kind: 'ready', generation, processId: value.processId, coreProcessId: value.coreProcessId,
          launchStartedAtMs: value.launchStartedAtMs, coreReadyAtMs: value.coreReadyAtMs}); ready.resolve();
      });
      await ready.promise;
      return {exited: exit.promise, async requestQuit() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        requested = true;
        await new Promise<void>((resolve, reject) => {
          const id = randomUUID(); quits.set(id, {resolve, reject});
          child.send({kind: 'development-quit', id}, cause => {if (cause) {quits.delete(id); reject(cause);}});
        });
      }};
    },
  });
  const roots = ['services/core/src', 'services/core/package.json', 'services/core/tsconfig.json', 'services/core/tsconfig.build.json',
    'apps/desktop/src', 'apps/desktop/tsconfig.json', 'tsconfig.node.json', 'tsconfig.base.json',
    ...['packages/node-runtime', 'packages/agent-core', 'packages/data-runtime', 'packages/tiny-skia'].flatMap(directory => [directory + '/src', directory + '/package.json', directory + '/tsconfig.json', directory + '/tsconfig.build.json']),
    'packages/workbench-capabilities'];
  const selected = roots.map(file => path.join(root, file));
  const sdkWatchFiles = ['.dependencies/sdk/sdk-artifacts.json', '.dependencies/sdk/installation.json', '.dependencies/sdk/tooling/runtime-sdk-surface.json']
    .map(file => path.join(root, file));
  const runSdkRestart = async (): Promise<void> => {
    if (closing !== undefined) return;
    if (sdkRestarting !== undefined) {
      pendingSdkRestart = true;
      return sdkRestarting;
    }
    const operation = (async () => {
      try {
        console.log('[desktop-development] local SDK sync detected; restarting Vite dev server with refreshed dependency optimization');
        await activeServer.restart(true);
        if (closing !== undefined) return;
        attachWatchers();
        supervisor.rebuild();
      } catch (cause) {
        emit({kind: 'build-error', message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_SDK_RESTART_FAILED'});
      }
    })();
    sdkRestarting = operation;
    try {await operation;}
    finally {
      if (sdkRestarting === operation) sdkRestarting = undefined;
      if (pendingSdkRestart && closing === undefined) {
        pendingSdkRestart = false;
        void runSdkRestart();
      }
    }
  };
  const changed = (file: string) => {
    if (closing !== undefined) return;
    if (sdkWatchFiles.includes(file)) {
      if (sdkTimer !== undefined) clearTimeout(sdkTimer);
      sdkTimer = setTimeout(() => {sdkTimer = undefined; void runSdkRestart();}, 300);
      return;
    }
    if (!selected.some(rootPath => file === rootPath || file.startsWith(rootPath + path.sep))) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {timer = undefined; supervisor.rebuild();}, 120);
  };
  const attachWatchers = () => {
    activeServer.watcher.add([...selected, ...sdkWatchFiles]);
    activeServer.watcher.on('all', (_event, file) => changed(path.resolve(file)));
  };
  attachWatchers();
  async function close(): Promise<void> {
    stopRequested = true;
    if (closing !== undefined) return closing;
    const operation = (async () => {
      if (timer !== undefined) clearTimeout(timer);
      if (sdkTimer !== undefined) clearTimeout(sdkTimer);
      pendingSdkRestart = false;
      if (sdkRestarting !== undefined) await sdkRestarting.catch(() => {});
      try {await supervisor.close(); await activeServer.close(); finished.resolve(0);}
      finally {await profileLock.close();}
    })();
    closing = operation;
    void operation.catch(() => {if (closing === operation) closing = undefined;});
    return operation;
  }
  try {supervisor.rebuild();}
  catch (cause) {await activeServer.close(); await profileLock.close(); throw cause;}
  return {finished: finished.promise, close, server: activeServer, profile, port, renderer,
    verify: (action: string, pageId?: string, payload?: Record<string, unknown>) => check?.(action, pageId, payload) ?? Promise.reject(new Error('DESKTOP_DEV_CHECK_NOT_READY'))};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.length !== 2) throw new Error('DESKTOP_DEV_ARGUMENT_INVALID');
  const owner = await startElectronDevelopment();
  const stop = () => {void owner.close().catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_DEV_STOP_FAILED'));};
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  try {process.exitCode = await owner.finished; await owner.close();}
  finally {process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);}
}
