// Original module and borrowed-connection settings/backfill entry; no extra transaction or Native wait.
import type {Connection} from '../../storage/connection.mts';
import {Cache,IndexRun} from './decisions.mts';
import type {IndexResources} from './resources.mts';
import {queueCurrentConceptBackfill} from './generation-repository.mts';
export type {Operation as IndexOperation,Output as IndexOutput} from './execute.mts';
export {Error as IndexError} from './failure.mts';
export {IndexResources} from './resources.mts';
export {RuntimeIndexHost} from './runtime-host.mts';
export function backfillIn(db:Connection,resources:IndexResources){return queueCurrentConceptBackfill(new IndexRun(resources,new Cache()),db);}
