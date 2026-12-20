import { ChevronRight } from "lucide-react";
import type { AgentSubmissionInput } from "@research-assistant/core/agent";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../ui";
import { NoteInstructionProfilePreview } from "./NoteInstructionProfilePreview";

export function NoteFrozenSubmission({ input }: { readonly input: AgentSubmissionInput }): React.JSX.Element {
  return (
    <>
      <strong>{input.model.providerId} · {input.model.modelId}</strong>
      <p>来源：{input.context[0]?.revision} · 消息将与此冻结版本一起发送给模型。</p>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" type="button" className="note-agent-collapsible-trigger">
            <ChevronRight className="note-agent-collapsible-chevron size-3.5" aria-hidden="true" />
            <span>查看发送内容</span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
          <p>{input.text}</p>
          <pre>{input.context[0]?.text}</pre>
        </CollapsibleContent>
      </Collapsible>
      <NoteInstructionProfilePreview input={input} />
    </>
  );
}
