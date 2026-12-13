import { useRef, useState } from "react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  Code2Icon,
  CopyIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PaperclipIcon,
  RefreshCwIcon,
  RouteIcon,
  SparklesIcon,
  TerminalIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { notify } from "../../../core/services/notifications";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
  Badge,
  Bubble,
  BubbleContent,
  Button,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
  Marker,
  MarkerContent,
  Message,
  MessageContent,
  MessageFooter,
  Progress,
  Tabs,
  TabsList,
  TabsTrigger,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
  UiPopover,
  UiSelect,
  UiTooltip,
} from "../../../core/ui";

/* -------------------------------------------------------------------------- */
/* Official shadcn/ui AI Elements Patterns (21 Patterns + Official Primitives) */
/* Built directly from installed Trace, Bubble, Message, Attachment,           */
/* CodeBlock, Marker, Item, InputGroup, Progress, and Empty primitives.        */
/* -------------------------------------------------------------------------- */

interface FileNode {
  readonly type: "folder" | "file";
  readonly name: string;
  readonly path: string;
  readonly children?: readonly FileNode[];
}

const FILE_TREE_DATA: readonly FileNode[] = [
  {
    type: "folder",
    name: "draft",
    path: "draft",
    children: [
      {
        type: "folder",
        name: "sections",
        path: "draft/sections",
        children: [
          { type: "file", name: "sec2-related-work.tex", path: "draft/sections/sec2-related-work.tex" },
          { type: "file", name: "sec3-hbs-sync.tex", path: "draft/sections/sec3-hbs-sync.tex" },
          { type: "file", name: "sec4-evaluation.tex", path: "draft/sections/sec4-evaluation.tex" },
        ],
      },
      { type: "file", name: "references.bib", path: "draft/references.bib" },
    ],
  },
];

const SUGGESTIONS = [
  "对比两篇论文的冲突消解复杂度",
  "生成可插入 Related Work 的一段综述",
  "列出尚未验证的实验假设",
] as const;

const CITATION_SOURCES = {
  uist: {
    host: "uist.acm.org",
    title: "Hierarchical Block Sync · Theorem 1 (p.6)",
    description:
      "Deterministic convergence holds whenever the persisted baseline B is preserved separately from human-confirmed state H.",
    url: "source://pdf/uist-2025/p6",
  },
  hbs: {
    host: "local.notes",
    title: "HBS 三路合并审阅笔记",
    description: "保存（Save）只推进基线 B，不等于人工确认（Keep），未确认远端修订不会被静默覆盖。",
    url: "source://notes/hbs-review.md",
  },
} as const;

function InlineCitationChip({ source }: { readonly source: (typeof CITATION_SOURCES)[keyof typeof CITATION_SOURCES] }) {
  return (
    <UiPopover
      triggerRender={<Button variant="secondary" size="xs" className="mx-0.5 align-baseline" />}
      trigger={source.host}
      className="flex w-64 flex-col gap-1 p-3"
    >
      <div className="font-medium text-foreground">{source.title}</div>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">{source.description}</p>
      <button
        type="button"
        onClick={() => notify.info(`跳转来源：${source.url}`)}
        className="mt-0.5 w-fit cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {source.url}
      </button>
    </UiPopover>
  );
}

