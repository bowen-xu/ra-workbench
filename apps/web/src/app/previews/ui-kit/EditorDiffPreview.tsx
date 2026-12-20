import { useCallback, useMemo, useState } from "react";
import { FileCode2, RotateCcw } from "lucide-react";
import { TextEditor } from "../../../core/public/textEditor";
import {
  AppWindowToolbar,
  WorkspaceTabBar,
  WorkspaceTabsProvider,
  usePublishWorkspaceTabs,
  type WorkspacePresentation,
  type WorkspaceTab,
  type WorkspaceView,
} from "../../../core/public/workbench";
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
} from "../../../core/ui";

const PREVIEW_OWNER: WorkspaceView = "ui-kit-diff";
const HOME_TAB_ID = "ui-kit-diff:home";

type SampleDocId = "main" | "appendix" | "sources";

interface SampleDocSeed {
  readonly id: SampleDocId;
  readonly tabId: string;
  readonly title: string;
  readonly path: string;
  readonly icon: "code" | "text";
  readonly initialPreview: boolean;
  readonly baseline: string;
  readonly value: string;
}

interface SampleDocState {
  readonly id: SampleDocId;
  readonly tabId: string;
  readonly title: string;
  readonly path: string;
  readonly icon: "code" | "text";
  readonly baseline: string;
  readonly value: string;
  readonly savedValue: string;
  readonly preview: boolean;
}

const SAMPLE_DOCS: readonly SampleDocSeed[] = [
  {
    id: "main",
    tabId: "ui-kit-diff:main",
    title: "main.tex",
    path: "draft/main.tex",
    icon: "code",
    initialPreview: false,
    baseline: [
      "\\documentclass{article}",
      "\\usepackage[utf8]{inputenc}",
      "\\title{Roadmap to Artificial General Intelligence}",
      "",
      "\\begin{document}",
      "\\maketitle",
      "",
      "\\section{Introduction}",
      "Local-first tools keep user records durable on disk while supporting fast offline editing.",
      "Incremental sync reconciles concurrent edits against a shared base revision.",
      "",
      "\\section{Method}",
      "Each pending revision is surfaced as an inline diff chunk before committing.",
      "Reviewers can accept or revert individual chunks without losing editor history.",
      "",
      "\\end{document}",
    ].join("\n"),
    value: [
      "\\documentclass{article}",
      "\\usepackage[utf8]{inputenc}",
      "\\title{A Roadmap Toward Artificial General Intelligence}",
      "",
      "\\begin{document}",
      "\\maketitle",
      "",
      "\\section{Introduction}",
      "Local-first tools keep user records durable on disk while supporting fast offline editing.",
      "Incremental sync reconciles concurrent edits against a shared base revision.",
      "",
      "\\section{Method}",
      "Each pending revision is surfaced as an interactive inline diff chunk before committing.",
      "Reviewers can keep or undo individual chunks while preserving native editor history.",
      "",
      "\\end{document}",
    ].join("\n"),
  },
  {
    id: "appendix",
    tabId: "ui-kit-diff:appendix",
    title: "appendix.tex",
    path: "draft/appendix.tex",
    icon: "code",
    initialPreview: false,
    baseline: [
      "\\section{Evaluation Protocol}",
      "All measurements were collected on a cold start with local storage enabled.",
      "Median latency stayed below 40 ms across 500 sampled snapshots.",
    ].join("\n"),
    value: [
      "\\section{Evaluation Protocol}",
      "All measurements were collected on a cold start with local SQLite storage enabled.",
      "Median latency stayed below 25 ms across 1,000 sampled snapshots.",
    ].join("\n"),
  },
  {
    id: "sources",
    tabId: "ui-kit-diff:sources",
    title: "references.bib",
    path: "draft/references.bib",
    icon: "code",
    initialPreview: true,
    baseline: [
      "@article{chen2026local,",
      "  author  = {Lin Chen and Wei Zhou},",
      "  title   = {Durable Base-State Synchronization for Desktop Editors},",
      "  journal = {ACM Transactions on Computer-Human Interaction},",
      "  year    = {2026},",
      "  volume  = {33},",
      "  number  = {2}",
      "}",
    ].join("\n"),
    value: [
      "@article{chen2026local,",
      "  author  = {Lin Chen and Wei Zhou},",
      "  title   = {Durable Base-State Synchronization for Desktop Editors},",
      "  journal = {ACM Transactions on Computer-Human Interaction},",
      "  year    = {2026},",
      "  volume  = {33},",
      "  number  = {2}",
      "}",
    ].join("\n"),
  },
];

