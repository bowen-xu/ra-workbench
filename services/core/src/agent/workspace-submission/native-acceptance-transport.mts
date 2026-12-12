import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original debug + development-data fixture transport. Production composition must retain that same explicit guard.
import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { ModelError, ModelTransport, checkModelSignal, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import type { AppStore } from '../../storage/index.mts';
import { OwnedTask } from '../../runtime-plugins/native/owned-task.mts';
import { Gate, EndpointName } from '../../native-acceptance-pause.mts';
import { isDevelopmentDataBuild } from '../../app/development-build.mts';

const ENABLE = 'RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE';
const ROOT = 'RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE_ROOT';
const MAX_SCRIPT_BYTES = 128 * 1024;

interface Script {
  schemaVersion: number;
  resourceId: string;
  requiredInput: string;
  pauseBeforeCall: bigint | null;
  steps: Step[];
}
type Step = {
  kind: 'tool';
  name: string;
  arguments: JsonValue;
} | {
  kind: 'text';
  text: string;
};
const StepSerde = defineSerde<Step>({
  kind: 'enum',
  tag: 'kind',
  variants: [
    {
      name: 'tool',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { name: { shape: { kind: 'string' } }, arguments: { shape: { kind: 'json' } } },
      },
    },
    {
      name: 'text',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { text: { shape: { kind: 'string' } } },
      },
    },
  ],
});
const ScriptSerde = defineSerde<Script>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    resourceId: { shape: { kind: 'uuid' } },
    requiredInput: { shape: { kind: 'string' } },
    pauseBeforeCall: { shape: { kind: 'option', item: { kind: 'usize' } } },
    steps: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StepSerde.shape } } },
  },
});

