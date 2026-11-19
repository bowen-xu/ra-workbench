// Original T1 merge import uses current trigger-visible state and the same finite package rules, inside the caller's transaction.
import type {BootstrapPhaseV1 as Phase} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {DataValue,DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {encodeJsonValue,JsonWireError,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../storage/connection.mts';
import {PluginDataError,writeIn,type RowPolicy,type ColumnCodec} from '../../../data-interface/plugin-resources.mts';
import type {AcceptedDataResource} from '../../data.mts';
import type {MergeRuleResources} from '../../literature-duplicate-merge/resources/rules.mts';
import type {BootstrapResources} from '../resources.mts';
import {loadComplete,CompleteNalLoadError} from '../index.mts';
import {BootstrapProblem,type FailureContext} from '../outcome.mts';
import {CaptureError} from '../error.mts';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import * as rows from '../rows.mts';
import {first} from '../capture.mts';
import * as concept from './concept.mts';
import * as semantic from './semantic.mts';
import * as legacy from './legacy.mts';
export class Import{
 constructor(readonly tx:Connection,readonly storage:BootstrapResources,readonly rules:MergeRuleResources,readonly context:FailureContext='network'){}
 problem(phase:Phase,cause:unknown){if(!(cause instanceof CaptureError))throw cause;return BootstrapProblem.capture(phase,this.context,cause);}
 invalid(phase:Phase){return new BootstrapProblem(phase,this.context,{kind:'invalidStructure'});}
 async read(phase:Phase,resource:AcceptedDataResource,args:DataValue[],policy:RowPolicy,codecs:readonly ColumnCodec[]):Promise<DataRows>{try{return await rows.read(this.tx,resource,args,policy,codecs);}catch(cause){throw this.problem(phase,cause);}}
 async first(phase:Phase,resource:AcceptedDataResource,args:DataValue[],codecs:readonly ColumnCodec[]){const result=await this.read(phase,resource,args,'firstRequired',codecs);try{return first(result);}catch(cause){throw this.problem(phase,cause);}}
 async write(phase:Phase,resource:AcceptedDataResource,args:DataValue[]){try{return await writeIn(this.tx,resource,rows.call(resource,args));}catch(cause){if(!(cause instanceof PluginDataError))throw cause;throw this.problem(phase,new CaptureError('data',cause));}}
 encode(phase:Phase,value:JsonValue){try{return Buffer.from(encodeJsonValue(value)).toString();}catch(cause){if(!(cause instanceof JsonWireError))throw cause;throw this.invalid(phase);}}
 async text(phase:Phase,resource:AcceptedDataResource,args:DataValue[]){const row=await this.first(phase,resource,args,['String']);try{return row.text();}catch(cause){throw this.problem(phase,cause);}}
 async optional(phase:Phase,resource:AcceptedDataResource,args:DataValue[]){const result=await this.read(phase,resource,args,'firstOptional',['String']);try{return result.rows.length===0?null:new rows.Row(result.rows[0]!).text();}catch(cause){throw this.problem(phase,cause);}}
 async complete(phase:Phase){try{return await loadComplete({revision:this.storage.state_revision,concepts:this.storage.state_concepts,statements:this.storage.state_statements,annotations:this.storage.state_annotations,rules:this.storage.state_rules},(stage,resource,policy,codecs)=>this.read(stage,resource,[],policy,codecs));}catch(cause){if(!(cause instanceof CompleteNalLoadError))throw cause;if(cause.kind==='Read')throw cause.cause;if(cause.kind==='Capture'){if(cause.phase===undefined||!(cause.cause instanceof CaptureError))throw cause;throw this.problem(cause.phase,cause.cause);}if(!(cause.cause instanceof SerdeError))throw cause.cause;throw this.invalid(phase);}}
 concept(label:string,explanation:string,context:FailureContext){return concept.concept(this,label,explanation,context);}
 createConcept(label:string,explanation:string){return concept.createConcept(this,label,explanation);}
 ensureTerm(label:string){return concept.ensureTerm(this,label);}
 policy(phase:Phase,resource:AcceptedDataResource){return concept.policy(this,phase,resource);}
 revision(...args:Parameters<typeof concept.revision> extends[unknown,...infer Rest]?Rest:never){return concept.revision(this,...args);}
 semantic(...args:Parameters<typeof semantic.semantic> extends[unknown,...infer Rest]?Rest:never){return semantic.semantic(this,...args);}
 seed(phase:Phase,resource:AcceptedDataResource,args:DataValue[],context:FailureContext){return legacy.seed(this,phase,resource,args,context);}
 requiredSeed(phase:Phase,resource:AcceptedDataResource,args:DataValue[],context:FailureContext){return legacy.requiredSeed(this,phase,resource,args,context);}
 fact(phase:Phase,resource:AcceptedDataResource,args:DataValue[]){return legacy.fact(this,phase,resource,args);}
 insert(...args:Parameters<typeof legacy.insert> extends[unknown,...infer Rest]?Rest:never){return legacy.insert(this,...args);}
 legacy(){return legacy.legacy(this);}
 repair(){return legacy.repair(this);}
 cleanup(){return legacy.cleanup(this);}
}
export async function importIn(tx:Connection,storage:BootstrapResources,rules:MergeRuleResources){const io=new Import(tx,storage,rules);await io.legacy();await io.repair();await io.cleanup();}
export function text(value:string):DataValue{return{kind:'text',value};}
