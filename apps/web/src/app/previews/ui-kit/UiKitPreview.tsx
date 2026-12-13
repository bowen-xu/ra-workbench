import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bell,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Filter,
  GitCompare,
  Layers,
  Monitor,
  Moon,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { AppToaster } from "../../../core/components/AppToaster";
import { ContentTrustIndicator } from "../../../core/components/ContentTrustIndicator";
import { ShimmerText } from "../../../core/components/ShimmerText";
import {
  installThemeController,
  type ResolvedTheme,
  type ThemeController,
  type ThemeMode,
} from "../../../core/runtime/themeController";
import { notify } from "../../../core/services/notifications";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
  ScrollArea,
  Separator,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  UiAlertDialog,
  UiDialog,
  UiDialogDescription,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
  UiDropdownMenu,
  UiDropdownMenuItem,
  UiDropdownMenuLabel,
  UiDropdownMenuSeparator,
  UiPopover,
  UiSelect,
  UiTooltip,
  type UiSelectOption,
} from "../../../core/ui";

interface TokenSwatch {
  readonly name: string;
  readonly cssVar: string;
  readonly bgClass: string;
  readonly textClass: string;
}

const RHEA_SWATCHES: readonly TokenSwatch[] = [
  { name: "background", cssVar: "--background", bgClass: "bg-background", textClass: "text-foreground" },
  { name: "card", cssVar: "--card", bgClass: "bg-card", textClass: "text-card-foreground" },
  { name: "popover", cssVar: "--popover", bgClass: "bg-popover", textClass: "text-popover-foreground" },
  { name: "primary", cssVar: "--primary", bgClass: "bg-primary", textClass: "text-primary-foreground" },
  { name: "secondary", cssVar: "--secondary", bgClass: "bg-secondary", textClass: "text-secondary-foreground" },
  { name: "muted", cssVar: "--muted", bgClass: "bg-muted", textClass: "text-muted-foreground" },
  { name: "accent", cssVar: "--accent", bgClass: "bg-accent", textClass: "text-accent-foreground" },
  { name: "destructive", cssVar: "--destructive", bgClass: "bg-destructive", textClass: "text-white" },
  { name: "sidebar", cssVar: "--sidebar", bgClass: "bg-sidebar", textClass: "text-sidebar-foreground" },
  { name: "border", cssVar: "--border", bgClass: "bg-border", textClass: "text-foreground" },
];

const CITATION_STYLE_OPTIONS: readonly UiSelectOption<"nature" | "apa" | "ieee" | "gbt7714">[] = [
  { value: "nature", label: "Nature", description: "上标数字序号 · 简写期刊名" },
  { value: "apa", label: "APA 7th", description: "作者-年份制 · 社会科学常用" },
  { value: "ieee", label: "IEEE", description: "方括号序号 · 工程与计算机" },
  { value: "gbt7714", label: "GB/T 7714-2015", description: "中文国标顺序编码制" },
];

const SYNC_SCOPE_OPTIONS: readonly UiSelectOption<"workspace" | "collection" | "draft">[] = [
  { value: "workspace", label: "全部工作区" },
  { value: "collection", label: "当前文献集" },
  { value: "draft", label: "仅当前稿件" },
];

interface SampleSourceRow {
  readonly id: string;
  readonly title: string;
  readonly venue: string;
  readonly year: number;
  readonly trust: "trusted" | "reviewable" | "untrusted";
  readonly citations: number;
}

const SAMPLE_SOURCES: readonly SampleSourceRow[] = [
  {
    id: "src-01",
    title: "Local-First Knowledge Graphs for Long-Horizon Literature Reviews",
    venue: "Nature Computational Science",
    year: 2026,
    trust: "trusted",
    citations: 142,
  },
  {
    id: "src-02",
    title: "Hybrid Base-State Synchronization in Collaborative Scientific Writing",
    venue: "CSCW",
    year: 2025,
    trust: "reviewable",
    citations: 68,
  },
  {
    id: "src-03",
    title: "Unverified Preprint: Zero-Shot Citation Extraction from Scanned Tables",
    venue: "arXiv preprint",
    year: 2026,
    trust: "untrusted",
    citations: 9,
  },
];

const SCROLL_ACTIVITY_ITEMS: readonly { readonly id: string; readonly time: string; readonly message: string }[] = [
  { id: "a1", time: "14:32", message: "HBS 快照 #418 已与本地 SQLite 完成基线对齐" },
  { id: "a2", time: "14:29", message: "导入 3 篇 Nature 子刊 PDF，自动提取 DOI 与题录" },
  { id: "a3", time: "14:24", message: "检测到文献 src-03 缺少同行评议来源，标记为 untrusted" },
  { id: "a4", time: "14:18", message: "稿件《Method》段落 2.3 生成 2 处修订建议等待审阅" },
  { id: "a5", time: "14:11", message: "FTS5 索引增量重建完成（耗时 18 ms，共 1,248 条）" },
  { id: "a6", time: "14:03", message: "切换主题配色令牌至 Rhea + Olive（OKLCH）" },
  { id: "a7", time: "13:55", message: "外部插件 ra-citation 声明式 SQL 校验通过" },
  { id: "a8", time: "13:47", message: "已归档 4 条已完成批注到当前研究笔记本" },
];

