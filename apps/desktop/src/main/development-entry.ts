import {app, protocol} from 'electron';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {startNativeDesktop} from './native-start.js';
import {developmentRendererOrigin} from './development-renderer.js';
import {decodeInitialization, type DesktopInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';

const developmentData = process.env.RA_DEVELOPMENT_DATA_DIRECTORY;
if (developmentData === undefined) throw new Error('DEVELOPMENT_DATA_DIRECTORY_REQUIRED');
app.setPath('userData', developmentData);
app.setName('Research Assistant Dev');
// The development launcher reuses one profile for the active generation. A
// second Electron process must not open the same SQLite/WAL pair while the
// primary generation is draining or being replaced.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}
protocol.registerSchemesAsPrivileged(['ra-workbench', 'ra-workbench-core'].map(scheme => ({scheme, privileges: {
  standard: true, secure: true, supportFetchAPI: true, stream: true,
}})));

/** Private parent channel requests the original UI save/quit gate. No force kill,
 * timeout-based restart, raw evaluation or extra renderer capability is exposed. */
export async function startDevelopmentDesktop(applicationRoot: string): Promise<void> {
  if (process.send === undefined || !process.connected) throw new Error('DESKTOP_DEV_PARENT_CHANNEL_REQUIRED');
  const send = process.send.bind(process);
  const renderer = developmentRendererOrigin(process.env.RA_DESKTOP_RENDERER_URL ?? '');
  let initialization: DesktopInitialization | undefined;
  if (process.argv.includes('--verify-desktop-development')) {
    const source = decodeInitialization(JSON.parse(await readFile(path.join(app.getPath('userData'), 'core-initialization.json'), 'utf8')));
    initialization = {...source, paths: {...source.paths, resources: applicationRoot}};
  }
  const runtime = await startNativeDesktop(applicationRoot, initialization, !process.argv.includes('--verify-desktop-development'), renderer);
  const {window, coreReadyAtMs} = runtime;
  const quit = async () => {await runtime.bridge.whenSubscribed('app-quit-request'); await runtime.core.requestQuit();};
  process.on('message', (message: unknown) => {
    if (message === null || typeof message !== 'object' || !('kind' in message) || message.kind !== 'development-quit'
      || !('id' in message) || typeof message.id !== 'string') return;
    const id = message.id;
    void quit().then(() => process.send?.({kind: 'development-quit-result', id, ok: true}),
      cause => process.send?.({kind: 'development-quit-result', id, ok: false, message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_QUIT_FAILED'}));
  });
  process.once('disconnect', () => {void quit().catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_DEV_QUIT_FAILED'));});
  const ready = await runtime.core.ready;
  await runtime.bridge.whenSubscribed('app-quit-request');
  if (process.argv.includes('--verify-desktop-development')) (await import('./development-verification.js')).installDevelopmentVerification(window, () => runtime.core, runtime.bridge);
  const launchStartedAtMs = Number(process.env.RESEARCH_ASSISTANT_DEVELOPMENT_LAUNCH_STARTED_AT);
  if (!Number.isSafeInteger(launchStartedAtMs) || launchStartedAtMs < 1) throw new Error('DESKTOP_DEV_LAUNCH_TIMESTAMP_INVALID');
  send({kind: 'development-ready', processId: process.pid, coreProcessId: ready.processId, launchStartedAtMs, coreReadyAtMs, url: window.webContents.getURL()});
  app.on('will-quit', () => {app.releaseSingleInstanceLock(); if (process.connected) process.disconnect?.();});
}
