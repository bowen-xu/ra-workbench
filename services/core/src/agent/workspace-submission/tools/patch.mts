// Original structured edits to an approved private execution copy. This never writes the formal workspace resource.
import { ToolExecutor, RunError, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { validatePath, type FileChange } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../../storage/index.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { WorkspaceSubmissionService, WorkspaceSubmissionError, type WorkspaceSubmissionReceipt } from '../../workspace-submission.mts';
import * as permissions from '../../context-session/permissions.mts';
import * as groupScope from '../../context-session/group-scope.mts';
import { observeDirectoryMemberOwners } from '../../context-session/ownership-questions.mts';
import type { Resource } from '../../context-session/sources.mts';
import { decodeObject } from '../../tool-arguments.mts';
import { jsonText } from '../../text-tools/json.mts';
import { OwnedTask } from '../../../runtime-plugins/native/owned-task.mts';
import { confirmBoundWorkspace, confirmSubmissionWorkspace } from '../../workspace-scope.mts';
import { requiredResourceOf } from '../scope.mts';

export const APPLY_PATCH = 'research_apply_patch';

interface Operation {
  path: string;
  before: string | null;
  after: string | null;
}

interface Request {
  operations: Operation[];
}
const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    operations: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: true,
          fields: {
            path: { shape: { kind: 'string' } },
            before: { shape: { kind: 'option', item: { kind: 'string' } } },
            after: { shape: { kind: 'option', item: { kind: 'string' } } },
          },
        },
      },
    },
  },
});

