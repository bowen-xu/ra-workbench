import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { ConversionTasks } from "../../services/docling/src/conversion-tasks.mts";
import { REQUIRED_FILES, decodeModelManifest, modelIdentity, modelDirectoryName,
  executionIdentity, instanceDirectoryName, verifyModelResources } from "../../services/docling/src/model-resources.mts";

test("identity_tracks_content_not_version_or_file_order", async () => {
  await mkdir(".tmp", { recursive: true });
  const root = await mkdtemp(resolve(".tmp/docling-"));
  try {
    const files = [];
    for (const path of [...REQUIRED_FILES, "licenses/NOTICE"]) {
      await mkdir(resolve(root, path, ".."), { recursive: true });
      await writeFile(resolve(root, path), "fixture");
      files.push({ path, sizeBytes: 7, sha256: createHash("sha256").update("fixture").digest("hex") });
    }
    const manifest = decodeModelManifest({ schemaVersion: 1, engineVersion: "2.45.7",
      engineCommit: "a90192cd3096b5db26db928ded4d3f024d7e4ed4", precision: "fp32", version: "test-1", files });
    await verifyModelResources(root, manifest);
    const identity = modelIdentity(manifest);
    assert.equal(modelIdentity({ ...manifest, version: "test-2" }), identity);
    assert.equal(modelIdentity({ ...manifest, files: [...manifest.files].reverse() }), identity);
    assert.equal(executionIdentity(manifest), identity + ":parser=2");
    assert.equal(instanceDirectoryName(manifest), modelDirectoryName(manifest) + "-parser-2-service-2");
    await writeFile(resolve(root, "layout_heron.onnx"), "corrupt");
    await assert.rejects(verifyModelResources(root, manifest));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cancellation_is_owned_and_wins_over_late_admission", () => {
  const tasks = new ConversionTasks();
  tasks.owned("id", "a", true);
  assert.throws(() => tasks.register("id", "a"));
  assert.throws(() => tasks.owned("id", "b", true));
  const task = tasks.register("other", "b"); task.pages(2, 10); task.pages(1, 10);
  assert.equal(task.snapshot().completedPages, 2);
});
