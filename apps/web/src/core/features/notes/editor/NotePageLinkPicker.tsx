import { useEffect, useRef, useState } from "react";
import type { NoteTargetQuery } from "@research-assistant/data/notes";
import { Button, Input, Skeleton, UiDialog, UiDialogHeader, UiDialogTitle } from "../../../ui";
import { PageLinkBlock } from "../links/PageLinkBlock";
import { useNotesClient, useNotesVersion } from "../NotesClient";
import { useNoteCatalogTargets } from "../workspace/useNoteCatalogTargets";
import { catalogErrorMessage } from "../noteCatalogError";

export function NotePageLinkPicker({ pages, onSelect, onClose, queryTargets, excludePageId }: {
  readonly pages: readonly { readonly id: string; readonly title: string }[];
  readonly onSelect: (page: { readonly id: string; readonly title: string }) => void;
  readonly onClose: () => void;
  readonly queryTargets?: NoteTargetQuery | undefined;
  readonly excludePageId?: string;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const [available, setAvailable] = useState(pages);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [retry, setRetry] = useState(0);
  const client = useNotesClient();
  const version = useNotesVersion();
  const fallback = useNoteCatalogTargets(client, version);
  const provider = queryTargets ?? (pages.length ? undefined : fallback);
  const generation = useRef(0);
  const staticPages = provider ? undefined : pages;

  const run = async (search: string, position: string | undefined, request: number) => {
    if (!provider) return;
    setLoading(true);
    setError(undefined);
    try {
      const page = await provider(search, position);
      if (request !== generation.current) return;
      const selected = page.items.flatMap((item) =>
        item.target.kind === "workspace" || item.target.pageId === excludePageId
          ? []
          : [{ id: item.target.pageId, title: item.title }],
      );
      setAvailable((previous) => (position ? [...previous, ...selected] : selected));
      setCursor(page.nextCursor);
    } catch (reason) {
      if (request === generation.current) setError(catalogErrorMessage(reason));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!provider) {
      setAvailable(staticPages ?? []);
      setLoading(false);
      return;
    }
    const request = ++generation.current;
    setAvailable([]);
    setCursor(undefined);
    setError(undefined);
    setLoading(true);
    const timer = window.setTimeout(() => { void run(query, undefined, request); }, query.trim() ? 180 : 0);
    return () => {
      generation.current++;
      window.clearTimeout(timer);
    };
  }, [provider, query, staticPages, retry, excludePageId]);

  const matches = provider
    ? available
    : available.filter((page) => page.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return (
    <UiDialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      size="md"
      closeLabel="关闭笔记选择"
      aria-label="链接到笔记"
      className="note-page-link-picker"
    >
      <UiDialogHeader>
        <UiDialogTitle>链接到笔记</UiDialogTitle>
      </UiDialogHeader>
      <Input
        aria-label="查找要链接的笔记"
        placeholder="搜索笔记标题"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="note-page-link-picker-list">
        {matches.map((page) => (
          <PageLinkBlock key={page.id} title={page.title} onOpen={() => onSelect(page)} />
        ))}
        {loading && (
          <div className="flex flex-col gap-1.5 py-1" role="status" aria-busy="true">
            <span className="sr-only">正在读取笔记…</span>
            {Array.from({ length: matches.length > 0 ? 2 : 4 }, (_, index) => (
              <div
                key={index}
                aria-hidden="true"
                className="flex h-9 w-full items-center gap-2.5 rounded-xl border border-border/60 bg-card px-2.5"
              >
                <Skeleton aria-hidden="true" className="size-4 shrink-0 rounded-md" />
                <Skeleton
                  aria-hidden="true"
                  className="h-3.5 rounded-md"
                  style={{ width: `${62 + ((index * 11) % 28)}%` }}
                />
              </div>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="m-0 flex items-center justify-between gap-2 py-1 text-[length:var(--ui-font-meta)] text-destructive">
            <span>{error}</span>
            <Button variant="outline" size="xs" type="button" onClick={() => setRetry((value) => value + 1)}>重试</Button>
          </p>
        )}
        {!loading && !error && !matches.length && (
          <p className="m-0 py-1 text-[length:var(--ui-font-meta)] text-muted-foreground">没有找到可链接的笔记</p>
        )}
        {cursor && (
          <Button
            variant="outline"
            size="xs"
            type="button"
            disabled={loading}
            className="mt-1 self-start"
            onClick={() => { void run(query, cursor, ++generation.current); }}
          >
            加载更多笔记
          </Button>
        )}
      </div>
    </UiDialog>
  );
}
