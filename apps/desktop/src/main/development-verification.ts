import type {BrowserWindow} from 'electron';
import type {ElectronCoreProcess} from './electron-core-process.js';
import type {ElectronRendererBridge} from './renderer-bridge.js';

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
      else if (action === 'deactivate-runtime-plugins') result = await window.webContents.executeJavaScript(`(async()=>{
        for(const pluginId of ['writing_projects','note_manager','literature_library']) await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_RUNTIME_PLUGIN_DEACTIVATE_TIMEOUT:'+pluginId)),30000);
          window.dispatchEvent(new CustomEvent('research-assistant:deactivate-runtime-plugin',{detail:{pluginId,
            resolve(value){clearTimeout(timer);resolve(value);}, reject(error){clearTimeout(timer);reject(error);}
          }}));
        });
        return true;
      })()`);
      else if (action === 'note-missing-writing') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const created=await invoke('create_note_page',{draft:{title:'Synthetic Core note while writing is absent'}}), page=created.page;
        try{
          const navigation=document.querySelector('button.nav-item[aria-label="笔记"]');
          if(!navigation)throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_NAVIGATION_MISSING');
          navigation.click();
          const mounted=performance.now()+20000;
          while(performance.now()<mounted&&!document.querySelector('.notes-workspace'))await new Promise(resolve=>setTimeout(resolve,20));
          if(!document.querySelector('.notes-workspace'))throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_WORKSPACE_TIMEOUT');
          await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_DEACTIVATE_TIMEOUT')),30000);
            window.dispatchEvent(new CustomEvent('research-assistant:deactivate-runtime-plugin',{detail:{pluginId:'writing_projects',resolve(value){clearTimeout(timer);resolve(value);},reject(error){clearTimeout(timer);reject(error);}}}));});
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
      } else if (action === 'literature-catalog') {
        result = await window.webContents.executeJavaScript(`(async()=>{
          // The mounted view starts its own reads. A busy refusal was never
          // dispatched, so this probe may send the same command again.
          const invoke=async(command,args)=>{for(let attempt=0;;attempt++){
            const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(reply.ok)return JSON.parse(reply.result.json);
            if(attempt>=120||reply.error.kind!=='declared'||JSON.parse(reply.error.json).code!=='plugin_host_busy')
              throw new Error('DESKTOP_DEV_LITERATURE_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));
            await new Promise(resolve=>setTimeout(resolve,100));
          }};
          const catalog=await invoke('list_runtime_plugin_packages',{}), package_=catalog.packages?.find(item=>item.manifest?.id==='literature_library');
          if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_LITERATURE_PACKAGE_MISSING');
          const packageKey=package_.packageKey, draft={id:null,itemType:'journalArticle',title:'Synthetic Electron Literature',abstractText:'Synthetic catalog fixture',issuedYear:2026,containerTitle:'Synthetic Journal',conferenceName:'',proceedingsTitle:'',place:'',volume:'',issue:'',pages:'1-2',doi:'10.1000/synthetic-electron',url:'https://example.invalid/synthetic',language:'en',bibtexKey:'syntheticElectron',rawBibtex:null,creators:[{familyName:'Doe',givenName:'Ada',literalName:'',role:'author'}],tags:['electron'],sourceKind:'electron-test'};
          // The production save path deliberately uses tryAcquire and reports
          // plugin_host_busy while the first read-only workspace snapshot is
          // still in flight. Complete that same read boundary before testing
          // the save/list/get/lifecycle flow; do not turn writes into waits.
          let ready=false;
          for(let attempt=0;attempt<120&&!ready;attempt++){
            try {await invoke('list_runtime_literature',{packageKey,query:''}); ready=true;}
            catch(cause){if(!String(cause).includes('plugin_host_busy'))throw cause; await new Promise(resolve=>setTimeout(resolve,100));}
          }
          if(!ready)throw new Error('DESKTOP_DEV_LITERATURE_STARTUP_READ_TIMEOUT');
          const saved=await invoke('save_runtime_literature_item',{packageKey,draft});
          const listed=await invoke('list_runtime_literature',{packageKey,query:'Synthetic Electron Literature'});
          if(typeof saved.id!=='string'||!listed.some(item=>item.id===saved.id))throw new Error('DESKTOP_DEV_LITERATURE_SAVE_LIST_MISSING');
          const fetched=await invoke('get_runtime_literature_item',{packageKey,id:saved.id});
          if(fetched.id!==saved.id||fetched.title!==draft.title)throw new Error('DESKTOP_DEV_LITERATURE_GET_MISMATCH');
          await invoke('apply_runtime_literature_lifecycle',{packageKey,request:{kind:'trash',itemId:saved.id}});
          const trashed=await invoke('list_runtime_trashed_literature',{packageKey,query:'Synthetic Electron Literature'});
          if(!trashed.some(item=>item.id===saved.id))throw new Error('DESKTOP_DEV_LITERATURE_TRASH_MISSING');
          await invoke('apply_runtime_literature_lifecycle',{packageKey,request:{kind:'restoreTrash',itemId:saved.id}});
          return {packageKey,itemId:saved.id,listed:true,fetched:true,trashed:true,restored:true};
        })()`);
      } else if (action === 'literature-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('itemId' in value) || typeof value.itemId !== 'string') throw new Error('DESKTOP_DEV_LITERATURE_READ_INPUT_INVALID');
        const packageKey = value.packageKey, itemId = value.itemId;
        result = await window.webContents.executeJavaScript(`(async()=>{
          const reply=await Promise.race([
            window.researchAssistantDesktop.invoke('get_runtime_literature_item',JSON.stringify({packageKey:${JSON.stringify(packageKey)},id:${JSON.stringify(itemId)}})),
            new Promise((_,reject)=>setTimeout(()=>reject(new Error('DESKTOP_DEV_LITERATURE_READ_TIMEOUT')),30000)),
          ]);
          if(!reply.ok)throw new Error('DESKTOP_DEV_LITERATURE_READ_FAILED:'+JSON.stringify(reply.error));
          const item=JSON.parse(reply.result.json);
          if(item.id!==${JSON.stringify(itemId)}||item.title!=='Synthetic Electron Literature')throw new Error('DESKTOP_DEV_LITERATURE_READ_MISMATCH');
          return {packageKey:${JSON.stringify(packageKey)},itemId:item.id,title:item.title};
        })()`);
      } else if (action === 'plugin-transport') {
        const phase = 'phase' in value && value.phase === 'reopen' ? 'reopen' : 'write';
        const title = 'title' in value && typeof value.title === 'string' ? value.title : 'Synthetic Electron Knowledge Map';
        result = await window.webContents.executeJavaScript(`(async()=>{
          const phase=${JSON.stringify(phase)}, title=${JSON.stringify(title)};
          const bridge=window.researchAssistantDesktop, parse=reply=>reply.ok?{ok:true,value:JSON.parse(reply.result.json)}
            :{ok:false,error:reply.error.kind==='declared'?JSON.parse(reply.error.json):reply.error.failure};
          const invoke=async(command,args)=>parse(await bridge.invoke(command,JSON.stringify(args)));
          const listing=await invoke('list_runtime_plugin_packages',{}); if(!listing.ok)throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_LISTING_FAILED');
          // Selected by capability, as Core routes them.
          const providing=id=>listing.value.packages.find(item=>(item.manifest?.provides??[]).some(entry=>entry.id===id))?.packageKey;
          const maps=providing('knowledge-map.storage'), literature=providing('literature.catalog-read');
          if(!maps)throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_PACKAGES_MISSING');
          if(literature===maps)throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_PACKAGES_SHARED');
          const request=(packageKey,capability,operation,payload,requestId)=>invoke('request_plugin_operation',{packageKey,capability,operation,payload,...(requestId?{requestId}:{})});
          const papers=async()=>{for(let attempt=0;;attempt++){const reply=await request(literature,'literature.catalog-read','list_runtime_literature',{query:''});
            if(reply.ok||attempt>=120||!String(reply.error.code).includes('busy'))return reply;await new Promise(resolve=>setTimeout(resolve,100));}};
          const denied={};
          const code=reply=>reply.ok?'accepted':reply.error.code;
          const peer=literature;
          if(peer){denied.foreignCapability=code(await request(peer,'knowledge-map.storage','load_knowledge_maps',{}));
            denied.forgedIdentity=code(await request(maps,'knowledge-map.storage','load_knowledge_maps',{packageKey:peer}));}
          denied.foreignOperation=code(await request(maps,'knowledge-map.storage','list_runtime_literature',{query:''}));
          denied.coreCommand=code(await request(maps,'knowledge-map.storage','list_projects',{}));
          const list=peer?await papers():null;
          let conflict;
          if(phase==='write'){
            const map={id:'map-electron',title,description:'',accent:'#2f6f68',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
              nodes:[{id:'root',parentId:null,label:title,x:500,y:260}],references:[{id:'ref',kind:'external',targetId:'https://example.org',label:'来源',createdAt:new Date().toISOString()}]};
            const commit=(requestId,expectedRevision,record)=>request(maps,'knowledge-map.storage','commit_knowledge_maps',{requestId,changes:[{kind:'save',map:record,expectedRevision}]},requestId);
            const created=await commit('electron-create',0,map); if(!created.ok)throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_COMMIT_FAILED:'+JSON.stringify(created.error));
            const replayed=await commit('electron-create',0,map); if(JSON.stringify(replayed)!==JSON.stringify(created))throw new Error('DESKTOP_DEV_PLUGIN_TRANSPORT_REPLAY_MISMATCH');
            conflict=code(await commit('electron-stale',0,{...map,title:'过期修改'}));
          }
          const stored=await request(maps,'knowledge-map.storage','load_knowledge_maps',{});
          // The production view reads the same Core content.
          const deadline=performance.now()+30000; let visible=false;
          while(performance.now()<deadline&&!visible){
            document.querySelector('button.nav-item[aria-label="知识地图"]')?.click();
            visible=(document.querySelector('.knowledge-map-workspace')?.textContent??'').includes(title);
            if(!visible)await new Promise(resolve=>setTimeout(resolve,100));
          }
          const browserKeys=Object.keys(localStorage).filter(key=>key.includes('research-assistant.knowledge-map'));
          return {papers:list?.ok??null,denied,conflict,maps:stored.ok?stored.value.maps.map(entry=>({id:entry.map.id,title:entry.map.title,revision:entry.revision,references:entry.map.references.length})):stored.error,
            visible,browserKeys,view:{navigation:[...document.querySelectorAll('button.nav-item')].map(item=>item.getAttribute('aria-label')),
              workspace:(document.querySelector('.knowledge-map-workspace')?.textContent??'').slice(0,400),
              alerts:[...document.querySelectorAll('[role="alert"],.inline-error')].map(item=>(item.textContent??'').slice(0,400))}};
        })()`);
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
      } else if (action === 'writing-compile') {
        const mainSource = String.raw`\documentclass{article}
\begin{document}
\input{sections/introduction}
\end{document}
`, introSource = '\\section{Forward and inverse SyncTeX target.}\nSynthetic migration fixture.\n';
        result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), package_=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
        const packageKey=package_.packageKey, manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Electron TeX',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          await invoke('save_runtime_manuscript_file',{packageKey,request:{manuscriptId,relativePath:'main.tex',content:${JSON.stringify(mainSource)},expectedSha256:null}});
          await invoke('create_runtime_manuscript_file',{packageKey,manuscriptId,relativePath:'sections/introduction.tex',content:${JSON.stringify(introSource)}});
          const toolchain=await invoke('detect_runtime_latex_toolchain',{packageKey});
          if(!toolchain.available||!toolchain.supportedEngines?.includes('xelatex'))throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
          const run=await invoke('start_runtime_manuscript_compile',{packageKey,manuscriptId,engine:'xelatex',options:{draft:false,stopOnFirstError:false,fromScratch:true}});
          const deadline=performance.now()+120000;let current;
          do {await new Promise(resolve=>setTimeout(resolve,100));current=await invoke('get_runtime_manuscript_compile_run',{packageKey,runId:run.id});}
          while((current.status==='queued'||current.status==='running')&&performance.now()<deadline);
          if(current.status!=='succeeded')throw new Error('DESKTOP_DEV_WRITING_COMPILE_FAILED:'+current.status);
          const pdf=await invoke('read_runtime_manuscript_compile_pdf',{packageKey,runId:run.id});
          if(!Array.isArray(pdf)||pdf.length<5||String.fromCharCode(...pdf.slice(0,5))!=='%PDF-')throw new Error('DESKTOP_DEV_WRITING_PDF_INVALID');
          const forward=await invoke('forward_runtime_manuscript_synctex',{packageKey,runId:run.id,relativePath:'sections/introduction.tex',line:1,column:1});
          if(!Array.isArray(forward)||forward.length===0)throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_FORWARD_EMPTY');
          const location=forward[0];
          const inverse=await invoke('inverse_runtime_manuscript_synctex',{packageKey,runId:run.id,page:location.page,x:location.x,y:location.y});
          if(!Array.isArray(inverse)||!inverse.some(item=>item.relativePath==='sections/introduction.tex'&&item.line===1))throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_INVERSE_MISMATCH');
          return {packageKey,manuscriptId,runId:run.id,status:current.status,pdfBytes:pdf.length,forwardPage:location.page,inversePath:'sections/introduction.tex',inverseLine:1};
        } finally {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);}
      })()`);
      } else if (action === 'writing-compile-failure') {
        const invalidSource = String.raw`\documentclass{article}
