import { useEffect, useRef, useState } from "react";
import { FileBox } from "lucide-react";
import { Skeleton } from "../../ui";
import { notify } from "../../services/notifications";
import { noteEmbedDisplayOf, useNoteEmbedSources } from "./noteEmbeds";
import { registerNoteEmbedRefresh } from "./noteEmbedRefresh";
import {ImageBlockResize, type ImageResizeSource} from "./ImageBlockResize";
import {isImageScale, useImageAvailableWidth} from "./imageSizing";
import "./EmbedBlock.css";
// The frame and handles of a picture that may be narrowed are those of images.
import "./ImageBlockPresentation.css";

/** The widest a picture is shown; `--note-embed-width` in the stylesheet. */
const EMBED_WIDTH = 680;

/** A picture the block shows, with the size its provider gave it. */
interface Picture {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** The provider lets the reader show it narrower, as an image is narrowed. */
  readonly resizable: boolean;
}

type Shown =
  | { readonly status: "loading" }
  | { readonly status: "unselected" }
  | { readonly status: "missing" }
  | {
    readonly status: "available";
    readonly title: string;
    readonly summary: string;
    readonly detail: string;
    /** The content itself, when the provider shows it as a picture. */
    readonly preview: Picture | undefined;
    /** A small picture beside the name of a card. */
    readonly thumbnail: string | undefined;
  }
  | { readonly status: "failed"; readonly message: string };

function failureMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** A note block that refers to content a plugin owns. What it shows comes from
 * the provider in the one embed format: the texts, and the content itself as a
 * picture or a compact card, whichever the provider chooses. The editor draws
 * both; no provider code runs inside it. A picture is the whole block. It is
 * opened with a double click, or Enter; a provider that says its picture may be
 * resized gets the handles and the saved width of an image. Without a live
 * provider the block keeps the stored label and stays in the document. */
