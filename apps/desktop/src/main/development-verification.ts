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
      else if (action === 'runtime-plugins') result = await window.webContents.executeJavaScript(`(async () => {
        const expected=['文献','笔记','写作'], deadline=performance.now()+20000;
        while(performance.now()<deadline){
          const labels=[...document.querySelectorAll('button.nav-item')].map(value=>value.getAttribute('aria-label')).filter(value=>typeof value==='string');
          if(expected.every(value=>labels.includes(value))){
            const styles=[...document.querySelectorAll('link[rel="stylesheet"]')].map(value=>value.getAttribute('href')).filter(value=>typeof value==='string'&&value.startsWith('ra-workbench://app/plugins/'));
            return {labels, runtimePluginStyles:styles.length};
          }
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        throw new Error('DESKTOP_DEV_RUNTIME_PLUGINS_NOT_MOUNTED');
      })()`);
      else if (action === 'load-runtime-plugins') result = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_RUNTIME_PLUGIN_LOAD_TIMEOUT')),30000);
        window.dispatchEvent(new CustomEvent('research-assistant:load-runtime-plugins',{detail:{
          resolve(value){clearTimeout(timer);resolve(value);}, reject(error){clearTimeout(timer);reject(error);}
        }}));
      })`);
      else if (action === 'probe-runtime-plugin') result = await window.webContents.executeJavaScript(`(async()=>{
        const reply=await window.researchAssistantDesktop.invoke('list_runtime_plugin_packages',JSON.stringify({}));
        if(!reply.ok)throw new Error('DESKTOP_DEV_RUNTIME_PLUGIN_DISCOVERY_FAILED');
        const catalog=JSON.parse(reply.result.json), probes=[];
        for(const item of catalog.packages??[]){
          const entry=item.manifest?.entry;
          if(typeof entry!=='string')continue;
          const url='ra-workbench://app/plugins/'+item.packageKey+'/'+entry;
          const probe={id:item.manifest?.id,url};
          try{const response=await fetch(url);probe.status=response.status;probe.contentType=response.headers.get('content-type');probe.head=(await response.text()).slice(0,120);await import(url);probe.imported=true;}
          catch(error){probe.error=String(error);}
          probes.push(probe);
        }
        return probes;
      })()`);
      else if (action === 'deactivate-runtime-plugins') result = await window.webContents.executeJavaScript(`(async()=>{
        for(const pluginId of ['writing_projects','note_manager','literature_library']) await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_RUNTIME_PLUGIN_DEACTIVATE_TIMEOUT:'+pluginId)),30000);
          window.dispatchEvent(new CustomEvent('research-assistant:deactivate-runtime-plugin',{detail:{pluginId,
            resolve(value){clearTimeout(timer);resolve(value);}, reject(error){clearTimeout(timer);reject(error);}
          }}));
        });
        return true;
      })()`);
      else if (action === 'create-note') result = await window.webContents.executeJavaScript(`(async()=>{
        const reply=await window.researchAssistantDesktop.invoke('create_note_page',JSON.stringify({draft:{title:'Synthetic development restart note'}}));
        if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_CREATE_FAILED');const note=JSON.parse(reply.result.json);return {pageId:note.page.id,title:note.page.title};
      })()`);
      else if (action === 'note-transfer') {
        if (!('targetDirectory' in value) || typeof value.targetDirectory !== 'string' || !value.targetDirectory.startsWith('/')) throw new Error('DESKTOP_DEV_NOTE_TRANSFER_TARGET_INVALID');
        const targetDirectory = value.targetDirectory;
        result = await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const created=await invoke('create_note_page',{draft:{title:'Synthetic development restart note'}}), page=created.page, pageId=page.id;
          const pages=await invoke('list_note_pages',{query:{kind:'ordinary',status:'active',limit:20}});
          if(!pages.some(item=>item.id===pageId))throw new Error('DESKTOP_DEV_NOTE_LIST_MISSING');
          const updated=await invoke('update_note_page',{request:{pageId,isFavorite:true,expectedRevision:page.revision}}), favorites=await invoke('list_note_favorites',{});
          if(!favorites.includes(pageId))throw new Error('DESKTOP_DEV_NOTE_FAVORITE_MISSING');
          const folderName='synthetic-note-export', report=await invoke('export_notes',{request:{targetDirectory:${JSON.stringify(targetDirectory)},folderName,manifestJson:JSON.stringify({schemaVersion:1,pageId}),files:[{relativePath:'notes/README.md',contents:'Synthetic note export'}],assets:[]}});
          if(report.folderName!==folderName||report.fileCount!==2||report.assetCount!==0)throw new Error('DESKTOP_DEV_NOTE_EXPORT_INVALID');
          return {pageId,title:updated.title,listCount:pages.length,favorite:true,exported:report};
        })()`);
      }
      else if (action === 'manage-runtime-plugins') {
        if (!('sources' in value) || value.sources === null || typeof value.sources !== 'object' || Array.isArray(value.sources))
          throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SOURCES_INVALID');
        if (!('swapSource' in value) || typeof value.swapSource !== 'string') throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SOURCES_INVALID');
        const sources = Object.fromEntries(Object.entries(value.sources).filter(([id, source]) =>
          /^[a-z][a-z0-9_-]{0,127}$/u.test(id) && typeof source === 'string'));
        if (Object.keys(sources).length !== 3) throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SOURCES_INVALID');
        result = await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_COMMAND_FAILED:'+command+':'+reply.error);return JSON.parse(reply.result.json);};
          const list=()=>invoke('list_managed_plugins',{});
          const installed=[], snapshots=[], pluginId=row=>row?.package?.manifest?.id;
          let current=await list(); snapshots.push({stage:'empty',plugins:current.plugins.length});
          for(const [id,source] of Object.entries(${JSON.stringify(sources)})){const package_=await invoke('install_managed_plugin',{source,expectedRevision:current.revision});
            if(package_.manifest?.id!==id)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_ID_MISMATCH:'+id);
            installed.push({id,packageKey:package_.packageKey});current=await list();}
          snapshots.push({stage:'installed',plugins:current.plugins.map(row=>({id:pluginId(row),enabled:row.enabled,removed:row.removed,origin:row.origin}))});
          const note=current.plugins.find(row=>pluginId(row)==='note_manager');if(!note)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_NOTE_MISSING');
          await invoke('set_managed_plugin_enabled',{pluginId:'note_manager',enabled:false,expectedRevision:current.revision});current=await list();
          const disabled=current.plugins.find(row=>pluginId(row)==='note_manager');if(!disabled||disabled.enabled!==false)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_DISABLE_FAILED');
          snapshots.push({stage:'disabled',enabled:disabled.enabled});
          await invoke('set_managed_plugin_enabled',{pluginId:'note_manager',enabled:true,expectedRevision:current.revision});current=await list();
          const enabled=current.plugins.find(row=>pluginId(row)==='note_manager');if(!enabled||enabled.enabled!==true)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_ENABLE_FAILED');
          snapshots.push({stage:'enabled',enabled:enabled.enabled});
          const writingBefore=current.plugins.find(row=>pluginId(row)==='writing_projects')?.package?.packageKey;
          const writingSource=${JSON.stringify(value.swapSource)};
          const swapped=await invoke('install_managed_plugin',{source:writingSource,expectedRevision:current.revision});current=await list();
          if(swapped.manifest?.id!=='writing_projects'||swapped.packageKey===writingBefore)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SWAP_FAILED');
          snapshots.push({stage:'swapped',previous:writingBefore,current:swapped.packageKey});
          await invoke('uninstall_managed_plugin',{pluginId:'writing_projects',expectedRevision:current.revision});current=await list();
          if(current.plugins.some(row=>pluginId(row)==='writing_projects'&&!row.removed))throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_UNINSTALL_FAILED');
          snapshots.push({stage:'uninstalled',writingPresent:current.plugins.some(row=>pluginId(row)==='writing_projects')});
          const restored=await invoke('install_managed_plugin',{source:writingSource,expectedRevision:current.revision});current=await list();
          if(restored.manifest?.id!=='writing_projects')throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
          await invoke('set_managed_plugin_enabled',{pluginId:'writing_projects',enabled:true,expectedRevision:current.revision});current=await list();
          if(!current.plugins.some(row=>pluginId(row)==='writing_projects'&&row.enabled&&!row.removed))throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
          snapshots.push({stage:'restored',packageKey:restored.packageKey});
          for(const id of ['literature_library','note_manager','writing_projects']){
            const row=current.plugins.find(item=>pluginId(item)===id);if(!row)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
            if(!row.enabled){await invoke('set_managed_plugin_enabled',{pluginId:id,enabled:true,expectedRevision:current.revision});current=await list();}
          }
          snapshots.push({stage:'activated',plugins:current.plugins.filter(row=>!row.removed&&row.enabled).map(row=>pluginId(row))});
          return {installed,snapshots};
        })()`);
      }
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
