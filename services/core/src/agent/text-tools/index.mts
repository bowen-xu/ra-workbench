import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original single text-tool owner, over approved execution files and note authoring views.
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { ToolExecutor, RunError, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';
import { ContextTextSerde, type SubmissionRecord, type ContextText } from '@research-assistant/agent-core/submission';
import * as textPatch from '@research-assistant/agent-core/text-patch';
import * as address from '@research-assistant/agent-core/text-patch/address';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { TextSnapshot } from '@research-assistant/agent-core/text-patch/backend';
import { AgentCancellation } from '../cancellation.mts';
import * as workspaceResources from '../workspace-resources.mts';
import * as textView from '../../notes/text-view/index.mts';
import * as deliveryTool from '../workspace-delivery-tool.mts';
import * as addresses from './addresses.mts';
import * as note from './note.mts';
import * as pluginText from './plugin-text-backend.mts';
import * as journal from './journal.mts';
import * as patchDiagnostic from './patch-diagnostic.mts';
import * as backends from './backends.mts';
import * as apply from './apply.mts';
import * as delivery from './delivery.mts';
import type { FileWorkspaceHandle } from './file-workspace.mts';
import type { InventoryAnswers } from '../context-session/inventory-questions.mts';
import type { LabelAnswers } from '../context-session/label-questions.mts';
import type { OwnershipAnswers } from '../context-session/ownership-questions.mts';
import { extractNoteAddressIds, observeBlockPages } from '../context-session/note-target-questions.mts';

export type { FileWorkspaceHandle } from './file-workspace.mts';
import { field, object, jsonText, errorText } from './json.mts';
import { TEXT_SQL } from './original-sql.mts';
import { isTmpSourceUrl, readTmpImage } from '../tmp-files.mts';

export * as decisions from './decisions.mts';
export * as editorBarrier from './editor-barrier.mts';
export * as noteReview from './note-review/index.mts';
export { registration, registrationWithWorkspace } from './registration.mts';
export const READ = 'research_read_file', PATCH = 'research_apply_patch';

export interface Read {
  path: string;
  startChar: bigint;
  maxChars: bigint;
  view: string | null;
}
const ReadSerde = defineSerde<Read>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    startChar: { shape: { kind: 'usize' }, default: 0n },
    maxChars: { shape: { kind: 'usize' }, default: 4000n },
    view: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
const PatchSerde = defineSerde<{
  patch: string;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { patch: { shape: { kind: 'string' } } },
});

function decode<T>(serde: {
  decode(bytes: Uint8Array): T;
}, value: JsonValue, message: string) {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error();
    }
    return serde.decode(encodeJsonValue(value));
  } catch {
    throw new RunError('ToolArguments', message);
  }
}

