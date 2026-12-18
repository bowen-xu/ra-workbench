import { XMLBuilder } from 'fast-xml-parser';
import { ModelError, type ModelRequest, type ModelResponse } from '@research-assistant/agent-core/model';
import { RunError, ToolOutcomeDiagnostic, type StopEvent, type StopHookOutcome, type StopHooks } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { v4 as newUuid } from '../runtime/uuid.mts';
import type { AppStore } from '../storage/index.mts';
import type { AgentCancellation } from './cancellation.mts';
import type { AgentSessionService } from './service.mts';
import type { StopTarget } from './stop-hook-process.mts';
import { SqliteStopHookAudit, type Admission, type Outcome } from './repository/stop-hook-audit.mts';
import { RecordedStopRun, timestamp } from './compaction-hook-config/native/stop.mts';
import { StopPromptCommitError, persistFollowUp } from './compaction-hook-config/native/stop/commit.mts';
import {
  formatGoalContextXml,
  getConversationGoal,
  recordGoalContinuation,
  type ConversationGoalRecord,
} from './goal-state.mts';

export interface GoalVerificationCheck {
  readonly verifierId: string;
  readonly targetKey: string;
  /** Deterministic snapshot of observable progress; any change resets consecutive stall count. */
  readonly progressFingerprint: string;
  /** Continuation guidance injected when the goal remains active. */
  readonly feedback: string;
  /** When true, stops immediately without forcing another follow-up round. */
  readonly hardBlocked?: boolean;
  /** Optional callback executed right before issuing a continuation follow-up. */
  readonly beforeFollowUp?: () => Promise<{ readonly allowed: boolean; readonly feedback?: string }>;
}

export interface GoalVerifierContext {
  readonly event: StopEvent;
  readonly target: StopTarget;
  readonly store: AppStore | null;
  readonly record: SubmissionRecord;
  readonly turnId: string;
  readonly request: ModelRequest;
  readonly response: ModelResponse;
  readonly stopHookActive: boolean;
  readonly signal: AbortSignal;
}

export interface GoalVerifier {
  readonly id: string;
  verify(context: GoalVerifierContext): Promise<readonly GoalVerificationCheck[]>;
}

interface TargetProgressState {
  lastFingerprint: string;
  consecutiveStalls: number;
  checks: number;
}

export interface GoalEvaluationResult {
  readonly activeChecks: readonly {
    readonly check: GoalVerificationCheck;
    readonly stalled: boolean;
    readonly consecutiveStalls: number;
    readonly checkOrdinal: number;
  }[];
  readonly exhaustedTargets: readonly string[];
}

/**
 * Tracks observable forward progress across Goal Mode Stop interceptions.
 * Tasks making measurable progress continue up to their goal continuation budget;
 * tasks making zero progress across consecutive stop checks stop cleanly.
 */
export class GoalProgressTracker {
  readonly #states = new Map<string, TargetProgressState>();
  readonly maxConsecutiveStalls: number;

  constructor(maxConsecutiveStalls = 2) {
    this.maxConsecutiveStalls = Math.max(1, Math.floor(maxConsecutiveStalls));
  }

  evaluate(checks: readonly GoalVerificationCheck[]): GoalEvaluationResult {
    const activeChecks: {
      readonly check: GoalVerificationCheck;
      readonly stalled: boolean;
      readonly consecutiveStalls: number;
      readonly checkOrdinal: number;
    }[] = [];
    const exhaustedTargets: string[] = [];

    for (const check of checks) {
      if (check.hardBlocked === true || check.feedback.trim() === '') {
        continue;
      }
      const key = `${check.verifierId}::${check.targetKey}`;
      const existing = this.#states.get(key);
      if (existing === undefined) {
        this.#states.set(key, {
          lastFingerprint: check.progressFingerprint,
          consecutiveStalls: 0,
          checks: 1,
        });
        activeChecks.push({
          check,
          stalled: false,
          consecutiveStalls: 0,
          checkOrdinal: 1,
        });
        continue;
      }

      if (check.progressFingerprint !== existing.lastFingerprint) {
        existing.lastFingerprint = check.progressFingerprint;
        existing.consecutiveStalls = 0;
        existing.checks += 1;
        activeChecks.push({
          check,
          stalled: false,
          consecutiveStalls: 0,
          checkOrdinal: existing.checks,
        });
        continue;
      }

      existing.consecutiveStalls += 1;
      existing.checks += 1;
      if (existing.consecutiveStalls >= this.maxConsecutiveStalls) {
        exhaustedTargets.push(check.targetKey);
        continue;
      }
      activeChecks.push({
        check,
        stalled: true,
        consecutiveStalls: existing.consecutiveStalls,
        checkOrdinal: existing.checks,
      });
    }

    return { activeChecks, exhaustedTargets };
  }
}

