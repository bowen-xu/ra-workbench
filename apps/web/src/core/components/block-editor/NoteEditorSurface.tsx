import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { useLayoutEffect, useState, type MouseEvent, type ReactNode } from "react";
import type {
  NoteEditorExtensionPack,
  NoteExtensionUnavailableNotice,
  NoteTocSectionContribution,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { BlockEditor, type BlockEditorProps, type BlockEditorInstance } from "./BlockEditor";
import type { BlockTreeNode } from "./blockSelectionRoots";
import { SlashSuggestionMenu } from "./SynchronizedSuggestionMenu";
import { EditorSuggestionMenu } from "./EditorSuggestionMenu";
import type { NoteEditingSource } from "./noteEditingCommands";
import "./NoteEditorSurface.css";
import { EquationSuggestionMenu } from "./EquationSuggestionMenu";
import { TableMediaControls, type TableMediaEditor } from "./TableMediaControls";
import { NoteBlockActionsContext } from "./NoteBlockActions";
import { BlockSourceNavigationController, type BlockSourceNavigation } from "./BlockSourceNavigation";
import { notePasteFormatting } from "./notePasteFormatting";
import { CaptionBlockLayout } from "./CaptionBlockLayout";
import { ImageClipboard } from "./ImageClipboard";
import { PlainTextPaste } from "./PlainTextPaste";
import { noteToggleEditing } from "./noteToggleEditing";
import { insertNoteEmbed, noteSurfaceSlashItems, type NoteEmbedEditor, type NoteEmbedInsertion } from "./noteEmbedCommands";
import { EmbedPickerDialog } from "./EmbedPickerDialog";
import { BlockEditorSearchBar } from "./BlockEditorSearchBar";
import type { BlockEditorTocOptions } from "./blockEditorToc";
import type { NoteExtensionEditorBridge } from "./noteEditorExtensions";
import { NoteEditorExtensionsRuntimeProvider, useNoteEditorExtensions } from "./NoteEditorExtensionsContext";

interface Props<Block extends BlockTreeNode> extends Omit<BlockEditorProps<Block>, "defaultSlashMenu" | "editor"> {
  readonly editor: BlockEditorInstance<Block> & NoteEditingSource;
  readonly documentId?: string | undefined;
  readonly extensions?: boolean | undefined;
  readonly toc?: boolean | BlockEditorTocOptions | undefined;
  readonly extensionPacks?: readonly NoteEditorExtensionPack[] | undefined;
  readonly tocExtensions?: readonly NoteTocSectionContribution[] | undefined;
  readonly renderUnavailableExtension?: ((notice: NoteExtensionUnavailableNotice) => ReactNode) | undefined;
  readonly onCommandUnavailable?: ((notice: NoteExtensionUnavailableNotice) => void) | undefined;
  readonly additionalSlashItems?: readonly DefaultReactSuggestionItem[];
  /** Lists the embed content that plugins offer, each kind as one `/` menu entry. */
  readonly embeds?: boolean;
  readonly blockSourcePath?: readonly string[];
  readonly sourceNavigation?: BlockSourceNavigation | undefined;
  readonly onOpenSourceLink?: (href: string) => void;
}

function NoteEditorSurfaceContent<Block extends BlockTreeNode>({
  additionalSlashItems = [],
  embeds = false,
  blockSourcePath,
  sourceNavigation,
  onOpenSourceLink,
  onClickCapture,
  onAuxClickCapture,
  toc = true,
  children,
  className,
  ...props
}: Omit<
  Props<Block>,
  "documentId" | "extensions" | "extensionPacks" | "tocExtensions" | "renderUnavailableExtension" | "onCommandUnavailable"
>): React.JSX.Element {
  const [embedInsertion, setEmbedInsertion] = useState<NoteEmbedInsertion>();
  const { getSlashItems } = useNoteEditorExtensions();
  useLayoutEffect(() => {
    const extension = notePasteFormatting();
    const toggleEditing = noteToggleEditing();
    props.editor.registerExtension(extension);
    props.editor.registerExtension(toggleEditing);
    return () => {
      props.editor.unregisterExtension("note-toggle-editing");
      props.editor.unregisterExtension(extension.key);
    };
  }, [props.editor]);
  const openSource = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = anchor?.getAttribute("href");
    if (!onOpenSourceLink || !href || !/^source:/iu.test(href)) return false;
    event.preventDefault(); event.stopPropagation(); onOpenSourceLink(href); return true;
  };
  return <NoteBlockActionsContext.Provider value={blockSourcePath ? { sourcePath: blockSourcePath } : {}}>
    <BlockEditor {...props} toc={toc} className={`note-editor-surface${className ? ` ${className}` : ""}`} defaultSlashMenu={false}
      onClickCapture={event => { if (!openSource(event)) onClickCapture?.(event); }}
      onAuxClickCapture={event => { if (!openSource(event)) onAuxClickCapture?.(event); }}>
      {children}
      <BlockEditorSearchBar editor={props.editor} readOnly={props.readOnly} />
      <BlockSourceNavigationController editor={props.editor} navigation={sourceNavigation} />
      <TableMediaControls editor={props.editor as unknown as TableMediaEditor} />
      <CaptionBlockLayout editor={props.editor} />
      <ImageClipboard editor={props.editor} />
      <PlainTextPaste />
      {!props.readOnly && <>
        <EquationSuggestionMenu />
        <EditorSuggestionMenu suggestionMenuComponent={SlashSuggestionMenu}
          getItems={async query => noteSurfaceSlashItems({
            editor: props.editor,
            query,
            embeds,
            additional: additionalSlashItems,
            extensionItems: getSlashItems(),
            onChooseEmbed: (source, blockId) => setEmbedInsertion({ source, blockId }),
          })} triggerCharacter="/"
          floatingUIOptions={{ elementProps: { className: "note-slash-menu-popover" } }} />
        {embedInsertion && <EmbedPickerDialog source={embedInsertion.source}
          onClose={() => { setEmbedInsertion(undefined); props.editor.focus(); }}
          onSelect={item => {
            insertNoteEmbed(props.editor as unknown as NoteEmbedEditor, embedInsertion.source, item, embedInsertion.blockId);
            setEmbedInsertion(undefined); props.editor.focus();
          }} />}
      </>}
    </BlockEditor>
  </NoteBlockActionsContext.Provider>;
}

/** Shared note editing UI. Hosts inject their schema/session, persistence,
 * resource commands and optional review/navigation controls. */
export function NoteEditorSurface<Block extends BlockTreeNode>({
  documentId,
  extensions = true,
  extensionPacks,
  tocExtensions,
  renderUnavailableExtension,
  onCommandUnavailable,
  ...props
}: Props<Block>): React.JSX.Element {
  return (
    <NoteEditorExtensionsRuntimeProvider
      editor={props.editor as unknown as NoteExtensionEditorBridge}
      documentId={documentId}
      readOnly={Boolean(props.readOnly)}
      extensionsEnabled={extensions}
      extensionPacks={extensionPacks}
      tocExtensions={tocExtensions}
      renderUnavailableExtension={renderUnavailableExtension}
      onCommandUnavailable={onCommandUnavailable}
    >
      <NoteEditorSurfaceContent {...props} />
    </NoteEditorExtensionsRuntimeProvider>
  );
}
