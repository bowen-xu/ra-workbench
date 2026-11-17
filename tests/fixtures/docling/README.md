# Docling TypeScript local-inference spike

This fixture records a real local FP32 CPU conversion slice for migration stage
two. The pipeline lives in `services/docling/src`. Its execution identity is
`research-docling-typescript:spike-1`. The model content identity remains
`docling-rs:2.45.7:fp32:53423cab99efe16946e6bf692119646d49e191d1a6d08e35cdd325c8c563d6ca`.

## Inputs and reproduction

`difficult-owned.pdf` contains project-owned synthetic research text, Chinese,
two columns, a ruled three-by-three table and an integral expression. Page one
has an embedded text layer. Pages two through five contain only the page image,
with PDF rotations 0, 90, 180 and 270 degrees. Every scanned page has zero PDF
text characters in the verified reader. Expected text, page boxes, table grid,
font identity and PDF hash are in `expected.json`.

Run the fast contracts from the Workbench directory.

```sh
node tests/compatibility/docling-model-contract.mts
node tests/compatibility/docling-preprocessing.mts
```

Run actual inference with the complete immutable model bundle selected by the
fixture manifest. The default location is the matching content-hash directory
under `~/.research-assistant/services/docling-rs-v2/models/`. An independent
resource checkout can be selected with `DOCLING_SPIKE_MODEL_DIRECTORY`.

```sh
node tests/compatibility/docling-vertical-slice.mts
```

The inference test first validates every declared file's byte size and SHA-256.
Its output goes to `.tmp/docling-spike/report.json` and
`.tmp/docling-spike/typescript-observations.json`. It reads the fixed manifest
here and model files only. It uses local PDFium WASM and the official ONNX Node
CPU binding. The loader sets `ORT_DISABLE_TELEMETRY=1` before dynamically loading
that binding. Initial synthetic exploratory runs preceded this correction and
produced native telemetry initialization warnings. The frozen TypeScript run
was repeated with the opt-out and produced no such warnings.

The PDF generator is reproducible with pdf-lib 1.17.1 and fontkit 1.1.1. Its
default font source is the retained archive. A directory containing the same
font and license files can be supplied as the first argument. Ordinary
validation consumes the fixed PDF directly and does not need archived code or
the generator's source fonts.

```sh
node tests/compatibility/docling-fixture.mts /path/to/archived/note-pdf-fonts
```

Two consecutive generation runs produced the same SHA-256
`2e88ec43faf57babe901de5b276e8fffda9f07d4bf816cab003808a5f9c1af7c`.
The embedded Chinese font is the archived renamed static Noto Sans SC font,
licensed OFL-1.1. Its full embedding avoids a missing-glyph defect observed in
fontkit's subset output for this font. KaTeX mathematical glyphs retain their
OFL notice. The corresponding notices accompany the fixture.

## Executed model path

The test loads all seven archived ONNX graphs and their declared external-data
sidecars through `onnxruntime-node` 1.31.1. Each session explicitly selects CPU
and one intra/inter-op thread. The bundle has 14 files including its dictionary
and license records. Its graph inputs retain Float32 tensors and TableFormer's
Int64 token stream.

Each page goes through PDFium rasterization, the Pillow-compatible page/layout
resize, Heron RT-DETR, DB text detection, quadrilateral rectification,
PP-LCNet orientation and multilingual PP-OCRv6 recognition with CTC decoding.
Detected tables execute the 448-pixel CWH encoder, bounded cached decoder and
bbox graph, then map OCR text into the predicted cell grid. Formula detections
retain their type, detected region, raw OCR fragments and empty LaTeX. No formula
transcription weights are introduced.

The five-page run asserts exact Chinese text and all nine expected table cell
texts on every page. Rotated scans must produce the same upright OCR text and
boxes as the unrotated scan. Display-coordinate mapping is checked at all three
nonzero rotations. All output line spans count Unicode scalar values and remain
bound to their source page and box. Separate pure tests cover supplementary
characters, combining marks, NUL, multi-page merging and empty formula sources.
Five fixed resampling hashes exactly match the archived Pillow 12.3.0 reference.

## Frozen baseline and observed differences

`legacy-output.json` was produced by the archived, patched Docling Pipeline,
from Workbench commit `c54f79601cc6bd5fb778b939535a4ef95dd32d70`. The isolated
reference executable was compiled from the restored source using Rust 1.95.0,
the original Cargo lockfile and vendored Docling 2.45.7 source. A disposable
example called the original Pipeline directly with FP32 CPU, OCR scale 3 and
two page workers. It never started a daemon, menu, client lease or user database.
`legacy-run.json` records the harness, binary/input/output hashes and timing.
No Rust build is required to consume the frozen comparison.

The baseline produced 115 text items and five tables. Every page has 22 exact
text matches among its 23 baseline text items. All five table grids match the
baseline and expected nine-cell grid. Matched source boxes have maximum
absolute coordinate differences of 3.40 points on the digital page and 2.05
points across the scans. The report retains every matched box and character
span pair for inspection.

The TypeScript slice detects one formula on each page. The archived parser
exports that expression with a text label on this exact fixture. Formula OCR
fragments and complete-document assembly differ. Reading order matches the
baseline's common digital text sequence and differs for the four scanned
pages. All 110 matched old and new character span pairs agree and are retained
explicitly. The new parser's spans pass scalar-bound assertions. Historical parse anchors continue
to bind their original immutable result.

`typescript-spike-report.json` and `typescript-spike-observations.json` freeze
the final tested observation. The run passed all five pages in approximately
32 seconds on macOS arm64 with Node 25.6.1. RSS after closing sessions was
approximately 0.9 GB. The reference conversion took approximately 7.5 seconds
with a different concurrency configuration. These runs establish functional
observations. A controlled latency/RSS comparison remains outstanding.

## Remaining acceptance

The script reports `completeParserParity` as false. It exercises the local
inference and source-coordinate path. Complete DoclingDocument assembly,
layout cluster postprocessing, reading order, complex table spans, word/cell
matching and continuation rules still need their original contracts ported.
OCR resize and quad-warp arithmetic and TableFormer float preprocessing need
tensor-level comparison with the reference engine beyond the exact Pillow
resampling tests. Broader low-resolution, skewed, noisy and real licensed
document samples remain necessary.

The production service's leases, progress, cancellation, process isolation,
resource installation, idle exit and packaging belong to later implementation.
This observation pipeline has no production service entry point. Its explicit
remaining gates keep this spike separate from a completed parser replacement.
