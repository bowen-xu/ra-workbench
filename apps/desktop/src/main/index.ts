import {app, BrowserWindow, ipcMain, net, protocol, safeStorage, utilityProcess} from 'electron';
import {readFile, writeFile} from 'node:fs/promises';
import nodeModule from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {CoreProcess} from './core-process.js';
import type {DesktopProbe} from '../shared/desktop-protocol.js';
import {desktopEnvironment, isProductionDistribution} from './desktop-environment.js';

const applicationRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const rendererRoot = path.join(applicationRoot, 'renderer');
const startedAt = performance.now();
const verifying = process.env.RA_MIGRATION_VERIFY === '1';
const output = process.env.RA_MIGRATION_OUTPUT;
const verifyingCore = process.argv.includes('--verify-core-bootstrap');
// The development launcher supplies an isolated profile. A bundle opened
// directly from Finder has no launcher environment, so give it a stable,
// application-owned profile instead of failing before Electron is ready. A
// packaged Electron build must retain the old Tauri identifier directory so
// its existing database, log and content objects are opened in place.
const environment = desktopEnvironment({isPackaged: app.isPackaged || isProductionDistribution(applicationRoot), appDataDirectory: app.getPath('appData'),
  developmentDataDirectory: process.env.RA_DEVELOPMENT_DATA_DIRECTORY});
app.setPath('userData', environment.userDataDirectory);
app.setName(environment.name);
// Persist V8 bytecode compilation cache across restarts (VS Code code-cache
// pattern) so repeated launches skip full JS parsing/compilation.
try {
  const enableCompileCache = (nodeModule as {readonly enableCompileCache?: (directory?: string) => unknown}).enableCompileCache;
  enableCompileCache?.(path.join(environment.userDataDirectory, 'cache', 'v8-compile-cache'));
} catch {/* Compile cache is a best-effort startup acceleration. */}
// Keep every desktop entry on one SQLite/WAL owner.  A second Electron
// process must never open the same userData/data directory while the primary
// Core is draining or replacing its generation.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}
app.on('will-quit', () => app.releaseSingleInstanceLock());
protocol.registerSchemesAsPrivileged(['ra-workbench', 'ra-workbench-core'].map(scheme => ({scheme, privileges: {
  standard: true, secure: true, supportFetchAPI: true, stream: true,
}})));

let core: CoreProcess | undefined;
let primaryWindow: BrowserWindow | undefined;
let closing = false;
let unsubscribe: (() => void) | undefined;

