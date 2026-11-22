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
The JPX adapter uses the pinned `jpeg2000@1.1.1` package. Its Apache-2.0 notice
is reproduced below; the adapter retains the original tile, component, alpha and
reduction contracts and is covered by the focused fixture tests in
`tests/original/render/jpx-adapter.test.mts`. The remaining tiny-skia and
ttf-parser imports are now provided by the project-owned `tiny-skia` and
`ttf-parser-compat.mts` adapters. CanvasKit and fontkit remain replaceable
third-party runtime implementations; they are covered by the original render
and font contract groups.

## CanvasKit and fontkit

`packages/tiny-skia` uses `canvaskit-wasm@0.42.0`, Copyright (c) 2011 Google
Inc., under the BSD-3-Clause license. Redistribution must retain the copyright,
conditions and disclaimer from the package's `LICENSE` file.

The font adapter uses `@pdf-lib/fontkit@1.1.1`, licensed under the MIT license.
The package's upstream attribution and license terms remain part of the
distribution; the adapter adds no copied font data.

## jpeg2000

Apache License 2.0

Licensed under the Apache License, Version 2.0 (the "License"); you may not use
this file except in compliance with the License. You may obtain a copy of the
License at https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed
under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
CONDITIONS OF ANY KIND, either express or implied. See the License for the
specific language governing permissions and limitations under the License.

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

## HEIF platform adapter

The TypeScript HEIF adapter uses the pinned `sharp@0.33.5` package under the
Apache-2.0 license. Its platform binding (for example,
`@img/sharp-darwin-arm64@0.33.5`) retains the same Apache-2.0 terms. The pinned
`@img/sharp-libvips-darwin-arm64@1.0.4` runtime package is LGPL-3.0-or-later;
other platform packages are selected by the frozen lockfile and retain their
upstream notices. The adapter does not copy libvips or sharp source into this
repository.
