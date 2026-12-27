import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../runtime/platformCore", () => ({ invoke: vi.fn(), isDesktopRuntime: vi.fn(() => false) }));
import { selectAppRuntime } from "../runtime/appRuntime";
import { invoke, isDesktopRuntime } from "../runtime/platformCore";
import {
  createDictionaryGateway,
  createUserDictionaryGateway,
  DICTIONARY_NOT_INSTALLED_CODE,
  invalidateDictionaryGatewayCaches,
  isDictionaryNotInstalledError,
} from "./dictionaryGateway";

function lexicon(words: Record<string, unknown>, spelling: readonly (readonly [string,number])[] = []) {
  const assets = new Map<string, string>();
  const shards = new Map<string, Record<string, unknown>>();
  for (const [word, entry] of Object.entries(words)) {
    const key = createHash("sha256").update(word).digest("hex").slice(0, 2);
    const shard = shards.get(key) ?? {};
    shard[word] = entry; shards.set(key, shard);
  }
  const files = Object.fromEntries([...shards].map(([key, shard]) => {
    const json = JSON.stringify(shard); assets.set(`/dictionary/${key}.json`, json);
    return [key, { bytes: Buffer.byteLength(json), sha256: createHash("sha256").update(json).digest("hex") }];
  }));
  const spellingFiles: Record<string,{bytes:number;sha256:string}> = {};
  for (const length of new Set(spelling.map(([word])=>word.length))) {
    const name=`spelling-${String(length).padStart(2,"0")}.json`,json=JSON.stringify(spelling.filter(([word])=>word.length===length));
    assets.set(`/dictionary/${name}`,json);spellingFiles[name]={bytes:Buffer.byteLength(json),sha256:createHash("sha256").update(json).digest("hex")};
  }
  assets.set("/dictionary/manifest.json", JSON.stringify({ format: 1, sharding: "sha256-prefix-2", schema: "entry-tuples-v1", files,
    suggestions:{schema:"strip-and-spelling-v1",files:spellingFiles} }));
  const fetchAsset = vi.fn(async (url: RequestInfo | URL) => {
    const text = assets.get(String(url));
    return new Response(text ?? "not found", { status: text ? 200 : 404 });
  });
  return { assets, fetchAsset, gateway: createDictionaryGateway(fetchAsset, "/dictionary/") };
}

