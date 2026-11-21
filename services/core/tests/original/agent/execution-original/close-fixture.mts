// Original explicit drop before cold reopen, through actual Node resource owners.
import assert from 'node:assert/strict';
import type {Database} from '../../../../src/data-interface/database.mts';
import type {AgentSessionService} from '../../../../src/agent/service.mts';
export async function closeOriginalDatabase(database:Database,service:AgentSessionService){
  const guard=await database.raw.acquire(),connection=guard.value;guard.release();
  await service.shutdown();
  await database.close();
  assert.equal(connection.open,false,'physical SQL must close before reopening the original pair');
  if(database.owner!==undefined)assert.equal((await database.owner.inspect()).closed,true);
  return connection;
}
