import type {BrowserWindow} from 'electron';
import type {ElectronCoreProcess} from './electron-core-process.js';

/** Selected only by the isolated acceptance flag. This finite parent protocol
 * is absent from preload and cannot evaluate caller-supplied JavaScript. */
export function installDevelopmentVerification(window: BrowserWindow, core: ElectronCoreProcess): void {
  process.on('message', (value: unknown) => {
    if (value === null || typeof value !== 'object' || !('kind' in value) || value.kind !== 'development-check'
      || !('id' in value) || typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.id)
      || !('action' in value) || typeof value.action !== 'string') return;
    const {id, action} = value;
    void (async () => {
      let result: unknown;
      if (action === 'status') result = await window.webContents.executeJavaScript(`(async () => {
        const deadline=performance.now()+20000;
        while(!document.querySelector('.app-shell')&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
        if(!document.querySelector('.app-shell'))throw new Error('DESKTOP_DEV_WORKBENCH_NOT_MOUNTED');
        const environment=await import('/sdk/v1/environment.js');
        return {mounted:true,mode:environment.getRuntimeEnvironment().mode,nodeGlobalsAbsent:typeof process==='undefined'&&typeof require==='undefined',
          css:getComputedStyle(document.documentElement).getPropertyValue('--desktop-dev-acceptance').trim(),blockedQuit:globalThis.__desktopDevelopmentQuit?.count??0};
      })()`);
      else if (action === 'create-note') result = await window.webContents.executeJavaScript(`(async()=>{
        const reply=await window.researchAssistantDesktop.invoke('create_note_page',JSON.stringify({draft:{title:'Synthetic development restart note'}}));
        if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_CREATE_FAILED');const note=JSON.parse(reply.result.json);return {pageId:note.page.id,title:note.page.title};
      })()`);
      else if (action === 'read-note') {
        if (!('pageId' in value) || typeof value.pageId !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.pageId)) throw new Error('DESKTOP_DEV_PAGE_ID_INVALID');
        result = await window.webContents.executeJavaScript(`(async()=>{const reply=await window.researchAssistantDesktop.invoke('load_note_document',JSON.stringify({pageId:${JSON.stringify(value.pageId)}}));
          if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_READ_FAILED');const note=JSON.parse(reply.result.json);return {pageId:note.page.id,title:note.page.title};})()`);
      } else if (action === 'block-quit') result = await window.webContents.executeJavaScript(`(async()=>{
        if(globalThis.__desktopDevelopmentQuit?.release)throw new Error('DESKTOP_DEV_QUIT_ALREADY_BLOCKED');
        const {getReaderCloseCoordinator}=await import('/sdk/v1/workbench.js');const state={count:0,release:undefined};globalThis.__desktopDevelopmentQuit=state;
        state.release=getReaderCloseCoordinator().register('synthetic-development-save-boundary',{isActive:()=>false,prepare:async()=>{state.count++;return false;},commit:()=>{}});return true;
      })()`);
      else if (action === 'release-quit') result = await window.webContents.executeJavaScript(`(()=>{globalThis.__desktopDevelopmentQuit?.release?.();delete globalThis.__desktopDevelopmentQuit;return true;})()`);
      else throw new Error('DESKTOP_DEV_CHECK_INVALID');
      process.send?.({kind: 'development-check-result', id, ok: true, result});
      if (action === 'release-quit') await core.requestQuit();
    })().catch(cause => process.send?.({kind: 'development-check-result', id, ok: false, message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_CHECK_FAILED'}));
  });
}
