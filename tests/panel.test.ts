import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigPanel, TracePanel, WARDEN_S1_CREDIT, openTracePanel, type PanelUi } from "../src/panel.js";
import { defaultConfig } from "../src/config.js";
import { Trace } from "../src/trace.js";

const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };

/** A ui.custom that builds the component at once and hands the given overlay handle to onHandle. */
function panelUi(handle: Record<string, unknown>) {
  let component: { handleInput?(data: string): void } | undefined;
  const ui: PanelUi = {
    custom<T>(factory: Parameters<PanelUi["custom"]>[0], options?: Record<string, unknown>): Promise<T> {
      return new Promise<T>(resolve => {
        component = factory({ requestRender() {} }, theme, undefined, resolve as (result: unknown) => void);
        (options?.onHandle as ((handle: unknown) => void) | undefined)?.(handle);
      });
    },
  };
  return { ui, press: (data: string) => component?.handleInput?.(data) };
}

test("panel: escape releases focus and keeps the panel open when the overlay handle can unfocus", async () => {
  let unfocused = 0;
  const { ui, press } = panelUi({ unfocus: () => { unfocused++; } });
  const panel = openTracePanel(ui, new Trace());
  let closed = false;
  void panel.closed.then(() => { closed = true; });
  press("\x1b");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(unfocused, 1);
  assert.equal(closed, false);
});

test("panel: escape closes the panel when the overlay handle has no unfocus", async () => {
  const { ui, press } = panelUi({ hide() {}, setHidden() {}, isHidden: () => false });
  const panel = openTracePanel(ui, new Trace());
  assert.doesNotThrow(() => press("\x1b"));
  await panel.closed;
});

