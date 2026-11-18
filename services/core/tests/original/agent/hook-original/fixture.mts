// Complete original hook request and process fixture helpers. Synthetic data only.
import {randomUUID} from 'node:crypto';import {existsSync,readFileSync} from 'node:fs';import {setTimeout as sleep} from 'node:timers/promises';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {compaction_hooks as hooks} from '@research-assistant/agent-core/context';
import {ProcessCompactionHooks,type CompactionHookCommandSource,type AuthorizedHookCommand,HookCommandError} from '../../../../src/agent/compaction-hook-process.mts';
export {temporary,timeout} from '../process-original/fixture.mts';export {from,to,id,nil,record,array,wire,kind} from '../history-control-original/fixture.mts';export {hooks,randomUUID,sleep};
export const model=()=>({providerId:'test',modelId:'model',revision:'1'});
export const request=(stage:hooks.CompactionHookStage='sessionStartCompact'):hooks.CompactionHookRequest=>({operation_id:randomUUID(),conversation_id:randomUUID(),turn_id:randomUUID(),stage,phase:'manual',model:model()});
export const result=(contexts:string[]):hooks.CompactionHookResult=>({outcome:'stop',additional_contexts:contexts});
export class Observer{notify(_id:string,_request:hooks.CompactionHookRequest,_notification:hooks.CompactionHookNotification){}}
export class Allow{check(_id:string,_revision:string,_request:hooks.CompactionHookRequest){}}
export class Source implements CompactionHookCommandSource{
  constructor(readonly script:string,readonly directory:string){}prepare(_request:hooks.CompactionHookRequest):AuthorizedHookCommand{return{process:{program:'/bin/sh',arguments:['-c',this.script],directory:this.directory,environment:new Map()},transcript_path:null,launcher:null};}
}
export const processHooks=(root:string,script:string,limit:number,timeoutMs:number)=>new ProcessCompactionHooks(new Source(script,root),BigInt(timeoutMs),BigInt(limit));
export const input=(root:string)=>decodeJsonValue(readFileSync(root+'/input.json'));
export async function pidFile(path:string):Promise<number>{for(;;){if(existsSync(path)){const value=Number(readFileSync(path,'utf8'));if(Number.isInteger(value)&&value>0)return value;}await sleep(10);}}
export async function reaped(pid:number):Promise<void>{for(;;){try{process.kill(pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return;throw error;}await sleep(10);}}
