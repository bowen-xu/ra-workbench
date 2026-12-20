import {app} from 'electron';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {currentApplicationBundle, MainProcessUpdaterAdapter, type UpdaterAdapterOptions} from './updater-adapter.js';

/** Build `/bin/sh` arguments that wait for the old PID to exit (capped at 3s) before launching the replaced `.app` bundle. */
export function buildMacRelaunchShellArgs(pid: number, bundlePath: string): readonly string[] {
  return [
    '-c',
    'i=0; while [ "$i" -lt 60 ] && kill -0 "$1" 2>/dev/null; do sleep 0.05; i=$((i + 1)); done; exec /usr/bin/open "$2"',
    '--',
    String(pid),
    bundlePath,
  ];
}

function relaunchCurrentApplication(): void {
  app.releaseSingleInstanceLock();
  if (process.platform === 'darwin') {
    try {
      const bundlePath = currentApplicationBundle(app.getPath('exe'));
      const child = spawn('/bin/sh', [...buildMacRelaunchShellArgs(process.pid, bundlePath)], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      app.exit(0);
      return;
    } catch {
      // Fall back to Electron's built-in relaunch when not running inside a `.app` bundle.
    }
  }
  app.relaunch();
  app.exit(0);
}

interface BundledUpdaterConfig {readonly manifestUrl?: string; readonly publicKey?: string}

function readBundledUpdaterConfig(): BundledUpdaterConfig {
  try {
    const applicationRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const manifest = JSON.parse(readFileSync(path.join(applicationRoot, 'package.json'), 'utf8')) as {
      readonly researchAssistantUpdater?: {readonly manifestUrl?: unknown; readonly publicKey?: unknown};
    };
    const updater = manifest.researchAssistantUpdater;
    if (!updater || typeof updater !== 'object') return {};
    return {
      ...(typeof updater.manifestUrl === 'string' && updater.manifestUrl.trim() ? {manifestUrl: updater.manifestUrl.trim()} : {}),
      ...(typeof updater.publicKey === 'string' && updater.publicKey.trim() ? {publicKey: updater.publicKey.trim()} : {}),
    };
  } catch {
    return {};
  }
}

export interface ElectronUpdaterOptions {
  readonly manifestUrl?: string;
  readonly publicKey?: string;
  readonly beforeRelaunch?: () => Promise<void>;
  readonly onDownloadProgress?: UpdaterAdapterOptions['onDownloadProgress'];
}

/** Main-process Electron binding around MainProcessUpdaterAdapter. */
export class ElectronUpdaterAdapter extends MainProcessUpdaterAdapter {
  constructor(options: ElectronUpdaterOptions = {}) {
    const bundled = readBundledUpdaterConfig();
    const manifestUrl = options.manifestUrl ?? process.env.RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL ?? bundled.manifestUrl;
    const publicKey = options.publicKey ?? process.env.RESEARCH_ASSISTANT_UPDATE_PUBLIC_KEY ?? bundled.publicKey;
    super({
      ...(manifestUrl === undefined ? {} : {manifestUrl}),
      ...(publicKey === undefined ? {} : {publicKey}),
      // Use Node's native fetch (undici) rather than Chromium's net.fetch so large local/HTTP
      // update streams avoid Chromium network-process chunking overhead.
      fetchImpl: (input, init) => globalThis.fetch(input, init),
      currentExecutablePath: () => app.getPath('exe'),
      tempDirectory: () => app.getPath('temp'),
      ...(options.beforeRelaunch === undefined ? {} : {beforeRelaunch: options.beforeRelaunch}),
      ...(options.onDownloadProgress === undefined ? {} : {onDownloadProgress: options.onDownloadProgress}),
      onRelaunch: () => {
        relaunchCurrentApplication();
      },
    });
  }
}
