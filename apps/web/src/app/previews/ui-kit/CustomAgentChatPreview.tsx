import { useMemo, useState } from "react";
import type { AgentChildTaskSummary, AgentUserInput } from "@research-assistant/core/agent";
import type { AgentMessage } from "../../../core/contracts/agentMessage";
import { AgentPanel } from "../../../core/features/agent/presentation/AgentPanel";
import { AgentTaskStack, type AgentGoalState } from "../../../core/features/agent/presentation/AgentTaskStack";
import { notify } from "../../../core/services/notifications";
import type { LlmConfiguration, LlmModelDescriptor, LlmProviderId } from "@research-assistant/core/ai";
import type { AgentModelGateway } from "../../../core/features/agent/AgentModelControl";
import { Badge, Button } from "../../../core/ui";

type PreviewScenario = "full" | "running" | "empty";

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
      agentId: "11111111-1111-4111-8111-111111111111",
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
      agentId: "22222222-2222-4222-8222-222222222222",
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
      agentId: "33333333-3333-4333-8333-333333333333",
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
      ids: [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ],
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
          agentId: "11111111-1111-4111-8111-111111111111",
          title: "HBS 收敛定理核对 (p.1–12)",
          status: "completed",
          focusSummary: "[2025] Hierarchical Block Sync.pdf",
          modelCalls: 3,
          toolCalls: 5,
          output: "已确认 Section 3.2 Theorem 1（p.6）：当落盘基线 `B` 与人工确认态 `H` 解耦时，三路合并具备确定性收敛。",
        },
        {
          agentId: "22222222-2222-4222-8222-222222222222",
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
    content: "已完成定理核对与参考实现测试，现在将出处与收敛条件以候选补丁方式写入 `hbs-review.md`。",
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
    conversationId: "preview-conv-1",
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
    conversationId: "preview-conv-1",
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
      "  return base.hash === remote.hash ? { status: \"clean\", value: human } : threeWayMerge(base, remote, human);",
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

const RUNNING_MESSAGES: readonly AgentMessage[] = [
  {
    id: "run-u-1",
    turnId: "run-turn-1",
    role: "user",
    content: "继续扫描第 4 节实验表格，核对消融实验数据与正文的引用是否一致。",
    createdAt: "2026-12-13T10:20:00.000Z",
    createdSeq: 1,
  },
  {
    id: "run-r-1",
    turnId: "run-turn-1",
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
    turnId: "run-turn-1",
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
    turnId: "run-turn-1",
    role: "assistant",
    kind: "tool-result",
    toolCallId: "run-call-spawn-1",
    toolName: "research_spawn_agent",
    content: JSON.stringify({
      agentId: "22222222-2222-4222-8222-222222222222",
      title: "三路合并边界用例排查",
      agentType: "worker",
      focusSummary: "hbs-review.md",
    }),
    createdAt: "2026-12-13T10:20:01.600Z",
    createdSeq: 2.6,
  },
  {
    id: "run-tc-wait-1",
    turnId: "run-turn-1",
    role: "assistant",
    kind: "tool-call",
    toolCallId: "run-call-wait-1",
    toolName: "research_wait_agent",
    streaming: true,
    content: JSON.stringify({
      ids: ["22222222-2222-4222-8222-222222222222"],
    }),
    createdAt: "2026-12-13T10:20:01.800Z",
    createdSeq: 2.7,
  },
  {
    id: "run-tc-1",
    turnId: "run-turn-1",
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

const INITIAL_CHILD_TASKS: readonly AgentChildTaskSummary[] = [
  {
    schemaVersion: 1,
    childConversationId: "11111111-1111-4111-8111-111111111111",
    parentConversationId: "preview-conv-1",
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
    childConversationId: "22222222-2222-4222-8222-222222222222",
    parentConversationId: "preview-conv-1",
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
    childConversationId: "33333333-3333-4333-8333-333333333333",
    parentConversationId: "preview-conv-1",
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

/** Renders the untouched production AgentPanel inside an isolated containing block
 * with full mock coverage of its real UI states for side-by-side inspection in /?preview=ui-kit. */
export function CustomAgentChatPreview(): React.JSX.Element {
  const [scenario, setScenario] = useState<PreviewScenario>("full");
  const [messages, setMessages] = useState<readonly AgentMessage[]>(FULL_MESSAGES);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(true);
  const [goalText, setGoalText] = useState("完成第 3 节收敛性证明核对并更新 HBS 审阅笔记");
  const [goalState, setGoalState] = useState<AgentGoalState>("running");
  const [goalVisible, setGoalVisible] = useState(true);
  const [queuedInputs, setQueuedInputs] = useState<readonly { readonly inputId: string; readonly text: string }[]>([
    { inputId: "queue-1", text: "补齐 Table 1 的置信区间并核对 BibTeX 条目" },
    { inputId: "queue-2", text: "生成本轮修改摘要并准备提交审阅" },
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

  const activeMessages = scenario === "full" ? messages : scenario === "running" ? RUNNING_MESSAGES : [];
  const activeChildTasks = scenario === "empty" ? [] : scenario === "running" ? [INITIAL_CHILD_TASKS[1]!] : INITIAL_CHILD_TASKS;
  const isRunning = scenario === "running";

  const queueState = useMemo(
    () => ({
      queue: {
        schemaVersion: 1 as const,
        conversationId: "preview-conv-1",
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
    [queuedInputs],
  );

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={scenario === "full" ? "default" : "ghost"}
            onClick={() => setScenario("full")}
          >
            完整状态总览
          </Button>
          <Button
            size="xs"
            variant={scenario === "running" ? "default" : "ghost"}
            onClick={() => setScenario("running")}
          >
            运行中 / 流式态
          </Button>
          <Button
            size="xs"
            variant={scenario === "empty" ? "default" : "ghost"}
            onClick={() => setScenario("empty")}
          >
            空会话欢迎态
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">生产 AgentPanel 原树</Badge>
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
        <AgentPanel
          independentContext
          open={open}
          onOpenChange={setOpen}
          showLauncher
          dismissOnOutsideClick={false}
          conversationTitle="离线块同步文献核对（生产聊天窗）"
          messages={activeMessages}
          childTasks={activeChildTasks}
          onOpenChildTask={(id) => notify.info(`打开子智能体轨迹：${id.slice(0, 8)}`)}
          isRunning={isRunning}
          {...(isRunning
            ? {
                thinkingStartedAtMs,
                onCancel: () => {
                  setScenario("full");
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
            setQueuedInputs((prev) => [...prev, { inputId: `queue-${Date.now()}`, text: trimmed }]);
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
            scenario !== "empty" && (goalVisible || queuedInputs.length > 0) ? (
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
                        statusDescription: "当前处于预览模式，点击暂停/编辑可验证真实弹窗与状态点。",
                        onToggle: () =>
                          setGoalState((prev) => (prev === "running" ? "paused" : "running")),
                        onEdit: (next) => {
                          setGoalText(next);
                          notify.success("已更新目标内容");
                        },
                        onDelete: () => {
                          setGoalVisible(false);
                          notify.info("已移除预览目标（刷新可恢复）");
                        },
                      },
                    }
                  : {})}
              />
            ) : null
          }
          draft={draft}
          onDraftChange={setDraft}
          onSubmit={(text) => {
            const trimmed = text.trim();
            if (!trimmed) return;
            const now = Date.now();
            setScenario("full");
            setMessages((prev) => [
              ...prev,
              {
                id: `preview-u-${now}`,
                turnId: `preview-turn-${now}`,
                role: "user",
                content: trimmed,
                createdAt: new Date(now).toISOString(),
                createdSeq: prev.length + 1,
              },
              {
                id: `preview-a-${now}`,
                turnId: `preview-turn-${now}`,
                role: "assistant",
                phase: "finalAnswer",
                turnFinished: true,
                turnOutcome: "completed",
                content: `（生产聊天窗预览模拟回复）已收到「${trimmed}」。此预览直接挂载生产 \`AgentPanel\`，未改动其原有设计。`,
                createdAt: new Date(now + 200).toISOString(),
                createdSeq: prev.length + 2,
              },
            ]);
            setDraft("");
            notify.info("已发送至生产聊天窗预览（纯本地 Mock）");
          }}
        />
      </div>
    </div>
  );
}
