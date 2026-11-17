// Original git_commands.rs Serde declarations. GitCommitSummary remains the one public Agent Core contract.
import {defineSerde,type Shape,type Field} from '@research-assistant/workbench-backend-sdk/serde';
import {GitCommitSummarySerde} from '@research-assistant/agent-core/git';
import type {CreateVersionRequest,ManuscriptVersion,ListVersionsRequest,InitializeRequest,ManuscriptVersionHistory,GitRepositoryView,ManuscriptGitBranches,BranchRequest,DiffVersionsRequest,RestoreVersionRequest,ManuscriptGitRestoreProposal,RestoreScopeRequest,ManuscriptGitRestoreScope,ManuscriptVersionDiff} from './git-commands.mts';
const string={kind:'string'} as const,uuid={kind:'uuid'} as const,u8={kind:'u8'} as const,usize={kind:'usize'} as const,option=(item:Shape):Shape=>({kind:'option',item}),array=(item:Shape):Shape=>({kind:'array',item});
function struct<T>(fields:Record<string,Shape>,denyUnknown=false){return defineSerde<T>({kind:'struct',denyUnknown,fields:Object.fromEntries(Object.entries(fields).map(([key,shape])=>[key,{shape}]))});}
export const CreateVersionRequestSerde=struct<CreateVersionRequest>({manuscriptId:uuid,message:string},true);
export const ManuscriptVersionSerde=struct<ManuscriptVersion>({schemaVersion:u8,manuscriptId:uuid,commit:{kind:'ref',resolve:()=>GitCommitSummarySerde.shape}});
export const ListVersionsRequestSerde=struct<ListVersionsRequest>({manuscriptId:uuid,limit:option(usize)},true);
export const InitializeRequestSerde=struct<InitializeRequest>({manuscriptId:uuid},true);
export const ManuscriptVersionHistorySerde=struct<ManuscriptVersionHistory>({schemaVersion:u8,manuscriptId:uuid,commits:array({kind:'ref',resolve:()=>GitCommitSummarySerde.shape})});
export const GitRepositoryViewSerde=struct<GitRepositoryView>({schemaVersion:u8,manuscriptId:uuid,root:string,branch:option(string),head:option(string)});
export const ManuscriptGitBranchesSerde=struct<ManuscriptGitBranches>({schemaVersion:u8,manuscriptId:uuid,current:option(string),branches:array(string)});
export const BranchRequestSerde=struct<BranchRequest>({manuscriptId:uuid,branch:string},true);
export const DiffVersionsRequestSerde=struct<DiffVersionsRequest>({manuscriptId:uuid,fromRevision:string,toRevision:string},true);
export const RestoreVersionRequestSerde=struct<RestoreVersionRequest>({conversationId:uuid,requestId:uuid,manuscriptId:uuid,contextSnapshotId:uuid,revision:string},true);
export const ManuscriptGitRestoreProposalSerde=struct<ManuscriptGitRestoreProposal>({schemaVersion:u8,manuscriptId:uuid,revision:string,proposalId:uuid,changeCount:usize});
export const RestoreScopeRequestSerde=struct<RestoreScopeRequest>({conversationId:uuid,manuscriptId:uuid},true);
export const ManuscriptGitRestoreScopeSerde=struct<ManuscriptGitRestoreScope>({schemaVersion:u8,conversationId:uuid,manuscriptId:uuid,requestId:uuid,contextSnapshotId:uuid});
export const ManuscriptVersionDiffSerde=struct<ManuscriptVersionDiff>({schemaVersion:u8,manuscriptId:uuid,fromRevision:string,toRevision:string,kind:string,content:option(string),byteSize:usize});
export const GitVersionErrorSerde=defineSerde<string>({kind:'enum',variants:['invalid_input','manuscript_not_found','not_a_git_repository','dirty_working_tree','no_staged_changes','git_unavailable'].map(name=>({name,shape:{kind:'unit'},unit:true}))});
