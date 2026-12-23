import { decodeAgentChildTaskSummaries, type AgentChildTaskSummary } from "@research-assistant/core/agent";
import { hasPlatformCapabilities } from "../runtime/appRuntime";
import { invoke } from "../runtime/platformCore";
import { open } from "../runtime/platformDialog";
import { decodeBubbledSystemDocumentApprovals, type BubbledSystemDocumentApproval } from "./systemDocumentGateway";

export type AgentSkillImportSource =
  | {readonly kind: "local"; readonly directory: string}
  | {readonly kind: "git"; readonly url: string; readonly ref: string | null; readonly subdirectory: string | null};
export interface AgentSkillImportCandidate {
  readonly sourceId: string;
  readonly name: string;
  readonly revision: string;
  readonly existingRevision: string | null;
}
export interface AgentSkillImportPreview {
  readonly importId: string;
  readonly candidates: readonly AgentSkillImportCandidate[];
  readonly resolvedCommit: string | null;
}
export interface AgentExecutionHost {
  readonly conversationId: string;
  readonly title: string;
  readonly kind: string;
  readonly resourceId: string;
  readonly approved: boolean;
}
export type ConversationWebAccessMode = "inherit" | "allow" | "deny";
export interface AgentWebAccessPolicy {
  readonly globalEnabled: boolean;
  readonly conversationOverride: ConversationWebAccessMode;
  readonly effectiveEnabled: boolean;
}
export type PluginToolApprovalDecision = "allow_once" | "allow_session" | "allow_subagent_session" | "deny";
export interface PluginToolApprovalRequest {
  readonly id: string;
  readonly conversationId: string;
  readonly rootConversationId?: string;
  readonly sourceSubagentTitle?: string | null;
  readonly createdAtMs?: number;
  readonly callId: string;
  readonly pluginId: string;
  readonly toolName: string;
  readonly displayToolName: string;
  readonly description: string;
  readonly argumentsJson: string;
  readonly riskLevel: "safe" | "risky";
}
export interface PluginToolApprovalGateway {
  pending(conversationId: string): Promise<readonly PluginToolApprovalRequest[]>;
  decide(conversationId: string, requestId: string, decision: PluginToolApprovalDecision): Promise<void>;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Agent 资源响应无效");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || /[\u0000-\u001f]/u.test(value)) throw new Error("Agent 资源身份无效");
  return value;
}
export function decodeSkillImportPreview(value: unknown): AgentSkillImportPreview {
  const record = object(value);
  if (!Array.isArray(record.candidates) || record.candidates.length > 256) throw new Error("技能候选响应无效");
  const candidates = record.candidates.map(value => {
    const row = object(value);
    return {sourceId: text(row.sourceId), name: text(row.name), revision: text(row.revision), existingRevision: row.existingRevision === null ? null : text(row.existingRevision)};
  });
  if (new Set(candidates.map(row => row.sourceId)).size !== candidates.length) throw new Error("技能候选身份重复");
  const resolvedCommit = record.resolvedCommit === null ? null : text(record.resolvedCommit);
  if (resolvedCommit !== null && !/^[a-f0-9]{40}$/u.test(resolvedCommit)) throw new Error("Git 提交身份无效");
  return {importId: text(record.importId), candidates, resolvedCommit};
}
function decodeHosts(value: unknown): readonly AgentExecutionHost[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error("聊天执行授权响应无效");
  return value.map(value => {
    const row = object(value);
    if (typeof row.approved !== "boolean" || typeof row.kind !== "string" || !/^[a-z][a-zA-Z0-9_-]{0,63}$/u.test(row.kind)) throw new Error("聊天执行授权身份无效");
    return {conversationId: text(row.conversationId), title: text(row.title), kind: text(row.kind), resourceId: text(row.resourceId), approved: row.approved};
  });
}
export function decodeWebAccessPolicy(value: unknown): AgentWebAccessPolicy {
  const row = object(value);
  if (typeof row.globalEnabled !== "boolean" || typeof row.effectiveEnabled !== "boolean") {
    throw new Error("外部网页访问策略响应无效");
  }
  const mode = row.conversationOverride;
  if (mode !== "inherit" && mode !== "allow" && mode !== "deny") {
    throw new Error("外部网页访问策略模式无效");
  }
  return {
    globalEnabled: row.globalEnabled,
    conversationOverride: mode,
    effectiveEnabled: row.effectiveEnabled,
  };
}
export function decodePluginToolApprovalRequests(
  value: unknown,
  expectedConversationId: string,
): readonly PluginToolApprovalRequest[] {
  if (!Array.isArray(value) || value.length > 16) {
    throw new Error("插件工具审批列表响应无效");
  }
  const boundedMultiline = (candidate: unknown, maxBytes: number): string => {
    if (
      typeof candidate !== "string" ||
      candidate.includes("\0") ||
      new TextEncoder().encode(candidate).length > maxBytes
    ) {
      throw new Error("插件工具审批内容无效");
    }
    return candidate;
  };
  return value.map(item => {
    const row = object(item);
    const conversationId = text(row.conversationId);
    const rootConversationId = typeof row.rootConversationId === "string" && row.rootConversationId.length > 0
      ? text(row.rootConversationId)
      : conversationId;
    if (conversationId !== expectedConversationId && rootConversationId !== expectedConversationId) {
      throw new Error("插件工具审批身份不匹配");
    }
    const sourceSubagentTitle = typeof row.sourceSubagentTitle === "string" && row.sourceSubagentTitle.length > 0
      ? text(row.sourceSubagentTitle)
      : null;
    const createdAtMs = typeof row.createdAtMs === "number" && Number.isFinite(row.createdAtMs)
      ? row.createdAtMs
      : 0;
    const riskLevel = row.riskLevel;
    if (riskLevel !== "safe" && riskLevel !== "risky") {
      throw new Error("插件工具风险等级无效");
    }
    return {
      id: text(row.id),
      conversationId,
      rootConversationId,
      sourceSubagentTitle,
      createdAtMs,
      callId: text(row.callId),
      pluginId: text(row.pluginId),
      toolName: text(row.toolName),
      displayToolName: text(row.displayToolName),
      description: boundedMultiline(row.description, 16_384),
      argumentsJson: boundedMultiline(row.argumentsJson, 131_072),
      riskLevel,
    };
  });
}
export type AgentConversationGoalStatus = "active" | "paused" | "blocked" | "budget_limited" | "usage_limited" | "complete";
export type AgentConversationGoalAction = "activate" | "pause" | "resume" | "clear" | "update_objective" | "set_budget";
export interface AgentConversationGoalRecord {
  readonly conversationId: string;
  readonly objective: string;
  readonly status: AgentConversationGoalStatus;
  readonly summary: string | null;
  readonly tokenBudget: number | null;
  readonly tokensUsed: number;
  readonly timeUsedSeconds: number;
  readonly continuationCount: number;
  readonly maxContinuations: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}