function createInitialDocs(): Record<SampleDocId, SampleDocState> {
  return {
    main: {
      id: SAMPLE_DOCS[0]!.id,
      tabId: SAMPLE_DOCS[0]!.tabId,
      title: SAMPLE_DOCS[0]!.title,
      path: SAMPLE_DOCS[0]!.path,
      icon: SAMPLE_DOCS[0]!.icon,
      baseline: SAMPLE_DOCS[0]!.baseline,
      value: SAMPLE_DOCS[0]!.value,
      savedValue: SAMPLE_DOCS[0]!.value,
      preview: SAMPLE_DOCS[0]!.initialPreview,
    },
    appendix: {
      id: SAMPLE_DOCS[1]!.id,
      tabId: SAMPLE_DOCS[1]!.tabId,
      title: SAMPLE_DOCS[1]!.title,
      path: SAMPLE_DOCS[1]!.path,
      icon: SAMPLE_DOCS[1]!.icon,
      baseline: SAMPLE_DOCS[1]!.baseline,
      value: SAMPLE_DOCS[1]!.value,
      savedValue: SAMPLE_DOCS[1]!.value,
      preview: SAMPLE_DOCS[1]!.initialPreview,
    },
    sources: {
      id: SAMPLE_DOCS[2]!.id,
      tabId: SAMPLE_DOCS[2]!.tabId,
      title: SAMPLE_DOCS[2]!.title,
      path: SAMPLE_DOCS[2]!.path,
      icon: SAMPLE_DOCS[2]!.icon,
      baseline: SAMPLE_DOCS[2]!.baseline,
      value: SAMPLE_DOCS[2]!.value,
      savedValue: SAMPLE_DOCS[2]!.value,
      preview: SAMPLE_DOCS[2]!.initialPreview,
    },
  };
}

const INITIAL_OPEN_IDS: readonly SampleDocId[] = ["main", "appendix", "sources"];

type ActiveSelection = SampleDocId | "home";

interface TabNavState {
  readonly openIds: readonly SampleDocId[];
  readonly entries: readonly ActiveSelection[];
  readonly index: number;
}

const INITIAL_NAV_STATE: TabNavState = {
  openIds: INITIAL_OPEN_IDS,
  entries: ["main"],
  index: 0,
};

