/** @vitest-environment happy-dom */
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NotificationEffect } from "./NotificationEffect";
import { notify } from "../services/notifications";

vi.mock("../services/notifications", () => ({ notify: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));

it("uses shared notifications without a banner and removes only the old scope on replacement or unmount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const render = async (id: string, message: string | undefined) => {
    await act(async () => root.render(<StrictMode><NotificationEffect id={id} message={message} /></StrictMode>));
  };
  try {
    await render("resource-a:delivery", "交付记录待确认");
    expect(notify.warning).toHaveBeenLastCalledWith("交付记录待确认", { id: "resource-a:delivery" });
    expect(notify.dismiss).not.toHaveBeenCalled();
    const calls = vi.mocked(notify.warning).mock.calls.length;
    await render("resource-a:delivery", "交付记录待确认");
    expect(notify.warning).toHaveBeenCalledTimes(calls);
    expect(host.childNodes).toHaveLength(0);
    await render("resource-b:delivery", "读取失败");
    expect(notify.dismiss).toHaveBeenLastCalledWith("resource-a:delivery");
    expect(notify.warning).toHaveBeenLastCalledWith("读取失败", { id: "resource-b:delivery" });
    await render("resource-b:delivery", undefined);
    expect(notify.dismiss).toHaveBeenLastCalledWith("resource-b:delivery");
    expect(notify.warning).toHaveBeenCalledTimes(calls + 1);
    await render("resource-c:delivery", "等待核对");
  } finally {
    await act(async () => root.unmount());
    expect(notify.dismiss).toHaveBeenLastCalledWith("resource-c:delivery");
    vi.unstubAllGlobals(); vi.clearAllMocks();
  }
});