export interface AgentSetConversationGoalRequest {
  readonly conversationId: string;
  readonly action: AgentConversationGoalAction;
  readonly objective?: string | null;
  readonly tokenBudget?: number | null;
  readonly maxContinuations?: number | null;
}
export interface AgentConversationGoalPolicy {
  readonly allowed: boolean;
  readonly source: "conversation" | "default";
}
export interface AgentConversationGoalHistoryRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly objective: string;
  readonly summary: string | null;
  readonly tokensUsed: number;
  readonly timeUsedSeconds: number;
  readonly continuationCount: number;
  readonly createdAtMs: number;
  readonly completedAtMs: number;
}
export interface AgentConversationBootstrap {
  readonly schemaVersion: 1;
  readonly conversationId: string;
  readonly goalPolicy: AgentConversationGoalPolicy;
  readonly goal: AgentConversationGoalRecord | null;
  readonly goalHistory: readonly AgentConversationGoalHistoryRecord[];
  readonly webAccessPolicy: AgentWebAccessPolicy;
  readonly subtasks: readonly AgentChildTaskSummary[];
  readonly pendingPluginToolApprovals: readonly PluginToolApprovalRequest[];
  readonly pendingSystemDocumentApprovals: readonly BubbledSystemDocumentApproval[];
}

export function decodeConversationGoal(value: unknown): AgentConversationGoalRecord | null {
  if (value === null || value === undefined) return null;
  const row = object(value);
  const status = row.status;
  if (
    status !== "active" &&
    status !== "paused" &&
    status !== "blocked" &&
    status !== "budget_limited" &&
    status !== "usage_limited" &&
    status !== "complete"
  ) {
    throw new Error("目标模式状态无效");
  }
  const summary = row.summary === null || row.summary === undefined ? null : String(row.summary);
  const tokenBudget = typeof row.tokenBudget === "number" && Number.isFinite(row.tokenBudget) ? row.tokenBudget : null;
  const tokensUsed = typeof row.tokensUsed === "number" && Number.isFinite(row.tokensUsed) ? row.tokensUsed : 0;
  const timeUsedSeconds = typeof row.timeUsedSeconds === "number" && Number.isFinite(row.timeUsedSeconds) ? row.timeUsedSeconds : 0;
  return {
    conversationId: text(row.conversationId),
    objective: typeof row.objective === "string" ? row.objective : "",
    status,
    summary,
    tokenBudget,
    tokensUsed,
    timeUsedSeconds,
    continuationCount: typeof row.continuationCount === "number" ? row.continuationCount : 0,
    maxContinuations: typeof row.maxContinuations === "number" ? row.maxContinuations : 16,
    createdAtMs: typeof row.createdAtMs === "number" ? row.createdAtMs : 0,
    updatedAtMs: typeof row.updatedAtMs === "number" ? row.updatedAtMs : 0,
  };
}

