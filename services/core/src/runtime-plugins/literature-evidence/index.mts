// Original Core evidence inventory: package SQL grants no arbitrary query or write capability.
import type {Claim,EvidenceLink,SourceAnchorSummary} from '@research-assistant/workbench-backend-sdk/evidence';
import type {Connection} from '../../storage/connection.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {listClaimEvidenceFrom,listClaimsFrom,listSourceAnchorsFrom} from './read.mts';
import type {EvidenceReadSql} from './resources.mts';
export {EvidenceReadSql} from './resources.mts';
export {sourceAnchorFrom,listClaimEvidenceFrom,listClaimsFrom,listSourceAnchorsFrom} from './read.mts';
export * as commands from './commands.mts';
export class EvidenceReadError extends Error{
 constructor(readonly kind:'Database'|'NotFound',readonly original:unknown=null){super(kind==='Database'?'证据数据库操作失败':'找不到观点或原文锚点',{cause:original});this.name='EvidenceReadError';}
 native(){return this.kind==='Database'?NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'storage_error',`证据数据读取失败：${SafeDatabaseError.sql('read',this.original)}`):NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'not_found','找不到观点或原文锚点');}
}
export type EvidenceReadRequest={kind:'claims';projectId:string|null}|{kind:'sources';projectId:string|null}|{kind:'links';claimId:string};
export type EvidenceReadResult={kind:'claims';claims:Claim[]}|{kind:'sources';sources:SourceAnchorSummary[]}|{kind:'links';links:EvidenceLink[]};
export async function execute(sql:EvidenceReadSql,db:Connection,request:EvidenceReadRequest):Promise<EvidenceReadResult>{switch(request.kind){case'claims':return{kind:'claims',claims:await listClaimsFrom(sql,db,request.projectId)};case'sources':return{kind:'sources',sources:await listSourceAnchorsFrom(sql,db,request.projectId)};case'links':return{kind:'links',links:await listClaimEvidenceFrom(sql,db,request.claimId)};}}
