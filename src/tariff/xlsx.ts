import { inflateRawSync } from 'node:zlib';
import { child, childrenNamed, parseXml } from '../offers/xml.ts';

/**
 * Just enough of the xlsx format to read the cells of a published spreadsheet: a zip reader
 * (stored and deflated entries, through node:zlib) and the workbook's sheets, shared strings and
 * cell values. No formulas, styles or dates. No runtime dependency.
 */

/** The files of a zip archive, by name. */
export function unzip(zip: Buffer): Map<string, Buffer> {
  // End of central directory: the last record with signature 0x06054b50 (a comment may follow it).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: bad central directory');
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLength = zip.readUInt16LE(p + 28);
    const extraLength = zip.readUInt16LE(p + 30);
    const commentLength = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + extraLength + commentLength;
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip: bad local header for ${name}`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    if (method === 0) files.set(name, data);
    else if (method === 8) files.set(name, inflateRawSync(data));
    else throw new Error(`zip: compression method ${method} of ${name} not supported`);
  }
  return files;
}

/** A sheet: its name and the text of each non-empty cell, by reference (`C14`). */
export interface Sheet {
  name: string;
  cells: Map<string, string>;
}

/** The sheets of an xlsx file, in workbook order. */
export function readXlsx(file: Buffer): Sheet[] {
  const files = unzip(file);
  const text = (name: string) => {
    const f = files.get(name);
    if (!f) throw new Error(`xlsx: ${name} missing`);
    return f.toString('utf8');
  };
  const shared = files.has('xl/sharedStrings.xml')
    ? childrenNamed(parseXml(text('xl/sharedStrings.xml')), 'si').map((si) => allText(si))
    : [];
  const rels = new Map(childrenNamed(parseXml(text('xl/_rels/workbook.xml.rels')), 'Relationship').map((r) => [r.attrs['Id'], r.attrs['Target'] ?? '']));
  return childrenNamed(child(parseXml(text('xl/workbook.xml')), 'sheets'), 'sheet').map((s) => {
    const target = (rels.get(s.attrs['r:id']) ?? '').replace(/^\//, '');
    const sheet = parseXml(text(target.startsWith('xl/') ? target : `xl/${target}`));
    const cells = new Map<string, string>();
    for (const row of childrenNamed(child(sheet, 'sheetData'), 'row')) {
      for (const c of childrenNamed(row, 'c')) {
        const v = child(c, 'v')?.text;
        const value = c.attrs['t'] === 's' ? shared[Number(v)] : c.attrs['t'] === 'inlineStr' ? allText(child(c, 'is')!) : v;
        if (value !== undefined && value.trim() !== '' && c.attrs['r']) cells.set(c.attrs['r'], value.trim());
      }
    }
    return { name: s.attrs['name'] ?? '', cells };
  });
}

/** The text of every `<t>` under an element (rich text is split into runs). */
function allText(el: { name: string; text: string; children: { name: string; text: string; children: unknown[] }[] }): string {
  if (el.name === 't') return el.text;
  return el.children.map((c) => allText(c as typeof el)).join('');
}
