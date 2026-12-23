import { Component, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type {
  NoteBlockExtensionRenderProps,
  NoteEditorExtensionPack,
  NoteExtensionUnavailableNotice,
  NoteInlineExtensionRenderProps,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { Badge, Skeleton } from "../../ui";
import { useNoteEditorExtensions } from "./NoteEditorExtensionsContext";
import { createNoteExtensionEditorHandle, type NoteExtensionEditorBridge } from "./noteEditorExtensions";
import "./NoteExtensionNodes.css";

interface ErrorBoundaryProps {
  readonly resetKey: string;
  readonly onFallback: (error: unknown) => ReactNode;
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: unknown;
}

class ExtensionRenderErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, error: undefined };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.onFallback(this.state.error);
    }
    return this.props.children;
  }
}

function findInlineRenderer(
  packs: readonly NoteEditorExtensionPack[],
  extensionId: string,
): ComponentType<NoteInlineExtensionRenderProps> | undefined {
  for (const pack of packs) {
    const renderer = pack.inlineRenderers?.[extensionId];
    if (renderer) return renderer;
  }
  return undefined;
}

function findBlockRenderer(
  packs: readonly NoteEditorExtensionPack[],
  extensionId: string,
): ComponentType<NoteBlockExtensionRenderProps> | undefined {
  for (const pack of packs) {
    const renderer = pack.blockRenderers?.[extensionId];
    if (renderer) return renderer;
  }
  return undefined;
}

function buildUnavailableNotice({
  extensionId,
  extensionLabel,
  fallbackText,
  kind,
  reason,
}: {
  readonly extensionId: string;
  readonly extensionLabel: string;
  readonly fallbackText: string;
  readonly kind: "inline" | "block";
  readonly reason: "provider_unavailable" | "render_failed";
}): NoteExtensionUnavailableNotice {
  const label = extensionLabel || extensionId || (kind === "inline" ? "扩展内容" : "扩展块");
  const message = reason === "render_failed"
    ? `扩展「${label}」渲染失败，已保留原始内容`
    : `扩展「${label}」不可用（所属插件未启用或未加载），已保留原始内容`;
  return {
    extensionId,
    kind,
    title: label,
    message,
    fallbackText,
    reason,
  };
}

function DefaultUnavailableInline({ notice }: { readonly notice: NoteExtensionUnavailableNotice }): React.JSX.Element {
  return (
    <span
      className="note-inline-extension note-inline-extension--unavailable"
      data-inline-extension-id={notice.extensionId}
      data-extension-status="unavailable"
      title={notice.message}
      aria-label={notice.message}
    >
      <AlertTriangle className="note-inline-extension__icon" size={12} aria-hidden="true" />
      <span className="note-inline-extension__text">{notice.fallbackText || notice.title}</span>
    </span>
  );
}

function DefaultUnavailableBlock({ notice }: { readonly notice: NoteExtensionUnavailableNotice }): React.JSX.Element {
  return (
    <div
      className="note-extension-block note-extension-block--unavailable"
      data-extension-id={notice.extensionId}
      data-extension-status="unavailable"
      role="status"
    >
      <div className="note-extension-block__header">
        <Badge variant="outline" className="note-extension-block__badge">
          <AlertTriangle size={12} aria-hidden="true" />
          <span>{notice.title}</span>
        </Badge>
        <span className="note-extension-block__status-text">{notice.message}</span>
      </div>
      {notice.fallbackText && notice.fallbackText !== notice.title && (
        <div className="note-extension-block__fallback">{notice.fallbackText}</div>
      )}
    </div>
  );
}

