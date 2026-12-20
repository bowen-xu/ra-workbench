// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CodeBlock, CodeBlockContent } from "./code-block";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let dispose: (() => Promise<void>) | undefined;

afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

async function mount(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  dispose = async () => {
    await act(async () => {
      root.unmount();
    });
  };
  await act(async () => {
    root.render(element);
  });
  return container;
}

describe("CodeBlockContent", () => {
  it("renders inline stream-reveal glyph spans horizontally inside block code instead of vertical grid rows", async () => {
    const sample = "\\title{A Roadmap Toward Artificial General Intelligence}";
    const container = await mount(
      <CodeBlock>
        <CodeBlockContent wrap>
          {[...sample].map((glyph, index) => (
            <span key={index} className="stream-reveal-glyph">
              {glyph}
            </span>
          ))}
        </CodeBlockContent>
      </CodeBlock>,
    );

    const pre = container.querySelector('[data-slot="code-block-content"]');
    const code = container.querySelector('[data-slot="code-block-code"]');
    expect(pre).not.toBeNull();
    expect(pre?.hasAttribute("data-numbered")).toBe(false);
    expect(code).not.toBeNull();
    expect(code?.className.split(/\s+/u)).toContain("block");
    expect(code?.className.split(/\s+/u)).not.toContain("grid");
    expect(code?.textContent).toBe(sample);
  });

  it("enables numbered line rows when lineNumbers is true", async () => {
    const container = await mount(
      <CodeBlock>
        <CodeBlockContent lineNumbers>{"\\documentclass{article}\n\\begin{document}"}</CodeBlockContent>
      </CodeBlock>,
    );

    const pre = container.querySelector('[data-slot="code-block-content"]');
    const lines = container.querySelectorAll('[data-slot="code-block-line"]');
    expect(pre?.getAttribute("data-numbered")).toBe("true");
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toBe("\\documentclass{article}");
    expect(lines[1]?.textContent).toBe("\\begin{document}");
  });
});