describe("local ECDICT gateway", () => {
  afterEach(() => { vi.mocked(isDesktopRuntime).mockReturnValue(false); vi.mocked(invoke).mockReset(); });
  it("prefers lookup_dictionary_word on desktop without transferring full shards and falls back to ecdict-v2 when unsupported", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(invoke).mockImplementationOnce(async (command, args) => {
      expect(command).toBe("lookup_dictionary_word");
      expect(args).toEqual({ word: "algorithm" });
      return {
        query: "algorithm",
        entries: [{ word: "algorithm", phonetic: "ˈælɡərɪðəm", translation: "n. 算法", definition: "a step-by-step procedure", exchange: "s:algorithms" }],
        suggestions: [{ word: "logarithm", kind: "spelling" }],
      };
    });
    const desktopResult = await createDictionaryGateway().lookup(" “Algorithm,” ");
    expect(desktopResult.entries[0]?.translation).toBe("n. 算法");
    expect(desktopResult.suggestions).toEqual([{ word: "logarithm", kind: "spelling" }]);
    expect(invoke).toHaveBeenCalledTimes(1);

    // Fallback to legacy ecdict-v2 read_dictionary_asset when lookup_dictionary_word is unsupported.
    vi.mocked(invoke).mockReset();
    const { assets } = lexicon({ cat: { e: [["cat", "", "猫", "", ""]], l: [] } });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "lookup_dictionary_word") throw new Error("unknown command: lookup_dictionary_word");
      return assets.get(`/dictionary/${String(args?.name)}`);
    });
    expect((await createDictionaryGateway().lookup("cat")).entries[0]?.translation).toBe("猫");
    const assetCalls = vi.mocked(invoke).mock.calls.filter(([command]) => command === "read_dictionary_asset");
    expect(assetCalls).toHaveLength(2);
    for (const [, args] of assetCalls) {
      expect(Object.keys(args ?? {})).toEqual(["name"]);
      expect(args?.name).toMatch(/^(manifest|[0-9a-f]{2})\.json$/);
    }
  });
  it("looks up irregular and ambiguous forms with exact entries first and no recursive alias cycle", async () => {
    const { gateway, fetchAsset } = lexicon({
      went: { e: [["went", "went", "go 的过去式", "", "0:go"]], l: ["go"] },
      go: { e: [["go", "ɡəʊ", "v. 去", "move", "p:went"]], l: ["went"] },
      axes: { e: [], l: ["ax", "axis"] },
      ax: { e: [["ax", "", "斧头", "", "s:axes"]], l: [] },
      axis: { e: [["axis", "", "轴", "", "s:axes"]], l: [] },
    });
    expect((await gateway.lookup("“Went,”")).entries.map(entry => entry.word)).toEqual(["went", "go"]);
    expect((await gateway.lookup("axes")).entries.map(entry => entry.word)).toEqual(["ax", "axis"]);
    expect(fetchAsset.mock.calls.every(([url]) => String(url).startsWith("/dictionary/"))).toBe(true);
  });
  it("caches at most four shards, reuses the manifest and avoids requests for invalid queries", async () => {
    const words = ["cat", "dog", "horse", "bird", "fish", "mouse"];
    const { gateway, fetchAsset } = lexicon(Object.fromEntries(words.map(word => [word, { e: [[word, "", "意思", "", ""]], l: [] }])));
    await expect(gateway.lookup("a b c d e f g")).rejects.toThrow("请选择");
    expect(fetchAsset).not.toHaveBeenCalled();
    await gateway.lookup("cat"); await gateway.lookup("cat");
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    for (const word of words.slice(1)) await gateway.lookup(word);
    const before = fetchAsset.mock.calls.length;
    await gateway.lookup("cat"); expect(fetchAsset).toHaveBeenCalledTimes(before + 1);
    expect(fetchAsset.mock.calls.filter(([url]) => String(url).endsWith("manifest.json"))).toHaveLength(1);
  });
  it("distinguishes unknown words, missing assets and corrupt data; permits retry", async () => {
    const { gateway, assets } = lexicon({ cat: { e: [["cat", "", "猫", "", ""]], l: [] } });
    expect((await gateway.lookup("nonexistentword")).entries).toEqual([]);
    const key = createHash("sha256").update("cat").digest("hex").slice(0, 2);
    const good = assets.get(`/dictionary/${key}.json`);
    assets.delete(`/dictionary/${key}.json`);
    await expect(gateway.lookup("cat")).rejects.toThrow("不可用");
    assets.set(`/dictionary/${key}.json`, "corrupt");
    await expect(gateway.lookup("cat")).rejects.toThrow("校验失败");
    assets.set(`/dictionary/${key}.json`, good ?? "");
    expect((await gateway.lookup("cat")).entries[0]?.translation).toBe("猫");
  });
  it("never fetches or returns a result after cancellation", async () => {
    const { gateway, fetchAsset } = lexicon({});
    const controller = new AbortController(); controller.abort();
    await expect(gateway.lookup("cat", controller.signal)).rejects.toThrow();
    expect(fetchAsset).not.toHaveBeenCalled();
  });
  it("offers strip variants and ranks misspellings without adopting their definitions", async () => {
    const {gateway}=lexicon({
      longtime:{e:[],l:[],s:["long-time","long time"]},
      "long-time":{e:[["long-time","","长期","",""]],l:[]},
      work:{e:[["work","","工作","",""]],l:[]},
    },[["work",10],["wore",20],["word",30],["recognition",100],["recondition",200]]);
    expect((await gateway.lookup("long--time"))).toMatchObject({entries:[],suggestions:[{word:"long time",kind:"form"},{word:"long-time",kind:"form"}]});
    expect((await gateway.lookup("wrok"))).toMatchObject({entries:[],suggestions:[{word:"work",kind:"spelling"}]});
    expect((await gateway.lookup("workk")).suggestions?.[0]?.word).toBe("work");
    expect((await gateway.lookup("recongition")).suggestions?.[0]?.word).toBe("recognition");
    expect(await gateway.lookup("work")).toMatchObject({entries:[{word:"work",translation:"工作"}],suggestions:[{word:"wore",kind:"spelling"},{word:"word",kind:"spelling"}]});
  });
  it("limits successful lookups to three suggestions and misses to eight, excluding displayed headwords", async () => {
    const words = ["word", "wore", "worn", "worm", "worb", "worx", "worq", "worj", "worh"];
    const { gateway } = lexicon({ work: { e: [["work", "", "工作", "", ""]], l: [] } },
      [["work", 1], ...words.map((word, index): readonly [string, number] => [word, index + 2])]);
    const hit = await gateway.lookup("work");
    expect(hit.entries[0]?.translation).toBe("工作");
    expect(hit.suggestions?.map(candidate => candidate.word)).toEqual(words.slice(0, 3));
    expect((await gateway.lookup("worz")).suggestions).toHaveLength(8);
    const forms = lexicon({
      "long-time": { e: [["long-time", "", "长期", "", ""]], l: [] },
      longtime: { e: [], l: [], s: ["long-time", "long time"] },
      works: { e: [], l: ["work"] },
      work: { e: [["work", "", "工作", "", ""]], l: [] },
    }, [["work", 1], ["words", 2]]);
    expect((await forms.gateway.lookup("long-time")).suggestions).toEqual([{word:"long time",kind:"form"}]);
    expect((await forms.gateway.lookup("works")).suggestions).toEqual([{word:"words",kind:"spelling"}]);
    expect((await forms.gateway.lookup("unrelated")).suggestions).toEqual([]);
  });
  it("rejects corrupted candidate assets and stops a scan when its owner cancels", async () => {
    const {gateway,assets}=lexicon({},[["work",10]]);assets.set("/dictionary/spelling-04.json","[]");
    await expect(gateway.lookup("wrok")).rejects.toThrow("校验失败");
    const controller=new AbortController();const lex=lexicon({},[["work",10]]);
    const fetchAsset=vi.fn(async(url:RequestInfo|URL)=>{if(String(url).includes("spelling-"))controller.abort();return lex.fetchAsset(url);});
    await expect(createDictionaryGateway(fetchAsset,"/dictionary/").lookup("wrok",controller.signal)).rejects.toThrow();
  });
  it("uses AppRuntime.gateways.getDictionaryGateway when called without explicit asset arguments", async () => {
    const storage = {} as Storage;
    const override = {
      lookup: vi.fn(async (word: string) => ({
        query: word,
        entries: [{ word, phonetic: "mɒk", translation: "n. 模拟词条", definition: "mock entry", exchange: "" }],
        suggestions: [],
      })),
    };
    selectAppRuntime({ mode: "browser", storage, gateways: { getDictionaryGateway: override }, dispose() {} });
    try {
      const result = await createDictionaryGateway().lookup("inference");
      expect(override.lookup).toHaveBeenCalledWith("inference");
      expect(result.entries[0]?.translation).toBe("n. 模拟词条");
    } finally {
      selectAppRuntime({ mode: "browser", storage, gateways: {}, dispose() {} });
    }
  });

  it("batch-checks words on desktop via check_dictionary_words and suggests on demand via suggest_dictionary_word", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "check_dictionary_words") {
        const words = (args?.words as string[]) ?? [];
        return {
          unknown: words.filter(w => w === "algoritm"),
          extended: words.filter(w => w === "tba"),
          available: true,
        };
      }
      if (command === "suggest_dictionary_word") {
        return { word: String(args?.word ?? ""), suggestions: [{ word: "algorithm", kind: "spelling" }], available: true };
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const gw = createDictionaryGateway();
    expect(await gw.checkWords(["Algorithm", "tba", "algoritm", "ALGORITM"])).toEqual({
      unknown: ["algoritm"],
      extended: ["tba"],
      available: true,
    });
    expect(invoke).toHaveBeenCalledWith("check_dictionary_words", { words: ["algorithm", "tba", "algoritm"] });

    expect(await gw.suggestWord("Algoritm", { limit: 4 })).toEqual({
      word: "algoritm",
      suggestions: [{ word: "algorithm", kind: "spelling" }],
      available: true,
    });
    expect(invoke).toHaveBeenCalledWith("suggest_dictionary_word", { word: "algoritm", limit: 4 });
  });

  it("batch-checks and suggests in browser preview with shard key-set caching and graceful missing-manifest fallback", async () => {
    const { gateway, fetchAsset } = lexicon({
      algorithm: { e: [["algorithm", "", "算法", "", ""]], l: [] },
      algorithms: { e: [], l: ["algorithm"] },
      "end-to-end": { e: [["end-to-end", "", "端到端", "", ""]], l: [] },
      endtoend: { e: [], l: [], s: ["end-to-end"] },
      teh: { e: [["teh", "", "", "", ""]], l: [] },
    }, [["algorithm", 100], ["the", 1]]);

    const first = await gateway.checkWords(["Algorithm", "algorithms", "end-to-end", "endtoend", "algoritm", "teh"]);
    expect(first).toEqual({ unknown: ["endtoend", "algoritm", "teh"], extended: ["end-to-end"], available: true });
    const fetchCountAfterFirst = fetchAsset.mock.calls.length;

    // Warmed shards hit keySetCache without re-fetching.
    const second = await gateway.checkWords(["algorithm", "algoritm"]);
    expect(second).toEqual({ unknown: ["algoritm"], extended: [], available: true });
    expect(fetchAsset.mock.calls.length).toBe(fetchCountAfterFirst);

    expect(await gateway.suggestWord("algoritm", { limit: 6 })).toEqual({
      word: "algoritm",
      suggestions: [{ word: "algorithm", kind: "spelling" }],
      available: true,
    });
    expect(await gateway.suggestWord("end--to--end", { limit: 6 })).toEqual({
      word: "end--to--end",
      suggestions: [{ word: "end-to-end", kind: "form" }],
      available: true,
    });

    // Missing manifest degrades silently with available: false.
    const missingFetch = vi.fn(async () => new Response("not found", { status: 404 }));
    const missingGw = createDictionaryGateway(missingFetch, "/missing/");
    expect(await missingGw.checkWords(["algorithm"])).toEqual({ unknown: [], extended: [], available: false });
    expect(await missingGw.suggestWord("algoritm")).toEqual({ word: "algoritm", suggestions: [], available: false });
  });

  it("persists user personal dictionary via Core IPC on desktop and Storage in browser preview", async () => {
    // 1) Browser preview Storage persistence across fresh gateway instances.
    const backing = new Map<string, string>();
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => { backing.set(key, value); },
      removeItem: (key: string) => { backing.delete(key); },
      clear: () => { backing.clear(); },
      key: () => null,
      length: 0,
    } as Storage;

    const browserGw = createUserDictionaryGateway(storage);
    expect(await browserGw.list()).toEqual([]);
    const added = await browserGw.add("  PyTorch  ");
    expect(added.word).toBe("PyTorch");
    expect(added.normalized).toBe("pytorch");
    await browserGw.add("Ablation");

    // Reopen fresh instance against the same storage (simulates reload).
    const reopened = createUserDictionaryGateway(storage);
    expect((await reopened.list()).map(e => [e.normalized, e.word])).toEqual([
      ["ablation", "Ablation"],
      ["pytorch", "PyTorch"],
    ]);
    expect(await reopened.remove("PYTORCH")).toBe(true);
    expect(await reopened.remove("pytorch")).toBe(false);
    expect((await reopened.list()).map(e => e.normalized)).toEqual(["ablation"]);

    // 2) Desktop IPC routing.
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "list_user_dictionary_words") return [{ word: "LaTeX", normalized: "latex", createdAt: "2026-01-01T00:00:00.000Z" }];
      if (command === "add_user_dictionary_word") return { word: String(args?.word), normalized: String(args?.word).toLowerCase(), createdAt: "2026-01-01T00:00:00.000Z" };
      if (command === "remove_user_dictionary_word") return true;
      throw new Error(`unexpected command: ${command}`);
    });
    const desktopGw = createUserDictionaryGateway();
    expect((await desktopGw.list())[0]?.word).toBe("LaTeX");
    expect((await desktopGw.add("BibTeX")).normalized).toBe("bibtex");
    expect(await desktopGw.remove("BibTeX")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("list_user_dictionary_words", {});
    expect(invoke).toHaveBeenCalledWith("add_user_dictionary_word", { word: "BibTeX" });
    expect(invoke).toHaveBeenCalledWith("remove_user_dictionary_word", { word: "bibtex" });
  });

  it("marks missing dictionary asset errors with DICTIONARY_NOT_INSTALLED on desktop and browser", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(invoke).mockRejectedValueOnce("本地词库资源缺失，请重新准备词库");
    let caughtDesktop: unknown;
    try {
      await createDictionaryGateway().lookup("cat");
    } catch (error) {
      caughtDesktop = error;
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("lookup_dictionary_word", { word: "cat" });
    expect(isDictionaryNotInstalledError(caughtDesktop)).toBe(true);
    expect((caughtDesktop as { code?: string }).code).toBe(DICTIONARY_NOT_INSTALLED_CODE);

    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    const missingFetch = vi.fn(async () => new Response("not found", { status: 404 }));
    let caughtBrowser: unknown;
    try {
      await createDictionaryGateway(missingFetch, "/missing/").lookup("cat");
    } catch (error) {
      caughtBrowser = error;
    }
    expect(isDictionaryNotInstalledError(caughtBrowser)).toBe(true);
    expect((caughtBrowser as { code?: string }).code).toBe(DICTIONARY_NOT_INSTALLED_CODE);
  });

  it("drops cached manifest and shards after invalidateDictionaryGatewayCaches so deletions and re-downloads take effect", async () => {
    const initial = lexicon({ algorithm: { e: [["algorithm", "", "旧版算法", "", ""]], l: [] } });
    let currentAssets: Map<string, string> | null = initial.assets;
    const dynamicFetch = vi.fn(async (url: RequestInfo | URL) => {
      const text = currentAssets?.get(String(url));
      return new Response(text ?? "not found", { status: text ? 200 : 404 });
    });
    const gateway = createDictionaryGateway(dynamicFetch, "/dictionary/");

    // 1) Initial lookup populates manifest + shard cache.
    expect((await gateway.lookup("algorithm")).entries[0]?.translation).toBe("旧版算法");

    // 2) Deleting dictionary assets + invalidating caches must NOT serve stale cached entry.
    currentAssets = null;
    invalidateDictionaryGatewayCaches();
    let afterDeleteError: unknown;
    try {
      await gateway.lookup("algorithm");
    } catch (error) {
      afterDeleteError = error;
    }
    expect(isDictionaryNotInstalledError(afterDeleteError)).toBe(true);
    expect((afterDeleteError as { code?: string }).code).toBe(DICTIONARY_NOT_INSTALLED_CODE);

    // 3) Re-downloading fresh assets + invalidating caches loads the new manifest & shards cleanly.
    const refreshed = lexicon({ algorithm: { e: [["algorithm", "", "新版算法", "", ""]], l: [] } });
    currentAssets = refreshed.assets;
    invalidateDictionaryGatewayCaches();
    expect((await gateway.lookup("algorithm")).entries[0]?.translation).toBe("新版算法");
  });

  it("prefers compact ecdict-v3 spell-lexicon.bin.gz in browser/preview mode without fetching or parsing ecdict-v2 JSON shards", async () => {
    // Build a minimal valid RASPLV03 binary with baseWords=["are","work"], expandedWords=["are","rareword","work"], ranked=[["work",10],["word",20]]
    function encodeFrontCoded(words: readonly string[]): Uint8Array {
      const chunks: number[] = [];
      let prev = "";
      for (const word of words) {
        let p = 0;
        while (p < prev.length && p < word.length && prev.charCodeAt(p) === word.charCodeAt(p)) p += 1;
        const suffix = word.slice(p);
        chunks.push(p, suffix.length, ...Array.from(suffix, (ch) => ch.charCodeAt(0)));
        prev = word;
      }
      return Uint8Array.from(chunks);
    }
    const baseBytes = encodeFrontCoded(["are", "work"]);
    // 1 block of 3 expanded words: first word length + chars, then prefix/suffix pairs
    const expandedWords = ["are", "rareword", "work"];
    const expChunks: number[] = [expandedWords[0]!.length, ...Array.from(expandedWords[0]!, (c) => c.charCodeAt(0))];
    let expPrev = expandedWords[0]!;
    for (const w of expandedWords.slice(1)) {
      let p = 0;
      while (p < expPrev.length && p < w.length && expPrev.charCodeAt(p) === w.charCodeAt(p)) p += 1;
      const suf = w.slice(p);
      expChunks.push(p, suf.length, ...Array.from(suf, (c) => c.charCodeAt(0)));
      expPrev = w;
    }
    const expandedBytes = Uint8Array.from(expChunks);
    // Ranked bucket for length 4: "word" (rank 20), "work" (rank 10) sorted lexicographically
    const rankedPayload = Uint8Array.from([
      0, ..."word".split("").map((c) => c.charCodeAt(0)), 20,
      3, "k".charCodeAt(0), 10,
    ]);
    const rankedHeader = new Uint8Array(9 + rankedPayload.length);
    const rankedHeaderView = new DataView(rankedHeader.buffer);
    rankedHeader[0] = 4;
    rankedHeaderView.setUint32(1, 2, true);
    rankedHeaderView.setUint32(5, rankedPayload.length, true);
    rankedHeader.set(rankedPayload, 9);

    const rawBin = new Uint8Array(40 + baseBytes.length + expandedBytes.length + rankedHeader.length);
    rawBin.set(Uint8Array.from("RASPLV03", (c) => c.charCodeAt(0)), 0);
    const headerView = new DataView(rawBin.buffer);
    headerView.setUint32(8, 3, true); // formatVersion
    headerView.setUint32(12, 64, true); // blockSize
    headerView.setUint32(16, 2, true); // baseWordCount
    headerView.setUint32(20, baseBytes.length, true);
    headerView.setUint32(24, 3, true); // expandedWordCount
    headerView.setUint32(28, 1, true); // expandedBlockCount
    headerView.setUint32(32, expandedBytes.length, true);
    headerView.setUint32(36, 1, true); // rankedBucketCount
    rawBin.set(baseBytes, 40);
    rawBin.set(expandedBytes, 40 + baseBytes.length);
    rawBin.set(rankedHeader, 40 + baseBytes.length + expandedBytes.length);

    const gz = gzipSync(rawBin);
    const v3Manifest = JSON.stringify({
      format: 3,
      version: "ecdict-v3",
      schema: "hybrid-sqlite-frontcoding-v3",
      files: {
        "spell-lexicon.bin.gz": {
          bytes: gz.byteLength,
          sha256: createHash("sha256").update(gz).digest("hex"),
        },
      },
    });

    const v3Fetch = vi.fn(async (url: RequestInfo | URL) => {
      const path = String(url);
      if (path === "/dictionary/ecdict-v3/manifest.json") return new Response(v3Manifest, { status: 200 });
      if (path === "/dictionary/ecdict-v3/spell-lexicon.bin.gz") return new Response(gz, { status: 200 });
      return new Response("not found", { status: 404 });
    });

    invalidateDictionaryGatewayCaches();
    const gateway = createDictionaryGateway(v3Fetch);
    const checkResult = await gateway.checkWords(["are", "work", "rareword", "misspelledxyz"]);
    expect(checkResult).toEqual({
      available: true,
      unknown: ["misspelledxyz"],
      extended: ["rareword"],
    });
    const suggestResult = await gateway.suggestWord("worp", { limit: 5 });
    expect(suggestResult.available).toBe(true);
    expect(suggestResult.suggestions.map((s) => s.word)).toEqual(["work", "word"]);
    expect(v3Fetch.mock.calls.every(([u]) => String(u).startsWith("/dictionary/ecdict-v3/"))).toBe(true);
  });
});
