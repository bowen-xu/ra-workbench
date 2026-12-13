import { useMemo, useState } from "react";
import type { AgentChildTaskSummary, AgentUserInput } from "@research-assistant/core/agent";
import type { AgentMessage } from "../../../core/contracts/agentMessage";
import { AgentPanel } from "../../../core/features/agent/presentation/AgentPanel";
import { AgentTaskStack, type AgentGoalState } from "../../../core/features/agent/presentation/AgentTaskStack";
import { notify } from "../../../core/services/notifications";
import { Badge, Button } from "../../../core/ui";
import { createDemoAgentModelGateway } from "../agent/DemoAgentModelGateway";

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
      targets: [{ path: "source://notes/hbs-review.md" }],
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
      targets: [
        {
          path: "source://notes/hbs-review.md",
          name: "HBS 审阅笔记",
          status: "applied",
          message: "已写入 Theorem 1 出处与三路合并状态对比表",
        },
        {
          path: "source://drafts/hbs-study/sec3-sync.tex",
          name: "sec3-sync.tex",
          status: "applied",
          message: "已同步更新第 3.2 节引用锚点",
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

  const modelGateway = useMemo(() => {
    const demo = createDemoAgentModelGateway();
    demo.setMode("openai");
    return demo.gateway;
  }, []);

  const activeMessages = scenario === "full" ? messages : scenario === "running" ? RUNNING_MESSAGES : [];
  const activeChildTasks = scenario === "empty" ? [] : INITIAL_CHILD_TASKS;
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
          onOpenChildTask={(id) => notify.info(`打开子任务会话：${id.slice(0, 8)}`)}
          onResumeChildTask={(id) => notify.success(`已触发恢复子任务：${id.slice(0, 8)}`)}
          onReconcileChildTask={(id) => notify.info(`已重新核对子任务终态：${id.slice(0, 8)}`)}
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
