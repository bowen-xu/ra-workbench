// Original AppKit cancellation intent at the approved Electron boundary: the main app owns before-quit.
// The old Tao delegate/Objective-C class ABI is retired; no second physical quit implementation is retained.
import {isMainThread} from 'node:worker_threads';
import type {App,Event} from 'electron';
import {APP_QUIT_REQUEST_EVENT,type DesktopQuitSurface} from './events.mts';
interface QuitApplication{app:Pick<App,'on'|'listenerCount'|'removeListener'>;platform:DesktopQuitSurface}
let QUIT_APP:QuitApplication|null=null;
export function installTerminationGuard(app:Pick<App,'on'|'listenerCount'|'removeListener'>,platform:DesktopQuitSurface){if(process.platform!=='darwin')throw new Error('AppKit quit guard requires macOS');if(!isMainThread)throw new Error('AppKit quit guard requires the main thread');if(app.listenerCount('before-quit')!==0)throw new Error('AppKit termination handler already exists');if(QUIT_APP!==null)throw new Error('AppKit quit guard already installed');const owner={app,platform};QUIT_APP=owner;addTerminationMethod(app);return()=>{if(QUIT_APP!==owner)throw new Error('AppKit termination owner changed');app.removeListener('before-quit',shouldTerminate);QUIT_APP=null;};}
function addTerminationMethod(app:Pick<App,'on'|'listenerCount'|'removeListener'>){if(app.listenerCount('before-quit')!==0)throw new Error('AppKit termination handler already exists');app.on('before-quit',shouldTerminate);}
function shouldTerminate(event:Event){event.preventDefault();const app=QUIT_APP;if(app!==null){const request=async()=>{try{await app.platform.emit(APP_QUIT_REQUEST_EVENT,null);}catch(cause){app.platform.report(`Could not request safe AppKit quit: ${cause}`);}};void request();}return false;}
