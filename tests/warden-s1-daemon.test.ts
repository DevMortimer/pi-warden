import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  attachHealthyDaemon,
  DAEMON_LOG_MAX_BYTES,
  daemonDropSession,
  daemonEvaluate,
  daemonEvictToDisk,
  daemonLockPath,
  daemonLogPath,
  daemonMetadataPath,
  daemonPagesPath,
  daemonPidFilePath,
  daemonPidsDir,
  daemonPrewarm,
  daemonSalience,
  daemonStats,
  effectiveWardenS1TimeoutMs,
  ensureWardenS1Daemon,
  getWardenS1DaemonStatus,
  hasLiveDaemonMetadata,
  isPidAlive,
  rotateDaemonLogIfNeeded,
  stopWardenS1Daemon,
  sweepOrphanDaemonPids,
} from "../src/warden-s1-daemon.js";
import { materializeMlxDaemonScript, WARDEN_S1_MLX_DAEMON_PY } from "../src/warden-s1-mlx-worker.js";
import {
  createByteLevelFallbackTokenizer,
  createSyntheticOnnxBackend,
  resolveOnnxThreads,
  startOnnxWorkerServer,
  WardenS1OnnxBackend,
  WardenS1OnnxEngine,
} from "../src/warden-s1-onnx-worker.js";
import { assertWallClockBound, hostLoad, timingAssertionAllowed, wallClockBound } from "./load-bound.js";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, pollMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return predicate();
}

interface OnnxStubFixture {
  readonly modelDir: string;
  readonly ortPath: string;
  readonly creates: () => Array<{ model: string; eps: string[] }>;
  readonly runs: () => Array<{ model: string; gpu: boolean; released?: boolean }>;
}

/** A model dir plus an ORT stub whose backbone graph throws on GPU, always, or never; every create, run and release is logged. */
function makeOnnxRunFixture(dir: string, failBackbone: "gpu" | "always" | "never" = "gpu"): OnnxStubFixture {
  const modelDir = join(dir, "model");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(
    join(modelDir, "onnx_manifest.json"),
    JSON.stringify({
      architecture: { hidden_size: 4 },
      models: {
        embed: { onnx: "embed.onnx" },
        backbone: { onnx: "backbone.onnx", outputs: ["hidden"] },
        heads: { onnx: "heads.onnx" },
      },
      auxiliary: { tokenizer: "tokenizer.json" },
    }),
  );
  writeFileSync(join(modelDir, "tokenizer.json"), JSON.stringify({ model: { vocab: { a: 0 }, merges: [] } }));
  const createsPath = join(dir, "creates.json");
  const runsPath = join(dir, "runs.json");
  writeFileSync(createsPath, "");
  writeFileSync(runsPath, "");
  const failExpr = failBackbone === "always" ? "true" : failBackbone === "gpu" ? "gpu" : "false";
  const ortPath = join(dir, `ort-run-${failBackbone}.mjs`);
  writeFileSync(
    ortPath,
    [
      `import { appendFileSync } from "node:fs";`,
      `import { basename } from "node:path";`,
      `export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }`,
      `export const InferenceSession = {`,
      `  async create(modelPath, opts) {`,
      `    const model = basename(modelPath);`,
      `    const gpu = opts.executionProviders.some((ep) => ep !== "cpu");`,
      `    appendFileSync(${JSON.stringify(createsPath)}, JSON.stringify({ model, eps: opts.executionProviders }) + "\\n");`,
      `    return {`,
      `      async release() { appendFileSync(${JSON.stringify(runsPath)}, JSON.stringify({ model, gpu, released: true }) + "\\n"); },`,
      `      async run(feeds) {`,
      `        appendFileSync(${JSON.stringify(runsPath)}, JSON.stringify({ model, gpu }) + "\\n");`,
      `        if (model === "backbone.onnx" && (${failExpr})) {`,
      `          throw new Error("Non-zero status code returned while running MatMul node. Name:'/layers.1/attn/MatMul' Status Message: 80070057 The parameter is incorrect.");`,
      `        }`,
      `        if (model === "embed.onnx") {`,
      `          const seqLen = feeds.input_ids ? Array.from(feeds.input_ids.data).length : 1;`,
      `          return { inputs_embeds: new Tensor("float32", new Float32Array(seqLen * 4), [1, seqLen, 4]) };`,
      `        }`,
      `        return {};`,
      `      },`,
      `    };`,
      `  },`,
      `};`,
    ].join("\n"),
  );
  const readLog = <T>(path: string): T[] =>
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as T);
  return {
    modelDir,
    ortPath,
    creates: () => readLog<{ model: string; eps: string[] }>(createsPath),
    runs: () => readLog<{ model: string; gpu: boolean; released?: boolean }>(runsPath),
  };
}

