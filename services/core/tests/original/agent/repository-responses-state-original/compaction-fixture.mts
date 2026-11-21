import {sqlText} from '../model-contracts-original/fixture.mts';
import type {SqlRow} from '../../../../src/storage/connection.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original responses_state/tests/compaction.rs install/opaque/replacement/saved helpers.
import type {checkpoint,compaction_strategy} from '@research-assistant/agent-core/context';import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {installOwned} from '../../../../src/agent/repository/context-windows.mts';import {id,type Connection,type ResponsesStateScope} from './fixture.mts';
export async function installWithRetained(db:Connection,scope:ResponsesStateScope,output:compaction_strategy.CompactionOutput,retained:readonly checkpoint.StoredMessage[]=[],canonicalContext:checkpoint.CanonicalContext|null=null){const kind=output.kind;if(kind!=='reset_window'&&kind!=='remote_opaque'&&kind!=='remote_window')throw new Error('unreachable original compaction output');await installOwned(db,{schema_version:canonicalContext===null?1:2,window_id:id(),conversation_id:scope.conversation_id,turn_id:scope.turn_id,source_watermark:1n,previous_window_id:null,binding:{model:scope.model,strategy_id:'fixture.responses.v2',state_schema:1,kind},credential_scope_id:'00000000-0000-0000-0000-000000000001',phase:canonicalContext===null?'pre_turn':'mid_turn',output,retained,canonical_context:canonicalContext},3n,null);}
export const install=(db:Connection,scope:ResponsesStateScope,output:compaction_strategy.CompactionOutput)=>installWithRetained(db,scope,output,[],null);
export const opaque=():JsonValue=>({type:'compaction',encrypted_content:'installed-opaque',vendor_extra:{v:2n}});
export const replacement=():JsonValue[]=>[{role:'developer',content:'current authority'},{role:'user',content:'retained and fresh'}];
export const saved=async(db:Connection)=>sqlText(must(must(must(must((await db.get<SqlRow>('select checkpoint_json from agent_responses_checkpoints')))))).checkpoint_json);
