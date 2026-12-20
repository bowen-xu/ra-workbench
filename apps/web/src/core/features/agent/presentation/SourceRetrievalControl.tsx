import { Network, X } from "lucide-react";
import type { SourceRetrievalPreview } from "@research-assistant/core/ai";
import { Skeleton } from "../../../public/ui";
import "./SourceRetrieval.css";

export interface PendingSourceRetrieval {
  readonly text: string;
  readonly preview?: SourceRetrievalPreview;
  readonly isLoading: boolean;
}

interface SourceRetrievalControlProps {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly label?: string;
  readonly pending?: PendingSourceRetrieval;
  readonly onCancel: () => void;
  readonly onChange: (checked: boolean) => void;
  readonly onConfirm: () => void;
}

export function SourceRetrievalControl({
  checked,
  disabled,
  label = "参考来源检索",
  pending,
  onCancel,
  onChange,
  onConfirm,
}: SourceRetrievalControlProps): React.JSX.Element {
  return (
    <section className="context-retrieval" aria-label={label}>
      <label>
        <input
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          type="checkbox"
        />
        <Network aria-hidden="true" />
        <span>
          <strong>{label}</strong>
          <small>发送前预览；问题会先发送给 embedding provider</small>
        </span>
      </label>
      {pending !== undefined && <div className="context-retrieval-preview" aria-live="polite">
        {pending.isLoading
          ? (
            <div role="status" aria-busy="true" className="space-y-2 py-0.5">
              <span className="sr-only">正在检索相关条目和来源…</span>
              <div className="flex items-center justify-between gap-2" aria-hidden="true">
                <Skeleton aria-hidden="true" className="h-3.5 w-32 rounded-md" />
                <Skeleton aria-hidden="true" className="h-3 w-16 rounded-md" />
              </div>
              <div className="flex flex-wrap gap-1.5" aria-hidden="true">
                <Skeleton aria-hidden="true" className="h-6 w-20 rounded-full" />
                <Skeleton aria-hidden="true" className="h-6 w-24 rounded-full" />
                <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
              </div>
            </div>
          )
          : pending.preview === undefined
            ? <p>没有可预览的来源上下文。</p>
            : <RetrievalPreview preview={pending.preview} />}
        <div>
          <button onClick={onCancel} type="button"><X aria-hidden="true" />取消</button>
          <button
            disabled={pending.isLoading || pending.preview === undefined}
            onClick={onConfirm}
            type="button"
          >确认来源并发送</button>
        </div>
      </div>}
    </section>
  );
}

function RetrievalPreview({ preview }: { readonly preview: SourceRetrievalPreview }): React.JSX.Element {
  const selectedSources = preview.sources.filter((source) => source.selected);
  return (
    <>
      <p>
        <strong>{preview.items.length} 个条目 · {selectedSources.length} 条来源</strong>
        <span>{preview.semanticStatus === "used" ? "词法 + 向量" : "仅词法（向量不可用）"}</span>
      </p>
      {preview.items.length > 0 && <ul className="context-retrieval-items">
        {preview.items.map((item) => <li key={item.id}>{item.label}</li>)}
      </ul>}
      {selectedSources.length > 0 && <details>
        <summary>查看将发送的来源</summary>
        <ol>
          {selectedSources.map((source) => <li key={`${source.anchorId}:${source.itemId}`}>
            <strong>{source.sourceTitle}</strong>
            <span>{source.itemLabel} · 第 {source.pageIndex + 1} 页</span>
            <q>{source.quoteExact}</q>
          </li>)}
        </ol>
      </details>}
      {selectedSources.length === 0 && <p>未找到带原文锚点的来源；确认后只发送条目与关系。</p>}
      {preview.externalSourceCount > 0 && <small>其中包含 {preview.externalSourceCount} 份其他来源的内容。</small>}
    </>
  );
}
