import {NativeHostError} from '../runtime-plugins/native/diagnostics.mts';
// Original App selection: one exact Native capture binding, otherwise the receiver reports unsupported.
import type {AppStore} from '../storage/index.mts';
import {BrowserConnector,CaptureRequest,type ConnectorApplication,type CaptureHandler} from '../browser-connector/index.mts';
import {CaptureFailure} from '../runtime-plugins/literature-browser-capture/index.mts';
export async function start(app:ConnectorApplication,store:AppStore){const binding=store.nativeNoteTrace();let handler:CaptureHandler|Error;if(binding!==null){try{await binding.service.browserCaptureDeclared(binding.packageKey);handler=dispatch;}catch(cause){if(!(cause instanceof NativeHostError))throw cause;handler=new Error(cause.toString());}}else handler=new Error('当前工作台组合未启用浏览器采集。');return BrowserConnector.start(app,store,handler);}
export async function dispatch(store:AppStore,scope:string,request:CaptureRequest){const binding=store.nativeNoteTrace();if(binding!==null){const[input,bytes]=request.intoInput(scope);try{return await binding.service.browserCapture(store,binding.packageKey,scope,input,bytes);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;throw new CaptureFailure('Native',cause);}}throw new CaptureFailure('Unsupported');}
