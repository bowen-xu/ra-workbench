import { useCallback, useMemo, useRef, useState } from "react";
import { ArrowLeft, Undo2 } from "lucide-react";
import {
  AGENT_ARCHIVE_FAMILY,
  AGENT_DELETION_FAMILY,
  AGENT_RENAME_FAMILY,
  type AgentArchiveProof,
  type AgentCatalogPage,
  type AgentChildTaskSummary,
  type AgentConversationBinding,
  type AgentConversationDownload,
  type AgentConversationExport,
  type AgentConversationSummary,
  type AgentDeletionBatchResult,
  type AgentDeletionProof,
  type AgentRenameProof,
  type AgentSearchHit,
  type AgentUserInput,
} from "@research-assistant/core/agent";
import type {
  AgentArchiveGateway,
  AgentCatalogGateway,
  AgentConversationExportGateway,
  AgentDeletionBatchGateway,
  AgentDeletionGateway,
  AgentMetadataGateway,
  AgentSearchGateway,
} from "@research-assistant/data/agent";
import type { LlmConfiguration, LlmModelDescriptor, LlmProviderId } from "@research-assistant/core/ai";
import { ControlHint } from "../../../core/components/ControlHint";
import type { AgentMessage } from "../../../core/contracts/agentMessage";
import { AgentCanvasHost, AgentCanvasShell } from "../../../core/features/agent/AgentCanvasShell";
import { AgentChangeSummary, type AgentChangeSummaryItem } from "../../../core/features/agent/AgentChangeSummary";
import type { AgentModelGateway } from "../../../core/features/agent/AgentModelControl";
import { BoundConversationList } from "../../../core/features/agent/BoundConversationList";
import type { ConversationDeleteConfirmationPreferences } from "../../../core/features/agent/ConversationDeleteDialog";
import { AgentPanel } from "../../../core/features/agent/presentation/AgentPanel";
import { AgentTaskStack, type AgentGoalState } from "../../../core/features/agent/presentation/AgentTaskStack";
import type { AgentConversationGoalHistoryRecord } from "../../../core/public/agent";
import { openTextDocument } from "../../../core/public/textEditor";
import { notify } from "../../../core/services/notifications";
import { Badge, Button } from "../../../core/ui";

type PreviewScenario = "full" | "running" | "empty";

interface MockTurnChangeSpec {
  readonly ariaLabel: string;
  readonly title: string;
  readonly stats: { readonly additions: number; readonly deletions: number };
  readonly files: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly stats: { readonly additions: number; readonly deletions: number };
    readonly previewContent: string;
  }[];
}

interface SubagentConversationSpec {
  readonly id: string;
  readonly title: string;
  readonly status: AgentChildTaskSummary["status"];
  readonly isRunning: boolean;
  readonly messages: readonly AgentMessage[];
  readonly turnChanges?: Readonly<Record<string, MockTurnChangeSpec>>;
}

interface ActiveSubagentView {
  readonly childId: string;
  readonly parentId: string;
  readonly parentTitle: string;
}

const PREVIEW_BINDING: AgentConversationBinding = {
  kind: "preview",
  resourceId: "ui-kit",
};

// Valid UUIDs with recognizable preview prefixes so production archive/rename/deletion decoders accept them.
const CONV_MAIN_ID = "00000000-0000-4000-8000-000000000101";
const CONV_RUNNING_ID = "00000000-0000-4000-8000-000000000102";
const CONV_EMPTY_ID = "00000000-0000-4000-8000-000000000103";
const CONV_ARCHIVED_ID = "00000000-0000-4000-8000-000000000104";
const CONV_INTERNAL_ID = "00000000-0000-4000-8000-000000000105";
const MOCK_EPOCH = "00000000-0000-4000-8000-00000000e001";

const CHILD_EXPLORER_ID = "11111111-1111-4111-8111-111111111111";
const CHILD_WORKER_ID = "22222222-2222-4222-8222-222222222222";
const CHILD_RECOVERY_ID = "33333333-3333-4333-8333-333333333333";

const INITIAL_CONVERSATIONS: readonly AgentConversationSummary[] = [
  {
    id: CONV_MAIN_ID,
    title: "离线块同步文献核对",
    archived: false,
    durableCount: 17,
    createdAt: "2026-12-13T10:12:00.000Z",
    updatedAt: "2026-12-13T10:18:00.000Z",
  },
  {
    id: CONV_RUNNING_ID,
    title: "第 4 节实验表格消融核对",
    archived: false,
    durableCount: 6,
    createdAt: "2026-12-13T10:20:00.000Z",
    updatedAt: "2026-12-13T10:22:00.000Z",
  },
  {
    id: CONV_EMPTY_ID,
    title: "新研究草稿讨论",
    archived: false,
    durableCount: 0,
    createdAt: "2026-12-13T09:40:00.000Z",
    updatedAt: "2026-12-13T09:40:00.000Z",
  },
  {
    id: CONV_ARCHIVED_ID,
    title: "UIST 2025 相关工作梳理",
    archived: true,
    durableCount: 12,
    createdAt: "2026-12-11T14:30:00.000Z",
    updatedAt: "2026-12-11T16:10:00.000Z",
  },
  {
    id: CONV_INTERNAL_ID,
    title: "文献元数据索引后台校对",
    archived: false,
    internal: true,
    durableCount: 4,
    createdAt: "2026-12-13T08:05:00.000Z",
    updatedAt: "2026-12-13T08:09:00.000Z",
  },
];

const TURN_1_EVIDENCE: readonly AgentUserInput[] = [
  {
    type: "annotation",
    source: "source://pdf/uist-2025/p6:#block{thm-1}",
    title: "UIST 2025 · Theorem 1 (p.6)",
    text: "Deterministic convergence holds whenever the persisted baseline B is decoupled from human-confirmed state H.",
    comment: "核对这条定理是否覆盖离线双端冲突场景",
  },
  {
    type: "text",
    text: "对比本地库中关于离线块同步的两篇论文，核对收敛条件并把结论补写到 HBS 审阅笔记中。",
    textElements: [],
  },
];