function ContextUsageButton() {
  const usage = { input: 62_400, output: 14_200, reasoning: 7_600, limit: 200_000 };
  const used = usage.input + usage.output + usage.reasoning;
  const percent = Math.round((used / usage.limit) * 100);
  const formatTokens = (value: number) => `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  const rows = [
    { label: "Input", value: usage.input },
    { label: "Output", value: usage.output },
    { label: "Reasoning", value: usage.reasoning },
  ];

  return (
    <UiPopover
      placement="top-end"
      triggerRender={<Button variant="outline" size="sm" />}
      trigger={`${percent}% context`}
      className="flex w-64 flex-col gap-3 p-3"
    >
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">Context</span>
        <span className="text-muted-foreground tabular-nums">
          {formatTokens(used)} / {formatTokens(usage.limit)}
        </span>
      </div>
      <Progress value={percent} aria-label="Context used" />
      <div className="flex flex-col gap-1 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3">
            <span className="text-muted-foreground">{row.label}</span>
            <span className="tabular-nums">{formatTokens(row.value)}</span>
          </div>
        ))}
      </div>
    </UiPopover>
  );
}

function FileTreeNode({
  node,
  selected,
  onSelect,
}: {
  readonly node: FileNode;
  readonly selected: string;
  readonly onSelect: (path: string) => void;
}) {
  if (node.type === "folder") {
    return (
      <Collapsible defaultOpen className="group/folder">
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start font-normal aria-expanded:bg-transparent aria-expanded:hover:bg-muted dark:aria-expanded:hover:bg-muted/50"
          >
            <ChevronRightIcon className="transition-transform group-data-[state=open]/folder:rotate-90" />
            <FolderIcon />
            {node.name}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="ml-4 flex flex-col">
            {node.children?.map((child) => (
              <FileTreeNode key={child.path} node={child} selected={selected} onSelect={onSelect} />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <Button
      variant="ghost"
      size="sm"
      className={`w-full justify-start font-normal ${selected === node.path ? "bg-accent text-accent-foreground" : ""}`}
      aria-current={selected === node.path ? "true" : undefined}
      onClick={() => onSelect(node.path)}
    >
      <FileIcon />
      {node.name}
    </Button>
  );
}

export function AiElementsShowcase(): React.JSX.Element {
  const [subTab, setSubTab] = useState<"chat" | "agentic" | "artifacts">("chat");
  const [showEmpty, setShowEmpty] = useState(false);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<readonly { readonly id: string; readonly name: string }[]>([
    { id: "f1", name: "UIST-2025.pdf" },
    { id: "f2", name: "hbs-review.md" },
  ]);
  const [model, setModel] = useState("claude-sonnet");
  const [effort, setEffort] = useState("medium");
  const [turns, setTurns] = useState<readonly { readonly id: string; readonly prompt: string; readonly reply: string }[]>([]);
  const [approval, setApproval] = useState<"requested" | "approved" | "denied">("requested");
  const [selectedFile, setSelectedFile] = useState("draft/sections/sec3-hbs-sync.tex");
  const formRef = useRef<HTMLFormElement>(null);

  const sendMessage = (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setShowEmpty(false);
    setTurns((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        prompt: trimmed,
        reply: `（shadcn/ui 原生 AI Elements 模拟回复）已收到「${trimmed}」。`,
      },
    ]);
    setText("");
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={subTab}
          onValueChange={(value) => {
            if (value === "chat" || value === "agentic" || value === "artifacts") {
              setSubTab(value);
            }
          }}
        >
          <TabsList>
            <TabsTrigger value="chat">对话与输入 (9)</TabsTrigger>
            <TabsTrigger value="agentic">规划、子代理与审批 (6)</TabsTrigger>
            <TabsTrigger value="artifacts">工具、终端与报错 (6)</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-1.5">
          {subTab === "chat" && (
            <Button size="xs" variant={showEmpty ? "default" : "outline"} onClick={() => setShowEmpty((v) => !v)}>
              {showEmpty ? "查看对话" : "Empty 空态"}
            </Button>
          )}
          <Badge variant="outline" className="font-mono">
            21 / 21 官方模式
          </Badge>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* TAB 1: Chat, Message, Bubble, Reasoning, Chain of Thought, Sources,  */}
      {/*        Inline Citation, Suggestion, Prompt Input, Model Selector,    */}
      {/*        Context, Attachment, Empty                                    */}
      {/* ==================================================================== */}
      {subTab === "chat" && (
        <div className="flex h-[720px] flex-col overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex-1 space-y-5 overflow-y-auto p-4 text-sm">
            {showEmpty ? (
              <div className="flex h-full items-center justify-center">
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <MessageSquareIcon />
                    </EmptyMedia>
                    <EmptyTitle>开始新的研究对话</EmptyTitle>
                    <EmptyDescription>输入问题或点击下方建议，体验 shadcn/ui 原生 AI Elements。</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : (
              <>
                {/* User Message + Bubble */}
                <Message align="end">
                  <MessageContent>
                    <Bubble align="end" variant="muted">
                      <BubbleContent>对比本地库中关于离线块同步的两篇论文，给出核心收敛条件的出处。</BubbleContent>
                    </Bubble>
                  </MessageContent>
                </Message>

                {/* Assistant Message: Reasoning + Chain of Thought + Sources + Answer + Inline Citation + Footer */}
                <Message>
                  <MessageContent className="gap-4">
                    {/* Reasoning Pattern (Official Trace) */}
                    <Trace>
                      <TraceCollapsible defaultOpen>
                        <TraceCollapsibleTrigger>
                          <TraceLine>
                            <TraceTitle>Thought for 5s</TraceTitle>
                          </TraceLine>
                        </TraceCollapsibleTrigger>
                        <TraceCollapsibleContent className="whitespace-pre-wrap">
                          先检索本地 FTS5 索引中的离线块同步论文，再比对 HBS 参考实现中的三路合并收敛定理与原文页码锚点。
                        </TraceCollapsibleContent>
                      </TraceCollapsible>
                    </Trace>

                    {/* Chain of Thought Pattern (Official Trace + Nested Steps) */}
                    <Trace>
                      <TraceCollapsible defaultOpen>
                        <TraceCollapsibleTrigger>
                          <TraceLine>
                            <TraceIcon>
                              <SparklesIcon />
                            </TraceIcon>
                            <TraceTitle>Chain of Thought · 3 steps</TraceTitle>
                          </TraceLine>
                        </TraceCollapsibleTrigger>
                        <TraceCollapsibleContent>
                          <Trace>
                            <TraceCollapsible defaultOpen>
                              <TraceCollapsibleTrigger>
                                <TraceLine>
                                  <TraceIcon>
                                    <CircleCheckIcon />
                                  </TraceIcon>
                                  <TraceTitle>Read local index for HBS merge</TraceTitle>
                                </TraceLine>
                              </TraceCollapsibleTrigger>
                              <TraceCollapsibleContent>
                                <CodeBlock size="sm">
                                  <CodeBlockContent wrap className="max-h-40">
                                    {"hits: 2 documents (UIST 2025 p.6, HBS review notes)\npassages: 3 anchored blocks"}
                                  </CodeBlockContent>
                                </CodeBlock>
                              </TraceCollapsibleContent>
                            </TraceCollapsible>

                            <TraceCollapsible>
                              <TraceCollapsibleTrigger>
                                <TraceLine>
                                  <TraceIcon>
                                    <CircleCheckIcon />
                                  </TraceIcon>
                                  <TraceTitle>Verified Theorem 1 convergence bounds</TraceTitle>
                                </TraceLine>
                              </TraceCollapsibleTrigger>
                              <TraceCollapsibleContent>
                                <Trace>
                                  <button type="button" onClick={() => notify.info("打开 source://pdf/uist-2025/p6")}>
                                    <TraceLine>
                                      <TraceIcon>
                                        <GlobeIcon />
                                      </TraceIcon>
                                      <TraceTitle>
                                        UIST 2025 · Section 3.2 <ArrowUpRightIcon className="inline size-3" />
                                      </TraceTitle>
                                    </TraceLine>
                                  </button>
                                </Trace>
                              </TraceCollapsibleContent>
                            </TraceCollapsible>

                            <TraceLine>
                              <TraceIcon>
                                <CircleCheckIcon />
                              </TraceIcon>
                              <TraceTitle>Synthesized answer with inline citations</TraceTitle>
                            </TraceLine>
                          </Trace>
                        </TraceCollapsibleContent>
                      </TraceCollapsible>
                    </Trace>

                    {/* Sources Pattern (Official Trace) */}
                    <Trace>
                      <TraceCollapsible defaultOpen>
                        <TraceCollapsibleTrigger>
                          <TraceLine>
                            <TraceIcon>
                              <GlobeIcon />
                            </TraceIcon>
                            <TraceTitle>2 sources</TraceTitle>
                          </TraceLine>
                        </TraceCollapsibleTrigger>
                        <TraceCollapsibleContent>
                          <Trace>
                            {Object.values(CITATION_SOURCES).map((src) => (
                              <button
                                key={src.url}
                                type="button"
                                onClick={() => notify.info(`跳转来源：${src.url}`)}
                              >
                                <TraceLine>
                                  <TraceIcon>
                                    <GlobeIcon />
                                  </TraceIcon>
                                  <TraceTitle>{src.title}</TraceTitle>
                                </TraceLine>
                              </button>
                            ))}
                          </Trace>
                        </TraceCollapsibleContent>
                      </TraceCollapsible>
                    </Trace>

                    {/* Final Answer + Official Inline Citation */}
                    <p className="m-0 leading-relaxed text-foreground">
                      两篇论文均证明：只要将保存基线（B）与人工确认态（H）解耦，离线编辑在三路合并时即可满足确定性收敛
                      <InlineCitationChip source={CITATION_SOURCES.uist} />
                      ，且不会覆盖未审阅的远端修订
                      <InlineCitationChip source={CITATION_SOURCES.hbs} />。
                    </p>

                    {/* MessageFooter Pattern */}
                    <MessageFooter className="px-0">
                      <UiTooltip content="复制">
                        <Button size="icon-xs" variant="ghost" aria-label="复制" onClick={() => notify.success("已复制回答")}>
                          <CopyIcon />
                        </Button>
                      </UiTooltip>
                      <UiTooltip content="有帮助">
                        <Button size="icon-xs" variant="ghost" aria-label="有帮助" onClick={() => notify.info("已赞")}>
                          <ThumbsUpIcon />
                        </Button>
                      </UiTooltip>
                      <UiTooltip content="需改进">
                        <Button size="icon-xs" variant="ghost" aria-label="需改进" onClick={() => notify.info("已记录反馈")}>
                          <ThumbsDownIcon />
                        </Button>
                      </UiTooltip>
                      <UiTooltip content="重试">
                        <Button size="icon-xs" variant="ghost" aria-label="重试" onClick={() => notify.info("重新生成")}>
                          <RefreshCwIcon />
                        </Button>
                      </UiTooltip>
                    </MessageFooter>
                  </MessageContent>
                </Message>

                {turns.map((turn) => (
                  <div key={turn.id} className="space-y-4">
                    <Message align="end">
                      <MessageContent>
                        <Bubble align="end" variant="muted">
                          <BubbleContent>{turn.prompt}</BubbleContent>
                        </Bubble>
                      </MessageContent>
                    </Message>
                    <Message>
                      <MessageContent>
                        <p className="m-0 leading-relaxed">{turn.reply}</p>
                      </MessageContent>
                    </Message>
                  </div>
                ))}
              </>
            )}
          </div>

          {/* Bottom Composer Area: Suggestion + PromptInput (InputGroup + Attachment + ModelSelector + Context) */}
          <div className="flex flex-col gap-2 border-t border-border bg-background/60 p-3">
            {/* Official Suggestion Pattern */}
            <div className="flex gap-2 overflow-x-auto pb-0.5">
              {SUGGESTIONS.map((suggestion) => (
                <Button
                  key={suggestion}
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => sendMessage(suggestion)}
                >
                  {suggestion}
                </Button>
              ))}
            </div>

            {/* Official Prompt Input Pattern (InputGroup + Attachment) */}
            <form
              ref={formRef}
              onSubmit={(event) => {
                event.preventDefault();
                sendMessage(text);
              }}
            >
              <InputGroup>
                {files.length > 0 && (
                  <InputGroupAddon align="block-start" className="flex-wrap">
                    {files.map((file) => (
                      <Attachment key={file.id} size="sm">
                        <AttachmentMedia>
                          <FileTextIcon />
                        </AttachmentMedia>
                        <AttachmentContent>
                          <AttachmentTitle>{file.name}</AttachmentTitle>
                        </AttachmentContent>
                        <AttachmentActions>
                          <AttachmentAction
                            aria-label={`移除 ${file.name}`}
                            onClick={() => setFiles((prev) => prev.filter((item) => item.id !== file.id))}
                          >
                            <XIcon />
                          </AttachmentAction>
                        </AttachmentActions>
                      </Attachment>
                    ))}
                  </InputGroupAddon>
                )}

                <InputGroupTextarea
                  rows={2}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      formRef.current?.requestSubmit();
                    }
                  }}
                  placeholder="Ask the agent anything..."
                  className="p-3"
                />

                <InputGroupAddon align="block-end" className="flex-wrap justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <InputGroupButton
                      size="icon-xs"
                      variant="ghost"
                      aria-label="添加附件"
                      onClick={() =>
                        setFiles((prev) =>
                          prev.some((f) => f.name === "table-eval.csv")
                            ? prev
                            : [...prev, { id: String(Date.now()), name: "table-eval.csv" }],
                        )
                      }
                    >
                      <PaperclipIcon />
                    </InputGroupButton>

                    {/* Official Model Selector Pattern (Model + Effort) */}
                    <UiSelect
                      label="Model"
                      size="sm"
                      value={model}
                      onValueChange={setModel}
                      options={[
                        { value: "claude-sonnet", label: "Claude Sonnet 4" },
                        { value: "gpt-5", label: "GPT-5" },
                      ]}
                    />
                    <UiSelect
                      label="Reasoning effort"
                      size="sm"
                      value={effort}
                      onValueChange={setEffort}
                      options={[
                        { value: "low", label: "Low" },
                        { value: "medium", label: "Medium" },
                        { value: "high", label: "High" },
                      ]}
                    />
                    <ContextUsageButton />
                  </div>

                  <InputGroupButton
                    type="submit"
                    size="icon-xs"
                    variant="default"
                    aria-label="发送"
                    disabled={text.trim().length === 0}
                  >
                    <ArrowUpIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: Plan, Task, Queue, Subagent, Confirmation, Checkpoint         */}
      {/* ==================================================================== */}
      {subTab === "agentic" && (
        <div className="h-[720px] space-y-5 overflow-y-auto rounded-xl border border-border bg-card p-4 text-sm">
          {/* Plan Pattern (Official Trace) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <RouteIcon />
                  </TraceIcon>
                  <TraceTitle>Plan: 核对 HBS 三路合并证明与实验表格</TraceTitle>
                  <TraceDescription>2 of 3 done</TraceDescription>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>检索本地文献库与 HBS 参考实现</TraceTitle>
                  </TraceLine>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>核对 UIST 2025 Theorem 1 边界条件</TraceTitle>
                  </TraceLine>
                  <TraceLine status="running">
                    <TraceIcon>
                      <LoaderCircleIcon className="animate-spin" />
                    </TraceIcon>
                    <TraceTitle>同步更新 sec3-hbs-sync.tex 与审阅笔记</TraceTitle>
                  </TraceLine>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Task Pattern (Official Trace) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <CircleCheckIcon />
                  </TraceIcon>
                  <TraceTitle>Task · 扫描 4 份本地笔记与引用锚点</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>Read source://notes/hbs-review.md</TraceTitle>
                  </TraceLine>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>Read source://drafts/hbs-study/sec3-hbs-sync.tex</TraceTitle>
                  </TraceLine>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Queue Pattern (Official Trace with Todo Icons) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <CircleDotIcon />
                  </TraceIcon>
                  <TraceTitle>Queue · 待办队列</TraceTitle>
                  <TraceDescription>1 of 3 done</TraceDescription>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>比对 Table 1 的延迟中位数</TraceTitle>
                  </TraceLine>
                  <TraceLine status="running">
                    <TraceIcon>
                      <CircleDotIcon />
                    </TraceIcon>
                    <TraceTitle>核对 BibTeX 会议卷期与页码</TraceTitle>
                  </TraceLine>
                  <TraceLine status="pending">
                    <TraceIcon>
                      <CircleIcon />
                    </TraceIcon>
                    <TraceTitle>生成本轮修改摘要并提交审阅</TraceTitle>
                  </TraceLine>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Subagent Pattern (Official Nested Trace) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <BotIcon />
                  </TraceIcon>
                  <TraceTitle>Subagent · Corpus Verifier</TraceTitle>
                  <TraceDescription>2 tool calls</TraceDescription>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>Ran search_local_corpus(&quot;UIST 2025 Theorem 1&quot;)</TraceTitle>
                  </TraceLine>
                  <TraceLine>
                    <TraceIcon>
                      <CircleCheckIcon />
                    </TraceIcon>
                    <TraceTitle>Ran verify_source_anchor(&quot;src-uist-2025-p6&quot;)</TraceTitle>
                  </TraceLine>
                  <p className="m-0 pt-1 text-xs text-muted-foreground">
                    子代理结论：UIST 2025 第 6 页定理 1 与 HBS 参考实现一致，无冲突引用。
                  </p>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Confirmation Pattern (Official Item outside Trace) */}
          {approval === "requested" ? (
            <Item variant="outline" size="sm">
              <ItemMedia variant="icon">
                <TerminalIcon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Run pnpm --filter @hbs/ref test -- convergence?</ItemTitle>
                <ItemDescription>The command runs in this project workspace.</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button size="sm" variant="outline" onClick={() => setApproval("denied")}>
                  Deny
                </Button>
                <Button size="sm" onClick={() => setApproval("approved")}>
                  Approve
                </Button>
              </ItemActions>
            </Item>
          ) : (
            <Trace>
              <TraceLine {...(approval === "denied" ? { status: "error" as const } : {})}>
                <TraceIcon>{approval === "approved" ? <CircleCheckIcon /> : <CircleAlertIcon />}</TraceIcon>
                <TraceTitle>
                  {approval === "approved"
                    ? "Approved pnpm --filter @hbs/ref test -- convergence"
                    : "Denied pnpm --filter @hbs/ref test -- convergence"}
                </TraceTitle>
                <Button size="xs" variant="ghost" onClick={() => setApproval("requested")}>
                  重置
                </Button>
              </TraceLine>
            </Trace>
          )}

          {/* Checkpoint Pattern (Official Marker variant="separator") */}
          <Marker variant="separator">
            <MarkerContent className="inline-flex items-center gap-2">
              Checkpoint · 已完成初稿修订
              <Button size="xs" variant="outline" onClick={() => notify.info("已恢复会话至该 Checkpoint")}>
                Restore
              </Button>
            </MarkerContent>
          </Marker>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: Tool (success & error), Stack Trace, Terminal, Test Results,  */}
      {/*        File Tree, Code Block                                         */}
      {/* ==================================================================== */}
      {subTab === "artifacts" && (
        <div className="h-[720px] space-y-5 overflow-y-auto rounded-xl border border-border bg-card p-4 text-sm">
          {/* Tool Pattern: Completed + Error (Official Trace + CodeBlock) */}
          <Trace>
            <TraceCollapsible>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <WrenchIcon />
                  </TraceIcon>
                  <TraceTitle>Ran search_local_corpus</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <CodeBlock size="sm">
                  <CodeBlockContent wrap className="max-h-40">
                    {'input: { "query": "HBS merge", "limit": 5 }\noutput: 2 documents · 3 anchored passages'}
                  </CodeBlockContent>
                </CodeBlock>
              </TraceCollapsibleContent>
            </TraceCollapsible>

            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine status="error">
                  <TraceIcon>
                    <CircleAlertIcon />
                  </TraceIcon>
                  <TraceTitle>Failed fetch_remote_metadata</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <CodeBlock size="sm" variant="destructive">
                  <CodeBlockContent wrap className="max-h-40">
                    CROSSREF_TIMEOUT (HTTP 504): Upstream metadata service did not respond within 15000ms.
                  </CodeBlockContent>
                </CodeBlock>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Stack Trace Pattern (Official Trace status="error" + FileCodeIcon frames) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine status="error">
                  <TraceIcon>
                    <CircleAlertIcon />
                  </TraceIcon>
                  <TraceTitle>Stack Trace · CrossRefGatewayError</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent className="space-y-2">
                <p className="m-0 font-mono text-xs text-destructive">
                  CrossRefGatewayError: Request timed out after 15000ms (HTTP 504)
                </p>
                <Trace>
                  <button type="button" onClick={() => notify.info("定位 src/services/metadataGateway.ts:84")}>
                    <TraceLine>
                      <TraceIcon>
                        <FileCodeIcon />
                      </TraceIcon>
                      <TraceTitle>fetchRemoteRecord in src/services/metadataGateway.ts:84</TraceTitle>
                    </TraceLine>
                  </button>
                  <button type="button" onClick={() => notify.info("定位 src/features/agent/tools/verifyRecord.ts:41")}>
                    <TraceLine>
                      <TraceIcon>
                        <FileCodeIcon />
                      </TraceIcon>
                      <TraceTitle>verifyRecordMetadata in src/features/agent/tools/verifyRecord.ts:41</TraceTitle>
                    </TraceLine>
                  </button>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Terminal Pattern (Official Trace + TerminalIcon + CodeBlock) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <TerminalIcon />
                  </TraceIcon>
                  <TraceTitle>Ran pnpm --filter @hbs/ref test -- convergence</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <CodeBlock size="sm">
                  <CodeBlockContent wrap className="max-h-40">
                    {"✓ src/convergence.test.ts (12 tests) 184ms\nTest Files  1 passed (1)\n     Tests  12 passed (12)"}
                  </CodeBlockContent>
                </CodeBlock>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Test Results Pattern (Official Trace with Pass / Skip / Fail) */}
          <Trace>
            <TraceCollapsible defaultOpen>
              <TraceCollapsibleTrigger>
                <TraceLine status="error">
                  <TraceIcon>
                    <CircleAlertIcon />
                  </TraceIcon>
                  <TraceTitle>Test Results · 3 tests, 1 failed, 1 skipped</TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <Trace>
                  <TraceLine>
                    <TraceIcon>
                      <CheckIcon />
                    </TraceIcon>
                    <TraceTitle>preserves human-confirmed state H during offline merge</TraceTitle>
                  </TraceLine>
                  <TraceLine>
                    <TraceIcon>
                      <CircleDashedIcon />
                    </TraceIcon>
                    <TraceTitle>Skipped remote metadata lookup when offline</TraceTitle>
                  </TraceLine>
                  <TraceCollapsible defaultOpen>
                    <TraceCollapsibleTrigger>
                      <TraceLine status="error">
                        <TraceIcon>
                          <XIcon />
                        </TraceIcon>
                        <TraceTitle>fails cleanly on CrossRef 504 timeout</TraceTitle>
                      </TraceLine>
                    </TraceCollapsibleTrigger>
                    <TraceCollapsibleContent>
                      <CodeBlock size="sm">
                        <CodeBlockContent wrap className="max-h-40">
                          {"AssertionError: expected status 504 to map to retryable diagnostic code"}
                        </CodeBlockContent>
                      </CodeBlock>
                    </TraceCollapsibleContent>
                  </TraceCollapsible>
                </Trace>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>

          {/* Official File Tree Pattern (Collapsible + Ghost Buttons) */}
          <div className="rounded-lg border border-border bg-background p-2">
            {FILE_TREE_DATA.map((node) => (
              <FileTreeNode key={node.path} node={node} selected={selectedFile} onSelect={setSelectedFile} />
            ))}
          </div>

          {/* Official CodeBlock Primitive */}
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>
                <Code2Icon />
                mergeTriState.ts
              </CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton
                  value={`export function mergeTriState(base: Block, remote: Block, human: Block): MergeResult {\n  return base.hash === remote.hash ? { status: "clean", value: human } : threeWayMerge(base, remote, human);\n}`}
                />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent lineNumbers>
              {`export function mergeTriState(base: Block, remote: Block, human: Block): MergeResult {\n  return base.hash === remote.hash ? { status: "clean", value: human } : threeWayMerge(base, remote, human);\n}`}
            </CodeBlockContent>
          </CodeBlock>
        </div>
      )}
    </div>
  );
}
