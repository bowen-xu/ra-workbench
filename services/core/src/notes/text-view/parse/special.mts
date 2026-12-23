import { referenceId, trim } from '../shared.mts';
import type { MutableBlock } from '../shared.mts';
import { object } from '../shared.mts';
import { inner } from '../xml.mts';
import type { Element } from '../xml.mts';
import { markdown } from './inline.mts';
import { block, container } from './model.mts';

export function apply(element: Element, blocks: MutableBlock[], depth: number,
  parseBlocks: (source: string, depth: number) => MutableBlock[]): boolean {
  let next: MutableBlock;
  switch (element.name) {
    case 'toggle': next = block('toggleListItem', container(markdown(inner(element), depth + 1)), {}); break;
    case 'children': {
      const parent = blocks.at(-1); if (!parent) throw new Error('children must follow a parent block');
      parent.children = parseBlocks(element.text(), depth + 1); return true;
    }
    case 'block-format': {
      const parent = blocks.at(-1); if (!parent) throw new Error('block-format must follow a block');
      if (element.attrs.has('toggle')) {
        if (parent.type !== 'heading' || !['true', 'false'].includes(element.attr('toggle'))) throw new Error('toggle format requires a heading and true/false');
        object(parent.props).isToggleable = element.attr('toggle') === 'true';
      }
      for (const [attribute, key] of [['align', 'textAlignment'], ['color', 'textColor'], ['background', 'backgroundColor']] as const) {
        if (element.attr(attribute)) object(parent.props)[key] = element.attr(attribute);
      }
      if (element.content.length) throw new Error('block-format must be empty'); return true;
    }
    case 'image': case 'file': {
      if (element.content.length) throw new Error('asset tags must be empty');
      const source = element.attr('src');
      if (source.startsWith('opaque://')) {
        if (element.name !== 'file' || [...element.attrs.keys()].some(key => key !== 'src' && key !== 'name')) throw new Error('invalid opaque placeholder');
        next = block('unsupported', { kind: 'unsupported', originalType: element.attr('name'), rawJson: '' }, { opaqueHandle: source.slice('opaque://'.length) });
      } else {
        if (!source.startsWith('import://') && !source.startsWith('asset://')) throw new Error('assets require asset:// or authorized import:// handles');
        const id = source.startsWith('import://') ? source : source.slice('asset://'.length); if (!id) throw new Error('empty asset handle');
        next = block(element.name, { kind: 'asset', assetId: id, displayName: element.attr('name'), mimeType: element.attr('mime'), caption: element.attr('caption') }, {});
      }
      break;
    }
    case 'child-page': {
      if (element.content.length) throw new Error('child-page must be empty');
      const target = referenceId('note_page', element.attr('target'));
      next = block('childPage', { kind: 'reference', targetKind: 'note_page', targetId: target, labelSnapshot: element.attr('label'), quoteSnapshot: '' }, {}); break;
    }
    case 'reference': {
      if (!element.attr('display')) return false;
      const kind = element.attr('kind'), id = referenceId(kind, element.attr('target')), display = element.attr('display');
      const type = display === 'block' ? 'researchObjectReference' : display === 'reading-note' ? 'readingNoteReference' : null;
      if (type === null) throw new Error('invalid reference display');
      next = block(type, { kind: 'reference', targetKind: kind, targetId: id, labelSnapshot: element.attr('label'), quoteSnapshot: element.text() }, {}); break;
    }
    case 'table': {
      const rows = [];
      for (const row of element.content) {
        if (row.kind === 'text' && !trim(row.value)) continue;
        if (row.kind !== 'element' || row.value.name !== 'tr') throw new Error('table may contain only tr');
        const cells = [];
        for (const cell of row.value.content) {
          if (cell.kind === 'text' && !trim(cell.value)) continue;
          if (cell.kind !== 'element' || cell.value.name !== 'td') throw new Error('tr may contain only td');
          cells.push(container(markdown(inner(cell.value), depth + 1)));
        }
        rows.push(cells);
      }
      next = block('table', { kind: 'table', rows }, {}); break;
    }
    case 'u': case 'span': case 'strong': case 'em': case 's': case 'extension-token': return false;
    default: throw new Error(`invalid block XML: ${element.name}`);
  }
  blocks.push(next); return true;
}
