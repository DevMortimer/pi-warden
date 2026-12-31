import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertWallClockBound, hostLoad, timingAssertionAllowed } from "./load-bound.js";

const SRC_ROOT = fileURLToPath(new URL("../src", import.meta.url));
const DIST_ROOT = fileURLToPath(new URL("../dist", import.meta.url));
const SRC_CLI = join(SRC_ROOT, "cli.ts");
const DIST_CLI = join(DIST_ROOT, "cli.js");
const TSX = import.meta.resolve("tsx");

/**
 * Run compiled `dist/cli.js` when every `src/*.ts` build output is present and up to date, avoiding nested `tsx`
 * startup across CLI and forked engine processes; fall back to `src/cli.ts` before a build or after edits.
 */
function hasFreshDistCli(srcRoot: string, distRoot: string): boolean {
  if (!existsSync(join(distRoot, "cli.js"))) return false;
  const walk = (dir: string, relPrefix: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const srcPath = join(dir, entry.name);
      const rel = relPrefix ? join(relPrefix, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (!walk(srcPath, rel)) return false;
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
      const distPath = join(distRoot, `${rel.slice(0, -3)}.js`);
      try {
        if (statSync(srcPath).mtimeMs > statSync(distPath).mtimeMs) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    }
    return true;
  };
  return walk(srcRoot, "");
}

const USE_COMPILED_CLI = hasFreshDistCli(SRC_ROOT, DIST_ROOT);
const CLI = USE_COMPILED_CLI ? DIST_CLI : SRC_CLI;
/** Give non-deadline CLI tests startup headroom under CPU contention without raising the 8000ms production default. */
const TEST_HOOK_DEADLINE_MS = "20000";
/** Opt explicit deadline tests back into the unmodified 8000ms production default. */
const REAL_DEADLINE: NodeJS.ProcessEnv = { PI_WARDEN_TEST_HOOK_DEADLINE_MS: undefined };

async function fixture(): Promise<{ root: string; project: string; agent: string; settings: string }> {
  // macOS hands out /var, a symlink to /private/var; the CLI reports the resolved cwd, so the fixture must too.
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-warden-claude-")));
  const project = join(root, "project");
  const agent = join(root, "agent");
  await mkdir(join(project, ".claude"), { recursive: true });
  return { root, project, agent, settings: join(project, ".claude", "settings.json") };
}

async function receiptPath(fx: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  const directory = join(fx.agent, "pi-warden", "hosts", "claude");
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  return join(directory, files[0]!);
}

async function cli(fx: Awaited<ReturnType<typeof fixture>>, args: string[], input = "{}", env: NodeJS.ProcessEnv = {}, entry = CLI): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const preload = new URL("./fixtures/claude-transport.ts", import.meta.url).href;
    const useTsx = !USE_COMPILED_CLI || entry.endsWith(".ts");
    const loader = useTsx ? ["--import", TSX] : [];
    const transport = env.CLAUDE_TEST_REAL_FETCH === "1" ? [] : ["--import", preload];
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PI_CODING_AGENT_DIR: fx.agent,
      PI_WARDEN_TEST_HOOK_DEADLINE_MS: TEST_HOOK_DEADLINE_MS,
      ...env,
    };
    if (childEnv.PI_WARDEN_TEST_HOOK_DEADLINE_MS === undefined) delete childEnv.PI_WARDEN_TEST_HOOK_DEADLINE_MS;
    const deadlineOverride = Number(childEnv.PI_WARDEN_TEST_HOOK_DEADLINE_MS);
    const killMs = Number.isFinite(deadlineOverride) && deadlineOverride > 8000 && deadlineOverride <= 30_000 ? deadlineOverride + 7_000 : 15_000;
    const child = spawn(process.execPath, [...loader, ...transport, entry, ...args], {
      cwd: fx.project, env: childEnv, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, killMs);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.once("error", reject);
    child.stdin.on("error", () => undefined);
    child.once("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    if (env.CLAUDE_TEST_KEEP_STDIN === "1") child.stdin.write(input);
    else child.stdin.end(input);
  });
}

