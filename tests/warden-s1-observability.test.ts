import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  daemonEvaluate,
  daemonLogPath,
  daemonMetadataPath,
  daemonStats,
  ensureWardenS1Daemon,
  isPidAlive,
  stopWardenS1Daemon,
} from "../src/warden-s1-daemon.js";
import { installStdoutErrorGuard, startOnnxWorkerServer } from "../src/warden-s1-onnx-worker.js";
import type { OnnxWorkerServerHandle } from "../src/warden-s1-onnx-worker.js";
import { appendLifecycleLine, DAEMON_LOG_MIN_BYTES } from "../src/warden-s1-log.js";

const QUESTIONS = { ok: { type: "noul", instructions: "Healthy?" } };
const ALLOWED_EVENT_KEYS = new Set([
  "ts",
  "pid",
  "instance_id",
  "event",
  "request_id",
  "route",
  "method",
  "status",
  "duration_ms",
  "session_ref",
  "reason",
  "queue_pending",
  "queue_running",
  "idle_sec",
  "requests_started",
  "requests_finished",
  "client_disconnects",
]);

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, pollMs = 25): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(pollMs);
  }
  return predicate();
}

interface StdoutCapture {
  events: () => Array<Record<string, unknown>>;
  lines: () => string[];
  restore: () => void;
}

/** Collect the worker's lifecycle lines written to stdout while the test drives it in-process; other writes pass through. */
function captureWorkerStdout(): StdoutCapture {
  const original = process.stdout.write.bind(process.stdout);
  const chunks: string[] = [];
  process.stdout.write = ((chunk: unknown, ...args: unknown[]): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
    if (text.startsWith('{"ts":"')) {
      chunks.push(text);
      return true;
    }
    return (original as (...rest: unknown[]) => boolean)(chunk, ...args);
  }) as typeof process.stdout.write;
  const lines = (): string[] =>
    chunks
      .join("")
      .split("\n")
      .filter((line) => line.trim().startsWith('{"ts":"'));
  return {
    lines,
    events: () =>
      lines().flatMap((line) => {
        const entry = JSON.parse(line) as Record<string, unknown>;
        return typeof entry.event === "string" ? [entry] : [];
      }),
    restore: () => {
      process.stdout.write = original as typeof process.stdout.write;
    },
  };
}

function isEventLine(entry: Record<string, unknown>): boolean {
  return typeof entry.event === "string";
}

/** Parse the daemon log's lifecycle JSON lines, ignoring the worker's `ready` line and any stray text. */
function readLogEvents(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(isEventLine);
}

async function getStats(handle: OnnxWorkerServerHandle): Promise<Record<string, unknown>> {
  const res = await fetch(`${handle.url}/stats`, {
    headers: { Authorization: `Bearer ${handle.token}` },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as Record<string, unknown>;
}

function postEvaluate(handle: OnnxWorkerServerHandle, sessionId: string, state: string): Promise<Response> {
  return fetch(`${handle.url}/v1/evaluate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${handle.token}`,
      "Content-Type": "application/json",
      "X-Warden-Session-Id": sessionId,
    },
    body: JSON.stringify({ state, questions: QUESTIONS }),
    signal: AbortSignal.timeout(15_000),
  });
}

