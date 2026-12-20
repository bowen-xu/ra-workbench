import { ArrowLeft, ChevronDown, FileQuestionMark, FileWarning, RotateCw } from "lucide-react";
import type { NoteDocumentPendingProps } from "@research-assistant/workbench-sdk/note-presentation";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Skeleton } from "../../../ui";
import { useDeveloperMode } from "../../settings/DeveloperMode";

/** Selection responds before the target's durable editor owner is ready. */
export function NoteDocumentPending({ title, pageId, failure, onRetry, onHome }: NoteDocumentPendingProps): React.JSX.Element {
  const missing = failure?.kind === "missing";
  const { enabled: developerMode } = useDeveloperMode();

  if (!failure) {
    return (
      <section
        className="notes-document-pending is-loading flex w-full flex-1 flex-col bg-card text-card-foreground dark:bg-background"
        aria-label="笔记加载状态"
        role="status"
        aria-busy="true"
      >
        <span className="sr-only">正在打开笔记…</span>

        {/* 40px top breadcrumb / action bar matching NoteDocumentView */}
        <div
          aria-hidden="true"
          className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4"
        >
          <div className="flex items-center gap-2">
            <Skeleton aria-hidden="true" className="h-4 w-16 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3 w-3 rounded-sm" />
            <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
          </div>
          <div className="flex items-center gap-1.5">
            <Skeleton aria-hidden="true" className="size-6 rounded-full" />
            <Skeleton aria-hidden="true" className="size-6 rounded-full" />
            <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          </div>
        </div>

        {/* Centered 760px document column */}
        <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-5 px-8 py-10">
          {title ? (
            <h1 className="m-0 text-left text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
          ) : (
            <Skeleton aria-hidden="true" className="h-9 w-1/2 rounded-lg" />
          )}

          <div aria-hidden="true" className="flex items-center gap-2">
            <Skeleton aria-hidden="true" className="h-5 w-20 rounded-full" />
            <Skeleton aria-hidden="true" className="h-5 w-24 rounded-full" />
            <Skeleton aria-hidden="true" className="h-5 w-16 rounded-full" />
          </div>

          <div aria-hidden="true" className="flex flex-col gap-2.5 pt-2">
            <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
          </div>

          <div aria-hidden="true" className="flex flex-col gap-2.5 pt-1">
            <Skeleton aria-hidden="true" className="h-5 w-1/3 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-3/4 rounded-md" />
          </div>

          <div aria-hidden="true" className="flex flex-col gap-2.5 pt-1">
            <Skeleton aria-hidden="true" className="h-28 w-full rounded-xl border border-border" />
            <Skeleton aria-hidden="true" className="h-3.5 w-10/12 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
          </div>
        </div>
      </section>
    );
  }

  const Icon = missing ? FileQuestionMark : FileWarning;
  return (
    <section className="notes-document-pending note-empty-state is-failed" aria-label="笔记加载状态">
      <Icon size={40} strokeWidth={1.5} aria-hidden="true" />
      <h1>{missing ? "Oops，找不到这篇笔记" : "笔记暂时无法打开"}</h1>
      <p>{missing ? "链接对应的笔记不存在。你可以返回笔记，选择其他页面，或重新加载再试。" : "读取或准备笔记时遇到了问题，请重新加载。"}</p>
      {title && <p className="notes-document-target">{title}</p>}
      <div className="notes-document-pending-actions">
        {onHome && (
          <Button variant={missing ? "default" : "outline"} size="sm" type="button" onClick={onHome}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            返回笔记
          </Button>
        )}
        <Button variant={onHome && missing ? "outline" : "default"} size="sm" type="button" onClick={onRetry}>
          <RotateCw className="size-3.5" aria-hidden="true" />
          重新加载笔记
        </Button>
      </div>
      {developerMode && (
        <Collapsible className="notes-document-diagnostics">
          <div className="flex justify-center">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="xs" type="button" className="notes-document-diagnostics-trigger text-muted-foreground">
                <span>查看错误详情</span>
                <ChevronDown className="size-3.5" aria-hidden="true" />
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <pre>{`${failure.code}\n笔记 ID：${pageId}\n${failure.message}`}</pre>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}
