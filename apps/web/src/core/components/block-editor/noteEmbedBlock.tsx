import { createReactBlockSpec } from "@blocknote/react";
import { EmbedBlock } from "./EmbedBlock";

/** A reference to content a plugin owns. The kind names the provider, the target
 * is its id, and the label is what the note keeps when the provider is absent.
 * The kind's default passes the note decoder, so a block inserted without props
 * is preserved rather than rejected when the note is saved. */
export const noteEmbedBlock = createReactBlockSpec(
  {
    type: "embed",
    propSchema: {
      kind: { default: "unspecified" },
      targetId: { default: "" },
      labelSnapshot: { default: "嵌入内容" },
      // How narrow the reader made a picture the provider lets be resized, in
      // percent of its width. Zero is its full width, and is not stored.
      previewScale: { default: 0 },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => <EmbedBlock kind={block.props.kind} targetId={block.props.targetId} labelSnapshot={block.props.labelSnapshot}
      previewScale={block.props.previewScale || undefined}
      resize={{blockId: block.id, editor, onScaleChange: previewScale => {
        if (editor.isEditable && editor.getBlock(block.id)) editor.updateBlock(block.id, {props: {previewScale}});
      }}} />,
    // Clipboard and export render in a separate root that has no providers.
    toExternalHTML: ({ block }) => <a data-embed-kind={block.props.kind} data-embed-target={block.props.targetId}>{block.props.labelSnapshot}</a>,
    parse: (element) => element.tagName === "A" && element.hasAttribute("data-embed-kind")
      ? {
        kind: element.getAttribute("data-embed-kind") ?? "unspecified",
        targetId: element.getAttribute("data-embed-target") ?? "",
        labelSnapshot: element.textContent ?? "嵌入内容",
      }
      : undefined,
  },
);
