import { DialogHeading } from "@ariakit/react";
import { X } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import {
  noteBlockId,
  notePageId,
  type NoteBlockId,
  type NoteLink,
  type NotePage,
  type NotePageId,
} from "@research-assistant/core/notes";
import { Dialog } from "../../../components/overlay/OverlayDialog";
import { Button, Skeleton } from "../../../ui";
import { catalogErrorMessage } from "../noteCatalogError";

interface NoteRelationsProps {
  readonly finalFocus: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly outgoing?: readonly NoteLink[];
  readonly backlinks: readonly NoteLink[];
  readonly pages: readonly NotePage[];
  readonly readPageMetadata?: ((ids: readonly NotePageId[]) => Promise<readonly NotePage[]>) | undefined;
  readonly onOpenPage: (id: NotePageId) => void;
  readonly onOpenReading: (id: NoteBlockId) => void;
}

export function NoteRelations({ outgoing, backlinks, pages, onOpenPage, onOpenReading, onClose, finalFocus, readPageMetadata }: NoteRelationsProps): React.JSX.Element {
  const [loaded, setLoaded] = useState<readonly NotePage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const known = new Map([...loaded, ...pages].map((page) => [page.id, page]));
  const missing = [...new Set(backlinks.map((link) => link.sourcePageId))].filter((id) => !known.has(id));
  const signature = JSON.stringify(missing);

  useEffect(() => {
    if (!readPageMetadata || !missing.length) return;
    let current = true;
    setLoading(true);
    setError(undefined);
    void (async () => {
      const result: NotePage[] = [];
      for (let offset = 0; current && offset < missing.length; offset += 200) {
        result.push(...await readPageMetadata(missing.slice(offset, offset + 200)));
      }
      if (current) {
        setLoading(false);
        setLoaded((previous) => [...previous, ...result]);
      }
    })().catch((reason) => {
      if (current) {
        setLoading(false);
        setError(catalogErrorMessage(reason));
      }
    });
    return () => { current = false; };
  }, [readPageMetadata, signature, retry]);

  return (
    <Dialog open portal modal={false} hideOnInteractOutside={false} finalFocus={finalFocus} onClose={onClose} className="note-relations" aria-label="出链与反链">
      <header>
        <DialogHeading render={<h2 />}>出链与反链</DialogHeading>
        <Button variant="ghost" size="icon-xs" aria-label="关闭出链与反链" onClick={onClose} type="button">
          <X aria-hidden="true" className="size-3.5" />
        </Button>
      </header>
      {loading && (
        <div className="flex flex-col gap-3" role="status" aria-busy="true">
          <span className="sr-only">正在读取引用页面…</span>
          {Array.from({ length: 2 }, (_, sectionIndex) => (
            <div key={sectionIndex} aria-hidden="true" className="flex flex-col gap-1.5">
              <Skeleton aria-hidden="true" className="h-3 w-12 rounded-md" />
              <Skeleton aria-hidden="true" className="h-8 w-full rounded-xl" />
              <Skeleton aria-hidden="true" className="h-8 w-full rounded-xl" />
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 flex items-center justify-between gap-2 text-[length:var(--ui-font-meta)] text-destructive">
          <span>{error}</span>
          <Button variant="outline" size="xs" type="button" onClick={() => setRetry((value) => value + 1)}>重试</Button>
        </p>
      )}
      {outgoing !== undefined && (
        <section>
          <strong>出链</strong>
          {outgoing.length === 0 ? (
            <small>尚未引用其他研究对象</small>
          ) : (
            outgoing.map((link) => (
              <Button
                variant="secondary"
                className={`note-relations-item${link.isBroken ? " broken" : ""}`}
                key={link.id}
                onClick={() => {
                  if (link.target.kind === "note_page") onOpenPage(notePageId(link.target.id));
                  else if (link.target.kind === "reading_note") onOpenReading(noteBlockId(link.target.id));
                  else {
                    onClose();
                    window.dispatchEvent(new CustomEvent("research-assistant:open-research-target", { detail: link.target }));
                  }
                }}
                type="button"
              >
                <span>{link.target.labelSnapshot || link.target.id}</span>
                <small>{link.relation}{link.isBroken ? " · 目标不可用" : ""}</small>
              </Button>
            ))
          )}
        </section>
      )}
      <section>
        <strong>反链</strong>
        {backlinks.length === 0 ? (
          <small>尚无页面引用这条笔记</small>
        ) : (
          backlinks.map((link) => (
            <Button
              variant="secondary"
              className="note-relations-item"
              key={link.id}
              onClick={() => onOpenPage(link.sourcePageId)}
              type="button"
            >
              <span>{known.get(link.sourcePageId)?.title ?? link.sourcePageId}</span>
              <small>{link.relation}</small>
            </Button>
          ))
        )}
      </section>
    </Dialog>
  );
}
