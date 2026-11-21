/** Original agent_execution_smoke.rs shared acceptance error/seed helpers. */
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {toAgentModelSelection, type ModelSelection} from '../../../../src/agent/model.mts';
import type {AppStore} from '../../../../src/storage/app-store.mts';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {createConversation} from '../../../../src/agent/repository.mts';
export type AcceptanceKind = 'Setup' | 'Admission' | 'Task' | 'Projection' | 'MissingToolCall' | 'MissingToolResult' | 'MissingAnswer' | 'ChildToolResultMissing' | 'ChildTurnMissing' | 'ChildTurnTimeout' | 'ChildOutcome' | 'ChildAnswerMissing' | 'PaperOverview' | 'PaperCandidate' | 'MissingShellCall' | 'MissingCompileCall' | 'CompileResult' | 'MissingWorkspaceReview' | 'WorkspaceReview' | 'Proposal' | 'Application' | 'Undo' | 'NoteReview' | 'ScopeIsolation';
export class AcceptanceError extends Error {constructor(readonly kind: AcceptanceKind) {super(kind);}}
export function check(condition: unknown, kind: AcceptanceKind): asserts condition {if (!condition) throw new AcceptanceError(kind);}
export async function step<T>(kind: AcceptanceKind, operation: Promise<T>): Promise<T> {try {return await operation;} catch {throw new AcceptanceError(kind);}}
export function sha256Hex(bytes: Uint8Array | string): string {return createHash('sha256').update(bytes).digest('hex');}
export const selection: ModelSelection = {provider_id: 'openai', model_id: 'gpt-5.6-terra', reasoning_effort: null, service_tier: null};
export const writingSelection = toAgentModelSelection(selection);
export async function seedWritingManuscript(store: AppStore): Promise<readonly [string, string, string, string, string]> {
  const conversation = randomUUID(), manuscript = randomUUID(), verificationCode = randomUUID().replaceAll('-', ''), source = join(store.manuscriptDirectory(), manuscript, 'source');
  await mkdir(source, {recursive: true}); const text = `Frozen manuscript business source\nverification code: ${verificationCode}`; await writeFile(join(source, 'main.tex'), text); const hash = sha256Hex(text);
  await using db = await store.connection(); await createConversation(db.raw, ConversationId.fromUuid(conversation), 'Writing');
  await db.raw.run("insert into research_projects(id,title,summary,created_at) values (?1,'smoke','','now')", [conversation]);
  await db.raw.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,?2,'smoke','main.tex','now','now')", [manuscript, conversation]);
  await db.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)", [conversation, manuscript]);
  await db.raw.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'main.tex','tex',?2,?3,'now')", [manuscript, BigInt((await stat(join(source, 'main.tex'))).size), hash]);
  await db.raw.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('openai',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url='',timeout_ms=60000");
  await db.raw.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('use_case','writing_agent','text','openai','gpt-5.6-terra','now') on conflict(route_kind,route_id) do update set provider_id='openai',model_id='gpt-5.6-terra'");
  return [conversation, manuscript, `writing:${sha256Hex(`${manuscript}/main.tex`)}`, hash, verificationCode];
}
