// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {DESKTOP_PLATFORM_CHANNELS} from "../../../../desktop/src/shared/desktop-protocol";
import {confirm} from "./platformDialog";

const ports = vi.hoisted(() => ({mode: "desktop" as "desktop" | "browser" | "preview", confirm: vi.fn()}));
vi.mock("./appRuntime", () => ({getAppRuntime: () => ({mode: ports.mode}), isAppPreview: () => ports.mode === "preview"}));
vi.mock("./desktopTransport", () => ({hasElectronBridge: () => ports.mode === "desktop", desktopPlatformOperation: (operation: (platform: unknown) => unknown) => operation({dialog:{confirm: ports.confirm}})}));
const originals = new Map(["confirm"].map(key => [key, Object.getOwnPropertyDescriptor(window, key)]));
beforeEach(() => {
  Object.defineProperty(window, "confirm", {value: vi.fn(), writable: true, configurable: true});
});
afterEach(() => {
  ports.mode = "desktop"; ports.confirm.mockReset(); vi.restoreAllMocks();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(window, key, descriptor);
    else Reflect.deleteProperty(window, key);
  }
});

it("uses Electron's finite confirmation channel instead of injected window.confirm", async () => {
  const injected = vi.spyOn(window, "confirm").mockImplementation(() => {throw Error("Obsolete injected command must not run");});
  let settle!: (button: string) => void;
  ports.confirm.mockReturnValue(new Promise<boolean>(resolve => {settle = (button) => resolve(button === "Ok");}));
  const pending = confirm("Synthetic import confirmation");
  expect(ports.confirm).toHaveBeenCalledExactlyOnceWith("Synthetic import confirmation");
  expect(injected).not.toHaveBeenCalled();
  settle("Ok");
  await expect(pending).resolves.toBe(true);
  ports.confirm.mockResolvedValueOnce(false);
  await expect(confirm("Synthetic cancelled import")).resolves.toBe(false);
  expect(DESKTOP_PLATFORM_CHANNELS).toContain("desktop:dialog-confirm");
});

it.each(["browser", "preview"] as const)("retains a real browser confirmation in %s rather than accepting automatically", async mode => {
  ports.mode = mode;
  const browser = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await expect(confirm("Cancel this import")).resolves.toBe(false);
  await expect(confirm("Accept this import")).resolves.toBe(true);
  expect(browser.mock.calls).toEqual([["Cancel this import"], ["Accept this import"]]);
  expect(ports.confirm).not.toHaveBeenCalled();
});

it("retains stable safe diagnostics and the original failure without including dialog content", async () => {
  const failure = {code: "permission_denied", message: "Permission denied: synthetic private body", requestId: "request-1", operationId: "operation-1", status: 403};
  ports.confirm.mockRejectedValueOnce(failure);
  const pending = confirm("Synthetic private confirmation title/body");
  await expect(pending).rejects.toMatchObject({code: "PLATFORM_CONFIRMATION_FAILED", cause: failure,
    diagnostic: {code: "permission_denied", cause: "permission_denied", requestId: "request-1", operationId: "operation-1", httpStatus: 403}});
  await expect(pending).rejects.toThrow(/PLATFORM_CONFIRMATION_FAILED.*electron:dialog-confirm.*permission_denied/u);
  await expect(pending).rejects.not.toThrow(/private/u);
});

it("keeps a denied Electron confirmation actionable without arbitrary exception text", async () => {
  const failure = new Error("Permission denied: private dialog body");
  ports.confirm.mockRejectedValueOnce(failure);
  const pending = confirm("Synthetic import content");
  await expect(pending).rejects.toMatchObject({code: "PLATFORM_CONFIRMATION_FAILED", cause: failure,
    diagnostic: {cause: "permission_denied"}});
  await expect(pending).rejects.toThrow(/adapter=electron:dialog-confirm/u);
  await expect(pending).rejects.not.toThrow(/private dialog body/u);
});
