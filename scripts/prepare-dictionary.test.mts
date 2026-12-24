import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildDictionary } from "./prepare-dictionary.mts";
import { SUGGESTION_RANKING_POLICY, SUGGESTION_SCHEMA, spellingRank } from "./dictionary-suggestions.mts";
import { publishDictionaryPackage } from "./publish-dictionary.mts";

type Loose = Record<string, any>;

describe("ECDICT asset generation", () => {
  it("uses expanded entries first, adds missing base terms and keeps explicit inflection links", async () => {
    const root = await mkdtemp(join(tmpdir(), "ecdict-expanded-"));
    try {
      const primary = join(root, "stardict.csv"), fallback = join(root, "ecdict.csv"), output = join(root, "output");
      const header = "word,phonetic,translation,definition,exchange\n";
      await writeFile(primary, header + "go,ɡəʊ,扩展释义,,p:went\ncognitive architecture,,认知架构,,\n");
      await writeFile(fallback, header + "go,,基础旧释义,,p:went\nbase-only,,基础独有释义,,\nwent,,过去式,,0:go\n");
      const manifest = await buildDictionary(primary, output, "notice", { fallbackCsvPath: fallback });
      expect(manifest.entryCount).toBe(4); expect(manifest.primaryEntryCount).toBe(2); expect(manifest.fallbackEntryCount).toBe(2);
      const record = async (word: string): Promise<Loose> => JSON.parse(await readFile(join(output,
        `${createHash("sha256").update(word).digest("hex").slice(0, 2)}.json`), "utf8"))[word];
      expect((await record("go")).e).toEqual([["go", "ɡəʊ", "扩展释义", "", "p:went"]]);
      expect((await record("cognitive architecture")).e[0][2]).toBe("认知架构");
      expect((await record("base-only")).e[0][2]).toBe("基础独有释义");
      expect((await record("went")).e).toHaveLength(1); expect((await record("went")).l).toEqual(["go"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("preserves quoted CSV definitions, multiple forms and source notices with deterministic checksums", async () => {
    const root = await mkdtemp(join(tmpdir(), "ecdict-build-"));
    try {
      const csv = join(root, "source.csv"), output = join(root, "output");
      await writeFile(csv, 'word,phonetic,translation,definition,exchange\n'
        + 'Go,ɡəʊ,"v. 去,走","move\ntravel",p:went/d:gone/3:goes\n'
        + 'went,,过去式,,0:go\n');
      const manifest = await buildDictionary(csv, output, "MIT notice");
      expect(manifest.entryCount).toBe(2);
      for (const [key, file] of Object.entries(manifest.files as Record<string, Loose>)) {
        const bytes = await readFile(join(output, `${key}.json`));
        expect(bytes.length).toBe(file.bytes);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
      }
      const shard = async (word: string): Promise<Loose> => JSON.parse(await readFile(join(output,
        `${createHash("sha256").update(word).digest("hex").slice(0, 2)}.json`), "utf8"));
      expect((await shard("go")).go.e[0]).toEqual(["Go", "ɡəʊ", "v. 去,走", "move\ntravel", "p:went/d:gone/3:goes"]);
      expect((await shard("went")).went.l).toEqual(["go"]);
      expect((await shard("gone")).gone.l).toEqual(["go"]);
      expect(await readFile(join(output, "LICENSE.txt"), "utf8")).toBe("MIT notice");
      expect(await buildDictionary(csv, output, "MIT notice")).toEqual(manifest);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("rejects malformed records rather than silently dropping data", async () => {
    const root = await mkdtemp(join(tmpdir(), "ecdict-invalid-"));
    try {
      const csv = join(root, "source.csv"); await writeFile(csv, "word,translation\ncat,猫,extra\n");
      await expect(buildDictionary(csv, join(root, "output"), "notice")).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("indexes strip variants from the full corpus and frequency-marked spelling candidates", async () => {
    const root = await mkdtemp(join(tmpdir(), "ecdict-suggestions-"));
    try {
      const csv = join(root,"source.csv"), output = join(root,"output");
      await writeFile(csv,"word,translation,frq,bnc,collins,oxford\nlong-time,长期,0,0,0,0\nlong time,长时间,0,0,0,0\nwork,工作,100,200,5,1\nmodel,模型,200,300,4,1\nrareunranked,罕见,0,0,0,0\n");
      const manifest = await buildDictionary(csv,output,"notice");
      const key=createHash("sha256").update("longtime").digest("hex").slice(0,2);
      const shard=JSON.parse(await readFile(join(output,`${key}.json`),"utf8"));
      expect(shard.longtime.s).toEqual(["long-time","long time"]);
      expect(manifest.suggestions.spellingWordCount).toBe(2);
      expect(JSON.parse(await readFile(join(output,"spelling-04.json"),"utf8"))).toEqual([["work",100]]);
      expect(JSON.parse(await readFile(join(output,"spelling-05.json"),"utf8"))).toEqual([["model",200]]);
      for(const [name,file] of Object.entries(manifest.suggestions.files as Record<string, Loose>)) {
        const bytes=await readFile(join(output,name));expect(bytes.length).toBe(file.bytes);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
      }
      expect(await buildDictionary(csv,output,"notice")).toEqual(manifest);
    } finally { await rm(root,{recursive:true,force:true}); }
  });
  it("includes unranked exam-syllabus tagged words in spelling index while rejecting untagged, dirty-tag, or NaN-collins entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "ecdict-exam-tags-"));
    try {
      const csv = join(root, "source.csv"), output = join(root, "output");
      await writeFile(
        csv,
        "word,translation,frq,bnc,collins,oxford,tag\n"
        + "are,是,0,0,,,gk\n"
        + "agglomerate,凝聚,0,0,,,gre\n"
        + "aesthetical,审美的,0,0,,,toefl\n"
        + "bedclothes,寝具,0,0,,,gk\n"
        + "common,常见,0,0,,,gre zk\n"
        + "oxfordword,牛津词,0,0,,1,\n"
        + "collinsword,柯林斯词,0,0,3,,\n"
        + "asdf,按键测试,0,0,,,\n"
        + "dirtytag,脏标签,0,0,,,custom toString\n"
        + "nancollins,异常星级,0,0,invalid,,\n",
      );
      const manifest = await buildDictionary(csv, output, "notice");
      expect(manifest.suggestions.schema).toBe(SUGGESTION_SCHEMA);
      expect(manifest.suggestions.rankingPolicy).toBe(SUGGESTION_RANKING_POLICY);
      expect(manifest.suggestions.spellingWordCount).toBe(7);

      const sp03 = JSON.parse(await readFile(join(output, "spelling-03.json"), "utf8"));
      const sp06 = JSON.parse(await readFile(join(output, "spelling-06.json"), "utf8"));
      const sp10 = JSON.parse(await readFile(join(output, "spelling-10.json"), "utf8"));
      const sp11 = JSON.parse(await readFile(join(output, "spelling-11.json"), "utf8"));
      expect(sp03).toEqual([["are", 50_008]]);
      expect(sp06).toEqual([["common", 50_007]]);
      expect(sp10).toEqual([["oxfordword", 50_006], ["bedclothes", 50_008]]);
      expect(sp11).toEqual([
        ["collinsword", 50_003],
        ["aesthetical", 50_013],
        ["agglomerate", 50_014],
      ]);

      // Unranked words without Collins/Oxford/exam tag or with non-whitelisted tags must stay excluded.
      expect(manifest.suggestions.files["spelling-04.json"]).toBeUndefined();
      expect(manifest.suggestions.files["spelling-08.json"]).toBeUndefined();
      expect(spellingRank({ frq: "0", bnc: "0", collins: undefined, oxford: undefined, tag: undefined }, "asdf")).toBeUndefined();
      expect(spellingRank({ frq: "0", bnc: "0", collins: "not-a-number", oxford: "", tag: "constructor" }, "dirtytag")).toBeUndefined();
      expect(spellingRank({ frq: "0", bnc: "0", collins: "", oxford: "", tag: "gk" }, "are")).toBe(50_008);

      // Publishing rejects a stale manifest whose suggestions lack the current rankingPolicy.
      const manifestPath = join(output, "manifest.json");
      const staleManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Loose;
      delete staleManifest.suggestions.rankingPolicy;
      await writeFile(manifestPath, JSON.stringify(staleManifest));
      await expect(
        publishDictionaryPackage({ sourceDirectory: output, outputDirectory: join(root, "published"), prepareIfMissing: false }),
      ).rejects.toThrow("DICTIONARY_PUBLISH_SUGGESTIONS_INVALID");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
