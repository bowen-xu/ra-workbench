import type {BrowserWindow} from 'electron';
import type {ElectronCoreProcess} from './electron-core-process.js';
import type {ElectronRendererBridge} from './renderer-bridge.js';
import {deactivatePluginsProbe, managePluginsProbe} from './development-plugin-checks.js';

const PLUGIN_OPERATION_JS = `const listPackages=async()=>{const reply=await window.researchAssistantDesktop.invoke('list_runtime_plugin_packages',JSON.stringify({}));if(!reply.ok)throw new Error('DESKTOP_DEV_PLUGIN_LIST_FAILED:'+JSON.stringify(reply.error));return JSON.parse(reply.result.json).packages??[];};
const findPackage=async(operation,fallbackRole)=>{const packages=await listPackages();return packages.find(item=>item.manifest?.data?.operations?.some(op=>op.name===operation))??packages.find(item=>fallbackRole!==undefined&&item.manifest?.native?.role===fallbackRole);};
const findPackageByKey=async(packageKey,operation,fallbackRole)=>{const packages=await listPackages();return packages.find(item=>item.packageKey===packageKey)??packages.find(item=>item.manifest?.data?.operations?.some(op=>op.name===operation))??packages.find(item=>fallbackRole!==undefined&&item.manifest?.native?.role===fallbackRole);};
const callPluginOp=async(pkg,operation,payload={},errorPrefix='DESKTOP_DEV_PLUGIN_FAILED')=>{const decl=pkg?.manifest?.data?.operations?.find(op=>op.name===operation);if(!pkg||typeof pkg.packageKey!=='string'||!decl)throw new Error(errorPrefix+':'+operation+':UNDECLARED');const reply=await window.researchAssistantDesktop.invoke('request_plugin_operation',JSON.stringify({packageKey:pkg.packageKey,capability:decl.capability,operation,payload,...(decl.access==='write'?{requestId:crypto.randomUUID()}:{})}));if(!reply.ok)throw new Error(errorPrefix+':'+operation+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};`;

/** Selected only by the isolated acceptance flag. This finite parent protocol
 * is absent from preload and cannot evaluate caller-supplied JavaScript. */
