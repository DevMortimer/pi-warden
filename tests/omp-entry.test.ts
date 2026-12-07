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
  "export const decodeKey = () => undefined;",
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
const events = [];
ompWarden({
  pi: { getActiveSkills: () => [] },
  on: event => events.push(event),
  registerTool() {}, registerCommand() {}, registerShortcut() {},
});
if (!events.includes("session_start")) throw new Error("no session_start handler");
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