export async function replace(store: AppStore, workspaceResource: string, capabilities: ModelCapabilities, fallback: ModelTransport) {
  if (!enabled(process.env[ENABLE]))
    return fallback;
  const root = fixtureRoot(store);
  const task = new OwnedTask(async () => {
    try {
      return {
        Ok: new FixtureTransport(await readScript(root, workspaceResource), capabilities, join(root, 'native-acceptance-model-observations.jsonl')),
      } as const;
    } catch (cause) {
      if (cause instanceof ModelError)
        return { Err: cause } as const;
      throw cause;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new ModelError('Unavailable');
  }
  if ('Err' in result)
    throw result.Err;
  return result.Ok;
}

function fixtureRoot(store: AppStore) {
  const override = process.env[ROOT];
  if (override === undefined)
    return dirname(store.contentDirectory());
  if (!isDevelopmentDataBuild() || override.trim() === '' || !override.startsWith('/')) {
    throw new ModelError('InvalidRequest');
  }
  return override;
}

function enabled(value: string | undefined) {
  if (value === undefined)
    return false;
  if (value === '1')
    return true;
  throw new ModelError('InvalidRequest');
}

async function openFile(path: string, access: 'Read' | 'Append'): Promise<FileHandle> {
  let file: FileHandle;
  const append = access === 'Append', unix = process.platform !== 'win32';
  try {
    file = await open(path, (append ? constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT : constants.O_RDONLY) | (unix ? constants.O_NOFOLLOW : 0), 0o600);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  try {
    if (!(await file.stat()).isFile())
      throw new ModelError('InvalidRequest');
    return file;
  } catch {
    await file.close();
    throw new ModelError('InvalidRequest');
  }
}

async function readScript(root: string, workspaceResource: string) {
  try {
    const unixScope = process.platform !== 'win32' && dirname(root) !== '/private/tmp';
    if (unixScope || !basename(root).startsWith('research-assistant-') || await realpath(root) !== root) {
      throw new ModelError('InvalidRequest');
    }
    const read = async (name: string) => {
      const path = join(root, name);
      if (await realpath(path) !== path)
        throw new ModelError('InvalidRequest');
      const file = await openFile(path, 'Read');
      try {
        const bytes = Buffer.alloc(MAX_SCRIPT_BYTES + 1);
        let count = 0;
        while (count < bytes.length) {
          const { bytesRead } = await file.read(bytes, count, bytes.length - count, null);
          if (bytesRead === 0)
            break;
          count += bytesRead;
        }
        if (count > MAX_SCRIPT_BYTES)
          throw new ModelError('InvalidRequest');
        return bytes.subarray(0, count);
      } finally {
        await file.close();
      }
    };
    const manifest = decodeJsonValue(await read('native-acceptance.json'));
    if (!isJsonObject(manifest) || manifest.dataDirectory !== root || manifest.resourceId !== workspaceResource) {
      throw new ModelError('InvalidRequest');
    }
    const script = ScriptSerde.decode(await read('native-acceptance-model.json'));
    if (script.schemaVersion !== 1 || script.resourceId !== workspaceResource || script.requiredInput.length === 0 || script.steps.length === 0 || script.steps.length > 8 || script.pauseBeforeCall !== null && script.pauseBeforeCall >= BigInt(script.steps.length) || script.steps.at(-1)?.kind !== 'text' || script.steps.some(step => step.kind === 'tool' ? !['research_apply_patch', 'research_review_workspace_changes'].includes(step.name) || step.arguments === null || typeof step.arguments !== 'object' || Array.isArray(step.arguments) : step.text.length === 0)) {
      throw new ModelError('InvalidRequest');
    }
    return script;
  } catch (cause) {
    if (cause instanceof ModelError)
      throw cause;
    throw new ModelError('InvalidRequest');
  }
}

class FixtureTransport extends ModelTransport {
  private calls = 0;
  constructor(private readonly script: Script, private readonly modelCapabilities: ModelCapabilities, private readonly audit: string) {
    super();
  }
  capabilities() {
    return structuredClone(this.modelCapabilities);
  }
  async start(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    checkModelSignal(signal);
    const call = this.calls++, step = this.script.steps[call];
    if (step === undefined || request.messages.some(message => message.kind === 'toolResult' && message.isError) || (call === 0 && !hasInput(request, this.script.requiredInput))) {
      throw new ModelError('InvalidRequest');
    }
    const id = `native-acceptance-${call}`;
    const events: ModelStreamEvent[] = [{
        kind: 'started',
        responseId: id,
        actualModel: request.model,
      }];
    if (step.kind === 'tool') {
      if (!request.tools.some(tool => tool.name === step.name)) {
        throw new ModelError('UnsupportedCapability');
      }
      events.push({
        kind: 'toolCallStarted',
        callId: id,
        name: step.name,
      }, {
        kind: 'toolArgumentsDelta',
        callId: id,
        delta: Buffer.from(encodeCanonicalJsonValue(step.arguments)).toString(),
      }, { kind: 'toolCallCompleted', callId: id }, {
        kind: 'completed',
        reason: 'toolCalls',
        endTurn: null,
      });
    } else {
      events.push({ kind: 'textDelta', text: step.text }, {
        kind: 'completed',
        reason: 'stop',
        endTurn: null,
      });
    }
    const observation = {
      resourceId: this.script.resourceId,
      requestId: request.requestId,
      call: BigInt(call),
      requiredInputSha256: createHash('sha256').update(this.script.requiredInput).digest('hex'),
    };
    const task = new OwnedTask(async () => {
      const file = await openFile(this.audit, 'Append');
      try {
        try {
          await file.writeFile(Buffer.concat([encodeCanonicalJsonValue(observation), Buffer.from('\n')]));
        } catch {
          throw new ModelError('Unavailable');
        }
      } finally {
        await file.close();
      }
    });
    try {
      await task.take();
    } catch (cause) {
      if (cause instanceof ModelError)
        throw cause;
      throw new ModelError('Unavailable');
    }
    checkModelSignal(signal);
    if (this.script.pauseBeforeCall === BigInt(call)) {
      await using gate = await Gate.bind(dirname(this.audit), EndpointName.ModelResponse);
      await gate.wait(120000, signal);
    }
    return new FixtureStream(events);
  }
}

function hasInput(request: ModelRequest, expected: string) {
  let quoted: string;
  try {
    quoted = Buffer.from(encodeJsonValue(expected)).toString();
  } catch {
    return false;
  }
  const contains = (text: string) => text.includes(expected) || text.includes(quoted);
  return request.messages.some(message => message.kind === 'system' ? contains(message.text) : message.kind === 'user' ? message.content.some(part => part.kind === 'text' && contains(part.text)) : false);
}

class FixtureStream implements ModelStream {
  constructor(private readonly events: ModelStreamEvent[]) { }
  async next(signal?: AbortSignal) {
    checkModelSignal(signal);
    return this.events.shift() ?? null;
  }
  async [Symbol.asyncDispose]() {
    this.events.splice(0);
  }
}
// Same Core bindings used by the original in-module regression tests.
export { enabled, fixtureRoot, readScript, openFile, FixtureTransport, hasInput, MAX_SCRIPT_BYTES };
