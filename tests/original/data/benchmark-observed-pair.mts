/** Original cfg(test) database.rs observation wrappers, kept out of production. */
import{Coordinator,type LogIoCounters,type CodecCounters}from'@research-assistant/data-runtime';
import{Database}from'../../../services/core/src/data-interface/database.mts';
import{DataError}from'../../../services/core/src/data-interface/error.mts';
import{SqlProjector}from'../../../services/core/src/data-interface/journal.mts';
import{register}from'../../../services/core/src/data-interface/operation-identity.mts';
import*as bootstrap from'../../../services/core/src/data-interface/bootstrap.mts';
import{AsyncMutex}from'../../../services/core/src/storage/synchronization.mts';
import type{Connection}from'../../../services/core/src/storage/connection.mts';
export async function benchmarkOpenObserved(connection:Connection,logPath:string,counters:LogIoCounters,codec:CodecCounters):Promise<Database>{
 register(connection);await connection.exec('pragma synchronous=full;');const raw=new AsyncMutex(connection);
 // The original open_pair_observed wrapper delegates the SAME bootstrap algorithm.
 // Its real observed engine-open binding is pending; never replace counters with estimates.
 const log=await bootstrap.openPairObserved(raw,logPath,counters);
 let owner;try{owner=await Coordinator.openObserved(log,new SqlProjector(raw),{},codec);}catch(cause){throw new DataError('Admission',String(cause),cause);}
 return new Database(raw,owner);
}
export async function benchmarkSnapshot(database:Database){if(!database.owner)throw new DataError('Unavailable');try{return await database.owner.inspectionGuard(async guard=>guard);}catch(cause){throw new DataError('Admission',String(cause),cause);}}