export function EmbedBlock({ kind, targetId, labelSnapshot, previewScale, resize }: {
  readonly kind: string;
  readonly targetId: string;
  readonly labelSnapshot: string;
  /** How narrow the reader made a resizable picture, in percent of its width. */
  readonly previewScale?: number | undefined;
  readonly resize?: ImageResizeSource | undefined;
}): React.JSX.Element {
  const sources = useNoteEmbedSources();
  const source = sources?.find((item) => item.kind === kind);
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  const pictureUrl = useRef<Picture | undefined>(undefined);
  const thumbnailUrl = useRef<string | undefined>(undefined);
  // The block's own identity, which a reference notice names it by.
  const blockId = resize?.blockId;

  useEffect(() => {
    const provider = source?.provider;
    if (!targetId) { setShown({ status: "unselected" }); return; }
    if (!provider) { setShown({ status: "loading" }); return; }
    let active = true;
    let request = 0;
    let endReports: (() => void) | undefined;
    const releasePictures = () => {
      if (pictureUrl.current !== undefined) URL.revokeObjectURL(pictureUrl.current.url);
      if (thumbnailUrl.current !== undefined) URL.revokeObjectURL(thumbnailUrl.current);
      pictureUrl.current = undefined;
      thumbnailUrl.current = undefined;
    };
    const show = (next: Shown, current: number): void => {
      if (!active || current !== request) return;
      releasePictures();
      setShown(next);
    };
    const refresh = async (): Promise<void> => {
      const current = ++request;
      try {
        const [description] = await provider.describe(kind, [targetId]);
        if (!active || current !== request) return;
        if (description?.state !== "available") { show({ status: "missing" }, current); return; }
        const display = noteEmbedDisplayOf(description.display);
        const previewPicture = display?.form === "preview"
          ? { url: URL.createObjectURL(display.image), width: display.width, height: display.height, resizable: display.resizable === true }
          : undefined;
        const thumbnailPicture = display?.form === "card" && display.thumbnail !== undefined
          ? URL.createObjectURL(display.thumbnail)
          : undefined;
        // The next pictures exist before the previous ones are released, so a
        // refresh never leaves the block without its image.
        const previousPicture = pictureUrl.current;
        const previousThumbnail = thumbnailUrl.current;
        pictureUrl.current = previewPicture;
        thumbnailUrl.current = thumbnailPicture;
        if (previousPicture !== undefined) URL.revokeObjectURL(previousPicture.url);
        if (previousThumbnail !== undefined) URL.revokeObjectURL(previousThumbnail);
        setShown({
          status: "available", title: description.title ?? labelSnapshot,
          summary: description.summary ?? "", detail: description.detail ?? "",
          preview: previewPicture, thumbnail: thumbnailPicture,
        });
      } catch (reason: unknown) {
        show({ status: "failed", message: failureMessage(reason) }, current);
      }
    };
    void refresh();
    // A reference notice that names this block asks it to read its content
    // again, the same way a report of the provider does.
    const endRefresh = blockId === undefined ? undefined : registerNoteEmbedRefresh({kind, targetId, placementId: blockId}, () => { void refresh(); });
    if (provider.subscribe) {
      // A capability member answers asynchronously, so its release arrives later.
      void provider.subscribe(() => { void refresh(); }).then((end) => {
        if (active) endReports = end;
        else end();
      }, (reason: unknown) => { show({ status: "failed", message: failureMessage(reason) }, ++request); });
    }
    return () => {
      active = false;
      endReports?.();
      endRefresh?.();
      releasePictures();
    };
  }, [source, kind, targetId, labelSnapshot, blockId]);

  const typeLabel = source?.title ?? "嵌入内容";
  const available = shown.status === "available" ? shown : undefined;
  const preview = available?.preview;
  const title = available ? available.title : labelSnapshot || typeLabel;
  // A picture the provider lets be narrowed sits in the frame images use.
  const host = useRef<HTMLDivElement>(null);
  const columnWidth = useImageAvailableWidth(host, resize?.editor);
  const scale = isImageScale(previewScale) ? previewScale : undefined;
  const [dragScale, setDragScale] = useState<number | undefined>(undefined);
  // Opening only navigates, so a read-only surface may do it too. A target the
  // provider no longer has, or none chosen yet, has nothing to open.
  const canOpen = source !== undefined && targetId !== "" && (shown.status === "available" || shown.status === "failed");
  const open = (): void => {
    if (!canOpen) return;
    const provider = source.provider;
    void provider.open({ kind, targetId }).catch((reason: unknown) => {
      notify.error(`note_embed_open_failed：无法打开${typeLabel}：${failureMessage(reason)}`);
    });
  };
  // Until the providers were read once, any kind may still be served by one.
  const meta = sources === undefined ? `正在读取${typeLabel}…`
    : source === undefined ? `提供该${typeLabel}的插件未启用，引用已保留`
    : shown.status === "loading" ? `正在读取${typeLabel}…`
    : shown.status === "unselected" ? `尚未选择${typeLabel}`
    : shown.status === "missing" ? `${typeLabel}已删除或不存在`
    : shown.status === "failed" ? `读取失败：${shown.message}`
    : [typeLabel, shown.detail].filter((part) => part !== "").join(" · ");
  const name = `${typeLabel}：${title}`;
  const text = <>
    <strong className="note-embed-title">{title}</strong>
    {available && available.summary !== "" && <span className="note-embed-summary">{available.summary}</span>}
    <small className="note-embed-meta" role={shown.status === "failed" ? "alert" : undefined}>{meta}</small>
  </>;
  const loading = targetId !== "" && (sources === undefined || (source !== undefined && shown.status === "loading"));
  const body = loading
    ? <>
        <Skeleton aria-hidden="true" className="size-11 shrink-0 rounded-lg" />
        <span className="note-embed-text flex-1 gap-1.5" role="status" aria-busy="true">
          <span className="sr-only">{`正在读取${typeLabel}…`}</span>
          <Skeleton aria-hidden="true" className="h-4 w-40 max-w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3 w-28 max-w-full rounded-md" />
        </span>
      </>
    : preview
      // The content itself, as wide as the block and in the proportions the
      // provider gave. It is the whole block: no name or status beside it.
      ? <span className="note-embed-figure" style={{ aspectRatio: `${preview.width} / ${preview.height}` }}>
          <img src={preview.url} alt="" draggable={false} />
        </span>
      : <>
          <span className="note-embed-picture" aria-hidden="true">
            {available?.thumbnail !== undefined ? <img src={available.thumbnail} alt="" draggable={false} /> : <FileBox size={22} />}
          </span>
          <span className="note-embed-text">{text}</span>
        </>;
  const className = `note-embed${source === undefined ? " note-embed--unavailable" : ""}${canOpen ? "" : " note-embed--static"}${preview ? " note-embed--preview" : ""}`;
  // A picture is never shown wider than its own pixels: the block follows it.
  const size = preview ? { maxWidth: `min(var(--note-embed-width), ${preview.width}px)` } : undefined;
  const identity = { className, style: size, contentEditable: false, "data-embed-kind": kind, "data-target-id": targetId } as const;
  const root = canOpen
    // A pointer opens it with a double click; the hint says so. A click that
    // carries no pointer detail is Enter, or whatever a reader uses to activate it.
    ? <button type="button" {...identity} aria-label={`打开${name}`} title={`双击打开${name}`} onDoubleClick={() => open()}
        onClick={event => { if (event.detail === 0) open(); }}>{body}</button>
    : <div {...identity} role="group" aria-label={name}>{body}</div>;
  // The picture's full width is the narrower of the block's room and its own
  // pixels; a saved step narrows it from there, as it does for an image.
  const resizable = preview?.resizable === true && resize !== undefined;
  const fullWidth = preview ? Math.min(columnWidth || EMBED_WIDTH, EMBED_WIDTH, preview.width) : 0;
  const width = resizable && fullWidth > 0 ? fullWidth * (dragScale ?? scale ?? 100) / 100 : undefined;
  return resizable && resize
    ? <div ref={host} className="note-embed-host"><ImageBlockResize source={resize} subject={source?.title} width={width} availableWidth={fullWidth}
        scale={scale} alignment="left" onPreview={setDragScale}>{root}</ImageBlockResize></div>
    : root;
}
