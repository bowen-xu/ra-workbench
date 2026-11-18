// Full page assembly from docling-pdf 2.45.7 assemble.rs:3027-3624 (MIT).
// Model inference is upstream of this owner. No vertical-slice observations
// are substituted for the original regions/cells/table/enrichment pipeline.
import {DoclingDocument, Table, type Box4, type Node, type PictureClass, type TableCell} from './document.mts';
import type {Region} from './layout/types.mts';
import {PdfPage} from './pdfium-backend/page.mts';
import {predictMerges} from '../reading-order.mts';
import {bodyParagraph, mergedTextFragments} from '../patches/assembly.mts';
import {formulaNode, keepExtractedRegion} from '../patches/formula.mts';
import {pictureParents} from './assembly/overlap.mts';
import {clusterCids, isSkipped, orderWithContainers} from './assembly/order.mts';
import {codeLanguageLabels, codeRegionText, tightenCodePunct} from './assembly/code.mts';
import {pairCaptions, pairCodeCaptions, pairTableCaptions} from './assembly/captions.mts';
import {splitCheckboxLines, stripCheckboxGlyph} from './assembly/checkboxes.mts';
import {listItemNode} from './assembly/lists.mts';
import {fullParagraph, located, normLoc, rotateNodesToDisplay} from './assembly/continuations.mts';
import {mdEscape, regionHyperlink, regionTextsExclusive, resolveLinkAnchors, trimText} from './assembly/text.mts';
import {matchTablePictures, reconstructTable, structureFromCells, type TableGrid} from './assembly/tables.mts';
import {cropRegion} from './assembly/images.mts';
import {flag} from './env.mts';
export {DoclingDocument, PdfPage};
export {stampPageNo, mergeContinuations, StreamAssembler} from './assembly/continuations.mts';
export type {TableGrid};
export * from './assembly/overlap.mts';
export * from './assembly/regions.mts';
export * from './assembly/text.mts';
export * from './assembly/tables.mts';
export * from './assembly/images.mts';
export type Enrichment = {kind: 'pictureClasses'; classes: PictureClass[]} | {kind: 'code'; language: string | null; text: string} | {kind: 'formula'; latex: string};
function cloneGrid(grid: TableGrid | null | undefined): TableGrid | null {
  return grid == null ? null : {rows: grid.rows.map(row => [...row]), cells: grid.cells.map(cell => ({...cell, bbox: cell.bbox === null ? null : [...cell.bbox] as Box4}))};
}
export function assemblePage(page: PdfPage, inputRegions: readonly Region[], inputTables: readonly (TableGrid | null)[],
  inputEnrichments: readonly (Enrichment | null)[], pictureScale: number | null): readonly [Node[], [string, string][]] {
  const nodes: Node[] = [{kind: 'pageInfo', pageNo: 0, width: page.width, height: page.height}];
  let links = resolveLinkAnchors(page), regions = inputRegions.map(region => ({...region}));
  splitCheckboxLines(regions, page.cells, page.checkboxes);
  const parents = pictureParents(regions), kids = regions.map((): Region[] => []), top: {index: number; region: Region}[] = [];
  regions.forEach((region, i) => {const parent = parents[i]; if (parent != null) kids[parent]!.push(region); else top.push({index: i, region});});
  const cids = clusterCids(top.map(item => item.region), page.cells);
  const items = top.map(({index, region}) => ({region, grid: cloneGrid(inputTables[index]), enrichment: inputEnrichments[index] ?? null, children: kids[index]!}));
  orderWithContainers(items, cids, page.width, page.height, item => item.region);
  // Stable margin page-number promotion, before all caption and merge matching.
  items.sort((a, b) => Number(!isMarginPageNumber(a.region, page)) - Number(!isMarginPageNumber(b.region, page)));
  const tableRows = items.map(item => item.grid), enrichments = items.map(item => item.enrichment), children = items.map(item => item.children);
  regions = items.map(item => item.region);
  for (const childList of children) if (childList.length > 1) {
    const ranks = clusterCids(childList, page.cells), sorted = childList.map((region, i) => ({region, rank: ranks[i]!})).sort((a, b) => a.rank - b.rank);
    childList.splice(0, childList.length, ...sorted.map(item => item.region));
  }
  const captionFor = pairCaptions(regions), codeCaptionFor = pairCodeCaptions(regions), consumed = regions.map(() => false);
  for (const index of [...captionFor, ...codeCaptionFor]) if (index !== null) consumed[index] = true;
  const tableCaptionFor = pairTableCaptions(regions, [...consumed]);
  for (const index of tableCaptionFor) if (index !== null) consumed[index] = true;
  const richPictures = matchTablePictures(regions, tableRows, captionFor);
  for (const entries of richPictures.values()) for (const [, pictures] of entries) for (const picture of pictures) consumed[picture] = true;
  codeLanguageLabels(regions, page.cells).forEach((isLabel, i) => {if (isLabel) consumed[i] = true;});
  const allRegions = [...regions, ...children.flat()], texts = regionTextsExclusive(allRegions, page.cells), regionTexts = texts.slice(0, regions.length);
  let childOffset = regions.length;
  const childTexts = children.map(list => {const values = texts.slice(childOffset, childOffset + list.length); childOffset += list.length; return values;});
  const isText = regions.map((region, i) => region.label === 'text' && !consumed[i]);
  const skipped = regions.map((region, i) => consumed[i]! || ['page_header', 'page_footer', 'table', 'picture', 'caption', 'footnote'].includes(region.label));
  const boxes = regions.map((region): Box4 => [region.l, region.t, region.r, region.b]);
  if (flag('DOCLING_RS_DEBUG_MERGES')) regions.forEach((region, i) => console.error(
    `MRG ${i.toString().padStart(2)} ${region.label} text=${isText[i]} skip=${skipped[i]} [${region.l.toFixed(0)},${region.t.toFixed(0)},${region.r.toFixed(0)},${region.b.toFixed(0)}] ${JSON.stringify(Array.from(regionTexts[i]!).slice(0, 40).join(''))}`));
  const merges = predictMerges(boxes, regionTexts, isText, skipped), merged = mergedTextFragments(regions, regionTexts, merges, consumed);
  const caption = (index: number | null | undefined): string | null => index == null ? null : mdEscape(regionTexts[index]!) || null;
  const captionLocation = (index: number | null | undefined, text: string | null): Box4 | null => index == null || text === null ? null : normLoc(regions[index]!, page.width, page.height);
  const classes = (index: number): PictureClass[] | null => {const value = enrichments[index]; return value?.kind === 'pictureClasses' ? value.classes.map(entry => ({...entry})) : null;};
  for (let i = 0; i < regions.length; i++) {
    if (consumed[i]) continue;
    const region = regions[i]!;
    if (region.label === 'page_header' || region.label === 'page_footer') {
      const text = regionTexts[i]!; if (text !== '') nodes.push({kind: 'pageFurniture', footer: region.label === 'page_footer', location: normLoc(region, page.width, page.height), text: mdEscape(text)});
      continue;
    }
    if (isSkipped(region.label)) continue;
    const location = normLoc(region, page.width, page.height);
    if (region.label === 'picture') {
      const text = caption(captionFor[i]);
      nodes.push(located(location, {kind: 'picture', caption: text, captionHref: null, image: cropRegion(page, region, pictureScale), classification: classes(i), description: null, captionParent: 'item', captionLocation: captionLocation(captionFor[i], text)}));
      const pictureChildren = children[i]!.flatMap((child, ci) => {const node = pictureChildNode(child, childTexts[i]![ci]!, normLoc(child, page.width, page.height)); return node === null ? [] : [node];});
      if (pictureChildren.length !== 0) nodes.push({kind: 'pictureChildren', children: pictureChildren});
      continue;
    }
    const text = regionTexts[i]! + merged.suffix[i]!;
    if (!keepExtractedRegion(region.label, text)) continue;
    switch (region.label) {
      case 'checkbox_selected': case 'checkbox_unselected': nodes.push(located(location, {kind: 'checkboxItem', checked: region.label === 'checkbox_selected', text: mdEscape(stripCheckboxGlyph(text))})); break;
      case 'title': case 'section_header': nodes.push(located(location, {kind: 'heading', level: 2, text: mdEscape(text)})); break;
      case 'list_item': nodes.push(listItemNode(text, location, false)); break;
      case 'table': case 'document_index': {
        const grid = tableRows[i], table = new Table();
        if (grid != null) {table.rows = grid.rows; table.cells = grid.cells; table.structure = structureFromCells(grid.cells, grid.rows.length, grid.rows[0]?.length ?? 0);}
        else {const rows = reconstructTable(region, page.cells); table.rows = rows.some(row => row.length > 1) ? rows : [[text]];}
        table.caption = caption(tableCaptionFor[i]); table.captionLocation = captionLocation(tableCaptionFor[i], table.caption); table.captionParent = 'item';
        const byCell = richPictures.get(i);
        if (byCell !== undefined && table.cells !== null) {
          const rows = table.rows.length, columns = table.rows.reduce((max, row) => Math.max(max, row.length), 0), blocks: Node[][][] = Array.from({length: rows}, () => Array.from({length: columns}, () => []));
          for (const [cellIndex, pictures] of byCell) {
            const cell = table.cells[cellIndex]!; if (cell.startRow >= rows || cell.startCol >= columns) continue;
            const parts: string[] = [], cellNodes: Node[] = [];
            if (trimText(cell.text) !== '') {parts.push(cell.text); cellNodes.push({kind: 'paragraph', text: cell.text});}
            for (const picture of pictures) {
              parts.push('<!-- image -->'); const r = regions[picture]!;
              cellNodes.push(located(normLoc(r, page.width, page.height), {kind: 'picture', caption: null, captionHref: null, image: cropRegion(page, r, pictureScale), classification: classes(picture), description: null, captionParent: 'body', captionLocation: null}));
            }
            const rendered = parts.join('  ');
            for (let row = cell.startRow; row < Math.min(cell.startRow + cell.rowSpan, table.rows.length); row++) for (let col = cell.startCol; col < Math.min(cell.startCol + cell.colSpan, table.rows[row]!.length); col++) table.rows[row]![col] = rendered;
            blocks[cell.startRow]![cell.startCol] = cellNodes;
          }
          table.cellBlocks = blocks;
        }
        nodes.push(located(location, {kind: 'table', table})); break;
      }
      case 'formula': {
        const formula = formulaNode(text, enrichments[i] ?? null, location);
        nodes.push({kind: 'formula', latex: formula.latex, orig: formula.orig, location: [...formula.location]}); break;
      }
      case 'code': {
        const extracted = codeRegionText(region, page.codeCells), code = extracted === '' ? tightenCodePunct(text) : extracted;
        const flat = code.split(/\r?\n/u).map(trimText).filter(line => line !== '').join(' '), enriched = enrichments[i];
        nodes.push(located(location, enriched?.kind === 'code' ? {kind: 'code', language: enriched.language, text: enriched.text, orig: flat, pretty: null}
          : {kind: 'code', language: null, text: flat, orig: null, pretty: code}));
        const ci = codeCaptionFor[i], cap = caption(ci); if (ci != null && cap !== null) nodes.push(located(normLoc(regions[ci]!, page.width, page.height), {kind: 'paragraph', text: cap}));
        break;
      }
      default: {
        const escaped = mdEscape(text), hyperlink = region.label === 'footnote' ? regionHyperlink(region, page.links) : null;
        if (hyperlink !== null) links = links.filter(([anchor, href]) => !(href === hyperlink && regionTexts[i]!.includes(anchor)));
        const node: Node = region.label === 'footnote' ? {kind: 'labeledText', label: 'footnote', text: escaped, href: hyperlink}
          : fullParagraph(bodyParagraph(region, regionTexts[i]!, escaped, merged.fragments[i]!));
        nodes.push(located(location, node));
      }
    }
  }
  if (page.rotation !== 0) rotateNodesToDisplay(nodes, page.rotation, page.width, page.height);
  return [nodes, links];
}
import {isPageNumber} from './assembly/regions.mts';
function isMarginPageNumber(region: Region, page: PdfPage): boolean {return isPageNumber(region, page.cells, page.height);}
export function pictureChildNode(region: Region, text: string, location: Box4): Node | null {
  if (text === '') return null;
  switch (region.label) {
    case 'title': case 'section_header': return located(location, {kind: 'heading', level: 2, text: mdEscape(text)});
    case 'list_item': return listItemNode(text, location, true);
    case 'page_header': case 'page_footer': return {kind: 'pageFurniture', footer: region.label === 'page_footer', location, text: mdEscape(text)};
    case 'caption': return located(location, {kind: 'caption', text: mdEscape(text), href: null});
    default: return located(location, {kind: 'paragraph', text: mdEscape(text)});
  }
}
