// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSourceAccessWithNavigation } from "../../services/sourceDomainGateways";
import { AgentSourceLink } from "./AgentSourceLink";
import { resolveSourcePathPrefixes } from "./SourceHintContent";
import { SourceHintGatewayProvider } from "./SourceHintGateways";
import type { SourceDirectoryGateways } from "./sourceDirectory";

const platformMocks = vi.hoisted(() => ({
  isDesktopRuntime: vi.fn(() => false),
}));

const projectOwnerMocks = vi.hoisted(() => ({
  projectSourceOwners: vi.fn<() => Promise<readonly { readonly access: ProjectSourceAccessWithNavigation }[]>>(async () => []),
}));

vi.mock("../../runtime/platformCore", () => ({
  isDesktopRuntime: () => platformMocks.isDesktopRuntime(),
}));

vi.mock("../../services/sourceDomainGateways", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/sourceDomainGateways")>();
  return {
    ...actual,
    projectSourceOwners: () => projectOwnerMocks.projectSourceOwners(),
  };
});

class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = [];

  readonly root: Element | Document | null = null;
  readonly rootMargin: string;
  readonly thresholds: ReadonlyArray<number> = [0];
  readonly observed = new Set<Element>();
  readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.rootMargin = options?.rootMargin ?? "0px";
    MockIntersectionObserver.instances.push(this);
  }

  observe = (target: Element): void => {
    this.observed.add(target);
  };

  unobserve = (target: Element): void => {
    this.observed.delete(target);
  };

  disconnect = (): void => {
    this.observed.clear();
  };

  takeRecords = (): IntersectionObserverEntry[] => [];

  intersect(targets: readonly Element[]): void {
    const entries = targets.map((target) => ({
      target,
      isIntersecting: true,
      intersectionRatio: 1,
      boundingClientRect: target.getBoundingClientRect(),
      intersectionRect: target.getBoundingClientRect(),
      rootBounds: null,
      time: performance.now(),
    }) as IntersectionObserverEntry);
    this.callback(entries, this);
  }
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  MockIntersectionObserver.instances = [];
  platformMocks.isDesktopRuntime.mockReturnValue(false);
  projectOwnerMocks.projectSourceOwners.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AgentSourceLink lazy visibility activation & Single-Flight regression", () => {
  it("keeps 50 offscreen heterogeneous source:// links at 0 IPC with default Link2 icon, then resolves only visible or hovered items", async () => {
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

    const loadDocument = vi.fn(async (id: string) => ({
      page: { id, title: `笔记 ${id}` },
      blocks: [],
    }));
    const catalogGet = vi.fn(async (id: string) => ({
      id,
      title: `文献 ${id}`,
      attachments: [],
    }));
    const listProjects = vi.fn(async () => [{ id: "proj-1", title: "论文草稿" }]);
    const listFiles = vi.fn(async () => [
      { id: "f1", relativePath: "sections/intro.tex", kind: "text" as const },
    ]);
    const resolveKind = vi.fn(async (kind: string) => ({ kind, title: "资产" }));
    const assetGet = vi.fn(async (kind: string, id: string) => ({ id, kind, title: `资产 ${id}` }));

    const gateways = {
      notes: {
        loadDocument,
        listPages: vi.fn(async () => []),
        listReadingNotes: vi.fn(async () => []),
        getReadingNote: vi.fn(async () => null),
      },
      catalog: {
        get: catalogGet,
      },
      projects: {
        listProjects,
        listFiles,
        owner: vi.fn(async (projectId: string) =>
          projectId === "proj-1"
            ? { listProjects, listFiles, openProject: vi.fn(), openFile: vi.fn() }
            : undefined),
      },
      assets: {
        resolveKind,
        get: assetGet,
      },
      documents: {
        read: vi.fn(async () => { throw new Error("unexpected"); }),
      },
      structured: {
        get: vi.fn(async () => null),
        list: vi.fn(async () => []),
      },
    } as unknown as SourceDirectoryGateways;

    const links = Array.from({ length: 50 }, (_, index) => {
      const bucket = index % 4;
      if (bucket === 0) return `source://notes/note-${index}`;
      if (bucket === 1) return `source://library/paper-${index}`;
      if (bucket === 2) return `source://writings/proj-1/sections/intro.tex`;
      return `source://assets/dataset/asset-${index}`;
    });

    await act(async () => {
      root.render(
        <SourceHintGatewayProvider gateways={gateways}>
          <div>
            {links.map((path, index) => (
              <AgentSourceLink key={index} path={path} data-index={index}>
                {`引用 ${index}`}
              </AgentSourceLink>
            ))}
          </div>
        </SourceHintGatewayProvider>,
      );
    });

    // Zero IPC calls while all 50 links remain offscreen.
    expect(loadDocument).not.toHaveBeenCalled();
    expect(catalogGet).not.toHaveBeenCalled();
    expect(listProjects).not.toHaveBeenCalled();
    expect(listFiles).not.toHaveBeenCalled();
    expect(assetGet).not.toHaveBeenCalled();

    // Every unresolved link renders the unified default Link2 icon (never guessing by prefix).
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>("a.agent-source-reference")];
    expect(anchors).toHaveLength(50);
    for (const anchor of anchors) {
      expect(anchor.querySelector("svg.lucide-link-2")).not.toBeNull();
    }

    // Bring first 4 heterogeneous items into viewport (1 note, 1 sourceItem, 1 projectFile, 1 asset).
    const io = MockIntersectionObserver.instances[0]!;
    await act(async () => {
      io.intersect(anchors.slice(0, 4));
      await Promise.resolve();
    });

    expect(loadDocument).toHaveBeenCalledTimes(1);
    expect(catalogGet).toHaveBeenCalledTimes(1);
    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(assetGet).toHaveBeenCalledTimes(1);

    // Visible items updated their icons to real resolved types; offscreen items remain Link2.
    expect(anchors[0]!.querySelector("svg.lucide-sticky-note")).not.toBeNull();
    expect(anchors[1]!.querySelector("svg.lucide-newspaper")).not.toBeNull();
    expect(anchors[2]!.querySelector("svg.lucide-file-code-corner")).not.toBeNull();
    expect(anchors[3]!.querySelector("svg.lucide-layers")).not.toBeNull();
    expect(anchors[4]!.querySelector("svg.lucide-link-2")).not.toBeNull();
    expect(anchors[49]!.querySelector("svg.lucide-link-2")).not.toBeNull();

    // Hovering an offscreen item activates it on demand.
    await act(async () => {
      anchors[4]!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      await Promise.resolve();
    });
    expect(loadDocument).toHaveBeenCalledTimes(2);
    expect(anchors[4]!.querySelector("svg.lucide-sticky-note")).not.toBeNull();
  });

  it("coalesces concurrent source://writings/<proj>/<file> resolutions so listProjects() and listFiles(proj) each run once", async () => {
    platformMocks.isDesktopRuntime.mockReturnValue(true);

    const projectId = "proj-single-flight-test";
    const files = Array.from({ length: 12 }, (_, idx) => ({
      id: `file-${idx}`,
      relativePath: `sections/part-${idx}.tex`,
      kind: "text" as const,
    }));

    const listProjects = vi.fn(async () => {
      await Promise.resolve();
      return [{ id: projectId, title: "单飞回归测试项目" }];
    });
    const listFiles = vi.fn(async (pid: string) => {
      await Promise.resolve();
      return pid === projectId ? files : [];
    });

    const ownerAccess = {
      listProjects,
      listFiles,
      openProject: vi.fn(),
      openFile: vi.fn(),
    } as unknown as ProjectSourceAccessWithNavigation;

    projectOwnerMocks.projectSourceOwners.mockResolvedValue([{ access: ownerAccess }]);

    // Concurrently resolve 12 different files within the same writing project.
    const paths = files.map((file) => `source://writings/${projectId}/${file.relativePath}`);
    const results = await Promise.all(
      paths.map((path) => resolveSourcePathPrefixes(path, undefined, 9001)),
    );

    expect(results).toHaveLength(12);
    for (let idx = 0; idx < paths.length; idx++) {
      const leaf = results[idx]!.get(paths[idx]!);
      expect(leaf?.object?.kind).toBe("projectFile");
    }

    // Phase 4 regression guard: Single-Flight + owner coalescing ensures
    // listProjects() and listFiles(projectId) are each invoked exactly once.
    expect(projectOwnerMocks.projectSourceOwners).toHaveBeenCalledTimes(1);
    expect(listProjects).toHaveBeenCalledTimes(1);
    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(listFiles).toHaveBeenCalledWith(projectId);
  });
});
