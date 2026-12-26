import { getCachedUrl } from "#utils/fetch-utils";

export function el<T extends keyof HTMLElementTagNameMap>(tag: T, style: string, ...children: (string | Node)[]) {
  const node = document.createElement(tag);
  node.className = style;
  node.append(...children);
  return node;
}

export function button(
  style: string,
  click: () => void | Promise<void>,
  ...children: (string | Node)[]
): HTMLButtonElement {
  const node = el("button", style, ...children);
  node.type = "button";
  node.onclick = click;
  return node;
}

export function backdrop(name: string): string {
  // A CSS variable may resolve relative to the bundled stylesheet in assets/.
  const url = new URL(getCachedUrl(`images/arenas/${name}_bg.png`), document.baseURI);
  return `url("${url.href}")`;
}
