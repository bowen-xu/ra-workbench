// Original explicit drop before cold reopen, through actual Node resource owners.
import assert from 'node:assert/strict';
import type {Database} from '../../../../src/data-interface/database.mts';
import type {AgentSessionService} from '../../../../src/agent/service.mts';
import {OriginalArcNode} from './original-arc-node.mts';
export async function closeOriginalDatabase(database:Database,service:AgentSessionService){
  const guard=await database.raw.acquire(),connection=guard.value;guard.release();
  const binding = new OriginalArcNode(), weak = binding.weakDatabaseOwner(database);
  assert.equal(weak.upgrade(), database, 'the original database owner must be upgradeable before close');
  await binding.releaseOriginalReferences([service, database]);
  assert.equal(weak.upgrade(), null, 'the original database owner must be released before restart');
  assert.equal(connection.open,false,'physical SQL must close before reopening the original pair');
  if(database.owner!==undefined)assert.equal((await database.owner.inspect()).closed,true);
  return connection;
}