\begin{document}
\undefinedMigrationCommand
\end{document}
`;
        result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), package_=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
        const packageKey=package_.packageKey, manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Failed TeX',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          await invoke('save_runtime_manuscript_file',{packageKey,request:{manuscriptId,relativePath:'main.tex',content:${JSON.stringify(invalidSource)},expectedSha256:null}});
          const toolchain=await invoke('detect_runtime_latex_toolchain',{packageKey});
          if(!toolchain.available||!toolchain.supportedEngines?.includes('xelatex'))throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
          const run=await invoke('start_runtime_manuscript_compile',{packageKey,manuscriptId,engine:'xelatex',options:{draft:false,stopOnFirstError:true,fromScratch:true}});
          const deadline=performance.now()+120000;let current;
          do {await new Promise(resolve=>setTimeout(resolve,100));current=await invoke('get_runtime_manuscript_compile_run',{packageKey,runId:run.id});}
          while((current.status==='queued'||current.status==='running')&&performance.now()<deadline);
          if(current.status!=='failed')throw new Error('DESKTOP_DEV_WRITING_FAILURE_STATUS_INVALID:'+current.status);
          if(!current.diagnostics.some(item=>item.severity==='error'))throw new Error('DESKTOP_DEV_WRITING_FAILURE_DIAGNOSTIC_MISSING');
          return {status:current.status,diagnosticCount:current.diagnostics.length,artifactKinds:current.artifacts.map(item=>item.kind)};
        } finally {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);}
      })()`);
      }
      else if (action === 'writing-agent-bound') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_AGENT_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), package_=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_AGENT_PACKAGE_MISSING');
        const packageKey=package_.packageKey, manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Electron Agent Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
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
          await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'writing-agent-fixture-create') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_FIXTURE_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        await invoke('set_ai_credential',{providerId:'deepseek',apiKey:'native-acceptance-fixture'});
        await invoke('save_llm_provider_config',{draft:{providerId:'deepseek',enabled:true,baseUrl:'https://api.deepseek.com',timeoutMs:60000}});
        const config=await invoke('get_llm_configuration',{}), provider=config.providers?.find(item=>item.providerId==='deepseek');
        if(!provider?.enabled||!provider.credentialConfigured||provider.baseUrl!=='https://api.deepseek.com')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PROVIDER_INVALID');
        const catalog=await invoke('list_runtime_plugin_packages',{}), package_=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!package_||typeof package_.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PACKAGE_MISSING');
        const packageKey=package_.packageKey, manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Electron Agent Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        if(typeof manuscriptId!=='string')throw new Error('DESKTOP_DEV_WRITING_FIXTURE_MANUSCRIPT_INVALID');
        const content='Synthetic Electron Agent fixture.';
        try {
          const file=await invoke('save_runtime_manuscript_file',{packageKey,request:{manuscriptId,relativePath:'main.tex',content,expectedSha256:null}});
          if(file.relativePath!=='main.tex'||typeof file.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(file.sha256))throw new Error('DESKTOP_DEV_WRITING_FIXTURE_FILE_INVALID');
          return {packageKey,manuscriptId,relativePath:file.relativePath,sha256:file.sha256,content,providerId:provider.providerId,providerConfigured:provider.credentialConfigured};
        } catch (cause) {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);throw cause;}
      })()`);
      else if (action === 'writing-agent-tool') {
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
      else if (action === 'writing-agent-delivery-reopen') {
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
      else if (action === 'writing-agent-cancel-recovery') {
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
      else if (action === 'writing-agent-fixture-cleanup') {
        const packageKey='packageKey' in value&&typeof value.packageKey==='string'?value.packageKey:'';
        const manuscriptId='manuscriptId' in value&&typeof value.manuscriptId==='string'?value.manuscriptId:'';
        if(packageKey===''||!/^[a-f0-9-]{36}$/u.test(manuscriptId))throw new Error('DESKTOP_DEV_WRITING_FIXTURE_CLEANUP_INVALID');
        result=await window.webContents.executeJavaScript(`(async()=>{const reply=await window.researchAssistantDesktop.invoke('delete_runtime_manuscript',JSON.stringify({packageKey:${JSON.stringify(packageKey)},manuscriptId:${JSON.stringify(manuscriptId)}}));if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_FIXTURE_CLEANUP_FAILED:'+JSON.stringify(reply.error));return true;})()`);
      }
      else if (action === 'writing-agent-history-cancel') result = await window.webContents.executeJavaScript(`(async()=>{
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
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), writing=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        const literatureKey=${JSON.stringify(bibliographyPackageKey)}, literatureItemId=${JSON.stringify(bibliographyItemId)};
        if(!writing||typeof writing.packageKey!=='string'||typeof literatureKey!=='string'||literatureKey.length!==64||typeof literatureItemId!=='string'||literatureItemId.length===0)throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_PACKAGE_MISSING');
        const packageKey=writing.packageKey;
        const manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Bibliography Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          const entry={literatureItemId:literatureItemId,requestedKey:null,bibtexEntry:'@article{linkedLiterature, title={Synthetic Electron Literature}, author={Doe, Ada}, year={2026}}'};
          // Establish the managed bibliography projection before the first
          // cross-library binding. A fresh manuscript has no references.bib
          // receipt yet; the normal read path creates that baseline instead
          // of treating the absent file as a manual edit.
          await invoke('list_runtime_manuscript_bibliography_entries',{packageKey,manuscriptId,includeUnusedAutomatic:true});
          await invoke('sync_runtime_manuscript_bibliography',{packageKey,manuscriptId,entries:[]});
          await invoke('restore_runtime_manuscript_bibliography',{packageKey,manuscriptId}).catch(()=>undefined);
          await invoke('create_runtime_manuscript_file',{packageKey,manuscriptId,relativePath:'notes/README.md',content:'Synthetic bibliography source.'});
          let binding;
          try {binding=await invoke('bind_runtime_manuscript_citation',{packageKey,manuscriptId,entry});}
          catch (cause) {
            const status=await invoke('get_runtime_manuscript_bibliography_status',{packageKey,manuscriptId}).catch(error=>({error:String(error)}));
            const files=await invoke('list_runtime_manuscript_files',{packageKey,manuscriptId}).catch(error=>({error:String(error)}));
            throw new Error(String(cause)+' status='+JSON.stringify(status)+' files='+JSON.stringify(files));
          }
          const entries=await invoke('list_runtime_manuscript_bibliography_entries',{packageKey,manuscriptId,includeUnusedAutomatic:true});
          const linked=entries.find(item=>item.libraryItemId===literatureItemId);
          if(!linked||binding.literatureItemId!==literatureItemId||binding.manuscriptId!==manuscriptId)throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_LINK_INVALID');
          return {manuscriptId,literatureItemId,citationKey:linked.citationKey,linked:true,entryCount:entries.length};
        } finally {
          await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);
        }
      })()`);
      }
      else if (action === 'writing-note-catalog') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), writing=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PACKAGE_MISSING');
        const packageKey=writing.packageKey,manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Writing Note Catalog Manuscript',rootPath:'main.tex'}}),manuscriptId=manuscript.id,noteId=crypto.randomUUID();
        try {
          const content=JSON.stringify({schemaVersion:1,noteId,blocks:[{id:'synthetic-note-block',type:'paragraph',props:{},content:{kind:'inline',items:[{type:'text',text:'Synthetic writing note catalog entry.',styles:[]}]},children:[]}]});
          await invoke('create_runtime_manuscript_file',{packageKey,manuscriptId,relativePath:'notes/synthetic.ranote',content});
          const prepared=await invoke('prepare_runtime_writing_note_catalog',{packageKey,retryErrors:false,scope:null});
          const page=await invoke('query_runtime_writing_note_catalog',{packageKey,query:{category:'all',view:'recent',limit:20,cursor:null,search:null,sort:{field:'updatedAt',direction:'descending'}}});
          const item=page.items?.find(item=>item.target?.manuscriptId===manuscriptId&&item.target?.path==='notes/synthetic.ranote');
          if(!item||item.owner?.id!==manuscriptId)throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PROJECTION_INVALID');
          return {manuscriptId,noteId,processedCount:prepared.processedCount,pendingCount:prepared.pendingCount,errorCount:prepared.errorCount,itemId:item.id,title:item.title,snippet:item.snippet,linked:true};
        } finally {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);}
      })()`);
      else if (action === 'writing-records-create') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_RECORDS_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const catalog=await invoke('list_runtime_plugin_packages',{}), writing=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
        if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_RECORDS_PACKAGE_MISSING');
        const packageKey=writing.packageKey, manuscript=await invoke('create_runtime_manuscript',{packageKey,draft:{projectId:null,title:'Synthetic Writing Records Manuscript',rootPath:'main.tex'}}), manuscriptId=manuscript.id;
        try {
          const file=await invoke('save_runtime_manuscript_file',{packageKey,request:{manuscriptId,relativePath:'main.tex',content:'Synthetic persisted manuscript source.',expectedSha256:null}});
          await invoke('save_runtime_writing_session',{packageKey,draft:{manuscriptId,openPaths:['main.tex'],activePath:'main.tex',cursorState:{line:1,column:0},layoutState:{split:'single'}}});
          const asset=await invoke('import_runtime_writing_note_asset',{packageKey,manuscriptId,displayName:'synthetic.png',mimeType:'image/png',bytes:[1,2,3,4]});
          const recovery=await invoke('save_runtime_manuscript_recovery_draft',{packageKey,draft:{manuscriptId,relativePath:'main.tex',baseSha256:file.sha256,content:'Synthetic recovered manuscript source.'}});
          if(typeof asset.assetId!=='string'||recovery.manuscriptId!==manuscriptId||recovery.relativePath!=='main.tex')throw new Error('DESKTOP_DEV_WRITING_RECORDS_CREATE_INVALID');
          return {packageKey,manuscriptId,assetId:asset.assetId,baseSha256:file.sha256,sessionPath:'main.tex',recoveryPath:recovery.relativePath};
        } catch (error) {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);throw error;}
      })()`);
      else if (action === 'writing-records-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('manuscriptId' in value) || typeof value.manuscriptId !== 'string'
          || !('assetId' in value) || typeof value.assetId !== 'string') throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_INPUT_INVALID');
        const requestedPackageKey=value.packageKey, manuscriptId=value.manuscriptId, assetId=value.assetId;
        result=await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const requestedPackageKey=${JSON.stringify(requestedPackageKey)}, manuscriptId=${JSON.stringify(manuscriptId)}, assetId=${JSON.stringify(assetId)};
          const catalog=await invoke('list_runtime_plugin_packages',{}), writing=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
          if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_PACKAGE_MISSING');
          const packageKey=writing.packageKey;
          try {
            const session=await invoke('get_runtime_writing_session',{packageKey,manuscriptId}),asset=await invoke('read_runtime_writing_note_asset',{packageKey,manuscriptId,assetId}),drafts=await invoke('list_runtime_manuscript_recovery_drafts',{packageKey,manuscriptId});
            const draft=drafts.find(item=>item.relativePath==='main.tex');
            if(session===null||session.manuscriptId!==manuscriptId||!session.openPaths.includes('main.tex')||session.activePath!=='main.tex'||!Array.isArray(asset)||asset.length!==4||draft===undefined||draft.manuscriptId!==manuscriptId||draft.content!=='Synthetic recovered manuscript source.')throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_INVALID');
            return {packageKey,requestedPackageKey,manuscriptId,sessionRestored:true,assetRestored:true,recoveryRestored:true,assetBytes:asset.length,recoveryPath:draft.relativePath};
          } finally {await invoke('delete_runtime_manuscript',{packageKey,manuscriptId}).catch(()=>undefined);}
        })()`);
      }
      else if (action === 'writing-legacy-records-read') {
        if (!('packageKey' in value) || typeof value.packageKey !== 'string'
          || !('manuscriptId' in value) || typeof value.manuscriptId !== 'string'
          || !('assetId' in value) || typeof value.assetId !== 'string') throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_INPUT_INVALID');
        const requestedPackageKey=value.packageKey, manuscriptId=value.manuscriptId, assetId=value.assetId;
        result=await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const requestedPackageKey=${JSON.stringify(requestedPackageKey)}, manuscriptId=${JSON.stringify(manuscriptId)}, assetId=${JSON.stringify(assetId)};
          const catalog=await invoke('list_runtime_plugin_packages',{}), writing=catalog.packages?.find(item=>item.manifest?.id==='writing_projects');
          if(!writing||typeof writing.packageKey!=='string')throw new Error('DESKTOP_DEV_WRITING_LEGACY_RECORDS_READ_PACKAGE_MISSING');
          const packageKey=writing.packageKey;
          const session=await invoke('get_runtime_writing_session',{packageKey,manuscriptId}),asset=await invoke('read_runtime_writing_note_asset',{packageKey,manuscriptId,assetId}),drafts=await invoke('list_runtime_manuscript_recovery_drafts',{packageKey,manuscriptId});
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
      process.send?.({kind: 'development-check-result', id, ok: true, result});
      if (action === 'release-quit') await core.requestQuit();
    })().catch(cause => process.send?.({kind: 'development-check-result', id, ok: false, message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_CHECK_FAILED'}));
  });
}
