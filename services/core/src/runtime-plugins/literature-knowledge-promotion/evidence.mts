// Original definition evidence and canonical serde_json Value revision snapshots.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import {DefinitionClaimSerde} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {KnowledgeError} from '../../ai/knowledge-contracts.mts';
import type {KnowledgeIo,DefinitionClaimOrigin} from './index.mts';
import {execute} from './read.mts';
export async function insertDefinitionClaimWithOrigin<P>(self:KnowledgeIo<P>,conceptId:string,statement:string,scopeNote:string,anchorIds:readonly string[],origin:DefinitionClaimOrigin){const[preparedStatement,preparedScope]=self.definition(statement,scopeNote);return self.insertPreparedDefinition(conceptId,preparedStatement,preparedScope,anchorIds,origin);}
export async function insertPreparedDefinition<P>(self:KnowledgeIo<P>,conceptId:string,statement:string,scopeNote:string,anchorIds:readonly string[],origin:DefinitionClaimOrigin){const id=randomUUID();await execute(self.db,self.sql,'knowledge-promotion-definition-insert.v1.sql',[id,conceptId,statement,rustTrim(scopeNote),origin.provenanceKind]);for(const anchor of anchorIds)await execute(self.db,self.sql,'knowledge-promotion-definition-evidence-insert.v1.sql',[randomUUID(),id,anchor]);const claim=await self.definitionClaimFrom(id);let snapshot;try{snapshot=writeShape(DefinitionClaimSerde.shape,claim);}catch(cause){throw new KnowledgeError('InvalidInput',String(cause));}await self.saveRevision('definition_claim',id,1n,snapshot,origin.editorKind,origin.reason);return id;}
export async function saveRevision<P>(self:KnowledgeIo<P>,objectKind:string,objectId:string,revision:bigint,snapshot:JsonValue,editorKind:string,changeReason:string){const id=randomUUID();let encoded;try{encoded=Buffer.from(encodeCanonicalJsonValue(snapshot)).toString('utf8');}catch(cause){throw new KnowledgeError('InvalidInput',String(cause));}await execute(self.db,self.sql,'nal-bootstrap-research-revision-insert.v1.sql',[id,objectKind,objectId,revision,encoded,editorKind,changeReason]);}