export class PatchTools extends ToolExecutor {
  private constructor(readonly store: AppStore, readonly receipt: WorkspaceSubmissionReceipt, readonly contextSnapshotId: string, readonly allowedPaths: Set<string> | null, readonly scope: Resource | null) {
    super();
  }
  static async forSubmission(store: AppStore, record: SubmissionRecord) {
    const workspaceResource = requiredResourceOf(record);
    const task = new OwnedTask(async () => {
      try {
        const scope = await confirmSubmissionWorkspace({ store }, record);
        const db = await store.connection().catch(() => {
          throw new WorkspaceSubmissionError('Unavailable');
        });
        try {
          let saved;
          try {
            saved = await executionWorkspaces.read(db.raw, record.conversation_id, record.request_id, scope);
          } catch {
            throw new WorkspaceSubmissionError('Unavailable');
          }
          if (saved === null)
            return { Ok: false } as const;
          const [binding, manifest] = saved;
          if (binding.turn_id !== record.turn_id || binding.context_snapshot_id !== record.context_snapshot_id || binding.resource_id !== workspaceResource) {
            throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
          }
          try {
            await executionWorkspaces.authorize(db.raw, binding, manifest, scope);
            return { Ok: true } as const;
          } catch {
            return { Ok: false } as const;
          }
        } finally {
          await db.close();
        }
      } catch (cause) {
        if (cause instanceof WorkspaceSubmissionError)
          return { Err: cause } as const;
        throw cause;
      }
    });
    let result;
    try {
      result = await task.take();
    } catch {
      throw new WorkspaceSubmissionError('Unavailable');
    }
    if ('Err' in result)
      throw result.Err;
    return result.Ok ? new PatchTools(store, {
      conversation_id: record.conversation_id,
      request_id: record.request_id,
      resource_id: workspaceResource,
    }, record.context_snapshot_id, permissions.workspacePaths(record), permissions.workspaceScope(record)) : null;
  }
  definitions(): ToolDefinition[] {
    return [{
        namespace: null,
        name: APPLY_PATCH,
        description: 'Apply a structured batch of text edits to the approved isolated workspace copy. Use workspace-relative paths only; before must match the complete current file or one unique context fragment. Set after to null to delete a file, or before to null to create one. After a successful turn, the application delivers these changes to the workspace through version checks and presents pending diff for review. Keep confirms the delivered text; it does not initiate delivery. Do not claim delivery or saving succeeded from this tool result alone.',
        parameters: {
          type: 'object',
          properties: {
            operations: {
              type: 'array',
              minItems: 1n,
              maxItems: 128n,
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                    minLength: 1n,
                    maxLength: 1024n,
                  },
                  before: { type: ['string', 'null'], maxLength: 16777216n },
                  after: { type: ['string', 'null'], maxLength: 16777216n },
                },
                required: ['path', 'before', 'after'],
                additionalProperties: false,
              },
            },
          },
          required: ['operations'],
          additionalProperties: false,
        },
      }];
  }
  static parse(call: ToolCall) {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== APPLY_PATCH) {
      throw new RunError('ToolRejected');
    }
    const request = decodeObject(call.arguments, 'Provide operations using the declared patch schema.', RequestSerde);
    if (request.operations.length === 0 || request.operations.length > 128) {
      throw new RunError('ToolRejected');
    }
    for (const operation of request.operations) {
      if (operation.path.replace(/[A-Z]/gu, c => c.toLowerCase()).endsWith('.bib')) {
        throw new RunError('ToolRejected');
      }
      try {
        validatePath(operation.path);
      } catch {
        throw new RunError('ToolRejected');
      }
      if (operation.before !== null && Buffer.byteLength(operation.before) > 16 * 1024 * 1024 || operation.after !== null && Buffer.byteLength(operation.after) > 16 * 1024 * 1024) {
        throw new RunError('ToolRejected');
      }
    }
    return request;
  }
  async apply(request: Request): Promise<ToolOutput> {
    await this.checkPaths(request);
    let prepared;
    try {
      prepared = await WorkspaceSubmissionService.fromAppStore(this.store).restoreWorkspace(this.receipt, this.contextSnapshotId);
    } catch (cause) {
      return rejectedOutput('workspace_unavailable', `无法打开当前执行副本：${cause}。请先停止正在运行的命令，然后重新读取文件再修改。`);
    }
    const task = new OwnedTask(async () => {
      let scope;
      try {
        scope = await confirmBoundWorkspace({ store: this.store }, this.receipt);
      } catch (cause) {
        return { rejected: rejectedOutput('workspace_unauthorized', `执行副本授权已失效：${cause}。请重新准备可编辑副本。`) };
      }
      const db = await this.store.connection().catch(() => {
        throw new RunError('EventSink');
      });
      try {
        try {
          await executionWorkspaces.authorize(db.raw, prepared.binding, prepared.lease.manifest(), scope);
        } catch (cause) {
          return { rejected: rejectedOutput('workspace_unauthorized', `执行副本授权已失效：${cause}。请重新准备可编辑副本。`) };
        }
        try {
          return { changes: await prepared.lease.applyTextOperations(request.operations) };
        } catch (cause) {
          return { rejected: rejectedOutput('patch_conflict', `修改未应用：${cause}。请重新读取目标文件，使用读取到的完整 before 文本或唯一上下文片段后再提交补丁。`) };
        }
      } finally {
        await db.close();
        await prepared.lease[Symbol.asyncDispose]();
      }
    });
    let result;
    try {
      result = await task.take();
    } catch {
      throw new RunError('EventSink');
    }
    if ('rejected' in result)
      return result.rejected;
    return {
      content: jsonText({ status: 'applied', changes: result.changes.map(renderChange) }),
      is_error: false,
    };
  }
  async checkPaths(request: Request) {
    if (this.scope === null) {
      if (this.allowedPaths !== null && request.operations.some(operation => !this.allowedPaths!.has(operation.path))) {
        throw new RunError('ToolRejected');
      }
    } else {
      const source = this.store.workspaceResourceSource();
      const ownership = source === null
        ? await observeDirectoryMemberOwners(this.store, this.scope, request.operations.map(operation => operation.path))
        : undefined;
      for (const operation of request.operations) {
        if (!await groupScope.pathAccess(this.scope, operation.path, true, source, ownership)) {
          throw new RunError('ToolRejected');
        }
      }
    }
  }
  async validate(call: ToolCall) {
    await this.checkPaths(PatchTools.parse(call));
  }
  authorizeAndExecute(call: ToolCall) {
    return this.apply(PatchTools.parse(call));
  }
  override async resultCommitted(call: ToolCall) {
    PatchTools.parse(call);
  }
}

function renderChange(change: FileChange) {
  return { path: change.path, kind: change.kind };
}

function rejectedOutput(code: string, message: string): ToolOutput {
  return { content: jsonText({ error: code, message }), is_error: true };
}
