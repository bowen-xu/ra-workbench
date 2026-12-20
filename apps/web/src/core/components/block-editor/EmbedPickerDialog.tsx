import { useEffect, useRef, useState } from "react";
import { FilePlus2 } from "lucide-react";
import type { NoteEmbedItem } from "@research-assistant/workbench-sdk/domain-capabilities";
import { UiDialog, UiDialogHeader, UiDialogTitle } from "../../ui/overlay/UiDialog";
import { Button } from "../../ui/primitives/button";
import { Input } from "../../ui/primitives/input";
import { Skeleton } from "../../ui/primitives/skeleton";
import type { NoteEmbedSource } from "./noteEmbeds";
import "./EmbedPickerDialog.css";

function failureMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** Lists the content of one kind for a new embed block. Choosing or creating an
 * item hands it to the host; the host owns where the block goes. */
export function EmbedPickerDialog({ source, onSelect, onClose }: {
  readonly source: NoteEmbedSource;
  readonly onSelect: (item: NoteEmbedItem) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const provider = source.provider;
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly NoteEmbedItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const pictures = useRef(new Map<Blob, string>());

  useEffect(() => {
    const created = pictures.current;
    return () => { for (const url of created.values()) URL.revokeObjectURL(url); };
  }, []);

  const pictureUrl = (picture: Blob): string => {
    const existing = pictures.current.get(picture);
    if (existing !== undefined) return existing;
    const url = URL.createObjectURL(picture);
    pictures.current.set(picture, url);
    return url;
  };
  const run = async (text: string, position: string | null | undefined, request: number): Promise<void> => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await provider.search(source.kind, { text: text.trim(), cursor: position ?? null, limit: 24 });
      if (request !== generation.current) return;
      setItems((previous) => position ? [...previous, ...page.items.filter((item) => !previous.some((old) => old.targetId === item.targetId))] : page.items);
      setCursor(page.nextCursor);
    } catch (reason: unknown) {
      if (request === generation.current) setError(failureMessage(reason));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };
  useEffect(() => {
    const request = ++generation.current;
    setItems([]); setCursor(null); setError(undefined); setLoading(true);
    const timer = window.setTimeout(() => { void run(query, undefined, request); }, query.trim() ? 180 : 0);
    // `run` is recreated by the same renders that change these inputs.
    return () => { generation.current++; window.clearTimeout(timer); };
  }, [provider, source.kind, query, retry]);

  const create = (): void => {
    if (!provider.create || creating) return;
    setCreating(true);
    setError(undefined);
    void provider.create(source.kind).then((item) => { onSelect(item); }, (reason: unknown) => {
      setCreating(false);
      setError(failureMessage(reason));
    });
  };

  return <UiDialog open onOpenChange={(next) => { if (!next) onClose(); }} closeLabel="关闭选择" aria-label={`插入${source.title}`} className="note-embed-picker">
    <UiDialogHeader><UiDialogTitle>插入{source.title}</UiDialogTitle></UiDialogHeader>
    <Input className="note-embed-picker-search" aria-label={`搜索${source.title}`} placeholder={`搜索${source.title}标题`} value={query} onChange={(event) => setQuery(event.target.value)}/>
    <ul className="note-embed-picker-list">
      {items.map((item) => <li key={item.targetId}><button type="button" className="note-embed-picker-item" onClick={() => onSelect(item)}>
        <span className="note-embed-picker-picture">{item.thumbnail ? <img src={pictureUrl(item.thumbnail)} alt="" draggable={false}/> : null}</span>
        <span className="note-embed-picker-text"><strong>{item.title}</strong>{item.detail && <small>{item.detail}</small>}</span>
      </button></li>)}
    </ul>
    {loading && (
      <div className="flex flex-col gap-1" role="status" aria-busy="true">
        <span className="sr-only">正在读取{source.title}…</span>
        {Array.from({ length: items.length > 0 ? 2 : 4 }, (_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-2.5 py-1.5"
          >
            <Skeleton aria-hidden="true" className="h-[30px] w-12 shrink-0 rounded-md" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3 w-2/5 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    )}
    {error && <p className="note-embed-picker-status" role="alert"><span>{error}</span><Button type="button" variant="outline" size="xs" onClick={() => setRetry((value) => value + 1)}>重试</Button></p>}
    {!loading && !error && !items.length && <p className="note-embed-picker-status">没有找到可插入的{source.title}</p>}
    {(cursor !== null && !loading || provider.create) && <div className="note-embed-picker-actions">
      {cursor !== null && !loading && <Button type="button" variant="outline" size="sm" onClick={() => { void run(query, cursor, ++generation.current); }}>加载更多</Button>}
      {provider.create && <Button type="button" variant="outline" size="sm" className="note-embed-picker-create" disabled={creating} onClick={create}>
        <FilePlus2 className="size-4" aria-hidden="true"/>新建{source.title}</Button>}
    </div>}
  </UiDialog>;
}
