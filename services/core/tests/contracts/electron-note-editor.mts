import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {BootstrapResources} from '../../src/app/bootstrap-resources.mts';
import {sources} from '../../src/app/core-sources.mts';
import type {DesktopInitialization} from '../../src/app/electron-protocol.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';

assert.equal(process.platform,'darwin'); assert.equal(process.arch,'arm64');
delete process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY;
const root=await realpath('.'),bundle=await realpath('.tmp/Research Assistant Dev.app');
assert.ok(bundle.startsWith(path.join(root,'.tmp')+path.sep));
assert.equal(execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(bundle,'Contents/Info.plist')],{encoding:'utf8'}).trim(),'com.bowenxu.research-assistant.dev');
const parent=path.join(root,'.tmp/stages-3/note-editor');await mkdir(parent,{recursive:true});
const profile=await mkdtemp(path.join(parent,'profile-'));
const initialization:DesktopInitialization={identifier:'com.bowenxu.research-assistant.dev',version:'0.8.0',isDebugBuild:false,usesDevelopmentData:true,
  paths:{data:path.join(profile,'data'),configuration:path.join(profile,'configuration'),cache:path.join(profile,'cache'),home:path.join(profile,'home'),resources:path.join(bundle,'Contents/Resources/app'),development:profile}};
const plugins=path.join(profile,'plugins');await mkdir(plugins);
process.env.RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY=initialization.paths.data;
process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY=plugins;
const application={...initialization,appDataDirectory:()=>initialization.paths.data,appConfigurationDirectory:()=>initialization.paths.configuration,runtimeEvents:new RuntimeEvents(()=>undefined)};
{await using resources=new BootstrapResources();const store=await resources.openStore(application,sources()),db=await store.connection();try{await db.raw.run('update docling_settings set enabled=0 where id=1');}finally{await db.close();}}
await writeFile(path.join(profile,'core-initialization.json'),JSON.stringify(initialization));
const results:Record<string,unknown>[]=[];
for(const phase of ['initial','reopen','quit-reopen'] as const){
  await writeFile(path.join(profile,'note-editor-input.json'),JSON.stringify({phase,pageId:results[0]?.pageId}));
  const output=path.join(profile,phase+'-result.json');
  const environment:NodeJS.ProcessEnv={...process.env,RA_DEVELOPMENT_DATA_DIRECTORY:profile,RA_MIGRATION_OUTPUT:output,ORT_DISABLE_TELEMETRY:'1'};
  delete environment.ELECTRON_RUN_AS_NODE;delete environment.RESEARCH_ASSISTANT_CREDENTIALS_PATH;
  const child=spawn(path.join(bundle,'Contents/MacOS/Electron'),['--verify-note-editor'],{env:environment,stdio:['ignore','pipe','pipe']});
  let diagnostic='';for(const stream of [child.stdout,child.stderr])stream.on('data',value=>{const text=String(value);diagnostic=(diagnostic+text).slice(-8000);process.stdout.write(text);});
  const code=await new Promise<number|null>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('NOTE_EDITOR_NATIVE_TIMEOUT: '+child.pid+' '+diagnostic)),95000);
    child.once('error',cause=>{clearTimeout(timer);reject(cause);});child.once('exit',value=>{clearTimeout(timer);resolve(value);});
  });
  assert.equal(code,0,diagnostic);
  const result:unknown=JSON.parse(await readFile(output,'utf8'));assert.ok(result!==null&&typeof result==='object'&&'status'in result&&result.status==='executed',JSON.stringify(result));
  results.push(result as Record<string,unknown>);
}
assert.equal(results[0]?.pageId,results[1]?.pageId);assert.equal(results[0]?.pageId,results[2]?.pageId);
assert.equal(new Set(results.map(result=>result.coreProcessId)).size,3);
const result={status:'passed',profile,pageId:results[0]?.pageId,productionInput:true,ordinarySave:true,closeGate:true,coldReopen:true,appQuitSavedInput:true,normalExit:true};
await writeFile(path.join(parent,'latest-result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
