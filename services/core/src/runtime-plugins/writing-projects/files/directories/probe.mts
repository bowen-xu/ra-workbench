// Original core/runtime_plugins/writing_projects/files/directories/probe.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../../storage/connection.mts';
import {PreparedDataRead,PluginDataError} from '../../../../data-interface/plugin-resources.mts';
import type {DataCall,DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {AcceptedDataResource} from '../../../data.mts';
import {failure,dataFailure} from '../../index.mts';
export class Observation {
  private constructor(private readonly resource:AcceptedDataResource,private readonly call:DataCall,private readonly captured:{ok:true;value:PreparedDataRead}|{ok:false;error:PluginDataError}){}
  available(){return this.captured.ok;}
  static async capture(tx:Connection,resource:AcceptedDataResource,id:string):Promise<Observation>{const call:DataCall={id:resource.grant().id,version:1,arguments:[{kind:'text',value:id}]};try{return new Observation(resource,call,{ok:true,value:await PreparedDataRead.capture(tx,resource,call)});}catch(cause){return new Observation(resource,call,{ok:false,error:cause as PluginDataError});}}
  rows():DataRows|null{return this.captured.ok?structuredClone(this.captured.value.rows()):null;}
  async require(tx:Connection):Promise<void>{if(this.captured.ok){try{await this.captured.value.recheckIn(tx);}catch(cause){throw dataFailure(cause as PluginDataError);}return;}try{await PreparedDataRead.capture(tx,this.resource,this.call);}catch(cause){const current=cause as PluginDataError;if(isDeepStrictEqual(this.captured.error.toJSON(),current.toJSON()))throw dataFailure(current);}throw this.changed();}
  private changed(){const error=failure('plugin_data_snapshot_changed','目录关联读取状态已变化；本次关联事务未提交。',this.resource.packageKey()),data=new PluginDataError('plugin_data_snapshot_changed','目录关联读取状态已变化；本次关联事务未提交。',this.resource.packageKey(),this.resource.grant().id,1,'recheck');data.safeCause='writing_directory_read_set_changed';error.dataError=data;return error;}
}
export class Relations {
  constructor(readonly manuscript:Observation,readonly files:Observation,readonly drafts:Observation,readonly session:Observation){}
  allAvailable(){return [this.manuscript,this.files,this.drafts,this.session].every(value=>value.available());}
  async requireAll(tx:Connection):Promise<void>{for(const value of [this.manuscript,this.files,this.drafts,this.session])await value.require(tx);}
}
