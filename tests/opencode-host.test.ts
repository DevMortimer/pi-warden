import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.js";
import plugin, { openCodeTarget, rulesDeadlineMs } from "../src/hosts/opencode.js";
import type { AfterEvent } from "../src/hosts/opencode.js";

type Completed = Extract<AfterEvent, { status: "completed" }>;

const patch = [
  "Index: notes.md", "===", "--- notes.md", "+++ notes.md",
  "@@ -1,2 +1,2 @@", " # Notes", "-First draft.", "+Edited text.",
  "@@ -12,2 +12,1 @@", " Last paragraph.", "-Extra line.", "",
].join("\n");

test("OpenCode edits use the applied hunks, including context and a deletion-only hunk", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "warden-oc-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "notes.md"), "# Notes\nEdited text.\n");
  const result = { metadata: { files: [{ file: "notes.md", patch }] } };
  assert.deepEqual(await openCodeTarget("edit", { path: "notes.md", oldString: "unmatched draft" }, result, project), {
    tool: "edit", path: "notes.md", edits: [
      { id: "edit_1", before: "# Notes\nFirst draft.", after: "# Notes\nEdited text.", newText: "Edited text." },
      { id: "edit_2", before: "Last paragraph.\nExtra line.", after: "Last paragraph.", newText: "" },
    ],
  });
  const elsewhere = { metadata: { files: [{ file: "other.md", patch }] } };
  assert.equal(await openCodeTarget("edit", { path: "notes.md" }, elsewhere, project), undefined);
  const outside = join(root, "shared-notes.md");
  await writeFile(outside, "# Shared notes");
  assert.equal(await openCodeTarget("edit", { path: outside }, result, project), undefined);
  assert.equal(await openCodeTarget("edit", { path: "notes.md" }, {}, project), undefined);
  assert.equal(await openCodeTarget("write", { path: "notes.md", content: "x".repeat(1024 * 1024 + 1) }, {}, project), undefined);
});

