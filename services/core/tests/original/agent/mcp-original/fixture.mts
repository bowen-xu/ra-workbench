// Original MCP test-only source helpers. No process or server is started by this module.
import assert from 'node:assert/strict';import {createServer,type Socket,type Server} from 'node:net';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {ConfiguredServer,type Transport} from '../../../../src/agent/mcp-config.mts';import {StdioClient} from '../../../../src/agent/mcp-stdio.mts';
import type {ToolCall} from '@research-assistant/agent-core/model';import type {Request} from '@research-assistant/agent-core/mcp';
export {temporary,timeout,sleep} from '../process-original/fixture.mts';export {assertPending} from '../cancellation-source-child-original/cancellation-fixture.mts';export {tmpdir,randomUUID};
export const discoveryScript=`while IFS= read line; do case "$line" in *initialize*) printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;; *tools/list*) printf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","description":"search","inputSchema":{"type":"object"}}]}}' ;; esac; done`;
export function configured(id='literature',enabled=true,script=discoveryScript,environment='project',directory=tmpdir(),credential:string|null=null){return new ConfiguredServer(id,environment,'r1',{kind:'stdio',program:'/bin/sh',arguments:['-c',script],directory},new Map(),credential,enabled);}
export const client=(script='exit 0')=>StdioClient.spawn({program:'/bin/sh',arguments:['-c',script],directory:tmpdir(),environment:new Map()});
export const request=(id=7n,method='tools/list',params:Request['params']={}):Request=>({jsonrpc:'2.0',id,method,params});
export const call=(name='fixture__search',id='call',arguments_:ToolCall['arguments']={}):ToolCall=>({namespace:null,rawArgumentsJson:null,callId:id,name,arguments:arguments_});
export const tool=(name='search')=>({name,description:'',inputSchema:{type:'object'}});
export const errorKind=(kind:string)=>(error:unknown)=>typeof error==='object'&&error!==null&&(('kind'in error&&error.kind===kind)||('code'in error&&error.code===kind));
export function head(socket:Socket):Promise<Buffer>{return new Promise((resolve,reject)=>{const chunks:Buffer[]=[];
  const clean=()=>{socket.off('data',data);socket.off('end',end);socket.off('error',error);};const finish=()=>{clean();resolve(Buffer.concat(chunks));};
  const data=(chunk:Buffer)=>{chunks.push(chunk);if(Buffer.concat(chunks).includes(Buffer.from('\r\n\r\n')))finish();};const end=()=>finish(),error=(cause:Error)=>{clean();reject(cause);};socket.on('data',data);socket.once('end',end);socket.once('error',error);
});}
export function response(socket:Socket,body:string|Uint8Array,type='application/json',headers=''):Promise<void>{const bytes=Buffer.from(body);return new Promise((resolve,reject)=>{socket.once('error',reject);socket.end(Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: '+type+'\r\nContent-Length: '+bytes.length+'\r\n'+headers+'Connection: close\r\n\r\n'),bytes]),resolve);});}
export async function listener(count:number,handle:(socket:Socket,index:number,server:Server)=>Promise<void>){let index=0,completed=0;const sockets=new Set<Socket>();let resolveDone!:()=>void,rejectDone!:(error:unknown)=>void;const done=new Promise<void>((resolve,reject)=>{resolveDone=resolve;rejectDone=reject;});
  const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));const current=index++;void handle(socket,current,server).then(()=>{if(++completed===count)resolveDone();},error=>{socket.destroy();rejectDone(error);});});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const address=server.address();assert.ok(address&&typeof address==='object');
  return{server,url:'http://127.0.0.1:'+address.port+'/mcp',port:address.port,done,async close(){for(const socket of sockets)socket.destroy();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}};
}
