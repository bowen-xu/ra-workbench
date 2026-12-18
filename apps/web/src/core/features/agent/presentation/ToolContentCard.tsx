import type { ReactNode } from "react";
import { AgentMessageCopyButton } from "../../../public/agentPresentation/AgentMessageCopyButton";
import { CodeBlock, CodeBlockActions, CodeBlockHeader, CodeBlockTitle } from "../../../public/ui";
/** The owning history row scrolls the complete card, including its header. */

export function ToolContentCard({ title, copy, label, children, className = "" }: {
  readonly title: ReactNode;
  readonly copy: string;
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <CodeBlock size="sm" className={`tool-content-card ${className}`.trim()}>
      <CodeBlockHeader className="tool-content-card-header">
        <CodeBlockTitle className="tool-content-card-title">{title}</CodeBlockTitle>
        <CodeBlockActions>
          <AgentMessageCopyButton value={copy} label={label} className="tool-content-copy" />
        </CodeBlockActions>
      </CodeBlockHeader>
      {children}
    </CodeBlock>
  );
}
