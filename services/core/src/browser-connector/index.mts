// Original fixed loopback receiver, durable identity and graceful admitted-import drain.
import {createServer,type Server} from 'node:net';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import type {CaptureFailure} from '../runtime-plugins/literature-browser-capture/index.mts';
import {ReceiverIdentity,newConnectionToken} from './identity.mts';
import {run} from './server.mts';
import {CaptureRequest} from './request.mts';
import metadata from '../../package.json' with {type:'json'};
export {CaptureRequest};
export type CaptureHandler=(store:AppStore,scope:string,request:CaptureRequest)=>Promise<JsonValue>|JsonValue;
export interface ConnectorApplication{readonly identifier:string;emit(event:string,payload:JsonValue):void|Promise<void>}
export interface ConnectorStatus{endpoint:string;available:boolean;message:string}
export const ConnectorStatusSerde = defineSerde<ConnectorStatus>({kind: 'struct', denyUnknown: false, fields: {
  endpoint: {shape: {kind: 'string'}}, available: {shape: {kind: 'bool'}}, message: {shape: {kind: 'string'}},
}});
export interface Shared{store:AppStore;capture:CaptureHandler;identity:ReceiverIdentity;environment:'development'|'production';instanceId:string;connectionToken:string;active:boolean;host:string;app:ConnectorApplication|null;version:string}
export async function bindReceiver(port:number){const listener=createServer();try{await new Promise<void>((resolve,reject)=>{listener.once('error',reject);listener.listen({host:'127.0.0.1',port,exclusive:true},()=>{listener.off('error',reject);resolve();});});return listener;}catch{listener.close();throw new Error(`浏览器采集端口 ${port} 无法使用，可能被其他软件或另一应用实例占用。请检查占用情况后重启本应用。`);}}
export class BrowserConnector{
 private stop:(()=>void)|null=null;private task:Promise<void>|null=null;
 private constructor(private readonly endpoint:string,private readonly message:string,private readonly shared:Shared|null){}
 static async start(app:ConnectorApplication,store:AppStore,capture:CaptureHandler|Error){const port=app.identifier.endsWith('.dev')?23121:23120,host=`127.0.0.1:${port}`,endpoint=`http://${host}/`;if(capture instanceof Error)return new BrowserConnector(endpoint,capture.message,null);try{const parent=dirname(store.contentDirectory());if(parent===store.contentDirectory())throw new Error('无法定位浏览器连接配置');const identity=await ReceiverIdentity.open(join(parent,'browser-connector')),listener=await bindReceiver(port),shared:Shared={store,capture,identity,environment:port===23121?'development':'production',instanceId:randomUUID().replaceAll('-',''),connectionToken:newConnectionToken(),active:true,host,app,version:metadata.version};const connector=new BrowserConnector(endpoint,'浏览器采集服务已就绪',shared),stopped=new Promise<void>(resolve=>{connector.stop=resolve;});connector.task=run(listener,shared,stopped);return connector;}catch(cause){return new BrowserConnector(endpoint,cause instanceof Error?cause.message:String(cause),null);}}
 status():ConnectorStatus{const available=this.shared?.active??false;return {endpoint:this.endpoint,available,message:this.shared&&!available?'浏览器采集服务已停止，请重启应用':this.message};}
 async shutdown(){if(this.shared)this.shared.active=false;const stop=this.stop;this.stop=null;stop?.();const task=this.task;this.task=null;try{await task;}catch{throw new Error('浏览器采集尚未完成，请重试退出');}await this.shared?.identity.waitForImports();}
 [Symbol.dispose](){if(this.shared)this.shared.active=false;const stop=this.stop;this.stop=null;stop?.();}
}
export function getBrowserConnectorStatus(connector:BrowserConnector){return connector.status();}
