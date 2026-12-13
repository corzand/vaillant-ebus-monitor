/**
 * A small XML reader for the offers file of the Portale Offerte: elements and text only (attributes,
 * comments, processing instructions and the namespace prefixes are dropped). Enough for a data file
 * with a fixed layout, without a runtime dependency.
 */

export interface XmlElement {
  name: string;
  children: XmlElement[];
  /** Text directly inside the element, trimmed and with the entities decoded. */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, code: string) => {
    if (code.startsWith('#x')) return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith('#')) return String.fromCodePoint(Number(code.slice(1)));
    return ENTITIES[code] ?? whole;
  });
}

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)[^>]*?(\/?)>/g;

/** Parses one XML fragment with a single root element. */
export function parseXml(xml: string): XmlElement {
  const stack: { el: XmlElement; text: string[] }[] = [];
  let root: XmlElement | undefined;
  let last = 0;
  const addText = (s: string) => {
    const top = stack.at(-1);
    if (top) top.text.push(s);
  };
  for (const m of xml.matchAll(TOKEN)) {
    addText(decode(xml.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      addText(m[1]);
      continue;
    }
    const name = m[3];
    if (name === undefined) continue; // comment, declaration
    const local = name.includes(':') ? name.slice(name.indexOf(':') + 1) : name;
    if (m[2] === '/') {
      const open = stack.pop();
      if (!open || open.el.name !== local) throw new Error(`XML: unexpected </${local}>`);
      open.el.text = open.text.join('').trim();
      if (stack.length === 0) root = open.el;
      continue;
    }
    const el: XmlElement = { name: local, children: [], text: '' };
    stack.at(-1)?.el.children.push(el);
    if (m[4] === '/') {
      if (stack.length === 0) root = el;
    } else {
      stack.push({ el, text: [] });
    }
  }
  if (stack.length > 0 || !root) throw new Error(`XML: unclosed <${stack.at(-1)?.el.name ?? '?'}>`);
  return root;
}

/**
 * The elements named `name` of a large document, parsed one at a time: the file of the offers is about
 * 20 MB, and each offer is a few kB.
 */
export function* eachElement(xml: string, name: string): Generator<XmlElement> {
  const open = new RegExp(`<(?:[\\w.-]+:)?${name}[\\s>]`, 'g');
  const close = new RegExp(`</(?:[\\w.-]+:)?${name}>`, 'g');
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    close.lastIndex = m.index;
    const end = close.exec(xml);
    if (!end) throw new Error(`XML: unclosed <${name}>`);
    yield parseXml(xml.slice(m.index, end.index + end[0].length));
    open.lastIndex = end.index + end[0].length;
  }
}

/** First child called `name`, following a path `a/b/c`. */
export function child(el: XmlElement | undefined, path: string): XmlElement | undefined {
  let current = el;
  for (const part of path.split('/')) current = current?.children.find((c) => c.name === part);
  return current;
}

/** Every child called `name`. */
export const childrenNamed = (el: XmlElement | undefined, name: string): XmlElement[] => el?.children.filter((c) => c.name === name) ?? [];

/** Text at a path, or undefined when the element is missing. */
export const textAt = (el: XmlElement | undefined, path: string): string | undefined => child(el, path)?.text;
