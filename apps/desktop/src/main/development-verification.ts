import {randomUUID} from 'node:crypto';
import type {BrowserWindow} from 'electron';
import type {ElectronCoreProcess} from './electron-core-process.js';
import type {ElectronRendererBridge} from './renderer-bridge.js';
import {deactivatePluginsProbe, managePluginsProbe} from './development-plugin-checks.js';

/** Selected only by the isolated acceptance flag. This finite parent protocol
 * is absent from preload and cannot evaluate caller-supplied JavaScript. */
export function installDevelopmentVerification(
  window: BrowserWindow,
  core: ElectronCoreProcess | (() => ElectronCoreProcess),
  bridge: ElectronRendererBridge,
): void {
  const activeCore = (): ElectronCoreProcess => (typeof core === 'function' ? core() : core);
  const observers = new Map<string, {dispose(): void; queue: string[]}>();
  window.once('closed', () => {
    for (const entry of observers.values()) entry.dispose();
    observers.clear();
  });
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
      else if (action === 'relaunch-runtime') {
        const startedAt = performance.now();
        const beforePid = await activeCore().ping();
        const reloaded = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('DESKTOP_DEV_RELAUNCH_TIMEOUT')), 30000);
          window.webContents.once('did-finish-load', () => {clearTimeout(timer); resolve();});
        });
        await window.webContents.executeJavaScript('window.researchAssistantDesktop.platform.process.relaunch()');
        await reloaded;
        const pageLoadedMs = Math.round(performance.now() - startedAt);
        const afterPid = await activeCore().ping();
        const coreReadyMs = Math.round(performance.now() - startedAt);
        result = {beforePid, afterPid, mainProcessId: process.pid, pageLoadedMs, coreReadyMs};
      }
      else if (action === 'resource-usage') result = {mainRssBytes: process.memoryUsage().rss, mainHeapUsedBytes: process.memoryUsage().heapUsed};
      else if (action === 'runtime-plugins') {
        const expected = 'expectedLabels' in value && Array.isArray(value.expectedLabels)
          ? value.expectedLabels.filter((entry: unknown): entry is string => typeof entry === 'string' && entry.length > 0)
          : [];
        result = await window.webContents.executeJavaScript(`(async () => {
          const expected=${JSON.stringify(expected)}, deadline=performance.now()+20000;
          while(performance.now()<deadline){
            const labels=[...document.querySelectorAll('button.nav-item')].map(value=>value.getAttribute('aria-label')).filter(value=>typeof value==='string');
            if(expected.length>0?expected.every(value=>labels.includes(value)):labels.length>0){
              const styles=[...document.querySelectorAll('link[rel="stylesheet"]')].map(value=>value.getAttribute('href')).filter(value=>typeof value==='string'&&value.startsWith('ra-workbench://app/plugins/'));
              return {labels, runtimePluginStyles:styles.length};
            }
            await new Promise(resolve=>setTimeout(resolve,20));
          }
          throw new Error('DESKTOP_DEV_RUNTIME_PLUGINS_NOT_MOUNTED');
        })()`);
      }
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
      else if (action === 'invoke-command') {
        if (!('command' in value) || typeof value.command !== 'string' || !/^[a-z0-9_]{1,128}$/u.test(value.command))
          throw new Error('DESKTOP_DEV_INVOKE_COMMAND_INPUT_INVALID');
        const args = 'args' in value ? value.args : {};
        if (args === null || typeof args !== 'object' || Array.isArray(args))
          throw new Error('DESKTOP_DEV_INVOKE_COMMAND_ARGS_INVALID');
        const command = value.command, encodedArgs = JSON.stringify(args);
        result = await window.webContents.executeJavaScript(`(async()=>{
          const reply=await window.researchAssistantDesktop.invoke(${JSON.stringify(command)},${JSON.stringify(encodedArgs)});
          if(!reply.ok){const kind=reply.error.kind;let error;
            try{error=kind==='declared'?JSON.parse(reply.error.json):{kind,failure:reply.error.failure};}catch{error={kind};}
            return {ok:false,error,rawError:reply.error};}
          return {ok:true,result:JSON.parse(reply.result.json)};
        })()`);
      } else if (action === 'observe-event') {
        if (!('eventName' in value) || typeof value.eventName !== 'string' || !/^[a-z0-9:_-]{1,128}$/u.test(value.eventName))
          throw new Error('DESKTOP_DEV_OBSERVE_EVENT_INPUT_INVALID');
        const observerId = randomUUID(), queue: string[] = [];
        const dispose = bridge.observe(value.eventName, event => {queue.push(event.json);});
        observers.set(observerId, {dispose, queue});
        result = {observerId};
      } else if (action === 'read-events') {
        if (!('observerId' in value) || typeof value.observerId !== 'string')
          throw new Error('DESKTOP_DEV_READ_EVENTS_INPUT_INVALID');
        const entry = observers.get(value.observerId);
        if (!entry) throw new Error('DESKTOP_DEV_OBSERVER_MISSING');
        result = {events: entry.queue.splice(0, entry.queue.length)};
      } else if (action === 'unobserve-event') {
        if (!('observerId' in value) || typeof value.observerId !== 'string')
          throw new Error('DESKTOP_DEV_UNOBSERVE_EVENT_INPUT_INVALID');
        const entry = observers.get(value.observerId);
        if (entry) {entry.dispose(); observers.delete(value.observerId);}
        result = true;
      } else if (action === 'wait-dom-text') {
        if (!('selector' in value) || typeof value.selector !== 'string' || value.selector.length === 0
          || !('includes' in value) || typeof value.includes !== 'string' || value.includes.length === 0)
          throw new Error('DESKTOP_DEV_WAIT_DOM_TEXT_INPUT_INVALID');
        const timeoutMs = 'timeoutMs' in value && typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs) && value.timeoutMs > 0
          ? Math.min(value.timeoutMs, 60000) : 20000;
        result = await window.webContents.executeJavaScript(`(async()=>{
          const selector=${JSON.stringify(value.selector)}, expected=${JSON.stringify(value.includes)}, deadline=performance.now()+${timeoutMs};
          while(performance.now()<deadline){
            const matched=[...document.querySelectorAll(selector)].map(node=>node.textContent??'').find(text=>text.includes(expected));
            if(matched!==undefined)return {matched};
            await new Promise(resolve=>setTimeout(resolve,20));
          }
          throw new Error('DESKTOP_DEV_WAIT_DOM_TEXT_TIMEOUT:'+selector+':'+expected);
        })()`);
      } else if (action === 'create-note') result = await window.webContents.executeJavaScript(`(async()=>{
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
      } else if (action === 'core-runtime-chain') {
        result = await window.webContents.executeJavaScript(`(async()=>{
          const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
            if(!reply.ok)throw new Error('DESKTOP_DEV_CORE_CHAIN_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
          const conversationId=crypto.randomUUID();
          const session=await invoke('agent_create_conversation',{request:{conversationId}});
          if(session.conversationId!==conversationId||session.watermark!==0)throw new Error('DESKTOP_DEV_CORE_CHAIN_AGENT_CREATE_INVALID');
          const history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:20,snapshotId:null}});
          if(history.conversationId!==conversationId||history.watermark!==0||!Array.isArray(history.events))throw new Error('DESKTOP_DEV_CORE_CHAIN_AGENT_READ_INVALID');
          const docling=await invoke('get_docling_service_status',{});
          if(docling===null||typeof docling!=='object'||typeof docling.state!=='string')throw new Error('DESKTOP_DEV_CORE_CHAIN_DOCLING_STATUS_INVALID');
          const browser=await invoke('get_browser_connector_status',{});
          if(browser===null||typeof browser!=='object'||typeof browser.endpoint!=='string'||typeof browser.available!=='boolean'||typeof browser.message!=='string')throw new Error('DESKTOP_DEV_CORE_CHAIN_BROWSER_STATUS_INVALID');
          return {agent:{conversationId,watermark:history.watermark,eventCount:history.events.length},docling:{state:docling.state},browser:{available:browser.available,endpoint:browser.endpoint}};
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
          const text=node=>(node?.textContent??'').replace(/\\s+/g,' ').trim();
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
      } else if (action === 'agent-history-cancel') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_AGENT_HISTORY_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const conversationId=crypto.randomUUID();
        try {
          const created=await invoke('agent_create_conversation',{request:{conversationId}});
          if(created.conversationId!==conversationId||created.watermark!==0)throw new Error('DESKTOP_DEV_AGENT_HISTORY_CREATE_INVALID');
          const history=await invoke('agent_read_history',{request:{conversationId,afterSeq:0,limit:1,snapshotId:null}});
          if(history.conversationId!==conversationId||history.watermark!==0||!Array.isArray(history.events))throw new Error('DESKTOP_DEV_AGENT_HISTORY_READ_INVALID');
          const resourceId=await invoke('agent_create_history_wait',{});
          if(!Number.isInteger(resourceId)||resourceId<0)throw new Error('DESKTOP_DEV_AGENT_HISTORY_RESOURCE_INVALID');
          const wait=invoke('agent_wait_for_history_cancellable',{resourceId,request:{conversationId,afterSeq:history.watermark,waitMs:30000}});
          await new Promise(resolve=>setTimeout(resolve,50));
          await invoke('agent_cancel_history_wait',{resourceId});
          try {await wait; throw new Error('DESKTOP_DEV_AGENT_HISTORY_CANCEL_NOT_OBSERVED');}
          catch(cause) {if(!String(cause).includes('cancelled'))throw cause;}
          return {conversationId,resourceId,cancelled:true,watermark:history.watermark};
        } finally {
          await invoke('agent_delete_conversation',{request:{schemaVersion:1,requestId:crypto.randomUUID(),conversationId,binding:null,expectedTitle:'新对话',expectedDurableCount:0,force:true,expectedEpoch:null}}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'note-hbs-commit') result = await window.webContents.executeJavaScript(`(async()=>{
        const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
          if(!reply.ok)throw new Error('DESKTOP_DEV_NOTE_HBS_COMMAND_FAILED:'+command+':'+JSON.stringify(reply.error));return JSON.parse(reply.result.json);};
        const created=await invoke('create_note_page',{draft:{title:'Synthetic HBS delivery note'}}), pageId=created.page.id;
        try {
          const before=await invoke('hbs_read_document',{kind:'note',resourceId:pageId});
          const request={id:crypto.randomUUID(),expectedVersion:before.version,saved:before.saved,baseline:before.baseline};
          const receipt=await invoke('hbs_commit_document',{kind:'note',resourceId:pageId,request});
          const after=await invoke('hbs_read_document',{kind:'note',resourceId:pageId});
          if(after.version!==before.version+1||receipt.type!=='receipt'||receipt.snapshot?.version!==after.version)throw new Error('DESKTOP_DEV_NOTE_HBS_COMMIT_INVALID');
          return {pageId,versionBefore:before.version,versionAfter:after.version,receipt:true};
        } finally {
          const latest=await invoke('hbs_read_document',{kind:'note',resourceId:pageId}).catch(()=>null);
          if(latest!==null) await invoke('set_note_page_status',{request:{id:pageId,status:'trashed',expectedRevision:latest.version}}).catch(()=>undefined);
        }
      })()`);
      else if (action === 'block-quit') result = await window.webContents.executeJavaScript(`(async()=>{
        if(globalThis.__desktopDevelopmentQuit?.release)throw new Error('DESKTOP_DEV_QUIT_ALREADY_BLOCKED');
        const {getReaderCloseCoordinator}=await import('/sdk/v1/workbench.js');const state={count:0,release:undefined};globalThis.__desktopDevelopmentQuit=state;
        state.release=getReaderCloseCoordinator().register('synthetic-development-save-boundary',{isActive:()=>false,prepare:async()=>{state.count++;return false;},commit:()=>{}});return true;
      })()`);
      else if (action === 'release-quit') result = await window.webContents.executeJavaScript(`(()=>{globalThis.__desktopDevelopmentQuit?.release?.();delete globalThis.__desktopDevelopmentQuit;return true;})()`);
      else throw new Error('DESKTOP_DEV_CHECK_INVALID');
      process.send?.({kind: 'development-check-result', id, ok: true, result});
      if (action === 'release-quit') await activeCore().requestQuit();
    })().catch(cause => process.send?.({kind: 'development-check-result', id, ok: false, message: cause instanceof Error ? cause.message : 'DESKTOP_DEV_CHECK_FAILED'}));
  });
}
