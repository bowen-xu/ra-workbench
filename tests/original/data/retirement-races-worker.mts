/** Logical worker entry points migrated from the original four spawn closures.
 * Only dispatch/closure capture/native ownership is still a physical dependency. */
import type{Database}from'../../../services/core/src/data-interface/database.mts';
import type{RetirementRaceBindings,OwnedThreadCall,OriginalResult}from'./retirement-races-types.mts';
import{sharedOwnerThreadHost}from'./shared-owner-thread-host.mts';
import{startDirect,cancelDirect,installScalarFunction}from'./retirement-races-actions.mts';
interface SharedOwnerThreadHost{
 call<Value>(database:Database,operation:(owned:Database)=>Promise<Value>):Promise<Value>;
 /** Sends entered before the actual Core call, retains the same original owner,
  * publishes its actual Result and joins the native thread before join resolves. */
 spawn<Value>(database:Database,operation:(owned:Database)=>Promise<OriginalResult<Value>>):Promise<OwnedThreadCall<Value>>;
}
const host:SharedOwnerThreadHost=sharedOwnerThreadHost;
export const retirementRaceBindings:RetirementRaceBindings={
 installScalarFunction:(db,name,arity,flags,callback)=>host.call(db,owned=>installScalarFunction(owned,name,arity,flags,callback)),
 spawnWrite:(db,command,options)=>host.spawn(db,owned=>startDirect(owned,command,options)),
 spawnCancel:(db,intent)=>host.spawn(db,owned=>cancelDirect(owned,intent)),
};
