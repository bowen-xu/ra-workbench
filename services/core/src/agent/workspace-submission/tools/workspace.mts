// Original read-only approved-copy review; no model path grants and no publication authority.
import { randomUUID } from 'node:crypto';
import { ToolExecutor, RunError, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { FileVersionSerde, validatePath, type FileChange, type FileVersion } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../../storage/index.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import type { ChangeContent, ReviewContent } from '../../workspace.mts';
import { WorkspaceSubmissionService, WorkspaceSubmissionError, type WorkspaceSubmissionReceipt } from '../../workspace-submission.mts';
import * as permissions from '../../context-session/permissions.mts';
import * as groupScope from '../../context-session/group-scope.mts';
import { observeDirectoryMemberOwners } from '../../context-session/ownership-questions.mts';
import * as workspaceResources from '../../workspace-resources.mts';
import type { Resource } from '../../context-session/sources.mts';
import { decodeObject } from '../../tool-arguments.mts';
import { NAME as DELIVERY_NAME } from '../../workspace-delivery-tool.mts';
import { jsonText, sameJson } from '../../text-tools/json.mts';
import { versionEqual } from '../workspace/disk-mutation.mts';
import type { Host } from './shell.mts';
import { confirmSubmissionWorkspace } from '../../workspace-scope.mts';
import { requiredResourceOf } from '../scope.mts';

export const REVIEW_CHANGES = 'research_review_workspace_changes';
export const READ_CHANGE = 'research_read_workspace_change';

interface ReadRequest {
  path: string;
  before: FileVersion | null;
  after: FileVersion | null;
}
const ReadSerde = defineSerde<ReadRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    before: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => FileVersionSerde.shape } } },
    after: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => FileVersionSerde.shape } } },
  },
});