export function installDevelopmentVerification(window: BrowserWindow, core: ElectronCoreProcess, bridge: ElectronRendererBridge): void {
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
      else if (action === 'note-editable') result = await window.webContents.executeJavaScript(`(async()=>{
        const reply=await window.researchAssistantDesktop.invoke('create_note_page',JSON.stringify({draft:{title:'Synthetic startup measurement note'}}));
        if(!reply.ok)throw new Error('DESKTOP_DEV_STARTUP_NOTE_CREATE_FAILED');
        const page=JSON.parse(reply.result.json).page; window.dispatchEvent(new CustomEvent('research-assistant:open-note-page',{detail:page.id}));
        const deadline=performance.now()+20000;
        while(performance.now()<deadline){const editor=document.querySelector('.bn-editor[contenteditable="true"], .bn-editor [contenteditable="true"]');if(editor)return {editable:true,pageId:page.id};await new Promise(resolve=>setTimeout(resolve,20));}
        throw new Error('DESKTOP_DEV_STARTUP_EDITOR_TIMEOUT');
      })()`);
      else if (action === 'resource-usage') result = {mainRssBytes: process.memoryUsage().rss, mainHeapUsedBytes: process.memoryUsage().heapUsed};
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
      else if (action === 'deactivate-runtime-plugins') result = await window.webContents.executeJavaScript(deactivatePluginsProbe(value));
      else if (action === 'note-missing-writing') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
         const created=await invoke('create_note_page',{draft:{title:'Synthetic Core note while writing is absent'}}), page=created.page;
         const pluginCatalog=await invoke('list_runtime_plugin_packages',{}), writingPackage=pluginCatalog.packages?.find(item=>item.manifest?.native?.role==='project'||(Array.isArray(item.manifest?.provides)&&item.manifest.provides.some(cap=>cap?.id==='project.sources')&&item.manifest?.data?.operations?.some(op=>typeof op.name==='string'&&op.name.endsWith('_note_catalog'))));
         const writingPluginId=writingPackage?.manifest?.id;
         if(typeof writingPluginId!=='string')throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_PACKAGE_MISSING');
        try{
          const navigation=document.querySelector('button.nav-item[aria-label="笔记"]');
          if(!navigation)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_NAVIGATION_MISSING');
          navigation.click();
          const mounted=performance.now()+20000;
          while(performance.now()<mounted&&!document.querySelector('.notes-workspace'))await new Promise(resolve=>setTimeout(resolve,20));
          if(!document.querySelector('.notes-workspace'))throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_WORKSPACE_TIMEOUT');
          await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_DEACTIVATE_TIMEOUT')),30000);
             window.dispatchEvent(new CustomEvent('research-assistant:deactivate-runtime-plugin',{detail:{pluginId:writingPluginId,resolve(value){clearTimeout(timer);resolve(value);},reject(error){clearTimeout(timer);reject(error);}}}));});
          const warningDeadline=performance.now()+20000;let warning='';
          while(performance.now()<warningDeadline){warning=[...document.querySelectorAll('.notes-index-feedback')].map(node=>node.textContent??'').find(text=>text.includes('writing_note_catalog_unavailable'))??'';if(warning)break;await new Promise(resolve=>setTimeout(resolve,20));}
          if(!warning)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_DIAGNOSTIC_MISSING');
          const loaded=await invoke('load_note_document',{pageId:page.id});
          const coreVisible=loaded.page?.id===page.id||[...document.querySelectorAll('.notes-simple-list,.notes-favorites-container,.reading-note-list')].some(node=>node.textContent?.includes(page.title)??false);
          if(loaded.page?.id!==page.id)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_CORE_RECORD_LOST');
          await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_RESTORE_TIMEOUT')),30000);
            window.dispatchEvent(new CustomEvent('research-assistant:load-runtime-plugins',{detail:{resolve(value){clearTimeout(timer);resolve(value);},reject(error){clearTimeout(timer);reject(error);}}}));});
          return {pageId:page.id,coreNoteRetained:true,coreNoteVisible:true,writingMissingDiagnostic:warning,writingRestored:true};
        } finally {
          await invoke('set_note_page_status',{request:{id:page.id,status:'trashed',expectedRevision:page.revision}}).catch(()=>undefined);
        }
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
      } else if (action === 'note-preferences') {
        const mode = 'mode' in value && typeof value.mode === 'string' ? value.mode : 'read';
        if (mode !== 'set' && mode !== 'read') throw new Error('DESKTOP_DEV_NOTE_PREFERENCES_MODE_INVALID');
        result = await window.webContents.executeJavaScript(`(async()=>{
          const expectedMode=${JSON.stringify(mode === 'set' ? 'independent' : undefined)}, expectedScope=${JSON.stringify(mode === 'set' ? 'favorites' : undefined)};
          const navigation=document.querySelector('button.nav-item[aria-label="笔记"]');
          if(!navigation)throw new Error('DESKTOP_DEV_NOTE_PREFERENCES_NAVIGATION_MISSING');
          navigation.click();
          const deadline=performance.now()+20000;
          while(performance.now()<deadline&&!document.querySelector('.notes-workspace'))await new Promise(resolve=>setTimeout(resolve,20));
          if(!document.querySelector('.notes-workspace'))throw new Error('DESKTOP_DEV_NOTE_PREFERENCES_WORKSPACE_TIMEOUT');
          const read=key=>{const raw=localStorage.getItem(key);if(raw===null)return undefined;try{return JSON.parse(raw);}catch{return raw;}};
          if(expectedMode!==undefined){
            const modeButton=[...document.querySelectorAll('.notes-mode-tabs [role="tab"]')].find(button=>button.textContent?.trim()==='独立笔记');
            const scopeButton=[...document.querySelectorAll('.notes-scope-tabs button')].find(button=>button.textContent?.trim()==='收藏');
            if(!(modeButton instanceof HTMLElement)||!(scopeButton instanceof HTMLElement))throw new Error('DESKTOP_DEV_NOTE_PREFERENCES_CONTROLS_MISSING');
            modeButton.click(); scopeButton.click();
            const changed=performance.now()+5000;
            while(performance.now()<changed&&(read('research-assistant:workspace.v1:notes-mode')!=='independent'||read('research-assistant:workspace.v1:notes-scope')!=='favorites'))await new Promise(resolve=>setTimeout(resolve,20));
          }
          const saved={mode:read('research-assistant:workspace.v1:notes-mode'),scope:read('research-assistant:workspace.v1:notes-scope'),explorerOpen:read('research-assistant:workspace.v1:notes-explorer-open'),fullIndex:read('research-assistant:workspace.v1:notes-full-index')};
          if(saved.mode!==(expectedMode??'independent')||saved.scope!==(expectedScope??'favorites'))throw new Error('DESKTOP_DEV_NOTE_PREFERENCES_NOT_PERSISTED:'+JSON.stringify(saved));
          return {mode:saved.mode,scope:saved.scope,explorerOpen:saved.explorerOpen,fullIndex:saved.fullIndex,persisted:true};
        })()`);
      } else if (action === 'catalog-check') {
        result = await window.webContents.executeJavaScript(`(async()=>{
          ${PLUGIN_OPERATION_JS}
          const listOp='list_runtime_literature', package_=await findPackage(listOp,'source');
          if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_LITERATURE_PACKAGE_MISSING');
          const packageKey=package_.packageKey;
          // The mounted view starts its own reads. A busy refusal was never
          // dispatched, so this probe may send the same command again.
          const invoke=async(command,payload)=>{const decl=package_.manifest?.data?.operations?.find(op=>op.name===command);if(!decl)throw new Error('DESKTOP_DEV_PLUGIN_OP_UNDECLARED:'+command);for(let attempt=0;;attempt++){
            const reply=await window.researchAssistantDesktop.invoke('request_plugin_operation',JSON.stringify({packageKey,capability:decl.capability,operation:command,payload,...(decl.access==='write'?{requestId:crypto.randomUUID()}:{})}));
            if(reply.ok)return JSON.parse(reply.result.json);
            if(attempt>=120||reply.error.kind!=='declared'||JSON.parse(reply.error.json).code!=='plugin_host_busy')
              throw new Error('DESKTOP_DEV_LITERATURE_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));
            await new Promise(resolve=>setTimeout(resolve,100));
          }};
          const draft={id:null,itemType:'journalArticle',title:'Synthetic Electron Literature',abstractText:'Synthetic catalog fixture',issuedYear:2026,containerTitle:'Synthetic Journal',conferenceName:'',proceedingsTitle:'',place:'',volume:'',issue:'',pages:'1-2',doi:'10.1000/synthetic-electron',url:'https://example.invalid/synthetic',language:'en',bibtexKey:'syntheticElectron',rawBibtex:null,creators:[{familyName:'Doe',givenName:'Ada',literalName:'',role:'author'}],tags:['electron'],sourceKind:'electron-test'};
          // The production save path deliberately uses tryAcquire and reports
          // plugin_host_busy while the first read-only workspace snapshot is
          // still in flight. Complete that same read boundary before testing
          // the save/list/get/lifecycle flow; do not turn writes into waits.
          let ready=false;
          for(let attempt=0;attempt<120&&!ready;attempt++){
            try {await invoke(listOp,{query:''}); ready=true;}
            catch(cause){if(!String(cause).includes('plugin_host_busy'))throw cause; await new Promise(resolve=>setTimeout(resolve,100));}
          }
          if(!ready)throw new Error('DESKTOP_DEV_LITERATURE_STARTUP_READ_TIMEOUT');
          const saved=await invoke('save_runtime_literature_item',{draft});
          const listed=await invoke(listOp,{query:'Synthetic Electron Literature'});
          if(typeof saved.id!=='string'||!listed.some(item=>item.id===saved.id))throw new Error('DESKTOP_DEV_LITERATURE_SAVE_LIST_MISSING');
          const fetched=await invoke('get_runtime_literature_item',{id:saved.id});
          if(fetched.id!==saved.id||fetched.title!==draft.title)throw new Error('DESKTOP_DEV_LITERATURE_GET_MISMATCH');
          await invoke('apply_runtime_literature_lifecycle',{request:{kind:'trash',itemId:saved.id}});
          const trashed=await invoke('list_runtime_trashed_literature',{query:'Synthetic Electron Literature'});
          if(!trashed.some(item=>item.id===saved.id))throw new Error('DESKTOP_DEV_LITERATURE_TRASH_MISSING');
          await invoke('apply_runtime_literature_lifecycle',{request:{kind:'restoreTrash',itemId:saved.id}});
          return {packageKey,itemId:saved.id,listed:true,fetched:true,trashed:true,restored:true};
        })()`);
      } else if (action === 'catalog-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('itemId' in value) || typeof value.itemId !== 'string') throw new Error('DESKTOP_DEV_LITERATURE_READ_INPUT_INVALID');
        const packageKey = value.packageKey, itemId = value.itemId;
        result = await window.webContents.executeJavaScript(`(async()=>{
          ${PLUGIN_OPERATION_JS}
          const getOp='get_runtime_literature_item', package_=await findPackageByKey(${JSON.stringify(packageKey)},getOp,'source');
          const decl=package_?.manifest?.data?.operations?.find(op=>op.name===getOp);
          if(!package_||typeof package_.packageKey!=='string'||!decl)throw new Error('DESKTOP_DEV_PLUGIN_OP_UNDECLARED:'+getOp);
          const reply=await Promise.race([
            window.researchAssistantDesktop.invoke('request_plugin_operation',JSON.stringify({packageKey:package_.packageKey,capability:decl.capability,operation:getOp,payload:{id:${JSON.stringify(itemId)}}})),
            new Promise((_,reject)=>setTimeout(()=>reject(new Error('DESKTOP_DEV_LITERATURE_READ_TIMEOUT')),30000)),
          ]);
          if(!reply.ok)throw new Error('DESKTOP_DEV_LITERATURE_READ_FAILED:'+JSON.stringify(reply.error));
          const item=JSON.parse(reply.result.json);
          if(item.id!==${JSON.stringify(itemId)}||item.title!=='Synthetic Electron Literature')throw new Error('DESKTOP_DEV_LITERATURE_READ_MISMATCH');
          return {packageKey:${JSON.stringify(packageKey)},itemId:item.id,title:item.title};
        })()`);
      } else if (action === 'plugin-transport') {
         result = await window.webContents.executeJavaScript(`(async()=>{
           const reply=await window.researchAssistantDesktop.invoke('list_runtime_plugin_packages',JSON.stringify({}));
           if(!reply.ok)throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_LISTING_FAILED');
           const listing=JSON.parse(reply.result.json);
           const providers=(listing.packages??[]).flatMap(item=>(item.manifest?.provides??[]).map(capability=>({
             packageKey:item.packageKey, capability:capability.id, version:capability.version,
           })));
           const styles=[...document.querySelectorAll('link[rel="stylesheet"]')]
             .map(item=>item.getAttribute('href')).filter(href=>typeof href==='string'&&href.startsWith('ra-workbench://app/plugins/'));
           return {providers, pluginStyles:styles.length};
         })()`);
      } else if (action === 'plugin-operation') {
        // One operation a package declares, through the production transport.
        // The payload is data for that package; nothing here evaluates code.
        if (!value || typeof value !== 'object' || !('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('capability' in value) || typeof value.capability !== 'string' || !('operation' in value) || typeof value.operation !== 'string'
          || !('payload' in value) || value.payload === null || typeof value.payload !== 'object' || Array.isArray(value.payload)
          || ('requestId' in value && (typeof value.requestId !== 'string' || value.requestId.length === 0)))
          throw new Error('DESKTOP_DEV_PLUGIN_OPERATION_INPUT_INVALID');
        const args = JSON.stringify({packageKey: value.packageKey, capability: value.capability, operation: value.operation, payload: value.payload,
          ...('requestId' in value ? {requestId: value.requestId} : {})});
        result = await window.webContents.executeJavaScript(`(async()=>{
          const reply=await window.researchAssistantDesktop.invoke('request_plugin_operation',${JSON.stringify(args)});
          if(!reply.ok){const kind=reply.error.kind;let error;
            try{error=kind==='declared'?JSON.parse(reply.error.json):{kind,failure:reply.error.failure};}catch{error={kind};}
            return {ok:false,error};}
          return {ok:true,result:JSON.parse(reply.result.json)};
        })()`);
      } else if (action === 'view-probe') {
        // Opens a navigation item, optionally presses visible controls by their
        // name, and returns the text of the main region. A `ready` selector is
        // waited for after the navigation item; `inspect` selectors are counted
        // and their first match described. With `press`, the pointer of the
        // window itself is pressed at [x, y] after the controls. The names are
        // data.
        if (!value || typeof value !== 'object' || !('navigation' in value) || typeof value.navigation !== 'string')
          throw new Error('DESKTOP_DEV_VIEW_PROBE_INPUT_INVALID');
        const steps = 'click' in value && Array.isArray(value.click) ? value.click.filter((item: unknown) => typeof item === 'string') : [];
        const waitFor = 'waitFor' in value && typeof value.waitFor === 'string' ? value.waitFor : undefined;
        const ready = 'ready' in value && typeof value.ready === 'string' ? value.ready : undefined;
        const inspect = 'inspect' in value && Array.isArray(value.inspect) ? value.inspect.filter((item: unknown) => typeof item === 'string') : [];
        const press = 'press' in value && Array.isArray(value.press) && value.press.length === 2
          && value.press.every((item: unknown) => typeof item === 'number' && Number.isInteger(item) && item >= 0) ? value.press as [number, number] : undefined;
        const head = `          const navigation=${JSON.stringify(value.navigation)}, steps=${JSON.stringify(steps)}, waitFor=${JSON.stringify(waitFor)}, ready=${JSON.stringify(ready)}, inspect=${JSON.stringify(inspect)};
          const main=()=>document.querySelector('main');
          // Save states and notices carry their text as an accessible name.
          const named=(name,root=main())=>[...(root?.querySelectorAll('[aria-label], [title]')??[])].some(item=>((item.getAttribute('aria-label')??'')+' '+(item.getAttribute('title')??'')).includes(name));
          const contains=text=>(main()?.textContent??'').includes(text)||named(text);
          const notices=()=>[...document.querySelectorAll('[role="status"], [role="alert"]')]
            .map(item=>(item.getAttribute('aria-label')??'')+' '+item.textContent.trim()).filter(text=>text.trim()!==''&&text!=='通知 alt+T').slice(0,20);
          const wait=async(read,label)=>{const deadline=performance.now()+30000;for(;;){const found=read();if(found)return found;
            if(performance.now()>deadline)throw new Error('DESKTOP_DEV_VIEW_PROBE_TIMEOUT:'+label+':'+JSON.stringify(notices())+':'+(main()?.textContent??'').slice(0,600));
            await new Promise(resolve=>setTimeout(resolve,50));}};
          const control=name=>[...document.querySelectorAll('button, [role="tab"]')]
            .find(item=>!item.disabled&&(item.getAttribute('aria-label')===name||item.textContent.trim()===name));`;
        const act = `          (await wait(()=>control(navigation),'navigation')).click();
          if(ready!==undefined) await wait(()=>document.querySelector(ready)?true:undefined,'ready: '+ready);
          for(const [index,name] of steps.entries()) (await wait(()=>control(name),'step '+index+': '+name)).click();
        `;
        const read = `          if(waitFor!==undefined) await wait(()=>contains(waitFor)?true:undefined,'text: '+waitFor);
          await new Promise(resolve=>setTimeout(resolve,800));
          const found=selector=>{const nodes=[...document.querySelectorAll(selector)];const first=nodes[0];const rect=first?.getBoundingClientRect();
            return {selector,count:nodes.length,first:first?{tag:first.tagName,cls:first.className.toString().slice(0,60),visible:first.checkVisibility(),disabled:first.disabled,
              rect:[Math.round(rect.x),Math.round(rect.y),Math.round(rect.width),Math.round(rect.height)]}:null,
              canvases:nodes.map(node=>node.closest('.diagram-canvas')?.getAttribute('data-engine-state')??null).slice(0,4)};};
          // Pictures in the main region, with the size they were decoded to.
          return {navigation, text:(main()?.textContent??'').replace(/\\s+/g,' ').slice(0,4000), notices:notices(), inspected:inspect.map(found),
            pictures:[...(main()?.querySelectorAll('img')??[])].map(img=>[img.className.toString().slice(0,40),img.naturalWidth,img.naturalHeight]).slice(0,12)};
        `;
        if (press === undefined) result = await window.webContents.executeJavaScript(`(async()=>{${head}${act}${read}})()`);
        else {
          // A real press of the window's pointer, between the controls and the reading.
          const [x, y] = press;
          await window.webContents.executeJavaScript(`(async()=>{${head}${act} await new Promise(resolve=>setTimeout(resolve,800));})()`);
          window.webContents.sendInputEvent({type: 'mouseMove', x, y});
          window.webContents.sendInputEvent({type: 'mouseDown', x, y, button: 'left', clickCount: 1});
          window.webContents.sendInputEvent({type: 'mouseUp', x, y, button: 'left', clickCount: 1});
          result = await window.webContents.executeJavaScript(`(async()=>{${head}${read}})()`);
        }
      } else if (action === 'plugin-market') {
        // The production settings page, as a user operates it.
        const ids = 'install' in value && Array.isArray(value.install) ? value.install.filter(entry => typeof entry === 'string') : [];
        const enable = 'enable' in value && value.enable === true;
        result = await window.webContents.executeJavaScript(`(async()=>{
          const ids=${JSON.stringify(ids)}, enable=${JSON.stringify(enable)};
          const wait=async(read,label)=>{const deadline=performance.now()+60000;for(;;){const found=read();if(found)return found;
            if(performance.now()>deadline)throw new Error('DESKTOP_DEV_PLUGIN_MARKET_TIMEOUT:'+label+':'+(document.querySelector('.settings-workspace')?.textContent??'').slice(0,600));
            await new Promise(resolve=>setTimeout(resolve,50));}};
          const button=(text,root=document)=>[...root.querySelectorAll('button')].find(item=>item.textContent.trim()===text&&!item.disabled);
          (await wait(()=>document.querySelector('button.nav-item[aria-label="设置"]'),'navigation')).click();
          // The note host is loaded lazily once and then mounts the page again.
          for(let current;;){const found=await wait(()=>document.querySelector('.settings-workspace'),'workspace');if(found===current)break;current=found;await new Promise(resolve=>setTimeout(resolve,3000));}
          (await wait(()=>button('插件',document.querySelector('nav[aria-label="设置分类"]')??document.createElement('nav')),'settings')).click();
          (await wait(()=>button('插件市场'),'market')).click();
          const marketList='[role="group"][aria-label="插件市场"]', installedList='[role="group"][aria-label="已安装插件"]';
          const idle=()=>document.querySelector('.plugin-settings-layout')?.getAttribute('aria-busy')==='false';
          await wait(()=>document.querySelector(marketList)&&idle(),'market-list');
          const rows=list=>[...document.querySelectorAll(list+' .plugin-settings-item')];
          const pick=async(list,id)=>{await wait(()=>rows(list).length>0,'rows');
            for(const row of rows(list)){row.click();await new Promise(resolve=>setTimeout(resolve,50));
              if(document.querySelector('.plugin-settings-detail header p')?.textContent===id)return;}
            throw new Error('DESKTOP_DEV_PLUGIN_MARKET_ROW_MISSING:'+id);};
          const notices=[];
          for(const id of ids){
            await pick(marketList,id); button('安装',document.querySelector('.plugin-settings-detail')).click();
            notices.push((await wait(()=>idle()&&!document.querySelector('.plugin-settings-detail .primary-button:not(:disabled)')&&document.querySelector('.plugin-settings-message'),'install-'+id)).textContent);
          }
          const market=rows(marketList).map(row=>row.textContent), reply=await window.researchAssistantDesktop.invoke('list_plugin_market','{}');
          if(!reply.ok)throw new Error('DESKTOP_DEV_PLUGIN_MARKET_LISTING_FAILED'); const source=JSON.parse(reply.result.json).source;
          const errors=[...document.querySelectorAll('.plugin-settings-error')].map(item=>item.textContent);
          button('已安装').click();
          await wait(()=>document.querySelector(installedList)||document.querySelector('.plugin-settings-toolbar select'),'installed');
          if(enable)for(const id of ids){await pick(installedList,id);button('启用',document.querySelector('.plugin-settings-detail')).click();
            await wait(()=>button('禁用',document.querySelector('.plugin-settings-detail'))&&idle(),'enable-'+id);}
          await wait(()=>idle(),'installed-idle');
          const installed=rows(installedList).map(row=>row.textContent);
          return {source,market,installed,errors,notices,navigation:[...document.querySelectorAll('button.nav-item')].map(item=>item.getAttribute('aria-label'))};
        })()`);
      } else if (action === 'literature-runtime-chain') {
        result = await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const conversationId=crypto.randomUUID();
          const session=await invoke('agent_create_conversation',{request:{conversationId}});
          if(session.conversationId!==conversationId||session.watermark!==0)throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_AGENT_CREATE_INVALID');
          const history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:20,snapshotId:null}});
          if(history.conversationId!==conversationId||history.watermark!==0||!Array.isArray(history.events))throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_AGENT_READ_INVALID');
          const docling=await invoke('get_docling_service_status',{});
          if(docling===null||typeof docling!=='object'||typeof docling.state!=='string')throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_DOCLING_STATUS_INVALID');
          let semantic;
          try {semantic=await invoke('get_semantic_index_status',{});}
          catch(cause) {
            // The isolated Electron composition intentionally has no embedding
            // worker. Preserve that typed Core admission instead of treating a
            // missing optional worker as a plugin protocol failure.
            if(!String(cause).includes('worker_unavailable'))throw cause;
            semantic={spaces:[],runningJobIds:[],reconciliationRequired:false,unavailable:true};
          }
          if(semantic===null||typeof semantic!=='object'||!Array.isArray(semantic.spaces)||!Array.isArray(semantic.runningJobIds)||typeof semantic.reconciliationRequired!=='boolean')throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_SEMANTIC_STATUS_INVALID');
          const browser=await invoke('get_browser_connector_status',{});
          if(browser===null||typeof browser!=='object'||typeof browser.endpoint!=='string'||typeof browser.available!=='boolean'||typeof browser.message!=='string')throw new Error('DESKTOP_DEV_LITERATURE_CHAIN_BROWSER_STATUS_INVALID');
          return {agent:{conversationId,watermark:history.watermark,eventCount:history.events.length},docling:{state:docling.state},semantic:{available:semantic.unavailable!==true,spaceCount:semantic.spaces.length,runningJobCount:semantic.runningJobIds.length,reconciliationRequired:semantic.reconciliationRequired},browser:{available:browser.available,endpoint:browser.endpoint}};
        })()`);
      }
      else if (action === 'manage-runtime-plugins') result = await window.webContents.executeJavaScript(managePluginsProbe(value));
      else if (action === 'read-note') {
        if (!('pageId' in value) || typeof value.pageId !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.pageId)) throw new Error('DESKTOP_DEV_PAGE_ID_INVALID');
        result = await window.webContents.executeJavaScript(`(async()=>{const reply=await window.researchAssistantDesktop.invoke('load_note_document',JSON.stringify({pageId:${JSON.stringify(value.pageId)}}));
          if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_READ_FAILED');const note=JSON.parse(reply.result.json);
          return {pageId:note.page.id,title:note.page.title,blocks:note.document.blocks.map(block=>({id:block.id,type:block.type,kind:block.content.kind,...(block.content.kind==='embed'?{embedKind:block.content.embedKind,targetId:block.content.targetId,label:block.content.labelSnapshot,props:block.props}:{})}))};})()`);
      } else if (action === 'note-embed') {
        // The production note editor, as a user operates it. With `embedKind`
        // and `pick` it makes a note, types `/` (or, where typing does not reach
        // the editor, presses its add-block control, which opens the same menu),
        // chooses the offered kind and the named content, checks that a single
        // click on the inserted picture keeps the note and that its handles
        // narrow it, and double-clicks it. With `pageId`
        // it opens that note and reads its cards. The names are data. (The
        // parameter is not called `kind`: that key names this message itself.)
        const pageId = 'pageId' in value ? value.pageId : undefined, kind = 'embedKind' in value ? value.embedKind : undefined, pick = 'pick' in value ? value.pick : undefined;
        if (!value || typeof value !== 'object' || (pageId === undefined && kind === undefined)
          || (pageId !== undefined && (typeof pageId !== 'string' || !/^[a-f0-9-]{36}$/u.test(pageId)))
          || (kind !== undefined && (typeof kind !== 'string' || kind === '' || typeof pick !== 'string' || pick === ''))
          || (pageId !== undefined && kind !== undefined)) throw new Error('DESKTOP_DEV_NOTE_EMBED_INPUT_INVALID');
        result = await window.webContents.executeJavaScript(`(async()=>{
          const pageId=${JSON.stringify(pageId)}, kind=${JSON.stringify(kind)}, pick=${JSON.stringify(pick)};
          const text=node=>(node?.textContent??'').replace(/\s+/g,' ').trim();
          const notices=()=>[...document.querySelectorAll('[role="status"], [role="alert"]')].map(text).filter(value=>value!==''&&value!=='通知 alt+T').slice(0,20);
          const shown=()=>text(document.querySelector('main')).slice(0,600);
          // Each step is named, so a run that stops says where.
          const stages=[]; const at=name=>{stages.push(name);};
          const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
          const wait=async(read,label,limit=30000)=>{const deadline=performance.now()+limit;for(;;){const found=read();if(found)return found;
            if(performance.now()>deadline)throw new Error('DESKTOP_DEV_NOTE_EMBED_TIMEOUT:'+label+':'+JSON.stringify(notices())+':'+shown());
            await pause(50);}};
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_EMBED_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const editable=()=>document.querySelector('.bn-editor[contenteditable="true"], .bn-editor [contenteditable="true"]');
          const cards=()=>[...document.querySelectorAll('.note-embed')];
          const pictures=card=>[...card.querySelectorAll('.note-embed-figure img, .note-embed-picture img')].map(img=>[img.naturalWidth,img.naturalHeight]);
          // How wide the picture is shown, and in which frame: the reference may be narrower than its picture.
          const frameOf=card=>card.closest('.note-image-resizable');
          const shownSize=card=>{const img=card.querySelector('.note-embed-figure img');if(!img)return null;const box=img.getBoundingClientRect();return [Math.round(box.width),Math.round(box.height)];};
          const cardText=card=>({text:text(card),name:card.getAttribute('aria-label'),openable:card.tagName==='BUTTON',pictures:pictures(card),shown:shownSize(card),
            frame:frameOf(card)?.style.width??null,handles:frameOf(card)?.querySelectorAll('.note-image-resize-handle').length??0});
          // Views stay mounted; the current navigation item and the selected tab say where the user is.
          const currentView=()=>document.querySelector('button.nav-item.active')?.getAttribute('aria-label')??null;
          const selectedTab=()=>{const tab=document.querySelector('[role="tab"][aria-selected="true"]');return tab?tab.getAttribute('aria-label')??text(tab):null;};
          const work=(async()=>{
          at('start');
          // A note is made through Core; the editor that opens it is the production
          // one. The page event is what the notes navigation itself dispatches.
          const page=pageId===undefined?(await invoke('create_note_page',{draft:{title:'Synthetic note embed'}})).page:{id:pageId};
          at('note made');
          window.dispatchEvent(new CustomEvent('research-assistant:open-note-page',{detail:page.id}));
          await wait(editable,'editor');
          at('editor open');
          // The session and the plugins that may serve the note settle first.
          await pause(pageId===undefined?1500:3000);
          if(pageId!==undefined) {
            const shownCards=await wait(()=>{const found=cards();return found.length?found:undefined;},'card');
            at('card shown');
            try {await wait(()=>pictures(shownCards[0]).some(([width])=>width>0)?true:undefined,'reopened picture',20000); at('reopened picture drawn');}
            catch {at('reopened picture missing');}
            await pause(1500);
            return {pageId,cards:cards().map(cardText),notices:notices(),stages,currentView:currentView(),selectedTab:selectedTab()};
          }
          const editor=editable(); editor.focus();
          // The title block admits no typed menu. A new note has only its title
          // line, so Enter opens the first body paragraph, as a user does.
          const body=()=>[...editor.querySelectorAll('p')].find(node=>!node.closest('.document-title'));
          const selection=getSelection();
          const caret=(node,end)=>{selection.removeAllRanges();const range=document.createRange();range.selectNodeContents(node);range.collapse(!end);selection.addRange(range);};
          const key=(node,name)=>node.dispatchEvent(new KeyboardEvent(name,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
          if(!body()) {
            const line=editor.querySelector('.document-title p')??editor.querySelector('p')??editor;
            caret(line,true); key(line,'keydown'); key(line,'keyup');
            await wait(body,'body paragraph',5000);
          }
          at('body paragraph ready');
          const paragraph=body(); caret(paragraph,false);
          at('caret placed');
          // The editor reads its caret from the document's selection, which it is told about after the change.
          await pause(400);
          document.execCommand('insertText',false,'/');
          at('slash typed');
          const options=()=>[...document.querySelectorAll('[role="option"]')];
          const entryFor=()=>options().find(item=>text(item).startsWith(kind));
          // What the editor did with the character: an open menu still loading shows no option yet.
          const seen=()=>({menu:options().map(text),menuState:{root:!!document.querySelector('.bn-suggestion-menu'),loader:!!document.querySelector('.bn-suggestion-menu-loader'),
            container:!!document.querySelector('.synchronized-suggestion-menu-container'),text:text(document.querySelector('.bn-suggestion-menu')),
            decoration:document.querySelectorAll('.bn-suggestion-decorator').length},
            focused:document.activeElement?.className?.toString().slice(0,80),html:editor.innerHTML.slice(0,2500)});
          let entry, openedBy='typed';
          try { entry=await wait(entryFor,'slash entry',6000); }
          catch (cause) {
            at('slash entry not found after typing');
            const typed=seen();
            // The editor's own add-block control opens the same menu where the caret is.
            const addButton=()=>document.querySelector('button[aria-label="添加块"]');
            try { await wait(addButton,'add-block control',5000); addButton().click(); openedBy='add-block control'; entry=await wait(entryFor,'slash entry from the add-block control',10000); }
            catch (second) { at('slash entry missing'); return {failed:'slash entry',stages,notices:notices(),main:shown(),editor:text(editor).slice(0,300),typed,after:seen()}; }
          }
          const menu=options().map(text);
          at('slash entry found');
          entry.click();
          at('slash entry clicked');
          const items=()=>[...document.querySelectorAll('.note-embed-picker-item')];
          const listed=await wait(()=>{const found=items();return found.length?found:undefined;},'picker');
          at('picker listed');
          const choice=listed.find(item=>text(item).includes(pick));
          if(!choice)throw new Error('DESKTOP_DEV_NOTE_EMBED_PICK_MISSING:'+JSON.stringify(listed.map(text)));
          const picker=listed.map(text);
          choice.click();
          at('content chosen');
          const card=await wait(()=>document.querySelector('button.note-embed'),'openable card');
          await pause(1000);
          at('card openable');
          // A picture arrives with the description, or when the content has been saved.
          try {await wait(()=>pictures(card).some(([width])=>width>0)?true:undefined,'card picture',20000); at('card picture drawn');}
          catch {at('card picture missing');}
          const inserted=cardText(card);
          // A pointer's single click only selects the reference; it stays in the note.
          card.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));
          await pause(800);
          const singleClickStayed=currentView()!=='图稿';
          at(singleClickStayed?'single click kept the note':'single click opened the diagram');
          // A picture the provider lets be resized has the handles of an image.
          // Their keyboard steps are the note's to keep, and come back on reopen.
          let narrowed=null;
          const rightHandle=frameOf(card)?.querySelector('.note-image-resize-handle[data-side="right"]');
          if(rightHandle) {
            for(let step=0;step<3;step++){rightHandle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',keyCode:37,which:37,bubbles:true,cancelable:true}));await pause(200);}
            await pause(500);
            narrowed={frame:frameOf(card)?.style.width??null,shown:shownSize(card)};
            at(narrowed.frame!==inserted.frame?'card narrowed':'card not narrowed');
          } else at('card not resizable');
          cards()[0]?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));
          at('card double-clicked');
          // Opening only navigates: the content's view becomes the current one and shows the target.
          let moved=false;
          try {await wait(()=>currentView()==='图稿'&&selectedTab()===pick?'moved':undefined,'diagram view and tab',15000); moved=true;} catch { /* reported by the flag */ }
          at(moved?'diagram view current':'diagram view not reached');
          await pause(1500);
          return {pageId:page.id,openedBy,menu,picker,card:inserted,singleClickStayed,narrowed,moved,currentView:currentView(),selectedTab:selectedTab(),notices:notices(),main:shown(),stages};
          })();
          // A step that never completes is reported with the steps before it.
          return await Promise.race([work, pause(90000).then(()=>({timedOut:true,stages,notices:notices(),main:shown()}))]);
        })()`);
      } else if (action === 'writing-compile') {
        const mainSource = String.raw`\documentclass{article}
