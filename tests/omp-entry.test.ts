/**
 * omp 19 refuses an extension that imports `@earendil-works/pi-tui` at all, even if the code never runs. A child
 * process loads `extensions/omp.js` with that peer blocked and `@oh-my-pi/*` stubbed, then runs the factory. omp
 * aliases `@earendil-works/pi-coding-agent` to itself, so the stub stands in for that peer too.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

if (!existsSync(join(root, "dist", "extension-core.js"))) {
  execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json"], { cwd: root, stdio: "pipe", timeout: 60_000 });
}

const stub = [
  "export const getAgentDir = () => process.env.OMP_DIR;",
  "export const parseFrontmatter = () => ({ frontmatter: {}, body: \"\" });",
  "export const jsx = (kind, props) => ({ kind, props });",
  "export const onCleanup = () => {};",
  "export const signal = value => Object.assign(() => value, { set: next => { value = next; } });",
  "export const decodeKey = raw => (",
  "  raw === \"\\x1b[B\" ? { id: \"down\", kind: \"press\", raw } :",
  "  raw === \"\\r\" || raw === \"\\x1b[13u\" ? { id: \"enter\", kind: \"press\", raw } :",
  "  raw === \"\\x7f\" || raw === \"\\x1b[127u\" ? { id: \"backspace\", kind: \"press\", raw } :",
  "  undefined",
  ");",
  "export const wrap = text => [text];",
  "export const truncate = text => text;",
].join("\n");

const hooks = `
const stub = "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)});
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@oh-my-pi/") || specifier === "@earendil-works/pi-coding-agent") return { url: stub, shortCircuit: true };
  if (specifier.startsWith("@earendil-works/pi-tui")) throw new Error("omp rejects " + specifier);
  return next(specifier, context);
}
`;

const child = `
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(hooks)}));
// Dynamic: the resolve hooks must be registered before the entry links.
const { default: ompWarden } = await import("./extensions/omp.js");
const handlers = new Map();
const commands = new Map();
ompWarden({
  pi: { getActiveSkills: () => [] },
  on: (event, fn) => handlers.set(event, fn),
  registerTool() {},
  registerCommand(name, spec) { commands.set(name, spec); },
  registerShortcut() {},
});
if (!handlers.has("session_start")) throw new Error("no session_start handler");

let canvas;
let closed = false;
const theme = { fg: (_c, t) => t, bold: t => t };
const ui = {
  notify() {},
  setWidget() {},
  custom(factory) {
    return new Promise(resolve => {
      canvas = factory({ size: () => ({ rows: 20, cols: 160 }) }, theme, {}, result => {
        closed = true;
        resolve(result);
      });
    });
  },
};
const ctx = {
  cwd: process.cwd(),
  hasUI: true,
  ui,
  isProjectTrusted: () => true,
  sessionManager: { getSessionId: () => "omp-test", getBranch: () => [] },
};
await handlers.get("session_start")({}, ctx);
await commands.get("warden").handler("config", ctx);
if (canvas?.kind !== "canvas") throw new Error("expected canvas overlay");

const rows0 = canvas.props.paint(160);
for (let tick = 0; tick < 6; tick++) canvas.props.onMouse({ button: "wheel-down", action: "press" });
const rowsScrolled = canvas.props.paint(160).join("\\n");
if (!rowsScrolled.includes("· 18 above")) throw new Error("wheel scroll reset on repaint: " + rowsScrolled);

const selected = rows0.findIndex(row => row.includes("> "));
const target = rows0.findIndex(row => /timeoutMs\\s+\\d+/.test(row));
for (let row = selected; row < target; row++) canvas.props.onKey({ id: "down", kind: "press", raw: "\\x1b[B" });
canvas.props.onKey({ id: "enter", kind: "press", raw: "\\x1b[13u" });
for (let i = 0; i < 6; i++) canvas.props.onKey({ id: "backspace", kind: "press", raw: "\\x1b[127u" });
canvas.props.onKey({ id: "9", text: "9", kind: "press", raw: "\\x1b[57408u" });
canvas.props.onKey({ id: "0", text: "0", kind: "press", raw: "\\x1b[48u" });
canvas.props.onKey({ id: "0", text: "0", kind: "release", raw: "\\x1b[48;1:3u" });
canvas.props.onKey({ id: "0", text: "0", kind: "press", raw: "\\x1b[48u" });
canvas.props.onKey({ id: "enter", kind: "press", raw: "\\x1b[13u" });
const rowsEdited = canvas.props.paint(160).join("\\n");
if (!/> timeoutMs +900 \\*/.test(rowsEdited) || !rowsEdited.includes("1 unsaved")) throw new Error("Edited timeout not shown as staged: " + rowsEdited);
canvas.props.onKey({ id: "q", text: "q", kind: "press", raw: "\\x1b[113u" });
if (!closed) throw new Error("Kitty 'q' did not close overlay");
console.log("OMP_ENTRY_OK");
`;

test("extensions/omp.js loads and registers without @earendil-works/pi-tui", async () => {
  const temp = mkdtempSync(join(tmpdir(), "pi-warden-omp-entry-"));
  try {
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e", child], {
      cwd: root,
      env: { ...process.env, OMP_DIR: temp, PI_CODING_AGENT_DIR: temp, PI_WARDEN_DB: join(temp, "holds.db") },
      encoding: "utf8",
    });
    assert.match(stdout, /OMP_ENTRY_OK/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