function buildGoalContinuationFeedback(goal: ConversationGoalRecord): string {
  return [
    formatGoalContextXml(goal),
    '当前对话仍处于目标模式（status="active"），你尚未通过 `research_update_goal` 确认目标达成或受阻。',
    '请对照上方目标与已加载 Skill 的全部要求，核验是否还有遗漏、未完成或未验证的项并继续推进；',
    '若已确认全部要求均满足并经工具结果核验，请调用 `research_update_goal({ status: "complete", summary: "..." })` 结项后再给出最终回复；',
    '若遇到缺少授权、资料不可用等无法自行解决的硬阻塞，请调用 `research_update_goal({ status: "blocked", summary: "..." })` 并说明具体阻塞原因。',
  ].join('\n\n');
}

/**
 * Generic, plugin-neutral Codex-style Goal Mode verifier.
 * Never inspects plugin-specific content metrics or skill names; it strictly enforces
 * the conversation-scoped Goal contract (`active` -> continuation until `complete`,
 * `blocked`, `paused`, `budget_limited`, or consecutive-stall guard).
 */
export class ConversationGoalVerifier implements GoalVerifier {
  readonly id = 'core.conversation-goal';

  async verify(context: GoalVerifierContext): Promise<readonly GoalVerificationCheck[]> {
    const { store, record, request } = context;
    if (store === null) {
      return [];
    }
    const goal = await getConversationGoal(store, record.conversation_id);
    if (goal === null || goal.status !== 'active') {
      return [];
    }

    const toolResultCount = request.messages.reduce(
      (count, message) => count + (message.kind === 'toolResult' ? 1 : 0),
      0,
    );
    const progressFingerprint = JSON.stringify({
      goalUpdatedAtMs: goal.updatedAtMs,
      toolResultCount,
    });

    return [
      {
        verifierId: this.id,
        targetKey: `goal:${record.conversation_id}`,
        progressFingerprint,
        feedback: buildGoalContinuationFeedback(goal),
        beforeFollowUp: async () => {
          const advance = await recordGoalContinuation(store, record.conversation_id);
          if (!advance.allowed || advance.goal === null) {
            return { allowed: false };
          }
          return {
            allowed: true,
            feedback: buildGoalContinuationFeedback(advance.goal),
          };
        },
      },
    ];
  }
}

export class GoalStopBinding {
  constructor(
    readonly store: AppStore | null,
    readonly target: StopTarget,
    readonly verifiers: readonly GoalVerifier[],
    readonly audit: SqliteStopHookAudit | null,
    readonly maxConsecutiveStalls = 2,
  ) {}

  /**
   * Attaches the generic Goal Mode stop hook ONLY when the conversation currently
   * has an `active` Goal. Standard non-Goal conversations receive `null`.
   */
  static async prepare(
    store: AppStore,
    record: SubmissionRecord,
    extraVerifiers: readonly GoalVerifier[] = [],
  ): Promise<GoalStopBinding | null> {
    const activeGoal = await getConversationGoal(store, record.conversation_id);
    if (activeGoal === null || activeGoal.status !== 'active') {
      if (extraVerifiers.length === 0) {
        return null;
      }
      return new GoalStopBinding(
        store,
        { kind: 'stop' },
        extraVerifiers,
        new SqliteStopHookAudit(store.sharedAgentConnection()),
      );
    }
    return new GoalStopBinding(
      store,
      { kind: 'stop' },
      [new ConversationGoalVerifier(), ...extraVerifiers],
      new SqliteStopHookAudit(store.sharedAgentConnection()),
    );
  }
}

function formatHookPromptXml(runId: string, text: string): string {
  return new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    format: false,
    suppressEmptyNode: false,
    processEntities: true,
  }).build({ hook_prompt: { '@_hook_run_id': runId, '#text': text } });
}

/** Deterministic canonical UUID v4 identifying the built-in Goal Mode Stop verifier in `agent_stop_hook_handlers`. */
export const GOAL_STOP_VERIFIER_HANDLER_ID = '5f9c4e12-8b3a-4d7e-9a21-6c8e0f1d3b54';

export class GoalStopRuntime implements StopHooks {
  readonly #tracker: GoalProgressTracker;

  constructor(
    readonly binding: GoalStopBinding,
    readonly service: AgentSessionService,
    readonly record: SubmissionRecord,
    readonly signal: AgentCancellation,
  ) {
    this.#tracker = new GoalProgressTracker(binding.maxConsecutiveStalls);
  }