\begin{document}
\input{sections/introduction}
\end{document}
`, introSource = '\\section{Forward and inverse SyncTeX target.}\nSynthetic migration fixture.\n';
        result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const createOp='create_runtime_manuscript', package_=await findPackage(createOp,'project');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
        const packageKey=package_.packageKey, invoke=(command,args)=>callPluginOp(package_,command,args,'DESKTOP_DEV_WRITING_COMMAND_FAILED');
        const manuscript=await invoke(createOp,{draft:{projectId:null,title:'Synthetic Electron TeX',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          await invoke('save_runtime_manuscript_file',{request:{manuscriptId,relativePath:'main.tex',content:${JSON.stringify(mainSource)},expectedSha256:null}});
          await invoke('create_runtime_manuscript_file',{manuscriptId,relativePath:'sections/introduction.tex',content:${JSON.stringify(introSource)}});
          const toolchain=await invoke('detect_runtime_latex_toolchain',{});
          if(!toolchain.available||!toolchain.supportedEngines?.includes('xelatex'))throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
          const run=await invoke('start_runtime_manuscript_compile',{manuscriptId,engine:'xelatex',options:{draft:false,stopOnFirstError:false,fromScratch:true}});
          const deadline=performance.now()+120000;let current;
          do {await new Promise(resolve=>setTimeout(resolve,100));current=await invoke('get_runtime_manuscript_compile_run',{runId:run.id});}
          while((current.status==='queued'||current.status==='running')&&performance.now()<deadline);
          if(current.status!=='succeeded')throw new Error('DESKTOP_DEV_WRITING_COMPILE_FAILED:'+current.status);
          const pdf=await invoke('read_runtime_manuscript_compile_pdf',{runId:run.id});
          if(!Array.isArray(pdf)||pdf.length<5||String.fromCharCode(...pdf.slice(0,5))!=='%PDF-')throw new Error('DESKTOP_DEV_WRITING_PDF_INVALID');
          const forward=await invoke('forward_runtime_manuscript_synctex',{runId:run.id,relativePath:'sections/introduction.tex',line:1,column:1});
          if(!Array.isArray(forward)||forward.length===0)throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_FORWARD_EMPTY');
          const location=forward[0];
          const inverse=await invoke('inverse_runtime_manuscript_synctex',{runId:run.id,page:location.page,x:location.x,y:location.y});
          if(!Array.isArray(inverse)||!inverse.some(item=>item.relativePath==='sections/introduction.tex'&&item.line===1))throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_INVERSE_MISMATCH');
          return {packageKey,manuscriptId,runId:run.id,status:current.status,pdfBytes:pdf.length,forwardPage:location.page,inversePath:'sections/introduction.tex',inverseLine:1};
        } finally {await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);}
      })()`);
      } else if (action === 'writing-compile-failure') {
        const invalidSource = String.raw`\documentclass{article}
\begin{document}
\undefinedMigrationCommand
\end{document}
`;
        result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const createOp='create_runtime_manuscript', package_=await findPackage(createOp,'project');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
        const invoke=(command,args)=>callPluginOp(package_,command,args,'DESKTOP_DEV_WRITING_COMMAND_FAILED');
        const manuscript=await invoke(createOp,{draft:{projectId:null,title:'Synthetic Failed TeX',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          await invoke('save_runtime_manuscript_file',{request:{manuscriptId,relativePath:'main.tex',content:${JSON.stringify(invalidSource)},expectedSha256:null}});
          const toolchain=await invoke('detect_runtime_latex_toolchain',{});
          if(!toolchain.available||!toolchain.supportedEngines?.includes('xelatex'))throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
          const run=await invoke('start_runtime_manuscript_compile',{manuscriptId,engine:'xelatex',options:{draft:false,stopOnFirstError:true,fromScratch:true}});
          const deadline=performance.now()+120000;let current;
          do {await new Promise(resolve=>setTimeout(resolve,100));current=await invoke('get_runtime_manuscript_compile_run',{runId:run.id});}
          while((current.status==='queued'||current.status==='running')&&performance.now()<deadline);
          if(current.status!=='failed')throw new Error('DESKTOP_DEV_WRITING_FAILURE_STATUS_INVALID:'+current.status);
          if(!current.diagnostics.some(item=>item.severity==='error'))throw new Error('DESKTOP_DEV_WRITING_FAILURE_DIAGNOSTIC_MISSING');
          return {status:current.status,diagnosticCount:current.diagnostics.length,artifactKinds:current.artifacts.map(item=>item.kind)};
        } finally {await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);}
      })()`);
      }
      else if (action === 'agent-bound') result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const errPrefix='DESKTOP_DEV_WRITING_AGENT_COMMAND_FAILED', invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error(errPrefix+':'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const createOp='create_runtime_manuscript', package_=await findPackage(createOp,'project');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_AGENT_PACKAGE_MISSING');
        const packageKey=package_.packageKey, pluginInvoke=(command,args)=>callPluginOp(package_,command,args,errPrefix);
        const manuscript=await pluginInvoke(createOp,{draft:{projectId:null,title:'Synthetic Electron Agent Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        const conversationId=crypto.randomUUID(), operationId=crypto.randomUUID(), request={operationId,id:conversationId,binding:{kind:'manuscript',resourceId:manuscriptId}};
        try {
          const proof=await invoke('agent_create_bound_conversation',{request});
          if(proof.conversationId!==conversationId||proof.operationId!==operationId||proof.family!=='agent.conversation.create_bound')throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_PROOF_INVALID');
          const status=await invoke('agent_read_bound_conversation_creation_status',{request});
          if(status.conversationId!==conversationId||status.operationId!==operationId||status.status?.type!=='committed')throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_STATUS_INVALID');
          const metadata=await invoke('agent_read_conversation_metadata',{request:{id:conversationId,binding:{kind:'manuscript',resourceId:manuscriptId}}});
          if(metadata.conversation?.id!==conversationId)throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_METADATA_INVALID');
          return {packageKey,manuscriptId,conversationId,proof:proof.family,status:status.status.type,metadata:metadata.conversation.id};
        } finally {
          await invoke('agent_delete_conversation',{request:{schemaVersion:1,requestId:crypto.randomUUID(),conversationId,binding:{kind:'manuscript',resourceId:manuscriptId},expectedTitle:'新对话',expectedDurableCount:0,force:true,expectedEpoch:null}}).catch(()=>undefined);
          await pluginInvoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'agent-fixture-create') result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const errPrefix='DESKTOP_DEV_WRITING_FIXTURE_COMMAND_FAILED', invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));if(!reply.ok)throw new Error(errPrefix+':'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        await invoke('set_ai_credential',{providerId:'deepseek',apiKey:'native-acceptance-fixture'});
        await invoke('save_llm_provider_config',{draft:{providerId:'deepseek',enabled:true,baseUrl:'https://api.deepseek.com',timeoutMs:60000}});
        const config=await invoke('get_llm_configuration',{}), provider=config.providers?.find(item=>item.providerId==='deepseek');
        if(!provider?.enabled||!provider.credentialConfigured||provider.baseUrl!=='https://api.deepseek.com')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PROVIDER_INVALID');
        const createOp='create_runtime_manuscript', package_=await findPackage(createOp,'project');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PACKAGE_MISSING');
        const packageKey=package_.packageKey, pluginInvoke=(command,args)=>callPluginOp(package_,command,args,errPrefix);
        const manuscript=await pluginInvoke(createOp,{draft:{projectId:null,title:'Synthetic Electron Agent Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        if(typeof manuscriptId!=='string')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_MANUSCRIPT_INVALID');
        const content='Synthetic Electron Agent fixture.';
        try {
          const file=await pluginInvoke('save_runtime_manuscript_file',{request:{manuscriptId,relativePath:'main.tex',content,expectedSha256:null}});
          if(file.relativePath!=='main.tex'||typeof file.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(file.sha256))throw new Error('DESKTOP_DEV_WRITING_FIXTURE_FILE_INVALID');
          return {packageKey,manuscriptId,relativePath:file.relativePath,sha256:file.sha256,content,providerId:provider.providerId,providerConfigured:provider.credentialConfigured};
        } catch (cause) {await pluginInvoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);throw cause;}
      })()`);
      else if (action === 'agent-tool') {
        const manuscriptId='manuscriptId' in value&&typeof value.manuscriptId==='string'?value.manuscriptId:'';
        const expectedSha256='expectedSha256' in value&&typeof value.expectedSha256==='string'?value.expectedSha256:'';
        if(!/^[a-f0-9-]{36}$/u.test(manuscriptId)||!/^[a-f0-9]{64}$/u.test(expectedSha256))throw new Error('DESKTOP_DEV_WRITING_TOOL_FIXTURE_INVALID');
        const deliveryObserver=bridge.observe('research-writing-file-delivery',event=>{void window.webContents.executeJavaScript(`globalThis.__desktopDevelopmentDeliveryQueue??=[];globalThis.__desktopDevelopmentDeliveryQueue.push(${JSON.stringify(event.json)});`).catch(()=>undefined);});
        try { result=await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_TOOL_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const conversationId=crypto.randomUUID(),requestId=crypto.randomUUID(),operationId=crypto.randomUUID(),binding={kind:'manuscript',resourceId:${JSON.stringify(manuscriptId)}};
          await invoke('agent_create_bound_conversation',{request:{operationId,id:conversationId,binding}});
          const request={conversationId,requestId,text:'Apply the approved synthetic writing patch.',userInput:[],context:{manuscriptId:${JSON.stringify(manuscriptId)},files:[{relativePath:'main.tex',expectedDiskSha256:${JSON.stringify(expectedSha256)},buffer:null,selection:null}]},resources:[],retrieval:null,model:{providerId:'deepseek',modelId:'deepseek-v4-pro',reasoningEffort:null,serviceTier:null},sessionConfig:null,turnConfig:null};
          const preview=await invoke('agent_prepare_writing_submission',{request}),input=preview.input,model=input.model;
          const scope={conversationId,requestId,manuscriptId:${JSON.stringify(manuscriptId)},contextSnapshotId:preview.contextSnapshotId};
          const workspace=await invoke('agent_prepare_writing_workspace',{request:{scope,buffers:[]}});
          if(workspace.approved!==true)throw new Error('DESKTOP_DEV_WRITING_TOOL_WORKSPACE_NOT_APPROVED');
          const approval=await invoke('agent_approve_writing_workspace',{request:{scope,turnId:workspace.turnId,leaseId:workspace.leaseId,manifestHash:workspace.manifestHash}});
          if(approval.approved!==true)throw new Error('DESKTOP_DEV_WRITING_TOOL_WORKSPACE_APPROVAL_INVALID');
          let deliveryRequest=null,deliveryFailure=null,deliveryReady=Promise.withResolvers();
          globalThis.__desktopDevelopmentDeliveryQueue=[];
          const deliveryTask=(async()=>{while(globalThis.__desktopDevelopmentDeliveryQueue?.length===0)await new Promise(resolve=>setTimeout(resolve,10));try{const incoming=JSON.parse(globalThis.__desktopDevelopmentDeliveryQueue.shift());if(!incoming||typeof incoming!=='object'||incoming.scope?.conversationId!==conversationId||incoming.scope?.requestId!==requestId)throw new Error('DESKTOP_DEV_WRITING_DELIVERY_IDENTITY_INVALID');deliveryRequest=incoming;const review=await invoke('agent_review_writing_workspace_binding',{request:incoming.binding}),changes=review.changes.map(change=>({path:change.path,before:change.before,after:change.after}));if(changes.length===0)throw new Error('DESKTOP_DEV_WRITING_DELIVERY_EMPTY');const proposal=await invoke('agent_publish_writing_proposal',{request:{binding:incoming.binding,changes}}),application={conversationId,manuscriptId:${JSON.stringify(manuscriptId)},proposalId:proposal.proposalId,operationId:crypto.randomUUID()};await invoke('agent_writing_proposal_application',{request:{action:'begin',scope:application,buffers:[]}});for(const change of changes)await invoke('agent_writing_proposal_application',{request:{action:'applyDisk',scope:application,path:change.path}});deliveryReady.resolve({changes:changes.length,proposalId:proposal.proposalId,application});await invoke('agent_report_writing_file_delivery',{result:{request:incoming,complete:true,message:'Synthetic Electron delivery applied.'}});}catch(error){deliveryFailure=String(error);deliveryReady.reject(error);}})();
          void deliveryTask;
          const start=await invoke('agent_start_writing_submission',{request:{conversationId,requestId,manuscriptId:${JSON.stringify(manuscriptId)},contextSnapshotId:preview.contextSnapshotId,model:{providerId:model.providerId,modelId:model.modelId,revision:null},mode:'deepSeekNonThinking'}});
          const deadline=performance.now()+60000;let history;
          do {await new Promise(resolve=>setTimeout(resolve,100));history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:100,snapshotId:null}});} while(performance.now()<deadline&&!JSON.stringify(history).includes('turnFinished'));
          const encoded=JSON.stringify(history),toolCall=encoded.includes('research_apply_patch'),toolResult=encoded.includes('toolResult');
          if(!toolCall||!toolResult)throw new Error('DESKTOP_DEV_WRITING_TOOL_RECEIPT_MISSING');
          const terminal=encoded.includes('\"type\":\"turnFinished\"')&&encoded.includes('\"outcome\":\"completed\"');
          if(!terminal)throw new Error('DESKTOP_DEV_WRITING_TOOL_TERMINAL_MISSING');
          let deliveryReceipt=await deliveryReady.promise;await invoke('agent_acknowledge_writing_file_delivery',{request:{scope:deliveryRequest.scope,turnId:deliveryRequest.turnId}});if(deliveryFailure!==null)throw new Error(deliveryFailure);
          const durable=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:100,snapshotId:null}});
          if(!JSON.stringify(durable).includes('research_apply_patch'))throw new Error('DESKTOP_DEV_WRITING_TOOL_DURABLE_HISTORY_MISSING');
          return {conversationId,requestId,turnId:start.turnId,toolCall,toolResult,terminal,durable:true,delivery:deliveryReceipt!==null,eventCount:history.events?.length??0};
        })()`); } finally {deliveryObserver?.();}
      }
      else if (action === 'agent-delivery-reopen') {
        const conversationId='conversationId' in value&&typeof value.conversationId==='string'?value.conversationId:'';
        const manuscriptId='manuscriptId' in value&&typeof value.manuscriptId==='string'?value.manuscriptId:'';
        if(!/^[a-f0-9-]{36}$/u.test(conversationId)||!/^[a-f0-9-]{36}$/u.test(manuscriptId))throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_INPUT_INVALID');
        result=await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const history=await invoke('agent_read_history',{request:{conversationId:${JSON.stringify(conversationId)},afterSeq:0,limit:100,snapshotId:null}}),encoded=JSON.stringify(history),deliveries=await invoke('agent_list_writing_file_deliveries',{request:{manuscriptId:${JSON.stringify(manuscriptId)},after:null,limit:64}});
          if(!encoded.includes('research_apply_patch')||!encoded.includes('research_deliver_files')||!encoded.includes('"outcome":"completed"'))throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_HISTORY_INVALID');
          if(!Array.isArray(deliveries.items)||deliveries.items.length!==0)throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_UNSETTLED');
          return {conversationId:${JSON.stringify(conversationId)},historyDurable:true,deliverySettled:true,pendingDeliveries:deliveries.items.length};
        })()`);
      }
      else if (action === 'agent-cancel-recovery') {
        const manuscriptId='manuscriptId' in value&&typeof value.manuscriptId==='string'?value.manuscriptId:'';
        const expectedSha256='expectedSha256' in value&&typeof value.expectedSha256==='string'?value.expectedSha256:'';
        if(!/^[a-f0-9-]{36}$/u.test(manuscriptId)||!/^[a-f0-9]{64}$/u.test(expectedSha256))throw new Error('DESKTOP_DEV_WRITING_CANCEL_FIXTURE_INVALID');
        result=await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_CANCEL_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const conversationId=crypto.randomUUID(),requestId=crypto.randomUUID(),operationId=crypto.randomUUID(),binding={kind:'manuscript',resourceId:${JSON.stringify(manuscriptId)}};
          try {
            await invoke('agent_create_bound_conversation',{request:{operationId,id:conversationId,binding}});
            const request={conversationId,requestId,text:'Apply the approved synthetic writing patch.',userInput:[],context:{manuscriptId:${JSON.stringify(manuscriptId)},files:[{relativePath:'main.tex',expectedDiskSha256:${JSON.stringify(expectedSha256)},buffer:null,selection:null}]},resources:[],retrieval:null,model:{providerId:'deepseek',modelId:'deepseek-v4-pro',reasoningEffort:null,serviceTier:null},sessionConfig:null,turnConfig:null};
            const preview=await invoke('agent_prepare_writing_submission',{request}),model=preview.input.model;
            const scope={conversationId,requestId,manuscriptId:${JSON.stringify(manuscriptId)},contextSnapshotId:preview.contextSnapshotId};
            const workspace=await invoke('agent_prepare_writing_workspace',{request:{scope,buffers:[]}});
            if(workspace.approved!==true)throw new Error('DESKTOP_DEV_WRITING_CANCEL_WORKSPACE_NOT_APPROVED');
            const approval=await invoke('agent_approve_writing_workspace',{request:{scope,turnId:workspace.turnId,leaseId:workspace.leaseId,manifestHash:workspace.manifestHash}});
            if(approval.approved!==true)throw new Error('DESKTOP_DEV_WRITING_CANCEL_WORKSPACE_APPROVAL_INVALID');
            const start=await invoke('agent_start_writing_submission',{request:{conversationId,requestId,manuscriptId:${JSON.stringify(manuscriptId)},contextSnapshotId:preview.contextSnapshotId,model:{providerId:model.providerId,modelId:model.modelId,revision:null},mode:'deepSeekNonThinking'}});
            if(typeof start.turnId!=='string'||typeof start.runId!=='string')throw new Error('DESKTOP_DEV_WRITING_CANCEL_START_INVALID');
            const startedDeadline=performance.now()+15000;let history;
            do {await new Promise(resolve=>setTimeout(resolve,100));history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:100,snapshotId:null}});} while(performance.now()<startedDeadline&&!JSON.stringify(history).includes('modelRequestStarted'));
            const interrupt=await invoke('agent_interrupt_turn',{request:{conversationId,turnId:start.turnId}});
            if(interrupt.conversationId!==conversationId||interrupt.turnId!==start.turnId||interrupt.cancellationRequested!==true)throw new Error('DESKTOP_DEV_WRITING_CANCEL_NOT_ACCEPTED');
            const terminalDeadline=performance.now()+30000;
            do {await new Promise(resolve=>setTimeout(resolve,100));history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:100,snapshotId:null}});} while(performance.now()<terminalDeadline&&!JSON.stringify(history).includes('turnFinished'));
            const encoded=JSON.stringify(history),modelStarted=encoded.includes('modelRequestStarted'),toolResult=history.events?.some(event=>event.payload?.type==='toolResult'&&event.payload.isError===false)===true,cancelled=encoded.includes('"outcome":"canceled"'),interrupted=encoded.includes('"outcome":"interrupted"'),terminal=encoded.includes('"type":"turnFinished"')&&(cancelled||interrupted);
            if(!modelStarted||toolResult||!terminal)throw new Error('DESKTOP_DEV_WRITING_CANCEL_TERMINAL_INVALID');
            const restored=await invoke('agent_restore_writing_submission',{request:{conversationId,requestId,manuscriptId:${JSON.stringify(manuscriptId)}}});
            if(restored.conversationId!==conversationId||restored.requestId!==requestId||restored.manuscriptId!==${JSON.stringify(manuscriptId)}||restored.turnId!==start.turnId)throw new Error('DESKTOP_DEV_WRITING_CANCEL_RESTORE_INVALID');
            const durable=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:100,snapshotId:null}}),durableEncoded=JSON.stringify(durable);
            if(!durableEncoded.includes('"outcome":"canceled"')&&!durableEncoded.includes('"outcome":"interrupted"'))throw new Error('DESKTOP_DEV_WRITING_CANCEL_DURABLE_HISTORY_MISSING');
            return {conversationId,requestId,turnId:start.turnId,runId:start.runId,cancelled:true,terminal:true,outcome:cancelled?'canceled':'interrupted',durable:true,restored:true,eventCount:durable.events?.length??0};
          } finally {
            await invoke('agent_delete_conversation',{request:{schemaVersion:1,requestId:crypto.randomUUID(),conversationId,binding,expectedTitle:'新对话',expectedDurableCount:0,force:true,expectedEpoch:null}}).catch(()=>undefined);
          }
        })()`);
      }
      else if (action === 'agent-fixture-cleanup') {
        const packageKey='packageKey' in value&&typeof value.packageKey==='string'?value.packageKey:'';
        const manuscriptId='manuscriptId' in value&&typeof value.manuscriptId==='string'?value.manuscriptId:'';
        if(packageKey===''||!/^[a-f0-9-]{36}$/u.test(manuscriptId))throw new Error('DESKTOP_DEV_WRITING_FIXTURE_CLEANUP_INVALID');
        result=await window.webContents.executeJavaScript(`(async()=>{${PLUGIN_OPERATION_JS}const deleteOp='delete_runtime_manuscript', pkg=await findPackageByKey(${JSON.stringify(packageKey)},deleteOp,'project');await callPluginOp(pkg,deleteOp,{manuscriptId:${JSON.stringify(manuscriptId)}},'DESKTOP_DEV_WRITING_FIXTURE_CLEANUP_FAILED');return true;})()`);
      }
      else if (action === 'agent-history-cancel') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_AGENT_HISTORY_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const conversationId=crypto.randomUUID();
        try {
          const created=await invoke('agent_create_conversation',{request:{conversationId}});
          if(created.conversationId!==conversationId||created.watermark!==0)throw new Error('DESKTOP_DEV_WRITING_AGENT_HISTORY_CREATE_INVALID');
          const history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:1,snapshotId:null}});
          if(history.conversationId!==conversationId||history.watermark!==0||!Array.isArray(history.events))throw new Error('DESKTOP_DEV_WRITING_AGENT_HISTORY_READ_INVALID');
          const resourceId=await invoke('agent_create_history_wait',{});
          if(!Number.isInteger(resourceId)||resourceId<0)throw new Error('DESKTOP_DEV_WRITING_AGENT_HISTORY_RESOURCE_INVALID');
          const wait=invoke('agent_wait_for_history_cancellable',{resourceId,request:{conversationId,afterSeq:history.watermark,waitMs:30000}});
          await new Promise(resolve=>setTimeout(resolve,50));
          await invoke('agent_cancel_history_wait',{resourceId});
          try {await wait; throw new Error('DESKTOP_DEV_WRITING_AGENT_HISTORY_CANCEL_NOT_OBSERVED');}
          catch(cause) {if(!String(cause).includes('cancelled'))throw cause;}
          return {conversationId,resourceId,cancelled:true,watermark:history.watermark};
        } finally {
          await invoke('agent_delete_conversation',{request:{schemaVersion:1,requestId:crypto.randomUUID(),conversationId,binding:null,expectedTitle:'新对话',expectedDurableCount:0,force:true,expectedEpoch:null}}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'writing-hbs-commit') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_HBS_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const created=await invoke('create_note_page',{draft:{title:'Synthetic HBS delivery note'}}), pageId=created.page.id;
        try {
          const before=await invoke('hbs_read_document',{kind:'note',resourceId:pageId});
          const request={id:crypto.randomUUID(),expectedVersion:before.version,saved:before.saved,baseline:before.baseline};
          const receipt=await invoke('hbs_commit_document',{kind:'note',resourceId:pageId,request});
          const after=await invoke('hbs_read_document',{kind:'note',resourceId:pageId});
          if(after.version!==before.version+1||receipt.type!=='receipt'||receipt.snapshot?.version!==after.version)throw new Error('DESKTOP_DEV_WRITING_HBS_COMMIT_INVALID');
          return {pageId,versionBefore:before.version,versionAfter:after.version,receipt:true};
        } finally {
          const latest=await invoke('hbs_read_document',{kind:'note',resourceId:pageId}).catch(()=>null);
          if(latest!==null) await invoke('set_note_page_status',{request:{id:pageId,status:'trashed',expectedRevision:latest.version}}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'writing-bibliography-link') {
        const bibliographyPackageKey = 'packageKey' in value && typeof value.packageKey === 'string' ? value.packageKey : '';
        const bibliographyItemId = 'itemId' in value && typeof value.itemId === 'string' ? value.itemId : '';
        result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const createOp='create_runtime_manuscript', writing=await findPackage(createOp,'project');
        const literatureKey=${JSON.stringify(bibliographyPackageKey)}, literatureItemId=${JSON.stringify(bibliographyItemId)};
        if(!writing||typeof writing.packageKey!=='string'||typeof literatureKey!=='string'||literatureKey.length!==64||typeof literatureItemId!=='string'||literatureItemId.length===0)throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_PACKAGE_MISSING');
        const invoke=(command,args)=>callPluginOp(writing,command,args,'DESKTOP_DEV_WRITING_BIBLIOGRAPHY_COMMAND_FAILED');
        const manuscript=await invoke(createOp,{draft:{projectId:null,title:'Synthetic Bibliography Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          const entry={literatureItemId:literatureItemId,requestedKey:null,bibtexEntry:'@article{linkedLiterature, title={Synthetic Electron Literature}, author={Doe, Ada}, year={2026}}'};
          // Establish the managed bibliography projection before the first
          // cross-library binding. A fresh manuscript has no references.bib
          // receipt yet; the normal read path creates that baseline instead
          // of treating the absent file as a manual edit.
          await invoke('list_runtime_manuscript_bibliography_entries',{manuscriptId,includeUnusedAutomatic:true});
          await invoke('sync_runtime_manuscript_bibliography',{manuscriptId,entries:[]});
          await invoke('restore_runtime_manuscript_bibliography',{manuscriptId}).catch(()=>undefined);
          await invoke('create_runtime_manuscript_file',{manuscriptId,relativePath:'notes/README.md',content:'Synthetic bibliography source.'});
          let binding;
          try {binding=await invoke('bind_runtime_manuscript_citation',{manuscriptId,entry});}
          catch (cause) {
            const status=await invoke('get_runtime_manuscript_bibliography_status',{manuscriptId}).catch(error=>({error:String(error)}));
            const files=await invoke('list_runtime_manuscript_files',{manuscriptId}).catch(error=>({error:String(error)}));
            throw new Error(String(cause)+' status='+JSON.stringify(status)+' files='+JSON.stringify(files));
          }
          const entries=await invoke('list_runtime_manuscript_bibliography_entries',{manuscriptId,includeUnusedAutomatic:true});
          const linked=entries.find(item=>item.libraryItemId===literatureItemId);
          if(!linked||binding.literatureItemId!==literatureItemId||binding.manuscriptId!==manuscriptId)throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_LINK_INVALID');
          return {manuscriptId,literatureItemId,citationKey:linked.citationKey,linked:true,entryCount:entries.length};
        } finally {
          await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);
        }
      })()`);
      }
      else if (action === 'writing-note-catalog') result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const createOp='create_runtime_manuscript', writing=await findPackage(createOp,'project');
        if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PACKAGE_MISSING');
        const invoke=(command,args)=>callPluginOp(writing,command,args,'DESKTOP_DEV_WRITING_NOTE_CATALOG_COMMAND_FAILED');
        const manuscript=await invoke(createOp,{draft:{projectId:null,title:'Synthetic Writing Note Catalog Manuscript',rootPath:'main.tex'}}),manuscriptId=manuscript.id,noteId=crypto.randomUUID();
        try {
          const content=JSON.stringify({schemaVersion:1,noteId,blocks:[{id:'synthetic-note-block',type:'paragraph',props:{},content:{kind:'inline',items:[{type:'text',text:'Synthetic writing note catalog entry.',styles:[]}]},children:[]}]});
          await invoke('create_runtime_manuscript_file',{manuscriptId,relativePath:'notes/synthetic.ranote',content});
          const prepared=await invoke('prepare_runtime_writing_note_catalog',{retryErrors:false,scope:null});
          const page=await invoke('query_runtime_writing_note_catalog',{query:{category:'all',view:'recent',limit:20,cursor:null,search:null,sort:{field:'updatedAt',direction:'descending'}}});
          const item=page.items?.find(item=>item.target?.manuscriptId===manuscriptId&&item.target?.path==='notes/synthetic.ranote');
          if(!item||item.owner?.id!==manuscriptId)throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PROJECTION_INVALID');
          return {manuscriptId,noteId,processedCount:prepared.processedCount,pendingCount:prepared.pendingCount,errorCount:prepared.errorCount,itemId:item.id,title:item.title,snippet:item.snippet,linked:true};
        } finally {await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);}
      })()`);
      else if (action === 'writing-records-create') result = await window.webContents.executeJavaScript(`(async()=>{
        ${PLUGIN_OPERATION_JS}
        const createOp='create_runtime_manuscript', writing=await findPackage(createOp,'project');
        if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_RECORDS_PACKAGE_MISSING');
        const packageKey=writing.packageKey, invoke=(command,args)=>callPluginOp(writing,command,args,'DESKTOP_DEV_WRITING_RECORDS_COMMAND_FAILED');
        const manuscript=await invoke(createOp,{draft:{projectId:null,title:'Synthetic Writing Records Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          const file=await invoke('save_runtime_manuscript_file',{request:{manuscriptId,relativePath:'main.tex',content:'Synthetic persisted manuscript source.',expectedSha256:null}});
          await invoke('save_runtime_writing_session',{draft:{manuscriptId,openPaths:['main.tex'],activePath:'main.tex',cursorState:{line:1,column:0},layoutState:{split:'single'}}});
          const asset=await invoke('import_runtime_writing_note_asset',{manuscriptId,displayName:'synthetic.png',mimeType:'image/png',bytes:[1,2,3,4]});
          const recovery=await invoke('save_runtime_manuscript_recovery_draft',{draft:{manuscriptId,relativePath:'main.tex',baseSha256:file.sha256,content:'Synthetic recovered manuscript source.'}});
          if(typeof asset.assetId!=='string'||recovery.manuscriptId!==manuscriptId||recovery.relativePath!=='main.tex')throw new Error('DESKTOP_DEV_WRITING_RECORDS_CREATE_INVALID');
          return {packageKey,manuscriptId,assetId:asset.assetId,baseSha256:file.sha256,sessionPath:'main.tex',recoveryPath:recovery.relativePath};
        } catch (error) {await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);throw error;}
      })()`);
      else if (action === 'writing-records-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('manuscriptId' in value) || typeof value.manuscriptId !== 'string'
          || !('assetId' in value) || typeof value.assetId !== 'string') throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_INPUT_INVALID');
        const requestedPackageKey=value.packageKey, manuscriptId=value.manuscriptId, assetId=value.assetId;
        result=await window.webContents.executeJavaScript(`(async()=>{
          ${PLUGIN_OPERATION_JS}
          const requestedPackageKey=${JSON.stringify(requestedPackageKey)}, manuscriptId=${JSON.stringify(manuscriptId)}, assetId=${JSON.stringify(assetId)};
          const getSessionOp='get_runtime_writing_session', writing=await findPackageByKey(requestedPackageKey,getSessionOp,'project');
          if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_PACKAGE_MISSING');
          const packageKey=writing.packageKey, invoke=(command,args)=>callPluginOp(writing,command,args,'DESKTOP_DEV_WRITING_RECORDS_READ_COMMAND_FAILED');
          try {
            const session=await invoke(getSessionOp,{manuscriptId}),asset=await invoke('read_runtime_writing_note_asset',{manuscriptId,assetId}),drafts=await invoke('list_runtime_manuscript_recovery_drafts',{manuscriptId});
            const draft=drafts.find(item=>item.relativePath==='main.tex');
            if(session===null||session.manuscriptId!==manuscriptId||!session.openPaths.includes('main.tex')||session.activePath!=='main.tex'||!Array.isArray(asset)||asset.length!==4||draft===undefined||draft.manuscriptId!==manuscriptId||draft.content!=='Synthetic recovered manuscript source.')throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_INVALID');
            return {packageKey,requestedPackageKey,manuscriptId,sessionRestored:true,assetRestored:true,recoveryRestored:true,assetBytes:asset.length,recoveryPath:draft.relativePath};
          } finally {await invoke('delete_runtime_manuscript',{manuscriptId}).catch(()=>undefined);}
        })()`);
      }
      else if (action === 'writing-legacy-records-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('manuscriptId' in value) || typeof value.manuscriptId !== 'string'
          || !('assetId' in value) || typeof value.assetId !== 'string') throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_INPUT_INVALID');
        const requestedPackageKey=value.packageKey, manuscriptId=value.manuscriptId, assetId=value.assetId;
        result=await window.webContents.executeJavaScript(`(async()=>{
          ${PLUGIN_OPERATION_JS}
          const requestedPackageKey=${JSON.stringify(requestedPackageKey)}, manuscriptId=${JSON.stringify(manuscriptId)}, assetId=${JSON.stringify(assetId)};
          const getSessionOp='get_runtime_writing_session', writing=await findPackageByKey(requestedPackageKey,getSessionOp,'project');
          if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_PACKAGE_MISSING');
          const packageKey=writing.packageKey, invoke=(command,args)=>callPluginOp(writing,command,args,'DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_COMMAND_FAILED');
          const session=await invoke(getSessionOp,{manuscriptId}),asset=await invoke('read_runtime_writing_note_asset',{manuscriptId,assetId}),drafts=await invoke('list_runtime_manuscript_recovery_drafts',{manuscriptId});
          const draft=drafts.find(item=>item.relativePath==='main.tex');
          if(session===null||session.manuscriptId!==manuscriptId||!session.openPaths.includes('main.tex')||session.activePath!=='main.tex'||!Array.isArray(asset)||asset.length!==4||draft===undefined||draft.manuscriptId!==manuscriptId||draft.content!=='Synthetic recovered manuscript source.')throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_INVALID');
          return {packageKey,requestedPackageKey,manuscriptId,sessionRestored:true,assetRestored:true,recoveryRestored:true,assetBytes:asset.length,recoveryPath:draft.relativePath};
        })()`);
      }
      else if (action === 'writing-git-prepare') result = await window.webContents.executeJavaScript(`(async()=>{const reply=await window.researchAssistantDesktop.invoke('agent_initialize_manuscript_git_repository',JSON.stringify({request:{manuscriptId:'11111111-1111-4111-8111-111111111111'}}));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_GIT_INIT_FAILED:'+JSON.stringify(reply.error));const value=JSON.parse(reply.result.json);if(typeof value.root!=='string')throw new Error('DESKTOP_DEV_WRITING_GIT_ROOT_INVALID');globalThis.__desktopDevelopmentGit=value;return value;})()`);
      else if (action === 'writing-git-first-version') result = await window.webContents.executeJavaScript(`(async()=>{const state=globalThis.__desktopDevelopmentGit;if(!state)throw new Error('DESKTOP_DEV_WRITING_GIT_NOT_PREPARED');const reply=await window.researchAssistantDesktop.invoke('agent_create_manuscript_git_version',JSON.stringify({request:{manuscriptId:'11111111-1111-4111-8111-111111111111',message:'Initial manuscript revision'}}));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_GIT_FIRST_FAILED:'+JSON.stringify(reply.error));return JSON.parse(reply.result.json).commit;})()`);
      else if (action === 'writing-git-second-version-diff') result = await window.webContents.executeJavaScript(`(async()=>{const reply=await window.researchAssistantDesktop.invoke('agent_create_manuscript_git_version',JSON.stringify({request:{manuscriptId:'11111111-1111-4111-8111-111111111111',message:'Second manuscript revision'}}));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_GIT_SECOND_FAILED:'+JSON.stringify(reply.error));const history=await window.researchAssistantDesktop.invoke('agent_list_manuscript_git_versions',JSON.stringify({request:{manuscriptId:'11111111-1111-4111-8111-111111111111',limit:10}}));if(!history.ok)throw new Error('DESKTOP_DEV_WRITING_GIT_HISTORY_FAILED:'+JSON.stringify(history.error));const commits=JSON.parse(history.result.json).commits;if(!Array.isArray(commits)||commits.length<2)throw new Error('DESKTOP_DEV_WRITING_GIT_HISTORY_INVALID');const latest=commits[0],previous=commits[1],diff=await window.researchAssistantDesktop.invoke('agent_diff_manuscript_git_versions',JSON.stringify({request:{manuscriptId:'11111111-1111-4111-8111-111111111111',fromRevision:previous.sha,toRevision:latest.sha}}));if(!diff.ok)throw new Error('DESKTOP_DEV_WRITING_GIT_DIFF_FAILED:'+JSON.stringify(diff.error));const value=JSON.parse(diff.result.json);if(value.kind!=='text'||!String(value.content).includes('Second manuscript revision.'))throw new Error('DESKTOP_DEV_WRITING_GIT_DIFF_INVALID');delete globalThis.__desktopDevelopmentGit;return {firstRevision:previous.sha,secondRevision:latest.sha,commitCount:commits.length,diffKind:value.kind,diffBytes:value.byteSize};})()`);
      else if (action === 'block-quit') result = await window.webContents.executeJavaScript(`(async()=>{
        if(globalThis.__desktopDevelopmentQuit?.release)throw new Error('DESKTOP_DEV_QUIT_ALREADY_BLOCKED');
        const {getReaderCloseCoordinator}=await import('/sdk/v1/workbench.js');const state={count:0,release:undefined};globalThis.__desktopDevelopmentQuit=state;
        state.release=getReaderCloseCoordinator().register('synthetic-development-save-boundary',{isActive:()=>false,prepare:async()=>{state.count++;return false;},commit:()=>{}});return true;
      })()`);
      else if (action === 'release-quit') result = await window.webContents.executeJavaScript(`(()=>{globalThis.__desktopDevelopmentQuit?.release?.();delete globalThis.__desktopDevelopmentQuit;return true;})()`);
      else throw new Error('DESKTOP_DEV_CHECK_INVALID');
      process.send?.({kind: 'development-check-result', id, ok: true, result});      process.send?.({kind: 'development-check-result', id, ok: true, result});
      if (action === 'release-quit') await core.requestQuit();
    })().catch(cause => process.send?.({kind: 'development-check-result', id, ok: false, message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_CHECK_FAILED'}));
  });
}