test("the OpenCode hook appends a project rule note to a completed tool result", async t => {
  const project = await mkdtemp(join(tmpdir(), "warden-oc-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const agent = await mkdtemp(join(tmpdir(), "warden-oc-agent-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  await mkdir(join(agent, "pi-warden"));
  await writeFile(join(agent, "pi-warden", "config.json"), JSON.stringify({
    rules: { sensitivePaths: { "docs/notes.md": "Review the examples before publishing." } },
  }));
  const directory = join(project, "docs");
  await mkdir(directory);
  await writeFile(join(directory, "notes.md"), "# Notes\n");
  let after!: (event: AfterEvent) => Promise<void>;
  await plugin.setup({ location: { project: { id: "test-project", directory: project } },
    session: { get: async () => ({ projectID: "test-project", location: { directory } }) },
    tool: { hook: async (name, fn) => {
    assert.equal(name, "execute.after");
    after = fn;
  } } });
  const original = {
    output: "Wrote notes.md",
    content: [{ type: "text", text: "Wrote notes.md" }, { type: "file", uri: "file:///notes.md", mime: "text/markdown" }],
    metadata: { preserved: true },
  };
  const event: Completed = { tool: "write", status: "completed", id: "call-1", sessionID: "session-1", messageID: "msg-1", input: { path: "notes.md", content: "# Notes\n" }, result: original };
  await after({ ...event, status: "error" });
  await after({ ...event, tool: "read" });
  assert.deepEqual(event.result, original);
  await after(event);
  assert.equal(event.result.output, original.output);
  assert.deepEqual(event.result.metadata, original.metadata);
  assert.equal(Array.isArray(event.result.content) && event.result.content[0], original.content[0]);
  assert.equal(Array.isArray(event.result.content) && event.result.content[1], original.content[1]);
  assert.match(JSON.stringify(event.result.content), /Review the examples before publishing/);
  const replay = { ...event, result: original };
  await after(replay);
  assert.equal(replay.result, original);
  const textResult = { ...event, sessionID: "session-2", result: { output: "Wrote notes.md", content: "Original text" } };
  await after(textResult);
  assert.match(textResult.result.content, /^Original text\n\npi-warden:/);
  const outputs = [{ saved: "notes.md", lines: 2 }, [1, 2], null, 0, false, undefined];
  for (const [index, output] of outputs.entries()) {
    const structured: Completed = { ...event, sessionID: `structured-${index}`, result: { output } };
    await after(structured);
    assert.equal(structured.result.output, output);
    assert.ok(typeof structured.result.content === "string");
    assert.ok(structured.result.content.startsWith(String(JSON.stringify(output)) + "\n\npi-warden:"));
  }
  const emptyBlocks: Completed = { ...event, sessionID: "empty-blocks", result: { output: "Original output", content: [] } };
  await after(emptyBlocks);
  assert.match(String(emptyBlocks.result.content), /^Original output\n\npi-warden:/);
  const emptyText = { ...event, sessionID: "empty-text", result: { output: "Original output", content: "" } };
  await after(emptyText);
  assert.match(emptyText.result.content, /^pi-warden:/);
  await writeFile(join(agent, "pi-warden", "config.json"), JSON.stringify({ rules: { enabled: false } }));
  const disabled = { ...event, sessionID: "session-3", result: original };
  await after(disabled);
  assert.equal(disabled.result, original);
});

test("the OpenCode hook skips remote workspaces, handles unserializable output fail-open, and scales deadline with config", async t => {
  const project = await mkdtemp(join(tmpdir(), "warden-oc-ws-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const agent = await mkdtemp(join(tmpdir(), "warden-oc-ws-agent-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  await mkdir(join(agent, "pi-warden"));
  await writeFile(join(agent, "pi-warden", "config.json"), JSON.stringify({
    rules: { sensitivePaths: { "notes.md": "Review notes." } },
  }));
  await writeFile(join(project, "notes.md"), "# Notes\n");

  let locationWorkspaceAfter!: (event: AfterEvent) => Promise<void>;
  let sessionGetCalls = 0;
  await plugin.setup({
    location: { workspaceID: "ws_remote", project: { id: "p1", directory: "/nonexistent/remote/project" } },
    session: { get: async () => { sessionGetCalls++; return { projectID: "p1", location: { directory: "/nonexistent/remote/project" } }; } },
    tool: { hook: async (_name, fn) => { locationWorkspaceAfter = fn; } },
  });
  const remoteLocationResult = { output: "Wrote notes.md" };
  const remoteLocationEvent: Completed = {
    tool: "write", status: "completed", id: "call-ws-1", sessionID: "sess-ws-1", messageID: "msg-ws-1",
    input: { path: "notes.md", content: "# Notes\n" }, result: remoteLocationResult,
  };
  await locationWorkspaceAfter(remoteLocationEvent);
  assert.equal(remoteLocationEvent.result, remoteLocationResult);
  assert.equal(sessionGetCalls, 0);

  let sessionWorkspaceAfter!: (event: AfterEvent) => Promise<void>;
  await plugin.setup({
    location: { project: { id: "p1", directory: project } },
    session: { get: async () => ({ projectID: "p1", location: { directory: "/nonexistent/remote/subdir", workspaceID: "ws_remote" } }) },
    tool: { hook: async (_name, fn) => { sessionWorkspaceAfter = fn; } },
  });
  const remoteSessionResult = { output: "Wrote notes.md" };
  const remoteSessionEvent: Completed = {
    tool: "write", status: "completed", id: "call-ws-2", sessionID: "sess-ws-2", messageID: "msg-ws-2",
    input: { path: "notes.md", content: "# Notes\n" }, result: remoteSessionResult,
  };
  await sessionWorkspaceAfter(remoteSessionEvent);
  assert.equal(remoteSessionEvent.result, remoteSessionResult);

  let localAfter!: (event: AfterEvent) => Promise<void>;
  await plugin.setup({
    location: { project: { id: "p1", directory: project } },
    session: { get: async () => ({ projectID: "p1", location: { directory: project } }) },
    tool: { hook: async (_name, fn) => { localAfter = fn; } },
  });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const circularEvent: Completed = {
    tool: "write", status: "completed", id: "call-circ", sessionID: "sess-circ", messageID: "msg-circ",
    input: { path: "notes.md", content: "# Notes\n" }, result: { output: circular },
  };
  await localAfter(circularEvent);
  assert.equal(circularEvent.result.output, circular);
  assert.match(String(circularEvent.result.content), /^\[object Object\]\n\npi-warden:/);

  const bigintEvent: Completed = {
    tool: "write", status: "completed", id: "call-big", sessionID: "sess-big", messageID: "msg-big",
    input: { path: "notes.md", content: "# Notes\n" }, result: { output: 42n },
  };
  await localAfter(bigintEvent);
  assert.equal(bigintEvent.result.output, 42n);
  assert.match(String(bigintEvent.result.content), /^42\n\npi-warden:/);

  const base = defaultConfig();
  assert.equal(rulesDeadlineMs({ ...base, timeoutMs: 5000 }), 8000);
  assert.equal(rulesDeadlineMs({ ...base, timeoutMs: 15000 }), 17000);
  assert.equal(rulesDeadlineMs({ ...base, timeoutMs: 120000 }), 60000);
});
