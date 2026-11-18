// Complete original import_jobs_check/entry.rs. Reads only an already marked synthetic run.
import fs from 'node:fs/promises';import path from 'node:path';import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {requiredRow,readText} from '../../../notes/sql-values.mts';import * as owner from '../import-jobs-check.mts';
export class Mode{
 private constructor(private readonly freshValue:boolean,private readonly reopenValue:boolean){}
 async beforeOpen(directory:string):Promise<string|null>{if(!this.reopenValue)return null;const filename=await fs.realpath(path.join(directory,'store/research-assistant.sqlite3')),relative=path.relative(directory,filename);if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error("cold import clock must use the marked synthetic run's database");const db=await sqlite3.open(filename,sqlite3.OPEN_READONLY);try{const row=await requiredRow(db,"select strftime('%Y-%m-%dT%H:%M:%fZ','now')",[]);return readText(row,Object.keys(row)[0]!);}finally{await db.close();}}
 static parse(args:readonly string[]){return new Mode(args.length===2&&args[1]==='--import-jobs',args.length===3&&args[1]==='--reopen-import-jobs');}
 fresh(){return this.freshValue;}reopen(){return this.reopenValue;}selected(){return this.freshValue||this.reopenValue;}
 checkFeatures():void{/* Original mode is available without an additional feature gate. */}
 prefix(){return this.selected()?'l02-real-import-jobs-':null;}marker(){return this.selected()?['synthetic-import-jobs.json','import-jobs-check']as const:null;}
 run(...args:Parameters<typeof owner.reopen>){return this.reopenValue?owner.reopen(...args):owner.run(args[0],args[1],args[2]);}
 annotate(receipt:Record<string,JsonValue>){if(this.selected()){receipt.status='passed-import-jobs-native-core-only';receipt.scope='L02 BibTeX import and shared import-job get/list/cancel only; no PDF/DOI execution, frontend or complete C01/C03 acceptance';}}
 async writeMarker(directory:string){if(this.freshValue){const file=await fs.open(path.join(directory,'synthetic-import-jobs.json'),'wx');try{await file.writeFile(encodeJsonValue({kind:'import-jobs-check',version:1n}));}finally{await file.close();}}}
}