const FULL_MESSAGES: readonly AgentMessage[] = [
  {
    id: "preview-u-1",
    turnId: "preview-turn-1",
    role: "user",
    content: "对比本地库中关于离线块同步的两篇论文，核对收敛条件并把结论补写到 HBS 审阅笔记中。",
    userInput: TURN_1_EVIDENCE,
    createdAt: "2026-12-13T10:12:00.000Z",
    createdSeq: 1,
  },
  {
    id: "preview-r-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "reasoning-summary",
    phase: "reasoning",
    content: "先检索本地 FTS5 索引中的离线块同步论文，读取 HBS 审阅笔记确认当前段落，运行参考实现验证边界用例，最后以补丁形式写入候选修订。",
    createdAt: "2026-12-13T10:12:01.000Z",
    createdSeq: 2,
  },
  {
    id: "preview-tc-spawn-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-spawn-1",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      title: "HBS 收敛定理核对 (p.1–12)",
      agentType: "explorer",
      message: "核对文档第 3.2 节关于三路合并基线 B 与人工确认态 H 解耦的收敛条件与页码锚点。",
    }),
    createdAt: "2026-12-13T10:12:01.050Z",
    createdSeq: 2.1,
  },
  {
    id: "preview-tr-spawn-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-spawn-1",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      agentId: CHILD_EXPLORER_ID,
      title: "HBS 收敛定理核对 (p.1–12)",
      agentType: "explorer",
      focusSummary: "[2025] Hierarchical Block Sync.pdf",
    }),
    createdAt: "2026-12-13T10:12:01.080Z",
    createdSeq: 2.2,
  },
  {
    id: "preview-tc-spawn-2",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-spawn-2",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      title: "三路合并边界用例排查",
      agentType: "worker",
      message: "对照参考实现测试用例，核查离线冲突重放与未确认修订保留逻辑。",
    }),
    createdAt: "2026-12-13T10:12:01.100Z",
    createdSeq: 2.3,
  },
  {
    id: "preview-tr-spawn-2",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-spawn-2",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      agentId: CHILD_WORKER_ID,
      title: "三路合并边界用例排查",
      agentType: "worker",
      focusSummary: "hbs-review.md",
    }),
    createdAt: "2026-12-13T10:12:01.120Z",
    createdSeq: 2.4,
  },
  {
    id: "preview-tc-spawn-3",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-spawn-3",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      title: "第 3 节修订锚点核验",
      agentType: "explorer",
      message: "检查 sec3-sync.tex 中待更新的节号与公式编号是否一致。",
    }),
    createdAt: "2026-12-13T10:12:01.140Z",
    createdSeq: 2.5,
  },
  {
    id: "preview-tr-spawn-3",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-spawn-3",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      agentId: CHILD_RECOVERY_ID,
      title: "第 3 节修订锚点核验",
      agentType: "explorer",
      focusSummary: "sec3-sync.tex",
    }),
    createdAt: "2026-12-13T10:12:01.160Z",
    createdSeq: 2.6,
  },
  {
    id: "preview-tc-wait-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-wait-1",
    toolName: "research_wait_agent",
    content: JSON.stringify({
      ids: [CHILD_EXPLORER_ID, CHILD_WORKER_ID],
    }),
    createdAt: "2026-12-13T10:12:01.170Z",
    createdSeq: 2.7,
  },
  {
    id: "preview-tr-wait-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-wait-1",
    toolName: "research_wait_agent",
    content: JSON.stringify({
      timedOut: true,
      agents: [
        {
          agentId: CHILD_EXPLORER_ID,
          title: "HBS 收敛定理核对 (p.1–12)",
          status: "completed",
          focusSummary: "[2025] Hierarchical Block Sync.pdf",
          modelCalls: 3,
          toolCalls: 5,
          output: "已确认 Section 3.2 Theorem 1（p.6）：当落盘基线 `B` 与人工确认态 `H` 解耦时，三路合并具备确定性收敛。",
        },
        {
          agentId: CHILD_WORKER_ID,
          title: "三路合并边界用例排查",
          status: "running",
          focusSummary: "hbs-review.md",
          modelCalls: 2,
          toolCalls: 4,
        },
      ],
    }),
    createdAt: "2026-12-13T10:12:01.190Z",
    createdSeq: 2.8,
  },
  {
    id: "preview-tc-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-search-1",
    toolName: "search_local_corpus",
    content: JSON.stringify({ query: "hierarchical block sync convergence", limit: 5 }),
    createdAt: "2026-12-13T10:12:01.200Z",
    createdSeq: 3,
  },
  {
    id: "preview-tr-1",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-search-1",
    toolName: "search_local_corpus",
    content: "命中 2 篇文献与 3 条锚定摘录（UIST 2025 p.6 / HBS 审阅笔记）",
    createdAt: "2026-12-13T10:12:01.600Z",
    createdSeq: 4,
  },
  {
    id: "preview-tc-2",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-read-1",
    toolName: "read_file",
    content: JSON.stringify({ path: "source://notes/hbs-review.md", startLine: 18, endLine: 64 }),
    createdAt: "2026-12-13T10:12:01.800Z",
    createdSeq: 5,
  },
  {
    id: "preview-tr-2",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-read-1",
    toolName: "read_file",
    content: "已读取 47 行（包含三路合并状态表与待补齐的定理出处段落）",
    createdAt: "2026-12-13T10:12:02.100Z",
    createdSeq: 6,
  },
  {
    id: "preview-tc-3",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-cmd-1",
    toolName: "exec_command",
    content: JSON.stringify({ command: "pnpm --filter @hbs/ref test -- convergence" }),
    createdAt: "2026-12-13T10:12:02.300Z",
    createdSeq: 7,
  },
  {
    id: "preview-tr-3",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-cmd-1",
    toolName: "exec_command",
    content: "PASS src/convergence.test.ts (12 passed, 0 failed, 184ms)",
    createdAt: "2026-12-13T10:12:02.800Z",
    createdSeq: 8,
  },
  {
    id: "preview-c-1",
    turnId: "preview-turn-1",
    role: "assistant",
    phase: "commentary",
    content: "已完成定理核对与参考实现测试，现在将出处与收敛条件以候选补丁方式写入 `hbs-review.json`。",
    createdAt: "2026-12-13T10:12:03.000Z",
    createdSeq: 9,
  },
  {
    id: "preview-tc-4",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-patch-1",
    toolName: "research_apply_patch",
    conversationId: CONV_MAIN_ID,
    content: JSON.stringify({
      patch: [
        "*** Begin Patch",
        "*** Update File: source://notes/hbs-review.json",
        "@@ -22,6 +22,6 @@",
        '     {"id":"b-3","kind":"paragraph","heading":"基线状态 B 与人工确认态 H 解耦的边界条件说明"},',
        '     {"id":"b-4","kind":"paragraph","heading":"离线编辑重放时的三路合并确定性收敛证明（UIST 2025 Section 3.2）"},',
        '-    {"id":"b-5","kind":"paragraph","heading":"未审阅远端修订在自动保存时可能覆盖本地草稿（旧表述，待修订）"},',
        '+    {"id":"b-5","kind":"paragraph","heading":"未审阅远端修订仅进入候选态 S\'，绝不静默覆盖人工确认态 H（已核对 Theorem 1）"},',
        '     {"id":"b-6","kind":"equation","equationId":"eq-3"}',
        "*** End Patch",
      ].join("\n"),
      targets: [{ path: "source://notes/hbs-review.json" }],
    }),
    createdAt: "2026-12-13T10:12:03.200Z",
    createdSeq: 10,
  },
  {
    id: "preview-tr-4",
    turnId: "preview-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-patch-1",
    toolName: "research_apply_patch",
    conversationId: CONV_MAIN_ID,
    content: JSON.stringify({
      status: "applied",
      targets: [
        {
          path: "source://notes/hbs-review.json",
          name: "hbs-review.json",
          status: "applied",
          message: "已写入 Theorem 1 出处与三路合并状态说明",
        },
      ],
    }),
    createdAt: "2026-12-13T10:12:03.600Z",
    createdSeq: 11,
  },
  {
    id: "preview-a-1",
    turnId: "preview-turn-1",
    role: "assistant",
    phase: "finalAnswer",
    turnFinished: true,
    turnOutcome: "completed",
    turnStartedAtMs: 1_765_620_720_000,
    turnFinishedAtMs: 1_765_620_724_200,
    content: [
      "两篇论文均证明：只要将保存基线（`B`）与人工确认态（`H`）解耦，离线编辑在三路合并时即可满足确定性收敛：",
      "",
      String.raw`\[ S' = \mathrm{merge}(B,\; S,\; H) \]`,
      "",
      "| 状态符号 | 含义 | 是否允许自动覆盖 |",
      "| --- | --- | --- |",
      "| `B` | 上一次落盘保存基线 | 否（仅在显式保存时推进） |",
      "| `H` | 人工审阅确认态（Keep） | 否（必须由用户裁决） |",
      "| `S'` | 合并后待审阅候选态 | 是（可重复计算） |",
      "",
      "```ts",
      "export function mergeTriState(base: Block, remote: Block, human: Block): MergeResult {",
      '  return base.hash === remote.hash ? { status: "clean", value: human } : threeWayMerge(base, remote, human);',
      "}",
      "```",
      "",
      "- **出处 1**：UIST 2025 Section 3.2 Theorem 1（p.6）",
      "- **出处 2**：本地 HBS 审阅笔记（保存不等于 Keep，未确认的远端修订不会被静默覆盖）",
    ].join("\n"),
    createdAt: "2026-12-13T10:12:04.200Z",
    createdSeq: 12,
  },
  {
    id: "preview-u-2",
    turnId: "preview-turn-2",
    role: "user",
    content: "顺便帮我拉取远端元数据服务，核验这篇预印本的正式发表记录 ID。",
    createdAt: "2026-12-13T10:15:00.000Z",
    createdSeq: 13,
  },
  {
    id: "preview-compact-2",
    turnId: "preview-turn-2",
    role: "assistant",
    kind: "context-compaction",
    compaction: {
      operationId: "compact-op-preview-1",
      windowId: "compact-win-preview-1",
    },
    content: "已将更早的 14 轮检索记录压缩为摘要窗口。",
    createdAt: "2026-12-13T10:15:00.500Z",
    createdSeq: 14,
  },
  {
    id: "preview-tc-5",
    turnId: "preview-turn-2",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "call-crossref-1",
    toolName: "fetch_remote_metadata",
    content: JSON.stringify({ query: "Hierarchical Block Sync UIST 2025" }),
    createdAt: "2026-12-13T10:15:01.000Z",
    createdSeq: 15,
  },
  {
    id: "preview-tr-5",
    turnId: "preview-turn-2",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "call-crossref-1",
    toolName: "fetch_remote_metadata",
    toolError: true,
    content: "CROSSREF_TIMEOUT (HTTP 504): 上游元数据服务在 15s 内未响应。",
    createdAt: "2026-12-13T10:15:16.000Z",
    createdSeq: 16,
  },
  {
    id: "preview-fail-2",
    turnId: "preview-turn-2",
    role: "assistant",
    failure: true,
    turnFinished: true,
    turnOutcome: "failed",
    turnStartedAtMs: 1_765_620_900_000,
    turnFinishedAtMs: 1_765_620_918_400,
    reconnectHistory: [
      { attemptId: "retry-1", reason: "上游流式连接中断（ECONNRESET），已自动重连（1/3）", failedSeq: 15, attemptIndex: 1 },
      { attemptId: "retry-2", reason: "CrossRef 代理网关返回 504，等待退避后重试（2/3）", failedSeq: 16, attemptIndex: 2 },
    ],
    failureDiagnosticText: "code=UPSTREAM_TIMEOUT requestId=req_preview_9f3a provider=crossref status=504",
    content: "无法完成远端元数据核验：上游元数据接口超时（HTTP 504）。本地检索结果已保留，你可以稍后重试或切换为离线校验。",
    createdAt: "2026-12-13T10:15:18.400Z",
    createdSeq: 17,
  },
];