app.on('second-instance', () => {
  const window = primaryWindow;
  if (window === undefined || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

function authorize(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
  window: BrowserWindow, arguments_: readonly unknown[]): void {
  if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
    || !event.senderFrame.url.startsWith('ra-workbench://app/') || arguments_.length !== 0) {
    throw new Error('DESKTOP_IPC_DENIED');
  }
}

async function start(): Promise<void> {
  await app.whenReady();
  protocol.handle('ra-workbench', request => {
    const url = new URL(request.url);
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const resolved = path.resolve(rendererRoot, relative);
    if (url.hostname !== 'app' || !resolved.startsWith(rendererRoot + path.sep)) {
      return new Response('DESKTOP_RESOURCE_DENIED', {status: 403});
    }
    return net.fetch(pathToFileURL(resolved).href);
  });
  core = new CoreProcess(path.join(applicationRoot, 'services/core/src/desktop-probe.js'));
  const backend = core;
  const nativeProbe = verifying ? new Promise<unknown>((resolve, reject) => {
    const worker = utilityProcess.fork(path.join(applicationRoot, 'tests/compatibility/electron-native-worker.js'),
      [], {serviceName: 'Migration Native Probe', env: {...process.env, ORT_DISABLE_TELEMETRY: '1'}});
    const timer = setTimeout(() => {worker.kill(); reject(new Error('NATIVE_PROBE_TIMEOUT'));}, 30000);
    worker.once('message', (message: unknown) => {clearTimeout(timer); resolve(message);});
    worker.once('exit', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`NATIVE_PROBE_EXITED: ${code}`));
    });
    worker.postMessage({directory: path.join(app.getPath('userData'), 'native-probe')});
  }) : undefined;
  const window = new BrowserWindow({width: 1280, height: 850, show: !verifying,
    webPreferences: {preload: path.join(applicationRoot, 'apps/desktop/src/preload/probe.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      backgroundThrottling: false},
  });
  primaryWindow = window;
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  let subscriptions = 0;
  unsubscribe = backend.subscribe(status => {
    if (subscriptions > 0 && !window.isDestroyed()) window.webContents.send('desktop:status', status);
  });
  ipcMain.handle('desktop:ping', async (event, ...arguments_: unknown[]): Promise<DesktopProbe> => {
    authorize(event, window, arguments_);
    return {protocolVersion: 1, processId: process.pid, versions: process.versions,
      core: await backend.ping()};
  });
  ipcMain.on('desktop:subscribe', (event, ...arguments_: unknown[]) => {
    authorize(event, window, arguments_);
    subscriptions++;
    void backend.ping().then(status => {
      if (subscriptions > 0 && !window.isDestroyed()) window.webContents.send('desktop:status', status);
    }).catch(error => console.error(error instanceof Error ? error.message : 'CORE_SUBSCRIPTION_FAILED'));
  });
  ipcMain.on('desktop:unsubscribe', (event, ...arguments_: unknown[]) => {
    authorize(event, window, arguments_);
    subscriptions = Math.max(0, subscriptions - 1);
  });
  window.webContents.on('did-start-navigation', () => { subscriptions = 0; });
  await window.loadURL('ra-workbench://app/index.html');
  const documentLoadedMs = performance.now() - startedAt;
  if (verifying) {
    console.info('MIGRATION_CHECKPOINT: document-loaded');
    const checks: unknown = await window.webContents.executeJavaScript(`(async () => {
      const bridge = window.researchAssistantDesktop;
      const statuses = [];
      const subscribed = new Promise(resolve => {
        const dispose = bridge.subscribeStatus(status => { statuses.push(status); dispose(); resolve(true); });
      });
      const response = await bridge.ping();
      await Promise.race([subscribed, new Promise((_, reject) => setTimeout(() => reject(new Error('STATUS_TIMEOUT')), 5000))]);
      const deadline = performance.now() + 15000;
      while (!document.querySelector('.app-shell') && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return {response, statuses, nodeGlobalsAbsent: typeof require === 'undefined' && typeof process === 'undefined',
        bridgeMethods: Object.keys(bridge).sort(), productionWorkbenchMounted: !!document.querySelector('.app-shell'),
        title: document.title, bodyText: document.body.innerText.slice(0, 300)};
    })()`);
    const workbenchVerifiedMs = performance.now() - startedAt;
    console.info('MIGRATION_CHECKPOINT: workbench-verified');
    const queryChecks: unknown = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const worker = new Worker('/migration-query/query-browser-worker.js', {type: 'module'});
      const timer = setTimeout(() => {worker.terminate(); reject(new Error('QUERY_BROWSER_TIMEOUT'));}, 30000);
      worker.onmessage = event => {clearTimeout(timer); worker.terminate(); resolve(event.data);};
      worker.onerror = event => {clearTimeout(timer); worker.terminate(); reject(new Error(event.message));};
    })`);
    const rendererManifest: unknown = JSON.parse(await readFile(path.join(rendererRoot, 'source-receipt.json'), 'utf8'));
    console.info('MIGRATION_CHECKPOINT: query-verified');
    const nativeChecks = await nativeProbe;
    console.info('MIGRATION_CHECKPOINT: native-verified');
    await window.webContents.executeJavaScript(`document.fonts.ready.then(() =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
    const screenshot = await window.webContents.capturePage();
    await writeFile(path.join(app.getPath('userData'), 'workbench.png'), screenshot.toPNG());
    const printed = await window.webContents.printToPDF({pageSize: 'A4', printBackground: true});
    if (!printed.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('PRINT_PDF_INVALID');
    await writeFile(path.join(app.getPath('userData'), 'workbench-print.pdf'), printed);
    console.info('MIGRATION_CHECKPOINT: print-verified');
    const credentials = {encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(), roundtrip: false};
    if (credentials.encryptionAvailable) {
      const encrypted = await safeStorage.encryptStringAsync('synthetic-migration-credential');
      credentials.roundtrip = (await safeStorage.decryptStringAsync(encrypted)).result === 'synthetic-migration-credential';
    }
    const coreExitCode = await backend.stop();
    console.info('MIGRATION_CHECKPOINT: shutdown-verified');
    if (!output) throw new Error('MIGRATION_OUTPUT_REQUIRED');
    await writeFile(output, JSON.stringify({status: 'executed', elapsedMs: performance.now() - startedAt,
      documentLoadedMs, workbenchVerifiedMs, checks, nativeChecks, queryChecks,
      printedBytes: printed.length, credentials, rendererManifest, coreExitCode}, null, 2) + '\n');
    app.quit();
  }
}

if (process.argv.includes('--desktop-development')) {
  void import('./development-bootstrap.js').then(module => module.startDevelopmentSnapshot(applicationRoot, process.env.RA_DESKTOP_DEVELOPMENT_GENERATION)).catch(error => {
    console.error(error instanceof Error ? error.message : 'DESKTOP_DEVELOPMENT_START_FAILED'); app.exit(1);
  });
} else if (process.argv.includes('--verify-note-editor')) {
  void import('./note-editor-verification.js').then(module => module.verifyNoteEditor(applicationRoot)).catch(error => {
    console.error(error instanceof Error ? error.message : 'NOTE_EDITOR_VERIFICATION_FAILED'); app.exit(1);
  });
} else if (process.argv.includes('--verify-native-start')) {
  void import('./native-start-verification.js').then(module => module.verifyNativeStart(applicationRoot)).catch(error => {
    console.error(error instanceof Error ? error.message : 'NATIVE_VERIFICATION_FAILED'); app.exit(1);
  });
} else if (verifyingCore) {
  void import('./core-verification.js').then(module => module.verifyCoreBootstrap(applicationRoot)).catch(error => {
    console.error(error instanceof Error ? error.message : 'CORE_VERIFICATION_FAILED'); app.exit(1);
  });
} else if (!verifying) {
  void import('./native-start.js').then(module => module.startNativeDesktop(applicationRoot)).catch(error => {
    console.error(error instanceof Error ? error.message : 'DESKTOP_START_FAILED'); app.exit(1);
  });
} else {
  app.on('before-quit', event => {
    if (closing) return;
    event.preventDefault();
    closing = true;
    unsubscribe?.();
    ipcMain.removeHandler('desktop:ping');
    ipcMain.removeAllListeners('desktop:subscribe');
    ipcMain.removeAllListeners('desktop:unsubscribe');
    void (core?.stop() ?? Promise.resolve(0)).then(() => app.quit(), error => {
      console.error(error instanceof Error ? error.message : 'CORE_SHUTDOWN_FAILED');
      app.exit(1);
    });
  });
  app.on('window-all-closed', () => app.quit());
  void start().catch(error => {
    console.error(error instanceof Error ? error.message : 'DESKTOP_START_FAILED');
    app.exit(1);
  });
}
