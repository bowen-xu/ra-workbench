// @vitest-environment happy-dom
import {afterEach, describe, expect, it, vi} from "vitest";
import {selectAppRuntime} from "../runtime/appRuntime";
import {clearFontServiceCache, embedSvgFonts, getFontFaceCss, listFonts, resolveFontStack} from "./fontService";

describe("fontService", () => {
  afterEach(() => {
    clearFontServiceCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    selectAppRuntime({mode: "browser", storage: window.localStorage, gateways: {}, dispose() {}});
  });

  it("falls back to fetching /resources/fonts/manifest.json and font assets in preview/browser mode", async () => {
    selectAppRuntime({mode: "preview", storage: window.localStorage, gateways: {}, dispose() {}});
    const fakeFontBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00]);
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/resources/fonts/manifest.json") {
        return new Response(JSON.stringify({
          schemaVersion: 1,
          families: [
            {
              family: "Carlito",
              displayName: "Carlito",
              category: "sans",
              cssStack: "'Carlito', sans-serif",
              aliases: ["Calibri"],
              embeddableInSvg: true,
              faces: [{file: "Carlito-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/fonts/Carlito-Regular.ttf"}],
            },
            {
              family: "ResearchAssistantSans",
              displayName: "ResearchAssistantSans (Noto Sans SC)",
              category: "cjk",
              cssStack: "'ResearchAssistantSans', 'PingFang SC', sans-serif",
              aliases: ["Noto Sans SC"],
              embeddableInSvg: false,
              faces: [{file: "ResearchAssistantSans-Regular.ttf", weight: 400, style: "normal", format: "truetype", assetPath: "/resources/note-pdf-fonts/ResearchAssistantSans-Regular.ttf"}],
            },
          ],
        }), {status: 200, headers: {"content-type": "application/json"}});
      }
      if (url === "/resources/fonts/Carlito-Regular.ttf") {
        return new Response(fakeFontBytes, {status: 200, headers: {"content-type": "font/ttf"}});
      }
      return new Response("not found", {status: 404});
    });
    vi.stubGlobal("fetch", fetchSpy);

    const fonts = await listFonts();
    expect(fonts.map(f => f.family)).toEqual(["Carlito", "ResearchAssistantSans"]);
    expect(resolveFontStack("Calibri", fonts)).toBe("'Carlito', sans-serif");

    const urlCss = await getFontFaceCss({families: ["Carlito"], mode: "url"});
    expect(urlCss).toContain("/resources/fonts/Carlito-Regular.ttf");

    const embedded = await embedSvgFonts(
      '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Calibri">A</text><text font-family="Noto Sans SC">中</text></svg>',
    );
    expect(embedded.embeddedFamilies).toEqual(["Carlito"]);
    expect(embedded.skippedFamilies).toEqual(["ResearchAssistantSans"]);
    expect(embedded.svg).toContain("data:font/ttf;base64,");
    expect(fetchSpy).not.toHaveBeenCalledWith("/resources/note-pdf-fonts/ResearchAssistantSans-Regular.ttf");
  });

  it("uses Core IPC commands when running inside desktop runtime", async () => {
    const invokeSpy = vi.fn(async (command: string) => {
      if (command === "core_list_fonts") {
        return {fonts: [{family: "Tinos", displayName: "Tinos", category: "serif", source: "bundled", cssStack: "'Tinos', serif", aliases: ["Times New Roman"]}]};
      }
      if (command === "core_font_face_css") {
        return {css: "@font-face { font-family: 'Tinos'; }", loadedFamilies: ["Tinos"]};
      }
      if (command === "core_embed_svg_fonts") {
        return {svg: "<svg/>", embeddedFamilies: ["Tinos"], skippedFamilies: []};
      }
      throw new Error(`unexpected command: ${command}`);
    });
    vi.stubGlobal("researchAssistantDesktop", {
      protocolVersion: 2,
      invoke: async (command: string, json: string) => ({
        requestId: "r-1",
        command,
        ok: true,
        result: {kind: "json", json: JSON.stringify(await invokeSpy(command, JSON.parse(json)))},
      }),
      listen: async () => () => undefined,
      fileDrop: () => () => undefined,
      platform: {
        dialog: {open: async () => null, save: async () => null, confirm: async () => false},
        clipboard: {readText: async () => ""},
        paths: {downloads: async () => "/", join: async parts => parts.join("/")},
        opener: {openWeb: async () => undefined, openPath: async () => undefined, reveal: async () => undefined},
      },
      window: {hide: async () => undefined, isVisible: async () => true, setZoom: async () => undefined, setTrafficLightGeometry: async () => undefined},
    });
    selectAppRuntime({mode: "desktop", storage: window.localStorage, gateways: {}, dispose() {}});

    const fonts = await listFonts();
    expect(fonts).toHaveLength(1);
    expect(fonts[0]!.family).toBe("Tinos");
    expect(await getFontFaceCss({families: ["Tinos"]})).toContain("Tinos");
    expect(await embedSvgFonts("<svg/>")).toEqual({svg: "<svg/>", embeddedFamilies: ["Tinos"], skippedFamilies: []});
  });

  it("handles &quot; entities, face-suffixed prefixes, CJK fallback on Latin elements, escaping, and size bounds in preview mode", async () => {
    selectAppRuntime({mode: "preview", storage: window.localStorage, gateways: {}, dispose() {}});
    const fakeFontBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00]);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/resources/fonts/")) {
        return new Response(fakeFontBytes, {status: 200, headers: {"content-type": "font/ttf"}});
      }
      return new Response("not found", {status: 404});
    }));

    expect(resolveFontStack("My'Font\\Path")).toContain("'My\\'Font\\\\Path'");
    await expect(embedSvgFonts("   ")).rejects.toMatchObject({code: "FONT_EMBED_INPUT_INVALID"});

    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120">',
      '<style>.cjk { font-family: Carlito, sans-serif; }</style>',
      '<g data-font-family="Tinos">',
      '<text font-family="LegacySource-Inconsolata-Regular">code()</text>',
      '<foreignObject><div style="font-family: &quot;STIX Two Math&quot;, serif;">∑中文</div></foreignObject>',
      '<text class="cjk" font-family="Carlito">中文标签</text>',
      '</g>',
      '</svg>',
    ].join("");

    const result = await embedSvgFonts(svg);
    expect(result.embeddedFamilies).toEqual(["Inconsolata", "Carlito", "STIX Two Math"]);
    expect(result.embeddedFamilies).not.toContain("Tinos");
    expect(result.svg).not.toContain("'&quot';");
    expect(result.svg).toContain('data-font-family="Tinos"');
    expect(result.svg).toMatch(/\.cjk \{ font-family: Carlito, ResearchAssistantSans, .*PingFang SC.*sans-serif; \}/u);
    expect(result.svg).toMatch(/font-family="Carlito, ResearchAssistantSans, .*PingFang SC.*"/u);

    const huge = `<svg xmlns="http://www.w3.org/2000/svg">${"x".repeat(16 * 1024 * 1024 + 32)}</svg>`;
    await expect(embedSvgFonts(huge)).rejects.toMatchObject({code: "FONT_EMBED_INPUT_TOO_LARGE"});
  });
});
