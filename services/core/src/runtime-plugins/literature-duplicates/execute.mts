// SQL observations are neither a durable receipt nor a rollback claim; FAIL can retain committed effects.
type DecisionResult = {Ok: bigint} | {Err: NativeHostError};
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run} from '../../data-interface/guarded-transaction.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {DuplicateDecisionRequestV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {DuplicateResources} from './resources.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
export {DecisionSqlStateSerde} from './execute.wire.mts';
export type {DecisionSqlState} from './execute.wire.mts';
function unsettled(){return NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'storage_error','重复项审核连接尚未结算，禁止自动重试；请重开应用后核对。');}
export async function executeDecision(guard:DatabaseGuard,resources:DuplicateResources,request:DuplicateDecisionRequestV1):Promise<bigint>{const outcome=await run<DecisionResult>(guard,async db=>{if(db.inTransaction){const error=unsettled();error.duplicateSql={state:'notDispatched'};return{value:{Err:error} as const,unknown:true};}let result:{Ok:bigint}|{Err:PluginDataError};try{result={Ok:await resources.decide(db,request)};}catch(error){if(!(error instanceof PluginDataError))throw error;result={Err:error};}const observedAutocommit=!db.inTransaction;if('Ok'in result){const affectedRows=result.Ok;if(observedAutocommit)return{value:{Ok:affectedRows} as const,unknown:false};const error=unsettled();error.duplicateSql={state:'returned',affectedRows:affectedRows,observedAutocommit};return{value:{Err:error} as const,unknown:true};}const cause=result.Err,state=cause.phase==='execute'?{state:'failed',observedAutocommit} as const:['validate','prepare','parameters'].includes(cause.phase)?{state:'notDispatched'} as const:{state:'unknown'} as const,error=NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'storage_error',`${cause.message}：${cause.safeCause}`);error.dataError=cause;error.duplicateSql=state;return{value:{Err:error} as const,unknown:!observedAutocommit};});if('Err'in outcome)throw outcome.Err;return outcome.Ok;}
