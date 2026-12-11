import assert from 'node:assert/strict';
import path from 'node:path';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import {command,projector,open} from './data-runtime-original-fixture.mts';
const [mode,directory,epoch]=process.argv.slice(2);assert.ok(directory&&epoch);
if(mode==='log'){
 const log=await RaftLog.open(path.join(directory,'data-log'),{epoch,initialize:'fresh'});
 for(let position=1;position<=17;position++)await log.append(BigInt(position),Buffer.from(`mutation-${position}`),false);
}else if(mode==='coordinator'){
 const fake=projector(epoch);const runtime=await open(directory,fake);await runtime.write(command(0n,9n));assert.equal(fake.sql.position,0n);
}else throw new Error('unknown process fixture mode');
process.exit(0); // Bypass all coordinator/native close, finalization and checkpoint.