function EditorDiffPreviewBody(): React.JSX.Element {
  const [docs, setDocs] = useState<Record<SampleDocId, SampleDocState>>(createInitialDocs);
  const [nav, setNav] = useState<TabNavState>(INITIAL_NAV_STATE);
  const [resetVersion, setResetVersion] = useState(0);

  const { openIds } = nav;
  const activeId: ActiveSelection = nav.entries[nav.index] ?? "home";

  const selectTarget = useCallback((target: ActiveSelection) => {
    setNav((previous) => {
      const current = previous.entries[previous.index];
      const nextOpenIds =
        target !== "home" && !previous.openIds.includes(target)
          ? [...previous.openIds, target]
          : previous.openIds;
      if (current === target && nextOpenIds === previous.openIds) return previous;
      const nextEntries = [...previous.entries.slice(0, previous.index + 1), target];
      return { openIds: nextOpenIds, entries: nextEntries, index: nextEntries.length - 1 };
    });
  }, []);

  const openDocument = useCallback(
    (docId: SampleDocId) => {
      selectTarget(docId);
    },
    [selectTarget],
  );

  const closeDocument = useCallback((docId: SampleDocId) => {
    setNav((previous) => {
      const nextOpenIds = previous.openIds.filter((id) => id !== docId);
      const current = previous.entries[previous.index];
      if (current !== docId) {
        return { ...previous, openIds: nextOpenIds };
      }
      const fallback: ActiveSelection = nextOpenIds[0] ?? "home";
      const nextEntries = [...previous.entries.slice(0, previous.index + 1), fallback];
      return { openIds: nextOpenIds, entries: nextEntries, index: nextEntries.length - 1 };
    });
  }, []);

  const stepHistory = useCallback((delta: -1 | 1) => {
    setNav((previous) => {
      const nextIndex = previous.index + delta;
      if (nextIndex < 0 || nextIndex >= previous.entries.length) return previous;
      const target = previous.entries[nextIndex]!;
      const nextOpenIds =
        target !== "home" && !previous.openIds.includes(target)
          ? [...previous.openIds, target]
          : previous.openIds;
      return { ...previous, openIds: nextOpenIds, index: nextIndex };
    });
  }, []);

  const pinDocument = useCallback((docId: SampleDocId) => {
    setDocs((previous) => {
      const target = previous[docId];
      if (!target.preview) return previous;
      return {
        ...previous,
        [docId]: { ...target, preview: false },
      };
    });
  }, []);

  const handleReset = useCallback(() => {
    setDocs(createInitialDocs());
    setNav(INITIAL_NAV_STATE);
    setResetVersion((version) => version + 1);
    notify.info("已重置编辑器 Diff 与待审标签示例");
  }, []);

  const tabs = useMemo<readonly WorkspaceTab[]>(() => {
    const homeTab: WorkspaceTab = {
      id: HOME_TAB_ID,
      owner: PREVIEW_OWNER,
      title: "工作区首页",
      home: true,
      active: activeId === "home",
      select: () => selectTarget("home"),
    };

    const fileTabs: WorkspaceTab[] = openIds.map((docId) => {
      const doc = docs[docId];
      const hasPendingDiff = doc.value !== doc.baseline;
      const isDirty = doc.value !== doc.savedValue;
      return {
        id: doc.tabId,
        owner: PREVIEW_OWNER,
        title: doc.title,
        icon: doc.icon,
        active: activeId === docId,
        preview: doc.preview,
        pending: hasPendingDiff,
        dirty: isDirty,
        select: () => selectTarget(docId),
        close: () => closeDocument(docId),
        pin: () => pinDocument(docId),
      };
    });

    return [homeTab, ...fileTabs];
  }, [activeId, closeDocument, docs, openIds, pinDocument, selectTarget]);

  usePublishWorkspaceTabs("ui-kit-diff-preview", tabs, true);

  const navigateTab = useCallback(
    (_owner: WorkspaceView, _destination: string | undefined, ready: () => void, _presentation?: WorkspacePresentation) => {
      ready();
      return true;
    },
    [],
  );

  const pendingFilesCount = useMemo(
    () => openIds.filter((id) => docs[id].value !== docs[id].baseline).length,
    [docs, openIds],
  );

  const activeDoc = activeId === "home" ? null : docs[activeId];
  const canGoBack = nav.index > 0;
  const canGoForward = nav.index < nav.entries.length - 1;

  const fileActions = useMemo(
    () => ({
      reveal: async () => {
        notify.info(`预览：定位文件 ${activeDoc?.path ?? ""}`);
      },
      saveAs: async () => {
        notify.info(`预览：另存为 ${activeDoc?.title ?? "document.tex"}`);
      },
    }),
    [activeDoc?.path, activeDoc?.title],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>编辑器 Diff 审阅与待审标签页（WorkspaceTabBar + TextEditor）</CardTitle>
        <CardDescription>
          直接挂载真实生产组件 <code>AppWindowToolbar</code> / <code>WorkspaceTabBar</code> 与{" "}
          <code>TextEditor</code>（含 <code>EditorDiffControls</code>、CodeMirror 词级高亮与行内{" "}
          <code>Undo</code> / <code>Keep</code> 浮丸），交互状态与顶部待审标签实时联动。
        </CardDescription>
        <CardAction className="flex items-center gap-2">
          <Badge variant={pendingFilesCount > 0 ? "secondary" : "outline"}>
            {pendingFilesCount > 0 ? `${pendingFilesCount} 份待审变更` : "全部已审阅"}
          </Badge>
          <Button size="xs" variant="outline" onClick={handleReset}>
            <RotateCcw className="size-3.5" aria-hidden="true" />
            重置 Diff 示例
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent>
        <div className="grid h-[470px] grid-rows-[36px_minmax(0,1fr)] overflow-hidden rounded-xl border border-border bg-background">
          <AppWindowToolbar
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onBack={() => stepHistory(-1)}
            onForward={() => stepHistory(1)}
            tabHostActive
            tabs={
              <WorkspaceTabBar
                owner={PREVIEW_OWNER}
                homeOwner={PREVIEW_OWNER}
                textActive={false}
                navigate={navigateTab}
              />
            }
          />

          <div className="min-h-0 overflow-hidden">
            {activeDoc ? (
              <TextEditor
                key={`${activeDoc.id}:${resetVersion}`}
                documentId={`ui-kit-diff:${activeDoc.id}:${resetVersion}`}
                path={activeDoc.path}
                value={activeDoc.value}
                baseline={activeDoc.baseline}
                active
                dirty={activeDoc.value !== activeDoc.savedValue}
                onChange={(nextValue, nextBaseline) => {
                  setDocs((previous) => ({
                    ...previous,
                    [activeDoc.id]: {
                      ...previous[activeDoc.id],
                      value: nextValue,
                      baseline: nextBaseline,
                    },
                  }));
                }}
                onSave={() => {
                  setDocs((previous) => {
                    const current = previous[activeDoc.id];
                    return {
                      ...previous,
                      [activeDoc.id]: {
                        ...current,
                        savedValue: current.value,
                      },
                    };
                  });
                }}
                fileActions={fileActions}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 bg-card p-6 text-center">
                <span className="text-[length:var(--ui-font-label)] font-medium text-foreground">
                  工作区首页（示例文件列表）
                </span>
                <p className="m-0 max-w-md text-[length:var(--ui-font-meta)] text-muted-foreground">
                  点击下方文件重新打开标签页；存在未审阅差异的文件会在非激活标签上显示柔和绿底提示。
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {SAMPLE_DOCS.map((seed) => {
                    const doc = docs[seed.id];
                    const hasPending = doc.value !== doc.baseline;
                    return (
                      <Button
                        key={seed.id}
                        size="sm"
                        variant="outline"
                        onClick={() => openDocument(seed.id)}
                      >
                        <FileCode2 className="size-3.5" aria-hidden="true" />
                        <span>{doc.title}</span>
                        {hasPending && (
                          <span
                            className="inline-block size-1.5 rounded-full"
                            style={{ backgroundColor: "var(--trust-trusted)" }}
                            aria-hidden="true"
                          />
                        )}
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </CardContent>

      <CardFooter className="flex-wrap justify-between gap-2 border-t border-border text-[length:var(--ui-font-meta)] text-muted-foreground">
        <span>
          {activeDoc
            ? `当前文件：${activeDoc.title}（${activeDoc.value !== activeDoc.baseline ? "待审 Diff" : "已对齐基线"}${activeDoc.preview ? " · 临时斜体标签，双击可固定" : ""}）`
            : "当前视图：工作区首页"}
        </span>
        <span>
          点击 <code>references.bib</code> 可同时观察 <code>main.tex</code> 与 <code>appendix.tex</code>{" "}
          的非激活待审绿底标签态
        </span>
      </CardFooter>
    </Card>
  );
}

export function EditorDiffPreview(): React.JSX.Element {
  return (
    <WorkspaceTabsProvider>
      <EditorDiffPreviewBody />
    </WorkspaceTabsProvider>
  );
}
