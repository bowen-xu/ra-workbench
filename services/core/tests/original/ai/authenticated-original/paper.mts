/** Complete original structured-overview and frozen-paper/vision/child helpers. */
import {randomUUID} from 'node:crypto';
import {access, mkdir, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {createConversation} from '../../../../src/agent/repository.mts';
import * as readingSubmission from '../../../../src/agent/reading-submission.mts';
import * as readingStart from '../../../../src/agent/reading-start.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {runDoclingPaperOverview} from '../../../../src/ai/paper-overview-docling.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {submissionContextFromPreview} from '../../../../src/ai/paper-context/agent-preview.mts';
import type {PaperAiReadingContextItem, PaperAiReadingImageRequest} from '../../../../src/ai/paper-reading-contracts.mts';
import type {StoredImageAsset} from '../../../../src/ai/reading-contracts.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {seedSnapshot, expectedPreview} from './literature-context-fixture.mts';
import {rowValues, scalar} from '../repository-original/fixture.mts';
import {json, object} from '../provider-original/fixture.mts';
import {check, step, sha256Hex, selection, AcceptanceError} from './agent-fixture.mts';
async function absent(path: string) {try {await access(path); return false;} catch {return true;}}
export async function runRealStructuredPaperOverview(bridge: CodexAppServerManager, work: string): Promise<void> {
  const persisted = process.env.RESEARCH_AGENT_NATIVE_REVIEW_FIXTURE_DIRECTORY;
  if (persisted !== undefined) {check(isAbsolute(persisted) && await absent(join(persisted, 'research-assistant.sqlite3')), 'Setup'); await step('Setup', mkdir(persisted, {recursive: true}));}
  const db = await step('Setup', sqlite3.open(persisted === undefined ? ':memory:' : join(persisted, 'research-assistant.sqlite3'))); await step('Setup', migrate(db));
  const store = await AppStore.forTest(db, persisted === undefined ? join(work, 'paper-overview-objects') : join(persisted, 'objects')); await step('Setup', mkdir(store.contentDirectory(), {recursive: true}));
  const paper = `overview-paper-${randomUUID()}`, attachment = `overview-attachment-${randomUUID()}`, parse = `overview-parse-${randomUUID()}`, contentHash = 'd'.repeat(64), code = randomUUID().replaceAll('-', '');
  const docling = {pages: {'1': {page_no: 1n, size: {width: 600.0, height: 800.0}}}, texts: [{self_ref: '#/texts/0', label: 'paragraph',
    text: `This paper asks whether durable research goals can survive changing conditions. It proposes a longitudinal comparison and reports verification code ${code}. The main limitation is that the evidence comes from one synthetic observation.`,
    prov: [{page_no: 1n, bbox: {l: 40.0, t: 60.0, r: 560.0, b: 180.0, coord_origin: 'TOPLEFT'}, charspan: [0n, 220n]}]}]};
  {await using guard = await store.connection(); const connection = guard.raw;
    await step('Setup', connection.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Structured overview smoke','now','now')", [paper]));
    await step('Setup', connection.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/pdf',1,'now')", [contentHash, `${paper}.pdf`]));
    await step('Setup', connection.run("insert into attachments(id,item_id,content_sha256,display_name,attachment_kind,created_at) values(?1,?2,?3,'structured.pdf','pdf','now')", [attachment, paper, contentHash]));
    await step('Setup', connection.run("insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values(?1,?2,?3,?4,'fixture','success','success',?5,'{}','now','now')", [parse, paper, attachment, contentHash, json(docling)]));
    await step('Setup', connection.run("insert into full_text_index_jobs(attachment_id,state,page_count,updated_at) values(?1,'completed',1,'index-v1')", [attachment]));
    await step('Setup', connection.run("insert into attachment_page_texts(attachment_id,page_index,page_text,indexed_at) values(?1,0,?2,'index-v1')", [attachment, `Indexed page for verification code ${code}`]));
    await step('Setup', connection.run("insert into paper_reading_profile_selections(paper_id,profile_refs_json,revision,created_at,updated_at) values(?1,'[{\"profileId\":\"generic_overview\",\"profileVersion\":1}]',1,'now','now')", [paper]));
    await step('Setup', connection.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values('openai',1,'',120000,'now') on conflict(provider_id) do update set enabled=1,base_url='',timeout_ms=120000"));
  }
  const credentials = JsonCredentialStore.fromPath(join(work, 'credentials.json')), sessions = await step('Setup', AgentSessionService.fromAppStore(store)), models = AgentModelResolver.fromAppStore(store, credentials).withChatgpt(new AgentChatGptAuthentication(bridge));
  const run = await step('PaperOverview', runDoclingPaperOverview(store, credentials, models, {paperId: paper, attachmentIds: [attachment], contextSnapshotId: null, overviewProfileSelectionRevision: 1n,
    paperTemplateRef: null, modelSelection: {providerId: 'openai', modelId: 'gpt-5.6-terra', reasoningEffort: null}, imageAssets: [], sharedConversationId: null, sharedRequestId: null}, new CancellationSignal(), sessions));
  check(run.status === 'needs_review' && run.providerId === 'openai', 'PaperOverview'); await using guard = await store.connection();
  const [kind, state, payload] = await step('PaperCandidate', rowValues(guard.raw, 'select candidate_kind,review_state,(select payload_json from ai_candidate_revisions where candidate_id=ai_candidates.id and revision=ai_candidates.current_revision) from ai_candidates where run_id=?1', [run.id]));
  check(kind === 'paper_overview_unit_v1' && state === 'unreviewed' && typeof payload === 'string' && payload.includes('research_question') && payload.includes('P1-T1'), 'PaperCandidate');
  check(await step('PaperCandidate', scalar(guard.raw, "select count(*) from ai_evidence_items item join ai_evidence_bundles bundle on bundle.id=item.bundle_id where bundle.run_id=?1 and item.citation_key='P1-T1'", [run.id])) === 1n, 'PaperCandidate');
}
export async function runRealPaperReadingAgent(bridge: CodexAppServerManager, work: string, withImage: boolean, continueConversation: boolean, reopenBetweenTurns: boolean, includeChild: boolean): Promise<void> {
  const databasePath = join(work, 'agent.sqlite'), objectsPath = join(work, 'objects'), db = await step('Setup', sqlite3.open(databasePath)); await step('Setup', migrate(db));
  let store = await AppStore.forTest(db, objectsPath); const selected = process.env.RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE; check(selected, 'Setup');
  const catalog = new RuntimePluginCatalog(dirname(selected)), selectedKey = store.nativeNoteTrace()?.packageKey; check(selectedKey, 'Setup'); const package_ = (await step('Setup', catalog.discover())).packages.find(value => value.packageKey === selectedKey); check(package_, 'Setup');
  await step('Setup', mkdir(store.contentDirectory(), {recursive: true})); let service = await step('Setup', AgentSessionService.fromAppStore(store));
  const conversationId = randomUUID(), paperId = `smoke-paper-${randomUUID()}`, attachmentId = `smoke-attachment-${randomUUID()}`, pdfHash = 'b'.repeat(64);
  const imageBytes = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0x0d,0x49,0x48,0x44,0x52,0,0,0,1,0,0,0,1,8,4,0,0,0,0xb5,0x1c,0x0c,2,0,0,0,0x0b,0x49,0x44,0x41,0x54,0x78,0xda,0x63,0x64,0xf8,0x0f,0,1,5,1,1,0x27,0x18,0xe3,0x66,0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82]);
  const imageHash = sha256Hex(imageBytes), parseRunId = `smoke-parse-${randomUUID()}`, text = `Frozen paper verification code: ${randomUUID().replaceAll('-', '')}`;
  const snapshot = await (async () => {await using guard = await store.connection(); const connection = guard.raw;
    await step('Setup', connection.run("insert into bibliographic_items(id,item_type,created_at,updated_at) values(?1,'document','now','now')", [paperId]));
    await step('Setup', connection.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/pdf',1,'now')", [pdfHash, `${paperId}.pdf`]));
    if (withImage) {const relative = `ai-reading-images/${imageHash.slice(0,2)}/${imageHash.slice(2,4)}/${imageHash}.png`, path = join(store.contentDirectory(), relative); await step('Setup', mkdir(dirname(path), {recursive: true})); await step('Setup', writeFile(path, imageBytes));
      await step('Setup', connection.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'image/png',?3,'now')", [imageHash, relative, BigInt(imageBytes.length)]));}
    await step('Setup', connection.run("insert into attachments(id,item_id,content_sha256,display_name,created_at) values(?1,?2,?3,'smoke.pdf','now')", [attachmentId, paperId, pdfHash]));
    await step('Setup', connection.run("insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values(?1,?2,?3,?4,'http://127.0.0.1:1','success','success','{}','{}','now','now')", [parseRunId, paperId, attachmentId, pdfHash]));
    const contextItems: PaperAiReadingContextItem[] = [{id: 'P1-T1', paperId, attachmentId, contentSha256: pdfHash, parseRunId, rawRef: '#/text/0', kind: 'text', label: 'verification', pageIndex: 0, regions: [], charspan: [0, [...text].length], sourceTextHash: sha256Hex(text), text, tableJson: null}];
    const imageRequests: PaperAiReadingImageRequest[] = [], imageAssets = new Map<string, StoredImageAsset>();
    if (withImage) {contextItems.push({id: 'P1-F1', paperId, attachmentId, contentSha256: pdfHash, parseRunId, rawRef: '#/picture/0', kind: 'picture', label: 'synthetic figure', pageIndex: 0, regions: [{pageIndex: 0, rect: {x: 0.1, y: 0.1, width: 0.8, height: 0.8}}], charspan: null, sourceTextHash: null, text: null, tableJson: null});
      imageRequests.push({contextItemId: 'P1-F1', attachmentId, pageIndex: 0, regions: [], label: 'synthetic figure'}); imageAssets.set('P1-F1', {contextItemId: 'P1-F1', contentSha256: imageHash, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='});}
    const frozen = await seedSnapshot(catalog, package_, connection, paperId, {session: null, attachmentStatuses: [{attachmentId, displayName: 'smoke.pdf', contentSha256: pdfHash, parseRunId, parseStatus: 'available'}], contextItems, imageRequests, textItemCount: 1n, tableItemCount: 0n, pictureItemCount: withImage ? 1n : 0n, model: null}, new Map([...imageAssets].map(([id, asset]) => [id, asset.contentSha256])));
    await step('Setup', createConversation(connection, ConversationId.fromUuid(conversationId), 'Paper reading smoke')); await step('Setup', connection.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper',?2)", [conversationId, paperId])); return frozen;
  })();
  let models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const sourceId = await (async () => {await using guard = await store.connection(); const preview = await expectedPreview(catalog, package_, guard.raw, {paperId, snapshotId: snapshot.id, expectedContextHash: snapshot.contextHash}), context = submissionContextFromPreview(preview); check(context[0], 'Setup'); return context[0].sourceId;})();
  const request = (message: string) => ({userInput: [], conversationId, requestId: randomUUID(), paperId, paperContextSnapshotId: snapshot.id, expectedContextHash: snapshot.contextHash, retrieval: null, text: message, model: selection, sessionConfig: null, turnConfig: null});
  const record = await step('Setup', readingSubmission.prepare(store, models, request(`Call research_read_source exactly once for sourceId ${sourceId}. Then reply with only the verification code from that source.`)));
  const admission = await step('Admission', readingStart.start(store, models, service, {conversationId, requestId: record.request_id, paperId, paperContextSnapshotId: snapshot.id, contextSnapshotId: record.context_snapshot_id, model: record.input.model, mode: 'chatGptDefault'}));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task'); const projection = await step('Projection', service.open(ConversationId.fromUuid(conversationId))), turn = projection.turn(record.turn_id); check(turn?.outcome === 'completed', 'Projection');
  const items = [...turn.items.values()]; check(items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_read_source'), 'MissingToolCall'); check(items.some(item => item.kind.type === 'toolResult' && item.kind.isError === false && item.text.includes(text)), 'MissingToolResult');
  const firstAnswer = items.find(item => item.kind.type === 'assistantMessage' && item.text.trim() !== '')?.text.trim(); check(firstAnswer, 'MissingAnswer');
  if (reopenBetweenTurns) {await service.shutdown(); await store.sharedAgentConnection().close(); store = await AppStore.forTest(await step('Setup', sqlite3.open(databasePath)), objectsPath); service = await step('Setup', AgentSessionService.fromAppStore(store)); models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));}
  if (continueConversation) {
    const second = await step('Setup', readingSubmission.prepare(store, models, request('Answer with only the exact verification code you returned in the previous turn. Do not call any tools.')));
    const accepted = await step('Admission', readingStart.start(store, models, service, {conversationId, requestId: second.request_id, paperId, paperContextSnapshotId: snapshot.id, contextSnapshotId: second.context_snapshot_id, model: second.input.model, mode: 'chatGptDefault'}));
    check(accepted.kind === 'Started', 'Admission'); check(await accepted.owned.task.wait() === 'Completed', 'Task'); const secondTurn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(second.turn_id);
    check(secondTurn?.outcome === 'completed' && [...secondTurn.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.trim().includes(firstAnswer)), 'MissingAnswer');
  }
  if (includeChild) {
    const parent = await step('Setup', readingSubmission.prepare(store, models, request('Call research_spawn_subtask exactly once with the prompt `Reply with only CHILD_OK.`. After the child task is started, reply with only CHILD_STARTED.')));
    const accepted = await step('Admission', readingStart.start(store, models, service, {conversationId, requestId: parent.request_id, paperId, paperContextSnapshotId: snapshot.id, contextSnapshotId: parent.context_snapshot_id, model: parent.input.model, mode: 'chatGptDefault'})); check(accepted.kind === 'Started', 'Admission');
    if (await accepted.owned.task.wait() !== 'Completed') {try {const failed = (await service.open(ConversationId.fromUuid(conversationId))).turn(parent.turn_id); if (failed) console.error('paper child parent terminal', failed.outcome, [...failed.items.values()].map(item => item.kind));} catch {} throw new AcceptanceError('Task');}
    const parentTurn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(parent.turn_id); check(parentTurn, 'ChildTurnMissing'); let childResponse: ReturnType<typeof object> | null = null;
    for (const item of parentTurn.items.values()) if (item.kind.type === 'toolResult' && item.kind.isError === false) {try {childResponse = object(decodeJsonValue(Buffer.from(item.text))); break;} catch {}}
    check(typeof childResponse?.childConversationId === 'string', 'ChildToolResultMissing'); const childId = normalizeUuid(childResponse.childConversationId); check(typeof childResponse.turnId === 'string', 'ChildTurnMissing'); const childTurnId = normalizeUuid(childResponse.turnId);
    let child: ReturnType<typeof projection.turn> | null = null; for (let i = 0; i < 120; i++) {const value = (await step('Projection', service.open(ConversationId.fromUuid(childId)))).turn(childTurnId); if (value && value.outcome !== null) {child = value; break;} await sleep(500);}
    check(child, 'ChildTurnTimeout'); if (child.outcome !== 'completed') {console.error('paper child terminal outcome:', child.outcome, [...child.items.values()].map(item => item.kind)); throw new AcceptanceError('ChildOutcome');}
    check([...child.items.values()].some(item => item.kind.type === 'assistantMessage' && item.text.includes('CHILD_OK')), 'ChildAnswerMissing');
  }
}
