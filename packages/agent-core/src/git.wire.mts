/** One-time generated Serde boundary from packages/agent-core/src/git.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type GitSha = string;

export const GitShaSerde = defineSerde<GitSha>({kind: 'string'});

export interface GitRepository {
  readonly "root": string;
  readonly "git_dir": string;
  readonly "worktree": (string | null);
  readonly "head": (GitSha | null);
  readonly "branch": (string | null);
  readonly "remotes": Readonly<Record<string, string>>;
}

export const GitRepositorySerde = defineSerde<GitRepository>({kind:'struct',denyUnknown:false,fields:{
  "root": {shape: {kind: 'string'}},
  "git_dir": {shape: {kind: 'string'}},
  "worktree": {shape: {kind: 'option', item: {kind: 'string'}}},
  "head": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => GitShaSerde.shape}}},
  "branch": {shape: {kind: 'option', item: {kind: 'string'}}},
  "remotes": {shape: {kind: 'map', item: {kind: 'string'}}}
}});

export interface GitWorktree {
  readonly "path": string;
  readonly "head": (GitSha | null);
  readonly "branch": (string | null);
  readonly "bare": boolean;
  readonly "locked": boolean;
  readonly "prunable": boolean;
}

export const GitWorktreeSerde = defineSerde<GitWorktree>({kind:'struct',denyUnknown:false,fields:{
  "path": {shape: {kind: 'string'}},
  "head": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => GitShaSerde.shape}}},
  "branch": {shape: {kind: 'option', item: {kind: 'string'}}},
  "bare": {shape: {kind: 'bool'}},
  "locked": {shape: {kind: 'bool'}},
  "prunable": {shape: {kind: 'bool'}}
}});

export interface GitCommitSummary {
  readonly "sha": GitSha;
  readonly "timestamp_unix_seconds": bigint;
  readonly "subject": string;
}

export const GitCommitSummarySerde = defineSerde<GitCommitSummary>({kind:'struct',denyUnknown:false,fields:{
  "sha": {shape: {kind: 'ref', resolve: () => GitShaSerde.shape}},
  "timestamp_unix_seconds": {shape: {kind: 'i64'}},
  "subject": {shape: {kind: 'string'}}
}});

export type GitChangeKind =
  "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflicted";

export const GitChangeKindSerde = defineSerde<GitChangeKind>({kind:'enum',variants:[
{name:"added",shape:{kind:'unit'},unit:true},
{name:"modified",shape:{kind:'unit'},unit:true},
{name:"deleted",shape:{kind:'unit'},unit:true},
{name:"renamed",shape:{kind:'unit'},unit:true},
{name:"untracked",shape:{kind:'unit'},unit:true},
{name:"conflicted",shape:{kind:'unit'},unit:true}
]});

export interface GitStatusEntry {
  readonly "path": string;
  readonly "original_path": (string | null);
  readonly "kind": GitChangeKind;
  readonly "staged": boolean;
  readonly "unstaged": boolean;
}

export const GitStatusEntrySerde = defineSerde<GitStatusEntry>({kind:'struct',denyUnknown:false,fields:{
  "path": {shape: {kind: 'string'}},
  "original_path": {shape: {kind: 'option', item: {kind: 'string'}}},
  "kind": {shape: {kind: 'ref', resolve: () => GitChangeKindSerde.shape}},
  "staged": {shape: {kind: 'bool'}},
  "unstaged": {shape: {kind: 'bool'}}
}});