test("init claude --project installs rules hooks and keeps unrelated settings", async () => {
  const fx = await fixture();
  try {
    const userHook = { matcher: "Write", hooks: [{ type: "command", command: "echo user-hook" }] };
    await writeFile(fx.settings, JSON.stringify({ permissions: { allow: ["Read"] }, hooks: { PostToolUse: [userHook] } }));
    const result = await cli(fx, ["init", "claude", "--project"]);
    assert.equal(result.code, 0, result.stderr);
    const settings = JSON.parse(await readFile(fx.settings, "utf8"));
    assert.deepEqual(settings.permissions, { allow: ["Read"] });
    assert.deepEqual(settings.hooks.PostToolUse[0], userHook);
    assert.ok(settings.hooks.PostToolUse.some((group: { hooks: Array<{ command: string }> }) => group.hooks.some(hook => hook.command === "pi-warden hook claude PostToolUse")));
    assert.ok(settings.hooks.PreToolUse.some((group: { matcher: string }) => group.matcher === "Edit"));
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("the CLI runs through an npm-style bin symlink", async () => {
  const fx = await fixture();
  try {
    const linked = join(fx.root, "pi-warden");
    await symlink(CLI, linked);
    const result = await cli(fx, ["init", "claude", "--project"], "{}", {}, linked);
    assert.equal(result.code, 0, result.stderr);
    const settings = JSON.parse(await readFile(fx.settings, "utf8"));
    assert.ok(settings.hooks.PostToolUse.some((group: { hooks: Array<{ command: string }> }) => group.hooks.some(hook => hook.command === "pi-warden hook claude PostToolUse")));
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("symlinked Claude settings are refused with their path and reason without changing the link or target", { skip: process.platform === "win32" }, async () => {
  for (const project of [false, true]) {
    for (const command of ["init", "uninstall"]) {
      for (const dangling of [false, true]) {
        const fx = await fixture();
        try {
          await mkdir(join(fx.root, ".claude"));
          const settings = project ? fx.settings : join(fx.root, ".claude", "settings.json");
          const args = [command, "claude", ...(project ? ["--project"] : [])];
          const env = { HOME: fx.root };
          await writeFile(settings, JSON.stringify({ permissions: { allow: ["Read"] }, private: "PRIVATE_SETTINGS_VALUE" }));
          if (command === "uninstall") assert.equal((await cli(fx, ["init", ...args.slice(1)], "{}", env)).code, 0);
          const receipt = command === "uninstall" ? await receiptPath(fx) : undefined;
          const priorReceipt = receipt ? await readFile(receipt, "utf8") : undefined;
          const text = await readFile(settings, "utf8");
          const target = join(fx.root, "dotfiles-settings.json");
          if (!dangling) await writeFile(target, text);
          await rm(settings);
          await symlink(target, settings);
          const result = await cli(fx, args, "{}", env);
          assert.notEqual(result.code, 0);
          assert.equal(result.stdout, "");
          assert.equal(await readlink(settings), target);
          if (dangling) await assert.rejects(readFile(target, "utf8"), { code: "ENOENT" });
          else assert.equal(await readFile(target, "utf8"), text);
          if (receipt) assert.equal(await readFile(receipt, "utf8"), priorReceipt);
          else await assert.rejects(readdir(join(fx.agent, "pi-warden", "hosts", "claude")), { code: "ENOENT" });
          assert.match(result.stderr, /symbolic link/i);
          assert.ok(result.stderr.includes(JSON.stringify(settings)));
          assert.doesNotMatch(result.stderr, /PRIVATE_SETTINGS_VALUE/);
        } finally { await rm(fx.root, { recursive: true, force: true }); }
      }
    }
  }
});

test("invalid installation receipts are diagnosed by their path without echoing their contents", async () => {
  for (const corrupt of ["PRIVATE_RECEIPT_JSON", '{"version":2,"private":"PRIVATE_RECEIPT_JSON"}']) {
    for (const command of ["init", "uninstall"]) {
      const fx = await fixture();
      try {
        assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
        const receipt = await receiptPath(fx);
        const settings = await readFile(fx.settings, "utf8");
        await writeFile(receipt, corrupt);
        const result = await cli(fx, [command, "claude", "--project"]);
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /invalid.*installation receipt/i);
        assert.ok(result.stderr.includes(JSON.stringify(receipt)));
        assert.doesNotMatch(result.stderr, /PRIVATE_RECEIPT/);
        assert.equal(await readFile(receipt, "utf8"), corrupt);
        assert.equal(await readFile(fx.settings, "utf8"), settings);
      } finally { await rm(fx.root, { recursive: true, force: true }); }
    }
  }
});

test("invalid settings groups are rejected before a pending receipt can change", async () => {
  for (const command of ["init", "uninstall"]) {
    const fx = await fixture();
    try {
      assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
      const receipt = await receiptPath(fx);
      const settings = JSON.stringify({ hooks: { PostToolUse: "PRIVATE_INVALID_HOOKS" } });
      const pending = { before: "unmatched-before", after: createHash("sha256").update(JSON.stringify([settings])).digest("hex"), added: [] };
      const prior = JSON.stringify({ ...JSON.parse(await readFile(receipt, "utf8")), pending });
      await writeFile(fx.settings, settings);
      await writeFile(receipt, prior);
      const result = await cli(fx, [command, "claude", "--project"]);
      assert.notEqual(result.code, 0);
      assert.equal(await readFile(fx.settings, "utf8"), settings);
      assert.equal(await readFile(receipt, "utf8"), prior);
      assert.match(result.stderr, /invalid.*settings hooks/i);
      assert.ok(result.stderr.includes(JSON.stringify(fx.settings)));
      assert.doesNotMatch(result.stderr, /PRIVATE_INVALID_HOOKS/);
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

async function judgeProject(fx: Awaited<ReturnType<typeof fixture>>, overrides: Record<string, unknown> = {}): Promise<NodeJS.ProcessEnv> {
  await mkdir(join(fx.agent, "pi-warden"), { recursive: true });
  await writeFile(join(fx.agent, "pi-warden", "config.json"), JSON.stringify({
    typesafeBackend: { label: "offline fixture", host: "https://judge.example", keyEnv: "CLAUDE_TEST_JUDGE_KEY", defaultModel: "jev-test" },
    ...overrides,
  }));
  await writeFile(join(fx.project, "pi-warden.md"), "# No BAD marker\nNever introduce the BAD marker.\n");
  return { PI_WARDEN_ENABLED: "1", CLAUDE_TEST_JUDGE_KEY: "fixture-not-a-real-key", CLAUDE_TEST_CAPTURE: join(fx.root, "requests.jsonl") };
}

function payload(fx: Awaited<ReturnType<typeof fixture>>, tool: string, input: Record<string, unknown>, id = "tool-1", event = "PostToolUse"): string {
  return JSON.stringify({ session_id: "session-1", tool_use_id: id, cwd: fx.project, hook_event_name: event, tool_name: tool, tool_input: input });
}

test("a real Claude Write hook returns a rules steer in PostToolUse JSON and exits zero", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    await writeFile(file, "const BAD = 1;\n");
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "const BAD = 1;\n" }), env);
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout || "{}");
    assert.equal(output.hookSpecificOutput?.hookEventName, "PostToolUse");
    assert.match(output.hookSpecificOutput.additionalContext, /No BAD marker/);
    assert.equal(output.continue, undefined);
    assert.equal(output.decision, undefined);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("a Claude Write hook reads a split HTTP response through the real judge transport", async () => {
  const fx = await fixture();
  const seen: { requests: number; url?: string; body?: { state: { content: string } } } = { requests: 0 };
  let finish: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((request, response) => {
    seen.requests += 1;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seen.url = request.url ?? "";
      seen.body = body;
      const answers = Object.fromEntries(Object.entries(body.questions).map(([id, raw]) => {
        const question = raw as { criteria: Record<string, unknown> };
        return [id, { type: "choice", choice: "violation", confidence: 0.95, probabilities: Object.fromEntries(Object.keys(question.criteria).map(key => [key, key === "violation" ? 0.95 : 0.05 / (Object.keys(question.criteria).length - 1)])) }];
      }));
      const answer = JSON.stringify({ model: "jev-test", usage: { input_tokens: 1, output_tokens: 0 }, answers });
      const split = Math.floor(answer.length / 2);
      response.writeHead(200, { "content-type": "application/json" });
      response.write(answer.slice(0, split));
      finish = setTimeout(() => response.end(answer.slice(split)), 10);
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const env = await judgeProject(fx, { typesafeBackend: { label: "local judge", host: `http://127.0.0.1:${port}`, keyEnv: "CLAUDE_TEST_JUDGE_KEY", defaultModel: "jev-test" } });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "const BAD = 1;\n");
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "const BAD = 1;\n" }), { ...env, CLAUDE_TEST_REAL_FETCH: "1" });
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout || "{}");
    assert.equal(output.hookSpecificOutput?.hookEventName, "PostToolUse");
    assert.match(output.hookSpecificOutput.additionalContext, /No BAD marker/);
    assert.equal(output.continue, undefined);
    assert.equal(output.decision, undefined);
    assert.equal(seen.body?.state.content, "const BAD = 1;\n");
    assert.equal(seen.url, "/v1/systemone");
    assert.equal(seen.requests, 1);
  } finally {
    clearTimeout(finish);
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("a Claude Write hook fails open on a stalled HTTP body before the whole hook deadline", async () => {
  const fx = await fixture();
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.write("{");
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const env = await judgeProject(fx, { timeoutMs: 150, typesafeBackend: { label: "local stalled judge", host: `http://127.0.0.1:${port}`, keyEnv: "CLAUDE_TEST_JUDGE_KEY", defaultModel: "jev-test" } });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, ...REAL_DEADLINE, CLAUDE_TEST_REAL_FETCH: "1" });
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout || "{}");
    assert.match(output.hookSpecificOutput?.additionalContext ?? "", /rules judgment failed; this call continues/);
    assert.doesNotMatch(result.stderr, /hook deadline/);
    assert.equal(output.continue, undefined);
    assert.equal(output.decision, undefined);
    assert.equal(requests, 1, "the SDK timeout fails open without retrying the judgment");
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("Edit uses captured real context, keeps an existing JSDoc, and judges only its new violation", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await writeFile(join(fx.project, "pi-warden.md"), "# No BAD marker\nNever introduce the BAD marker.\n\n# Exported function documents its return\nEvery exported function needs a JSDoc @returns tag.\n");
    const file = join(fx.project, "a.ts");
    const before = "/** @returns a number */\nexport function value() {\n  return 1;\n}\n";
    const after = "/** @returns a number */\nexport function value() {\n  return BAD;\n}\n";
    const input = { file_path: file, old_string: "return 1;", new_string: "return BAD;", replace_all: false };
    await writeFile(file, before);
    assert.equal((await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", input, "edit-1", "PreToolUse"), env)).code, 0);
    await writeFile(file, after);
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", input, "edit-1"), env);
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout || "{}");
    assert.match(output.hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
    assert.doesNotMatch(output.hookSpecificOutput.additionalContext, /Exported function documents/);
    const sent = JSON.parse((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim());
    assert.equal(sent.state.edits[0].before, before.trimEnd());
    assert.equal(sent.state.edits[0].after, after.trimEnd());
    assert.equal(sent.state.content, undefined, "an Edit remains an Edit");
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("the hook exits zero within its own deadline even when stdin never ends", async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const start = Date.now();
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, ...REAL_DEADLINE, CLAUDE_TEST_KEEP_STDIN: "1" });
    const elapsed = Date.now() - start;
    assert.equal(result.code, 0, "the hook must finish itself rather than needing the test's SIGKILL");
    assert.match(result.stderr, /pi-warden/);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsed, 11_000, "the hook exits inside its own deadline", load);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("the whole hook deadline also stops a transport that ignores cancellation", async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { timeoutMs: 30 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const start = Date.now();
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, ...REAL_DEADLINE, CLAUDE_TEST_HANG: "ignore" });
    const elapsed = Date.now() - start;
    assert.equal(result.code, 0, "the test must not have to kill the hook");
    assert.match(result.stderr, /pi-warden/);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 1);
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsed, 11_000, "a transport that ignores cancellation still stops at the hook deadline", load);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test("sensitive path notes are local and shown once while excluded content never reaches the judge", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { rules: { exclude: ["a.ts"], sensitivePaths: { "a.ts": "Review data access." } } });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const first = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "sensitive-1"), env);
    assert.match(JSON.parse(first.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /Review data access/);
    const second = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "sensitive-2"), env);
    assert.equal(JSON.parse(second.stdout || "{}").hookSpecificOutput, undefined);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("the rules cap notice appears once without suppressing later new findings", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await writeFile(join(fx.project, "pi-warden.md"), Array.from({ length: 32 }, (_, i) => `# Rule ${i + 1}\nNever introduce BAD.\n`).join("\n"));
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const first = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "cap-1"), env);
    assert.match(JSON.parse(first.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /not judged.*31-question cap/);
    const second = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "cap-2"), env);
    const context = JSON.parse(second.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
    assert.match(context, /Rule 1/);
    assert.doesNotMatch(context, /not judged.*31-question cap/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("concurrent replay of the same Write produces one request and one feedback", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const event = payload(fx, "Write", { file_path: file, content: "BAD" });
    const results = await Promise.all(Array.from({ length: 4 }, () => cli(fx, ["hook", "claude", "PostToolUse"], event, env)));
    assert.ok(results.every(result => result.code === 0));
    assert.equal(results.filter(result => JSON.parse(result.stdout || "{}").hookSpecificOutput).length, 1);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 1);
    const next = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "another-write"), env);
    assert.match(JSON.parse(next.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("two processes racing at a barrier for the last session slot cannot exceed the request cap", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { maxRequests: 2 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    assert.equal((await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "OK" }, "warm"), env)).code, 0);
    const barrier = join(fx.root, "barrier");
    await mkdir(barrier);
    const results = await Promise.all(["race-a", "race-b"].map(id => cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, id), { ...env, CLAUDE_TEST_BARRIER: barrier })));
    assert.ok(results.every(result => result.code === 0));
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 2);
    assert.equal(results.filter(result => /No BAD marker/.test(result.stdout)).length, 1);
    assert.equal(results.filter(result => /budget/.test(result.stdout)).length, 1);
    await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "after-cap"), env);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 2);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("an unpersistable request claim sends nothing and a crashed claim is never refunded", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { maxRequests: 1 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const denied = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "denied"), { ...env, CLAUDE_TEST_DENY_CLAIM: "1" });
    assert.equal(denied.code, 0);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    const crashed = join(fx.root, "engine-crashed.txt");
    const killed = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "killed"), { ...env, CLAUDE_TEST_CRASH_CLAIM: "1", CLAUDE_TEST_CRASHED: crashed });
    assert.equal(killed.code, 0, "even engine death must fail open at the CLI boundary");
    assert.match(await readFile(crashed, "utf8"), /killed after claim/);
    const next = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "after-death"), env);
    assert.equal(next.code, 0);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("slow response bodies are cancelled and failed requests are not retried", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { timeoutMs: 40 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const cancelled = join(fx.root, "cancelled.txt");
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "slow-body"), { ...env, CLAUDE_TEST_HANG: "body", CLAUDE_TEST_CANCELLED: cancelled });
    assert.equal(result.code, 0);
    assert.match(await readFile(cancelled, "utf8"), /cancelled/);
    const failed = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "http-failure"), { ...env, CLAUDE_TEST_HTTP_FAIL: "1" });
    assert.equal(failed.code, 0);
    assert.doesNotMatch(failed.stdout + failed.stderr, /upstream body/);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 2, "one SDK attempt per call, no automatic retry");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("uninstall preserves pre-existing empty hook groups", async () => {
  const fx = await fixture();
  try {
    const empty = { matcher: "Other", hooks: [] };
    await writeFile(fx.settings, JSON.stringify({ hooks: { PreToolUse: [empty] } }));
    assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
    assert.equal((await cli(fx, ["uninstall", "claude", "--project"])).code, 0);
    assert.deepEqual(JSON.parse(await readFile(fx.settings, "utf8")).hooks.PreToolUse, [empty]);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a project symlink to an outside file is not judged against project rules", { skip: process.platform === "win32" }, async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const outside = join(fx.root, "outside.ts");
    const file = join(fx.project, "a.ts");
    await writeFile(outside, "BAD");
    await symlink(outside, file);
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), env);
    assert.equal(result.code, 0);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("global headless consent and active backend environment key are required independently", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { typesafe: true });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const noConsent = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "no-consent"), { ...env, PI_WARDEN_ENABLED: "" });
    assert.equal(noConsent.code, 0);
    assert.match(noConsent.stdout, /PI_WARDEN_ENABLED/);
    await mkdir(join(fx.agent, "pi-typesafe"));
    await writeFile(join(fx.agent, "pi-typesafe", "auth.json"), JSON.stringify({ keys: { CLAUDE_TEST_JUDGE_KEY: "fixture-stored-key-only" } }), { mode: 0o600 });
    const noKey = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "no-env-key"), { ...env, CLAUDE_TEST_JUDGE_KEY: "" });
    assert.equal(noKey.code, 0);
    assert.match(noKey.stdout, /backend key/);
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("project overrides do not grant trust or disable global rules", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await mkdir(join(fx.project, ".pi"));
    await writeFile(join(fx.project, ".pi", "pi-warden.json"), JSON.stringify({ enabled: false, rules: { enabled: false }, typesafeBackend: "refused-project" }));
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), env);
    assert.match(result.stdout, /No BAD marker/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("disabled rules and gitignored files send no request", async () => {
  for (const disabled of [true, false]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx, disabled ? { rules: { enabled: false } } : {});
      const file = join(fx.project, "a.ts");
      await writeFile(file, "BAD");
      if (!disabled) {
        execFileSync("git", ["init", "-q", fx.project], { stdio: "ignore" });
        await writeFile(join(fx.project, ".gitignore"), "a.ts\n");
      }
      const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), env);
      assert.equal(result.code, 0);
      await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("invalid settings JSON is preserved and invalid or oversized hook input is never echoed", async () => {
  const fx = await fixture();
  try {
    const broken = "PRIVATE_SETTINGS_JSON";
    await writeFile(fx.settings, broken);
    for (const command of ["init", "uninstall"]) {
      const result = await cli(fx, [command, "claude", "--project"]);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /invalid.*JSON/i);
      assert.ok(result.stderr.includes(JSON.stringify(fx.settings)));
      assert.doesNotMatch(result.stderr, /PRIVATE_SETTINGS/);
      assert.equal(await readFile(fx.settings, "utf8"), broken);
    }
    for (const input of ["{secret: sk-fixture-not-a-secret}", "x".repeat(1024 * 1024 + 1)]) {
      const result = await cli(fx, ["hook", "claude", "PostToolUse"], input);
      assert.equal(result.code, 0);
      assert.match(result.stderr, /skipped/);
      assert.doesNotMatch(result.stdout + result.stderr, /sk-fixture/);
    }
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("replace_all and deletion preserve real before and after state", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    const input = { file_path: file, old_string: "1", new_string: "BAD", replace_all: true };
    const before = "const first = 1;\nconst second = 1;\n";
    const after = "const first = BAD;\nconst second = BAD;\n";
    await writeFile(file, before);
    await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", input, "all", "PreToolUse"), env);
    await writeFile(file, after);
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", input, "all"), env);
    assert.match(result.stdout, /No BAD marker/);
    const request = JSON.parse((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim());
    assert.equal(request.state.edits.length, 2);
    assert.ok(request.state.edits.every((edit: { before: string; after: string }) => edit.before === before.trimEnd() && edit.after === after.trimEnd()));
    await writeFile(join(fx.project, "pi-warden.md"), "# Export documents its return\nEvery exported function needs a JSDoc @returns tag.\n");
    await writeFile(file, "/** @returns value */\nexport function value() { return 1; }\n");
    const deletion = { file_path: file, old_string: "/** @returns value */\n", new_string: "", replace_all: false };
    await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", deletion, "deletion", "PreToolUse"), env);
    await writeFile(file, "export function value() { return 1; }\n");
    const deleted = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", deletion, "deletion"), env);
    assert.match(deleted.stdout, /Export documents its return/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("missing Pre, changed inputs and concurrent file changes are skipped without invented context", async () => {
  for (const scenario of ["missing", "input", "file"]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx);
      const file = join(fx.project, "a.ts");
      const input = { file_path: file, old_string: "1", new_string: "BAD", replace_all: false };
      await writeFile(file, "const value = 1;\n");
      if (scenario !== "missing") await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", input, "mismatch", "PreToolUse"), env);
      await writeFile(file, scenario === "file" ? "const value = 2;\n" : "const value = BAD;\n");
      const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", scenario === "input" ? { ...input, replace_all: true } : input, "mismatch"), env);
      assert.equal(result.code, 0);
      assert.match(result.stderr, /skipped/);
      await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("installation recovers after settings or final receipt persistence fails", async () => {
  for (const failure of ["CLAUDE_TEST_SETTINGS_FAIL", "CLAUDE_TEST_RECEIPT_FAIL"]) {
    const fx = await fixture();
    try {
      await writeFile(fx.settings, JSON.stringify({ preserved: true }));
      const result = await cli(fx, ["init", "claude", "--project"], "{}", { [failure]: "1" });
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /permission denied/i);
      assert.ok(result.stderr.includes(JSON.stringify(failure === "CLAUDE_TEST_SETTINGS_FAIL" ? fx.settings : await receiptPath(fx))));
      assert.doesNotMatch(result.stderr, /Fixture (?:settings|receipt) failure/);
      assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
      assert.equal((await cli(fx, ["uninstall", "claude", "--project"])).code, 0);
      assert.deepEqual(JSON.parse(await readFile(fx.settings, "utf8")), { preserved: true });
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("an outside settings edit detected before replacement is preserved", async () => {
  const fx = await fixture();
  try {
    await writeFile(fx.settings, JSON.stringify({ preserved: true }));
    const result = await cli(fx, ["init", "claude", "--project"], "{}", { CLAUDE_TEST_SETTINGS_RACE: "1" });
    assert.notEqual(result.code, 0);
    assert.deepEqual(JSON.parse(await readFile(fx.settings, "utf8")), { preserved: true, outsideEdit: true });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("growing rule files and partial Edit captures send no request", async () => {
  for (const scenario of ["growing", "partial"]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx);
      const file = join(fx.project, "a.ts");
      await writeFile(file, "const value = 1;");
      let result;
      if (scenario === "growing") result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, CLAUDE_TEST_GROW_RULES: "1" });
      else {
        const input = { file_path: file, old_string: "1", new_string: "BAD", replace_all: false };
        await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", input, "partial", "PreToolUse"), { ...env, CLAUDE_TEST_PARTIAL_TARGET: "1" });
        await writeFile(file, "const value = BAD;");
        result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", input, "partial"), env);
      }
      assert.equal(result.code, 0);
      assert.match(result.stderr, /skipped/);
      await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("FIFO config and rules are rejected without blocking or sending a request", { skip: process.platform === "win32" }, async (t) => {
  for (const source of ["config", "rules"]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx);
      const path = source === "config" ? join(fx.agent, "pi-warden", "config.json") : join(fx.project, "pi-warden.md");
      await rm(path);
      execFileSync("mkfifo", [path]);
      const file = join(fx.project, "a.ts");
      await writeFile(file, "BAD");
      const start = Date.now();
      const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), env);
      const elapsed = Date.now() - start;
      assert.equal(result.code, 0);
      await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
      const load = hostLoad();
      const timing = timingAssertionAllowed(load);
      if (!timing.allowed) { t.skip(timing.reason); return; }
      assertWallClockBound(elapsed, 3000, `the ${source} FIFO read returns without blocking`, load);
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("a synchronous SDK auth-state FIFO cannot outlive the whole hook deadline", { skip: process.platform === "win32" }, async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const start = Date.now();
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, ...REAL_DEADLINE, CLAUDE_TEST_AUTH_FIFO: "1" });
    const elapsed = Date.now() - start;
    assert.equal(result.code, 0);
    assert.match(result.stderr, /deadline/);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 1);
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsed, 11_000, "the auth-state FIFO cannot outlive the hook deadline", load);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("backend question chunks each consume a session slot across fresh hooks", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { maxRequests: 1, typesafeBackend: { label: "offline chunks", host: "https://judge.example", keyEnv: "CLAUDE_TEST_JUDGE_KEY", defaultModel: "jev-test", limits: { maxQuestions: 1 } } });
    await writeFile(join(fx.project, "pi-warden.md"), "# First\nNever introduce BAD.\n\n# Second\nNever introduce BAD.\n");
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const first = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "chunks"), env);
    assert.equal(first.code, 0);
    assert.match(first.stdout, /budget/);
    const request = JSON.parse((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim());
    assert.equal(Object.keys(request.questions).length, 1);
    await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "fresh-hook"), env);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 1);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a stalled direct git ignore child is killed and reaped before the hook returns", { skip: process.platform === "win32" }, async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const bin = join(fx.root, "bin");
    const pid = join(fx.root, "git.pid");
    await mkdir(bin);
    // A shell fixture writes its pid before the 1500 ms git deadline, which a Node startup can outrun on a loaded host.
    await writeFile(join(bin, "git"), `#!/bin/sh\nprintf '%s' $$ > ${JSON.stringify(pid)}\nexec sleep 60\n`, { mode: 0o700 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const start = Date.now();
    const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), { ...env, PATH: `${bin}:${process.env.PATH}` });
    const elapsed = Date.now() - start;
    assert.equal(result.code, 0);
    const child = Number(await readFile(pid, "utf8"));
    assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
    await assert.rejects(readFile(env.CLAUDE_TEST_CAPTURE!, "utf8"), { code: "ENOENT" });
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsed, 5000, "the stalled git child is killed before the hook returns", load);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("actor or cwd changes and capture expiry do not reset session budget or replay receipts", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { maxRequests: 1 });
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const original = payload(fx, "Write", { file_path: file, content: "BAD" }, "original");
    await cli(fx, ["hook", "claude", "PostToolUse"], original, env);
    const edit = { file_path: file, old_string: "BAD", new_string: "OK", replace_all: false };
    await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", edit, "expired", "PreToolUse"), env);
    const future = { ...env, CLAUDE_TEST_CLOCK_OFFSET: "600001" };
    const replay = await cli(fx, ["hook", "claude", "PostToolUse"], original, future);
    assert.equal(JSON.parse(replay.stdout || "{}").hookSpecificOutput, undefined);
    const other = { ...fx, project: join(fx.root, "other-project") };
    await mkdir(other.project);
    await writeFile(join(other.project, "pi-warden.md"), "# No BAD marker\nNever introduce BAD.\n");
    await writeFile(join(other.project, "a.ts"), "BAD");
    const event = JSON.parse(payload(other, "Write", { file_path: join(other.project, "a.ts"), content: "BAD" }, "other-tool"));
    event.agent_id = "another-actor";
    const result = await cli(other, ["hook", "claude", "PostToolUse"], JSON.stringify(event), future);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /budget/);
    assert.equal((await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).trim().split("\n").length, 1);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("persisted Edit facts and judgment requests contain redacted samples only", async () => {
  const fx = await fixture();
  const contents = async (path: string): Promise<string> => {
    let result = "";
    for (const item of await readdir(path, { withFileTypes: true })) result += item.isDirectory() ? await contents(join(path, item.name)) : await readFile(join(path, item.name), "utf8");
    return result;
  };
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    const token = "sk-fixture1234567890SECRET";
    await writeFile(file, `const token = "${token}";\nconst value = 1;\n`);
    const input = { file_path: file, old_string: "value = 1", new_string: "value = 2", replace_all: false };
    await cli(fx, ["hook", "claude", "PreToolUse"], payload(fx, "Edit", input, "redacted", "PreToolUse"), env);
    const stored = await contents(join(fx.agent, "pi-warden", "state"));
    assert.ok(stored.includes("[redacted]"));
    assert.ok(!stored.includes(token));
    await writeFile(file, `const token = "${token}";\nconst value = 2;\n`);
    assert.equal((await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Edit", input, "redacted"), env)).code, 0);
    assert.ok(!(await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8")).includes(token));
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("uninstall removes only entries installed in this scope and keeps user edits", async () => {
  const fx = await fixture();
  try {
    const existing = { matcher: "Write|Edit", hooks: [{ type: "command", command: "pi-warden hook claude PostToolUse", timeout: 10 }] };
    await writeFile(fx.settings, JSON.stringify({ enabledPlugins: { sample: true }, hooks: { PostToolUse: [existing] } }));
    assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
    const installed = await readFile(fx.settings, "utf8");
    assert.equal((await cli(fx, ["init", "claude", "--project"])).code, 0);
    assert.equal(await readFile(fx.settings, "utf8"), installed, "repeat init is idempotent");
    const settings = JSON.parse(installed);
    settings.hooks.PreToolUse[0].hooks.push({ type: "command", command: "echo another-owner" });
    settings.hooks.PostToolUseFailure[0].hooks[0].timeout = 20;
    await writeFile(fx.settings, JSON.stringify(settings));
    const result = await cli(fx, ["uninstall", "claude", "--project"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /retained/);
    const remaining = JSON.parse(await readFile(fx.settings, "utf8"));
    assert.deepEqual(remaining.hooks.PostToolUse, [existing], "a pre-existing identical command is not ours");
    assert.deepEqual(remaining.hooks.PreToolUse[0].hooks, [{ type: "command", command: "echo another-owner" }]);
    assert.equal(remaining.hooks.PostToolUseFailure[0].hooks[0].timeout, 20, "a user-modified handler remains");
    assert.deepEqual(remaining.enabledPlugins, { sample: true });
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

function sessionPayload(fx: Awaited<ReturnType<typeof fixture>>, event: string, fields: Record<string, unknown>): string {
  return JSON.stringify({ session_id: "session-1", cwd: fx.project, hook_event_name: event, ...fields });
}

function bashPayload(fx: Awaited<ReturnType<typeof fixture>>, command: string, id: string, result: { stdout?: string; error?: string; background?: boolean; interrupted?: boolean }): string {
  const tool_input = { command, ...(result.background ? { run_in_background: true } : {}) };
  return result.error !== undefined
    ? sessionPayload(fx, "PostToolUseFailure", { tool_name: "Bash", tool_use_id: id, tool_input, error: result.error })
    : sessionPayload(fx, "PostToolUse", { tool_name: "Bash", tool_use_id: id, tool_input, tool_response: { stdout: result.stdout ?? "", stderr: "", interrupted: result.interrupted ?? false, isImage: false } });
}

/** One prompt and one successful Write: the session has a change and nothing has checked it yet. */
async function changedProject(fx: Awaited<ReturnType<typeof fixture>>, env: NodeJS.ProcessEnv, prompt = "Add the value module"): Promise<void> {
  await writeFile(join(fx.project, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  assert.equal((await cli(fx, ["hook", "claude", "UserPromptSubmit"], sessionPayload(fx, "UserPromptSubmit", { prompt }), env)).code, 0);
  const file = join(fx.project, "value.ts");
  await writeFile(file, "export const value = 1;\n");
  assert.equal((await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "export const value = 1;\n" }, "write-1"), env)).code, 0);
}

const stop = (fx: Awaited<ReturnType<typeof fixture>>, message: string): string => sessionPayload(fx, "Stop", { stop_hook_active: false, last_assistant_message: message });

/** The done-check requests sent so far, or those of the check that asks `question`; the fixture's Write also sends its rules request. */
async function requests(env: NodeJS.ProcessEnv, question = "claims_done"): Promise<Array<{ state: Record<string, unknown>; questions: Record<string, unknown> }>> {
  const text = await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8").catch(() => "");
  return text.trim() ? text.trim().split("\n").map(line => JSON.parse(line)).filter(request => question in request.questions) : [];
}

test("init claude adds the done-check hooks, and init on an older install adds only those", async () => {
  const fx = await fixture();
  try {
    const legacy = [
      { event: "PreToolUse", matcher: "Edit" },
      { event: "PostToolUse", matcher: "Write|Edit" },
      { event: "PostToolUseFailure", matcher: "Edit" },
    ].map(entry => ({ ...entry, hook: { type: "command", command: `pi-warden hook claude ${entry.event}`, timeout: 10 } }));
    const hooks = Object.fromEntries(legacy.map(entry => [entry.event, [{ matcher: entry.matcher, hooks: [entry.hook] }]]));
    await writeFile(fx.settings, JSON.stringify({ hooks }));
    const receipt = join(fx.agent, "pi-warden", "hosts", "claude", `${createHash("sha256").update(fx.settings).digest("hex")}.json`);
    await mkdir(join(fx.agent, "pi-warden", "hosts", "claude"), { recursive: true });
    await writeFile(receipt, JSON.stringify({ version: 1, settings: createHash("sha256").update(fx.settings).digest("hex"), owned: legacy }));
    const result = await cli(fx, ["init", "claude", "--project"]);
    assert.equal(result.code, 0, result.stderr);
    const settings = JSON.parse(await readFile(fx.settings, "utf8"));
    assert.deepEqual(settings.hooks.PostToolUse.map((group: { matcher: string }) => group.matcher), ["Write|Edit", "Bash"]);
    assert.deepEqual(settings.hooks.PostToolUseFailure.map((group: { matcher: string }) => group.matcher), ["Edit", "Bash"]);
    for (const event of ["UserPromptSubmit", "Stop"]) {
      assert.deepEqual(settings.hooks[event], [{ hooks: [{ type: "command", command: `pi-warden hook claude ${event}`, timeout: 10 }] }], "Claude takes no matcher on this event");
    }
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal((await cli(fx, ["uninstall", "claude", "--project"])).code, 0);
    assert.deepEqual(JSON.parse(await readFile(fx.settings, "utf8")), {}, "the old and the new entries are both owned");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a done claim after an unchecked change tells the owner once, never the model", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await changedProject(fx, env, "Add the value module, token sk-fixture1234567890SECRET");
    const result = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done: the value module is added."), env);
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout || "{}");
    assert.match(output.systemMessage ?? "", /^pi-warden: reports completion \(0\.95\) after 1 file change with no test, build, or lint run since the last change\. Run npm run test on what you changed\./);
    assert.equal(output.decision, undefined, "the done-check never holds the stop");
    assert.equal(output.continue, undefined);
    assert.equal(output.hookSpecificOutput, undefined, "nothing reaches the model");
    const sent = await requests(env);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.state.final_message, "Done: the value module is added.");
    assert.match(String(sent[0]!.state.task), /^Add the value module, token /);
    assert.doesNotMatch(String(sent[0]!.state.task), /sk-fixture1234567890SECRET/);
    assert.deepEqual(sent[0]!.state.run, { file_changes: 1, checks_run: [] });
    const again = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done again."), env);
    assert.equal(again.stdout.trim(), "{}", "one judgment per prompt");
    assert.equal((await requests(env)).length, 1);
    await cli(fx, ["hook", "claude", "UserPromptSubmit"], sessionPayload(fx, "UserPromptSubmit", { prompt: "Rename it" }), env);
    const next = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done: renamed."), env);
    assert.match(JSON.parse(next.stdout || "{}").systemMessage ?? "", /reports completion/);
    assert.equal((await requests(env)).at(-1)!.state.task, "Rename it");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a passing Bash check after the change sends no done-check request", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await changedProject(fx, env);
    const passed = await cli(fx, ["hook", "claude", "PostToolUse"], bashPayload(fx, "npm test", "bash-1", { stdout: "ℹ tests 3\nℹ pass 3\nℹ fail 0\n" }), env);
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(passed.stdout.trim(), "{}");
    const result = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done: the value module is added."), env);
    assert.equal(result.stdout.trim(), "{}");
    assert.deepEqual(await requests(env), []);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a failed, backgrounded, interrupted or earlier check does not verify the change", async () => {
  for (const scenario of ["failed", "background", "interrupted", "before"]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx);
      const pass = { stdout: "ℹ tests 3\nℹ pass 3\nℹ fail 0\n" };
      if (scenario === "before") await cli(fx, ["hook", "claude", "PostToolUse"], bashPayload(fx, "npm test", "bash-before", pass), env);
      await changedProject(fx, env);
      if (scenario === "failed") await cli(fx, ["hook", "claude", "PostToolUseFailure"], bashPayload(fx, "npm test", "bash-1", { error: "Exit code 1\nℹ tests 3\nℹ pass 2\nℹ fail 1\n" }), env);
      if (scenario === "background") await cli(fx, ["hook", "claude", "PostToolUse"], bashPayload(fx, "npm test", "bash-1", { stdout: "Command running in background with ID: b1", background: true }), env);
      if (scenario === "interrupted") await cli(fx, ["hook", "claude", "PostToolUse"], bashPayload(fx, "npm test", "bash-1", { ...pass, interrupted: true }), env);
      const result = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done: tests pass."), env);
      assert.equal(result.code, 0, result.stderr);
      const message = JSON.parse(result.stdout || "{}").systemMessage ?? "";
      const sent = await requests(env);
      assert.equal(sent.length, 1, scenario);
      if (scenario === "failed") {
        assert.match(message, /with 1 failed check and no passing one.*The last check that ran failed: npm test\. Fix that first\./);
        assert.deepEqual((sent[0]!.state.run as { checks_run: string[] }).checks_run, ["npm test → failed"]);
      } else {
        assert.match(message, /no test, build, or lint run since the last change/);
        assert.deepEqual((sent[0]!.state.run as { checks_run: string[] }).checks_run, []);
      }
      if (scenario === "before") assert.match(message, /Run npm test on what you changed/, "the last passing check is the one to run again");
      if (scenario === "background") assert.match(message, /claims checks passed \(0\.95\) but none ran/);
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("a reply that claims nothing, or a session with no change, is not reported", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await writeFile(join(fx.project, "package.json"), "{}");
    const untouched = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done: nothing needed changing."), env);
    assert.equal(untouched.stdout.trim(), "{}");
    assert.deepEqual(await requests(env), [], "no change, no request");
    await changedProject(fx, env);
    const partial = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "I added the module; the export still needs a test."), env);
    assert.equal(partial.stdout.trim(), "{}");
    assert.equal((await requests(env)).length, 1);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("the done-check needs consent and a key, says so once, and stays off when disabled", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const noConsent = { ...env, PI_WARDEN_ENABLED: "" };
    await changedProject(fx, env);
    const first = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done."), noConsent);
    assert.equal(first.code, 0, first.stderr);
    assert.match(JSON.parse(first.stdout || "{}").systemMessage ?? "", /done-check is off; set PI_WARDEN_ENABLED=1/);
    await cli(fx, ["hook", "claude", "UserPromptSubmit"], sessionPayload(fx, "UserPromptSubmit", { prompt: "Again" }), noConsent);
    assert.equal((await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done."), noConsent)).stdout.trim(), "{}", "the owner hears it once per session");
    assert.deepEqual(await requests(env), []);
    for (const done of [{ enabled: false }, { nudge: false }]) {
      const off = await fixture();
      try {
        const offEnv = await judgeProject(off, { done, stuck: { enabled: false } });
        await changedProject(off, offEnv);
        assert.equal((await cli(off, ["hook", "claude", "Stop"], stop(off, "Done."), offEnv)).stdout.trim(), "{}");
        assert.deepEqual(await requests(offEnv), []);
        const state = join(off.agent, "pi-warden", "state", "claude");
        const sessions = await readdir(state);
        assert.ok(!(await readdir(join(state, sessions[0]!))).some(name => name.startsWith("evidence-") || name === "prompt.json"), "nothing is recorded for a check that is off");
      } finally { await rm(off.root, { recursive: true, force: true }); }
    }
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a replayed tool result is one piece of evidence and a judge failure fails open", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await changedProject(fx, env);
    const file = join(fx.project, "value.ts");
    await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "export const value = 1;\n" }, "write-1"), env);
    const failed = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done."), { ...env, CLAUDE_TEST_HTTP_FAIL: "1" });
    assert.equal(failed.code, 0);
    assert.match(JSON.parse(failed.stdout || "{}").systemMessage ?? "", /done-check judgment failed; the reply stands unchecked/);
    const sent = await requests(env);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.state.run, { file_changes: 1, checks_run: [] });
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a session with full evidence skips only its done-check and keeps rules feedback", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const state = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    await mkdir(state, { recursive: true });
    await Promise.all(Array.from({ length: 10_000 }, (_, index) => writeFile(join(state, `evidence-${index}.json`), '{"version":1,"outcome":"mutation"}')));
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const write = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }), env);
    assert.match(JSON.parse(write.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
    const result = await cli(fx, ["hook", "claude", "Stop"], stop(fx, "Done."), env);
    assert.equal(result.code, 0);
    assert.match(result.stderr, /skipped/);
    assert.deepEqual(await requests(env), []);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

const stuckRequests = (env: NodeJS.ProcessEnv) => requests(env, "same_strategy");

/** The same hook payload as Claude reports a subagent's call: `agent_id` is present only inside a subagent. */
function withAgent(payloadText: string, agent: string | undefined): string {
  return agent === undefined ? payloadText : JSON.stringify({ ...JSON.parse(payloadText), agent_id: agent });
}

/** Every result the stuck-check stored for a session, wherever the code keeps them. */
async function storedAttempts(directory: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(path, entry.name));
      else files.push(join(path, entry.name));
    }
  };
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "attempts") await walk(join(directory, entry.name));
    else if (entry.name.startsWith("attempt-") && entry.name.endsWith(".json")) files.push(join(directory, entry.name));
  }
  return files;
}

/** One Bash result through the real CLI, and the owner notice it returned. */
async function bashRun(fx: Awaited<ReturnType<typeof fixture>>, env: NodeJS.ProcessEnv, command: string, id: string, result: Parameters<typeof bashPayload>[3], agent?: string): Promise<string | undefined> {
  const run = await cli(fx, ["hook", "claude", result.error !== undefined ? "PostToolUseFailure" : "PostToolUse"], withAgent(bashPayload(fx, command, id, result), agent), env);
  assert.equal(run.code, 0, run.stderr);
  const output = JSON.parse(run.stdout || "{}");
  assert.equal(output.hookSpecificOutput, undefined, "the stuck-check never tells the model");
  assert.equal(output.decision, undefined);
  return output.systemMessage;
}

const prompt = async (fx: Awaited<ReturnType<typeof fixture>>, env: NodeJS.ProcessEnv, text: string): Promise<void> => {
  assert.equal((await cli(fx, ["hook", "claude", "UserPromptSubmit"], sessionPayload(fx, "UserPromptSubmit", { prompt: text }), env)).code, 0);
};

test("the same Bash failure tells the owner on the 2nd run and reports a loop on the 3rd, offline", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Fix the failing test");
    const error = "Exit code 1\nnot ok 1 - parses dates\nℹ tests 3\nℹ pass 2\nℹ fail 1\n";
    assert.equal(await bashRun(fx, env, "npm test", "bash-1", { error }), undefined);
    assert.match(await bashRun(fx, env, "npm test", "bash-2", { error }) ?? "", /^pi-warden: you already ran `npm test`; it failed the same way: .*fail.*\. Change something before running it again\.$/);
    assert.match(await bashRun(fx, env, "npm test", "bash-3", { error }) ?? "", /^pi-warden: the same call failed 3 times with the same output\. Stop retrying\./);
    assert.match(await bashRun(fx, env, "npm test", "bash-4", { error }) ?? "", /failed 4 times/, "a loop is reported on every result, as in Pi");
    assert.equal(await bashRun(fx, env, "npm test", "bash-4", { error }), undefined, "a replayed result is one attempt");
    assert.deepEqual(await stuckRequests(env), [], "an exact repeat is decided without Jev");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("changing failures are judged by Jev once per cooldown, and each prompt starts a new window", async () => {
  const fx = await fixture();
  try {
    const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), CLAUDE_TEST_SAME_STRATEGY: "0.93" };
    await prompt(fx, env, "Make the build pass, token sk-fixture1234567890SECRET");
    const fail = (n: number) => ({ error: `Exit code 2\nsrc/a.ts(${n},1): error TS2304: Cannot find name 'x${n}'. key sk-fixture1234567890SECRET` });
    assert.equal(await bashRun(fx, env, "npx tsc", "bash-1", fail(1)), undefined);
    assert.equal(await bashRun(fx, env, "npx tsc --noEmit", "bash-2", fail(2)), undefined);
    assert.equal((await stuckRequests(env)).length, 0, "Jev is asked only from the 3rd failure on");
    assert.match(await bashRun(fx, env, "npx tsc -p .", "bash-3", fail(3)) ?? "", /^pi-warden: 3 failures with the same strategy \(0\.93\), approach change 1\.0\/2, progress 0\.10\. Stop retrying\./);
    const [sent] = await stuckRequests(env);
    const state = sent!.state as { task: string; attempts: Array<{ call: string; outcome: string; output: string }>; evidence?: { runs: unknown[] } };
    assert.deepEqual(state.attempts.map(attempt => [attempt.call, attempt.outcome]), [["npx tsc", "failed"], ["npx tsc --noEmit", "failed"], ["npx tsc -p .", "failed"]]);
    assert.match(state.task, /^Make the build pass, token /);
    assert.equal(state.evidence?.runs.length, 3, "the stored outputs still give the judge its evidence");
    assert.equal(await bashRun(fx, env, "npx tsc -b", "bash-4", fail(4)), undefined, "the cooldown holds the 4th result");
    assert.equal(await bashRun(fx, env, "npx tsc -w", "bash-5", fail(5)), undefined);
    assert.match(await bashRun(fx, env, "npx tsc --pretty", "bash-6", fail(6)) ?? "", /6 failures with the same strategy/, "the window keeps every failure of the prompt");
    assert.equal((await stuckRequests(env)).length, 2);
    await prompt(fx, env, "Now the lint");
    assert.equal(await bashRun(fx, env, "npx eslint .", "bash-7", fail(7)), undefined);
    assert.equal(await bashRun(fx, env, "npx eslint src", "bash-8", fail(8)), undefined);
    assert.equal((await stuckRequests(env)).length, 2, "the new prompt's two failures are not enough");
    const capture = await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8");
    assert.doesNotMatch(capture, /sk-fixture1234567890SECRET/);
    const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    const stored = await storedAttempts(directory);
    assert.equal(stored.length, 2, "only the current prompt's results are kept");
    for (const path of stored) assert.doesNotMatch(await readFile(path, "utf8"), /sk-fixture1234567890SECRET/, path);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a quick repeat needs nothing changed between the two calls and fires once per call per prompt", async () => {
  const fx = await fixture();
  try {
    // Four identical results before a loop, so the 3rd shows that the quick repeat itself does not fire again.
    const env = await judgeProject(fx, { stuck: { minFailures: 4 } });
    await prompt(fx, env, "Look at the config");
    const listing = { stdout: "a.ts\nb.ts\n" };
    assert.equal(await bashRun(fx, env, "ls src", "bash-1", listing), undefined);
    assert.match(await bashRun(fx, env, "ls src", "bash-2", listing) ?? "", /^pi-warden: you already have this output from `ls src` \(1 call ago\); nothing changed since\./);
    assert.equal(await bashRun(fx, env, "ls src", "bash-3", listing), undefined, "once per call per prompt");
    const error = "Exit code 1\nError: Cannot find module './b'";
    assert.equal(await bashRun(fx, env, "node a.js", "bash-4", { error }), undefined);
    const file = join(fx.project, "b.js");
    await writeFile(file, "module.exports = 1;\n");
    assert.equal((await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "module.exports = 1;\n" }, "write-1"), env)).code, 0);
    assert.equal(await bashRun(fx, env, "node a.js", "bash-5", { error }), undefined, "a write between the runs may have changed the result");
    assert.equal(await bashRun(fx, env, "echo started", "bash-6", { stdout: "started", background: true }), undefined);
    assert.equal(await bashRun(fx, env, "echo started", "bash-7", { stdout: "started", background: true }), undefined, "a background run has no result to compare");
    await prompt(fx, env, "Look again");
    assert.equal(await bashRun(fx, env, "ls src", "bash-8", listing), undefined);
    assert.match(await bashRun(fx, env, "ls src", "bash-9", listing) ?? "", /you already have this output/, "a new prompt may say it again");
    assert.deepEqual(await stuckRequests(env), []);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("the stuck-check without consent still catches exact repeats and names what is off once", async () => {
  const fx = await fixture();
  try {
    const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), PI_WARDEN_ENABLED: "" };
    await prompt(fx, env, "Fix it");
    for (const n of [1, 2]) assert.equal(await bashRun(fx, env, `make t${n}`, `bash-${n}`, { error: `Exit code 2\nmake: *** [t${n}] Error ${n}` }), undefined);
    assert.match(await bashRun(fx, env, "make t3", "bash-3", { error: "Exit code 2\nmake: *** [t3] Error 3" }) ?? "", /^pi-warden: stuck-check judgments are off; set PI_WARDEN_ENABLED=1 for this headless host\. Exact repeats are still caught\.$/);
    for (const n of [4, 5, 6]) assert.equal(await bashRun(fx, env, `make t${n}`, `bash-${n}`, { error: `Exit code 2\nmake: *** [t${n}] Error ${n}` }), undefined, "the owner hears it once per session");
    for (const n of [7, 8]) await bashRun(fx, env, "make t", `bash-${n}`, { error: "Exit code 2\nmake: *** [t] Error 1" });
    assert.match(await bashRun(fx, env, "make t", "bash-9", { error: "Exit code 2\nmake: *** [t] Error 1" }) ?? "", /the same call failed 3 times/);
    assert.deepEqual(await stuckRequests(env), []);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a stuck-check judge failure fails open and tells the owner once", async () => {
  const fx = await fixture();
  try {
    const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), CLAUDE_TEST_HTTP_FAIL: "1" };
    await prompt(fx, env, "Fix it");
    for (const n of [1, 2]) await bashRun(fx, env, `cargo test t${n}`, `bash-${n}`, { error: `Exit code 101\ntest t${n} ... FAILED` });
    assert.match(await bashRun(fx, env, "cargo test t3", "bash-3", { error: "Exit code 101\ntest t3 ... FAILED" }) ?? "", /^pi-warden: stuck-check judgment failed; this call continues\.$/);
    for (const n of [4, 5, 6]) assert.equal(await bashRun(fx, env, `cargo test t${n}`, `bash-${n}`, { error: `Exit code 101\ntest t${n} ... FAILED` }), undefined);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a stuck-check that is off records nothing and keeps the other hooks", async () => {
  for (const stuck of [{ enabled: false }, { nudge: false }]) {
    const fx = await fixture();
    try {
      const env = await judgeProject(fx, { stuck, done: { enabled: false } });
      await prompt(fx, env, "Fix it");
      for (const n of [1, 2, 3]) assert.equal(await bashRun(fx, env, "npm test", `bash-${n}`, { error: "Exit code 1\nnot ok 1" }), undefined);
      const file = join(fx.project, "a.ts");
      await writeFile(file, "BAD");
      const write = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "write-1"), env);
      assert.match(JSON.parse(write.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
      const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
      assert.ok(!(await readdir(directory)).some(name => name === "attempts" || name === "prompt.json"), JSON.stringify(stuck));
      assert.deepEqual(await storedAttempts(directory), [], JSON.stringify(stuck));
      assert.deepEqual(await stuckRequests(env), []);
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("Write and Edit results join the window, and a failed Edit repeated the same way is reported", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Rename the value");
    const file = join(fx.project, "value.ts");
    await writeFile(file, "export const value = 1;\n");
    const edit = { file_path: file, old_string: "export const valu = 1;", new_string: "export const total = 1;" };
    const failure = (id: string) => JSON.stringify({ session_id: "session-1", tool_use_id: id, cwd: fx.project, hook_event_name: "PostToolUseFailure", tool_name: "Edit", tool_input: edit, error: "String to replace not found in file." });
    const notices: Array<string | undefined> = [];
    for (const id of ["edit-1", "edit-2", "edit-3"]) {
      const result = await cli(fx, ["hook", "claude", "PostToolUseFailure"], failure(id), env);
      assert.equal(result.code, 0, result.stderr);
      notices.push(JSON.parse(result.stdout || "{}").systemMessage);
    }
    assert.equal(notices[0], undefined);
    assert.match(notices[1] ?? "", /^pi-warden: you already ran `edit [^`]*value\.ts`; it failed the same way: String to replace not found in file\./);
    assert.match(notices[2] ?? "", /^pi-warden: the same call failed 3 times with the same output\./);
    const write = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "write-1"), env);
    const output = JSON.parse(write.stdout || "{}");
    assert.match(output.hookSpecificOutput?.additionalContext ?? "", /No BAD marker/, "the rules feedback still reaches the model");
    assert.equal(output.systemMessage, undefined);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("one prompt keeps one stuck window per agent, and the main agent has its own", async () => {
  const fail = (n: number) => ({ error: `Exit code 2\nsrc/a.ts(${n},1): error TS2304: Cannot find name 'x${n}'.` });
  // Three different failures from three agents are three windows: no agent has a loop of its own.
  const shared = await fixture();
  try {
    const env: NodeJS.ProcessEnv = { ...await judgeProject(shared), CLAUDE_TEST_SAME_STRATEGY: "0.93" };
    await prompt(shared, env, "Fix the build");
    for (const [n, agent] of [[1, "agent-a"], [2, "agent-b"], [3, "agent-c"]] as const) {
      assert.equal(await bashRun(shared, env, `npx tsc --p${n}`, `bash-${n}`, fail(n), agent), undefined, `${agent} has one failure`);
    }
    assert.deepEqual(await stuckRequests(env), [], "three agents' single failures are not a loop");
  } finally { await rm(shared.root, { recursive: true, force: true }); }

  // One agent's three failures are still judged, and so are the main agent's, which carries no agent_id.
  for (const agent of ["agent-a", undefined]) {
    const fx = await fixture();
    try {
      const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), CLAUDE_TEST_SAME_STRATEGY: "0.93" };
      await prompt(fx, env, "Fix the build");
      for (const n of [1, 2]) assert.equal(await bashRun(fx, env, `npx tsc --p${n}`, `bash-${n}`, fail(n), agent), undefined);
      assert.match(await bashRun(fx, env, "npx tsc -p .", "bash-3", fail(3), agent) ?? "", /^pi-warden: 3 failures with the same strategy/, `${agent ?? "the main agent"} is judged on its own three failures`);
      assert.equal((await stuckRequests(env)).length, 1);
      assert.equal(await bashRun(fx, env, "npx tsc -b", "bash-4", fail(4), agent), undefined, "the cooldown belongs to the agent's own window");
    } finally { await rm(fx.root, { recursive: true, force: true }); }
  }
});

test("a failing call repeated in another agent is that agent's first, not a quick repeat", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Fix the failing test");
    const error = "Exit code 1\nnot ok 1 - parses dates\n";
    assert.equal(await bashRun(fx, env, "npm test", "bash-1", { error }, "agent-a"), undefined);
    assert.equal(await bashRun(fx, env, "npm test", "bash-2", { error }, "agent-b"), undefined, "another agent's result is not a repeat of agent-a's");
    assert.match(await bashRun(fx, env, "npm test", "bash-3", { error }, "agent-b") ?? "", /^pi-warden: you already ran `npm test`; it failed the same way/, "each agent repeats its own call");
    assert.deepEqual(await stuckRequests(env), []);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a stuck-check that throws keeps the rules feedback and the done-check evidence of the same call", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Add the value module");
    const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    // The stuck-check reads the prompt record and throws on it; the rules judgment of the same Write reads nothing of it.
    await writeFile(join(directory, "prompt.json"), "{}");
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const write = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "write-1"), env);
    assert.equal(write.code, 0, write.stderr);
    assert.match(JSON.parse(write.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
    assert.ok((await readdir(directory)).some(name => name.startsWith("evidence-")), "the done-check keeps the evidence of the same call");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a stuck judgment that stalls past the hook deadline does not hold the call", async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { timeoutMs: 5000 });
    const stalled = { ...env, CLAUDE_TEST_HANG_STUCK: "1" };
    await prompt(fx, stalled, "Fix the failing test");
    const error = (n: number) => ({ error: `Exit code 1\nnot ok ${n} - parses dates\nℹ fail 1\n` });
    for (const n of [1, 2]) await bashRun(fx, stalled, `npm test -- --grep t${n}`, `bash-${n}`, error(n));
    const start = Date.now();
    const third = await cli(fx, ["hook", "claude", "PostToolUseFailure"], bashPayload(fx, "npm test -- --grep t3", "bash-3", error(3)), { ...stalled, ...REAL_DEADLINE });
    const elapsed = Date.now() - start;
    assert.equal(third.code, 0, third.stderr);
    assert.equal(third.stdout.trim(), "{}", "the notice it could not get in time is dropped, not invented");
    assert.equal(third.stderr, "", "the hook is not killed at its deadline");
    assert.equal((await stuckRequests(stalled)).length, 1, "the judgment request had left and stalled");
    const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    assert.equal((await readdir(directory)).filter(name => /^evidence-\d+\.json$/.test(name)).length, 3, "every check of the call is still evidence");
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsed, 8000, "the hook answers inside its own eight seconds", load);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("two hook processes judging two failures at once send one stuck request", async () => {
  const fx = await fixture();
  try {
    // Two failures alone are below minFailures, so the two racing hooks are the first judgment either one makes.
    const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), CLAUDE_TEST_SAME_STRATEGY: "0.93" };
    await prompt(fx, env, "Fix the build");
    const fail = (n: number) => ({ error: `Exit code 2\nsrc/a.ts(${n},1): error TS2304: Cannot find name 'x${n}'.` });
    for (const [n, owner] of [[1, "a"], [2, "b"]] as const) assert.equal(await bashRun(fx, env, `npx tsc --${owner}${n}`, `warm-${n}`, fail(n)), undefined);
    const ready = join(fx.root, "ready");
    await mkdir(ready);
    const racing = { ...env, CLAUDE_TEST_READY_BARRIER: ready };
    const results = await Promise.all([3, 4].map(n => cli(fx, ["hook", "claude", "PostToolUseFailure"], bashPayload(fx, `npx tsc --race${n}`, `race-${n}`, fail(n)), racing)));
    assert.ok(results.every(result => result.code === 0));
    assert.equal((await stuckRequests(env)).length, 1, "one cooldown window, one judgment");
    assert.equal(results.filter(result => JSON.parse(result.stdout || "{}").systemMessage).length, 1, "one owner notice between them");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a new prompt removes the previous prompt's stuck-check records", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    await prompt(fx, env, "Fix the first thing");
    for (const n of [1, 2, 3]) await bashRun(fx, env, `make t${n}`, `bash-${n}`, { error: `Exit code 2\nmake: *** [t${n}] Error ${n}` });
    assert.equal((await storedAttempts(directory)).length, 3);
    await prompt(fx, env, "Now the second thing");
    await bashRun(fx, env, "make t4", "bash-4", { error: "Exit code 2\nmake: *** [t4] Error 4" });
    assert.equal((await storedAttempts(directory)).length, 1, "only the current prompt's result is kept");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a Write keeps its rules feedback and its stuck notice when both arrive in time", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Add the value module");
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const writes: Array<{ rules?: string; notice?: string }> = [];
    for (const id of ["write-1", "write-2", "write-3"]) {
      const result = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, id), env);
      assert.equal(result.code, 0, result.stderr);
      const output = JSON.parse(result.stdout || "{}");
      writes.push({ rules: output.hookSpecificOutput?.additionalContext, notice: output.systemMessage });
    }
    assert.match(writes[0]!.rules ?? "", /No BAD marker/);
    assert.equal(writes[0]!.notice, undefined);
    assert.match(writes[2]!.rules ?? "", /No BAD marker/, "the rules feedback still reaches the model");
    assert.match(writes[2]!.notice ?? "", /^pi-warden: the same call succeeded 3 times with the same output/, "the stuck notice arrives in the same answer");
    assert.deepEqual(await stuckRequests(env), [], "a successful repeat is decided in code");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

/** One Bash result through the real CLI, and the model context it returned, under the event Claude reads it for. */
async function wasteRun(fx: Awaited<ReturnType<typeof fixture>>, env: NodeJS.ProcessEnv, command: string, id: string, result: Parameters<typeof bashPayload>[3], agent?: string): Promise<{ hookEventName: string; additionalContext: string } | undefined> {
  const run = await cli(fx, ["hook", "claude", result.error !== undefined ? "PostToolUseFailure" : "PostToolUse"], withAgent(bashPayload(fx, command, id, result), agent), env);
  assert.equal(run.code, 0, run.stderr);
  const output = JSON.parse(run.stdout || "{}");
  assert.equal(output.decision, undefined, "a waste note never blocks");
  return output.hookSpecificOutput;
}

const poll = (status: string) => ({ stdout: `checks: ${status}` });
const POLL = "sleep 30 && gh pr checks 12";
const POLL_NOTE = /^pi-warden: You have waited 2 times in the last 3 calls\. Wait once instead: one sleep long enough, or a blocking command such as `gh pr checks --watch`\.$/;

/** Every call the waste notes stored for a session, wherever the code keeps them. */
async function storedCalls(fx: Awaited<ReturnType<typeof fixture>>): Promise<string[]> {
  const root = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"), "calls");
  const agents = await readdir(root).catch(() => []);
  return (await Promise.all(agents.map(async agent => (await readdir(join(root, agent))).map(name => join(root, agent, name))))).flat();
}

test("a second sleep poll gets the call-waste note as model context, once per waste.every calls, with no request", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { waste: { every: 4 } });
    await prompt(fx, env, "Wait for CI");
    assert.equal(await wasteRun(fx, env, POLL, "bash-1", poll("pending")), undefined, "one poll is waiting, not polling");
    assert.equal(await wasteRun(fx, env, "git status --short", "bash-2", { stdout: "" }), undefined);
    const second = await wasteRun(fx, env, POLL, "bash-3", poll("running"));
    assert.equal(second?.hookEventName, "PostToolUse");
    assert.match(second?.additionalContext ?? "", POLL_NOTE);
    assert.equal(await wasteRun(fx, env, POLL, "bash-3", poll("running")), undefined, "a replayed result is one call and gets no second note");
    for (const n of [4, 5, 6]) assert.equal(await wasteRun(fx, env, POLL, `bash-${n}`, poll(`running ${n}`)), undefined, `call ${n} is inside waste.every of the note`);
    assert.match((await wasteRun(fx, env, POLL, "bash-7", poll("done")))?.additionalContext ?? "", /^pi-warden: You have waited 6 times in the last 7 calls\./, "the detector may fire again waste.every calls later");
    assert.equal(await readFile(env.CLAUDE_TEST_CAPTURE!, "utf8").catch(() => ""), "", "the notes are decided in code");
    assert.equal((await storedCalls(fx)).length, 7);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("a filtered check re-run is reported on Claude's failure event, never after a failure or a Write", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const passing = { stdout: "ℹ tests 3\nℹ pass 3\nℹ fail 0\n" };
    assert.equal(await wasteRun(fx, env, "npm test 2>&1 | tail -5", "bash-1", passing), undefined);
    // grep finds nothing and exits 1, so Claude reports the run as a failure; the note still reaches the model.
    const rerun = await wasteRun(fx, env, "npm test 2>&1 | grep -n 'not ok'", "bash-2", { error: "Exit code 1\n" });
    assert.equal(rerun?.hookEventName, "PostToolUseFailure");
    assert.match(rerun?.additionalContext ?? "", /^pi-warden: You ran npm test 2 times and filtered the output each time\. Run it once without a pipe;/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }

  const failing = await fixture();
  try {
    const env = await judgeProject(failing);
    await wasteRun(failing, env, "npm test 2>&1 | tail -5", "bash-1", { stdout: "not ok 1 - parses dates\nℹ fail 1\n" });
    assert.equal(await wasteRun(failing, env, "npm test 2>&1 | grep -n 'not ok'", "bash-2", { stdout: "1:not ok 1 - parses dates" }), undefined, "a run that showed a failure is a failure to chase");
    await wasteRun(failing, env, "npx tsc --noEmit | head -20", "bash-3", { stdout: "" });
    const file = join(failing.project, "a.ts");
    await writeFile(file, "export const a = 1;\n");
    const write = await cli(failing, ["hook", "claude", "PostToolUse"], payload(failing, "Write", { file_path: file, content: "export const a = 1;\n" }, "write-1"), env);
    assert.equal(JSON.parse(write.stdout || "{}").hookSpecificOutput, undefined, "the Write has no note of its own");
    assert.equal(await wasteRun(failing, env, "npx tsc --noEmit | tail -20", "bash-4", { stdout: "" }), undefined, "a Write between the runs may have changed the result");
    assert.match((await wasteRun(failing, env, "npx tsc --noEmit | grep -c error", "bash-5", { stdout: "0" }))?.additionalContext ?? "", /^pi-warden: You ran npx tsc --noEmit 3 times and filtered the output each time\./, "with nothing written since the last run, the re-run is reported");
  } finally { await rm(failing.root, { recursive: true, force: true }); }
});

test("three adjacent sed reads of one file get the paging note, and an Edit of that file between them voids it", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx, { rules: { enabled: false } });
    const page = (range: string, id: string) => wasteRun(fx, env, `sed -n '${range}p' src/a.ts`, id, { stdout: "line\n".repeat(40) });
    assert.equal(await page("1,40", "bash-1"), undefined);
    assert.equal(await page("41,80", "bash-2"), undefined);
    assert.match((await page("81,120", "bash-3"))?.additionalContext ?? "", /^pi-warden: You read src\/a\.ts in 3 calls and the parts run from line 1 to 120 without a gap\. One `Read` with offset=1, limit=120 returns the same lines\.$/);
  } finally { await rm(fx.root, { recursive: true, force: true }); }

  const edited = await fixture();
  try {
    const env = await judgeProject(edited, { rules: { enabled: false } });
    const page = (range: string, id: string) => wasteRun(edited, env, `sed -n '${range}p' src/a.ts`, id, { stdout: "line\n".repeat(40) });
    await page("1,40", "bash-1");
    await page("41,80", "bash-2");
    const file = join(edited.project, "src", "a.ts");
    await mkdir(join(edited.project, "src"));
    await writeFile(file, "export const b = 2;\n");
    const edit = await cli(edited, ["hook", "claude", "PostToolUse"], payload(edited, "Edit", { file_path: file, old_string: "a", new_string: "b" }, "edit-1"), env);
    assert.equal(edit.code, 0, edit.stderr);
    assert.equal(await page("81,120", "bash-3"), undefined, "the Edit's absolute path is the file the relative reads named");
  } finally { await rm(edited.root, { recursive: true, force: true }); }
});

test("each agent has its own waste window, and an agent's window spans prompts as in Pi", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Wait for CI");
    assert.equal(await wasteRun(fx, env, POLL, "bash-1", poll("pending"), "agent-a"), undefined);
    assert.equal(await wasteRun(fx, env, POLL, "bash-2", poll("pending"), "agent-b"), undefined, "agent-b's first poll");
    assert.equal(await wasteRun(fx, env, POLL, "bash-3", poll("pending")), undefined, "the main agent's first poll");
    await prompt(fx, env, "Keep waiting");
    assert.match((await wasteRun(fx, env, POLL, "bash-4", poll("done")))?.additionalContext ?? "", /^pi-warden: You have waited 2 times in the last 2 calls\./, "a new prompt keeps the window");
    assert.match((await wasteRun(fx, env, POLL, "bash-5", poll("done"), "agent-a"))?.additionalContext ?? "", /^pi-warden: You have waited 2 times in the last 2 calls\./, "agent-a's second poll");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("the waste notes need no consent, keep no output, and record nothing when off", async () => {
  const fx = await fixture();
  try {
    const env: NodeJS.ProcessEnv = { ...await judgeProject(fx), PI_WARDEN_ENABLED: "" };
    const secretPoll = "sleep 5 && curl -s -H 'Authorization: Bearer sk-fixture1234567890SECRET' http://127.0.0.1:4000/state";
    await wasteRun(fx, env, secretPoll, "bash-1", { stdout: "OUTPUT_ONLY_TEXT sk-fixture1234567890SECRET" });
    const note = await wasteRun(fx, env, secretPoll, "bash-2", { stdout: "OUTPUT_ONLY_TEXT" });
    assert.match(note?.additionalContext ?? "", /^pi-warden: You have waited 2 times in the last 2 calls\./, "decided in code, with no consent or key");
    const stored = await storedCalls(fx);
    assert.equal(stored.length, 2);
    for (const path of stored) {
      const text = await readFile(path, "utf8");
      assert.doesNotMatch(text, /sk-fixture1234567890SECRET|OUTPUT_ONLY_TEXT/, path);
      assert.match(text, /sleep 5 && curl/);
    }
  } finally { await rm(fx.root, { recursive: true, force: true }); }

  for (const waste of [{ enabled: false }, { sleep: false, paging: false, search: false, recheck: false }]) {
    const off = await fixture();
    try {
      const env = await judgeProject(off, { waste });
      for (const n of [1, 2, 3]) assert.equal(await wasteRun(off, env, POLL, `bash-${n}`, poll("pending")), undefined, JSON.stringify(waste));
      assert.deepEqual(await storedCalls(off), [], JSON.stringify(waste));
    } finally { await rm(off.root, { recursive: true, force: true }); }
  }
});

test("a waste check that throws keeps the rules feedback, the stuck notice and the done-check evidence", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await prompt(fx, env, "Add the value module");
    const directory = join(fx.agent, "pi-warden", "state", "claude", createHash("sha256").update("session-1").digest("hex"));
    // The waste check makes its directory under this path and throws; nothing else reads it.
    await writeFile(join(directory, "calls"), "");
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const write = await cli(fx, ["hook", "claude", "PostToolUse"], payload(fx, "Write", { file_path: file, content: "BAD" }, "write-1"), env);
    assert.equal(write.code, 0, write.stderr);
    assert.match(JSON.parse(write.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
    assert.ok((await readdir(directory)).some(name => name.startsWith("evidence-")), "the done-check keeps the evidence of the same call");
    const error = "Exit code 1\nnot ok 1 - parses dates\n";
    assert.equal(await bashRun(fx, env, "npm test", "bash-1", { error }), undefined);
    assert.match(await bashRun(fx, env, "npm test", "bash-2", { error }) ?? "", /^pi-warden: you already ran `npm test`/, "the stuck-check of the same call still tells the owner");
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("two hooks finishing the same poll pattern at once give one note between them", async () => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    await wasteRun(fx, env, POLL, "bash-1", poll("pending"));
    const ready = join(fx.root, "ready");
    await mkdir(ready);
    const racing = { ...env, CLAUDE_TEST_READY_BARRIER: ready };
    const results = await Promise.all([2, 3].map(n => cli(fx, ["hook", "claude", "PostToolUse"], bashPayload(fx, POLL, `race-${n}`, poll(`running ${n}`)), racing)));
    assert.ok(results.every(result => result.code === 0), results.map(result => result.stderr).join("\n"));
    assert.equal(results.filter(result => JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext).length, 1, "one detector, one note inside waste.every");
    assert.equal((await storedCalls(fx)).length, 3);
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test("bounded test hook deadline override honors valid values and ignores out-of-range inputs", async (t) => {
  const fx = await fixture();
  try {
    const env = await judgeProject(fx);
    const file = join(fx.project, "a.ts");
    await writeFile(file, "BAD");
    const boundedStart = Date.now();
    const aboveMaxStart = Date.now();
    const [bounded, aboveMax] = await Promise.all([
      cli(
        fx,
        ["hook", "claude", "PostToolUse"],
        payload(fx, "Write", { file_path: file, content: "BAD" }, "bounded-deadline"),
        { ...env, CLAUDE_TEST_KEEP_STDIN: "1", PI_WARDEN_TEST_HOOK_DEADLINE_MS: "1000" },
      ).then(result => ({ result, elapsed: Date.now() - boundedStart })),
      cli(
        fx,
        ["hook", "claude", "PostToolUse"],
        payload(fx, "Write", { file_path: file, content: "BAD" }, "above-max-deadline"),
        { ...env, CLAUDE_TEST_KEEP_STDIN: "1", PI_WARDEN_TEST_HOOK_DEADLINE_MS: "999999" },
      ).then(result => ({ result, elapsed: Date.now() - aboveMaxStart })),
    ]);
    assert.equal(bounded.result.code, 0);
    assert.match(bounded.result.stderr, /pi-warden/);
    assert.equal(aboveMax.result.code, 0);
    assert.match(aboveMax.result.stderr, /pi-warden/);
    const load = hostLoad();
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(bounded.elapsed, 5000, "valid bounded override aborts near 1000ms instead of 8000ms", load);
    assert.ok(aboveMax.elapsed >= 7000, "above-max override falls back to 8000ms");
    assertWallClockBound(aboveMax.elapsed, 11_000, "an above-max override falls back to the 8000 ms deadline", load);

    for (const [index, bad] of ["50", "not-a-number"].entries()) {
      const result = await cli(
        fx,
        ["hook", "claude", "PostToolUse"],
        payload(fx, "Write", { file_path: file, content: "BAD" }, `bad-deadline-${index}`),
        { ...env, PI_WARDEN_TEST_HOOK_DEADLINE_MS: bad },
      );
      assert.equal(result.code, 0, result.stderr);
      assert.match(JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "", /No BAD marker/);
    }
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});