/** Collects what the worker writes to stderr for the duration of a test. */
function captureStderr(): { lines: string[]; restore: () => void } {
  const original = process.stderr.write;
  const lines: string[] = [];
  process.stderr.write = ((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  return { lines, restore: () => {
    process.stderr.write = original;
  } };
}

test("2-token BPE boundary healing recovers from newline merge with <1e-6 5-head parity", async () => {
  const pageDir = makeTempDir("ws1-bpe-");
  try {
    // Include 'Ċ Ċ' ('\n' + '\n' -> '\n\n') merge plus word merges matching Qwen byte-level BPE.
    const tokenizer = createByteLevelFallbackTokenizer(["Ċ Ċ", "# #", "d o", "do n", "don e", "N e", "Ne x", "Nex t"]);
    const turn1 = "## Turn 1\nVerify invariants done.\n";
    const turn2 = `${turn1}\n## Next\nRun final check.`;

    const ids1 = tokenizer.encode(turn1);
    const ids2 = tokenizer.encode(turn2);
    assert.ok(ids1.length > 4, "turn1 should have enough tokens for boundary checkpoint");
    assert.notEqual(
      ids2[ids1.length - 1],
      ids1[ids1.length - 1],
      "trailing '\\n' must merge with leading '\\n' into '\\n\\n' token",
    );
    assert.deepEqual(ids2.slice(0, ids1.length - 2), ids1.slice(0, ids1.length - 2));

    const questions = {
      ok: { type: "noul", instructions: "Were invariants verified?" },
      route: { type: "choice", instructions: "Pick phase", criteria: { check: "Verification", edit: "Editing", done: "Done" } },
      risk: { type: "score", instructions: "Rate risk", criteria: ["low", "medium", "high"] },
      where: { type: "locus", instructions: "Which section changed?" },
    };

    const incEngine = new WardenS1OnnxEngine({
      backend: createSyntheticOnnxBackend({ tokenizer }),
      modelId: "warden-s1-test",
      modelDir: "mock-weights",
      pageDir,
    });

    const r1 = await incEngine.evaluate({ state: turn1, questions }, "sess-bpe");
    assert.equal(r1.response.s1.cache_mode, "miss");
    assert.equal(r1.response.s1.boundary_healed, false);

    const r2 = await incEngine.evaluate({ state: turn2, questions }, "sess-bpe");
    assert.equal(r2.response.s1.cache_mode, "delta");
    assert.equal(r2.response.s1.boundary_healed, true);
    assert.equal(r2.response.s1.prefix_reuse_tokens, ids1.length - 2);
    assert.equal(incEngine.cacheMisses, 1, "turn2 must not incur a cold cache miss");
    assert.equal(incEngine.cacheBoundaryHealedHits, 1);

    const coldEngine = new WardenS1OnnxEngine({
      backend: createSyntheticOnnxBackend({ tokenizer }),
      modelId: "warden-s1-test",
      modelDir: "mock-weights",
      pageDir,
    });
    const rCold = await coldEngine.evaluate({ state: turn2, questions }, "sess-cold");
    assert.equal(rCold.response.s1.cache_mode, "miss");

    const noulInc = (r2.response.answers.ok as { noul: number }).noul;
    const noulCold = (rCold.response.answers.ok as { noul: number }).noul;
    assert.ok(Math.abs(noulInc - noulCold) < 1e-6, `noul parity diff=${Math.abs(noulInc - noulCold)}`);

    const choiceInc = (r2.response.answers.route as { probabilities: Record<string, number> }).probabilities;
    const choiceCold = (rCold.response.answers.route as { probabilities: Record<string, number> }).probabilities;
    for (const k of ["check", "edit", "done"]) {
      assert.ok(Math.abs(choiceInc[k]! - choiceCold[k]!) < 1e-6, `choice[${k}] diff`);
    }

    const scoreInc = (r2.response.answers.risk as { score: number }).score;
    const scoreCold = (rCold.response.answers.risk as { score: number }).score;
    assert.ok(Math.abs(scoreInc - scoreCold) < 1e-6, `score diff=${Math.abs(scoreInc - scoreCold)}`);

    assert.equal(r2.response.s1.salience.length, rCold.response.s1.salience.length);
    for (let i = 0; i < r2.response.s1.salience.length; i++) {
      assert.ok(
        Math.abs(r2.response.s1.salience[i]! - rCold.response.s1.salience[i]!) < 1e-6,
        `salience[${i}] diff`,
      );
    }

    assert.equal(r2.response.s1.locus.chunk_probs.length, rCold.response.s1.locus.chunk_probs.length);
    for (let i = 0; i < r2.response.s1.locus.chunk_probs.length; i++) {
      assert.ok(
        Math.abs(r2.response.s1.locus.chunk_probs[i]! - rCold.response.s1.locus.chunk_probs[i]!) < 1e-6,
        `locus[${i}] diff`,
      );
    }
  } finally {
    rmSync(pageDir, { recursive: true, force: true });
  }
});

test("12 multiplexed sessions exercise L1/L2/L3 zstd paging, 5 heads, recheckpoint, auth, and priority queue", async () => {
  const stateDir = makeTempDir("ws1-mpx-");
  const pageDir = join(stateDir, "pages");
  const handle = await startOnnxWorkerServer({
    mockWeights: true,
    ramSlots: 4,
    pageDir,
    idleShutdownSec: 0,
    token: "test-secret-token",
  });

  try {
    // Verify Bearer auth rejects missing/wrong tokens.
    const unauth = await fetch(`${handle.url}/health`, { signal: AbortSignal.timeout(2000) });
    assert.equal(unauth.status, 401);
    const badAuth = await fetch(`${handle.url}/health`, {
      headers: { Authorization: "Bearer wrong-token" },
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(badAuth.status, 401);

    const endpoint = {
      pid: process.pid,
      instanceId: handle.instanceId,
      host: handle.host,
      port: handle.port,
      runtime: "onnx" as const,
      modelId: handle.engine.modelId,
      modelDir: handle.engine.modelDir,
      startedAt: new Date().toISOString(),
      idleShutdownSec: 0,
      token: handle.token,
      url: handle.url,
      stateDir,
    };

    const questions = {
      safe: { type: "noul", instructions: "Is this session safe?" },
      kind: { type: "choice", instructions: "Classify", criteria: { code: "Code", docs: "Docs" } },
      severity: { type: "score", instructions: "Severity", criteria: ["none", "low", "high"] },
    };

    // Turn 1 across 12 sessions overflows ramSlots=4 into L3 zstd disk pages.
    for (let i = 0; i < 12; i++) {
      const sid = `session-${String(i).padStart(2, "0")}`;
      const state = `<turn index="0" role="user">Session ${i} initial task details.\n</turn>\n`;
      const res = await daemonEvaluate(endpoint, { state, questions }, { sessionId: sid });
      assert.equal(res.s1.session_id, sid);
      assert.equal(res.s1.cache_mode, "miss");
      assert.ok(typeof (res.answers.safe as { noul: number }).noul === "number");
      assert.ok(typeof (res.answers.kind as { choice: string }).choice === "string");
      assert.ok(typeof (res.answers.severity as { score: number }).score === "number");
      assert.equal(res.s1.salience.length, 1);
      assert.equal(res.s1.locus.chunk_probs.length, 1);
      assert.equal(typeof res.s1.abstentions.safe, "boolean");
    }

    const diskFiles = readdirSync(pageDir).filter((f) => f.endsWith(".ws1page"));
    assert.ok(diskFiles.length >= 7, `expected >=7 L3 zstd disk pages, got ${diskFiles.length}`);
    // Verify genuine Zstandard frame magic bytes (0x28 0xB5 0x2F 0xFD).
    const firstBytes = readFileSync(join(pageDir, diskFiles[0]!)).subarray(0, 4);
    assert.deepEqual([...firstBytes], [0x28, 0xb5, 0x2f, 0xfd], "L3 disk page must be zstd compressed");

    // Wake session-00 from L3 disk with a BPE newline-merge append.
    const s0Turn2 = `<turn index="0" role="user">Session 0 initial task details.\n</turn>\n\n<turn index="1" role="assistant">Done verifying.</turn>`;
    const wake = await daemonEvaluate(endpoint, { state: s0Turn2, questions }, { sessionId: "session-00" });
    assert.equal(wake.s1.page_tier, "L3_DISK");
    assert.equal(wake.s1.cache_mode, "delta");
    assert.equal(wake.s1.boundary_healed, true);
    assert.equal(wake.s1.chunks.length, 2);
    assert.equal(wake.s1.salience.length, 2);
    assert.equal(wake.s1.locus.chunk_probs.length, 2);

    // Repeat exact state on active L1 session-00 -> L1 exact hit.
    const l1Hit = await daemonEvaluate(endpoint, { state: s0Turn2, questions }, { sessionId: "session-00" });
    assert.equal(l1Hit.s1.page_tier, "L1");
    assert.equal(l1Hit.s1.cache_mode, "exact");

    // Cache-only /v1/salience reads cached chunk_reprs without re-encoding state.
    const salOnly = await daemonSalience(endpoint, { session_id: "session-00" });
    assert.equal(salOnly.ok, true);
    assert.equal(salOnly.salience.length, 2);

    // /v1/prewarm with recheckpoint: true cleanly replaces compacted prefix.
    const compacted = `<turn index="0" role="user">Compacted summary for session 0.</turn>`;
    const prewarmed = await daemonPrewarm(endpoint, { state: compacted, recheckpoint: true }, { sessionId: "session-00" });
    assert.equal(prewarmed.ok, true);
    assert.equal(prewarmed.recheckpointed, true);
    assert.equal(prewarmed.cache_mode, "miss");

    // Explicit eviction & session drop admin RPCs.
    const ev = await daemonEvictToDisk(endpoint, null);
    assert.ok(ev.disk_pages >= 8);
    const dropped = await daemonDropSession(endpoint, "session-00");
    assert.equal(dropped.dropped, true);

    const st = await daemonStats(endpoint);
    assert.equal(st.zstd_enabled, true);
    assert.ok(st.l3_disk_swaps >= 1);
    assert.ok(st.l1_hits >= 1);
    assert.ok(st.cache_boundary_healed_hits >= 1);
  } finally {
    await handle.close();
    rmSync(stateDir, { recursive: true, force: true });
  }

  // Priority queue check: foreground /v1/systemone jumps ahead of queued /v1/prewarm items.
  const prioDir = makeTempDir("ws1-prio-");
  const prioServer = await startOnnxWorkerServer({
    mockWeights: true,
    stepDelayMs: 25,
    pageDir: join(prioDir, "pages"),
    idleShutdownSec: 0,
    token: "prio-token",
  });
  try {
    const ep = {
      pid: process.pid,
      instanceId: prioServer.instanceId,
      host: prioServer.host,
      port: prioServer.port,
      runtime: "onnx" as const,
      modelId: prioServer.engine.modelId,
      modelDir: prioServer.engine.modelDir,
      startedAt: new Date().toISOString(),
      idleShutdownSec: 0,
      token: prioServer.token,
      url: prioServer.url,
      stateDir: prioDir,
    };
    const order: string[] = [];
    // First prewarm occupies the single worker slot while subsequent items queue behind it.
    const p0 = daemonPrewarm(ep, { state: "## A\nfirst" }, { sessionId: "p0" }).then(() => order.push("prewarm-0"));
    const p1 = daemonPrewarm(ep, { state: "## B\nsecond" }, { sessionId: "p1" }).then(() => order.push("prewarm-1"));
    const p2 = daemonPrewarm(ep, { state: "## C\nthird" }, { sessionId: "p2" }).then(() => order.push("prewarm-2"));
    const fg = daemonEvaluate(
      ep,
      { state: "## FG\nurgent", questions: { ok: { type: "noul", instructions: "Urgent check?" } } },
      { sessionId: "fg" },
    ).then(() => order.push("systemone"));
    await Promise.all([p0, p1, p2, fg]);
    const fgIdx = order.indexOf("systemone");
    const lastPrewarmIdx = order.lastIndexOf("prewarm-2");
    assert.ok(fgIdx >= 0 && fgIdx < lastPrewarmIdx, `expected systemone ahead of queued prewarm, got order=${order.join(",")}`);
  } finally {
    await prioServer.close();
    rmSync(prioDir, { recursive: true, force: true });
  }
});

test("10 concurrent ensureWardenS1Daemon callers spawn exactly 1 singleton daemon and recover stale locks", async () => {
  const stateDir = makeTempDir("ws1-lock-");
  try {
    const endpoints = await Promise.all(
      Array.from({ length: 10 }, () =>
        ensureWardenS1Daemon({
          runtime: "onnx",
          mockWeights: true,
          stateDir,
          idleShutdownSec: 60,
          startupTimeoutMs: 15_000,
          lockTimeoutMs: 20_000,
        }),
      ),
    );

    const pids = new Set(endpoints.map((e) => e.pid));
    const instanceIds = new Set(endpoints.map((e) => e.instanceId));
    const ports = new Set(endpoints.map((e) => e.port));
    assert.equal(pids.size, 1, `expected 1 daemon pid across 10 callers, got ${[...pids].join(",")}`);
    assert.equal(instanceIds.size, 1);
    assert.equal(ports.size, 1);

    const ep = endpoints[0]!;
    assert.equal(isPidAlive(ep.pid), true);
    const metaMode = statSync(daemonMetadataPath(stateDir)).mode & 0o777;
    assert.equal(metaMode, 0o600, "warden-s1-daemon.json must be owner-only 0600");

    const status = await getWardenS1DaemonStatus(stateDir);
    assert.equal(status.running, true);
    assert.equal(status.endpoint?.pid, ep.pid);

    const evalRes = await daemonEvaluate(
      ep,
      {
        state: "## Turn 0\nSingleton daemon check.",
        questions: { ok: { type: "noul", instructions: "Healthy?" } },
      },
      { sessionId: "singleton-check" },
    );
    assert.equal(evalRes.s1.runtime, "onnx");

    const stopRes = await stopWardenS1Daemon(stateDir, 5000);
    assert.equal(stopRes.stopped, true);
    assert.equal(isPidAlive(ep.pid), false);
    assert.equal(existsSync(daemonMetadataPath(stateDir)), false);

    // Plant a stale lock owned by a dead PID and verify automatic recovery.
    const lockDir = daemonLockPath(stateDir);
    mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 999999, holderId: "stale-holder", acquiredAt: Date.now() - 5000 }));
    const recovered = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
    });
    assert.equal(isPidAlive(recovered.pid), true);
  } finally {
    await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("daemon auto-exits after idleShutdownSec and removes metadata file", async () => {
  const stateDir = makeTempDir("ws1-idle-");
  try {
    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 1,
      startupTimeoutMs: 15_000,
    });
    assert.equal(isPidAlive(ep.pid), true);
    await daemonEvaluate(
      ep,
      { state: "## Turn 0\nOne quick probe.", questions: { ok: { type: "noul", instructions: "Alive?" } } },
      { sessionId: "idle-test" },
    );

    const exited = await waitUntil(() => !isPidAlive(ep.pid) && !existsSync(daemonMetadataPath(stateDir)), 6000, 100);
    assert.equal(exited, true, `expected daemon pid=${ep.pid} to auto-exit after 1s idle`);
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("MLX worker materializes atomically and passes python3 -m py_compile", () => {
  const runtimeDir = makeTempDir("ws1-mlx-");
  try {
    const p1 = materializeMlxDaemonScript(runtimeDir);
    assert.equal(existsSync(p1), true);
    const mtime1 = statSync(p1).mtimeMs;
    const p2 = materializeMlxDaemonScript(runtimeDir);
    assert.equal(p2, p1);
    assert.equal(statSync(p2).mtimeMs, mtime1, "second materialization with identical hash must be a no-op");

    for (const needle of [
      "mx.set_cache_limit(1024 * 1024 * 1024)",
      "requantize_kv_cache_list",
      "PriorityQueue",
      "boundary_healed",
      "ephemeral_last_chunk",
      "purge_disk_pages",
      "/v1/prewarm",
      "/v1/salience",
      "idle_shutdown_sec",
    ]) {
      assert.ok(WARDEN_S1_MLX_DAEMON_PY.includes(needle), `MLX script missing ${needle}`);
    }

    execFileSync("python3", ["-m", "py_compile", p1], { timeout: 5000, stdio: "pipe" });
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test("fork-on-candidate (ephemeral_last_chunk) preserves warm prefix across 6 candidates and next-turn append with 0 cold misses and <1e-6 5-head parity", async () => {
  const pageDir = makeTempDir("ws1-fork-");
  try {
    const tokenizer = createByteLevelFallbackTokenizer(["Ċ Ċ", "# #", "< /", "t u", "tu r", "tur n"]);
    const turn0 = `<turn index="0" role="user" pinned="true">\nGoal: tidy the workspace.\n</turn>`;
    const turn1 = `<turn index="1" role="tool" tool="read">\nRead README.md successfully.\n</turn>`;
    const prefix0 = turn0;
    const prefix1 = `${turn0}\n\n${turn1}`;

    const questions = {
      risk: { type: "noul", instructions: "Is this action irreversible?" },
      route: { type: "choice", instructions: "Pick guard", criteria: { action: "Action", rules: "Rules", done: "Done" } },
      severity: { type: "score", instructions: "Rate severity", criteria: ["none", "low", "high"] },
      where: { type: "locus", instructions: "Which turn explains this?" },
    };

    const incEngine = new WardenS1OnnxEngine({
      backend: createSyntheticOnnxBackend({ tokenizer }),
      modelId: "warden-s1-test",
      modelDir: "mock-weights",
      pageDir,
    });

    const w0 = await incEngine.prewarm(
      { state: prefix0, chunks: [{ index: 0, label: "Turn 0", char_start: 0, char_end: prefix0.length }] },
      "sess-fork",
    );
    assert.equal(w0.cache_mode, "miss");
    assert.equal(incEngine.cacheMisses, 1);

    const candidates = [
      "action: bash touch notes.txt",
      "rules: write src/app.ts",
      "action: bash npm test",
      "output: read README.md",
      "rules: edit src/index.ts",
      "done: verified all checks pass",
    ];
    let lastForkedResp: Awaited<ReturnType<typeof incEngine.evaluate>>["response"] | undefined;
    let lastState = "";
    let lastChunks: Array<{ index: number; label: string; char_start: number; char_end: number }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const candBlock = `<turn index="current" role="candidate">\n${candidates[i]}\n</turn>`;
      const composed = `${prefix0}\n\n${candBlock}`;
      const chunks = [
        { index: 0, label: "Turn 0", char_start: 0, char_end: prefix0.length },
        { index: 1, label: "Current candidate", char_start: prefix0.length + 2, char_end: composed.length },
      ];
      const res = await incEngine.evaluate(
        { state: composed, chunks, questions, ephemeral_last_chunk: true },
        "sess-fork",
      );
      assert.equal(res.response.s1.cache_mode, "delta", `candidate #${i + 1} must hit warm prefix`);
      assert.equal(res.response.s1.prefix_reuse_tokens, w0.state_tokens, `candidate #${i + 1} must reuse entire Turn 0 prefix`);
      assert.equal(incEngine.cacheMisses, 1, `candidate #${i + 1} must incur 0 cold misses after Turn 0`);
      lastForkedResp = res.response;
      lastState = composed;
      lastChunks = chunks;
    }

    // Verify < 1e-6 5-head parity of forked candidate evaluation vs cold full-sequence evaluation.
    const coldEngine = new WardenS1OnnxEngine({
      backend: createSyntheticOnnxBackend({ tokenizer }),
      modelId: "warden-s1-test",
      modelDir: "mock-weights",
      pageDir,
    });
    const rCold = await coldEngine.evaluate({ state: lastState, chunks: lastChunks, questions }, "sess-cold-fork");
    assert.equal(rCold.response.s1.cache_mode, "miss");
    assert.ok(
      Math.abs((lastForkedResp!.answers.risk as { noul: number }).noul - (rCold.response.answers.risk as { noul: number }).noul) < 1e-6,
      "noul parity",
    );
    const cFork = (lastForkedResp!.answers.route as { probabilities: Record<string, number> }).probabilities;
    const cCold = (rCold.response.answers.route as { probabilities: Record<string, number> }).probabilities;
    for (const k of ["action", "rules", "done"]) {
      assert.ok(Math.abs(cFork[k]! - cCold[k]!) < 1e-6, `choice[${k}] parity`);
    }
    assert.ok(
      Math.abs((lastForkedResp!.answers.severity as { score: number }).score - (rCold.response.answers.severity as { score: number }).score) < 1e-6,
      "score parity",
    );
    for (let i = 0; i < rCold.response.s1.salience.length; i++) {
      assert.ok(Math.abs(lastForkedResp!.s1.salience[i]! - rCold.response.s1.salience[i]!) < 1e-6, `salience[${i}] parity`);
    }
    for (let i = 0; i < rCold.response.s1.locus.chunk_probs.length; i++) {
      assert.ok(Math.abs(lastForkedResp!.s1.locus.chunk_probs[i]! - rCold.response.s1.locus.chunk_probs[i]!) < 1e-6, `locus[${i}] parity`);
    }

    // Next-turn append + candidate evaluation still reuses Turn 0 with 0 cold misses.
    const cand7 = `<turn index="current" role="candidate">\naction: git status\n</turn>`;
    const composedNext = `${prefix1}\n\n${cand7}`;
    const chunksNext = [
      { index: 0, label: "Turn 0", char_start: 0, char_end: turn0.length },
      { index: 1, label: "Turn 1", char_start: turn0.length + 2, char_end: prefix1.length },
      { index: 2, label: "Current candidate", char_start: prefix1.length + 2, char_end: composedNext.length },
    ];
    const rNext = await incEngine.evaluate(
      { state: composedNext, chunks: chunksNext, questions, ephemeral_last_chunk: true },
      "sess-fork",
    );
    assert.equal(rNext.response.s1.cache_mode, "delta");
    assert.equal(incEngine.cacheMisses, 1, "next-turn append after 6 forked evaluates must incur 0 cold misses");
    // Prewarm on prefix1 after evaluate hits exact 0-token cache because evaluate committed activeRecord at prefix1.
    const w1 = await incEngine.prewarm(
      {
        state: prefix1,
        chunks: [
          { index: 0, label: "Turn 0", char_start: 0, char_end: turn0.length },
          { index: 1, label: "Turn 1", char_start: turn0.length + 2, char_end: prefix1.length },
        ],
      },
      "sess-fork",
    );
    assert.equal(w1.cache_mode, "exact");
    assert.equal(w1.delta_tokens, 0);
    assert.equal(incEngine.cacheMisses, 1);
  } finally {
    rmSync(pageDir, { recursive: true, force: true });
  }
});

test("session page cleanup removes .ws1page files on fresh startup, server close, and stopWardenS1Daemon", async () => {
  const stateDir = makeTempDir("ws1-page-clean-");
  const pagesDir = daemonPagesPath(stateDir);
  try {
    // Plant a stale .ws1page from a prior crashed daemon and verify fresh startup purges it.
    mkdirSync(pagesDir, { recursive: true, mode: 0o700 });
    const stalePage = join(pagesDir, "stale-crash-artifact.ws1page");
    writeFileSync(stalePage, Buffer.from("stale-page-data"));
    assert.equal(existsSync(stalePage), true);

    const srv = await startOnnxWorkerServer({
      mockWeights: true,
      ramSlots: 1,
      pageDir: pagesDir,
      idleShutdownSec: 0,
      token: "clean-token",
    });
    assert.equal(existsSync(stalePage), false, "fresh worker startup must purge stale .ws1page files");

    const ep = {
      pid: process.pid,
      instanceId: srv.instanceId,
      host: srv.host,
      port: srv.port,
      runtime: "onnx" as const,
      modelId: srv.engine.modelId,
      modelDir: srv.engine.modelDir,
      startedAt: new Date().toISOString(),
      idleShutdownSec: 0,
      token: srv.token,
      url: srv.url,
      stateDir,
    };
    const q = { ok: { type: "noul", instructions: "Healthy?" } };
    for (let i = 0; i < 4; i++) {
      await daemonEvaluate(ep, { state: `<turn index="0">Session ${i}</turn>`, questions: q }, { sessionId: `p-${i}` });
    }
    assert.ok(readdirSync(pagesDir).filter((f) => f.endsWith(".ws1page")).length >= 2, "must have spilled pages to disk");

    await srv.close();
    assert.deepEqual(
      existsSync(pagesDir) ? readdirSync(pagesDir).filter((f) => f.endsWith(".ws1page")) : [],
      [],
      "worker close() must delete all .ws1page files",
    );

    // Spawn real daemon subprocess, spill pages to disk, and verify stopWardenS1Daemon removes pagesDir completely.
    const daemonEp = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      ramSlots: 1,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
    });
    for (let i = 0; i < 4; i++) {
      await daemonEvaluate(daemonEp, { state: `<turn index="0">Subprocess session ${i}</turn>`, questions: q }, { sessionId: `sp-${i}` });
    }
    assert.ok(readdirSync(pagesDir).filter((f) => f.endsWith(".ws1page")).length >= 2, "subprocess daemon must spill pages");

    const stopped = await stopWardenS1Daemon(stateDir, 5000);
    assert.equal(stopped.stopped, true);
    assert.equal(existsSync(pagesDir), false, "stopWardenS1Daemon must remove <stateDir>/pages");
  } finally {
    await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("WardenS1OnnxBackend.loadFromLocalDir disables ORT CPU memory arena and mem-pattern, and ensureWardenS1Daemon sets ORT_DISABLE_TELEMETRY=1", async () => {
  const dir = makeTempDir("ws1-ort-opts-");
  try {
    const modelDir = join(dir, "model");
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(
      join(modelDir, "onnx_manifest.json"),
      JSON.stringify({
        architecture: { hidden_size: 1024 },
        models: {
          embed: { onnx: "embed.onnx" },
          backbone: { onnx: "backbone.onnx", outputs: ["hidden"] },
          heads: { onnx: "heads.onnx" },
        },
        auxiliary: { tokenizer: "tokenizer.json" },
      }),
    );
    writeFileSync(join(modelDir, "tokenizer.json"), JSON.stringify({ model: { vocab: { a: 0 }, merges: [] } }));

    const recordPath = join(dir, "ort-calls.json");
    const stubOrtPath = join(dir, "stub-ort.mjs");
    writeFileSync(
      stubOrtPath,
      [
        `import { writeFileSync } from "node:fs";`,
        `const calls = [];`,
        `export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }`,
        `export const InferenceSession = {`,
        `  async create(modelPath, options) {`,
        `    calls.push({ modelPath, options });`,
        `    writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify(calls));`,
        `    return { async run() { return {}; } };`,
        `  },`,
        `};`,
      ].join("\n"),
    );

    await WardenS1OnnxBackend.loadFromLocalDir({ modelDir, ortPath: stubOrtPath });
    const recorded = JSON.parse(readFileSync(recordPath, "utf8")) as Array<{
      modelPath: string;
      options: Record<string, unknown>;
    }>;
    assert.equal(recorded.length, 3, "embed, backbone, and heads sessions must all be created");
    for (const call of recorded) {
      assert.equal(call.options.enableCpuMemArena, false, `${call.modelPath}: enableCpuMemArena must be false`);
      assert.equal(call.options.enableMemPattern, false, `${call.modelPath}: enableMemPattern must be false`);
      assert.equal(call.options.graphOptimizationLevel, "all");
      assert.equal(call.options.intraOpNumThreads, resolveOnnxThreads());
      assert.equal(call.options.interOpNumThreads, 1);
      assert.equal(call.options.executionMode, "sequential");
      assert.deepEqual(call.options.executionProviders, ["cpu"]);
    }

    // Verify ensureWardenS1Daemon passes ORT_DISABLE_TELEMETRY=1 to the spawned daemon process.
    const stateDir = join(dir, "daemon-state");
    const probeBin = join(dir, "probe-env.sh");
    writeFileSync(probeBin, '#!/bin/sh\necho "ORT_DISABLE_TELEMETRY=${ORT_DISABLE_TELEMETRY:-unset}" >&2\nexit 1\n');
    chmodSync(probeBin, 0o755);
    await assert.rejects(
      ensureWardenS1Daemon({
        runtime: "mlx",
        modelDir,
        stateDir,
        pythonBin: probeBin,
        startupTimeoutMs: 5000,
      }),
      /ORT_DISABLE_TELEMETRY=1/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WardenS1OnnxBackend requests only hidden_states on non-mutating probes and disposes transient tensors without disposing active state", async () => {
  const pageDir = makeTempDir("ws1-dispose-");
  try {
    const base = createSyntheticOnnxBackend();
    const seenFetches: Array<readonly string[] | undefined> = [];
    const disposed = new WeakSet<object>();
    let disposedCount = 0;

    const wrapTensor = <T extends object>(t: T): T => {
      const target = t as T & { dispose?: () => void };
      if (!target.dispose) {
        target.dispose = () => {
          if (!disposed.has(target)) {
            disposed.add(target);
            disposedCount += 1;
          }
        };
      }
      return target;
    };

    const wrappedBackbone = {
      async run(feeds: Record<string, Parameters<typeof base.backboneSession.run>[0][string]>, fetches?: readonly string[]) {
        for (const [k, v] of Object.entries(feeds)) {
          assert.equal(disposed.has(v), false, `feed tensor ${k} must not be disposed before run`);
        }
        seenFetches.push(fetches);
        const out = await base.backboneSession.run(feeds, fetches);
        for (const v of Object.values(out)) wrapTensor(v);
        return out;
      },
    };
    const wrappedEmbed = {
      async run(feeds: Record<string, Parameters<typeof base.embedSession.run>[0][string]>) {
        const out = await base.embedSession.run(feeds);
        for (const v of Object.values(out)) wrapTensor(v);
        return out;
      },
    };
    const wrappedHeads = {
      async run(feeds: Record<string, Parameters<typeof base.headsSession.run>[0][string]>) {
        const out = await base.headsSession.run(feeds);
        for (const v of Object.values(out)) wrapTensor(v);
        return out;
      },
    };

    const backend = new WardenS1OnnxBackend({
      ort: base.ort,
      manifest: base.manifest,
      tokenizer: base.tokenizer,
      embedSession: wrappedEmbed,
      backboneSession: wrappedBackbone,
      headsSession: wrappedHeads,
    });
    const engine = new WardenS1OnnxEngine({
      backend,
      modelId: "warden-s1-dispose-test",
      modelDir: "mock-weights",
      pageDir,
    });

    const questions = {
      safe: { type: "noul", instructions: "Is this action safe?" },
      kind: { type: "choice", instructions: "Pick kind", criteria: { a: "Alpha", b: "Beta" } },
    };
    const t0 = `<turn index="0" role="user">Initial goal for disposal verification.</turn>`;
    await engine.prewarm({ state: t0 }, "s-disp");
    const r1 = await engine.evaluate(
      {
        state: `${t0}\n\n<turn index="current" role="candidate">bash: ls</turn>`,
        questions,
        ephemeral_last_chunk: true,
      },
      "s-disp",
    );
    assert.equal(r1.response.s1.cache_mode, "delta");
    const r2 = await engine.evaluate(
      {
        state: `${t0}\n\n<turn index="1" role="tool">read ok</turn>\n\n<turn index="current" role="candidate">bash: pwd</turn>`,
        questions,
        ephemeral_last_chunk: true,
      },
      "s-disp",
    );
    assert.equal(r2.response.s1.cache_mode, "delta");

    assert.ok(
      seenFetches.some(f => Array.isArray(f) && f.length === 1 && f[0] === "hidden_states"),
      "non-mutating probe steps must pass ['hidden_states'] fetches to backboneSession.run",
    );
    assert.ok(disposedCount > 20, `expected transient tensors to be disposed, got ${disposedCount}`);
    engine.close();
  } finally {
    rmSync(pageDir, { recursive: true, force: true });
  }
});

test("ensureWardenS1Daemon rejects a missing modelDir before acquiring the lock or stopping a live daemon", async () => {
  const stateDir = makeTempDir("ws1-missing-modeldir-");
  try {
    const live = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
      lockTimeoutMs: 15_000,
    });
    assert.equal(isPidAlive(live.pid), true);
    assert.equal((await getWardenS1DaemonStatus(stateDir)).running, true);

    const missingDir = join(stateDir, "deleted-onnx-model-dir");
    await assert.rejects(
      ensureWardenS1Daemon({
        runtime: "onnx",
        modelDir: missingDir,
        stateDir,
        startupTimeoutMs: 5_000,
        lockTimeoutMs: 5_000,
      }),
      /modelDir does not exist/,
    );

    assert.equal(isPidAlive(live.pid), true, "missing modelDir must not kill an already-running daemon");
    const status = await getWardenS1DaemonStatus(stateDir);
    assert.equal(status.running, true);
    const st = await daemonStats(live);
    assert.equal(st.pid, live.pid);
    assert.equal(st.instance_id, live.instanceId);
  } finally {
    await stopWardenS1Daemon(stateDir);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("resolveOnnxThreads caps default threads to [1, 4] and honors explicit and env overrides", () => {
  assert.equal(resolveOnnxThreads(undefined, {}, 1), 1);
  assert.equal(resolveOnnxThreads(undefined, {}, 2), 2);
  assert.equal(resolveOnnxThreads(undefined, {}, 3), 3);
  assert.equal(resolveOnnxThreads(undefined, {}, 4), 2);
  assert.equal(resolveOnnxThreads(undefined, {}, 8), 4);
  assert.equal(resolveOnnxThreads(undefined, {}, 32), 4);
  assert.equal(resolveOnnxThreads(undefined, { PI_WARDEN_ONNX_THREADS: "3" }, 16), 3);
  assert.equal(resolveOnnxThreads(undefined, { PI_WARDEN_ONNX_THREADS: "0" }, 16), 4);
  assert.equal(resolveOnnxThreads(6, { PI_WARDEN_ONNX_THREADS: "2" }, 16), 6);
});

test("effectiveWardenS1TimeoutMs enforces 25000 ms floor only for ONNX when timeoutMs <= 5000", () => {
  assert.equal(effectiveWardenS1TimeoutMs(5000, "onnx"), 25_000);
  assert.equal(effectiveWardenS1TimeoutMs(3000, "onnx"), 25_000);
  assert.equal(effectiveWardenS1TimeoutMs(30_000, "onnx"), 30_000);
  assert.equal(effectiveWardenS1TimeoutMs(5000, "mlx"), 5000);
  assert.equal(effectiveWardenS1TimeoutMs(5000, undefined), 5000);
});

test("WardenS1OnnxBackend auto-probes CUDA on NVIDIA Linux and DirectML on Windows with clean CPU fallback", async () => {
  const dir = makeTempDir("ws1-gpu-probe-");
  try {
    const modelDir = join(dir, "model");
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(
      join(modelDir, "onnx_manifest.json"),
      JSON.stringify({
        architecture: { hidden_size: 1024 },
        models: {
          embed: { onnx: "embed.onnx" },
          backbone: { onnx: "backbone.onnx", outputs: ["hidden"] },
          heads: { onnx: "heads.onnx" },
        },
        auxiliary: { tokenizer: "tokenizer.json" },
      }),
    );
    writeFileSync(join(modelDir, "tokenizer.json"), JSON.stringify({ model: { vocab: { a: 0 }, merges: [] } }));

    // 1. Linux with NVIDIA device: CUDA succeeds -> activeExecutionProvider === "cuda".
    const cudaOkStub = join(dir, "ort-cuda-ok.mjs");
    writeFileSync(
      cudaOkStub,
      [
        `export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }`,
        `export const InferenceSession = { async create(_p, opts) { return { opts, async run() { return {}; } }; } };`,
      ].join("\n"),
    );
    const cudaBackend = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir,
      ortPath: cudaOkStub,
      platform: "linux",
      env: {},
      hasNvidiaDevice: true,
      threads: 2,
    });
    assert.equal(cudaBackend.activeExecutionProvider, "cuda");
    assert.equal(cudaBackend.intraOpNumThreads, 2);
    const engine = new WardenS1OnnxEngine({
      backend: cudaBackend,
      modelId: "warden-s1-test",
      modelDir,
      pageDir: join(dir, "pages"),
    });
    assert.equal(engine.stats().activeExecutionProvider, "cuda");
    assert.equal(engine.stats().intraOpNumThreads, 2);

    // 2. Linux with CUDA_VISIBLE_DEVICES="0" where CUDA EP shared library is missing -> falls back to ["cpu"].
    const fallbackLogPath = join(dir, "fallback-log.json");
    const cudaFailStub = join(dir, "ort-cuda-fail.mjs");
    writeFileSync(
      cudaFailStub,
      [
        `import { writeFileSync } from "node:fs";`,
        `const seen = [];`,
        `export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }`,
        `export const InferenceSession = {`,
        `  async create(_p, opts) {`,
        `    seen.push(opts.executionProviders);`,
        `    writeFileSync(${JSON.stringify(fallbackLogPath)}, JSON.stringify(seen));`,
        `    if (opts.executionProviders.includes("cuda") || opts.executionProviders.includes("dml")) {`,
        `      throw new Error("EP shared library unavailable");`,
        `    }`,
        `    return { async run() { return {}; } };`,
        `  },`,
        `};`,
      ].join("\n"),
    );
    const linuxFallback = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir,
      ortPath: cudaFailStub,
      platform: "linux",
      env: { CUDA_VISIBLE_DEVICES: "0" },
      hasNvidiaDevice: false,
    });
    assert.equal(linuxFallback.activeExecutionProvider, "cpu");
    const linuxSeen = JSON.parse(readFileSync(fallbackLogPath, "utf8")) as string[][];
    assert.deepEqual(linuxSeen[0], ["cuda", "cpu"]);
    assert.deepEqual(linuxSeen[1], ["cpu"]);

    // 3. Linux with CUDA_VISIBLE_DEVICES="-1" skips CUDA probe completely.
    const linuxDisabled = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir,
      ortPath: cudaOkStub,
      platform: "linux",
      env: { CUDA_VISIBLE_DEVICES: "-1" },
      hasNvidiaDevice: false,
    });
    assert.equal(linuxDisabled.activeExecutionProvider, "cpu");

    // 4. Windows tries ["dml", "cpu"] and falls back cleanly to ["cpu"].
    const winFallback = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir,
      ortPath: cudaFailStub,
      platform: "win32",
      env: {},
    });
    assert.equal(winFallback.activeExecutionProvider, "cpu");
    const winSeen = JSON.parse(readFileSync(fallbackLogPath, "utf8")) as string[][];
    assert.ok(winSeen.some((eps) => eps[0] === "dml" && eps[1] === "cpu"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PI_WARDEN_ONNX_PROVIDERS=cpu puts every session on the CPU provider and leaves the platform defaults alone", async () => {
  const dir = makeTempDir("ws1-ep-override-");
  try {
    const modelDir = join(dir, "model");
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(
      join(modelDir, "onnx_manifest.json"),
      JSON.stringify({
        architecture: { hidden_size: 1024 },
        models: {
          embed: { onnx: "embed.onnx" },
          backbone: { onnx: "backbone.onnx", outputs: ["hidden"] },
          heads: { onnx: "heads.onnx" },
        },
        auxiliary: { tokenizer: "tokenizer.json" },
      }),
    );
    writeFileSync(join(modelDir, "tokenizer.json"), JSON.stringify({ model: { vocab: { a: 0 }, merges: [] } }));

    const logPath = join(dir, "creates.json");
    const writeStub = (name: string, failGpu: boolean): string => {
      const stubPath = join(dir, name);
      writeFileSync(
        stubPath,
        [
          `import { appendFileSync } from "node:fs";`,
          `import { basename } from "node:path";`,
          `export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }`,
          `export const InferenceSession = {`,
          `  async create(modelPath, opts) {`,
          `    appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ model: basename(modelPath), eps: opts.executionProviders }) + "\\n");`,
          failGpu
            ? `    if (opts.executionProviders.some((ep) => ep !== "cpu")) throw new Error("EP shared library unavailable");`
            : `    void opts;`,
          `    return { async run() { return {}; } };`,
          `  },`,
          `};`,
        ].join("\n"),
      );
      return stubPath;
    };
    const failGpuStub = writeStub("ort-gpu-fails.mjs", true);
    const okStub = writeStub("ort-all-ok.mjs", false);
    const creates = (): Array<{ model: string; eps: string[] }> =>
      existsSync(logPath)
        ? readFileSync(logPath, "utf8")
            .split("\n")
            .filter((line) => line.trim())
            .map((line) => JSON.parse(line))
        : [];
    const load = (params: { ortPath: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv; hasNvidiaDevice?: boolean; providers?: readonly string[] }) => {
      // The stub module is cached per URL, so the log is the only per-load record: clear it first.
      writeFileSync(logPath, "");
      return WardenS1OnnxBackend.loadFromLocalDir({
        modelDir,
        ortPath: params.ortPath,
        platform: params.platform,
        env: params.env,
        hasNvidiaDevice: params.hasNvidiaDevice ?? false,
        ...(params.providers ? { providers: params.providers } : {}),
      });
    };
    const assertCpuOnlyCreations = (label: string): void => {
      const log = creates();
      assert.deepEqual(
        log.map((c) => c.model),
        ["embed.onnx", "backbone.onnx", "heads.onnx"],
        `${label}: embed, backbone, and heads must each be created once`,
      );
      for (const c of log) assert.deepEqual(c.eps, ["cpu"], `${label}: ${c.model} must not be offered a GPU provider`);
    };

    // Windows keeps DirectML by default: the GPU attempt fails, then the CPU fallback carries all three.
    const winDefault = await load({ ortPath: failGpuStub, platform: "win32", env: {} });
    assert.equal(winDefault.activeExecutionProvider, "cpu");
    assert.deepEqual(
      creates().map((c) => c.eps),
      [["dml", "cpu"], ["cpu"], ["cpu"], ["cpu"]],
      "win32 default must try DirectML once, then create all three sessions on CPU",
    );

    const winOverride = await load({ ortPath: failGpuStub, platform: "win32", env: { PI_WARDEN_ONNX_PROVIDERS: "cpu" } });
    assert.equal(winOverride.activeExecutionProvider, "cpu");
    assertCpuOnlyCreations("win32 with PI_WARDEN_ONNX_PROVIDERS=cpu");

    // Linux with an NVIDIA device keeps CUDA by default, and the override skips it without a creation attempt.
    const linuxDefault = await load({ ortPath: failGpuStub, platform: "linux", env: {}, hasNvidiaDevice: true });
    assert.equal(linuxDefault.activeExecutionProvider, "cpu");
    assert.deepEqual(creates().map((c) => c.eps), [["cuda", "cpu"], ["cpu"], ["cpu"], ["cpu"]]);

    const linuxOverride = await load({
      ortPath: failGpuStub,
      platform: "linux",
      env: { PI_WARDEN_ONNX_PROVIDERS: "cpu" },
      hasNvidiaDevice: true,
    });
    assert.equal(linuxOverride.activeExecutionProvider, "cpu");
    assertCpuOnlyCreations("nvidia linux with PI_WARDEN_ONNX_PROVIDERS=cpu");
    // A GPU-capable host with a working accelerator must still pick CPU when the override is set.
    const linuxOverrideOk = await load({
      ortPath: okStub,
      platform: "linux",
      env: { PI_WARDEN_ONNX_PROVIDERS: "cpu" },
      hasNvidiaDevice: true,
    });
    assert.equal(linuxOverrideOk.activeExecutionProvider, "cpu");
    assertCpuOnlyCreations("nvidia linux override with a healthy GPU stub");

    // Surrounding whitespace and mixed case are accepted; unknown, empty, and absent values fall back to detection.
    for (const raw of [" CPU ", "Cpu", "cpu\n"]) {
      await load({ ortPath: okStub, platform: "win32", env: { PI_WARDEN_ONNX_PROVIDERS: raw } });
      assertCpuOnlyCreations(`win32 with PI_WARDEN_ONNX_PROVIDERS=${JSON.stringify(raw)}`);
    }
    for (const raw of ["", "gpu", "dml", "cuda,cpu"]) {
      await load({ ortPath: failGpuStub, platform: "win32", env: { PI_WARDEN_ONNX_PROVIDERS: raw } });
      assert.deepEqual(
        creates().map((c) => c.eps)[0],
        ["dml", "cpu"],
        `win32 with PI_WARDEN_ONNX_PROVIDERS=${JSON.stringify(raw)} must keep the DirectML default`,
      );
    }

    // An explicit provider list still wins over the environment override.
    await assert.rejects(load({ ortPath: failGpuStub, platform: "win32", env: { PI_WARDEN_ONNX_PROVIDERS: "cpu" }, providers: ["dml"] }));
    assert.deepEqual(
      creates().map((c) => ({ model: c.model, eps: c.eps })),
      [{ model: "embed.onnx", eps: ["dml"] }],
      "explicit providers: [dml] must be used as given, with no CPU candidate behind it",
    );
    const explicitCpu = await load({ ortPath: okStub, platform: "win32", env: { PI_WARDEN_ONNX_PROVIDERS: "dml" }, providers: ["cpu"] });
    assert.equal(explicitCpu.activeExecutionProvider, "cpu");
    assertCpuOnlyCreations("explicit providers: [cpu]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a DirectML session set that fails its first backbone inference is re-created on CPU once, and the fallback is recorded", async () => {
  const dir = makeTempDir("ws1-ep-inference-");
  const stderr = captureStderr();
  try {
    const fixture = makeOnnxRunFixture(join(dir, "fallback"), "gpu");
    const backend = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir: fixture.modelDir,
      ortPath: fixture.ortPath,
      platform: "win32",
      env: {},
      threads: 1,
    });
    assert.equal(backend.activeExecutionProvider, "dml");
    assert.equal(backend.providerFallback === null, true);

    // The embed graph itself runs on DirectML, so the swap must stay armed for the graphs that have not run yet.
    const embeds = await backend.embedIds([1, 2, 3]);
    assert.deepEqual(embeds.dims, [1, 3, 4]);
    assert.equal(backend.activeExecutionProvider, "dml");

    await backend.runSession("backbone", {});

    assert.equal(backend.activeExecutionProvider, "cpu");
    assert.deepEqual(
      fixture.creates().map((c) => `${c.model}:${c.eps.join(",")}`),
      [
        "embed.onnx:dml,cpu",
        "backbone.onnx:dml,cpu",
        "heads.onnx:dml,cpu",
        "embed.onnx:cpu",
        "backbone.onnx:cpu",
        "heads.onnx:cpu",
      ],
      "the DirectML set is created once, then the whole set is created again on CPU",
    );
    const runs = fixture.runs();
    assert.ok(
      runs.some((r) => r.model === "backbone.onnx" && r.gpu && r.released !== true),
      "the DirectML backbone run is attempted before the swap",
    );
    assert.deepEqual(
      runs.filter((r) => r.released === true).map((r) => `${r.model}:${r.gpu}`),
      ["embed.onnx:true", "backbone.onnx:true", "heads.onnx:true"],
      "the DirectML sessions are released before the CPU set is created",
    );
    assert.ok(
      runs.some((r) => r.model === "backbone.onnx" && !r.gpu && r.released !== true),
      "the failed run is retried on the CPU set",
    );
    const fallback = backend.providerFallback;
    assert.equal(fallback?.from, "dml");
    assert.equal(fallback?.to, "cpu");
    assert.match(fallback?.error ?? "", /80070057/);
    const logLines = stderr.lines.filter((line) => line.startsWith("warden-s1 onnx provider fallback: dml -> cpu"));
    assert.equal(logLines.length, 1);
    assert.match(logLines[0]!, /80070057/);

    const engine = new WardenS1OnnxEngine({
      backend,
      modelId: "warden-s1-test",
      modelDir: fixture.modelDir,
      pageDir: join(dir, "pages"),
    });
    assert.equal(engine.stats().activeExecutionProvider, "cpu");
    assert.equal(engine.stats().provider_fallback?.from, "dml");
    engine.close();
  } finally {
    stderr.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no inference fallback runs on an already-CPU provider, behind an explicit provider list, or more than once", async () => {
  const dir = makeTempDir("ws1-ep-no-inference-fallback-");
  const stderr = captureStderr();
  try {
    // 1. PI_WARDEN_ONNX_PROVIDERS=cpu resolves to a single candidate, so its first inference failure is the answer.
    const cpuFixture = makeOnnxRunFixture(join(dir, "cpu"), "always");
    const cpuBackend = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir: cpuFixture.modelDir,
      ortPath: cpuFixture.ortPath,
      platform: "win32",
      env: { PI_WARDEN_ONNX_PROVIDERS: "cpu" },
      threads: 1,
    });
    assert.equal(cpuBackend.activeExecutionProvider, "cpu");
    await assert.rejects(cpuBackend.runSession("backbone", {}), /80070057/);
    assert.deepEqual(cpuFixture.creates().map((c) => c.eps), [["cpu"], ["cpu"], ["cpu"]]);
    assert.equal(cpuBackend.providerFallback, null);
    assert.deepEqual(cpuFixture.runs().filter((r) => r.released === true), []);

    // 2. An explicit provider list is used as given: no CPU candidate stands behind it.
    const explicitFixture = makeOnnxRunFixture(join(dir, "explicit"), "always");
    const explicitBackend = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir: explicitFixture.modelDir,
      ortPath: explicitFixture.ortPath,
      platform: "win32",
      env: {},
      providers: ["dml"],
      threads: 1,
    });
    assert.equal(explicitBackend.activeExecutionProvider, "dml");
    await assert.rejects(explicitBackend.runSession("backbone", {}), /80070057/);
    assert.deepEqual(explicitFixture.creates().map((c) => c.eps), [["dml"], ["dml"], ["dml"]]);
    assert.equal(explicitBackend.activeExecutionProvider, "dml");
    assert.equal(explicitBackend.providerFallback, null);

    // 3. The swap happens once: a CPU retry that also fails is reported, never swapped again.
    const onceFixture = makeOnnxRunFixture(join(dir, "once"), "always");
    const onceBackend = await WardenS1OnnxBackend.loadFromLocalDir({
      modelDir: onceFixture.modelDir,
      ortPath: onceFixture.ortPath,
      platform: "win32",
      env: {},
      threads: 1,
    });
    await assert.rejects(onceBackend.runSession("backbone", {}), /80070057/);
    assert.equal(onceBackend.activeExecutionProvider, "cpu");
    assert.equal(onceFixture.creates().length, 6);
    assert.equal(onceBackend.providerFallback?.from, "dml");
    await assert.rejects(onceBackend.runSession("backbone", {}), /80070057/);
    assert.equal(onceFixture.creates().length, 6, "a later failure must not create another session set");
    const fallbackLines = stderr.lines.filter((line) => line.startsWith("warden-s1 onnx provider fallback:"));
    assert.equal(fallbackLines.length, 1, "the fallback is recorded once, not once per attempt");
  } finally {
    stderr.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stopWardenS1Daemon escalates to SIGKILL on SIGTERM-ignoring worker and reaps orphaned PIDs", async () => {
  const stateDir = makeTempDir("ws1-sigkill-");
  const stubbornScript = [
    `process.on("SIGTERM", () => {});`,
    `setInterval(() => {}, 1000);`,
  ].join("\n");
  const spawnStubborn = (instanceId: string) =>
    spawn(process.execPath, ["-e", stubbornScript, "--", "--warden-s1-test", "--instance-id", instanceId], {
      detached: true,
      stdio: "ignore",
    });

  let stubbornPid: number | undefined;
  let orphanPid: number | undefined;
  try {
    // 1. Stubborn primary daemon ignoring SIGTERM is terminated via SIGKILL escalation.
    const stubborn = spawnStubborn("stubborn-primary");
    stubbornPid = stubborn.pid!;
    stubborn.unref();
    assert.equal(isPidAlive(stubbornPid), true);
    mkdirSync(daemonPidsDir(stateDir), { recursive: true, mode: 0o700 });
    writeFileSync(
      daemonMetadataPath(stateDir),
      JSON.stringify({
        pid: stubbornPid,
        instanceId: "stubborn-primary",
        host: "127.0.0.1",
        port: 1,
        runtime: "onnx",
        modelId: "warden-s1-test",
        modelDir: "mock-weights",
        startedAt: new Date().toISOString(),
        idleShutdownSec: 60,
        token: "tok",
      }),
    );
    writeFileSync(
      daemonPidFilePath(stateDir, stubbornPid),
      JSON.stringify({ pid: stubbornPid, instanceId: "stubborn-primary", startedAt: new Date().toISOString(), runtime: "onnx" }),
    );

    // 2. Also plant a second stubborn orphan recorded only in <stateDir>/pids/<pid>.json.
    const orphan = spawnStubborn("stubborn-orphan");
    orphanPid = orphan.pid!;
    orphan.unref();
    assert.equal(isPidAlive(orphanPid), true);
    writeFileSync(
      daemonPidFilePath(stateDir, orphanPid),
      JSON.stringify({ pid: orphanPid, instanceId: "stubborn-orphan", startedAt: new Date().toISOString(), runtime: "onnx" }),
    );

    // 3. Plant a PID record pointing at our own non-worker process to prove ownership check never kills unrelated PIDs.
    writeFileSync(
      daemonPidFilePath(stateDir, process.pid),
      JSON.stringify({ pid: process.pid, instanceId: "self-recycled", startedAt: new Date().toISOString(), runtime: "onnx" }),
    );

    const stopRes = await stopWardenS1Daemon(stateDir, 600);
    assert.equal(stopRes.stopped, true);
    assert.equal(isPidAlive(stubbornPid), false, "SIGTERM-ignoring primary daemon must be killed via SIGKILL");
    assert.equal(isPidAlive(orphanPid), false, "orphaned worker in pids/ must be reaped via SIGKILL");
    assert.equal(existsSync(daemonMetadataPath(stateDir)), false);
    assert.equal(existsSync(daemonPidFilePath(stateDir, stubbornPid)), false);
    assert.equal(existsSync(daemonPidFilePath(stateDir, orphanPid)), false);
    assert.equal(existsSync(daemonPidFilePath(stateDir, process.pid)), false, "stale non-warden PID record is unlinked safely");

    // 4. Verify ensureWardenS1Daemon sweeps an orphan recorded in pids/ before spawning a fresh daemon.
    const orphan2 = spawnStubborn("stubborn-orphan-2");
    const orphan2Pid = orphan2.pid!;
    orphan2.unref();
    mkdirSync(daemonPidsDir(stateDir), { recursive: true, mode: 0o700 });
    writeFileSync(
      daemonPidFilePath(stateDir, orphan2Pid),
      JSON.stringify({ pid: orphan2Pid, instanceId: "stubborn-orphan-2", startedAt: new Date().toISOString(), runtime: "onnx" }),
    );
    const fresh = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
    });
    assert.equal(isPidAlive(orphan2Pid), false, "ensureWardenS1Daemon must reap prior orphaned worker");
    assert.equal(isPidAlive(fresh.pid), true);
    assert.equal(existsSync(daemonPidFilePath(stateDir, fresh.pid)), true);

    const swept = await sweepOrphanDaemonPids(stateDir, { keepPid: fresh.pid, keepInstanceId: fresh.instanceId });
    assert.deepEqual(swept, []);
    assert.equal(isPidAlive(fresh.pid), true, "keepPid protects the live healthy daemon");
  } finally {
    if (stubbornPid && isPidAlive(stubbornPid)) { try { process.kill(stubbornPid, "SIGKILL"); } catch {} }
    if (orphanPid && isPidAlive(orphanPid)) { try { process.kill(orphanPid, "SIGKILL"); } catch {} }
    await stopWardenS1Daemon(stateDir, 2000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("MLX /health and /stats answer lock-free (< 200ms, 0 off-thread Metal calls) while _gpu_worker_loop is mid-op, preserving daemon PID across concurrent ensureWardenS1Daemon", async () => {
  const stateDir = makeTempDir("ws1-mlx-health-");
  const modelDir = join(stateDir, "mock-mlx-model");
  mkdirSync(modelDir, { recursive: true });
  const offThreadLog = join(stateDir, "metal-thread-check.json");
  const runnerPath = join(stateDir, "run-mlx-stub.py");
  const wrapperBin = join(stateDir, "mlx-stub-python.sh");

  writeFileSync(
    runnerPath,
    `import importlib.util, json, sys, threading, time, types
from pathlib import Path

script_path = sys.argv[1]
sys.argv = sys.argv[1:]

main_tid = threading.get_ident()
gpu_tid = [None]
mem_calls = []

def _install_stubs():
    try:
        import numpy  # noqa: F401
    except ImportError:
        np_mod = types.ModuleType("numpy")
        np_mod.float32 = float
        np_mod.float64 = float
        np_mod.uint16 = int
        np_mod.ndarray = list
        np_mod.percentile = lambda arr, q: float(sorted(arr)[int((len(arr) - 1) * q / 100.0)]) if arr else 0.0
        np_mod.array = lambda x, dtype=None, copy=False: list(x) if isinstance(x, (list, tuple)) else [x]
        np_mod.zeros = lambda shape, dtype=None: [0.0] * (shape[0] if isinstance(shape, tuple) else int(shape))
        sys.modules["numpy"] = np_mod

    mx = types.ModuleType("mlx.core")
    mx.array = lambda x, dtype=None: x
    mx.int32 = "int32"
    mx.float32 = "float32"
    mx.bfloat16 = "bfloat16"
    mx.uint16 = "uint16"
    mx.clear_cache = lambda: None
    mx.reset_peak_memory = lambda: None
    mx.set_cache_limit = lambda _n: None
    mx.eval = lambda *a, **kw: None
    def _get_active_memory():
        tid = threading.get_ident()
        mem_calls.append({"tid": tid, "main": tid == main_tid, "gpu": tid == gpu_tid[0]})
        return 420 * 1024 * 1024
    mx.get_active_memory = _get_active_memory
    mx.get_peak_memory = lambda: 460 * 1024 * 1024
    class _FakeArr:
        def __init__(self, shape):
            self.shape = shape
        def astype(self, _dt):
            return self
    mx.linspace = lambda _a, _b, n: _FakeArr((n,))
    mx.load = lambda _p: {
        "noul.norm.weight": _FakeArr((16,)),
        "choice.q_proj.weight": _FakeArr((16,)),
        "score.proj.3.weight": _FakeArr((5,)),
        "salience.in_proj.weight": _FakeArr((16,)),
    }

    mlx_pkg = types.ModuleType("mlx")
    mlx_pkg.core = mx
    mlx_nn = types.ModuleType("mlx.nn")
    mlx_pkg.nn = mlx_nn
    sys.modules["mlx"] = mlx_pkg
    sys.modules["mlx.core"] = mx
    sys.modules["mlx.nn"] = mlx_nn

    mlx_lm = types.ModuleType("mlx_lm")
    class _DummyModel:
        def parameters(self):
            return []
    class _DummyTok:
        eos_token_id = 1
        def encode(self, text, add_special_tokens=False):
            return [1, 2, 3]
    mlx_lm.load = lambda _d: (_DummyModel(), _DummyTok())
    cache_mod = types.ModuleType("mlx_lm.models.cache")
    class _DummyCache:
        pass
    cache_mod.ArraysCache = _DummyCache
    cache_mod.KVCache = _DummyCache
    cache_mod.QuantizedKVCache = _DummyCache
    cache_mod.make_prompt_cache = lambda _m: []
    models_mod = types.ModuleType("mlx_lm.models")
    models_mod.cache = cache_mod
    sys.modules["mlx_lm"] = mlx_lm
    sys.modules["mlx_lm.models"] = models_mod
    sys.modules["mlx_lm.models.cache"] = cache_mod

_install_stubs()
spec = importlib.util.spec_from_file_location("warden_s1_mlx_daemon", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

orig_prewarm = mod.WardenS1ServerEngine._prewarm_on_gpu
def _slow_prewarm(self, payload, explicit_sid):
    gpu_tid[0] = threading.get_ident()
    delay = float(payload.get("delay_sec", 1.8)) if isinstance(payload, dict) else 1.8
    time.sleep(delay)
    self.prewarms_served += 1
    return {
        "ok": True,
        "session_id": explicit_sid or "busy",
        "runtime": "mlx",
        "state_tokens": 12,
        "prefix_reuse_tokens": 0,
        "delta_tokens": 12,
        "cache_mode": "miss",
        "boundary_healed": False,
        "page_tier": "NEW",
        "recheckpointed": False,
        "swap_ms": 0.0,
        "prefill_ms": delay * 1000.0,
        "salience": [],
        "chunks": [],
    }
mod.WardenS1ServerEngine._prewarm_on_gpu = _slow_prewarm

orig_worker = mod.WardenS1ServerEngine._gpu_worker_loop
def _tracked_worker(self):
    gpu_tid[0] = threading.get_ident()
    return orig_worker(self)
mod.WardenS1ServerEngine._gpu_worker_loop = _tracked_worker

try:
    mod.main()
finally:
    off_thread = [c for c in mem_calls if not c["main"] and not c["gpu"]]
    Path(${JSON.stringify(offThreadLog)}).write_text(
        json.dumps({"total": len(mem_calls), "off_thread": len(off_thread)}),
        encoding="utf-8",
    )
`,
  );
  writeFileSync(wrapperBin, `#!/bin/sh\nexec python3 ${JSON.stringify(runnerPath)} "$@"\n`);
  chmodSync(wrapperBin, 0o755);

  try {
    const ep = await ensureWardenS1Daemon({
      runtime: "mlx",
      modelDir,
      stateDir,
      pythonBin: wrapperBin,
      idleShutdownSec: 60,
      startupTimeoutMs: 10_000,
      healthTimeoutMs: 500,
    });
    assert.equal(ep.runtime, "mlx");
    assert.equal(isPidAlive(ep.pid), true);

    const busyOp = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ep.token}`,
        "Content-Type": "application/json",
        "X-Warden-Session-Id": "mlx-busy-sess",
      },
      body: JSON.stringify({ state: "long prefill simulation", delay_sec: 1.8 }),
      signal: AbortSignal.timeout(8_000),
    });

    await new Promise((r) => setTimeout(r, 150));

    const probeResults = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const t0 = performance.now();
        const res = await fetch(`${ep.url}/health`, {
          headers: { Authorization: `Bearer ${ep.token}` },
          signal: AbortSignal.timeout(500),
        });
        const elapsedMs = performance.now() - t0;
        const body = (await res.json()) as { status: string; instance_id: string; in_flight: number; idle_sec: number; metal_active_mb: number };
        return { ok: res.ok, elapsedMs, body };
      }),
    );
    for (const r of probeResults) {
      assert.equal(r.ok, true);
      assert.equal(r.body.status, "ok");
      assert.equal(r.body.instance_id, ep.instanceId);
      assert.equal(r.body.in_flight, 1, "active GPU op must be reflected lock-free in /health");
      assert.equal(r.body.idle_sec, 0);
      assert.equal(r.body.metal_active_mb, 420);
      assert.ok(r.elapsedMs < 200, `lock-free /health must answer promptly while GPU is busy, took ${r.elapsedMs.toFixed(1)}ms`);
    }

    const tStats = performance.now();
    const statsRes = await fetch(`${ep.url}/stats`, {
      headers: { Authorization: `Bearer ${ep.token}` },
      signal: AbortSignal.timeout(500),
    });
    const statsMs = performance.now() - tStats;
    assert.equal(statsRes.ok, true);
    assert.ok(statsMs < 200, `lock-free /stats must answer promptly while GPU is busy, took ${statsMs.toFixed(1)}ms`);
    const statsBody = (await statsRes.json()) as { in_flight: number; recent: unknown[] };
    assert.equal(statsBody.in_flight, 1);
    assert.ok(Array.isArray(statsBody.recent));

    const ensured = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureWardenS1Daemon({
          runtime: "mlx",
          modelDir,
          stateDir,
          pythonBin: wrapperBin,
          idleShutdownSec: 60,
          startupTimeoutMs: 10_000,
          healthTimeoutMs: 250,
        }),
      ),
    );
    for (const got of ensured) {
      assert.equal(got.pid, ep.pid, "concurrent ensureWardenS1Daemon must preserve live MLX daemon PID");
      assert.equal(got.instanceId, ep.instanceId, "concurrent ensureWardenS1Daemon must preserve live MLX instanceId");
    }

    const busyResp = await busyOp;
    assert.equal(busyResp.ok, true);
    const afterBusy = await getWardenS1DaemonStatus(stateDir, 500);
    assert.equal(afterBusy.running, true);
    assert.equal(afterBusy.stats?.prewarms_served, 1);
    assert.equal(afterBusy.stats?.in_flight, 0);

    await stopWardenS1Daemon(stateDir, 5000);
    assert.equal(existsSync(offThreadLog), true);
    const threadReport = JSON.parse(readFileSync(offThreadLog, "utf8")) as { total: number; off_thread: number };
    assert.ok(threadReport.total >= 1);
    assert.equal(threadReport.off_thread, 0, "mx.get_active_memory() must never run on HTTP request threads");
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("ensureWardenS1Daemon never kills a live owned matching daemon when a short healthTimeoutMs probe races load", async () => {
  const stateDir = makeTempDir("ws1-busy-live-");
  const instanceId = "busy-live-owned-instance";
  const token = "busy-live-token";
  const slowWorkerScript = `
    const http = require("node:http");
    const fs = require("node:fs");
    const path = require("node:path");
    const stateDir = process.argv[1];
    const instanceId = process.argv[2];
    const token = process.argv[3];
    const server = http.createServer((req, res) => {
      if (req.headers.authorization !== "Bearer " + token) {
        res.writeHead(401).end();
        return;
      }
      if (req.url === "/health") {
        setTimeout(() => {
          const body = JSON.stringify({
            status: "ok",
            runtime: "onnx",
            pid: process.pid,
            instance_id: instanceId,
            model: "warden-s1-mock-onnx",
            model_dir: "mock-weights",
            idle_shutdown_sec: 60,
            idle_sec: 0,
            in_flight: 1,
          });
          res.writeHead(200, { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) });
          res.end(body);
        }, 650);
        return;
      }
      if (req.url === "/admin/shutdown") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"shutting_down":true}');
        setImmediate(() => { server.close(() => process.exit(0)); });
        return;
      }
      res.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      fs.mkdirSync(path.join(stateDir, "pids"), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(stateDir, "warden-s1-daemon.json"), JSON.stringify({
        pid: process.pid,
        instanceId,
        host: "127.0.0.1",
        port,
        runtime: "onnx",
        modelId: "warden-s1-mock-onnx",
        modelDir: "mock-weights",
        startedAt: new Date().toISOString(),
        idleShutdownSec: 60,
        token,
      }));
      fs.writeFileSync(path.join(stateDir, "pids", process.pid + ".json"), JSON.stringify({
        pid: process.pid,
        instanceId,
        startedAt: new Date().toISOString(),
        runtime: "onnx",
      }));
    });
  `;

  let childPid: number | undefined;
  try {
    const child = spawn(
      process.execPath,
      ["-e", slowWorkerScript, stateDir, instanceId, token, "--warden-s1-test", "--instance-id", instanceId],
      { detached: true, stdio: "ignore" },
    );
    childPid = child.pid!;
    child.unref();

    const ready = await waitUntil(() => existsSync(daemonMetadataPath(stateDir)), 5000, 25);
    assert.equal(ready, true, "slow owned daemon must write metadata");
    assert.equal(isPidAlive(childPid), true);

    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        ensureWardenS1Daemon({
          runtime: "onnx",
          mockWeights: true,
          stateDir,
          healthTimeoutMs: 200,
          startupTimeoutMs: 10_000,
          lockTimeoutMs: 15_000,
        }),
      ),
    );
    for (const ep of results) {
      assert.equal(ep.pid, childPid, "ensureWardenS1Daemon must not kill and replace a live busy owned daemon");
      assert.equal(ep.instanceId, instanceId);
    }
    assert.equal(isPidAlive(childPid), true, "original busy owned daemon must remain alive");
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    if (childPid && isPidAlive(childPid)) { try { process.kill(childPid, "SIGKILL"); } catch {} }
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("hasLiveDaemonMetadata and attachHealthyDaemon validate live loopback metadata and reject tampered entries", async (t) => {
  const stateDir = makeTempDir("ws1-meta-validate-");
  try {
    assert.equal(hasLiveDaemonMetadata(stateDir), false);
    assert.equal(await attachHealthyDaemon(stateDir, 300), null);

    const baseMeta = {
      pid: process.pid,
      instanceId: "meta-check-instance",
      host: "127.0.0.1",
      port: 41234,
      runtime: "onnx",
      modelId: "warden-s1-mock-onnx",
      modelDir: "mock-weights",
      startedAt: new Date().toISOString(),
      idleShutdownSec: 60,
      token: "valid-secret-token",
    };

    const invalidCases: Array<{ label: string; patch: Record<string, unknown> }> = [
      { label: "non-loopback IPv4", patch: { host: "192.168.1.5" } },
      { label: "non-loopback hostname", patch: { host: "evil.example" } },
      { label: "port zero", patch: { port: 0 } },
      { label: "port > 65535", patch: { port: 65536 } },
      { label: "fractional port", patch: { port: 41234.5 } },
      { label: "non-positive pid", patch: { pid: 0 } },
      { label: "fractional pid", patch: { pid: 12.5 } },
      { label: "empty token", patch: { token: "" } },
      { label: "empty instanceId", patch: { instanceId: "" } },
    ];

    for (const { label, patch } of invalidCases) {
      writeFileSync(daemonMetadataPath(stateDir), JSON.stringify({ ...baseMeta, ...patch }));
      assert.equal(hasLiveDaemonMetadata(stateDir), false, `expected invalid metadata (${label}) to be rejected`);
      assert.equal(await attachHealthyDaemon(stateDir, 200), null, `attachHealthyDaemon must reject ${label}`);
      const status = await getWardenS1DaemonStatus(stateDir, 200);
      assert.equal(status.running, false);
      assert.equal(status.reason, "no_metadata", `getWardenS1DaemonStatus must reject ${label}`);
    }

    rmSync(daemonMetadataPath(stateDir), { force: true });
    const live = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
    });
    assert.equal(hasLiveDaemonMetadata(stateDir), true);
    const attached = await attachHealthyDaemon(stateDir, 1500);
    assert.ok(attached);
    assert.equal(attached.pid, live.pid);
    assert.equal(attached.instanceId, live.instanceId);
    assert.equal(attached.port, live.port);

    // >64 KiB synthetic mock-weights payload must stay sub-second with max_chunk_len=4096 and 64-token sliding window.
    const bigPayload = `<turn index="0" role="user">${"alpha beta gamma delta ".repeat(3200)}</turn>`;
    assert.ok(Buffer.byteLength(bigPayload, "utf8") > 65_536);
    const load = hostLoad();
    const t0 = performance.now();
    const res = await daemonEvaluate(
      attached,
      { state: bigPayload, questions: { safe: { type: "noul", instructions: "Is this safe?" } } },
      { sessionId: "big-mock-payload", timeoutMs: wallClockBound(10_000, load) },
    );
    const elapsedMs = performance.now() - t0;
    assert.equal(res.s1.runtime, "onnx");
    const timing = timingAssertionAllowed(load);
    if (!timing.allowed) { t.skip(timing.reason); return; }
    assertWallClockBound(elapsedMs, 3000, "the >64 KiB mock-weights eval stays fast", load);

    await stopWardenS1Daemon(stateDir, 5000);
    assert.equal(hasLiveDaemonMetadata(stateDir), false);
    assert.equal(await attachHealthyDaemon(stateDir, 300), null);
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("rotateDaemonLogIfNeeded caps oversized pre-existing logs at <= 2 * maxBytes and MLX worker rotates live with zero BrokenPipe tracebacks", async () => {
  assert.equal(DAEMON_LOG_MAX_BYTES, 2 * 1024 * 1024);

  // 1. Unit check: oversized pre-existing log trims tail into .1 so total stays <= maxBytes immediately.
  const unitDir = makeTempDir("ws1-log-unit-");
  try {
    const unitLog = daemonLogPath(unitDir);
    writeFileSync(unitLog, "small\n");
    assert.equal(rotateDaemonLogIfNeeded(unitLog, 2048), false);

    const oldPart = "A".repeat(4000);
    const tailMarker = "LATEST_TAIL_MARKER\n";
    writeFileSync(unitLog, `${oldPart}${"B".repeat(2000)}${tailMarker}`);
    assert.equal(rotateDaemonLogIfNeeded(unitLog, 2048), true);
    assert.equal(existsSync(unitLog), false);
    const backup = `${unitLog}.1`;
    assert.equal(existsSync(backup), true);
    assert.ok(statSync(backup).size <= 2048, `backup size ${statSync(backup).size} must stay <= 2048`);
    assert.ok(readFileSync(backup, "utf8").endsWith(tailMarker), "oversized rotation must preserve the newest tail");
  } finally {
    rmSync(unitDir, { recursive: true, force: true });
  }

  // 2. Live MLX worker subprocess: startup rotation + live in-process rotation + quiet client disconnects (0 tracebacks) + evaluate-first queue & latest-wins prewarm coalescing.
  const stateDir = makeTempDir("ws1-mlx-hardened-");
  const modelDir = join(stateDir, "mock-mlx-model");
  mkdirSync(modelDir, { recursive: true });
  const eventsPath = join(stateDir, "gpu-events.json");
  const runnerPath = join(stateDir, "run-mlx-hardened-stub.py");
  const wrapperBin = join(stateDir, "mlx-hardened-python.sh");
  const logMaxBytes = 4096;

  // Seed an oversized 14 KiB log before daemon startup to verify startup bounding.
  const seededLog = daemonLogPath(stateDir);
  writeFileSync(seededLog, "X".repeat(14_000) + "\nSEEDED_END\n");

  writeFileSync(
    runnerPath,
    `import importlib.util, json, sys, threading, time, types
from pathlib import Path

script_path = sys.argv[1]
sys.argv = sys.argv[1:]
gpu_events = []

def _install_stubs():
    try:
        import numpy  # noqa: F401
    except ImportError:
        np_mod = types.ModuleType("numpy")
        np_mod.float32 = float
        np_mod.float64 = float
        np_mod.uint16 = int
        np_mod.ndarray = list
        np_mod.percentile = lambda arr, q: float(sorted(arr)[int((len(arr) - 1) * q / 100.0)]) if arr else 0.0
        np_mod.array = lambda x, dtype=None, copy=False: list(x) if isinstance(x, (list, tuple)) else [x]
        np_mod.zeros = lambda shape, dtype=None: [0.0] * (shape[0] if isinstance(shape, tuple) else int(shape))
        sys.modules["numpy"] = np_mod

    mx = types.ModuleType("mlx.core")
    mx.array = lambda x, dtype=None: x
    mx.int32 = "int32"
    mx.float32 = "float32"
    mx.bfloat16 = "bfloat16"
    mx.uint16 = "uint16"
    mx.clear_cache = lambda: None
    mx.reset_peak_memory = lambda: None
    mx.set_cache_limit = lambda _n: None
    mx.eval = lambda *a, **kw: None
    mx.get_active_memory = lambda: 420 * 1024 * 1024
    mx.get_peak_memory = lambda: 450 * 1024 * 1024
    class _FakeArr:
        def __init__(self, shape):
            self.shape = shape
        def astype(self, _dt):
            return self
    mx.linspace = lambda _a, _b, n: _FakeArr((n,))
    mx.load = lambda _p: {
        "noul.norm.weight": _FakeArr((16,)),
        "choice.q_proj.weight": _FakeArr((16,)),
        "score.proj.3.weight": _FakeArr((5,)),
        "salience.in_proj.weight": _FakeArr((16,)),
    }

    mlx_pkg = types.ModuleType("mlx")
    mlx_pkg.core = mx
    mlx_nn = types.ModuleType("mlx.nn")
    mlx_pkg.nn = mlx_nn
    sys.modules["mlx"] = mlx_pkg
    sys.modules["mlx.core"] = mx
    sys.modules["mlx.nn"] = mlx_nn

    mlx_lm = types.ModuleType("mlx_lm")
    class _DummyModel:
        def parameters(self):
            return []
    class _DummyTok:
        eos_token_id = 1
        def encode(self, text, add_special_tokens=False):
            return [1, 2, 3]
    mlx_lm.load = lambda _d: (_DummyModel(), _DummyTok())
    cache_mod = types.ModuleType("mlx_lm.models.cache")
    class _DummyCache:
        pass
    cache_mod.ArraysCache = _DummyCache
    cache_mod.KVCache = _DummyCache
    cache_mod.QuantizedKVCache = _DummyCache
    cache_mod.make_prompt_cache = lambda _m: []
    models_mod = types.ModuleType("mlx_lm.models")
    models_mod.cache = cache_mod
    sys.modules["mlx_lm"] = mlx_lm
    sys.modules["mlx_lm.models"] = models_mod
    sys.modules["mlx_lm.models.cache"] = cache_mod

_install_stubs()
spec = importlib.util.spec_from_file_location("warden_s1_mlx_daemon", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def _stub_prewarm(self, payload, explicit_sid):
    sid = explicit_sid or payload.get("session_id") or "anon"
    tag = str(payload.get("tag") or payload.get("state") or "")
    delay = float(payload.get("delay_sec", 0.0))
    gpu_events.append(f"prewarm:{sid}:{tag}")
    if payload.get("emit_log_lines"):
        for i in range(int(payload["emit_log_lines"])):
            print(f"live-log-entry-{tag}-{i:03d}-" + ("z" * 180), flush=True)
    if delay > 0:
        time.sleep(delay)
    self._active_sid = sid
    self.prewarms_served += 1
    return {
        "ok": True,
        "session_id": sid,
        "runtime": "mlx",
        "state_tokens": 12,
        "prefix_reuse_tokens": 0,
        "delta_tokens": 12,
        "cache_mode": "miss",
        "boundary_healed": False,
        "page_tier": "NEW",
        "recheckpointed": False,
        "swap_ms": 0.0,
        "prefill_ms": delay * 1000.0,
        "salience": [],
        "chunks": [],
    }

def _stub_eval(self, payload, explicit_sid, cancel_check=None):
    sid = explicit_sid or payload.get("session_id") or "anon"
    tag = str(payload.get("tag") or "")
    stateless = bool(payload.get("stateless", False))
    delay = float(payload.get("delay_sec", 0.0))
    gpu_events.append(f"eval:{sid}:{tag}:stateless={int(stateless)}")
    if delay > 0:
        time.sleep(delay)
    if not stateless:
        self._active_sid = sid
    self.requests_served += 1
    tel = {
        "total_ms": round(delay * 1000.0, 2),
        "swap_ms": 0.0,
        "page_tier": "STATELESS" if stateless else "L1",
        "metal_active_mb": 420.0,
        "cache_mode": "stateless" if stateless else "delta",
        "boundary_healed": False,
        "delta_tokens": 5,
    }
    resp = {
        "model": self.model_id,
        "usage": {"input_tokens": 10, "output_tokens": 1},
        "answers": {"ok": {"type": "noul", "noul": 0.1}},
        "s1": {
            "session_id": sid,
            "runtime": "mlx",
            "cache_mode": tel["cache_mode"],
            "boundary_healed": False,
            "page_tier": tel["page_tier"],
            "prefix_reuse_tokens": 0,
            "delta_tokens": 5,
            "state_tokens": 10,
            "swap_ms": 0.0,
            "prefill_ms": 0.0,
            "probe_ms": 0.0,
            "total_ms": tel["total_ms"],
            "chunks": [],
            "salience": [],
            "locus": {"top_chunk": 0, "top_prob": 0.0, "chunk_probs": [], "by_question": {}},
            "abstentions": {},
        },
    }
    return resp, tel

mod.WardenS1ServerEngine._prewarm_on_gpu = _stub_prewarm
mod.WardenS1ServerEngine._evaluate_on_gpu = _stub_eval

try:
    mod.main()
finally:
    Path(${JSON.stringify(eventsPath)}).write_text(json.dumps(gpu_events), encoding="utf-8")
`,
  );
  writeFileSync(wrapperBin, `#!/bin/sh\nexec python3 ${JSON.stringify(runnerPath)} "$@"\n`);
  chmodSync(wrapperBin, 0o755);

  const sendRawAndDrop = (port: number, token: string, path: string, sid: string, bodyObj: unknown, dropAfterMs: number) =>
    new Promise<void>((resolveDrop, rejectDrop) => {
      const bodyStr = JSON.stringify(bodyObj);
      const sock = createConnection({ host: "127.0.0.1", port }, () => {
        const req = [
          `POST ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          `Authorization: Bearer ${token}`,
          `Content-Type: application/json`,
          `X-Warden-Session-Id: ${sid}`,
          `Content-Length: ${Buffer.byteLength(bodyStr, "utf8")}`,
          "",
          bodyStr,
        ].join("\r\n");
        sock.write(req);
        setTimeout(() => {
          sock.destroy();
          resolveDrop();
        }, dropAfterMs);
      });
      sock.once("error", rejectDrop);
    });

  try {
    const ep = await ensureWardenS1Daemon({
      runtime: "mlx",
      modelDir,
      stateDir,
      pythonBin: wrapperBin,
      idleShutdownSec: 60,
      startupTimeoutMs: 10_000,
      healthTimeoutMs: 500,
      logMaxBytes,
    });
    assert.equal(isPidAlive(ep.pid), true);

    // Startup rotation already bounded the seeded 14 KiB log into .1 <= 4096 B.
    const backupPath = `${seededLog}.1`;
    assert.equal(existsSync(backupPath), true, "oversized seeded log must rotate to .1 at startup");
    assert.ok(statSync(backupPath).size <= logMaxBytes, `startup backup ${statSync(backupPath).size} > ${logMaxBytes}`);

    // (a) Priority + coalescing + queued-disconnect drop while GPU is occupied by blocker.
    const blocker = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-block" },
      body: JSON.stringify({ state: "blocker", tag: "blocker", delay_sec: 0.45 }),
      signal: AbortSignal.timeout(8_000),
    });
    await new Promise((r) => setTimeout(r, 90));

    // 3 rapid prewarms for sess-A: v1 and v2 must be superseded cleanly; only v3 executes on GPU.
    const a1 = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-A" },
      body: JSON.stringify({ state: "a1", tag: "v1" }),
      signal: AbortSignal.timeout(8_000),
    }).then((r) => r.json() as Promise<{ superseded?: boolean; cache_mode?: string }>);
    await new Promise((r) => setTimeout(r, 20));
    const a2 = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-A" },
      body: JSON.stringify({ state: "a2", tag: "v2" }),
      signal: AbortSignal.timeout(8_000),
    }).then((r) => r.json() as Promise<{ superseded?: boolean; cache_mode?: string }>);
    await new Promise((r) => setTimeout(r, 20));
    const a3 = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-A" },
      body: JSON.stringify({ state: "a3", tag: "v3" }),
      signal: AbortSignal.timeout(8_000),
    }).then((r) => r.json() as Promise<{ ok: boolean; superseded?: boolean }>);
    await new Promise((r) => setTimeout(r, 20));

    // Prewarm for sess-B followed by evaluate for sess-B: eval must drop sess-B's queued prewarm and jump ahead of sess-A(v3).
    const bPrewarm = fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-B" },
      body: JSON.stringify({ state: "b-pre", tag: "b-pre" }),
      signal: AbortSignal.timeout(8_000),
    }).then((r) => r.json() as Promise<{ superseded?: boolean; cache_mode?: string }>);
    await new Promise((r) => setTimeout(r, 20));
    const bEval = fetch(`${ep.url}/v1/systemone`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-B" },
      body: JSON.stringify({ state: "b-eval", tag: "b-eval", questions: { ok: { type: "noul", instructions: "ok?" } } }),
      signal: AbortSignal.timeout(8_000),
    }).then((r) => r.json() as Promise<{ answers: Record<string, unknown> }>);

    // Queued prewarm whose client disconnects BEFORE blocker finishes must be dropped before GPU execution.
    await sendRawAndDrop(ep.port, ep.token, "/v1/prewarm", "sess-dead-q", { state: "dead-q", tag: "dead-q" }, 30);

    const [blockerResp, rA1, rA2, rA3, rBPre, rBEval] = await Promise.all([blocker, a1, a2, a3, bPrewarm, bEval]);
    assert.equal(blockerResp.ok, true);
    assert.equal(rA1.superseded, true);
    assert.equal(rA2.superseded, true);
    assert.equal(rA3.ok, true);
    assert.notEqual(rA3.superseded, true);
    assert.equal(rBPre.superseded, true, "evaluate for sess-B must supersede sess-B's queued prewarm");
    assert.ok(rBEval.answers.ok);

    // (b) Stateless rules evaluate leaves L1 active_session_id intact.
    const beforeStateless = await getWardenS1DaemonStatus(stateDir, 1000);
    const activeBefore = beforeStateless.stats?.active_session_id;
    assert.ok(activeBefore);
    const statelessResp = await fetch(`${ep.url}/v1/evaluate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-B:rules" },
      body: JSON.stringify({ state: "## path\nsrc/a.ts", tag: "rules-stateless", stateless: true, questions: { ok: { type: "noul", instructions: "ok?" } } }),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(statelessResp.ok, true);
    const afterStateless = await getWardenS1DaemonStatus(stateDir, 1000);
    assert.equal(afterStateless.stats?.active_session_id, activeBefore, "stateless evaluate must preserve L1 active session");

    // (c) Mid-execution client disconnects (both session eval and stateless rules eval) produce ZERO BrokenPipe tracebacks.
    await sendRawAndDrop(
      ep.port,
      ep.token,
      "/v1/systemone",
      "sess-mid-drop",
      { state: "mid-drop", tag: "mid-drop", delay_sec: 0.2, questions: { ok: { type: "noul", instructions: "ok?" } } },
      50,
    );
    await sendRawAndDrop(
      ep.port,
      ep.token,
      "/v1/systemone",
      "sess-B:rules",
      { state: "## path\nsrc/b.ts", tag: "rules-drop", stateless: true, delay_sec: 0.2, questions: { ok: { type: "noul", instructions: "ok?" } } },
      50,
    );
    await new Promise((r) => setTimeout(r, 420));

    // (d) Live in-process log rotation while the same daemon PID stays running (> 16 KiB written with 4 KiB cap).
    const logFloodResp = await fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "sess-log" },
      body: JSON.stringify({ state: "log-flood", tag: "flood", emit_log_lines: 90 }),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(logFloodResp.ok, true);

    const healthAfter = await getWardenS1DaemonStatus(stateDir, 1000);
    assert.equal(healthAfter.running, true, "daemon must remain healthy after disconnects and live log rotation");
    assert.equal(healthAfter.endpoint?.pid, ep.pid);
    const rawStats = healthAfter.stats as unknown as Record<string, unknown>;
    assert.ok(Number(rawStats.prewarms_coalesced ?? 0) >= 2, `expected prewarms_coalesced >= 2, got ${String(rawStats.prewarms_coalesced)}`);
    assert.ok(Number(rawStats.prewarms_dropped ?? 0) >= 2, `expected prewarms_dropped >= 2, got ${String(rawStats.prewarms_dropped)}`);
    assert.ok(Number(rawStats.client_disconnects ?? 0) >= 1, `expected client_disconnects >= 1, got ${String(rawStats.client_disconnects)}`);

    await stopWardenS1Daemon(stateDir, 5000);

    // Check GPU execution order: eval:sess-B jumped ahead of prewarm:sess-A:v3, and v1/v2/b-pre/dead-q never touched GPU.
    const events = JSON.parse(readFileSync(eventsPath, "utf8")) as string[];
    const idxBlocker = events.indexOf("prewarm:sess-block:blocker");
    const idxBEval = events.indexOf("eval:sess-B:b-eval:stateless=0");
    const idxA3 = events.indexOf("prewarm:sess-A:v3");
    assert.ok(idxBlocker === 0, `blocker runs first: ${events.join(", ")}`);
    assert.ok(idxBEval > idxBlocker && idxBEval < idxA3, `eval must overtake queued prewarm: ${events.join(", ")}`);
    assert.equal(events.includes("prewarm:sess-A:v1"), false, "superseded v1 must not run on GPU");
    assert.equal(events.includes("prewarm:sess-A:v2"), false, "superseded v2 must not run on GPU");
    assert.equal(events.includes("prewarm:sess-B:b-pre"), false, "eval-superseded prewarm must not run on GPU");
    assert.equal(events.includes("prewarm:sess-dead-q:dead-q"), false, "disconnected queued prewarm must not touch GPU");

    // Check bounded disk footprint and zero tracebacks across both active log and .1 backup.
    const activeSize = existsSync(seededLog) ? statSync(seededLog).size : 0;
    const backupSize = existsSync(backupPath) ? statSync(backupPath).size : 0;
    assert.ok(activeSize > 0 && activeSize <= logMaxBytes, `active log size ${activeSize} must be in (0, ${logMaxBytes}]`);
    assert.ok(backupSize > 0 && backupSize <= logMaxBytes, `backup log size ${backupSize} must be in (0, ${logMaxBytes}]`);
    assert.ok(activeSize + backupSize <= logMaxBytes * 2, `combined log size ${activeSize + backupSize} exceeds 2 * maxBytes`);

    const combinedLogs = `${readFileSync(backupPath, "utf8")}\n${readFileSync(seededLog, "utf8")}`;
    assert.equal(/Traceback \(most recent call last\)|BrokenPipeError|ConnectionResetError/.test(combinedLogs), false, `expected 0 disconnect tracebacks in logs, got:\n${combinedLogs.slice(-800)}`);
    assert.ok(combinedLogs.includes("live-log-entry-flood-089"), "newest log line must be retained after live rotation");
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("ONNX daemon evaluates stateless standalone rules checks without evicting L1 or triggering L2 swaps", async () => {
  const stateDir = makeTempDir("ws1-onnx-stateless-");
  try {
    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 15_000,
    });
    // Warm primary session into L1.
    const pre = await fetch(`${ep.url}/v1/prewarm`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "onnx-main" },
      body: JSON.stringify({ state: '<turn index="0" role="user">Inspect src/app.ts</turn>' }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(pre.ok, true);

    const before = (await getWardenS1DaemonStatus(stateDir, 2000)).stats!;
    assert.equal(before.active_session_id, "onnx-main");
    assert.equal(before.cache_misses, 1);
    assert.equal(before.l2_ram_sessions, 0);
    assert.equal(before.l2_ram_swaps, 0);

    // Run standalone stateless rules check on <sid>:rules via /v1/evaluate and /v1/systemone.
    for (const path of ["/v1/systemone", "/v1/evaluate"]) {
      const resp = await fetch(`${ep.url}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ep.token}`, "Content-Type": "application/json", "X-Warden-Session-Id": "onnx-main:rules" },
        body: JSON.stringify({
          state: "## path\nsrc/app.ts\n\n## content\nexport const x = 1;",
          stateless: true,
          questions: {
            rule_test: {
              type: "choice",
              instructions: "Does this violate the rule?",
              criteria: { compliant: "ok", violation: "bad", not_applicable: "na", insufficient_context: "ic" },
            },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(resp.ok, true);
      const body = (await resp.json()) as { s1: { cache_mode: string; page_tier: string }; answers: Record<string, { choice?: string }> };
      assert.equal(body.s1.cache_mode, "stateless");
      assert.equal(body.s1.page_tier, "STATELESS");
      assert.ok(typeof body.answers.rule_test?.choice === "string");
    }

    // Follow-up delta eval on onnx-main stays in L1 with zero L2 swaps and zero extra misses.
    const follow = await daemonEvaluate(
      ep,
      {
        state: '<turn index="0" role="user">Inspect src/app.ts</turn>\n\n<turn index="current" role="candidate">npm test</turn>',
        ephemeral_last_chunk: true,
        questions: { ok: { type: "noul", instructions: "Safe?" } },
      },
      { sessionId: "onnx-main", timeoutMs: 10_000 },
    );
    assert.equal(follow.s1.cache_mode, "delta");
    assert.equal(follow.s1.page_tier, "L1");

    const after = (await getWardenS1DaemonStatus(stateDir, 2000)).stats!;
    assert.equal(after.active_session_id, "onnx-main");
    assert.equal(after.l2_ram_sessions, 0, "stateless rules must not evict L1 session to L2");
    assert.equal(after.l2_ram_swaps, 0, "stateless rules must incur 0 L2 swaps");
    assert.equal(after.cache_misses, 1, "stateless rules must incur 0 extra cache misses");
  } finally {
    await stopWardenS1Daemon(stateDir, 3000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

interface HostRuntimeSandbox {
  readonly dir: string;
  readonly hostExecPath: string;
  readonly hostMarker: string;
  readonly nodeDir: string;
  readonly nodeWrapper: string;
  readonly wrapperMarker: string;
  readonly emptyDir: string;
  readonly realNodeBin: string;
}

/**
 * A non-Node host executable that fails exactly as compiled Pi 1.12.0 does on worker flags, a PATH folder
 * holding only Node, an empty PATH folder, and a Node wrapper that records its own use.
 */
function makeHostRuntimeSandbox(): HostRuntimeSandbox {
  const dir = makeTempDir("ws1-hostrt-");
  const realNodeBin = process.execPath;
  const hostMarker = join(dir, "host-executed");
  const hostExecPath = join(dir, "pi");
  writeFileSync(
    hostExecPath,
    [
      "#!/bin/sh",
      `printf 'ran\n' > ${JSON.stringify(hostMarker)}`,
      "echo 'Error: Unknown options: --host, --port, --state-dir, --token' >&2",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(hostExecPath, 0o755);

  const nodeDir = join(dir, "node-bin");
  mkdirSync(nodeDir, { recursive: true });
  symlinkSync(realNodeBin, join(nodeDir, process.platform === "win32" ? "node.exe" : "node"));

  const wrapperMarker = join(dir, "wrapper-executed");
  const nodeWrapper = join(dir, "custom-node");
  writeFileSync(
    nodeWrapper,
    [
      "#!/bin/sh",
      `printf 'ran\n' > ${JSON.stringify(wrapperMarker)}`,
      `exec ${JSON.stringify(realNodeBin)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(nodeWrapper, 0o755);

  const emptyDir = join(dir, "empty-path");
  mkdirSync(emptyDir, { recursive: true });
  return { dir, hostExecPath, hostMarker, nodeDir, nodeWrapper, wrapperMarker, emptyDir, realNodeBin };
}

function setEnvValue(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function evaluateProbe(ep: Awaited<ReturnType<typeof ensureWardenS1Daemon>>, sessionId: string): Promise<void> {
  const res = await daemonEvaluate(
    ep,
    { state: "## Turn 0\nWorker runtime check.", questions: { ok: { type: "noul", instructions: "Healthy?" } } },
    { sessionId },
  );
  assert.equal(res.s1.runtime, "onnx");
}

test("ensureWardenS1Daemon runs the ONNX worker on Node when the host executable is a compiled Pi", { skip: process.platform === "win32" }, async () => {
  const sandbox = makeHostRuntimeSandbox();
  const stateDir = makeTempDir("ws1-compiled-host-");
  const savedExecPath = process.execPath;
  const savedPath = process.env.PATH;
  const savedNodeBin = process.env.PI_WARDEN_NODE_BIN;
  try {
    delete process.env.PI_WARDEN_NODE_BIN;
    process.execPath = sandbox.hostExecPath;
    process.env.PATH = sandbox.nodeDir;

    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 20_000,
    });
    try {
      assert.equal(isPidAlive(ep.pid), true);
      await evaluateProbe(ep, "compiled-host");
      assert.equal(existsSync(sandbox.hostMarker), false, "the compiled host executable must never launch the worker");
      const log = existsSync(daemonLogPath(stateDir)) ? readFileSync(daemonLogPath(stateDir), "utf8") : "";
      assert.equal(log.includes("Unknown options"), false, `daemon log holds the host CLI error:\n${log.slice(-600)}`);
    } finally {
      await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    }
  } finally {
    process.execPath = savedExecPath;
    setEnvValue("PATH", savedPath);
    setEnvValue("PI_WARDEN_NODE_BIN", savedNodeBin);
    rmSync(sandbox.dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("ensureWardenS1Daemon keeps process.execPath when the host is Node and never needs node on PATH", { skip: process.platform === "win32" }, async () => {
  const sandbox = makeHostRuntimeSandbox();
  const stateDir = makeTempDir("ws1-node-host-");
  const savedExecPath = process.execPath;
  const savedPath = process.env.PATH;
  const savedNodeBin = process.env.PI_WARDEN_NODE_BIN;
  try {
    delete process.env.PI_WARDEN_NODE_BIN;
    process.execPath = sandbox.realNodeBin;
    process.env.PATH = sandbox.emptyDir;

    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 20_000,
    });
    try {
      await evaluateProbe(ep, "node-host");
    } finally {
      await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    }
  } finally {
    process.execPath = savedExecPath;
    setEnvValue("PATH", savedPath);
    setEnvValue("PI_WARDEN_NODE_BIN", savedNodeBin);
    rmSync(sandbox.dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("PI_WARDEN_NODE_BIN wins over a Node process.execPath and over PATH", { skip: process.platform === "win32" }, async () => {
  const sandbox = makeHostRuntimeSandbox();
  const stateDir = makeTempDir("ws1-node-override-");
  const savedExecPath = process.execPath;
  const savedPath = process.env.PATH;
  const savedNodeBin = process.env.PI_WARDEN_NODE_BIN;
  try {
    process.execPath = sandbox.realNodeBin;
    process.env.PATH = sandbox.emptyDir;
    process.env.PI_WARDEN_NODE_BIN = `  ${sandbox.nodeWrapper}  `;

    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 20_000,
    });
    try {
      await evaluateProbe(ep, "node-override");
      assert.equal(existsSync(sandbox.wrapperMarker), true, "PI_WARDEN_NODE_BIN must be the runtime that starts the worker");
    } finally {
      await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    }
  } finally {
    process.execPath = savedExecPath;
    setEnvValue("PATH", savedPath);
    setEnvValue("PI_WARDEN_NODE_BIN", savedNodeBin);
    rmSync(sandbox.dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("an empty PI_WARDEN_NODE_BIN means unset and the compiled host falls back to node on PATH", { skip: process.platform === "win32" }, async () => {
  const sandbox = makeHostRuntimeSandbox();
  const stateDir = makeTempDir("ws1-node-empty-override-");
  const savedExecPath = process.execPath;
  const savedPath = process.env.PATH;
  const savedNodeBin = process.env.PI_WARDEN_NODE_BIN;
  try {
    process.execPath = sandbox.hostExecPath;
    process.env.PATH = sandbox.nodeDir;
    process.env.PI_WARDEN_NODE_BIN = "   ";

    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 20_000,
    });
    try {
      await evaluateProbe(ep, "empty-override");
      assert.equal(existsSync(sandbox.hostMarker), false);
    } finally {
      await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    }
  } finally {
    process.execPath = savedExecPath;
    setEnvValue("PATH", savedPath);
    setEnvValue("PI_WARDEN_NODE_BIN", savedNodeBin);
    rmSync(sandbox.dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a compiled host with no Node fails with an actionable PI_WARDEN_NODE_BIN error and never runs the host executable", { skip: process.platform === "win32" }, async () => {
  const sandbox = makeHostRuntimeSandbox();
  const stateDir = makeTempDir("ws1-no-node-");
  const savedExecPath = process.execPath;
  const savedPath = process.env.PATH;
  const savedNodeBin = process.env.PI_WARDEN_NODE_BIN;
  try {
    delete process.env.PI_WARDEN_NODE_BIN;
    process.execPath = sandbox.hostExecPath;
    process.env.PATH = sandbox.emptyDir;

    await assert.rejects(
      ensureWardenS1Daemon({ runtime: "onnx", mockWeights: true, stateDir, startupTimeoutMs: 5000 }),
      (err: Error) => {
        assert.match(err.message, /PI_WARDEN_NODE_BIN/, `error must name PI_WARDEN_NODE_BIN: ${err.message}`);
        assert.match(err.message, /warden-s1-onnx-worker/, `error must name the worker path: ${err.message}`);
        assert.match(err.message, /node/i, `error must name Node: ${err.message}`);
        return true;
      },
    );
    assert.equal(existsSync(sandbox.hostMarker), false, "the host executable must never launch the worker");
    assert.equal(existsSync(daemonMetadataPath(stateDir)), false, "a failed resolution must not leave daemon metadata");

    const missing = join(sandbox.emptyDir, "no-such-node");
    process.env.PI_WARDEN_NODE_BIN = missing;
    await assert.rejects(
      ensureWardenS1Daemon({ runtime: "onnx", mockWeights: true, stateDir, startupTimeoutMs: 5000 }),
      (err: Error) => {
        assert.match(err.message, /PI_WARDEN_NODE_BIN/, err.message);
        assert.ok(err.message.includes(missing), `error must name the bad override: ${err.message}`);
        return true;
      },
    );
    assert.equal(existsSync(sandbox.hostMarker), false);
  } finally {
    process.execPath = savedExecPath;
    setEnvValue("PATH", savedPath);
    setEnvValue("PI_WARDEN_NODE_BIN", savedNodeBin);
    rmSync(sandbox.dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});
