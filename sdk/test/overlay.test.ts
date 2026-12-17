import assert from 'node:assert/strict';
import { test } from 'node:test';
import { before } from '../src/overlay.ts';

// Just enough of a page to check the order of clicks.
function page() {
  class El extends EventTarget {
    closest(s: string) { return s === '#next' ? this : null; }
    click() { const e = new Event('click', { cancelable: true }); Object.defineProperty(e, 'target', { value: this }); if (win.dispatchEvent(e)) moved++; }
  }
  let moved = 0;
  const win = new EventTarget(), button = new El();
  Object.assign(globalThis, { Element: El, document: { querySelector: (s: string) => (s === '#next' ? button : null) }, addEventListener: win.addEventListener.bind(win) });
  return { button, moved: () => moved };
}

test('before: the game moves on only after the gate, once, even when the player clicks again', async () => {
  const p = page(), asked: number[] = [];
  let finish = () => {};
  before('#next', (n) => { asked.push(n); return new Promise<void>((r) => { finish = r; }); });
  p.button.click(); p.button.click();
  assert.deepEqual([asked, p.moved()], [[1], 0]);
  finish(); await new Promise((r) => setTimeout(r));
  assert.equal(p.moved(), 1);
  p.button.click();
  assert.deepEqual(asked, [1, 2]);
});

test('before: says so when the button is missing', () => {
  page();
  assert.throws(() => before('#nope', async () => {}), /no #nope/);
});
