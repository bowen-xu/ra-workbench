/** Original proven preparation helpers and mixed.rs note/call bodies. */
import assert from 'node:assert/strict';
import {parse as parseUuid} from 'uuid';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {UserInputSerde} from '@research-assistant/agent-core/user-input';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {encodeJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {createPageWithPaperIn, saveDocumentIn} from '../../../../src/notes/index.mts';
import {prepare, type Response} from '../../../../src/agent/context-session/prepare-status.mts';
import type {PrepareRequest, Preview} from '../../../../src/agent/context-session/index.mts';
import {binding} from './fixture.mts';
import {ResourceSerde, id, type Connection, type Resource} from './fixture.mts';
export {binding, prepare};
export {writingTestFixture, writingTestRequest} from '../../runtime-plugins/writing-projects/writing-context-original-fixture.mts';
export const requiresWriting = {skip: !process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES};
export function request(conversation: string, manuscript: string): PrepareRequest {return {conversationId: conversation, requestId: id(), text: 'Read the synthetic manuscript and Core note', resources: [{kind: 'manuscript', resourceId: manuscript, newMemberAccess: 'readOnly', groupAccess: 'readOnly', parts: []}], userInput: [], retrieval: null, model: null, queue: null};}
export function result(response: Response): Preview {if (response.status.type !== 'committed') assert.fail('expected exact committed preparation'); return response.status.result;}
export function wireError(error: {toWire(): unknown}): JsonValue {return decodeJsonValue(encodeJsonValue(error.toWire() as JsonValue));}
/** Original serde_json::to_value; DTO and exact generic JSON producer stay unique. */
export function value(value: unknown): JsonValue {return decodeJsonValue(encodeJsonValue(value as JsonValue));}
const inputs = defineSerde<readonly UserInput[]>({kind: 'array', item: {kind: 'ref', resolve: () => UserInputSerde.shape}});
export function fileMention(text: string, resource: Resource): UserInput[] {return [...inputs.decode(encodeJsonValue([{type: 'text', text, textElements: []}, {type: 'mention', name: 'main.tex', target: {kind: 'file', sourceId: 'context:' + Buffer.from(ResourceSerde.encode(resource)).toString(), resourceId: resource.resourceId}}]))];}
export async function note(db: Connection): Promise<string> {
  await db.exec('BEGIN DEFERRED'); const page = await createPageWithPaperIn(db, {title: 'Core source note', parentPageId: null, parentBlockPosition: null}, null, null);
  await saveDocumentIn(db, {document: {schemaVersion: 1n, pageId: page, title: null, blocks: [{id: id(), type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'Frozen Core note', styles: []}]}, children: []}]}, expectedRevision: 0n, saveReason: 'manual'}); await db.exec('COMMIT'); parseUuid(page); return page;
}
export function call(name: string, id: string, arguments_: JsonValue): ToolCall {return {namespace: null, rawArgumentsJson: null, callId: id, name, arguments: arguments_};}
export async function failure(pending: Promise<unknown>): Promise<{toWire(): unknown}> {try {await pending;} catch (cause) {assert.ok(hasWire(cause)); return cause;} return assert.fail('expected original preparation failure');}

function hasWire(value:unknown):value is {toWire():unknown} {return value!==null&&typeof value==='object'&&'toWire'in value&&typeof value.toWire==='function';}
