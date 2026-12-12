import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const QUOTATION_FONT_FAMILY = "Research Assistant Quotes";

describe("quotation typography font stack", () => {
  it("does not prepend the full-width Chinese quotation subset font in global styles", () => {
    const styles = readFileSync(
      resolve(process.cwd(), "apps/web/src/core/styles.css"),
      "utf8",
    );

    expect(styles).not.toContain("QuotationTypography.css");
    expect(styles).not.toContain(QUOTATION_FONT_FAMILY);
    expect(styles).toMatch(
      /--app-font-family:\s*Inter,\s*"SF Pro Display",/u,
    );
    expect(
      existsSync(
        resolve(process.cwd(), "apps/web/src/core/components/QuotationTypography.css"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        resolve(process.cwd(), "apps/web/public/resources/quotation-font"),
      ),
    ).toBe(false);
  });

  it("uses the application font stack in TextDocumentPreview without hijacking curly quotes", () => {
    const previewStyles = readFileSync(
      resolve(
        process.cwd(),
        "apps/web/src/core/components/text-editor/TextDocumentPreview.css",
      ),
      "utf8",
    );

    expect(previewStyles).not.toContain(QUOTATION_FONT_FAMILY);
    expect(previewStyles).toMatch(
      /\.text-document-preview \{[^}]*font-family:\s*var\(--app-font-family\);/u,
    );
  });

  it("keeps AgentPanel markdown heading serif typography without hijacking curly quotes", () => {
    const agentStyles = readFileSync(
      resolve(
        process.cwd(),
        "apps/web/src/core/features/agent/presentation/AgentPanel.css",
      ),
      "utf8",
    );

    expect(agentStyles).not.toContain(QUOTATION_FONT_FAMILY);
    expect(agentStyles).toMatch(
      /\.agent-markdown :is\(h1, h2, h3, h4, h5, h6\) \{[^}]*font-family:\s*Georgia,\s*"Songti SC",\s*serif;/u,
    );
  });
});
