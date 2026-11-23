// Original retirement.rs::cancellation and the explicit cold Database reopen paths.
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {PrepareIntent} from '../../services/core/src/agent/repository/input-queue/queued-compaction.mts';
import type {CancelPreviewIntent} from '../../services/core/src/data-interface/sql-immediate/preview-cancel.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import type {CompactionFixture} from './data-migration-original-compaction-fixture.mts';
export async function cancellation(f:CompactionFixture,command:PrepareIntent):Promise<CancelPreviewIntent>{return {conversationId:f.conversation,manuscriptId:f.manuscript,requestId:randomUUID(),expectedQueueRevision:(await f.q()).revision(),inputId:f.input,previewRequestId:command.requestId};}
export async function coldCompactionDatabase(f:CompactionFixture){await f.close();const sql=await sqlite3.open(f.file),db=await Database.open(sql,path.join(f.root,'data-log.sqlite'));return {sql,db,async close(){await db.owner!.close(false);await sql.close();}};}