const MAIN_TURN_CHANGES: Readonly<Record<string, MockTurnChangeSpec>> = {
  "preview-turn-1": {
    ariaLabel: "本轮文件变更审阅",
    title: "Edited file hbs-review.json",
    stats: { additions: 12, deletions: 3 },
    files: [
      {
        id: "preview-change-hbs-review",
        label: "hbs-review.json",
        path: "source://notes/hbs-review.json",
        stats: { additions: 12, deletions: 3 },
        previewContent: JSON.stringify(
          {
            section: "3.2 Convergence",
            blocks: [
              { id: "b-3", heading: "基线状态 B 与人工确认态 H 解耦的边界条件说明" },
              { id: "b-4", heading: "离线编辑重放时的三路合并确定性收敛证明（UIST 2025 Section 3.2）" },
              { id: "b-5", heading: "未审阅远端修订仅进入候选态 S'，绝不静默覆盖人工确认态 H（已核对 Theorem 1）" },
            ],
          },
          null,
          2,
        ),
      },
    ],
  },
};

const RUNNING_MESSAGES: readonly AgentMessage[] = [
  {
    id: "run-u-1",
    turnId: "preview-run-turn-1",
    role: "user",
    content: "继续扫描第 4 节实验表格，核对消融实验数据与正文的引用是否一致。",
    createdAt: "2026-12-13T10:20:00.000Z",
    createdSeq: 1,
  },
  {
    id: "run-r-1",
    turnId: "preview-run-turn-1",
    role: "assistant",
    kind: "reasoning-summary",
    phase: "reasoning",
    streaming: true,
    content: "正在比对 Table 2 的延迟中位数与第 4.3 节文字描述，发现第 3 行吞吐量单位需要进一步核验……",
    createdAt: "2026-12-13T10:20:01.000Z",
    createdSeq: 2,
  },
  {
    id: "run-tc-spawn-1",
    turnId: "preview-run-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "run-call-spawn-1",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      title: "三路合并边界用例排查",
      agentType: "worker",
      message: "核对 Table 2 延迟中位数与第 4.3 节文字描述。",
    }),
    createdAt: "2026-12-13T10:20:01.400Z",
    createdSeq: 2.5,
  },
  {
    id: "run-tr-spawn-1",
    turnId: "preview-run-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "run-call-spawn-1",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      agentId: CHILD_WORKER_ID,
      title: "三路合并边界用例排查",
      agentType: "worker",
      focusSummary: "hbs-review.md",
    }),
    createdAt: "2026-12-13T10:20:01.600Z",
    createdSeq: 2.6,
  },
  {
    id: "run-tc-wait-1",
    turnId: "preview-run-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "run-call-wait-1",
    toolName: "research_wait_agent",
    streaming: true,
    content: JSON.stringify({
      ids: [CHILD_WORKER_ID],
    }),
    createdAt: "2026-12-13T10:20:01.800Z",
    createdSeq: 2.7,
  },
  {
    id: "run-tc-1",
    turnId: "preview-run-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "run-call-1",
    toolName: "read_file",
    streaming: true,
    content: JSON.stringify({ path: "source://drafts/hbs-study/sec4-eval.tex", startLine: 1, endLine: 120 }),
    reconnecting: true,
    reconnectAttempt: 1,
    reconnectHistory: [
      { attemptId: "run-retry-1", reason: "模型流式通道短暂抖动，正在恢复连接", failedSeq: 2, attemptIndex: 1 },
    ],
    createdAt: "2026-12-13T10:20:02.000Z",
    createdSeq: 3,
  },
];

const ARCHIVED_MESSAGES: readonly AgentMessage[] = [
  {
    id: "preview-arch-u-1",
    turnId: "preview-arch-turn-1",
    role: "user",
    content: "梳理 UIST 2025 与 CSCW 2024 在块级协同审阅上的核心差异。",
    createdAt: "2026-12-11T14:30:00.000Z",
    createdSeq: 1,
  },
  {
    id: "preview-arch-a-1",
    turnId: "preview-arch-turn-1",
    role: "assistant",
    phase: "finalAnswer",
    turnFinished: true,
    turnOutcome: "completed",
    content: "已整理完两篇论文在冲突边界、人工确认态保留及离线重放粒度上的 3 项差异，归档备查。",
    createdAt: "2026-12-11T14:32:10.000Z",
    createdSeq: 2,
  },
];

const INTERNAL_MESSAGES: readonly AgentMessage[] = [
  {
    id: "preview-int-u-1",
    turnId: "preview-int-turn-1",
    role: "user",
    content: "自动校对本地资料索引中的标识号与年份字段。",
    createdAt: "2026-12-13T08:05:00.000Z",
    createdSeq: 1,
  },
  {
    id: "preview-int-a-1",
    turnId: "preview-int-turn-1",
    role: "assistant",
    phase: "finalAnswer",
    turnFinished: true,
    turnOutcome: "completed",
    content: "已完成 18 条文献元数据字段核验，其中 2 条补齐了正式卷期页码。",
    createdAt: "2026-12-13T08:09:00.000Z",
    createdSeq: 2,
  },
];

