import { ChevronRight, ExternalLink } from "lucide-react";
import type { ReadingNoteBlock } from "@research-assistant/core/notes";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../ui";
import { useReadingNoteResearchActions } from "./ReadingNotePresentation";

const SOURCE_LABELS = {
  exact: "可精确定位",
  page_only: "可定位到页面",
  needs_relocation: "附件已变化，需要重定位",
  source_in_trash: "来源对象位于回收站",
  unavailable: "来源不可用，已保留快照",
};

export function ReadingNoteSourceSection({ note, onColorChange }: {
  readonly note: ReadingNoteBlock;
  readonly onColorChange?: (color: string) => void;
}): React.JSX.Element {
  const ResearchActions = useReadingNoteResearchActions();
  const available = note.source.state !== "unavailable" && note.source.state !== "source_in_trash";
  const needsAttention = note.source.state !== "exact" && note.source.state !== "page_only";
  return (
    <section className="reading-note-source-section">
      <Collapsible className="reading-note-source-collapsible">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" type="button" className="reading-note-source-trigger">
            <ChevronRight aria-hidden="true" className="reading-note-source-chevron size-3.5" />
            <span>
              来源 · 第 {note.source.pageLabel ?? note.source.pageIndex + 1} 页
              {needsAttention ? ` · ${SOURCE_LABELS[note.source.state]}` : ""}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="reading-note-source-title" data-selectable-text>{note.source.sourceTitle}</p>
          <div className="reading-note-section-label">
            <span>{SOURCE_LABELS[note.source.state]}</span>
            {onColorChange && (
              <label>
                颜色
                <input
                  type="color"
                  aria-label="阅读笔记颜色"
                  value={note.color}
                  onChange={(event) => onColorChange(event.target.value)}
                />
              </label>
            )}
          </div>
          <blockquote>{note.source.quoteExact || "无选区页级笔记"}</blockquote>
          {ResearchActions && <ResearchActions note={note} />}
        </CollapsibleContent>
      </Collapsible>
      <Button
        variant="ghost"
        size="xs"
        type="button"
        className="reading-note-source-open"
        aria-label="返回原文"
        disabled={!available}
        onClick={() => window.dispatchEvent(new CustomEvent("research-assistant:open-reading-source", { detail: note.source }))}
      >
        <ExternalLink aria-hidden="true" className="size-3.5" />
        原文
      </Button>
    </section>
  );
}