export function decodeConversationGoalPolicy(value: unknown): AgentConversationGoalPolicy {
  const row = object(value);
  if (typeof row.allowed !== "boolean") {
    throw new Error("目标模式策略响应无效");
  }
  const source = row.source;
  if (source !== "conversation" && source !== "default") {
    throw new Error("目标模式策略来源无效");
  }
  return {
    allowed: row.allowed,
    source,
  };
}

export function decodeConversationGoalHistory(value: unknown): readonly AgentConversationGoalHistoryRecord[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("目标历史响应无效");
  }
  return value.map(item => {
    const row = object(item);
    return {
      id: text(row.id),
      conversationId: text(row.conversationId),
      objective: typeof row.objective === "string" ? row.objective : "",
      summary: row.summary === null || row.summary === undefined ? null : String(row.summary),
      tokensUsed: typeof row.tokensUsed === "number" && Number.isFinite(row.tokensUsed) ? row.tokensUsed : 0,
      timeUsedSeconds: typeof row.timeUsedSeconds === "number" && Number.isFinite(row.timeUsedSeconds) ? row.timeUsedSeconds : 0,
      continuationCount: typeof row.continuationCount === "number" && Number.isFinite(row.continuationCount) ? row.continuationCount : 0,
      createdAtMs: typeof row.createdAtMs === "number" && Number.isFinite(row.createdAtMs) ? row.createdAtMs : 0,
      completedAtMs: typeof row.completedAtMs === "number" && Number.isFinite(row.completedAtMs) ? row.completedAtMs : 0,
    };
  });
}

export function decodeConversationBootstrap(
  value: unknown,
  expectedConversationId: string,
): AgentConversationBootstrap {
  const row = object(value);
  const conversationId = text(row.conversationId);
  if (conversationId.toLowerCase() !== expectedConversationId.toLowerCase()) {
    throw new Error("对话启动快照身份不匹配");
  }
  return {
    schemaVersion: 1,
    conversationId,
    goalPolicy: decodeConversationGoalPolicy(row.goalPolicy),
    goal: decodeConversationGoal(row.goal),
    goalHistory: decodeConversationGoalHistory(row.goalHistory),
    webAccessPolicy: decodeWebAccessPolicy(row.webAccessPolicy),
    subtasks: decodeAgentChildTaskSummaries(row.subtasks),
    pendingPluginToolApprovals: decodePluginToolApprovalRequests(
      row.pendingPluginToolApprovals,
      conversationId,
    ),
    pendingSystemDocumentApprovals: decodeBubbledSystemDocumentApprovals(
      row.pendingSystemDocumentApprovals,
      conversationId,
    ),
  };
}

