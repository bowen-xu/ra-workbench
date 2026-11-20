import {app} from 'electron';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {startNativeDesktop} from './native-start.js';

/** The default launcher and production component tree; only persisted fixture
 * inputs and initial visibility differ from an ordinary development launch. */
export async function verifyNativeStart(applicationRoot: string): Promise<void> {
  const output = process.env.RA_MIGRATION_OUTPUT; if (output === undefined) throw new Error('NATIVE_VERIFICATION_OUTPUT_REQUIRED');
  const options = decodeInitialization(JSON.parse(await readFile(path.join(app.getPath('userData'), 'core-initialization.json'), 'utf8')));
  const {window, core} = await startNativeDesktop(applicationRoot, options, false);
  const result: unknown = await window.webContents.executeJavaScript(`(async () => {
    const deadline = performance.now() + 15000;
    while (!document.querySelector('.app-shell') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (!document.querySelector('.app-shell')) throw new Error('NATIVE_WORKBENCH_NOT_MOUNTED');
    const environment = await import('/sdk/v1/environment.js');
    const captured = environment.getRuntimeEnvironment();
    if (captured.mode !== 'desktop' || !environment.isDesktopRuntime()) throw new Error('NATIVE_RUNTIME_NOT_SELECTED');
    await environment.ensureRuntimeStructuredResources(captured);
    const bridge = window.researchAssistantDesktop;
    const platform = await import('/sdk/v1/platform.js');
    const downloads = await platform.downloadDir();
    const destination = await platform.join(downloads, 'synthetic', '..', 'migration-export.pdf');
    if (typeof downloads !== 'string' || !downloads.length || !destination.endsWith('/migration-export.pdf')) throw new Error('NATIVE_PLATFORM_PATH_FAILED');
    try {await bridge.platform.opener.openWeb('file:///synthetic'); throw new Error('NATIVE_PLATFORM_URL_ALLOWED');}
    catch (cause) {if (cause?.code !== 'BROWSER_INVALID_URL' || typeof cause.requestId !== 'string') throw cause;}
    const created = await bridge.invoke('create_note_page', JSON.stringify({draft: {title: 'Native gateway note'}}));
    if (!created.ok) throw new Error('NATIVE_NOTE_CREATE_FAILED');
    const snapshot = JSON.parse(created.result.json);
    const loaded = await bridge.invoke('load_note_document', JSON.stringify({pageId: snapshot.page.id}));
    if (!loaded.ok || JSON.parse(loaded.result.json).page.title !== 'Native gateway note') throw new Error('NATIVE_NOTE_READ_FAILED');
    return {pageId: snapshot.page.id, productionRuntime: captured.mode, originalStartupGateway: true, platformPaths: true, platformUrlGuard: true,
      nodeGlobalsAbsent: typeof process === 'undefined' && typeof require === 'undefined'};
  })()`);
  if (result === null || typeof result !== 'object' || !('nodeGlobalsAbsent' in result) || result.nodeGlobalsAbsent !== true) throw new Error('NATIVE_RENDERER_CHECK_FAILED');
  await writeFile(output, JSON.stringify({status: 'executed', coreProcessId: (await core.ready).processId, ...result}) + '\n');
  app.quit();
}
