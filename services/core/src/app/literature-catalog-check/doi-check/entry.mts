// Complete original DOI Mode. Development build constants remain the sole profile owner.
import fs from 'node:fs/promises';import path from 'node:path';
import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DEBUG_ASSERTIONS,DEVELOPMENT_DATA} from '../../development-build.mts';
import * as owner from '../doi-check.mts';
export class Mode{
 private constructor(private readonly freshValue:boolean,private readonly reopenValue:boolean){}
 static parse(args:readonly string[]):Mode{return new Mode(args.length===2&&args[1]==='--doi',args.length===3&&args[1]==='--reopen-doi');}
 fresh(){return this.freshValue;}reopen(){return this.reopenValue;}selected(){return this.freshValue||this.reopenValue;}
 checkFeatures(){if(this.selected()&&(!DEBUG_ASSERTIONS||!DEVELOPMENT_DATA))throw new Error('DOI acceptance requires a debug --no-default-features --features development-data build');}
 prefix(){return this.selected()?'l02-real-doi-':null;}marker(){return this.selected()?['synthetic-doi.json','doi-check']as const:null;}
 run(...args:Parameters<typeof owner.reopen>){return this.reopenValue?owner.reopen(...args):owner.run(args[0],args[1],args[2]);}
 annotate(receipt:Record<string,JsonValue>){if(this.selected()){receipt.status='passed-doi-native-core-only';receipt.scope='L02 DOI backend workflow with synthetic loopback HTTP and real Native/SQL; not live DOI, frontend, desktop or complete C01/C03 acceptance';}}
 async writeMarker(directory:string){if(this.freshValue){const file=await fs.open(path.join(directory,'synthetic-doi.json'),'wx');try{await file.writeFile(encodeJsonValue({kind:'doi-check',version:1n}));}finally{await file.close();}}}
}
