import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

async function fileDigest(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}

/** Build-only extractor. Mount only pinned input and disposable output directories. */
export async function extractDictionaryArchive(archivePath: string, csvPath: string, { archiveSha256, csvSha256 }: {archiveSha256: string; csvSha256: string}): Promise<string> {
  if (await fileDigest(archivePath) !== archiveSha256) throw new Error("ECDICT archive checksum mismatch");
  try {
    if (await fileDigest(csvPath) === csvSha256) return csvPath;
  } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  await mkdir(dirname(csvPath), { recursive: true });
  const temporary = await mkdtemp(resolve(dirname(csvPath), "stardict-extract-"));
  try {
    // Extract exactly the known flat CSV member, never archive-supplied paths or executables.
    // macOS ships libarchive's bsdtar, which handles the pinned 7z input without
    // introducing a second WASM runtime into the Workbench build environment.
    const extracted = resolve(temporary, "stardict.csv");
    const output = createWriteStream(extracted, {flags: "wx"});
    const child = spawn("bsdtar", ["-xOf", archivePath, "stardict.csv"], {stdio: ["ignore", "pipe", "pipe"]});
    let diagnostic = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", value => { diagnostic = (diagnostic + value).slice(-2000); });
    const statusPromise = new Promise<number>((resolveStatus, rejectStatus) => {
      child.once("error", rejectStatus);
      child.once("close", code => resolveStatus(code ?? -1));
    });
    await Promise.all([statusPromise, pipeline(child.stdout, output)]);
    const status = await statusPromise;
    if (status !== 0) throw new Error(`7-Zip extraction failed (${status}): ${diagnostic}`);
    if (await fileDigest(extracted) !== csvSha256) throw new Error("ECDICT expanded CSV checksum mismatch");
    await rename(extracted, csvPath);
    return csvPath;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
