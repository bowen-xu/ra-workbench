// Direct port: context_prepare_tests.rs Fixture and original public Serde construction.
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue,decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PrepareRequestSerde,PreviewSerde} from '../../services/core/src/agent/context-session.mts';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import type {ContextPrepareIntent} from '../../services/core/src/data-interface/sql-immediate/context-prepare.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export {PrepareRequestSerde};
export const previewWire=(value:Parameters<typeof PreviewSerde.encode>[0])=>decodeJsonValue(PreviewSerde.encode(value));
export class ContextPreparationFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly store:AppStore,public intent:ContextPrepareIntent){}
 static async create(){const file=await upgradeFilename('context.sqlite3'),sql=await sqlite3.open(file);await migrate(sql);const conversation=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic')",conversation);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),store=await AppStore.forTestDatabase(db,path.join(path.dirname(file),'objects')),request=PrepareRequestSerde.decode(encodeJsonValue({conversationId:conversation,requestId:randomUUID(),text:'Synthetic question',resources:[],model:null,retrieval:null,queue:null}));return new ContextPreparationFixture(file,sql,db,store,{request,expectedEpoch:null});}
 source(){return {store:this.store.clone(),model:[{providerId:'fixture',modelId:'fixture',revision:null},null,null] as const};}
 prepare(){return this.db.prepareContextOwned(this.intent,this.source());}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await sqlite3.open(this.file);await migrate(sql);const db=await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite'));return new ContextPreparationFixture(this.file,sql,db,await AppStore.forTestDatabase(db,path.join(path.dirname(this.file),'objects')),this.intent);}
}
