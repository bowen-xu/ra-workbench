// Original metadata_check/entry.rs: exact metadata mode and marker composition.
import{open}from'node:fs/promises';import{join}from'node:path';
import type{AppStore}from'../../../storage/index.mts';import type{LiteratureTraceService}from'../../../runtime-plugins/literature-trace/service.mts';
import{encodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import*as metadata from'../metadata-check.mts';
export class Mode{
 private constructor(private readonly isFresh:boolean,private readonly isReopen:boolean){}
 static parse(args:readonly string[]):Mode{return new Mode(args.length===2&&args[1]==='--metadata',args.length===3&&args[1]==='--reopen-metadata');}
 fresh():boolean{return this.isFresh;}reopen():boolean{return this.isReopen;}selected():boolean{return this.isFresh||this.isReopen;}
 checkFeatures():void{}
 prefix():string|null{return this.selected()?'l02-real-metadata-':null;}
 marker():readonly[string,string]|null{return this.selected()?['synthetic-metadata.json','metadata-check']:null;}
 async run(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{return this.isReopen?metadata.reopen(store,service,key,directory):metadata.run(store,service,key);}
 annotate(receipt:Record<string,JsonValue>):void{if(this.selected()){receipt.status='passed-metadata-native-core-only';receipt.scope='L02 five metadata backend consumers only; no preview provider, frontend or complete C01/C03 acceptance';}}
 async writeMarker(directory:string):Promise<void>{if(this.isFresh){const f=await open(join(directory,'synthetic-metadata.json'),'wx');try{await f.writeFile(encodeJsonValue({kind:'metadata-check',version:1n}));}finally{await f.close();}}}
}
