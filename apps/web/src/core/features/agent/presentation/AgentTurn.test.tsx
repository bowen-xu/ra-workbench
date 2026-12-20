/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentTurn } from "./AgentTurn";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it.each([false, true])("shows a static terminal status only for an unsuccessful final-only reply (failed=%s)", async failed => {
  await act(async () => root.render(<AgentTurn turnId="turn" running={false} aborted={false}
    failed={failed} hasProcess={false} thinking={false} startedAtMs={1_000} finishedAtMs={4_900}
    finalMessage={<p data-test-final>Partial answer</p>}>{null}</AgentTurn>));
  expect(host.querySelector("details, summary, svg")).toBeNull();
  expect(host.querySelector("[data-test-final]")?.textContent).toBe("Partial answer");
  expect(host.querySelector('[data-shimmer-active="true"]')).toBeNull();
  if (failed) {
    const status = host.querySelector('[data-agent-activity="failed"]')!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.querySelector(".agent-turn-status")?.textContent).toBe("未完成 · 3秒");
    await act(async () => status.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(host.querySelector("details, summary")).toBeNull();
  } else expect(host.querySelector(".agent-turn-status, .agent-turn-header")).toBeNull();
});

it("keeps an unsuccessful process in its existing disclosure without adding a second status", async () => {
  await act(async () => root.render(<AgentTurn turnId="turn" running={false} aborted={false}
    failed hasProcess thinking={false} startedAtMs={1_000} finishedAtMs={4_900}
    finalMessage={<p>Final partial answer</p>}><p>Earlier process</p></AgentTurn>));
  const disclosure = host.querySelector<HTMLDetailsElement>(".agent-turn-process")!;
  expect(disclosure.open).toBe(false);
  expect(disclosure.querySelector("summary")?.textContent).toBe("未完成 · 3秒");
  expect(host.querySelectorAll(".agent-turn-status")).toHaveLength(1);
  expect(host.querySelector('[data-agent-activity="failed"]')).toBeNull();
  await act(async () => disclosure.querySelector("summary")!.click());
  expect(disclosure.open).toBe(true);
});

it.each(["process", "aborted"] as const)("retains the same response DOM when the turn becomes %s", async change => {
  const render = (changed: boolean) => root.render(<AgentTurn turnId="turn" running={!changed}
    aborted={changed && change === "aborted"} hasProcess={changed && change === "process"} thinking={false}
    finalMessage={null}><p data-process-text>Already displayed response</p></AgentTurn>);
  await act(async () => render(false));
  const content = host.querySelector("[data-process-text]");
  expect(content).not.toBeNull();
  await act(async () => render(true));
  expect(host.querySelector("[data-process-text]")).toBe(content);
  if (change === "aborted") {
    expect(host.querySelector('[data-agent-activity="aborted"]')?.textContent).toContain("已中止");
    expect(host.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
    expect(host.querySelector("summary")?.hidden).toBe(true);
  }
});

it("keeps a numeric zero child visible without exposing a process disclosure", async () => {
  await act(async () => root.render(<AgentTurn turnId="turn" running={false} aborted={false}
    hasProcess={false} thinking={false} finalMessage={null}>{0}</AgentTurn>));
  expect(host.querySelector(".agent-turn-content")?.textContent).toBe("0");
  expect(host.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
  expect(host.querySelector("summary")?.hidden).toBe(true);
});

it("uses compositor-only animation keyframes without animating layout height when expanding", async () => {
  const animateCalls: Array<Keyframe[] | PropertyIndexedKeyframes | null> = [];
  const originalAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = vi.fn(function (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
    animateCalls.push(keyframes);
    return { cancel: vi.fn() } as unknown as Animation;
  });
  try {
    await act(async () => root.render(<AgentTurn turnId="turn" running={false} aborted={false}
      hasProcess thinking={false} startedAtMs={1_000} finishedAtMs={369_000}
      finalMessage={<p>Final answer</p>}><p>Process body</p></AgentTurn>));
    const summary = host.querySelector<HTMLElement>(".agent-turn-process > summary")!;
    await act(async () => summary.click());
    expect(animateCalls).toHaveLength(1);
    const frames = animateCalls[0] as Keyframe[];
    expect(frames).toEqual([
      { opacity: 0, transform: "translateY(-4px)" },
      { opacity: 1, transform: "translateY(0px)" },
    ]);
    for (const frame of frames) {
      expect("height" in frame).toBe(false);
    }
  } finally {
    HTMLElement.prototype.animate = originalAnimate;
  }
});