const INITIAL_CHILD_TASKS: readonly AgentChildTaskSummary[] = [
  {
    schemaVersion: 1,
    childConversationId: CHILD_EXPLORER_ID,
    parentConversationId: CONV_MAIN_ID,
    parentContextSnapshotId: "snap-parent-1",
    childContextSnapshotId: "snap-child-1",
    depth: 1,
    modelCalls: 3,
    toolCalls: 5,
    status: "completed",
    createdAt: "2026-12-13T10:10:00.000Z",
    finishedAt: "2026-12-13T10:11:30.000Z",
  },
  {
    schemaVersion: 1,
    childConversationId: CHILD_WORKER_ID,
    parentConversationId: CONV_MAIN_ID,
    parentContextSnapshotId: "snap-parent-1",
    childContextSnapshotId: "snap-child-2",
    depth: 1,
    modelCalls: 2,
    toolCalls: 4,
    status: "running",
    createdAt: "2026-12-13T10:12:00.000Z",
    finishedAt: null,
  },
  {
    schemaVersion: 1,
    childConversationId: CHILD_RECOVERY_ID,
    parentConversationId: CONV_MAIN_ID,
    parentContextSnapshotId: "snap-parent-1",
    childContextSnapshotId: "snap-child-3",
    depth: 1,
    modelCalls: 1,
    toolCalls: 2,
    status: "recovery_required",
    createdAt: "2026-12-13T10:13:00.000Z",
    finishedAt: null,
  },
];

const CHILD_CONVERSATIONS: Readonly<Record<string, SubagentConversationSpec>> = {
  [CHILD_EXPLORER_ID]: {
    id: CHILD_EXPLORER_ID,
    title: "HBS 收敛定理核对 (p.1–12)",
    status: "completed",
    isRunning: false,
    messages: [
      {
        id: "preview-child1-u-1",
        turnId: "preview-child1-turn-1",
        role: "user",
        content: "核对文档第 3.2 节关于三路合并基线 B 与人工确认态 H 解耦的收敛条件与页码锚点。",
        createdAt: "2026-12-13T10:10:05.000Z",
        createdSeq: 1,
      },
      {
        id: "preview-child1-tc-1",
        turnId: "preview-child1-turn-1",
        role: "assistant",
        kind: "tool-call",
        toolCallId: "child1-read-1",
        toolName: "read_file",
        content: JSON.stringify({ path: "source://drafts/hbs-study/sec3-sync.tex", startLine: 40, endLine: 112 }),
        createdAt: "2026-12-13T10:10:18.000Z",
        createdSeq: 2,
      },
      {
        id: "preview-child1-tr-1",
        turnId: "preview-child1-turn-1",
        role: "assistant",
        kind: "tool-result",
        toolCallId: "child1-read-1",
        toolName: "read_file",
        content: "已读取 73 行，定位到 Theorem 1（第 6 页）与 Corollary 3.2（第 8 页）。",
        createdAt: "2026-12-13T10:10:21.000Z",
        createdSeq: 3,
      },
      {
        id: "preview-child1-a-1",
        turnId: "preview-child1-turn-1",
        role: "assistant",
        phase: "finalAnswer",
        turnFinished: true,
        turnOutcome: "completed",
        turnStartedAtMs: 1_765_620_605_000,
        turnFinishedAtMs: 1_765_620_690_000,
        content: [
          "已完成 **UIST 2025 Section 3.2（p.6–p.8）** 定理核对：",
          "",
          "1. **Theorem 1（p.6）**：当保存基线 `B` 仅随显式保存推进、而人工确认态 `H` 仅随显式裁决更新时，任意重放顺序下 `S' = merge(B, S, H)` 均满足确定性收敛。",
          "2. **Corollary 3.2（p.8）**：离线编辑产生的多跳补丁不会静默覆盖未审阅的远端候选态。",
          "3. 已将对应的页码锚点同步补全到 `hbs-review.json` 与 `sec3-sync.tex`。",
        ].join("\n"),
        createdAt: "2026-12-13T10:11:30.000Z",
        createdSeq: 4,
      },
    ],
    turnChanges: {
      "preview-child1-turn-1": {
        ariaLabel: "子智能体文件变更审阅",
        title: "Edited 2 files",
        stats: { additions: 19, deletions: 4 },
        files: [
          {
            id: "preview-child1-file-1",
            label: "hbs-review.json",
            path: "source://notes/hbs-review.json",
            stats: { additions: 11, deletions: 2 },
            previewContent: "// hbs-review.json 更新了 Theorem 1 页码锚点（p.6）",
          },
          {
            id: "preview-child1-file-2",
            label: "sec3-sync.tex",
            path: "source://drafts/hbs-study/sec3-sync.tex",
            stats: { additions: 8, deletions: 2 },
            previewContent: "% sec3-sync.tex 补齐 Corollary 3.2 交叉引用与证明注记",
          },
        ],
      },
    },
  },
  [CHILD_WORKER_ID]: {
    id: CHILD_WORKER_ID,
    title: "三路合并边界用例排查",
    status: "running",
    isRunning: true,
    messages: [
      {
        id: "preview-child2-u-1",
        turnId: "preview-child2-turn-1",
        role: "user",
        content: "对照参考实现测试用例，核查离线冲突重放与未确认修订保留逻辑。",
        createdAt: "2026-12-13T10:12:02.000Z",
        createdSeq: 1,
      },
      {
        id: "preview-child2-r-1",
        turnId: "preview-child2-turn-1",
        role: "assistant",
        kind: "reasoning-summary",
        phase: "reasoning",
        streaming: true,
        content: "正在对比 offline-replay.test.ts 中第 4 组连续冲突用例，检查基线 B 回滚后的状态投影……",
        createdAt: "2026-12-13T10:12:08.000Z",
        createdSeq: 2,
      },
      {
        id: "preview-child2-tc-1",
        turnId: "preview-child2-turn-1",
        role: "assistant",
        kind: "tool-call",
        toolCallId: "child2-cmd-1",
        toolName: "exec_command",
        streaming: true,
        content: JSON.stringify({ command: "pnpm --filter @hbs/ref test -- offline-replay" }),
        createdAt: "2026-12-13T10:12:12.000Z",
        createdSeq: 3,
      },
    ],
  },
  [CHILD_RECOVERY_ID]: {
    id: CHILD_RECOVERY_ID,
    title: "第 3 节修订锚点核验",
    status: "recovery_required",
    isRunning: false,
    messages: [
      {
        id: "preview-child3-u-1",
        turnId: "preview-child3-turn-1",
        role: "user",
        content: "检查 sec3-sync.tex 中待更新的节号与公式编号是否一致。",
        createdAt: "2026-12-13T10:13:02.000Z",
        createdSeq: 1,
      },
      {
        id: "preview-child3-fail-1",
        turnId: "preview-child3-turn-1",
        role: "assistant",
        failure: true,
        turnFinished: true,
        turnOutcome: "interrupted",
        failureDiagnosticText: "code=CHILD_RECOVERY_REQUIRED childId=33333333-3333-4333-8333-333333333333 stage=tool_receipt",
        content: "子智能体在写入锚点摘要前连接中断，已保留上下文快照，等待主对话决定恢复或重新派发。",
        createdAt: "2026-12-13T10:13:19.000Z",
        createdSeq: 2,
      },
    ],
  },
};