export class WorkspaceTools extends ToolExecutor {
  shellHost: Host | null = null;
  private constructor(readonly store: AppStore, readonly receipt: WorkspaceSubmissionReceipt, readonly contextSnapshotId: string, readonly readEnabled: boolean, readonly selectedPaths: Set<string> | null, readonly scope: Resource | null) {
    super();
  }
  static async new(store: AppStore, record: SubmissionRecord) {
    const workspaceResource = requiredResourceOf(record);
    let readEnabled = false;
    try {
      const scope = await confirmSubmissionWorkspace({ store }, record);
      const db = await store.connection();
      try {
        const saved = await executionWorkspaces.read(db.raw, record.conversation_id, record.request_id, scope);
        if (saved !== null) {
          const [binding, manifest] = saved;
          if (binding.turn_id === record.turn_id && binding.context_snapshot_id === record.context_snapshot_id && binding.resource_id === workspaceResource) {
            await executionWorkspaces.authorize(db.raw, binding, manifest, scope);
            readEnabled = true;
          }
        }
      } finally {
        await db.close();
      }
    } catch { }
    return new WorkspaceTools(store, {
      conversation_id: record.conversation_id,
      request_id: record.request_id,
      resource_id: workspaceResource,
    }, record.context_snapshot_id, readEnabled, permissions.selectedWorkspacePaths(record), permissions.workspaceScope(record));
  }
  withShellHost(host: Host) {
    this.shellHost = host;
    return this;
  }
  override async finalizationCall() {
    if (this.shellHost !== null && this.shellHost.requiresFinalization() && await this.shellHost.hasChangesForFinalization()) {
      return {
        namespace: null,
        rawArgumentsJson: null,
        callId: randomUUID(),
        name: DELIVERY_NAME,
        arguments: {},
      };
    }
    return null;
  }
  override async releaseForFinalization() {
    return this.shellHost !== null ? this.shellHost.releaseForFinalization() : false;
  }
  hookWorkspace() {
    return this.shellHost;
  }
  fileWorkspace() {
    return this.shellHost;
  }
  async currentReview() {
    if (this.shellHost !== null) {
      const review = await this.shellHost.review();
      if (review !== null)
        return review;
    }
    try {
      return await WorkspaceSubmissionService.fromAppStore(this.store).reviewWorkspace(this.receipt, this.contextSnapshotId);
    } catch {
      throw new RunError('ToolRejected');
    }
  }
  definitions(): ToolDefinition[] {
    const definitions = [
      {
        namespace: null,
        name: REVIEW_CHANGES,
        description: 'List changes in the approved writing copy after processes stop. Read-only; use before describing edits.',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: READ_CHANGE,
        description: 'Read bounded content for one exact reviewed change. Binary or oversized sides return only a kind.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              minLength: 1n,
              maxLength: 4096n,
            },
            before: { type: 'object' },
            after: { type: 'object' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    ];
    if (!this.readEnabled)
      definitions.pop();
    return definitions;
  }
  static parse(call: ToolCall) {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== REVIEW_CHANGES) {
      throw new RunError('ToolRejected');
    }
    if (!sameJson(call.arguments, {})) {
      throw new RunError('ToolArguments', 'Review changes takes an empty object and no other arguments.');
    }
  }
  static parseRead(call: ToolCall) {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== READ_CHANGE) {
      throw new RunError('ToolRejected');
    }
    const request = decodeObject(call.arguments, 'Provide path and at least one of before or after using the declared change read schema.', ReadSerde);
    if (Buffer.byteLength(request.path) > 4096)
      throw new RunError('ToolRejected');
    try {
      validatePath(request.path);
    } catch {
      throw new RunError('ToolRejected');
    }
    if (request.before === null && request.after === null) {
      throw new RunError('ToolArguments', 'Provide at least one of before or after.');
    }
    return request;
  }
  async review(): Promise<ToolOutput> {
    try {
      const review = await this.currentReview();
      return {
        content: jsonText({ status: 'ready', changes: review.changes.map(renderChange) }),
        is_error: false,
      };
    } catch {
      return {
        content: jsonText({
          error: 'workspace_review_unavailable',
          message: 'The bound execution copy is missing, revoked, changed, or still busy. Do not infer that edits were published.',
        }),
        is_error: true,
      };
    }
  }
  async read(request: ReadRequest): Promise<ToolOutput> {
    const stored = this.store.workspaceResourceSource();
    const source = stored === null ? null : workspaceResources.WorkspaceScope.Static(stored);
    const ownership = this.scope !== null && source === null
      ? await observeDirectoryMemberOwners(this.store, this.scope, [request.path])
      : undefined;
    let allowed;
    try {
      allowed = this.scope === null ? this.selectedPaths === null || this.selectedPaths.has(request.path) : await groupScope.pathAccessWithScope(this.scope, request.path, false, source, ownership);
    } catch (cause) {
      return {
        content: jsonText({
          error: 'workspace_scope_source_unavailable',
          message: String(cause),
          conversationId: this.receipt.conversation_id,
          requestId: this.receipt.request_id,
          resourceId: this.receipt.resource_id,
          contextSnapshotId: this.contextSnapshotId,
        }),
        is_error: true,
      };
    }
    if (!allowed)
      throw new RunError('ToolRejected');
    const review = await this.currentReview();
    if (!review.changes.some(change => change.path === request.path && versionEqual(change.before, request.before) && versionEqual(change.after, request.after))) {
      throw new RunError('ToolRejected');
    }
    if (this.shellHost !== null) {
      const expected = review.changes.find(change => change.path === request.path);
      if (expected) {
        const content = await this.shellHost.read(expected);
        if (content !== null) {
          return { content: jsonText(renderContent(content)), is_error: false };
        }
      }
    }
    let content;
    try {
      content = await WorkspaceSubmissionService.fromAppStore(this.store).reviewWorkspaceChange(review.binding, request.path, request.before, request.after);
    } catch {
      throw new RunError('ToolRejected');
    }
    return { content: jsonText(renderContent(content)), is_error: false };
  }
  validate(call: ToolCall) {
    if (call.name === READ_CHANGE) {
      if (!this.readEnabled)
        throw new RunError('ToolRejected');
      WorkspaceTools.parseRead(call);
    } else {
      WorkspaceTools.parse(call);
    }
  }
  async authorizeAndExecute(call: ToolCall) {
    if (call.name === READ_CHANGE) {
      if (!this.readEnabled)
        throw new RunError('ToolRejected');
      return this.read(WorkspaceTools.parseRead(call));
    }
    WorkspaceTools.parse(call);
    return this.review();
  }
  override async resultCommitted(call: ToolCall) {
    this.validate(call);
  }
}

export function renderContent(content: ChangeContent) {
  const side = (value: ReviewContent | null) => value === null ? { kind: 'absent' } : value.kind === 'Text' ? { kind: 'text', text: value.text } : value.kind === 'Binary' ? { kind: 'binary' } : { kind: 'too_large' };
  return {
    status: 'ready',
    path: content.change.path,
    kind: content.change.kind,
    before: side(content.before),
    after: side(content.after),
  };
}

export function renderChange(change: FileChange) {
  return {
    path: change.path,
    kind: change.kind,
    before: change.before === null ? null : { ...change.before },
    after: change.after === null ? null : { ...change.after },
    hasEditorBuffer: change.source !== null && change.source.editor !== null,
  };
}