function SectionHeader({
  eyebrow,
  title,
  description,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[length:var(--ui-font-caption)] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {eyebrow}
      </span>
      <h2 className="m-0 text-[length:var(--ui-font-heading)] font-semibold tracking-tight text-foreground">
        {title}
      </h2>
      <p className="m-0 text-[length:var(--ui-font-label)] text-muted-foreground">{description}</p>
    </div>
  );
}

export function UiKitPreview({ controller }: { readonly controller: ThemeController }): React.JSX.Element {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => controller.getMode());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => controller.getResolved());

  // Primitives interactive states
  const [autoSync, setAutoSync] = useState(true);
  const [compactDensity, setCompactDensity] = useState(false);
  const [includeAbstract, setIncludeAbstract] = useState(true);
  const [verifyDoi, setVerifyDoi] = useState(true);
  const [collapsibleOpen, setCollapsibleOpen] = useState(false);
  const [alignment, setAlignment] = useState("left");
  const [activeFilters, setActiveFilters] = useState<string[]>(["pdf", "cited"]);
  const [manuscriptTitle, setManuscriptTitle] = useState("Local-First Research Workbench Architecture");
  const [abstractNote, setAbstractNote] = useState(
    "结合 HBS 同步模型与内容可信度分级，在离线桌面端维持可审计的文献引用与批注工作流。",
  );

  // Overlays interactive states
  const [dialogOpen, setDialogOpen] = useState(false);
  const [primaryAlertOpen, setPrimaryAlertOpen] = useState(false);
  const [destructiveAlertOpen, setDestructiveAlertOpen] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [citationStyle, setCitationStyle] = useState<"nature" | "apa" | "ieee" | "gbt7714">("nature");
  const [syncScope, setSyncScope] = useState<"workspace" | "collection" | "draft">("workspace");
  const [canvasZoom, setCanvasZoom] = useState(100);
  const [aiReasoningOpen, setAiReasoningOpen] = useState(true);
  const [aiToolOpen, setAiToolOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiModel, setAiModel] = useState("claude-sonnet");

  useEffect(() => {
    return controller.subscribe((state) => {
      setThemeMode(state.mode);
      setResolvedTheme(state.resolved);
    });
  }, [controller]);

  const handleThemeChange = (nextMode: ThemeMode) => {
    controller.setMode(nextMode);
  };

  return (
    <div className="h-[100dvh] overflow-y-auto bg-background text-foreground">
      <AppToaster />

      {/* Sticky Header with Light / Dark / System Switcher */}
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex size-8 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <Sparkles className="size-4" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="m-0 text-[length:var(--ui-font-body)] font-semibold text-foreground">
                  Research Assistant UI Kit
                </h1>
                <Badge variant="secondary">Rhea + Olive</Badge>
                <Badge variant="outline">resolved: {resolvedTheme}</Badge>
              </div>
              <p className="m-0 text-[length:var(--ui-font-meta)] text-muted-foreground">
                15 Radix-Rhea Primitives · 6 Managed Overlay Adapters · Layer 2 Semantic Tokens
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[length:var(--ui-font-meta)] text-muted-foreground">主题模式</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={themeMode}
              onValueChange={(value) => {
                if (value === "light" || value === "dark" || value === "system") {
                  handleThemeChange(value);
                }
              }}
              aria-label="切换主题模式"
            >
              <ToggleGroupItem value="light" aria-label="浅色模式">
                <Sun className="size-3.5" aria-hidden="true" />
                <span>Light</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="dark" aria-label="深色模式">
                <Moon className="size-3.5" aria-hidden="true" />
                <span>Dark</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="system" aria-label="跟随系统">
                <Monitor className="size-3.5" aria-hidden="true" />
                <span>System</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-10 px-6 py-8">
        {/* Section 0: Rhea + Olive Token Swatches */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Layer 1 · Design Tokens"
            title="Rhea + Olive 色彩令牌"
            description="基于 OKLCH 的暖橄榄色基底与卡片层级，支持 Light / Dark / System 实时切换。"
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {RHEA_SWATCHES.map((swatch) => (
              <div
                key={swatch.name}
                className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs"
              >
                <div className={`flex h-14 items-end px-3 py-2 ${swatch.bgClass} ${swatch.textClass}`}>
                  <span className="text-[length:var(--ui-font-caption)] font-semibold">{swatch.name}</span>
                </div>
                <div className="flex items-center justify-between px-3 py-2 text-[length:var(--ui-font-caption)] text-muted-foreground">
                  <code>{swatch.cssVar}</code>
                </div>
              </div>
            ))}
          </div>
        </section>

        <Separator />

        {/* Section 1: Buttons, Badges & ToggleGroup */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Primitives · Actions & Status"
            title="Button · Badge · ToggleGroup · Separator"
            description="覆盖科研工作台的工具栏操作、状态标签与互斥/多选切换组。"
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Button 变体与尺寸</CardTitle>
                <CardDescription>支持 6 种语义变体与 xs / sm / default / lg / icon 尺寸</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="default">
                    <Plus className="size-3.5" />
                    新建稿件
                  </Button>
                  <Button variant="secondary">同步文献库</Button>
                  <Button variant="outline">导出 BibTeX</Button>
                  <Button variant="ghost">预览大纲</Button>
                  <Button variant="destructive">
                    <Trash2 className="size-3.5" />
                    移除快照
                  </Button>
                  <Button variant="link">查看 DOI 详情</Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="xs" variant="outline">
                    XS 紧凑
                  </Button>
                  <Button size="sm" variant="outline">
                    SM 工具栏
                  </Button>
                  <Button size="default" variant="outline">
                    Default 默认
                  </Button>
                  <Button size="lg" variant="default">
                    LG 主操作
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label="刷新索引">
                    <RefreshCw className="size-3.5" />
                  </Button>
                  <Button size="icon" variant="outline" aria-label="新增条目">
                    <Plus className="size-4" />
                  </Button>
                  <Button disabled variant="secondary">
                    禁用态
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Badge 与 ToggleGroup</CardTitle>
                <CardDescription>用于文献状态标识、编辑器对齐方式与多维筛选开关</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="default">同行评议</Badge>
                  <Badge variant="secondary">PDF 已解析</Badge>
                  <Badge variant="outline">DOI 10.1038/s41586</Badge>
                  <Badge variant="destructive">存在同步冲突</Badge>
                  <Badge variant="ghost">草稿 v0.8</Badge>
                </div>

                <Separator />

                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[length:var(--ui-font-caption)] text-muted-foreground">
                      单选（当前：{alignment}）
                    </span>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      size="sm"
                      spacing={0}
                      value={alignment}
                      onValueChange={(val) => {
                        if (val) setAlignment(val);
                      }}
                      aria-label="文本对齐"
                    >
                      <ToggleGroupItem value="left" aria-label="左对齐">
                        <AlignLeft className="size-3.5" />
                      </ToggleGroupItem>
                      <ToggleGroupItem value="center" aria-label="居中对齐">
                        <AlignCenter className="size-3.5" />
                      </ToggleGroupItem>
                      <ToggleGroupItem value="right" aria-label="右对齐">
                        <AlignRight className="size-3.5" />
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>

                  <Separator orientation="vertical" className="h-10" />

                  <div className="flex flex-col gap-1.5">
                    <span className="text-[length:var(--ui-font-caption)] text-muted-foreground">
                      多选筛选（已选：{activeFilters.join(", ") || "无"}）
                    </span>
                    <ToggleGroup
                      type="multiple"
                      variant="outline"
                      size="sm"
                      value={activeFilters}
                      onValueChange={setActiveFilters}
                      aria-label="文献筛选条件"
                    >
                      <ToggleGroupItem value="pdf">含全文 PDF</ToggleGroupItem>
                      <ToggleGroupItem value="cited">已引用</ToggleGroupItem>
                      <ToggleGroupItem value="annotated">有批注</ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* Section 2: Form Controls (Input, Textarea, Label, Switch, Checkbox) */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Primitives · Forms & Controls"
            title="Input · Textarea · Label · Switch · Checkbox"
            description="题录编辑、工作区偏好设置与表单校验状态。"
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>稿件元信息表单</CardTitle>
                <CardDescription>Input / Textarea / Label 与错误校验态</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ui-kit-title">稿件标题</Label>
                  <Input
                    id="ui-kit-title"
                    value={manuscriptTitle}
                    onChange={(event) => setManuscriptTitle(event.target.value)}
                    placeholder="输入论文标题..."
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ui-kit-doi">DOI（校验失败示例）</Label>
                  <Input
                    id="ui-kit-doi"
                    defaultValue="invalid-doi-format"
                    aria-invalid="true"
                    placeholder="10.xxxx/xxxxx"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ui-kit-abstract">研究摘要备注</Label>
                  <Textarea
                    id="ui-kit-abstract"
                    rows={3}
                    value={abstractNote}
                    onChange={(event) => setAbstractNote(event.target.value)}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>工作区偏好与导入选项</CardTitle>
                <CardDescription>Switch（default / sm）与 Checkbox 受控联动</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/40 p-3">
                  <div className="flex flex-col gap-0.5">
                    <Label htmlFor="ui-kit-switch-sync">自动触发 HBS 增量同步</Label>
                    <span className="text-[length:var(--ui-font-meta)] text-muted-foreground">
                      编辑停顿 3 秒后自动计算差异并写入本地基线
                    </span>
                  </div>
                  <Switch
                    id="ui-kit-switch-sync"
                    checked={autoSync}
                    onCheckedChange={setAutoSync}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/40 p-3">
                  <div className="flex flex-col gap-0.5">
                    <Label htmlFor="ui-kit-switch-density">紧凑行高模式（sm）</Label>
                    <span className="text-[length:var(--ui-font-meta)] text-muted-foreground">
                      适合大文献列表快速浏览
                    </span>
                  </div>
                  <Switch
                    id="ui-kit-switch-density"
                    size="sm"
                    checked={compactDensity}
                    onCheckedChange={setCompactDensity}
                  />
                </div>

                <Separator />

                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      id="ui-kit-check-abstract"
                      checked={includeAbstract}
                      onCheckedChange={(checked) => setIncludeAbstract(checked === true)}
                    />
                    <Label htmlFor="ui-kit-check-abstract">导入 BibTeX 时保留摘要与关键词字段</Label>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      id="ui-kit-check-doi"
                      checked={verifyDoi}
                      onCheckedChange={(checked) => setVerifyDoi(checked === true)}
                    />
                    <Label htmlFor="ui-kit-check-doi">联网核对 CrossRef 元数据并更新可信度标记</Label>
                  </div>
                </div>
              </CardContent>
              <CardFooter className="justify-between border-t border-border text-[length:var(--ui-font-meta)] text-muted-foreground">
                <span>
                  当前状态：{autoSync ? "自动同步已开启" : "手动同步"} · {compactDensity ? "紧凑视图" : "标准视图"}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => notify.success("偏好设置已保存到预览状态")}
                >
                  保存配置
                </Button>
              </CardFooter>
            </Card>
          </div>
        </section>

        {/* Section 3: Navigation, Disclosure & Data Display (Tabs, Collapsible, Skeleton, Table, ScrollArea) */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Primitives · Layout & Data"
            title="Tabs · Collapsible · Skeleton · Table · ScrollArea · Card"
            description="文献列表、详情折叠、异步加载骨架屏与可滚动活动流。"
          />

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>文献索引视图（Tabs + Table）</CardTitle>
                <CardDescription>支持 pill（default）与下划线（line）两种 TabsList 变体</CardDescription>
                <CardAction>
                  <Badge variant="secondary">3 篇示例文献</Badge>
                </CardAction>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Tabs defaultValue="library">
                  <TabsList>
                    <TabsTrigger value="library">
                      <BookOpen className="size-3.5" />
                      文献目录
                    </TabsTrigger>
                    <TabsTrigger value="loading">
                      <RefreshCw className="size-3.5" />
                      加载骨架（Skeleton）
                    </TabsTrigger>
                    <TabsTrigger value="line-demo">
                      <FileText className="size-3.5" />
                      Line 变体
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="library" className="pt-2">
                    <Table>
                      <TableCaption>本地 SQLite 文献目录示例（按年份与可信度展示）</TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead>标题</TableHead>
                          <TableHead>期刊 / 会议</TableHead>
                          <TableHead>年份</TableHead>
                          <TableHead>可信度</TableHead>
                          <TableHead className="text-right">被引</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {SAMPLE_SOURCES.map((row) => (
                          <TableRow key={row.id}>
                            <TableCell className="max-w-[260px] truncate font-medium">
                              {row.title}
                            </TableCell>
                            <TableCell className="text-muted-foreground">{row.venue}</TableCell>
                            <TableCell>{row.year}</TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                style={{
                                  borderColor:
                                    row.trust === "trusted"
                                      ? "var(--trust-trusted)"
                                      : row.trust === "reviewable"
                                        ? "var(--trust-reviewable)"
                                        : "var(--trust-untrusted)",
                                  color:
                                    row.trust === "trusted"
                                      ? "var(--trust-trusted)"
                                      : row.trust === "reviewable"
                                        ? "var(--trust-reviewable)"
                                        : "var(--trust-untrusted)",
                                }}
                              >
                                {row.trust}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{row.citations}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                      <TableFooter>
                        <TableRow>
                          <TableCell colSpan={4}>总计被引频次</TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">219</TableCell>
                        </TableRow>
                      </TableFooter>
                    </Table>
                  </TabsContent>

                  <TabsContent value="loading" className="pt-3">
                    <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4">
                      <div className="flex items-center gap-3">
                        <Skeleton className="size-10 rounded-full" />
                        <div className="flex flex-1 flex-col gap-2">
                          <Skeleton className="h-4 w-2/3" />
                          <Skeleton className="h-3 w-1/3" />
                        </div>
                      </div>
                      <Skeleton className="h-20 w-full rounded-lg" />
                      <div className="flex gap-2">
                        <Skeleton className="h-6 w-20 rounded-full" />
                        <Skeleton className="h-6 w-24 rounded-full" />
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="line-demo" className="pt-3">
                    <Tabs defaultValue="summary">
                      <TabsList variant="line">
                        <TabsTrigger value="summary">摘要</TabsTrigger>
                        <TabsTrigger value="citations">引文网络</TabsTrigger>
                        <TabsTrigger value="notes">关联笔记</TabsTrigger>
                      </TabsList>
                      <TabsContent value="summary" className="pt-3 text-muted-foreground">
                        Line 变体适合嵌入详情侧栏或顶部轻量页签，仅通过底部细指示条标示当前激活项。
                      </TabsContent>
                      <TabsContent value="citations" className="pt-3 text-muted-foreground">
                        当前文献包含 14 条直接引用与 6 条反向被引记录。
                      </TabsContent>
                      <TabsContent value="notes" className="pt-3 text-muted-foreground">
                        已关联 2 篇研究笔记与 5 条 PDF 高亮批注。
                      </TabsContent>
                    </Tabs>
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>

            <div className="flex flex-col gap-4">
              <Card size="sm">
                <CardHeader>
                  <CardTitle>Collapsible 折叠面板</CardTitle>
                  <CardDescription>展开查看引用校验日志</CardDescription>
                </CardHeader>
                <CardContent>
                  <Collapsible open={collapsibleOpen} onOpenChange={setCollapsibleOpen}>
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2">
                      <span className="text-[length:var(--ui-font-label)] font-medium">
                        BibTeX 原始字段（4 项）
                      </span>
                      <CollapsibleTrigger asChild>
                        <Button size="xs" variant="ghost">
                          {collapsibleOpen ? (
                            <>
                              收起 <ChevronUp className="size-3.5" />
                            </>
                          ) : (
                            <>
                              展开 <ChevronDown className="size-3.5" />
                            </>
                          )}
                        </Button>
                      </CollapsibleTrigger>
                    </div>
                    <CollapsibleContent className="pt-2">
                      <pre className="m-0 overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 text-[length:var(--ui-font-caption)] leading-relaxed text-muted-foreground">
{`@article{xu2026local,
  title   = {Local-First Knowledge Graphs},
  journal = {Nat. Comput. Sci.},
  year    = {2026},
  doi     = {10.1038/s43588-026-0001}
}`}
                      </pre>
                    </CollapsibleContent>
                  </Collapsible>
                </CardContent>
              </Card>

              <Card size="sm" className="flex-1">
                <CardHeader>
                  <CardTitle>ScrollArea 活动日志</CardTitle>
                  <CardDescription>固定高度的自定义滚动区域</CardDescription>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="h-44 rounded-xl border border-border bg-muted/20 p-3">
                    <div className="flex flex-col gap-2.5 pr-3">
                      {SCROLL_ACTIVITY_ITEMS.map((item) => (
                        <div key={item.id} className="flex items-start gap-2.5 text-[length:var(--ui-font-meta)]">
                          <span className="shrink-0 font-mono text-[length:var(--ui-font-caption)] text-muted-foreground">
                            {item.time}
                          </span>
                          <span className="text-foreground">{item.message}</span>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </CardContent>
              </Card>
            </div>
          </div>
        </section>

        <Separator />

        {/* Section 4: Managed Overlays & Notifications */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Managed Overlays · Core Boundary"
            title="6 个受管浮层适配器 + AppToaster 通知"
            description="全部委托给 core/components/overlay 边界（OverlayDialog / OverlayPopup / ActionMenu / ControlHint），严禁私自 createPortal。"
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>弹窗与确认框（UiDialog · UiAlertDialog）</CardTitle>
                <CardDescription>带 Rhea 圆角与平滑过渡的受管模态层</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2.5">
                <Button variant="default" onClick={() => setDialogOpen(true)}>
                  打开 UiDialog
                </Button>
                <Button variant="secondary" onClick={() => setPrimaryAlertOpen(true)}>
                  主确认 AlertDialog
                </Button>
                <Button variant="destructive" onClick={() => setDestructiveAlertOpen(true)}>
                  危险操作 AlertDialog
                </Button>

                <UiDialog open={dialogOpen} onOpenChange={setDialogOpen} size="md">
                  <UiDialogHeader>
                    <UiDialogTitle>导出文献引用包</UiDialogTitle>
                    <UiDialogDescription>
                      确认将当前筛选出的 3 篇文献及关联批注打包为可复现的本地引用清单。
                    </UiDialogDescription>
                  </UiDialogHeader>
                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3 text-[length:var(--ui-font-meta)] text-muted-foreground">
                    <span>• 引文格式：{citationStyle.toUpperCase()}</span>
                    <span>• 同步范围：{syncScope}</span>
                    <span>• 包含摘要：{includeAbstract ? "是" : "否"}</span>
                  </div>
                  <UiDialogFooter>
                    <Button variant="outline" onClick={() => setDialogOpen(false)}>
                      取消
                    </Button>
                    <Button
                      onClick={() => {
                        setDialogOpen(false);
                        notify.success("引用包导出任务已加入队列");
                      }}
                    >
                      开始导出
                    </Button>
                  </UiDialogFooter>
                </UiDialog>

                <UiAlertDialog
                  open={primaryAlertOpen}
                  onOpenChange={setPrimaryAlertOpen}
                  title="合并 HBS 审阅差异？"
                  description="应用后将把 2 处新增段落与 1 处修订写入当前稿件主基线。"
                  confirmLabel="应用合并"
                  variant="primary"
                  onConfirm={() => {
                    setPrimaryAlertOpen(false);
                    notify.success("HBS 差异已成功合并至当前基线");
                  }}
                />

                <UiAlertDialog
                  open={destructiveAlertOpen}
                  onOpenChange={setDestructiveAlertOpen}
                  title="永久删除未验证快照？"
                  description="该操作不可撤销，快照内尚未合并的 4 条草稿修改将被清空。"
                  confirmLabel="确认删除"
                  variant="destructive"
                  onConfirm={() => {
                    setDestructiveAlertOpen(false);
                    notify.error("演示删除已触发（预览模式未修改真实数据）");
                  }}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>浮层菜单、选择与提示（UiPopover · UiDropdownMenu · UiSelect · UiTooltip）</CardTitle>
                <CardDescription>显式不透明 bg-popover 表面，兼容亮暗双色</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-3">
                <UiPopover
                  open={popoverOpen}
                  onOpenChange={setPopoverOpen}
                  ariaLabel="快捷筛选浮层"
                  trigger={
                    <span className="inline-flex items-center gap-1.5">
                      <Filter className="size-3.5" aria-hidden="true" />
                      UiPopover 筛选
                    </span>
                  }
                >
                  <div className="flex w-60 flex-col gap-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium text-popover-foreground">快速过滤条件</span>
                      <span className="text-[length:var(--ui-font-caption)] text-muted-foreground">
                        基于 OverlayPopup 边界渲染
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[length:var(--ui-font-meta)]">仅显示已验证来源</span>
                      <Switch size="sm" checked={verifyDoi} onCheckedChange={setVerifyDoi} />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        size="xs"
                        onClick={() => {
                          setPopoverOpen(false);
                          notify.info("筛选条件已更新");
                        }}
                      >
                        应用
                      </Button>
                    </div>
                  </div>
                </UiPopover>

                <UiDropdownMenu
                  label="文献操作菜单"
                  trigger={
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[length:var(--ui-font-label)] text-foreground hover:bg-accent">
                      <MoreHorizontal className="size-3.5" aria-hidden="true" />
                      UiDropdownMenu
                    </span>
                  }
                >
                  <UiDropdownMenuLabel>文献操作</UiDropdownMenuLabel>
                  <UiDropdownMenuItem
                    icon={<Copy className="size-3.5" />}
                    shortcut="⌘C"
                    onClick={() => notify.info("已复制 Nature 格式引文")}
                  >
                    复制引用文本
                  </UiDropdownMenuItem>
                  <UiDropdownMenuItem
                    icon={<GitCompare className="size-3.5" />}
                    shortcut="⌘D"
                    onClick={() => notify.info("正在打开 HBS 差异对比视图")}
                  >
                    对比本地快照
                  </UiDropdownMenuItem>
                  <UiDropdownMenuSeparator />
                  <UiDropdownMenuItem
                    icon={<Trash2 className="size-3.5" />}
                    destructive
                    onClick={() => setDestructiveAlertOpen(true)}
                  >
                    移入废纸篓
                  </UiDropdownMenuItem>
                </UiDropdownMenu>

                <UiSelect
                  label="引文格式"
                  value={citationStyle}
                  onValueChange={(next) => {
                    setCitationStyle(next);
                    notify.info(`引文格式已切换为 ${next.toUpperCase()}`);
                  }}
                  options={CITATION_STYLE_OPTIONS}
                />

                <UiSelect
                  label="同步范围"
                  size="sm"
                  value={syncScope}
                  onValueChange={setSyncScope}
                  options={SYNC_SCOPE_OPTIONS}
                />

                <UiTooltip content="触发快捷键提示的受管 Tooltip" shortcut="⌘K">
                  <Button variant="outline" size="sm">
                    悬停看 UiTooltip
                  </Button>
                </UiTooltip>
              </CardContent>
            </Card>
          </div>

          {/* AppToaster Live Triggers */}
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Bell className="size-4 text-muted-foreground" aria-hidden="true" />
                AppToaster 瞬态通知（notify.*）
              </CardTitle>
              <CardDescription>点击触发真实 Sonner 通知，验证 Light / Dark 下的 AppToaster 样式</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2.5">
              <Button
                size="sm"
                variant="default"
                onClick={() => notify.success("已成功同步 12 篇文献与 34 条批注")}
              >
                <CheckCircle2 className="size-3.5" />
                notify.success
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => notify.error("DOI 校验失败（ERR_CROSSREF_TIMEOUT · req_84a2）")}
              >
                <ShieldAlert className="size-3.5" />
                notify.error
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => notify.info("正在后台增量更新 FTS5 全文检索索引")}
              >
                notify.info
              </Button>
            </CardContent>
          </Card>
        </section>

        <Separator />

        {/* Section 5: AI Elements Preview (Rhea + Olive) */}
        <section className="flex flex-col gap-4">
          <SectionHeader
            eyebrow="Phase 4 Preview · AI Elements"
            title="AI Elements（思考折叠 · 工具调用 · 行内引用 · 增强输入框）"
            description="基于同一套 Rhea + Olive 组件骨架预演科研 Agent 对话流与工具卡片（底层保留现有 Agent 控制器）。"
          />

          <Card className="overflow-hidden">
            <CardContent className="flex flex-col gap-4 pt-4">
              {/* User message */}
              <div className="flex justify-end">
                <div className="max-w-xl rounded-2xl bg-secondary px-3.5 py-2 text-[length:var(--ui-font-body)] text-secondary-foreground">
                  对比本地库中关于离线块同步的两篇论文，给出核心收敛条件的出处。
                </div>
              </div>

              {/* Assistant turn: Reasoning + Tool Execution + Streaming Answer + Sources */}
              <div className="flex flex-col gap-2.5">
                {/* Reasoning collapsible */}
                <Collapsible open={aiReasoningOpen} onOpenChange={setAiReasoningOpen}>
                  <CollapsibleTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-[length:var(--ui-font-meta)] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                    >
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      <ShimmerText>推理过程 · 耗时 1.2s（2 步检索）</ShimmerText>
                      {aiReasoningOpen ? (
                        <ChevronUp className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-1.5 ml-2 border-l-2 border-border pl-3 text-[length:var(--ui-font-meta)] leading-relaxed text-muted-foreground">
                    1. 检索本地 FTS5 索引命中 2 篇文献与 3 条阅读批注。<br />
                    2. 核对 HBS 参考实现中的 `S / B / H / S'` 审阅状态转移与原文第 3.2 节定理边界。
                  </CollapsibleContent>
                </Collapsible>

                {/* Tool Execution card */}
                <Collapsible open={aiToolOpen} onOpenChange={setAiToolOpen}>
                  <div className="rounded-xl border border-border bg-muted/35">
                    <CollapsibleTrigger asChild>
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-[length:var(--ui-font-meta)] text-foreground"
                      >
                        <span className="inline-flex items-center gap-2 font-mono">
                          <Terminal className="size-3.5 text-muted-foreground" aria-hidden="true" />
                          <span>search_local_literature</span>
                          <Badge variant="secondary">已完成 · 2 命中</Badge>
                        </span>
                        {aiToolOpen ? (
                          <ChevronUp className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        )}
                      </button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t border-border px-3 py-2 font-mono text-[length:var(--ui-font-caption)] text-muted-foreground">
                      <div>args: {`{ "query": "hierarchical block sync convergence", "limit": 5 }`}</div>
                      <div className="mt-1 text-foreground">
                        result: 2 papers · 3 anchored passages (source://pdf/uist-2025/p6, source://note/hbs-review)
                      </div>
                    </CollapsibleContent>
                  </div>
                </Collapsible>

                {/* Assistant response with inline citation + sources */}
                <div className="flex flex-col gap-2.5 text-[length:var(--ui-font-body)] leading-relaxed text-foreground">
                  <p className="m-0">
                    两篇论文均证明：只要将保存基线（<code>B</code>）与人工确认态（<code>H</code>）解耦，离线编辑在三路合并时可保持确定性收敛，且不会覆盖未审阅的远端修订
                    <UiTooltip content="UIST 2025 · Section 3.2, Theorem 1 (p.6)">
                      <button
                        type="button"
                        onClick={() => notify.info("已定位至 source://pdf/uist-2025/p6")}
                        className="ml-1 inline-flex cursor-pointer items-center rounded bg-secondary px-1.5 py-0.5 font-mono text-[length:var(--ui-font-caption)] font-medium text-secondary-foreground hover:bg-accent"
                      >
                        [1]
                      </button>
                    </UiTooltip>
                    。
                  </p>

                  {/* Source chips + action bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="font-mono">source://pdf/uist-2025/p6</Badge>
                      <Badge variant="outline" className="font-mono">source://note/hbs-review</Badge>
                    </div>
                    <div className="flex items-center gap-1">
                      <UiTooltip content="复制回答">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="复制回答"
                          onClick={() => notify.success("已复制回答文本")}
                        >
                          <Copy className="size-3.5" />
                        </Button>
                      </UiTooltip>
                      <UiTooltip content="重新生成">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="重新生成"
                          onClick={() => notify.info("已触发重新生成")}
                        >
                          <RefreshCw className="size-3.5" />
                        </Button>
                      </UiTooltip>
                    </div>
                  </div>
                </div>
              </div>

              <Separator />

              {/* Prompt Input composer */}
              <div className="flex flex-col gap-2 rounded-xl border border-border bg-background p-2.5">
                <Textarea
                  rows={2}
                  value={aiPrompt}
                  onChange={(event) => setAiPrompt(event.target.value)}
                  placeholder="继续追问，或输入 @ 引用文献与笔记上下文…"
                  className="min-h-11 resize-none border-0 bg-transparent p-1 shadow-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UiSelect
                      label="模型路由"
                      size="sm"
                      value={aiModel}
                      onValueChange={setAiModel}
                      options={[
                        { value: "claude-sonnet", label: "主推理模型" },
                        { value: "fast-extract", label: "快速抽取模型" },
                      ]}
                    />
                    <Badge variant="secondary" className="font-mono">1 个已附加来源</Badge>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      notify.success(aiPrompt.trim() ? `已发送：${aiPrompt.trim()}` : "已发送示例追问");
                      setAiPrompt("");
                    }}
                  >
                    <Send className="size-3.5" />
                    发送
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </section>

        <Separator />

        {/* Section 6: Preserved Research Semantics & Dot-Grid Canvas */}
        <section className="flex flex-col gap-4 pb-8">
          <SectionHeader
            eyebrow="Layer 2 · Preserved Semantics & Canvas"
            title="原三色灯 ContentTrust · 工作台表面 · 点阵画布"
            description="保留原有 HBS Diff 与三色灯 ContentTrust 交互视觉不改动，仅在背景与画布容器层对齐主题变量。"
          />

          <Card>
            <CardHeader>
              <CardTitle>原生三色灯 ContentTrustIndicator 与工作台表面</CardTitle>
              <CardDescription>
                直接渲染生产组件 <code>ContentTrustIndicator</code>（红 / 黄 / 绿三色灯保持原样）
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-6 rounded-xl border border-border bg-background px-4 py-3">
                <ContentTrustIndicator status="trusted" showLabel />
                <ContentTrustIndicator status="reviewable" showLabel />
                <ContentTrustIndicator status="untrusted" showLabel />
                <ContentTrustIndicator status="neutral" showLabel />
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-[length:var(--ui-font-caption)]">
                <div
                  className="rounded-xl border border-border p-3"
                  style={{ backgroundColor: "var(--surface-editor)" }}
                >
                  <div className="font-medium text-foreground">Editor Surface</div>
                  <div className="text-muted-foreground">--surface-editor</div>
                </div>
                <div
                  className="rounded-xl border border-border p-3"
                  style={{ backgroundColor: "var(--surface-pdf-stage)" }}
                >
                  <div className="font-medium text-foreground">PDF Stage Surface</div>
                  <div className="text-muted-foreground">--surface-pdf-stage</div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Dot-Grid Canvas + Floating Dock Sample */}
          <Card className="overflow-hidden p-0">
            <div
              className="relative flex h-64 w-full items-center justify-center overflow-hidden"
              style={{
                backgroundColor: "var(--canvas-surface)",
                backgroundImage: "radial-gradient(var(--canvas-grid-dot) 1.25px, transparent 1.25px)",
                backgroundSize: "18px 18px",
              }}
            >
              {/* Sample canvas cards */}
              <div
                className="flex items-center gap-6 transition-transform duration-150"
                style={{ transform: `scale(${canvasZoom / 100})` }}
              >
                <div className="w-52 rounded-xl border border-border bg-card p-3.5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[length:var(--ui-font-caption)] font-semibold text-muted-foreground">
                      CLAIM #1
                    </span>
                    <Badge variant="secondary">已验证</Badge>
                  </div>
                  <p className="mt-1.5 mb-0 text-[length:var(--ui-font-meta)] leading-relaxed text-card-foreground">
                    本地优先同步需保证基线状态与审阅差异可独立重放。
                  </p>
                </div>

                <div className="h-px w-10 bg-border" aria-hidden="true" />

                <div className="w-52 rounded-xl border border-border bg-card p-3.5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[length:var(--ui-font-caption)] font-semibold text-muted-foreground">
                      EVIDENCE #4
                    </span>
                    <Badge variant="outline">p.14</Badge>
                  </div>
                  <p className="mt-1.5 mb-0 text-[length:var(--ui-font-meta)] leading-relaxed text-card-foreground">
                    HBS 参考实现测试覆盖三路冲突消解与冷重启恢复。
                  </p>
                </div>
              </div>

              {/* Floating Dock */}
              <div
                className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-border px-2 py-1.5 text-popover-foreground"
                style={{
                  backgroundColor: "var(--canvas-dock-bg)",
                  boxShadow: "var(--canvas-dock-shadow)",
                }}
              >
                <UiTooltip content="缩小画布">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="缩小画布"
                    onClick={() => setCanvasZoom((z) => Math.max(70, z - 10))}
                  >
                    <ZoomOut className="size-3.5" />
                  </Button>
                </UiTooltip>
                <span className="min-w-11 text-center font-mono text-[length:var(--ui-font-caption)] text-muted-foreground">
                  {canvasZoom}%
                </span>
                <UiTooltip content="放大画布">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="放大画布"
                    onClick={() => setCanvasZoom((z) => Math.min(130, z + 10))}
                  >
                    <ZoomIn className="size-3.5" />
                  </Button>
                </UiTooltip>
                <Separator orientation="vertical" className="mx-1 h-4" />
                <UiTooltip content="重置缩放与图层">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setCanvasZoom(100);
                      notify.info("画布缩放已重置为 100%");
                    }}
                  >
                    <Layers className="size-3.5" />
                    重置视图
                  </Button>
                </UiTooltip>
              </div>
            </div>
          </Card>
        </section>
      </main>
    </div>
  );
}

export function mountUiKitPreview(target: HTMLElement): void {
  const controller = installThemeController();
  addEventListener("pagehide", () => controller.dispose(), { once: true });
  createRoot(target).render(<UiKitPreview controller={controller} />);
}
