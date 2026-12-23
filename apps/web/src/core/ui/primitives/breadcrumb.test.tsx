// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./breadcrumb";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Breadcrumb primitives", () => {
  it("renders accessible shadcn/ui Rhea breadcrumb structure with asChild button, separator, ellipsis, and current page", async () => {
    const onRoot = vi.fn();
    await act(async () => {
      root.render(
        <Breadcrumb aria-label="文档路径">
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <button type="button" onClick={onRoot}>全部</button>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbEllipsis />
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>当前页</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>,
      );
    });

    const nav = host.querySelector<HTMLElement>('nav[aria-label="文档路径"]')!;
    expect(nav.getAttribute("data-slot")).toBe("breadcrumb");
    expect(nav.querySelector('[data-slot="breadcrumb-list"]')?.tagName).toBe("OL");
    expect(nav.querySelectorAll('[data-slot="breadcrumb-separator"]')).toHaveLength(2);
    expect(nav.querySelector('[data-slot="breadcrumb-ellipsis"]')?.getAttribute("aria-hidden")).toBe("true");
    const page = nav.querySelector<HTMLElement>('[data-slot="breadcrumb-page"]')!;
    expect(page.getAttribute("aria-current")).toBe("page");
    expect(page.textContent).toBe("当前页");

    const button = nav.querySelector<HTMLButtonElement>('[data-slot="breadcrumb-link"]')!;
    expect(button.tagName).toBe("BUTTON");
    await act(async () => { button.click(); });
    expect(onRoot).toHaveBeenCalledOnce();
  });
});
