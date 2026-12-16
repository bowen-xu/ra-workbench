import {app} from 'electron';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {MainProcessUpdaterAdapter, type UpdaterAdapterOptions} from './updater-adapter.js';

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
        app.releaseSingleInstanceLock();
        app.relaunch();
        app.exit(0);
      },
    });
  }
}