export function InlineExtensionView({
  extensionId,
  extensionLabel,
  payloadJson,
  fallbackText,
  editor,
}: {
  readonly extensionId: string;
  readonly extensionLabel: string;
  readonly payloadJson: string;
  readonly fallbackText: string;
  readonly editor: NoteExtensionEditorBridge;
}): React.JSX.Element {
  const ctx = useNoteEditorExtensions();
  const hostRef = useRef<HTMLSpanElement>(null);
  const [domPlacement, setDomPlacement] = useState<{ readonly blockId: string; readonly nthInBlock: number }>({
    blockId: "",
    nthInBlock: 0,
  });

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const blockEl = el.closest<HTMLElement>("[data-id]");
    const blockId = blockEl?.dataset.id ?? "";
    let nthInBlock = 0;
    if (blockEl) {
      const inlineEls = [...blockEl.querySelectorAll<HTMLElement>('[data-inline-content-type="inlineExtension"]')]
        .filter(candidate => candidate.closest<HTMLElement>("[data-id]") === blockEl);
      const index = inlineEls.findIndex(candidate => candidate.contains(el));
      if (index >= 0) nthInBlock = index;
    }
    setDomPlacement(prev => (prev.blockId === blockId && prev.nthInBlock === nthInBlock ? prev : { blockId, nthInBlock }));
  }, [ctx.occurrences, extensionId, payloadJson]);

  const fallbackHandle = useMemo(() => createNoteExtensionEditorHandle({
    editor,
    getDocumentId: () => ctx.documentId,
    isReadOnly: () => ctx.readOnly,
  }), [editor, ctx.documentId, ctx.readOnly]);
  const handle = ctx.editorHandle ?? fallbackHandle;

  const matchingInBlock = domPlacement.blockId
    ? ctx.occurrences.filter(o => o.kind === "inline" && o.blockId === domPlacement.blockId)
    : [];
  const matched = matchingInBlock[domPlacement.nthInBlock]
    ?? ctx.occurrences.find(o => o.kind === "inline" && o.extensionId === extensionId && o.payloadJson === payloadJson);
  const resolvedBlockId = domPlacement.blockId || matched?.blockId || "";
  const occurrenceIndex = matched?.orderIndex ?? 0;

  const Renderer = findInlineRenderer(ctx.packs, extensionId);

  if (!Renderer) {
    if (ctx.status === "loading") {
      return (
        <span
          ref={hostRef}
          className="note-inline-extension note-inline-extension--loading"
          data-inline-extension-id={extensionId}
          data-extension-status="loading"
          contentEditable={false}
        >
          {fallbackText || extensionLabel}
        </span>
      );
    }
    const notice = buildUnavailableNotice({
      extensionId,
      extensionLabel,
      fallbackText,
      kind: "inline",
      reason: "provider_unavailable",
    });
    return (
      <span
        ref={hostRef}
        className="note-inline-extension-host"
        data-inline-extension-id={extensionId}
        contentEditable={false}
      >
        {ctx.renderUnavailable(notice, () => <DefaultUnavailableInline notice={notice} />)}
      </span>
    );
  }

  const resetKey = `${extensionId}:${payloadJson}:${ctx.providerRevision}`;
  return (
    <span
      ref={hostRef}
      className="note-inline-extension-host"
      data-inline-extension-id={extensionId}
      contentEditable={false}
    >
      <ExtensionRenderErrorBoundary
        resetKey={resetKey}
        onFallback={() => {
          const notice = buildUnavailableNotice({
            extensionId,
            extensionLabel,
            fallbackText,
            kind: "inline",
            reason: "render_failed",
          });
          return ctx.renderUnavailable(notice, () => <DefaultUnavailableInline notice={notice} />);
        }}
      >
        <Renderer
          documentId={ctx.documentId}
          blockId={resolvedBlockId}
          occurrenceIndex={occurrenceIndex}
          occurrences={ctx.occurrences}
          extensionId={extensionId}
          extensionLabel={extensionLabel}
          payloadJson={payloadJson}
          fallbackText={fallbackText}
          readOnly={ctx.readOnly}
          editor={handle}
        />
      </ExtensionRenderErrorBoundary>
    </span>
  );
}

export function ExtensionBlockView({
  blockId,
  extensionId,
  extensionLabel,
  payloadJson,
  fallbackText,
  editor,
}: {
  readonly blockId: string;
  readonly extensionId: string;
  readonly extensionLabel: string;
  readonly payloadJson: string;
  readonly fallbackText: string;
  readonly editor: NoteExtensionEditorBridge;
}): React.JSX.Element {
  const ctx = useNoteEditorExtensions();
  const fallbackHandle = useMemo(() => createNoteExtensionEditorHandle({
    editor,
    getDocumentId: () => ctx.documentId,
    isReadOnly: () => ctx.readOnly,
  }), [editor, ctx.documentId, ctx.readOnly]);
  const handle = ctx.editorHandle ?? fallbackHandle;

  const matched = ctx.occurrences.find(o => o.kind === "block" && o.blockId === blockId);
  const occurrenceIndex = matched?.orderIndex ?? 0;

  const Renderer = findBlockRenderer(ctx.packs, extensionId);

  if (!Renderer) {
    if (ctx.status === "loading") {
      return (
        <div
          className="note-extension-block note-extension-block--loading"
          data-extension-id={extensionId}
          data-extension-status="loading"
          role="status"
          aria-busy="true"
          contentEditable={false}
        >
          <span className="sr-only">{`正在加载${extensionLabel || extensionId}…`}</span>
          <Skeleton aria-hidden="true" className="h-4 w-36 max-w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3 w-56 max-w-full rounded-md" />
        </div>
      );
    }
    const notice = buildUnavailableNotice({
      extensionId,
      extensionLabel,
      fallbackText,
      kind: "block",
      reason: "provider_unavailable",
    });
    return (
      <div
        className="note-extension-block-host"
        data-extension-id={extensionId}
        contentEditable={false}
      >
        {ctx.renderUnavailable(notice, () => <DefaultUnavailableBlock notice={notice} />)}
      </div>
    );
  }

  const resetKey = `${extensionId}:${payloadJson}:${ctx.providerRevision}`;
  return (
    <div
      className="note-extension-block-host"
      data-extension-id={extensionId}
      contentEditable={false}
    >
      <ExtensionRenderErrorBoundary
        resetKey={resetKey}
        onFallback={() => {
          const notice = buildUnavailableNotice({
            extensionId,
            extensionLabel,
            fallbackText,
            kind: "block",
            reason: "render_failed",
          });
          return ctx.renderUnavailable(notice, () => <DefaultUnavailableBlock notice={notice} />);
        }}
      >
        <Renderer
          documentId={ctx.documentId}
          blockId={blockId}
          occurrenceIndex={occurrenceIndex}
          occurrences={ctx.occurrences}
          extensionId={extensionId}
          extensionLabel={extensionLabel}
          payloadJson={payloadJson}
          fallbackText={fallbackText}
          readOnly={ctx.readOnly}
          editor={handle}
        />
      </ExtensionRenderErrorBoundary>
    </div>
  );
}