export class TextTools extends ToolExecutor {
  deliveryAttempted = false;
  deliverySealed = false;
  deliveryLease: string | null = null;
  readonly cancellation = new AgentCancellation();
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly previous: ToolExecutor, readonly previousNames: Set<string>, readonly previousQualifiedNames: Map<string, Set<string>>, readonly fileWorkspace: FileWorkspaceHandle = null) {
    super();
  }
  qualifiedPrevious(namespace: string, name: string) {
    return this.previousQualifiedNames.get(namespace)?.has(name) === true && this.previous.resolveQualifiedName(namespace, name) === ToolNameResolution.Registered;
  }
  async version(): Promise<bigint | null> {
    try {
      const db = await this.store.connection();
      try {
        const row = await db.raw.get(TEXT_SQL['mod.rs:version'][0]);
        if (!row)
          return null;
        if (!Boolean(Object.values(row)[0]))
          return 1n;
        const version = await db.raw.get(TEXT_SQL['mod.rs:version'][1], [this.record.conversation_id, this.record.request_id]);
        return version ? BigInt(Object.values(version)[0] as bigint) : null;
      } finally {
        await db.close();
      }
    } catch {
      return null;
    }
  }
  async definitions(): Promise<ToolDefinition[]> {
    const noteSyntax = this.record.input.context.some(source => source.kind === 'note') ? textView.INSTRUCTIONS : '';
    const definitions: ToolDefinition[] = [
      {
        namespace: null,
        name: READ,
        description: `Read a registered source://<id-path> address returned by source discovery, resource references, or ephemeral tool previews under source://tmp/<file>. Reuse existing sourceUrl values; do not invent a mount or append .md to notes. name is the original resource title/filename, not identity. Offsets count Unicode characters; follow nextChar. Read before editing. Notes read current proposals by default; view=saved reads the saved baseline. ${noteSyntax}`,
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            startChar: { type: 'integer', minimum: 0n },
            maxChars: {
              type: 'integer',
              minimum: 1n,
              maximum: 8000n,
            },
            view: { enum: ['saved', 'candidate'] },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: PATCH,
        description: 'Apply Codex text patch syntax: *** Begin Patch, Add File/Update File/Delete File, optional Move to, @@ context, - old/+ new/space context, *** End Patch. Reuse registered source://<id-path> addresses from read/discovery, with original titles/filenames and no artificial .md suffix. For notes, Add File addresses the authorized parent note and creates a child with title frontmatter; the tool returns its allocated source address. Move to addresses the existing parent note source://notes/<parent-id>, or source://notes/ to move to root; the moved note keeps its source://notes/<page-id> identity. Exact UNIQUE matching only; add context on ambiguity. Syntax failure changes nothing. Mixed targets may partially succeed: inspect every result. applied means the target changed: an authorized file copy, or a note saved with its review baseline. Pending note Diff remains until user Keep/Undo; saving never implies Keep. Historical proposed results retain their deferred-save contract. Built-in source://agents/prompts/... and source://agents/skills/... documents are read-only until the user approves this exact Update in the composer panel; never create/delete/move them or treat a mention as permission. Their saved content is active immediately; Keep is review only. Retry the original request identity after unknown outcomes, never blindly replay writes.',
        parameters: {
          type: 'object',
          properties: { patch: { type: 'string', maxLength: BigInt(textPatch.MAX_PATCH_BYTES) } },
          required: ['patch'],
          additionalProperties: false,
        },
      },
    ];
    try {
      await this.fileBackend().receipt();
      definitions.push({
        namespace: null,
        name: deliveryTool.NAME,
        description: "Deliver the frozen execution-copy changes through the workspace's file owner. Called automatically before natural completion when files changed. Inspect the result before claiming files were saved. A failure or unknown result may include partial writes; never replay patches or delivery. After confirmed delivery, further edits use a fresh execution copy of the current files.",
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      });
    } catch { }
    return definitions;
  }
  async read(args: Read): Promise<JsonValue> {
    if (args.maxChars < 1n || args.maxChars > 8000n || args.view !== null && !['saved', 'candidate'].includes(args.view)) {
      throw new Error('invalid read window or view');
    }
    if (isTmpSourceUrl(args.path)) {
      const loaded = await readTmpImage(this.store.agentTmpDirectory(), args.path);
      if (loaded === null) {
        throw new Error('找不到文件对象');
      }
      return {
        path: loaded.path,
        kind: 'ephemeral_image',
        mediaType: loaded.mediaType,
        byteSize: BigInt(loaded.byteSize),
        status: 'loaded_for_visual_inspection',
      };
    }
    args = {
      ...args,
      path: args.path.startsWith('source://') ? address.format(address.parse(args.path)) : args.path,
    };
    const scope = this.isNotePath(args.path) ? await workspaceResources.nativeScopeForContext(this.store, this.record) : null;
    let targets: Set<string> | null = null;
    if (this.isNotePath(args.path)) {
      if (args.view === 'saved' && args.path.startsWith('source://')) {
        const blockPages = await observeBlockPages(this.store, extractNoteAddressIds([args.path]));
        const db = await this.store.connection();
        try {
          const target = await addresses.resolveSaved(db.raw, this.record, args.path, undefined, blockPages);
          if (target.kind !== 'Note')
            throw new Error('source is not a saved note');
          targets = new Set([target.page]);
        } finally {
          await db.close();
        }
      } else {
        targets = await new note.NoteBackend(this.store, this.record, scope).editorTargets([args.path], false);
      }
    }
    const guard = targets === null ? null : await this.store.textEditors().acquirePages(targets);
    try {
      const snapshot = await (await this.backendWithScope(args.path, scope)).read(args.path, args.view === 'saved', true);
      const chars = [...snapshot.text];
      const start = Number(args.startChar);
      const total = chars.length;
      const text = chars.slice(start, start + Number(args.maxChars)).join('');
      if (args.startChar > BigInt(total)) {
        throw new Error('offset is outside the text; read from zero');
      }
      const end = start + [...text].length;
      const startLine = 1 + chars.slice(0, start).filter(c => c === '\n').length;
      const endLine = startLine + [...text].filter(c => c === '\n').length - Number(text.endsWith('\n'));
      const isNote = this.isNotePath(snapshot.path);
      const page = snapshot.path.split('/').at(-1) ?? '';
      const selection = this.record.input.context.some(source => {
        try {
          const anchor = source.anchor === null ? null : decodeJsonValue(Buffer.from(source.anchor));
          return field(anchor, 'pageId') === page && typeof field(anchor, 'blockId') === 'string';
        } catch {
          return false;
        }
      });
      const result: Record<string, JsonValue> = {
        path: snapshot.path,
        name: snapshot.name,
        version: snapshot.version,
        textViewVersion: isNote ? BigInt(textView.version()) : null,
        textFileScope: isNote ? (selection ? 'selection' : 'full') : null,
        text,
        startChar: args.startChar,
        nextChar: end < total ? BigInt(end) : null,
        view: args.view ?? 'candidate',
      };
      if (text !== '') {
        result.startLine = BigInt(startLine);
        result.endLine = BigInt(endLine);
      }
      await pluginText.readPluginTextMetadata(this.store, this.record, args.path, args.view === 'saved', result);
      return result;
    } finally {
      if (guard)
        await guard[Symbol.asyncDispose]();
    }
  }
  isNotePath(path: string) {
    return addresses.isNote(path);
  }
  override childCreationIntent(call: ToolCall) {
    if (call.namespace !== null) {
      return this.qualifiedPrevious(call.namespace, call.name) ? this.previous.childCreationIntent(call) : null;
    }
    return call.name !== deliveryTool.NAME && call.name !== READ && (call.name !== PATCH || field(call.arguments, 'patch') === undefined) ? this.previous.childCreationIntent(call) : null;
  }
  override resolveName(name: string) {
    return [READ, PATCH, deliveryTool.NAME].includes(name) ? ToolNameResolution.Registered : this.previousNames.has(name) ? this.previous.resolveName(name) : ToolNameResolution.NotFound;
  }
  override resolveQualifiedName(namespace: string | null, name: string) {
    return namespace === null ? this.resolveName(name) : this.qualifiedPrevious(namespace, name) ? ToolNameResolution.Registered : ToolNameResolution.NotFound;
  }
  override async cancelPending(call: ToolCall) {
    if (call.namespace !== null) {
      if (!this.qualifiedPrevious(call.namespace, call.name)) {
        throw new RunError('ToolNotFound');
      }
      return this.previous.cancelPending(call);
    }
    this.cancellation.cancel();
    if (this.previousNames.has(call.name))
      await this.previous.cancelPending(call);
  }
  override supportsParallel(call: ToolCall) {
    if (call.namespace !== null) {
      return this.qualifiedPrevious(call.namespace, call.name) && this.previous.supportsParallel(call);
    }
    return !([READ, PATCH].includes(call.name) || ['research_read_source', 'research_search_sources'].includes(call.name) && this.record.input.context.some(source => source.kind === 'note')) && call.name !== deliveryTool.NAME && this.previousNames.has(call.name) && this.previous.supportsParallel(call);
  }
  override cancellationSafeToDrop(call: ToolCall) {
    if (call.namespace !== null) {
      return this.qualifiedPrevious(call.namespace, call.name) && this.previous.cancellationSafeToDrop(call);
    }
    return !([READ, PATCH].includes(call.name) || ['research_read_source', 'research_search_sources'].includes(call.name) && this.record.input.context.some(source => source.kind === 'note')) && call.name !== deliveryTool.NAME && this.previousNames.has(call.name) && this.previous.cancellationSafeToDrop(call);
  }
  override finalizationCall() {
    return this.deliveryCall();
  }
  override releaseForFinalization() {
    return this.previous.releaseForFinalization();
  }
  override async resultCommitted(call: ToolCall) {
    if (call.namespace !== null) {
      if (!this.qualifiedPrevious(call.namespace, call.name)) {
        throw new RunError('ToolNotFound');
      }
      return this.previous.resultCommitted(call);
    }
    if (call.name === deliveryTool.NAME)
      return this.deliveryResultCommitted(call);
    if (call.name !== READ && (call.name !== PATCH || field(call.arguments, 'patch') === undefined)) {
      await this.previous.resultCommitted(call);
    }
  }
  override requiresResultReceipt(call: ToolCall) {
    if (call.namespace !== null) {
      return !this.qualifiedPrevious(call.namespace, call.name) || this.previous.requiresResultReceipt(call);
    }
    return call.name !== deliveryTool.NAME && call.name !== READ && (call.name !== PATCH || field(call.arguments, 'patch') === undefined) ? this.previous.requiresResultReceipt(call) : true;
  }
  async validate(call: ToolCall) {
    if (call.namespace !== null) {
      if (!this.qualifiedPrevious(call.namespace, call.name)) {
        throw new RunError('ToolNotFound');
      }
      return this.previous.validate(call);
    }
    if ([READ, PATCH].includes(call.name) && (call.callId === '' || Buffer.byteLength(call.callId) > 512)) {
      throw new RunError('ToolArguments', 'invalid text tool call identity');
    }
    if (call.name === deliveryTool.NAME) {
      if (call.arguments === null || Array.isArray(call.arguments) || typeof call.arguments !== 'object' || Object.keys(call.arguments).length !== 0) {
        throw new RunError('ToolArguments', 'delivery takes no arguments');
      }
    } else if (call.name === READ) {
      if (await this.version() !== 2n)
        throw new RunError('ToolRejected');
      decode(ReadSerde, call.arguments, 'provide path and optional read window/view');
    } else if (call.name === PATCH && field(call.arguments, 'patch') !== undefined) {
      if (await this.version() !== 2n) {
        throw new RunError('ToolArguments', 'this restored turn requires the version-one patch contract');
      }
      const args = decode(PatchSerde, call.arguments, 'provide only patch text');
      try {
        textPatch.parse(args.patch);
      } catch (cause) {
        throw new RunError('ToolArguments', errorText(cause));
      }
    } else if (call.name === PATCH) {
      if (await this.version() === 1n && this.previousNames.has(PATCH)) {
        return this.previous.validate(call);
      }
      throw new RunError('ToolArguments', 'new calls require {patch: string}');
    } else if (this.previousNames.has(call.name)) {
      return this.previous.validate(call);
    } else {
      throw new RunError('ToolRejected');
    }
  }
  async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    if (call.namespace !== null) {
      if (!this.qualifiedPrevious(call.namespace, call.name)) {
        throw new RunError('ToolNotFound');
      }
      return this.previous.authorizeAndExecute(call, signal);
    }
    await this.validate(call);
    await this.ensureFileOwnerForCall(call);
    if (call.name === deliveryTool.NAME)
      return this.deliverFiles(call.callId);
    if (call.name === PATCH && field(call.arguments, 'patch') === undefined) {
      return this.fileBackend().legacy(call);
    }
    if (call.name !== READ && call.name !== PATCH) {
      const guard = await this.version() === 2n && ['research_read_source', 'research_search_sources'].includes(call.name) && this.record.input.context.some(source => source.kind === 'note') ? await this.store.textEditors().acquire(null) : null;
      try {
        let output = await this.previous.authorizeAndExecute(call, signal);
        if (await this.version() === 2n) {
          try {
            const value = publicOutput(decodeJsonValue(Buffer.from(output.content)));
            output = { ...output, content: jsonText(value) };
          } catch { }
        }
        return output;
      } finally {
        if (guard)
          await guard[Symbol.asyncDispose]();
      }
    }
    let result: JsonValue;
    try {
      if (call.name === READ) {
        result = await this.read(ReadSerde.decode(encodeJsonValue(call.arguments)));
      } else {
        result = await this.apply(call.callId, PatchSerde.decode(encodeJsonValue(call.arguments)).patch);
      }
    } catch (cause) {
      return { is_error: true, content: jsonText({ status: 'failed', message: errorText(cause) }) };
    }
    if (call.name === PATCH) {
      let targets;
      try {
        targets = pluginText.decodeTargets(field(result, 'targets') ?? null);
      } catch {
        throw new RunError('EventSink');
      }
      if (field(result, 'status') === 'unknown' || targets.some(target => target.status === 'unknown')) {
        throw patchDiagnostic.outcomeError(this.record, result, targets);
      }
    }
    return {
      is_error: ['failed', 'declined', 'unknown', 'partial'].includes(String(field(result, 'status'))),
      content: jsonText(result),
    };
  }
  ensureFileOwnerForCall(call: ToolCall) {
    return backends.ensureFileOwnerForCall(this, call);
  }
  fileBackend() {
    return backends.fileBackend(this);
  }
  backend(path: string) {
    return backends.backend(this, path);
  }
  backendWithScope(path: string, scope: workspaceResources.OwnedWorkspaceScope | null) {
    return backends.backendWithScope(this, path, scope);
  }
  apply(callId: string, patch: string) {
    return apply.apply(this, callId, patch);
  }
  deliveryCall() {
    return delivery.deliveryCall(this);
  }
  deliverFiles(callId: string) {
    return delivery.deliverFiles(this, callId);
  }
  deliveryResultCommitted(call: ToolCall) {
    return delivery.deliveryResultCommitted(this, call);
  }
}