  async run(
    turnId: string,
    request: ModelRequest,
    response: ModelResponse,
    stopHookActive: boolean,
  ): Promise<StopHookOutcome> {
    if (
      turnId !== this.record.turn_id ||
      !ownedValueEqual(request.model, this.record.input.model) ||
      isNilUuid(request.requestId)
    ) {
      throw new RunError('EventSink');
    }
    if (this.signal.isCancelled()) {
      throw RunError.fromModel(new ModelError('Canceled'));
    }

    const event: StopEvent = this.binding.target.kind === 'stop' ? 'stop' : 'subagentStop';
    const context: GoalVerifierContext = {
      event,
      target: this.binding.target,
      store: this.binding.store,
      record: this.record,
      turnId,
      request,
      response,
      stopHookActive,
      signal: this.signal.signalOwner.signal,
    };

    const allChecks: GoalVerificationCheck[] = [];
    for (const verifier of this.binding.verifiers) {
      if (this.signal.isCancelled()) {
        throw RunError.fromModel(new ModelError('Canceled'));
      }
      const checks = await verifier.verify(context);
      allChecks.push(...checks);
    }

    if (allChecks.length === 0) {
      return { kind: 'continue' };
    }

    const evaluation = this.#tracker.evaluate(allChecks);
    if (evaluation.activeChecks.length === 0) {
      return { kind: 'continue' };
    }

    const sections: string[] = [];
    for (const item of evaluation.activeChecks) {
      let body = item.check.feedback;
      if (item.check.beforeFollowUp !== undefined) {
        const decision = await item.check.beforeFollowUp();
        if (!decision.allowed) {
          continue;
        }
        if (decision.feedback !== undefined && decision.feedback.trim() !== '') {
          body = decision.feedback;
        }
      }
      const stallBanner = item.stalled
        ? `[停滞提醒 · 第 ${item.checkOrdinal} 次续跑核验] 自上次核验以来未检测到新的工具执行进展。请立即调用工具继续推进，或通过 research_update_goal 明确标记 complete / blocked。\n\n`
        : '';
      sections.push(`${stallBanner}${body}`);
    }

    if (sections.length === 0) {
      return { kind: 'continue' };
    }

    const combinedFeedback = sections.join('\n\n---\n\n');

    const audit = this.binding.audit;
    if (audit !== null && this.service.hasLoggedData() && audit.belongsTo(this.service)) {
      const invocationId = newUuid();
      const runId = newUuid();
      const handlerId = GOAL_STOP_VERIFIER_HANDLER_ID;
      const admission: Admission = {
        invocation_id: invocationId,
        conversation_id: this.record.conversation_id,
        turn_id: turnId,
        event,
        model: structuredClone(this.record.input.model),
        handlers: [[handlerId, runId]],
      };
      const outcome: Outcome = {
        state: 'completed',
        status: { kind: 'blocked', feedback: combinedFeedback },
        system_message: null,
      };
      try {
        await audit.admit(admission, timestamp(invocationId));
        await audit.finish(
          admission,
          {
            canceled: false,
            outcomes: [[handlerId, runId, outcome]],
          },
          timestamp(invocationId),
        );
        const recorded = new RecordedStopRun(invocationId, false, [[handlerId, runId, outcome]]);
        const message = await persistFollowUp(
          this.service,
          this.record,
          recorded,
          this.signal.signalOwner.signal,
        );
        if (this.signal.isCancelled()) {
          throw RunError.fromModel(new ModelError('Canceled'));
        }
        return { kind: 'followUp', message };
      } catch (error) {
        if (this.signal.isCancelled() || error instanceof RunError) {
          throw error;
        }
        const detail: Record<string, JsonValue> = {
          code: 'goal_stop_verifier_failure',
          phase: error instanceof StopPromptCommitError ? 'feedback' : 'audit',
          safeCause: error instanceof StopPromptCommitError ? 'commit_failure' : 'storage_failure',
          conversationId: this.record.conversation_id,
          turnId: this.record.turn_id,
          requestId: this.record.request_id,
          operationId: invocationId,
        };
        throw new RunError('EventSinkDiagnostic', ToolOutcomeDiagnostic.tryFromValue(detail));
      }
    }

    const runId = newUuid();
    return {
      kind: 'followUp',
      message: {
        kind: 'user',
        sourceItemId: null,
        content: [{ kind: 'text', text: formatHookPromptXml(runId, combinedFeedback) }],
      },
    };
  }
}

export class CompositeStopHooks implements StopHooks {
  private constructor(readonly hooks: readonly StopHooks[]) {}

  static from(...candidates: readonly (StopHooks | null | undefined)[]): StopHooks | null {
    const active = candidates.filter((item): item is StopHooks => item != null);
    if (active.length === 0) {
      return null;
    }
    if (active.length === 1) {
      return active[0]!;
    }
    return new CompositeStopHooks(active);
  }

  async run(
    turnId: string,
    request: ModelRequest,
    response: ModelResponse,
    stopHookActive: boolean,
  ): Promise<StopHookOutcome> {
    for (const hook of this.hooks) {
      const outcome = await hook.run(turnId, request, response, stopHookActive);
      if (outcome.kind === 'stop' || outcome.kind === 'followUp') {
        return outcome;
      }
    }
    return { kind: 'continue' };
  }
}
