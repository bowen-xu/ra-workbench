// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { PdfViewAdapter } from "./PdfViewAdapter";
import { PDF_INACTIVE_TRIM_DELAY_MS } from "./pdfResourcePolicy";

const fixture = vi.hoisted(() => ({
  getDocument: vi.fn(),
  setDocument: vi.fn(),
  setPageLabels: vi.fn(),
  cleanup: vi.fn(),
  update: vi.fn(),
  getCachedPageViews: vi.fn(),
  _getVisiblePages: vi.fn(),
  lastEventBus: undefined as { dispatch: (name: string, detail?: unknown) => void } | undefined,
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", async importOriginal => ({
  ...await importOriginal<object>(),
  getDocument: fixture.getDocument,
}));

vi.mock("pdfjs-dist/legacy/web/pdf_viewer.mjs", async importOriginal => ({
  ...await importOriginal<object>(),
  PDFViewer: class {
    currentScale = 1;
    currentScaleValue = "page-fit";
    scrollMode = 0;
    pagesCount = 15;
    constructor(options: { eventBus?: { dispatch: (name: string, detail?: unknown) => void } }) {
      fixture.lastEventBus = options.eventBus;
    }
    setDocument = fixture.setDocument;
    setPageLabels = fixture.setPageLabels;
    cleanup = fixture.cleanup;
    update = fixture.update;
    getCachedPageViews = fixture.getCachedPageViews;
    _getVisiblePages = fixture._getVisiblePages;
    scrollPageIntoView = vi.fn();
    getPageView = vi.fn(() => undefined);
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  fixture.lastEventBus = undefined;
});

function createCallbacks() {
  return {
    onDocumentReady: vi.fn(),
    onPageLabelsChange: vi.fn(),
    onReady: vi.fn(),
    onPageChange: vi.fn(),
    onScaleChange: vi.fn(),
    onViewAreaChange: vi.fn(),
    onPageHostsChange: vi.fn(),
    onFindMatchesChange: vi.fn(),
    onOutlineChange: vi.fn(),
    onCharacterSelectionAvailabilityChange: vi.fn(),
    onResourceChange: vi.fn(),
    onStatus: vi.fn(),
  };
}

it("starts the viewer and publishes thumbnail count while page labels and outline are still pending", async () => {
  let resolveLabels!: (value: string[]) => void;
  const labels = new Promise<string[]>(resolve => { resolveLabels = resolve; });
  const document = { numPages: 15, getPageLabels: vi.fn(() => labels), getOutline: vi.fn(() => new Promise(() => undefined)) };
  fixture.getDocument.mockReturnValue({ promise: Promise.resolve(document), destroy: vi.fn().mockResolvedValue(undefined) });
  const callbacks = createCallbacks();
  const adapter = new PdfViewAdapter();
  await adapter.open({
    bytes: new Uint8Array(),
    container: window.document.createElement("div"),
    viewerElement: window.document.createElement("div"),
    callbacks,
  });
  expect(fixture.getDocument).toHaveBeenCalledWith(expect.objectContaining({
    enableXfa: false,
    wasmUrl: expect.stringMatching(/\/pdfjs\/wasm\/$/u),
    cMapUrl: expect.stringMatching(/\/pdfjs\/cmaps\/$/u),
    cMapPacked: true,
    standardFontDataUrl: expect.stringMatching(/\/pdfjs\/standard_fonts\/$/u),
    iccUrl: expect.stringMatching(/\/pdfjs\/iccs\/$/u),
  }));
  expect(callbacks.onDocumentReady).toHaveBeenCalledWith(15);
  expect(fixture.setDocument).toHaveBeenCalledWith(document);
  expect(callbacks.onReady).not.toHaveBeenCalled();
  expect(document.getOutline).toHaveBeenCalledOnce();
  expect(document.getPageLabels).toHaveBeenCalledOnce();
  resolveLabels(["i", "1"]);
  await vi.waitFor(() => expect(callbacks.onPageLabelsChange).toHaveBeenCalledWith(["i", "1"]));
  expect(fixture.setPageLabels).toHaveBeenCalledWith(["i", "1"]);
  adapter.close();
});

it("defers trimMemory on setActive(false), cancels when reactivated or closed early, and trims once after the delay", async () => {
  vi.useFakeTimers();
  const resizeCallbacks: ((entries: readonly { readonly contentRect: { readonly width: number; readonly height: number } }[]) => void)[] = [];
  const resizeDisconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(cb: (entries: readonly { readonly contentRect: { readonly width: number; readonly height: number } }[]) => void) {
      resizeCallbacks.push(cb);
    }
    observe() {}
    disconnect = resizeDisconnect;
  });
  const offscreenPage = { id: 1, destroy: vi.fn() };
  const visiblePage = { id: 5, destroy: vi.fn() };
  fixture.getCachedPageViews.mockImplementation(() => new Set([offscreenPage, visiblePage]));
  fixture._getVisiblePages.mockImplementation(() => ({ ids: new Set([5]) }));
  const document = {
    numPages: 10,
    getPageLabels: vi.fn(() => Promise.resolve(null)),
    getOutline: vi.fn(() => Promise.resolve(null)),
    cleanup: vi.fn(() => Promise.resolve()),
  };
  fixture.getDocument.mockReturnValue({ promise: Promise.resolve(document), destroy: vi.fn().mockResolvedValue(undefined) });
  const callbacks = createCallbacks();
  const container = window.document.createElement("div");
  const clientWidthRead = vi.fn(() => 800);
  const clientHeightRead = vi.fn(() => 600);
  Object.defineProperty(container, "clientWidth", { get: clientWidthRead });
  Object.defineProperty(container, "clientHeight", { get: clientHeightRead });

  const adapter = new PdfViewAdapter();
  await adapter.open({
    bytes: new Uint8Array(),
    container,
    viewerElement: window.document.createElement("div"),
    callbacks,
  });
  fixture.lastEventBus?.dispatch("pagesinit");
  expect(resizeCallbacks).toHaveLength(1);
  resizeCallbacks[0]!([{ contentRect: { width: 800, height: 600 } }]);
  fixture.update.mockClear();
  clientWidthRead.mockClear();
  clientHeightRead.mockClear();

  // Deactivating must not synchronously call viewer.cleanup() or destroy cached pages.
  adapter.setActive(false);
  expect(fixture.cleanup).not.toHaveBeenCalled();
  expect(offscreenPage.destroy).not.toHaveBeenCalled();

  // Just before the delay expires, still no trimMemory.
  vi.advanceTimersByTime(PDF_INACTIVE_TRIM_DELAY_MS - 1);
  expect(fixture.cleanup).not.toHaveBeenCalled();
  expect(offscreenPage.destroy).not.toHaveBeenCalled();

  // Reactivating before timeout cancels pending trim, performs 0 synchronous geometry reads,
  // and skips redundant viewer.update when size is unchanged.
  adapter.setActive(true);
  expect(clientWidthRead).not.toHaveBeenCalled();
  expect(clientHeightRead).not.toHaveBeenCalled();
  expect(fixture.update).not.toHaveBeenCalled();
  vi.advanceTimersByTime(PDF_INACTIVE_TRIM_DELAY_MS * 2);
  expect(fixture.cleanup).not.toHaveBeenCalled();
  expect(offscreenPage.destroy).not.toHaveBeenCalled();

  // When container resizes while inactive and ResizeObserver delivers the new size on reveal,
  // viewer.update() runs once post-layout without synchronous clientWidth/clientHeight reads in setActive(true).
  adapter.setActive(false);
  resizeCallbacks[0]!([{ contentRect: { width: 0, height: 0 } }]);
  adapter.setActive(true);
  expect(clientWidthRead).not.toHaveBeenCalled();
  expect(clientHeightRead).not.toHaveBeenCalled();
  expect(fixture.update).not.toHaveBeenCalled();
  resizeCallbacks[0]!([{ contentRect: { width: 1_000, height: 600 } }]);
  expect(fixture.update).toHaveBeenCalledTimes(1);

  // Staying inactive past the delay executes trimMemory exactly once.
  fixture.update.mockClear();
  adapter.setActive(false);
  vi.advanceTimersByTime(PDF_INACTIVE_TRIM_DELAY_MS);
  expect(fixture.cleanup).toHaveBeenCalledTimes(1);
  expect(offscreenPage.destroy).toHaveBeenCalledTimes(1);
  expect(visiblePage.destroy).not.toHaveBeenCalled();
  vi.advanceTimersByTime(PDF_INACTIVE_TRIM_DELAY_MS * 2);
  expect(fixture.cleanup).toHaveBeenCalledTimes(1);

  // Reactivating after a deferred trim must call viewer.update() to repaint trimmed pages.
  adapter.setActive(true);
  expect(fixture.update).toHaveBeenCalledTimes(1);

  // Closing before the delay expires cancels the scheduled trim and disconnects ResizeObserver.
  fixture.cleanup.mockClear();
  adapter.setActive(false);
  adapter.close();
  expect(resizeDisconnect).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(PDF_INACTIVE_TRIM_DELAY_MS * 2);
  expect(fixture.cleanup).not.toHaveBeenCalled();
});
