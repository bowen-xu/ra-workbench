// Original reference_records_check/entry.rs: guarded exact CLI mode and marker.
import{open}from'node:fs/promises';import{join}from'node:path';import{requireDevelopmentBuild}from'../../development-build.mts';
import type{AppStore}from'../../../storage/index.mts';import type{LiteratureTraceService}from'../../../runtime-plugins/literature-trace/service.mts';import{encodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import*as reference from'../reference-records-check.mts';
export class Mode{
 private constructor(private readonly isFresh:boolean,private readonly isReopen:boolean){}
 static parse(args:readonly string[]):Mode{return new Mode(args.length===2&&args[1]==='--reference-records',args.length===3&&args[1]==='--reopen-reference-records');}
 fresh():boolean{return this.isFresh;}reopen():boolean{return this.isReopen;}selected():boolean{return this.isFresh||this.isReopen;}
 checkFeatures():void{if(this.selected())try{requireDevelopmentBuild();}catch{throw new Error('reference acceptance requires a debug --no-default-features --features development-data build');}}
 prefix():string|null{return this.selected()?'l08-real-reference-records-':null;}
 marker():readonly[string,string]|null{return this.selected()?['synthetic-reference-records.json','reference-records-check']:null;}
 async run(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{return this.isReopen?reference.reopen(store,service,key,directory):reference.run(store,service,key);}
 annotate(receipt:Record<string,JsonValue>):void{if(this.selected()){receipt.status='passed-reference-records-native-core-only';receipt.scope='L08 reference list/save backend through independent Native and Core SQL/log/Note; not UI, PDF, desktop, whole L08 or complete C01/C03 acceptance';}}
 async writeMarker(directory:string):Promise<void>{if(this.isFresh){const f=await open(join(directory,'synthetic-reference-records.json'),'wx');try{await f.writeFile(encodeJsonValue({kind:'reference-records-check',version:1n}));}finally{await f.close();}}}
}
