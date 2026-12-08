import { getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { jsx, onCleanup, signal } from "@oh-my-pi/pi-tui";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import { truncate as truncateToWidth, wrap as wrapTextWithAnsi } from "@oh-my-pi/pi-tui/text/width";
import { ensureApiKey } from "pi-typesafe/login";
import wardenExtension from "../dist/extension-core.js";
import { createPanels } from "../dist/panel-core.js";
import { statusWidget } from "../dist/widget-render-core.js";

const keys = { escape: "escape", up: "up", down: "down", left: "left", right: "right", pageUp: "pageUp", pageDown: "pageDown", home: "home", end: "end", return: "enter", backspace: "backspace", ctrl: key => `ctrl+${key}` };
const panels = createPanels({
  Key: keys,
  matchesKey: (raw, key) => {
    const event = decodeKey(raw, { kitty: true, backspaceIsCtrl: false });
    return event?.kind !== "release" && event?.id === key;
  },
  truncateToWidth,
  wrapTextWithAnsi,
});

function panelUi(ui) {
  return {
    custom(factory, options) {
      return ui.custom((host, theme, bindings, done) => {
        const revision = signal(0);
        const redraw = () => revision.set(revision() + 1);
        const panel = factory({ requestRender: redraw, terminal: { rows: host.size().rows } }, theme, bindings, done);
        panel.focused = true;
        onCleanup(() => panel.dispose?.());
        return jsx("canvas", {
          paint: width => { revision(); panel.setViewport(host.size().rows - 4); return panel.render(width); },
          onKey: event => { if (event.kind !== "release") { panel.handleInput(event.text || event.raw); redraw(); } return true; },
          onPaste: event => { panel.handleInput(`\x1b[200~${event.text}\x1b[201~`); redraw(); return true; },
          onMouse: event => {
            const wheel = event.button === "wheel-up" ? -1 : event.button === "wheel-down" ? 1 : 0;
            const result = panel.handleMouse({ type: wheel ? "wheel" : event.action, button: wheel ? "none" : event.button, wheelDelta: wheel });
            if (result?.render) redraw();
            return result?.handled ?? false;
          },
        });
      }, { overlay: true, mouse: "click", onHandle: handle => options?.onHandle?.(handle) });
    },
  };
}

export default function ompWarden(host) {
  wardenExtension(host, {
    dirs: { agentDir: getAgentDir(), configDirName: ".omp" },
    tui: {
      wrapTextWithAnsi,
      MouseRegion: class {
        constructor(body, onMouse) {
          return jsx("canvas", {
            paint: width => body.render(width),
            onMouse: event => event.action === "release" && event.button === "left" ? onMouse({ type: "click", button: "left" })?.handled ?? false : false,
          });
        }
      },
      Text: class {
        constructor(text) { this.text = text; }
        render(width) { return wrapTextWithAnsi(this.text, width); }
        invalidate() {}
      },
    },
    panels: {
      openTracePanel: (ui, trace, options) => panels.openTracePanel(panelUi(ui), trace, options),
      openConfigPanel: (ui, config, options) => panels.openConfigPanel(panelUi(ui), config, options),
    },
    statusWidget: (entries, theme) => statusWidget(entries, theme, wrapTextWithAnsi),
    ensureApiKey: (ctx, options) => ensureApiKey(ctx, {
      ...options,
      prompt: label => ctx.ui.input(`${label} API key`, "Paste your API key", { secret: true }),
    }),
  });
}
