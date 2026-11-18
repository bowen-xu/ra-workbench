# Docling pipeline source attribution

The TypeScript image resampling, RT-DETR decoding and CTC decoding in `src/`
adapt the algorithms and constants from docling-pdf 2.45.7 at
`a90192cd3096b5db26db928ded4d3f024d7e4ed4`. The migration changes their language,
runtime ownership and validation boundaries. These source adaptations retain the
upstream MIT notice below. Pillow-compatible resize behavior originated in the
upstream implementation and is checked against its recorded Pillow reference hashes.

Models retain their separately distributed license files and SHA-256 identity.
The installed ONNX Runtime and PDFium packages retain their own bundled notices.

The application patch modules in `src/patches/` adapt the exact project additions
to docling-pdf and docling-core at this same pinned upstream commit. Their
assembly, Unicode provenance, JSON wrapper, transparent visitor and buffered
cancellation behavior retain the upstream MIT attribution below. Byte comparison
and exact changed hunks are recorded in
`docs/migration/stages-3/docling-vendor-patches.json` in the coordinating repository.
These modules do not claim that the complete upstream engine has been bound or
that inference, serialization or quality parity has been verified.

The complete engine source transfer under `src/engine/` additionally adapts the
original pipeline, page assembly, document/JSON model, model stages, OCR and
Tesseract orchestration from these same pinned MIT sources. Image resampling
adaptations retain the separate image-rs MIT notice in `src/engine/IMAGE-LICENSE-MIT`.
New external format-codec and tokenizer imports are still source-stage integration
work; their dependency pins, notices and exact output compatibility must be
resolved before those paths are accepted as runnable application functionality.

## docling-pdf and docling-core

MIT License

Copyright (c) 2026 Artem Kustikov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