test("config panel: renders muted maker credit footer when viewport >= 6 and omits it when viewport < 6", () => {
  const taggedTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>`, bold: (text: string) => text };
  const panel = new ConfigPanel(defaultConfig(), taggedTheme, { close() {}, unfocus() {} }, () => {}, undefined, {});

  panel.setViewport(20);
  const lines20 = panel.render(160);
  assert.equal(lines20.length, 20);
  assert.ok(lines20.at(-1)!.includes(`<dim>${WARDEN_S1_CREDIT}</dim>`), "default viewport renders dim maker credit footer");

  panel.setViewport(6);
  const lines6 = panel.render(160);
  assert.equal(lines6.length, 6);
  assert.ok(lines6.at(-1)!.includes(`<dim>${WARDEN_S1_CREDIT}</dim>`), "viewport=6 still renders dim maker credit footer");

  panel.setViewport(5);
  const lines5 = panel.render(160);
  assert.equal(lines5.length, 5);
  assert.equal(lines5.join("\n").includes(WARDEN_S1_CREDIT), false, "viewport=5 omits maker credit footer");
  assert.equal(lines5.join("\n").includes("@devmortimer"), false);
});

test("trace panel: never renders maker credit", () => {
  const panel = new TracePanel(new Trace(), theme, { close() {}, unfocus() {} }, () => {});
  panel.setViewport(20);
  const rendered = panel.render(160).join("\n");
  assert.equal(rendered.includes(WARDEN_S1_CREDIT), false);
  assert.equal(rendered.includes("@devmortimer"), false);
});

test("config panel: bracketed paste edits text without control characters", () => {
  const panel = new ConfigPanel(defaultConfig(), theme, { close() {}, unfocus() {} }, () => {}, undefined, {});
  assert.ok(panel.handleInput);
  panel.setViewport(200);
  const rows = panel.render(160);
  const selected = rows.findIndex(row => row.includes("> "));
  const target = rows.findIndex(row => /timeoutMs\s+\d+/.test(row));
  assert.ok(target >= selected && selected >= 0);
  for (let row = selected; row < target; row++) panel.handleInput("\x1b[B");
  panel.handleInput("\r");
  for (let digit = 0; digit < String(defaultConfig().timeoutMs).length; digit++) panel.handleInput("\x7f");
  panel.handleInput("\x1b[200~7\t5\n0\x000\x7f\x1b[201~");
  panel.handleInput("\r");
  assert.match(panel.render(160).join("\n"), /> timeoutMs +7500 \*/);
});

test("config panel: unchanged setViewport preserves mouse-wheel scroll past cursor until resized", () => {
  const panel = new ConfigPanel(defaultConfig(), theme, { close() {}, unfocus() {} }, () => {}, undefined, {});
  assert.ok(panel.handleMouse);
  panel.setViewport(16);
  const initial = panel.render(80).join("\n");
  assert.match(initial, /more below/);
  assert.doesNotMatch(initial, /above/);

  for (let tick = 0; tick < 6; tick++) {
    panel.handleMouse({
      type: "wheel",
      button: "none",
      wheelDelta: 1,
      x: 0,
      y: 0,
      screenX: 0,
      screenY: 0,
      width: 80,
      height: 16,
      shift: false,
      alt: false,
      ctrl: false,
    });
  }
  panel.setViewport(16);
  const scrolled = panel.render(80).join("\n");
  assert.match(scrolled, /· 18 above/);

  panel.setViewport(14);
  const resized = panel.render(80).join("\n");
  assert.doesNotMatch(resized, /above/);
});

test("config panel: aligns values, highlights selected key, shows unsaved badge, and renders safely below width 30", () => {
  const taggedTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>`, bold: (text: string) => text };
  const panel = new ConfigPanel(defaultConfig(), taggedTheme, { close() {}, unfocus() {} }, () => {}, undefined, {});
  panel.setViewport(12);

  for (const width of [10, 15, 20, 29]) {
    const rendered = panel.render(width);
    assert.equal(rendered.length, 12, `width ${width} renders exact viewport rows`);
  }

  const plainPanel = new ConfigPanel(defaultConfig(), theme, { close() {}, unfocus() {} }, () => {}, undefined, {});
  plainPanel.setViewport(12);
  const wide = plainPanel.render(80);
  assert.match(wide[0]!, /pi-warden config · browsing/);
  const enabledLine = wide.find(row => row.includes("> enabled"))!;
  const autoDownloadLine = wide.find(row => row.includes("autoDownload"))!;
  assert.equal(enabledLine.indexOf("●"), autoDownloadLine.indexOf("○"), "top-level and nested values align to the same column");

  const tagged = panel.render(80);
  assert.match(tagged[0]!, /<muted> · browsing<\/muted>/);
  assert.ok(tagged.some(row => row.includes("> <accent>enabled")), "selected key uses accent highlight");
  assert.ok(tagged.some(row => row.includes("  <muted>typesafe")), "unselected key uses muted style");

  assert.ok(panel.handleInput);
  panel.handleInput("\r");
  const staged = panel.render(80);
  assert.ok(staged[0]!.includes("<warning> · 1 unsaved</warning>"), "staged edit shows warning badge in title");
});

test("config panel: typing 'q' edits an active text draft instead of closing, while 'q' outside a text draft still closes", () => {
  let closed = 0;
  const panel = new ConfigPanel(defaultConfig(), theme, { close() { closed++; }, unfocus() {} }, () => {}, undefined, {});
  assert.ok(panel.handleInput);
  panel.setViewport(200);
  const rows = panel.render(160);
  const selected = rows.findIndex(row => row.includes("> "));
  const shortcutRow = rows.findIndex(row => /shortcut\s+ctrl\+shift\+w/.test(row));
  assert.ok(shortcutRow >= selected && selected >= 0);
  for (let row = selected; row < shortcutRow; row++) panel.handleInput("\x1b[B");

  panel.handleInput("\r");
  for (let i = 0; i < "ctrl+shift+w".length; i++) panel.handleInput("\x7f");
  for (const ch of "ctrl+q") panel.handleInput(ch);
  assert.equal(closed, 0, "typing 'q' in a text draft must not close the panel");
  panel.handleInput("\r");
  assert.match(panel.render(160).join("\n"), /> shortcut +ctrl\+q \*/);

  // Ctrl+C still closes even during an active text draft.
  panel.handleInput("\r");
  panel.handleInput("\x03");
  assert.equal(closed, 1, "Ctrl+C closes during a text draft");

  // Pressing 'q' while browsing (not in a text draft) still closes the panel.
  const panel2 = new ConfigPanel(defaultConfig(), theme, { close() { closed++; }, unfocus() {} }, () => {}, undefined, {});
  panel2.handleInput?.("q");
  assert.equal(closed, 2, "'q' while browsing closes the panel");
});