function createCompletedGoals(): readonly AgentConversationGoalHistoryRecord[] {
  const now = Date.now();
  return [
    {
      id: "preview-goal-hist-1",
      conversationId: CONV_MAIN_ID,
      objective: "核对 UIST 2025 Theorem 1 在离线双端编辑下的三路合并收敛性条件，并补齐 Section 3.2 的边界证明与状态符号表",
      summary: "已完成 Theorem 1 核验并将候选修订写入 hbs-review.json。",
      tokensUsed: 42_600,
      timeUsedSeconds: 198,
      continuationCount: 2,
      createdAtMs: now - 52 * 60_000,
      completedAtMs: now - 48 * 60_000,
    },
    {
      id: "preview-goal-hist-2",
      conversationId: CONV_MAIN_ID,
      objective: "整理本地资料目录中 6 篇 CRDT 与 Operational Transformation 对比论文的 BibTeX 条目与页码锚点",
      summary: "已归档 6 篇论文引用条目并标注对照页码。",
      tokensUsed: 28_400,
      timeUsedSeconds: 125,
      continuationCount: 1,
      createdAtMs: now - 3 * 3600_000,
      completedAtMs: now - 2 * 3600_000 - 40 * 60_000,
    },
    {
      id: "preview-goal-hist-3",
      conversationId: CONV_MAIN_ID,
      objective: "校验第 2 节相关工作段落中的术语一致性（基线态 B、人工确认态 H、候选态 S'）",
      summary: "全节术语已与 HBS 规范对齐，无冲突表述。",
      tokensUsed: 11_800,
      timeUsedSeconds: 54,
      continuationCount: 0,
      createdAtMs: now - 28 * 3600_000,
      completedAtMs: now - 27 * 3600_000 - 50 * 60_000,
    },
  ];
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createMemoryConfirmationPreferences(): ConversationDeleteConfirmationPreferences {
  let skip = false;
  return {
    shouldSkip: () => skip,
    setSkipToday: (next) => {
      skip = next;
    },
  };
}

interface MockConversationStore {
  readonly listSnapshot: () => readonly AgentConversationSummary[];
  readonly getById: (id: string) => AgentConversationSummary | undefined;
  readonly addConversation: (summary: AgentConversationSummary) => void;
  readonly catalog: AgentCatalogGateway;
  readonly metadata: AgentMetadataGateway;
  readonly archives: AgentArchiveGateway;
  readonly search: AgentSearchGateway;
  readonly deletions: AgentDeletionGateway;
  readonly batchDeletions: AgentDeletionBatchGateway;
  readonly exports: AgentConversationExportGateway;
}

function createMockConversationStore(): MockConversationStore {
  let rows: AgentConversationSummary[] = [...INITIAL_CONVERSATIONS];
  let fence = 1;
  const renameProofs = new Map<string, AgentRenameProof>();
  const archiveProofs = new Map<string, AgentArchiveProof>();
  const deletionProofs = new Map<string, AgentDeletionProof>();
  const activityListeners = new Set<() => void>();

  const nextFence = (): string => String(fence++);

  const findRow = (id: string): AgentConversationSummary | undefined =>
    rows.find((row) => row.id.toLowerCase() === id.toLowerCase());

  const filterScope = (archived: boolean, internal?: boolean): AgentConversationSummary[] =>
    rows
      .filter((row) => row.archived === archived && Boolean(row.internal) === Boolean(internal))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const catalog: AgentCatalogGateway = {
    async activity() {
      return rows
        .filter((row) => row.id === CONV_RUNNING_ID && !row.archived)
        .map((row) => ({ id: row.id, internal: Boolean(row.internal) }));
    },
    async subscribeActivity(changed) {
      activityListeners.add(changed);
      return () => {
        activityListeners.delete(changed);
      };
    },
    async list(request): Promise<AgentCatalogPage> {
      const conversations = filterScope(request.archived, request.internal).slice(0, request.limit);
      return { schemaVersion: 1, conversations, next: null };
    },
    async rename(request) {
      const existing = renameProofs.get(request.operationId);
      if (existing) {
        return { ...existing, replayed: true };
      }
      const target = findRow(request.id);
      if (!target) {
        throw "notFound";
      }
      const now = new Date().toISOString();
      rows = rows.map((row) =>
        row.id === target.id ? { ...row, title: request.title.trim(), updatedAt: now } : row,
      );
      const proof: AgentRenameProof = {
        schemaVersion: 1,
        operationId: request.operationId.toLowerCase(),
        conversationId: target.id,
        family: AGENT_RENAME_FAMILY,
        epoch: MOCK_EPOCH,
        sqlFence: nextFence(),
        replayed: false,
        result: null,
      };
      renameProofs.set(request.operationId, proof);
      return proof;
    },
    async renameStatus(request) {
      const proof = renameProofs.get(request.operationId);
      return {
        schemaVersion: 1,
        operationId: request.operationId.toLowerCase(),
        conversationId: request.id.toLowerCase(),
        status: proof
          ? { type: "committed", proof }
          : { type: "noSqlReceipt", epoch: MOCK_EPOCH, sqlFence: nextFence(), closed: true },
      };
    },
  };

  const metadata: AgentMetadataGateway = {
    async read(request) {
      const found = findRow(request.id);
      if (!found) {
        throw "notFound";
      }
      return found;
    },
  };

  const archives: AgentArchiveGateway = {
    async setArchived(request) {
      const existing = archiveProofs.get(request.operationId);
      if (existing) {
        return { ...existing, replayed: true };
      }
      const target = findRow(request.id);
      if (!target) {
        throw "notFound";
      }
      const now = new Date().toISOString();
      rows = rows.map((row) =>
        row.id === target.id ? { ...row, archived: request.archived, updatedAt: now } : row,
      );
      const proof: AgentArchiveProof = {
        schemaVersion: 1,
        operationId: request.operationId.toLowerCase(),
        conversationId: target.id,
        family: AGENT_ARCHIVE_FAMILY,
        epoch: MOCK_EPOCH,
        sqlFence: nextFence(),
        replayed: false,
        result: null,
      };
      archiveProofs.set(request.operationId, proof);
      return proof;
    },
    async archiveStatus(request) {
      const proof = archiveProofs.get(request.operationId);
      return {
        schemaVersion: 1,
        operationId: request.operationId.toLowerCase(),
        conversationId: request.id.toLowerCase(),
        status: proof
          ? { type: "committed", proof }
          : { type: "noSqlReceipt", epoch: MOCK_EPOCH, sqlFence: nextFence(), closed: true },
      };
    },
  };

  const search: AgentSearchGateway = {
    async search(request) {
      const needle = request.term.trim().toLowerCase();
      const hits: AgentSearchHit[] = filterScope(request.scope.archived, request.scope.internal)
        .filter((row) => row.title.toLowerCase().includes(needle))
        .slice(0, request.scope.limit)
        .map((conversation) => ({
          conversation,
          excerpt: conversation.title,
          itemId: null,
          turnId: null,
          startSeq: null,
          completed: true,
        }));
      return { schemaVersion: 1, hits, next: null };
    },
  };

  const deletions: AgentDeletionGateway = {
    async delete(request) {
      const target = findRow(request.conversationId);
      if (target) {
        rows = rows.filter((row) => row.id !== target.id);
      }
      const proof: AgentDeletionProof = {
        schemaVersion: 1,
        operationId: request.requestId.toLowerCase(),
        conversationId: request.conversationId.toLowerCase(),
        family: AGENT_DELETION_FAMILY,
        epoch: MOCK_EPOCH,
        sqlFence: nextFence(),
        replayed: false,
        result: null,
      };
      deletionProofs.set(request.requestId, proof);
      return {
        schemaVersion: 1,
        requestId: request.requestId.toLowerCase(),
        conversationId: request.conversationId.toLowerCase(),
      };
    },
    async status(request) {
      const proof = deletionProofs.get(request.requestId);
      return {
        schemaVersion: 1,
        operationId: request.requestId.toLowerCase(),
        conversationId: request.conversationId.toLowerCase(),
        status: proof
          ? { type: "committed", proof }
          : { type: "noSqlReceipt", epoch: MOCK_EPOCH, sqlFence: nextFence(), closed: true },
      };
    },
  };

  const batchDeletions: AgentDeletionBatchGateway = {
    async deleteBatch(requests) {
      const results: AgentDeletionBatchResult[] = requests.map((request) => {
        rows = rows.filter((row) => row.id.toLowerCase() !== request.conversationId.toLowerCase());
        return {
          requestId: request.requestId.toLowerCase(),
          conversationId: request.conversationId.toLowerCase(),
          status: "deleted",
          cleanupPending: false,
        };
      });
      return { schemaVersion: 1, results };
    },
  };

  const exports: AgentConversationExportGateway = {
    async snapshot(conversationId): Promise<AgentConversationExport> {
      const target = findRow(conversationId);
      if (!target) {
        throw "notFound";
      }
      return {
        format: "research-assistant.conversation",
        schemaVersion: 1,
        conversation: {
          id: target.id,
          title: target.title,
          archived: target.archived,
          createdAt: target.createdAt,
          updatedAt: target.updatedAt,
        },
        watermark: target.durableCount,
        turns: [],
      };
    },
    async download(conversationId): Promise<AgentConversationDownload> {
      const target = findRow(conversationId);
      if (!target) {
        throw "notFound";
      }
      return {
        schemaVersion: 1,
        conversationId: target.id,
        watermark: target.durableCount,
        destinationPath: `/Users/preview/Downloads/${target.id.slice(-4)}-${target.title}.json`,
        byteSize: 4096,
      };
    },
  };

  return {
    listSnapshot: () => rows,
    getById: findRow,
    addConversation: (summary) => {
      rows = [summary, ...rows];
    },
    catalog,
    metadata,
    archives,
    search,
    deletions,
    batchDeletions,
    exports,
  };
}

function makePreviewConversationId(sequence: number): string {
  const hex = (0x200 + sequence).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

/**
 * Renders the real production chat window (`AgentCanvasShell` + `AgentCanvasHost`
 * + `BoundConversationList` + `AgentPanel` + `AgentChangeSummary` + `AgentTaskStack`)
 * inside a contained preview box, driven purely by in-memory mock data and gateways.
 */
export function CustomAgentChatPreview(): React.JSX.Element {
  const conversationStore = useMemo(() => createMockConversationStore(), []);
  const deletionRecoveryStorage = useMemo(() => createMemoryStorage(), []);
  const deletionConfirmationPreferences = useMemo(() => createMemoryConfirmationPreferences(), []);
  const forceDeletionConfirmationPreferences = useMemo(() => createMemoryConfirmationPreferences(), []);
  const completedGoals = useMemo(() => createCompletedGoals(), []);
  const newConversationSeqRef = useRef(0);

  const [selectedConversationId, setSelectedConversationId] = useState<string>(CONV_MAIN_ID);
  const [catalogRefreshToken, setCatalogRefreshToken] = useState(0);
  const [messagesByConversation, setMessagesByConversation] = useState<Readonly<Record<string, readonly AgentMessage[]>>>(() => ({
    [CONV_MAIN_ID]: FULL_MESSAGES,
    [CONV_RUNNING_ID]: RUNNING_MESSAGES,
    [CONV_EMPTY_ID]: [],
    [CONV_ARCHIVED_ID]: ARCHIVED_MESSAGES,
    [CONV_INTERNAL_ID]: INTERNAL_MESSAGES,
  }));
  const [runningConversationIds, setRunningConversationIds] = useState<ReadonlySet<string>>(
    () => new Set([CONV_RUNNING_ID]),
  );
  const [activeSubagent, setActiveSubagent] = useState<ActiveSubagentView | null>(null);
  const [undoneTurns, setUndoneTurns] = useState<ReadonlySet<string>>(() => new Set());
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(true);
  const [goalMode, setGoalMode] = useState(true);
  const [goalText, setGoalText] = useState(
    "完成第 3 节三路合并收敛性定理证明核对、补齐离线冲突重放边界用例，并将最终引用与审阅结论同步写入 HBS 审阅笔记",
  );
  const [goalState, setGoalState] = useState<AgentGoalState>("running");
  const [goalVisible, setGoalVisible] = useState(true);
  const [queuedInputs, setQueuedInputs] = useState<readonly { readonly inputId: string; readonly text: string }[]>([
    { inputId: "preview-queue-1", text: "补齐 Table 1 的置信区间并核对 BibTeX 条目" },
    { inputId: "preview-queue-2", text: "生成本轮修改摘要并准备提交审阅" },
  ]);
  const [thinkingStartedAtMs] = useState(() => Date.now() - 4_200);

  const modelGateway = useMemo<AgentModelGateway>(() => {
    const openaiModels: readonly LlmModelDescriptor[] = [
      { id: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", description: "模拟 OpenAI 模型", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"], supportsFastMode: true },
      { id: "gpt-5.5", displayName: "GPT-5.5", description: "模拟 OpenAI 模型", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"], supportsFastMode: true },
    ];
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
      { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash", description: "", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: ["low", "medium", "high"] },
      { id: "gemma-4-31b-it", displayName: "Gemma 4 31B IT", description: "", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "high"] },
    ];
    const qwenModels: readonly LlmModelDescriptor[] = [
      "ZHIPU/GLM-5.3",
      "ZHIPU/GLM-5.3-Flash",
      "ZHIPU/GLM-5.3-FlashX",
      "ZHIPU/GLM-5.4",
      "antdigital/Ling-3.1-flash",
      "cmaas-glm-5.3",
      "cmaas-qwen3.8-flash",
      "deepseek-r1-distill-llama-70b",
      "deepseek-r1-distill-qwen-1.5b",
      "deepseek-v4-flash-0731",
      "deepseek-v4-pro",
      "qwen3.5-max",
      "qwen3.5-plus",
    ].map((id, index) => ({
      id,
      displayName: id,
      description: "",
      isDefault: index === 0,
      supportedReasoningEfforts: [],
    }));
    const configuration: LlmConfiguration = {
      providers: [
        {
          providerId: "openai",
          displayName: "ChatGPT / Codex",
          authMode: "chatgpt-login",
          protocol: "codex-cli",
          modelKinds: ["text", "vision"],
          defaultBaseUrls: [],
          baseUrl: "",
          usesDefaultBaseUrl: true,
          enabled: true,
          timeoutMs: 60_000,
          credentialConfigured: true,
        },
        {
          providerId: "gemini" as LlmProviderId,
          displayName: "Gemini API",
          authMode: "api-key",
          protocol: "openai-compatible",
          modelKinds: ["text", "embedding", "vision"],
          defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          usesDefaultBaseUrl: true,
          enabled: true,
          timeoutMs: 120_000,
          credentialConfigured: true,
        },
        {
          providerId: "qwen",
          displayName: "Qwen",
          authMode: "api-key",
          protocol: "openai-compatible",
          modelKinds: ["text", "vision"],
          defaultBaseUrls: ["https://dashscope.aliyuncs.com/compatible-mode/v1"],
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          usesDefaultBaseUrl: true,
          enabled: true,
          timeoutMs: 60_000,
          credentialConfigured: true,
        },
      ],
      defaultModels: [{
        routeKind: "default",
        routeId: "text",
        label: "文本模型",
        modelKind: "text",
        selection: { providerId: "openai", modelId: "gpt-5.6-terra", reasoningEffort: "medium" },
      }],
      useCases: [],
    };
    return {
      getLlmConfiguration: async () => configuration,
      fetchLlmProviderModels: async (providerId) => ({
        providerId,
        models: providerId === "openai"
          ? openaiModels
          : (providerId as string) === "gemini"
            ? geminiModels
            : qwenModels,
      }),
    };
  }, []);

  const selectedConversation = conversationStore.getById(selectedConversationId);
  const scenario: PreviewScenario =
    selectedConversationId === CONV_RUNNING_ID
      ? "running"
      : (messagesByConversation[selectedConversationId]?.length ?? 0) === 0
        ? "empty"
        : "full";

  const subagentSpec = activeSubagent ? CHILD_CONVERSATIONS[activeSubagent.childId] : undefined;
  const activeMessages = subagentSpec
    ? subagentSpec.messages
    : (messagesByConversation[selectedConversationId] ?? []);
  const activeChildTasks = subagentSpec
    ? []
    : selectedConversationId === CONV_MAIN_ID
      ? INITIAL_CHILD_TASKS
      : selectedConversationId === CONV_RUNNING_ID
        ? [INITIAL_CHILD_TASKS[1]!]
        : [];
  const activeCompletedGoals = subagentSpec
    ? []
    : selectedConversationId === CONV_MAIN_ID || selectedConversationId === CONV_RUNNING_ID
      ? completedGoals
      : [];
  const isRunning = subagentSpec
    ? subagentSpec.isRunning
    : runningConversationIds.has(selectedConversationId);
  const conversationTitle = subagentSpec
    ? subagentSpec.title
    : (selectedConversation?.title ?? "新对话");

  const activeTurnChanges = subagentSpec
    ? subagentSpec.turnChanges
    : selectedConversationId === CONV_MAIN_ID
      ? MAIN_TURN_CHANGES
      : undefined;

  const selectScenario = useCallback((nextScenario: PreviewScenario) => {
    setActiveSubagent(null);
    if (nextScenario === "full") {
      setSelectedConversationId(CONV_MAIN_ID);
    } else if (nextScenario === "running") {
      setSelectedConversationId(CONV_RUNNING_ID);
      setRunningConversationIds((prev) => new Set([...prev, CONV_RUNNING_ID]));
    } else {
      setSelectedConversationId(CONV_EMPTY_ID);
    }
    setOpen(true);
  }, []);

  const handleNewConversation = useCallback(() => {
    const seq = ++newConversationSeqRef.current;
    const id = makePreviewConversationId(seq);
    const now = new Date().toISOString();
    conversationStore.addConversation({
      id,
      title: `新建预览对话 ${seq}`,
      archived: false,
      durableCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    setMessagesByConversation((prev) => ({ ...prev, [id]: [] }));
    setActiveSubagent(null);
    setSelectedConversationId(id);
    setCatalogRefreshToken((v) => v + 1);
    setOpen(true);
  }, [conversationStore]);

  const handleSelectConversation = useCallback((id: string) => {
    setActiveSubagent(null);
    setSelectedConversationId(id);
    setOpen(true);
  }, []);

  const handleConversationDeleted = useCallback(
    (deletedId: string) => {
      setMessagesByConversation((prev) => {
        const next = { ...prev };
        delete next[deletedId];
        return next;
      });
      setActiveSubagent((prev) => (prev?.parentId === deletedId ? null : prev));
      setSelectedConversationId((current) => {
        if (current !== deletedId) return current;
        const fallback = conversationStore.listSnapshot().find((row) => row.id !== deletedId && !row.archived);
        return fallback?.id ?? CONV_EMPTY_ID;
      });
    },
    [conversationStore],
  );

  const handleOpenChildTask = useCallback(
    (childId: string) => {
      const normalized = childId.toLowerCase();
      const spec = CHILD_CONVERSATIONS[normalized];
      if (!spec) {
        notify.info(`打开子智能体轨迹：${childId.slice(0, 8)}`);
        return;
      }
      setActiveSubagent((prev) => ({
        childId: normalized,
        parentId: prev ? prev.parentId : selectedConversationId,
        parentTitle: prev ? prev.parentTitle : (selectedConversation?.title ?? "主对话"),
      }));
    },
    [selectedConversation?.title, selectedConversationId],
  );

  const handleGoalModeChange = useCallback((enabled: boolean) => {
    setGoalMode(enabled);
    if (enabled) {
      setGoalVisible(true);
      setGoalState("running");
    } else {
      setGoalState((prev) => (prev === "running" ? "paused" : prev));
    }
  }, []);

  const handleGoalAction = useCallback((action: "pause" | "resume" | "clear") => {
    if (action === "pause") {
      setGoalState("paused");
      setGoalMode(false);
      notify.info("已暂停当前目标");
      return;
    }
    if (action === "resume") {
      setGoalVisible(true);
      setGoalState("running");
      setGoalMode(true);
      notify.info("已恢复目标执行");
      return;
    }
    setGoalVisible(false);
    setGoalMode(false);
    notify.info("已清除当前目标");
  }, []);

  const renderTurnAttachment = useCallback(
    (turnId: string) => {
      const spec = activeTurnChanges?.[turnId];
      if (!spec) return null;
      const undone = undoneTurns.has(turnId);
      const items: readonly AgentChangeSummaryItem[] = spec.files.map((file) => ({
        id: file.id,
        identity: file.path,
        label: file.label,
        path: file.path,
        stats: file.stats,
        onOpen: () => {
          const opened = openTextDocument({
            id: `preview-diff:${file.id}`,
            path: file.path,
            title: file.label,
            content: file.previewContent,
            baseline: file.previewContent,
            save: async () => {
              notify.success(`已保存预览文件：${file.label}`);
            },
          });
          if (!opened) {
            notify.info(`预览变更文件：${file.path}`);
          }
        },
      }));
      return (
        <AgentChangeSummary
          title={spec.title}
          ariaLabel={spec.ariaLabel}
          stats={spec.stats}
          items={items}
          headerActions={
            <ControlHint content={undone ? "本轮文件变更已撤销" : "撤销本轮文件变更"} wrap>
              <button
                aria-label="Undo"
                className="agent-inline-diff-undo"
                type="button"
                disabled={undone}
                onClick={() => {
                  setUndoneTurns((prev) => new Set([...prev, turnId]));
                  notify.info("已撤销本轮预览变更（刷新或切换状态可重置）");
                }}
              >
                <Undo2 aria-hidden="true" size={14} />
                <span>{undone ? "已撤销" : "Undo"}</span>
              </button>
            </ControlHint>
          }
        />
      );
    },
    [activeTurnChanges, undoneTurns],
  );

  const readTurnAttachmentPaths = useCallback(
    (turnId: string): ReadonlySet<string> => {
      const spec = activeTurnChanges?.[turnId];
      return spec ? new Set(spec.files.map((file) => file.path)) : new Set<string>();
    },
    [activeTurnChanges],
  );

  const queueState = useMemo(
    () => ({
      queue: {
        schemaVersion: 1 as const,
        conversationId: selectedConversationId,
        resourceId: "workspace",
        revision: 1,
        paused: false,
        preparingInputId: null,
        inputs: queuedInputs,
      },
      editing: false,
      loading: false,
      uncertain: false,
      error: null,
    }),
    [queuedInputs, selectedConversationId],
  );

  const showTaskStack =
    !subagentSpec &&
    (selectedConversationId === CONV_MAIN_ID || selectedConversationId === CONV_RUNNING_ID) &&
    (goalVisible || queuedInputs.length > 0);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={!subagentSpec && scenario === "full" ? "default" : "ghost"}
            onClick={() => selectScenario("full")}
          >
            完整状态总览
          </Button>
          <Button
            size="xs"
            variant={!subagentSpec && scenario === "running" ? "default" : "ghost"}
            onClick={() => selectScenario("running")}
          >
            运行中 / 流式态
          </Button>
          <Button
            size="xs"
            variant={!subagentSpec && scenario === "empty" ? "default" : "ghost"}
            onClick={() => selectScenario("empty")}
          >
            空会话欢迎态
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">真实生产聊天窗 · Mock 数据</Badge>
          {!open ? (
            <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
              重新展开面板
            </Button>
          ) : null}
        </div>
      </div>

      <div
        className="relative h-[720px] w-full overflow-hidden rounded-xl border border-border bg-muted/25"
        style={{ transform: "translateZ(0)" }}
      >
        <AgentCanvasShell placement="contained" reconcileEvidence={async () => undefined}>
          <AgentCanvasHost
            open={open}
            onOpenChange={setOpen}
            onNewConversation={handleNewConversation}
            selectedId={activeSubagent ? activeSubagent.parentId : selectedConversationId}
            onSelect={(id) => handleSelectConversation(id)}
            onArchive={() => setCatalogRefreshToken((v) => v + 1)}
            onDeleted={handleConversationDeleted}
            conversations={
              <BoundConversationList
                binding={PREVIEW_BINDING}
                selectedId={activeSubagent ? activeSubagent.parentId : selectedConversationId}
                onCreate={handleNewConversation}
                onSelect={(id) => handleSelectConversation(id)}
                onArchiveChange={() => setCatalogRefreshToken((v) => v + 1)}
                onDeleted={handleConversationDeleted}
                onRefreshSelected={() => setCatalogRefreshToken((v) => v + 1)}
                refreshToken={catalogRefreshToken}
                catalog={conversationStore.catalog}
                metadata={conversationStore.metadata}
                archives={conversationStore.archives}
                search={conversationStore.search}
                deletions={conversationStore.deletions}
                batchDeletions={conversationStore.batchDeletions}
                exports={conversationStore.exports}
                deletionRecoveryStorage={deletionRecoveryStorage}
                deletionConfirmationPreferences={deletionConfirmationPreferences}
                forceDeletionConfirmationPreferences={forceDeletionConfirmationPreferences}
              />
            }
          >
            {({ headerControls, showLauncher }) => (
              <AgentPanel
                independentContext
                defaultSize="wide"
                open={open}
                onOpenChange={setOpen}
                showLauncher={showLauncher}
                dismissOnOutsideClick={false}
                headerControls={
                  activeSubagent ? (
                    <>
                      {headerControls}
                      <div className="agent-header-actions">
                        <ControlHint content={`返回主对话：${activeSubagent.parentTitle}`}>
                          <button
                            type="button"
                            aria-label={`返回主对话：${activeSubagent.parentTitle}`}
                            onClick={() => setActiveSubagent(null)}
                          >
                            <ArrowLeft size={16} aria-hidden="true" />
                          </button>
                        </ControlHint>
                      </div>
                    </>
                  ) : (
                    headerControls
                  )
                }
                conversationTitle={conversationTitle}
                messages={activeMessages}
                childTasks={activeChildTasks}
                completedGoals={activeCompletedGoals}
                onOpenChildTask={handleOpenChildTask}
                turnAttachment={renderTurnAttachment}
                turnAttachmentPaths={readTurnAttachmentPaths}
                goalMode={goalMode}
                goalModeAllowed={!subagentSpec}
                onGoalModeChange={handleGoalModeChange}
                onGoalAction={handleGoalAction}
                isRunning={isRunning}
                {...(isRunning
                  ? {
                      thinkingStartedAtMs,
                      onCancel: () => {
                        if (subagentSpec) {
                          setActiveSubagent(null);
                          notify.info("已返回主对话");
                          return;
                        }
                        setRunningConversationIds((prev) => {
                          const next = new Set(prev);
                          next.delete(selectedConversationId);
                          return next;
                        });
                        notify.info("已停止当前流式生成预览");
                      },
                      onSteer: (text: string) => {
                        notify.info(`已发送中途引导（Steer）：${text}`);
                        setDraft("");
                      },
                    }
                  : {})}
                onQueue={(text) => {
                  const trimmed = text.trim();
                  if (!trimmed) return;
                  setQueuedInputs((prev) => [...prev, { inputId: `preview-queue-${Date.now()}`, text: trimmed }]);
                  setDraft("");
                  notify.success("已加入输入队列");
                }}
                activePath="source://notes/hbs-review.md"
                sourceRetrievalAvailable
                modelGateway={modelGateway}
                contextUsage={{
                  inputTokens: 84_200,
                  contextWindowTokens: 128_000,
                  measurement: "estimated",
                }}
                composerAccessory={
                  showTaskStack ? (
                    <AgentTaskStack
                      {...(queuedInputs.length > 0
                        ? {
                            queue: {
                              state: queueState,
                              disabled: false,
                              onEdit: async (edit) => {
                                if (edit.type === "remove") {
                                  setQueuedInputs((prev) => prev.filter((item) => item.inputId !== edit.inputId));
                                } else if (edit.type === "update") {
                                  setQueuedInputs((prev) =>
                                    prev.map((item) =>
                                      item.inputId === edit.inputId ? { ...item, text: edit.text } : item,
                                    ),
                                  );
                                }
                                return true;
                              },
                              onEditInComposer: async (item) => {
                                setDraft(item.text);
                                setQueuedInputs((prev) => prev.filter((x) => x.inputId !== item.inputId));
                                notify.info("已载入输入框，可直接编辑后重新发送");
                                return true;
                              },
                              onReload: () => {
                                notify.info("已刷新队列状态");
                              },
                              onRetry: () => {
                                notify.info("已重试队列发送");
                              },
                            },
                          }
                        : {})}
                      {...(goalVisible
                        ? {
                            goal: {
                              text: goalText,
                              state: goalState,
                              onToggle: () => {
                                setGoalState((prev) => {
                                  const next = prev === "running" ? "paused" : "running";
                                  setGoalMode(next === "running");
                                  return next;
                                });
                              },
                              onOpenEditor: () => {
                                const opened = openTextDocument({
                                  id: "goal:preview",
                                  path: "目标 · 离线块同步文献核对.md",
                                  title: "目标 · 离线块同步文献核对",
                                  content: goalText,
                                  baseline: goalText,
                                  save: async (content) => {
                                    const next = content.trim();
                                    if (!next) {
                                      throw new Error("目标内容不能为空。");
                                    }
                                    setGoalText(next);
                                    notify.success("已更新目标内容");
                                  },
                                });
                                if (!opened) {
                                  notify.info("在完整工作台中将打开通用编辑器标签页编辑目标");
                                }
                              },
                              onDelete: () => {
                                setGoalVisible(false);
                                setGoalMode(false);
                                notify.info("已移除预览目标（可在 + 菜单重新开启目标模式）");
                              },
                            },
                          }
                        : {})}
                    />
                  ) : null
                }
                draft={draft}
                onDraftChange={setDraft}
                onSubmit={(text, options) => {
                  const trimmed = text.trim();
                  if (!trimmed) return;
                  if (subagentSpec) {
                    notify.info(`子智能体预览为只读回放，点击左上角返回主对话后再发送`);
                    return false;
                  }
                  const now = Date.now();
                  if (options.goalMode) {
                    setGoalMode(true);
                    setGoalVisible(true);
                    setGoalState("running");
                    if (options.replaceGoal) {
                      setGoalText(trimmed);
                    }
                  }
                  const targetConversationId = selectedConversationId;
                  setMessagesByConversation((prev) => {
                    const current = prev[targetConversationId] ?? [];
                    return {
                      ...prev,
                      [targetConversationId]: [
                        ...current,
                        {
                          id: `preview-u-${now}`,
                          turnId: `preview-turn-${now}`,
                          role: "user",
                          content: trimmed,
                          createdAt: new Date(now).toISOString(),
                          createdSeq: current.length + 1,
                        },
                        {
                          id: `preview-a-${now}`,
                          turnId: `preview-turn-${now}`,
                          role: "assistant",
                          phase: "finalAnswer",
                          turnFinished: true,
                          turnOutcome: "completed",
                          content: `（模拟回复）已收到「${trimmed}」。此预览直接挂载真实生产聊天窗（\`AgentCanvasShell\` + \`AgentPanel\`），仅以内存 Mock 数据驱动。`,
                          createdAt: new Date(now + 200).toISOString(),
                          createdSeq: current.length + 2,
                        },
                      ],
                    };
                  });
                  setDraft("");
                  notify.info("已发送至真实生产聊天窗预览（纯内存 Mock）");
                }}
              />
            )}
          </AgentCanvasHost>
        </AgentCanvasShell>
      </div>
    </div>
  );
}
