import { parse, parseFragment as fragment } from 'parse5';
import { adapter } from 'parse5-htmlparser2-tree-adapter';
import { selectAll, selectOne, is } from 'css-select';
import { appendChild, replaceElement } from 'domutils';
import { Text, type AnyNode, type ChildNode, type Document, type Element } from 'domhandler';

export { textContent, removeElement } from 'domutils';

/** Keep browser-style HTML repair for crawls and fragment semantics for answer text.
 * Every selector runs against the current tree, including edits made during cleanup. */
export function parseHtml(html: string) {
  return parse(html, { treeAdapter: adapter });
}

export function parseFragment(html: string) {
  return fragment(html, { treeAdapter: adapter });
}

export function elements(parent: Document | Element, selector: string, xmlMode = false) {
  return selectAll<AnyNode, Element>(selector, parent, { xmlMode, cacheResults: false });
}

export function firstElement(parent: Document | Element, selector: string) {
  return selectOne<AnyNode, Element>(selector, parent, { cacheResults: false });
}

export function matches(node: Element, selector: string) {
  return is<AnyNode, Element>(node, selector, { cacheResults: false });
}

export function attr(node: Element | null | undefined, name: string) {
  return node?.attribs[name];
}

export function replaceText(node: ChildNode, text: string) {
  replaceElement(node, new Text(text));
}

export function appendSpace(node: Element) {
  appendChild(node, new Text(' '));
}
