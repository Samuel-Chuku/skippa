export type Child = Node | string | null | false;
export const keep = (kids: Child[]) => kids.filter((k): k is Node | string => !!k);
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Child[]) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...keep(kids));
  return n;
}
export const button = (text: string, kind: string, onclick: () => void, disabled = false) =>
  el('button', { type: 'button', className: `nes-btn ${disabled ? 'is-disabled' : kind}`, onclick, disabled }, text);
export const ckb = (n: number) => `${(n / 1e8).toFixed(2)} CKB`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const copyButton = (label: string, kind: string, text: () => string, failed: () => void) => {
  const b = button(label, kind, async () => {
    try { await navigator.clipboard.writeText(text()); b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 2000); } catch { failed(); }
  });
  return b;
};
