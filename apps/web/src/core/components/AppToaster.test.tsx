/** @vitest-environment happy-dom */
import fs from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { notify } from "../services/notifications";
import { AppToaster } from "./AppToaster";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AppToaster shadcn/ui Sonner styling", () => {
  it("renders Lucide semantic icons, inside-card close button class, and wraps long source:// descriptions", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const id = "shadcn-sonner-smoke";
    const uri = "source://example-domain/workspaces/ws_0193/documents/doc_very_long_identifier_for_wrapping_verification";
    try {
      await act(async () => { root.render(<AppToaster />); });
      await act(async () => {
        notify.success("已复制来源链接", { id, description: uri });
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      const toast = document.querySelector<HTMLElement>("[data-sonner-toast].app-toast.app-toast-success");
      expect(toast).not.toBeNull();
      expect(toast!.querySelector("[data-icon] svg.app-toast-glyph")).not.toBeNull();
      expect(toast!.querySelector("[data-title].app-toast-title")?.textContent).toBe("已复制来源链接");
      expect(toast!.querySelector("[data-description].app-toast-description")?.textContent).toBe(uri);
      const closeButton = toast!.querySelector<HTMLButtonElement>("[data-close-button].app-toast-close");
      expect(closeButton).not.toBeNull();
      expect(closeButton!.getAttribute("aria-label")).toBe("关闭通知");
      expect(closeButton!.querySelector("svg.app-toast-close-icon")).not.toBeNull();
    } finally {
      await act(async () => { notify.dismiss(id); root.unmount(); });
      host.remove();
    }
  });

  it("uses pure Rhea + Olive CSS tokens with zero hardcoded hex colors and no thick left accent border", () => {
    const css = fs.readFileSync(path.resolve(import.meta.dirname, "AppToaster.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toContain("border-left-width");
    expect(css).not.toContain("border-left-color");
    expect(css).toContain("var(--popover)");
    expect(css).toContain("var(--popover-foreground)");
    expect(css).toContain("var(--border)");
    expect(css).toContain("var(--muted-foreground)");
    expect(css).toContain("var(--accent)");
    expect(css).toContain("var(--radius)");
    expect(css).toContain("var(--trust-trusted)");
    expect(css).toContain("var(--trust-reviewable)");
    expect(css).toContain("var(--destructive)");
    expect(css).toContain("word-break: break-word");
    expect(css).toContain("position: static !important");
    expect(css).toContain("order: 99 !important");
  });
});