export async function readNoteView(store: AppStore, record: SubmissionRecord, db: Connection, page: string, scope: workspaceResources.OwnedWorkspaceScope | null, inventories?: InventoryAnswers, labels?: LabelAnswers, ownership?: OwnershipAnswers): Promise<TextSnapshot> {
  const saved = await note.load(db, page);
  const path = note.canonical(saved);
  const snapshot = await new note.NoteBackend(store, record, scope, inventories, labels, ownership).snapshot(db, path, false);
  await journal.remember(db, record, snapshot);
  return snapshot;
}

export async function currentContract(db: Connection, record: SubmissionRecord) {
  try {
    const row = await db.get(TEXT_SQL['mod.rs:current_contract'][0], [record.conversation_id, record.request_id]);
    return row !== undefined && BigInt(Object.values(row)[0] as bigint) === 2n;
  } catch {
    return false;
  }
}

export function modelSource(source: ContextText): JsonValue {
  let value: JsonValue = null;
  try {
    value = decodeJsonValue(ContextTextSerde.encode(source));
  } catch { }
  return publicOutput(value);
}

export function publicOutput(value: JsonValue): JsonValue {
  if (isJsonObject(value)) {
    const owned = { ...value }, raw = owned.anchor;
    if (typeof raw === 'string') {
      try {
        const parsed = decodeJsonValue(Buffer.from(raw));
        if (typeof field(parsed, 'textViewVersion') === 'bigint' || typeof field(parsed, 'textViewVersion') === 'number') {
          const anchor = object(parsed);
          if (anchor === null)
            throw new TypeError('expected text-view anchor object');
          delete anchor.blockId;
          delete anchor.virtualPath;
          if (!Object.hasOwn(anchor, 'sourceUrl') && typeof anchor.pageId === 'string') {
            anchor.sourceUrl = address.object('notes', [anchor.pageId]);
          }
          owned.anchor = jsonText(anchor);
        }
      } catch { }
    }
    for (const [key, entry] of Object.entries(owned))
      owned[key] = publicOutput(entry);
    return owned;
  }
  return Array.isArray(value) ? value.map(publicOutput) : value;
}
