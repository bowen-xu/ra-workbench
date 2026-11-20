// Original save-gated quit/reopen coordinator. Electron assembly supplies the actual platform/menu/window inputs.
import type {MenuItemConstructorOptions} from 'electron';
import type {AgentSessionService} from '../agent/service.mts';
import type {NativePreviewService} from '../runtime-plugins/native/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import type {BrowserConnector} from '../browser-connector/index.mts';
import type {AppStore} from '../storage/index.mts';
import {DataError} from '../data-interface/error.mts';
import {StorageError} from '../storage/error.mts';
import {OwnedTask} from '../runtime-plugins/native/owned-task.mts';
export {installTerminationGuard} from './desktop-lifecycle/macos-termination.mts';
export const APP_QUIT_REQUEST_EVENT='app-quit-request';
export interface QuitWindow{emit(event:string,payload:null):void|Promise<void>;show():void|Promise<void>;focus():void|Promise<void>}
export interface QuitPlatform{prepareDatabaseShutdown?():Promise<void>;emit(event:string,payload:null):void|Promise<void>;mainWindow():QuitWindow|null;exit(code:number):void;report(message:string):void}
/** Quit consumes the existing shutdown operations, without service internals. */
export interface QuitOwners{sessions:{shutdown:OmitThisParameter<AgentSessionService['shutdown']>};nativePreview:Pick<NativePreviewService,'shutdown'>;literatureTrace:Pick<LiteratureTraceService,'shutdown'>;browserConnector:Pick<BrowserConnector,'shutdown'>;store:Pick<AppStore,'sharedAgentConnection'>}
export function installQuitMenu(platform:QuitPlatform,menu:MenuItemConstructorOptions[],install:(menu:MenuItemConstructorOptions[])=>void){if(process.platform!=='darwin')throw new Error('native Quit menu requires macOS');const QUIT_ID='research-assistant-request-quit',application=menu[0]?.submenu;if(!Array.isArray(application))throw new Error('Missing native application menu');const position=application.length-1,nativeQuit=application[position];if(nativeQuit===undefined||nativeQuit.role!=='quit')throw new Error('Missing native Quit item');const text=nativeQuit.label??'';if(!text.startsWith('Quit '))throw new Error('Unexpected native Quit item');const quit:MenuItemConstructorOptions={id:QUIT_ID,label:text,enabled:true,accelerator:'CmdOrCtrl+Q',click(){const window=platform.mainWindow();if(window!==null){const request=async()=>{try{await window.emit(APP_QUIT_REQUEST_EVENT,null);}catch(cause){platform.report(`Could not request safe application quit: ${cause}`);}};void request();}};application.splice(position,1,quit);install(menu);}
export function shouldDeferExit(code:number|null){return code===null;}
export function shouldRestoreMainWindow(hasVisibleWindows:boolean){return!hasVisibleWindows;}
export async function confirmAppQuit(platform:QuitPlatform,owners:QuitOwners){try{await owners.sessions.shutdown();}catch{throw'Agent 会话尚未完成保存，请稍后重试退出。';}try{await owners.nativePreview.shutdown();}catch(cause){throw String(cause);}try{await owners.literatureTrace.shutdown();}catch(cause){throw String(cause);}await owners.browserConnector.shutdown();await platform.prepareDatabaseShutdown?.();const database=owners.store.sharedAgentConnection(),task=new OwnedTask(async()=>{try{await database.close();return{Ok:undefined} as const;}catch(cause){if(cause instanceof DataError||cause instanceof StorageError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch(cause){throw`DATA_SHUTDOWN_WORKER: ${cause}`;}if('Err'in result)throw result.Err.toString();platform.exit(0);}
export type RunEvent={kind:'ExitRequested';code:number|null;preventExit():void}|{kind:'Reopen';hasVisibleWindows:boolean}|{kind:'Other'};
export async function handleRunEvent(platform:QuitPlatform,event:RunEvent){if(event.kind==='ExitRequested'&&shouldDeferExit(event.code)){event.preventExit();try{await platform.emit(APP_QUIT_REQUEST_EVENT,null);}catch{}return;}if(process.platform==='darwin'&&event.kind==='Reopen'&&shouldRestoreMainWindow(event.hasVisibleWindows)){const window=platform.mainWindow();if(window!==null){try{await window.show();}catch{}try{await window.focus();}catch{}}}}
