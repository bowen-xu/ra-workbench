// Original read-only Git context, bound solely to the registered workspace resource source directory.
import { stat } from 'node:fs/promises';
import { ToolExecutor, RunError, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { GitCommitSummarySerde, type GitRepository } from '@research-assistant/agent-core/git';
import { normalizeUuid as parseUuid } from '@research-assistant/agent-core/conversation';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../../storage/index.mts';
import { GitWorkspaceService } from '../../git.mts';
import { decodeObject } from '../../tool-arguments.mts';
import { field, jsonText, sameJson } from '../../text-tools/json.mts';

export const STATUS = 'research_git_status';
export const LOG = 'research_git_log';
export const DIFF = 'research_git_diff';
const LogRequestSerde = defineSerde<{
  limit: bigint | null;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { limit: { shape: { kind: 'option', item: { kind: 'usize' } } } },
});

export class GitTools extends ToolExecutor {
  constructor(readonly service: GitWorkspaceService, readonly repository: GitRepository) {
    super();
  }
  static async forSubmission(store: AppStore, record: SubmissionRecord) {
    let workspaceResource: string | null = null;
    for (const source of record.input.context) {
      if (source.anchor !== null) {
        try {
          const value = field(decodeJsonValue(Buffer.from(source.anchor)), 'resourceId');
          if (typeof value === 'string') {
            workspaceResource = parseUuid(value);
            break;
          }
        } catch { }
      }
    }
    if (workspaceResource === null)
      return null;
    const sourceDirectory = store.workspaceSourceDirectory();
    if (sourceDirectory === null)
      return null;
    try {
      const source = await sourceDirectory(store.workspaceResourceDirectory(), workspaceResource);
      if (!(await stat(source)).isDirectory())
        return null;
      const service = new GitWorkspaceService();
      return new GitTools(service, await service.inspect(source));
    } catch {
      return null;
    }
  }
  definitions(): ToolDefinition[] {
    const empty = {
      type: 'object',
      properties: {},
      additionalProperties: false,
    };
    return [
      {
        namespace: null,
        name: STATUS,
        description: 'Read the current Git branch and bounded working-tree status for this workspace. Read-only.',
        parameters: empty,
      },
      {
        namespace: null,
        name: LOG,
        description: 'Read recent Git commit subjects for this workspace. Read-only.',
        parameters: {
          type: 'object',
          properties: { limit: {
              type: 'integer',
              minimum: 1n,
              maximum: 50n,
            } },
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: DIFF,
        description: 'Read the bounded unstaged Git diff for this workspace. Read-only.',
        parameters: empty,
      },
    ];
  }
  static empty(call: ToolCall, name: string) {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== name) {
      throw new RunError('ToolRejected');
    }
    if (!sameJson(call.arguments, {})) {
      throw new RunError('ToolArguments', 'This Git tool takes an empty object and no other arguments.');
    }
  }
  static parseLog(call: ToolCall) {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512 || call.name !== LOG) {
      throw new RunError('ToolRejected');
    }
    const limit = decodeObject(call.arguments, 'Provide only an optional integer limit between 1 and 50.', LogRequestSerde).limit ?? 20n;
    if (limit < 1n || limit > 50n) {
      throw new RunError('ToolArguments', 'limit must be between 1 and 50.');
    }
    return limit;
  }
  async status(): Promise<ToolOutput> {
    let result;
    try {
      result = await this.service.status(this.repository);
    } catch {
      throw new RunError('ToolRejected');
    }
    const [branch, entries] = result;
    return {
      content: jsonText({ branch, entries: entries.map(entry => ({ ...entry })) }),
      is_error: false,
    };
  }
  async log(limit: bigint): Promise<ToolOutput> {
    let commits;
    try {
      commits = await this.service.log(this.repository, Number(limit));
    } catch {
      throw new RunError('ToolRejected');
    }
    return {
      content: jsonText({ commits: commits.map(commit => decodeJsonValue(GitCommitSummarySerde.encode(commit))) }),
      is_error: false,
    };
  }
  async diff(): Promise<ToolOutput> {
    let bytes;
    try {
      bytes = await this.service.diff(this.repository);
    } catch {
      throw new RunError('ToolRejected');
    }
    let content;
    try {
      content = {
        kind: 'text',
        diff: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      };
    } catch {
      content = { kind: 'binary', byteSize: BigInt(bytes.length) };
    }
    return { content: jsonText(content), is_error: false };
  }
  validate(call: ToolCall) {
    if (call.name === STATUS || call.name === DIFF) {
      GitTools.empty(call, call.name);
    } else if (call.name === LOG) {
      GitTools.parseLog(call);
    } else {
      throw new RunError('ToolRejected');
    }
  }
  async authorizeAndExecute(call: ToolCall) {
    if (call.name === STATUS) {
      GitTools.empty(call, STATUS);
      return this.status();
    }
    if (call.name === LOG)
      return this.log(GitTools.parseLog(call));
    if (call.name === DIFF) {
      GitTools.empty(call, DIFF);
      return this.diff();
    }
    throw new RunError('ToolRejected');
  }
  override async resultCommitted(call: ToolCall) {
    this.validate(call);
  }
}