test("request start and finish share one ws1-<12 hex> request id, carry counters, and redact tokens, bodies, diffs, and session ids", async () => {
  const capture = captureWorkerStdout();
  const token = "lifecycle-secret-token-abc";
  const rawSession = "raw-session-identifier-7c1";
  const rawUserText = "RAW_USER_TEXT_MARKER_9f2";
  const rawDiff = "RAW_DIFF_MARKER_1a";
  const handle = await startOnnxWorkerServer({ mockWeights: true, token, idleShutdownSec: 0 });
  try {
    const res = await postEvaluate(handle, rawSession, `## Turn 0\n${rawUserText}`);
    assert.equal(res.status, 200);
    const headerId = res.headers.get("x-typesafe-request-id") ?? "";
    assert.match(headerId, /^ws1-[0-9a-f]{12}$/, "response header keeps the ws1-<12 hex> form");
    await res.json();

    const events = capture.events();
    const mine = events.filter((entry) => entry.request_id === headerId);
    const start = mine.find((entry) => entry.event === "request_start");
    const finish = mine.find((entry) => entry.event === "request_finish");
    assert.ok(start, "request_start must carry the response header's request id");
    assert.ok(finish, "request_finish must carry the response header's request id");
    assert.equal(start.route, "/v1/evaluate");
    assert.equal(start.method, "POST");
    assert.equal(finish.status, 200);
    assert.ok(typeof finish.duration_ms === "number" && finish.duration_ms >= 0);

    for (const entry of [start, finish]) {
      assert.equal(entry.pid, process.pid);
      assert.equal(entry.instance_id, handle.instanceId);
      assert.match(String(entry.ts), /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(typeof entry.queue_pending, "number");
      assert.equal(typeof entry.queue_running, "number");
      assert.equal(typeof entry.idle_sec, "number");
      assert.equal(entry.requests_started, 1);
      assert.equal(entry.requests_finished, entry.event === "request_finish" ? 1 : 0);
      assert.equal(entry.client_disconnects, 0);
      assert.match(String(entry.session_ref), /^h[0-9a-f]{12}$/, "session id is logged only as a short hash");
      assert.notEqual(entry.session_ref, rawSession);
    }

    for (const entry of events) {
      for (const key of Object.keys(entry)) assert.ok(ALLOWED_EVENT_KEYS.has(key), `unexpected event field ${key}`);
    }

    const logged = capture.lines().join("\n");
    assert.equal(logged.includes(rawUserText), false, "no raw user text");
    assert.equal(logged.includes(rawDiff), false, "no diff text");
    assert.equal(logged.includes(rawSession), false, "no raw session id");
    assert.equal(logged.includes(token), false, "no auth token");
    assert.equal(logged.includes("authorization"), false, "no auth header");
  } finally {
    await handle.close();
    capture.restore();
  }
  assert.deepEqual(
    capture
      .events()
      .filter((entry) => entry.event === "shutdown")
      .map((entry) => entry.reason),
    ["api_close"],
    "the no-argument close keeps working and logs api_close",
  );
});

test("a client that closes early is logged once as a disconnect while the task still completes", async () => {
  const capture = captureWorkerStdout();
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, stepDelayMs: 250 });
  try {
    const controller = new AbortController();
    const aborted = fetch(`${handle.url}/v1/systemone`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${handle.token}`,
        "Content-Type": "application/json",
        "X-Warden-Session-Id": "disconnect-session-raw",
      },
      body: JSON.stringify({ state: "## Turn 0\nWorker disconnect check.", questions: QUESTIONS }),
      signal: controller.signal,
    }).catch(() => null);
    await sleep(80);
    controller.abort();
    await aborted;

    const finished = await waitUntil(
      () => handle.engine.requestsFinished === 1 && handle.engine.clientDisconnects === 1,
      20_000,
      50,
    );
    assert.equal(finished, true, "the disconnect is observed and the task still finishes");
    assert.equal(handle.engine.requestsServed, 1, "the task completes exactly once and no request is dropped");
    assert.equal(handle.engine.queue.pendingCount, 0);
    assert.equal(handle.engine.queue.inFlight, 0);

    const events = capture.events();
    const disconnects = events.filter((entry) => entry.event === "client_disconnect");
    assert.equal(disconnects.length, 1, "one disconnect event, never duplicated");
    assert.equal(disconnects[0]!.requests_finished, 0, "the disconnect is logged before the task finishes");
    assert.match(String(disconnects[0]!.session_ref), /^h[0-9a-f]{12}$/);
    assert.equal(events.filter((entry) => entry.event === "request_finish").length, 1);

    const after = await postEvaluate(handle, "normal-session", "## Turn 0\nNormal response.");
    assert.equal(after.status, 200);
    await after.json();
    assert.equal(
      capture.events().filter((entry) => entry.event === "client_disconnect").length,
      1,
      "a completed response is never logged as a disconnect",
    );
    assert.equal(handle.engine.clientDisconnects, 1);
  } finally {
    await handle.close();
    capture.restore();
  }
});

test("close threads its reason, keeps metadata removal, and the admin shutdown names its own reason", async () => {
  const capture = captureWorkerStdout();
  const dir = makeTempDir("ws1-obs-close-");
  try {
    const apiState = join(dir, "api.json");
    const api = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, stateFile: apiState });
    assert.equal(existsSync(apiState), true);
    await api.close();
    assert.equal(existsSync(apiState), false, "the no-argument close still removes its metadata file");
    assert.equal(api.engine.lastShutdownReason, "api_close");

    const signalState = join(dir, "signal.json");
    const signaled = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, stateFile: signalState });
    await signaled.close("sigterm");
    assert.equal(existsSync(signalState), false);
    assert.equal(signaled.engine.lastShutdownReason, "sigterm");

    const adminState = join(dir, "admin.json");
    const admin = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, stateFile: adminState });
    const res = await fetch(`${admin.url}/admin/shutdown`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(res.status, 200);
    await res.json();
    assert.equal(await waitUntil(() => admin.server.listening === false, 5000), true, "admin shutdown still closes the server");
    assert.equal(existsSync(adminState), false);
    assert.equal(admin.engine.lastShutdownReason, "admin_shutdown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    capture.restore();
  }

  const shutdowns = capture.events().filter((entry) => entry.event === "shutdown");
  assert.deepEqual(
    shutdowns.map((entry) => entry.reason),
    ["api_close", "sigterm", "admin_shutdown"],
    "each shutdown names its reason exactly once",
  );
  for (const entry of shutdowns) {
    assert.equal(typeof entry.queue_pending, "number");
    assert.equal(typeof entry.queue_running, "number");
    assert.equal(typeof entry.requests_started, "number");
    assert.equal(typeof entry.requests_finished, "number");
    assert.equal(typeof entry.client_disconnects, "number");
  }
});

test("the real daemon logs idle_timeout, sigterm and sigint on the process path", async () => {
  const idleDir = makeTempDir("ws1-obs-idle-");
  const termDir = makeTempDir("ws1-obs-sigterm-");
  const intDir = makeTempDir("ws1-obs-sigint-");
  try {
    const idle = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir: idleDir,
      idleShutdownSec: 1,
      startupTimeoutMs: 20_000,
      healthTimeoutMs: 1500,
    });
    assert.equal(isPidAlive(idle.pid), true);
    const idleExit = await waitUntil(
      () => !isPidAlive(idle.pid) && !existsSync(daemonMetadataPath(idleDir)),
      20_000,
      100,
    );
    assert.equal(idleExit, true, "the idle timeout still exits the daemon and removes its metadata");
    const idleReasons = readLogEvents(daemonLogPath(idleDir))
      .filter((entry) => entry.event === "shutdown")
      .map((entry) => entry.reason);
    assert.deepEqual(idleReasons, ["idle_timeout"]);

    for (const [dir, signal, reason] of [
      [termDir, "SIGTERM", "sigterm"],
      [intDir, "SIGINT", "sigint"],
    ] as const) {
      const ep = await ensureWardenS1Daemon({
        runtime: "onnx",
        mockWeights: true,
        stateDir: dir,
        idleShutdownSec: 60,
        startupTimeoutMs: 20_000,
        healthTimeoutMs: 1500,
      });
      assert.equal(isPidAlive(ep.pid), true);
      process.kill(ep.pid, signal);
      assert.equal(
        await waitUntil(() => !isPidAlive(ep.pid) && !existsSync(daemonMetadataPath(dir)), 15_000, 100),
        true,
        `${signal} still exits the daemon`,
      );
      const reasons = readLogEvents(daemonLogPath(dir))
        .filter((entry) => entry.event === "shutdown")
        .map((entry) => entry.reason);
      assert.deepEqual(reasons, [reason], `${signal} logs its own reason once`);
    }
  } finally {
    for (const dir of [idleDir, termDir, intDir]) {
      await stopWardenS1Daemon(dir, 3000).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("health and stats keep every old field, advance the new counters across two samples, and emit no lines for GET probes", async () => {
  const capture = captureWorkerStdout();
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0 });
  try {
    const before = await getStats(handle);
    for (const key of [
      "status",
      "runtime",
      "pid",
      "instance_id",
      "model",
      "model_dir",
      "idle_shutdown_sec",
      "idle_sec",
      "in_flight",
      "rss_mb",
      "active_session_id",
      "active_prefix_tokens",
      "l2_ram_sessions",
      "l3_disk_sessions",
      "zstd_enabled",
      "requests_served",
      "prewarms_served",
      "cache_exact_hits",
      "cache_delta_hits",
      "cache_boundary_healed_hits",
      "cache_misses",
      "l1_hits",
      "l2_ram_swaps",
      "l3_disk_swaps",
      "swap_ms_p50",
      "swap_ms_p95",
      "latency_ms_p50",
      "latency_ms_p95",
    ]) {
      assert.ok(key in before, `stats lost the existing field ${key}`);
    }
    assert.equal(before.requests_started, 0);
    assert.equal(before.requests_finished, 0);
    assert.equal(before.client_disconnects, 0);
    assert.equal(before.queue_pending, 0);
    assert.equal(before.queue_running, 0);
    assert.equal(before.last_shutdown_reason, null);
    assert.match(String(before.last_activity_at), /^\d{4}-\d{2}-\d{2}T/);
    const activityBefore = Date.parse(String(before.last_activity_at));

    const res = await postEvaluate(handle, "sample-session", "## Turn 0\nTwo-sample check.");
    assert.equal(res.status, 200);
    await res.json();

    const after = await getStats(handle);
    assert.equal(after.requests_served, 1, "requests_served keeps its meaning");
    assert.equal(after.requests_started, 1);
    assert.equal(after.requests_finished, 1);
    assert.equal(after.client_disconnects, 0);
    assert.equal(after.queue_pending, 0);
    assert.equal(after.queue_running, 0);
    assert.ok(Date.parse(String(after.last_activity_at)) >= activityBefore, "last_activity_at advances with work");

    const eventCount = capture.events().length;
    assert.equal(eventCount, 2, "one POST emits exactly a start and a finish line");
    for (let i = 0; i < 60; i++) {
      for (const route of ["/health", "/stats", "/v1/models"]) {
        const probe = await fetch(`${handle.url}${route}`, {
          headers: { Authorization: `Bearer ${handle.token}` },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(probe.status, 200);
        await probe.json();
      }
    }
    assert.equal(capture.events().length, eventCount, "routine GET probes emit no lifecycle lines");
  } finally {
    await handle.close();
    capture.restore();
  }
});

test("a probe flood cannot grow the daemon log, and lifecycle lines land in the same bounded log", async () => {
  const stateDir = makeTempDir("ws1-obs-flood-");
  const logMaxBytes = 4096;
  const logPath = daemonLogPath(stateDir);
  try {
    const ep = await ensureWardenS1Daemon({
      runtime: "onnx",
      mockWeights: true,
      stateDir,
      idleShutdownSec: 60,
      startupTimeoutMs: 20_000,
      healthTimeoutMs: 1500,
      logMaxBytes,
    });
    const sizeBefore = statSync(logPath).size;
    for (let i = 0; i < 150; i++) {
      for (const route of ["/health", "/stats", "/v1/models"]) {
        const probe = await fetch(`${ep.url}${route}`, {
          headers: { Authorization: `Bearer ${ep.token}` },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(probe.status, 200);
        await probe.json();
      }
    }
    assert.equal(statSync(logPath).size, sizeBefore, "450 routine probes write zero log bytes");

    await daemonEvaluate(ep, { state: "## Turn 0\nLogged request.", questions: QUESTIONS }, { sessionId: "flood-session" });
    const stats = await daemonStats(ep);
    assert.equal(stats.requests_started, 1);
    assert.equal(stats.requests_finished, 1);

    // Stopping the daemon is itself a POST /admin/shutdown, so it is lifecycle-logged like any other non-GET request.
    await stopWardenS1Daemon(stateDir, 5000);
    const events = readLogEvents(logPath);
    const evaluated = events.filter((entry) => entry.route === "/v1/systemone");
    const started = evaluated.filter((entry) => entry.event === "request_start");
    const finished = evaluated.filter((entry) => entry.event === "request_finish");
    assert.equal(started.length, 1);
    assert.equal(finished.length, 1);
    assert.match(String(started[0]!.request_id), /^ws1-[0-9a-f]{12}$/);
    assert.equal(started[0]!.request_id, finished[0]!.request_id);
    assert.equal(finished[0]!.status, 200);
    assert.equal(
      events.filter((entry) => entry.event === "request_start" && entry.route === "/admin/shutdown").length,
      1,
      "the stop's admin shutdown is logged as its own request",
    );
    assert.deepEqual(
      events
        .filter((entry) => entry.event === "shutdown")
        .map((entry) => entry.reason),
      ["admin_shutdown"],
    );

    const backupSize = existsSync(`${logPath}.1`) ? statSync(`${logPath}.1`).size : 0;
    assert.ok(
      statSync(logPath).size + backupSize <= 2 * logMaxBytes,
      "active plus backup log stays within the existing rotation cap",
    );
  } finally {
    await stopWardenS1Daemon(stateDir, 5000).catch(() => undefined);
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("lifecycle logging is fail-open when stdout throws", async () => {
  const dir = makeTempDir("ws1-obs-epipe-");
  const stateFile = join(dir, "daemon.json");
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, stateFile });
  const original = process.stdout.write.bind(process.stdout);
  try {
    process.stdout.write = ((chunk: unknown, ...args: unknown[]): boolean => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
      if (text.startsWith('{"ts":"')) throw new Error("EPIPE");
      return (original as (...rest: unknown[]) => boolean)(chunk, ...args);
    }) as typeof process.stdout.write;

    const res = await postEvaluate(handle, "epipe-session", "## Turn 0\nEPIPE check.");
    assert.equal(res.status, 200);
    await res.json();
    assert.equal(handle.engine.requestsServed, 1, "a logging failure cannot fail the request");
    await handle.close();
    assert.equal(existsSync(stateFile), false, "a logging failure cannot prevent metadata removal");
  } finally {
    process.stdout.write = original as typeof process.stdout.write;
    await handle.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shutdown reasons are allowlisted and arbitrary text never reaches logs or stats", async () => {
  const capture = captureWorkerStdout();
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0 });
  try {
    await handle.close("RAW_SHUTDOWN_REASON_MARKER");
    assert.equal(handle.engine.lastShutdownReason, "unknown");
    assert.equal(handle.engine.stats().last_shutdown_reason, "unknown");
  } finally {
    await handle.close().catch(() => undefined);
    capture.restore();
  }
  const shutdowns = capture.events().filter((entry) => entry.event === "shutdown");
  assert.deepEqual(shutdowns.map((entry) => entry.reason), ["unknown"]);
  assert.equal(capture.lines().join("\n").includes("RAW_SHUTDOWN_REASON_MARKER"), false);
});

test("queue_running reports the pump separately from in_flight for non-inference work", async () => {
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0 });
  try {
    const pending = handle.engine.queue.enqueue(0, false, async () => {
      await sleep(150);
    });
    const during = await getStats(handle);
    assert.equal(during.queue_running, 1, "the non-inference pump is running");
    assert.equal(during.in_flight, 0, "no inference is running");
    await pending;
    await waitUntil(() => !handle.engine.queue.isRunning, 1000);
    const after = await getStats(handle);
    assert.equal(after.queue_running, 0);
    assert.equal(after.in_flight, 0);
  } finally {
    await handle.close();
  }
});

test("the bounded append counts bytes including the newline, rotates once past the cap, and never clamps a long line", async () => {
  const dir = makeTempDir("ws1-obs-append-");
  const cap = DAEMON_LOG_MIN_BYTES;
  const logPath = join(dir, "lifecycle.log");
  const backupPath = `${logPath}.1`;
  const bytes = (text: string): number => Buffer.byteLength(`${text}\n`, "utf8");
  const sizeOf = (path: string): number | null => (existsSync(path) ? statSync(path).size : null);
  try {
    const line = "x".repeat(200);

    // A fresh path is created owner-only, and the first line never rotates.
    assert.equal(appendLifecycleLine(logPath, line, cap), true);
    assert.equal(statSync(logPath).mode & 0o777, 0o600, "the log file is owner-only");
    assert.equal(sizeOf(backupPath), null, "the first line never rotates");

    // An exact fit stays in the active log; one byte more rotates exactly once.
    writeFileSync(logPath, "f".repeat(cap - bytes(line)));
    assert.equal(appendLifecycleLine(logPath, line, cap), true);
    assert.equal(sizeOf(backupPath), null, "an exact fit does not rotate");
    assert.equal(sizeOf(logPath), cap);
    rmSync(backupPath, { force: true });
    writeFileSync(logPath, "f".repeat(cap - bytes(line) + 1));
    assert.equal(appendLifecycleLine(logPath, line, cap), true);
    assert.equal(sizeOf(backupPath), cap - bytes(line) + 1, "one byte over the cap rotates once");
    assert.equal(sizeOf(logPath), bytes(line));

    // A multibyte line is measured in bytes, not UTF-16 code units.
    const multibyte = `${"á".repeat(300)}→`;
    assert.ok(Buffer.byteLength(multibyte, "utf8") > multibyte.length, "the fixture spans several bytes per character");
    rmSync(backupPath, { force: true });
    writeFileSync(logPath, "f".repeat(cap - Buffer.byteLength(multibyte, "utf8") + 2));
    assert.equal(appendLifecycleLine(logPath, multibyte, cap), true);
    assert.equal(sizeOf(backupPath) !== null, true, "the byte count decides rotation, not the character count");
    assert.equal(sizeOf(logPath), bytes(multibyte));
    assert.equal(sizeOf(logPath)! <= cap, true);

    // A line longer than the cap is written whole, once, and is not clamped or retried.
    rmSync(backupPath, { force: true });
    writeFileSync(logPath, "seed\n");
    const oversized = "o".repeat(cap + 500);
    assert.equal(appendLifecycleLine(logPath, oversized, cap), true);
    assert.equal(sizeOf(backupPath), 5, "the oversized line rotates the seed away first");
    assert.equal(sizeOf(logPath), bytes(oversized), "an oversized line is written whole");
    assert.equal(readFileSync(logPath, "utf8"), `${oversized}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a log path that cannot be written drops the lines and changes no request, queue, or cleanup state", async () => {
  const dir = makeTempDir("ws1-obs-perm-");
  const readOnly = join(dir, "readonly");
  const stateFile = join(dir, "daemon.json");
  mkdirSync(readOnly, { mode: 0o500 });
  try {
    const handle = await startOnnxWorkerServer({
      mockWeights: true,
      idleShutdownSec: 0,
      stateFile,
      logFile: join(readOnly, "lifecycle.log"),
      logMaxBytes: 1024,
    });
    try {
      const res = await postEvaluate(handle, "perm-session", "## Turn 0\nUnwritable log.");
      assert.equal(res.status, 200, "a failed append cannot fail the request");
      await res.json();
      assert.equal(handle.engine.requestsServed, 1);
      assert.equal(handle.engine.requestsStarted, 1);
      assert.equal(handle.engine.requestsFinished, 1);
      assert.equal(handle.engine.queue.pendingCount, 0);
      assert.equal(handle.engine.queue.inFlight, 0);
      assert.equal(existsSync(join(readOnly, "lifecycle.log")), false, "the failed append wrote nothing");
    } finally {
      await handle.close();
    }
    assert.equal(existsSync(stateFile), false, "a failed append cannot prevent metadata removal");
    assert.equal(handle.engine.lastShutdownReason, "api_close");
  } finally {
    chmodSync(readOnly, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a piped stdout EPIPE drops only the line, while the request finishes once and metadata is removed", async () => {
  const dir = makeTempDir("ws1-obs-epipe-pipe-");
  const stateFile = join(dir, "daemon.json");
  const token = "epipe-regression-token";
  const workerEntry = resolve(dirname(fileURLToPath(import.meta.url)), "../src/warden-s1-onnx-worker.ts");
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      workerEntry,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--state-dir",
      dir,
      "--state-file",
      stateFile,
      "--idle-shutdown-sec",
      "3",
      "--token",
      token,
      "--mock-weights",
    ],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdoutText = "";
  let stderrText = "";
  const ready = new Promise<Record<string, unknown> | null>((resolveP) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutText += chunk.toString("utf8");
      const line = stdoutText.split("\n").find((entry) => entry.includes('"ready":true'));
      if (line) {
        resolveP(JSON.parse(line) as Record<string, unknown>);
        stdoutText = "";
      }
    });
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  const exited = new Promise<number | null>((resolveP) => child.once("exit", (code) => resolveP(code)));
  try {
    const readyInfo = await Promise.race([ready, sleep(30_000).then(() => null)]);
    assert.ok(readyInfo, `the worker never became ready: ${stderrText}`);
    // Break the pipe: the worker's next stdout write fails the way a dead reader makes it fail.
    child.stdout.destroy();
    await sleep(200);

    const res = await fetch(`http://127.0.0.1:${String(readyInfo.port)}/v1/evaluate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ state: "## Turn 0\nEPIPE regression.", questions: QUESTIONS }),
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(res.status, 200, "a broken stdout cannot fail the request");
    await res.json();

    const code = await Promise.race([exited, sleep(20_000).then(() => "timeout" as const)]);
    assert.equal(code, 0, `the worker exits cleanly on its idle timeout, not from a write error: ${stderrText}`);
    assert.equal(existsSync(stateFile), false, "the idle shutdown still removes the metadata file");
    assert.equal(/Unhandled 'error' event/.test(stderrText), false, "no unhandled stream error reaches stderr");
  } finally {
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stdout guard drops an EPIPE line and reports any other write error on stderr", () => {
  const stream = new PassThrough();
  const stderrWrites: string[] = [];
  const originalStderr = process.stderr.write.bind(process.stderr);
  const detach = installStdoutErrorGuard(stream);
  let unrelated: unknown = null;
  process.stderr.write = ((chunk: unknown): boolean => {
    stderrWrites.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    stream.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    process.stderr.write = originalStderr as typeof process.stderr.write;
    assert.equal(stderrWrites.length, 0, "an EPIPE drops the line without noise");
    process.stderr.write = ((chunk: unknown): boolean => {
      stderrWrites.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
      return true;
    }) as typeof process.stderr.write;
    stream.emit("error", Object.assign(new Error("disk gone"), { code: "EIO" }));
  } catch (err) {
    unrelated = err;
  } finally {
    process.stderr.write = originalStderr as typeof process.stderr.write;
    detach();
  }
  assert.equal(unrelated, null, "neither error escapes as a throw");
  assert.match(stderrWrites.join(""), /stdout write failed \(EIO: disk gone\)/, "an unrelated error is not silent");
  assert.equal(stream.listenerCount("error"), 0, "the handler is removed by reference");
});

test("PUT and DELETE answer 405 with a ws1 header and never emit a lifecycle line", async () => {
  const capture = captureWorkerStdout();
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0 });
  try {
    const ids: string[] = [];
    for (const method of ["PUT", "DELETE"]) {
      const res = await fetch(`${handle.url}/v1/evaluate`, {
        method,
        headers: { Authorization: `Bearer ${handle.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(res.status, 405);
      const headerId = res.headers.get("x-typesafe-request-id") ?? "";
      assert.match(headerId, /^ws1-[0-9a-f]{12}$/, `${method} keeps the response id header`);
      ids.push(headerId);
      await res.json();
    }
    assert.equal(capture.events().length, 0, "a non-POST method emits no lifecycle line");

    const ok = await postEvaluate(handle, "method-session", "## Turn 0\nPOST only.");
    assert.equal(ok.status, 200);
    await ok.json();
    const postId = ok.headers.get("x-typesafe-request-id") ?? "";
    const events = capture.events();
    assert.equal(events.length, 2, "the POST still logs its start and finish");
    assert.equal(events.some((entry) => ids.includes(String(entry.request_id))), false, "a 405 id names no logged line");
    assert.equal(events.every((entry) => entry.request_id === postId), true);
  } finally {
    await handle.close();
    capture.restore();
  }
});

test("an explicit --log-file rotates lifecycle lines live and keeps every line on the reopened path", async () => {
  const dir = makeTempDir("ws1-obs-live-rotate-");
  const logPath = join(dir, "worker.log");
  const backupPath = `${logPath}.1`;
  const cap = 1024;
  const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, logFile: logPath, logMaxBytes: cap });
  try {
    for (let i = 0; i < 12; i++) {
      const res = await postEvaluate(handle, "live-rotate", `## Turn 0\nRotation ${i}.`);
      assert.equal(res.status, 200);
      await res.json();
    }
    assert.equal(existsSync(backupPath), true, "the lifecycle appends rotate the active log once it fills");
    assert.ok(statSync(logPath).size <= cap, "the active log stays within the cap");
    assert.ok(statSync(backupPath).size <= cap, "the backup stays within the cap");
  } finally {
    await handle.close();
  }
  try {
    assert.ok(existsSync(logPath), "the active path exists after shutdown");
    const active = readFileSync(logPath, "utf8").split("\n").filter((line) => line.trim().startsWith("{"));
    const backup = existsSync(backupPath)
      ? readFileSync(backupPath, "utf8").split("\n").filter((line) => line.trim().startsWith("{"))
      : [];
    const kept = [...backup, ...active].map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(kept.length > 2, "lifecycle lines landed in the rotated files, not on an old inode");
    assert.equal(kept.every((entry) => entry.instance_id === handle.instanceId), true);
    assert.equal(kept.every((entry) => typeof entry.event === "string"), true);
    assert.equal(
      statSync(logPath).size + (existsSync(backupPath) ? statSync(backupPath).size : 0) <= 2 * cap,
      true,
      "ordinary lifecycle lines keep active plus backup within 2 * cap",
    );
    const last = JSON.parse(active[active.length - 1]!) as Record<string, unknown>;
    assert.equal(last.event, "shutdown", "the final shutdown line follows a rotation onto the live path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
