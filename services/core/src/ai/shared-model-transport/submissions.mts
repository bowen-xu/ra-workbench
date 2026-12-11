// Shared durable submission execution over prepared model transport.
import type { AppStore } from '../../storage/app-store.mts';
import type { AgentSessionService } from '../../agent/service.mts';
import type { PreparedAgentModel } from '../../agent/model.mts';
import { SqliteSubmissionStore } from '../../agent/repository/submissions.mts';
import { AgentCancellation } from '../../agent/cancellation.mts';
import { OwnedSubmissionTools } from '../../agent/source-tools.mts';
import { ComposedToolExecutor } from '../../agent/composed-tools.mts';
import * as skills from '../../agent/skills/application.mts';
import { validateMentions, freezeApplication } from '../../agent/skills/injection.mts';
import { freezeGrants } from '../../agent/skills/steering.mts';
import { registration as resourceRegistration } from '../../agent/context-session/resource-tools.mts';
import { registration as hostRegistration } from '../../agent/host-execution.mts';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionInput } from '@research-assistant/agent-core/submission';
import { renderSkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { RunError, type ToolExecutor } from '@research-assistant/agent-core/runner';
import type { ToolDefinition } from '@research-assistant/agent-core/model';
import { ModelError } from '@research-assistant/agent-core/model';
import type { CancellationSignal } from '../provider/cancellation.mts';
import { AiError } from '../error.mts';
import type { ProviderInput, VisionGenerationResponse } from '../generation-contracts.mts';
import { callPreparedModel, legacySubmissionText, mapAiError, resolveSubmissionCompletion } from './prepared.mts';

export async function callPreparedVisionSubmission(store: AppStore, sessions: AgentSessionService, prepared: PreparedAgentModel, input: ProviderInput, conversationId: string, requestId: string, cancellation: CancellationSignal): Promise<VisionGenerationResponse> {
  const submissions = new SqliteSubmissionStore(store.sharedAgentConnection());
  return callWithSubmission(store, sessions, prepared, input, conversationId, requestId, cancellation, submissions);
}

export async function callPreparedTextSubmission(store: AppStore, sessions: AgentSessionService, prepared: PreparedAgentModel, input: ProviderInput, conversationId: string, requestId: string, cancellation: CancellationSignal): Promise<VisionGenerationResponse> {
  return callPreparedVisionSubmission(store, sessions, prepared, input, conversationId, requestId, cancellation);
}

async function callWithSubmission(store: AppStore, sessions: AgentSessionService, prepared: PreparedAgentModel, input: ProviderInput, conversationId: string, requestId: string, cancellation: CancellationSignal, submissions: SqliteSubmissionStore): Promise<VisionGenerationResponse> {
  await ensureSubmission(store, submissions, prepared, input, conversationId, requestId);
  const hasImages = input.messages.some(message => message.images.length > 0);
  let result: {
    ok: true;
    value: VisionGenerationResponse;
  } | {
    ok: false;
    error: AiError;
  } | null = null;
  const worker = sessions, skillStore = store.clone();
  const admission = await sessions.startSubmission(submissions, conversationId, requestId, async (record, _context, taskCancellation) => {
    const send = (error: AiError) => {
      result = { ok: false, error };
    };
    {
      await using db = await skillStore.connection();
      try {
        await validateMentions(skillStore, db.raw, record.input.userInput, record.input.context);
        await freezeGrants(db.raw, skillStore, record);
      } catch {
        throw new RunError('ToolRejected');
      }
    }
    try {
      skills.validate(record.input);
    } catch {
      send(new AiError('InvalidInput', '共享提交的 skill 身份无效'));
      throw new RunError('ToolRejected');
    }
    if (JSON.stringify(record.input.model) !== JSON.stringify(prepared.identity())) {
      send(new AiError('InvalidInput', '模型身份与冻结 submission 不一致'));
      throw new RunError('Model', new ModelError('InvalidRequest'));
    }
    const combined = new AgentCancellation(), cancel = () => {
      void combined.cancel();
    };
    cancellation.signal.addEventListener('abort', cancel, { once: true });
    taskCancellation.signalOwner.signal.addEventListener('abort', cancel, { once: true });
    if (cancellation.isCancelled() || taskCancellation.isCancelled())
      cancel();
    try {
      let skillTools;
      try {
        skillTools = await skills.tools(skillStore.clone(), record);
      } catch {
        send(new AiError('TemporaryUnavailable'));
        throw new RunError('ToolUnavailable');
      }
      const skillCatalog = skillTools.catalog(65536n).model_text;
      const skillDefinitions = skillTools.definitions();
      const sourceTools = new OwnedSubmissionTools(record);
      const sourceDefinitions = sourceTools.definitions();
      const hostDefinitions = [...sourceDefinitions, ...skillDefinitions];
      const hostTools = new ComposedToolExecutor(sourceTools, sourceDefinitions, skillTools, skillDefinitions);
      await using mcpRuntime = await worker.mcpRuntime();
      let executor: ToolExecutor = mcpRuntime ? new ComposedToolExecutor(hostTools, hostDefinitions, mcpRuntime, mcpRuntime.definitions()) : hostTools;
      let definitions: readonly ToolDefinition[] = mcpRuntime ? [...hostDefinitions, ...mcpRuntime.definitions()] : hostDefinitions;
      let registration = new OwnedToolRegistration(definitions, executor);
      registration = await resourceRegistration(skillStore.clone(), record, registration);
      registration = await hostRegistration(skillStore.clone(), record, worker, registration);
      [definitions, executor] = registration.intoParts();
      if (skillCatalog !== '[]') {
        input = {
          ...input,
          systemText: (input.systemText ?? '') + `\nAvailable skill catalog (metadata only; load exact identity on demand):\n${skillCatalog}`,
        };
      }
      const prompts = record.input.skillInstructions.map(renderSkillInstructions).join('\n\n');
      if (prompts !== '') {
        input = { ...input, systemText: (input.systemText ?? '') + `\n\n${prompts}` };
      }
      let response: VisionGenerationResponse;
      try {
        response = await callPreparedModel(prepared, input, true, 8000, hasImages, {
          streamSink: null,
          cancellation: null,
          durable: {
            service: worker,
            conversationId: record.conversation_id,
            requestId: record.request_id,
          },
          turnId: record.turn_id,
          agentCancellation: combined,
          toolExecutor: executor,
          toolDefinitions: definitions,
        });
      } catch (cause) {
        send(cause as AiError);
        throw mapAiError(cause as AiError);
      }
      result = { ok: true, value: response };
    } finally {
      cancellation.signal.removeEventListener('abort', cancel);
      taskCancellation.signalOwner.signal.removeEventListener('abort', cancel);
      await combined.cancel();
    }
  });
  if (admission.kind === 'AlreadyStarted') {
    throw new AiError('InvalidInput', '共享 turn 已经启动');
  }
  const completion = await admission.owned.task.wait();
  return resolveSubmissionCompletion(completion, result);
}

async function ensureSubmission(store: AppStore, submissions: SqliteSubmissionStore, prepared: PreparedAgentModel, input: ProviderInput, conversationId: string, requestId: string): Promise<void> {
  try {
    await submissions.get(conversationId, requestId);
    return;
  } catch (cause) {
    if ((cause as {
      kind: string;
    }).kind !== 'NotFound') {
      throw new AiError('TemporaryUnavailable');
    }
  }
  if (input.messages.length === 0)
    throw new AiError('InvalidInput', '共享提交缺少输入消息');
  const text = legacySubmissionText(input);
  let resources;
  try {
    resources = await freezeApplication(store.agentConfigurationDirectory(), text, []);
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  const [skills, instructions] = resources;
  const submission: SubmissionInput = {
    remoteCompactionV2: null,
    skillInstructions: instructions,
    userInput: [],
    text,
    model: prepared.identity(),
    reasoningEffort: prepared.reasoningEffort(),
    serviceTier: null,
    context: [],
    instructions: [],
    instructionConfigs: [],
    skills,
  };
  try {
    await submissions.put(conversationId, requestId, submission);
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
}