async function call(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (!hasPlatformCapabilities()) throw new Error("资源管理需要桌面应用");
  return invoke<unknown>(command, args);
}
async function mutate(command: string, args: Record<string, unknown>): Promise<void> { await call(command, args); }
export const agentResourceManagementGateway = {
  chooseSkillDirectory: async (): Promise<string | null> => {
    if (!hasPlatformCapabilities()) throw new Error("资源管理需要桌面应用");
    const selected = await open({directory: true, multiple: false, title: "选择技能目录"});
    return typeof selected === "string" ? selected : null;
  },
  executionHosts: async () => decodeHosts(await call("agent_list_execution_hosts")),
  authorizeShell: (conversationId: string, approved: boolean) => mutate("agent_set_host_shell_authorization", {conversationId, approved}),
  scan: async (source: AgentSkillImportSource) => decodeSkillImportPreview(await call("agent_scan_skill_import", {source})),
  install: (importId: string, selections: readonly {readonly sourceId: string; readonly expectedExistingRevision: string | null}[]) => mutate("agent_install_skill_import", {importId, selections}),
  cancel: (importId: string) => mutate("agent_cancel_skill_import", {importId}),
  remove: (sourceId: string, revision: string) => mutate("agent_remove_skill", {sourceId, revision}),
  readMcp: async (): Promise<string> => {
    const value = await call("agent_read_mcp_configuration");
    if (typeof value !== "string" || new TextEncoder().encode(value).length > 262_144) throw new Error("MCP 配置响应无效");
    return value;
  },
  saveMcp: (text: string, expectedText: string) => mutate("agent_save_mcp_configuration", {text, expectedText}),
  credential: (handle: string, secret: string | null) => mutate("agent_set_mcp_credential", {handle, secret}),
  getWebAccessPolicy: async (conversationId?: string | null): Promise<AgentWebAccessPolicy> =>
    decodeWebAccessPolicy(await call("agent_get_web_access_policy", {conversationId: conversationId ?? null})),
  setGlobalWebAccess: async (enabled: boolean): Promise<AgentWebAccessPolicy> =>
    decodeWebAccessPolicy(await call("agent_set_global_web_access", {enabled})),
  setConversationWebAccess: async (conversationId: string, mode: ConversationWebAccessMode): Promise<AgentWebAccessPolicy> =>
    decodeWebAccessPolicy(await call("agent_set_conversation_web_access", {conversationId, mode})),
  listPendingPluginToolApprovals: async (conversationId: string): Promise<readonly PluginToolApprovalRequest[]> =>
    decodePluginToolApprovalRequests(await call("agent_plugin_tools_pending", {conversationId}), conversationId),
  decidePluginToolApproval: (conversationId: string, requestId: string, decision: PluginToolApprovalDecision): Promise<void> =>
    mutate("agent_plugin_tools_decide", {conversationId, requestId, decision}),
  getConversationGoal: async (conversationId?: string | null): Promise<AgentConversationGoalRecord | null> => {
    if (!hasPlatformCapabilities()) return null;
    return decodeConversationGoal(await call("agent_get_conversation_goal", {conversationId: conversationId ?? null}));
  },
  setConversationGoal: async (request: AgentSetConversationGoalRequest): Promise<AgentConversationGoalRecord | null> => {
    if (!hasPlatformCapabilities()) return null;
    return decodeConversationGoal(await call("agent_set_conversation_goal", {request}));
  },
  getConversationGoalPolicy: async (conversationId?: string | null): Promise<AgentConversationGoalPolicy> => {
    if (!hasPlatformCapabilities()) return {allowed: true, source: "default"};
    return decodeConversationGoalPolicy(await call("agent_get_conversation_goal_policy", {conversationId: conversationId ?? null}));
  },
  setConversationGoalPolicy: async (conversationId: string, allowed: boolean): Promise<AgentConversationGoalPolicy> => {
    if (!hasPlatformCapabilities()) return {allowed, source: "conversation"};
    return decodeConversationGoalPolicy(await call("agent_set_conversation_goal_policy", {conversationId, allowed}));
  },
  listConversationGoalHistory: async (conversationId?: string | null): Promise<readonly AgentConversationGoalHistoryRecord[]> => {
    if (!hasPlatformCapabilities() || !conversationId) return [];
    return decodeConversationGoalHistory(await call("agent_list_conversation_goal_history", {conversationId}));
  },
  readConversationBootstrap: async (conversationId: string): Promise<AgentConversationBootstrap | null> => {
    if (!hasPlatformCapabilities() || !conversationId) return null;
    return decodeConversationBootstrap(await call("agent_read_conversation_bootstrap", {conversationId}), conversationId);
  },
};
export const agentWebAccessGateway = {
  getPolicy: agentResourceManagementGateway.getWebAccessPolicy,
  setGlobal: agentResourceManagementGateway.setGlobalWebAccess,
  setConversation: agentResourceManagementGateway.setConversationWebAccess,
};
export const agentPluginToolApprovalGateway: PluginToolApprovalGateway = {
  pending: agentResourceManagementGateway.listPendingPluginToolApprovals,
  decide: agentResourceManagementGateway.decidePluginToolApproval,
};
export const agentGoalGateway = {
  get: agentResourceManagementGateway.getConversationGoal,
  set: agentResourceManagementGateway.setConversationGoal,
  getPolicy: agentResourceManagementGateway.getConversationGoalPolicy,
  setPolicy: agentResourceManagementGateway.setConversationGoalPolicy,
  listHistory: agentResourceManagementGateway.listConversationGoalHistory,
};
export const agentConversationBootstrapGateway = {
  read: agentResourceManagementGateway.readConversationBootstrap,
};
