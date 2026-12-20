import { Check, ChevronDown, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ControlHint } from "../ControlHint";
import { UiDropdownMenu, UiDropdownMenuItem } from "../../ui/overlay/UiDropdownMenu";
import { Button } from "../../ui/primitives/button";
import { notify } from "../../services/notifications";
import { useEditorReadOnly } from "./EditorReadOnly";
import { blockCodeLanguages } from "./codeBlockSyntax";

export function CodeBlockView({ language, choose, source, contentRef }: {
  readonly language: string;
  readonly choose: (language: string) => void;
  readonly source: () => string;
  readonly contentRef: (element: HTMLElement | null) => void;
}): React.JSX.Element {
  const readOnly = useEditorReadOnly();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const name = blockCodeLanguages[language as keyof typeof blockCodeLanguages]?.name ?? language;
  const copy = async () => {
    try { await navigator.clipboard.writeText(source()); if (active.current) setCopyState("copied"); }
    catch { if (active.current) { setCopyState("failed"); notify.error("复制失败，请重试或手动选择代码复制"); } }
  };
  return <>
    <div className="code-block-controls" contentEditable={false}>
      <UiDropdownMenu label="代码语言" menuLabel="选择代码语言" className="code-language-control"
        triggerClassName="code-language-trigger" contentClassName="code-language-menu" portal disabled={readOnly}
        trigger={<><span>{name}</span><ChevronDown aria-hidden="true" /></>}>
        {Object.entries(blockCodeLanguages).map(([key, item]) => <UiDropdownMenuItem key={key}
          role="menuitemradio" aria-checked={language === key}
          shortcut={language === key ? <Check className="size-3.5" aria-hidden="true" /> : undefined}
          onClick={() => { if (!readOnly) choose(key); }}>
          {item.name}
        </UiDropdownMenuItem>)}
      </UiDropdownMenu>
      <ControlHint content={copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败，请重试" : "复制代码"}>
        <Button type="button" variant="ghost" size="icon-sm" className="code-copy-button" aria-label="复制代码"
          onMouseDown={event => event.preventDefault()} onMouseLeave={() => setCopyState("idle")} onClick={() => { void copy(); }}>
          {copyState === "copied" ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        </Button>
      </ControlHint>
    </div>
    <pre><code ref={contentRef} /></pre>
  </>;
}
