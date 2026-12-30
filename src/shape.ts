import { isMode } from "./config.js";
import type { WardenConfig } from "./config.js";
import { resolveJudgmentBackend } from "./backend.js";
import { redact } from "./redact.js";
import { DEFAULT_TEMPLATES } from "./widget.js";

/** The config layout this extension build expects; compared with the loaded config module's CONFIG_SCHEMA. */
export const EXPECTED_SCHEMA = 20;

export interface ShapeResult {
  config: WardenConfig;
  /** Sections that were absent from the loaded config and are now disabled. Empty when the config was complete. */
  missing: string[];
}

const off = { enabled: false };
// Duplicated from defaultConfig(): this file must work when the config module is stale and lacks the key.
const coreTools = () => ["read", "bash", "edit", "write", "grep", "find", "ls"];
const proseOff = () => ({ ...off, audience: "technical", threshold: 1, trend: 3, minChars: 1 });
const maskOff = () => ({ ...off, epochTurns: 8, keepRecentTurns: 6, minSweepBytes: 32768, minObsChars: 2000, images: false, supersededReads: false, resolvedChecks: false });
const taintOff = () => ({ ...off, holdTrifecta: false, holdSecretEgress: false, holdInjectionEgress: false, jevDeclassify: false, warnUntrustedHttpWrite: false, allowHosts: [] as string[], trustedMcpSourceServers: [] as string[], trustedMcpSinkServers: [] as string[] });
// No provider is stateful until the user declares one: a stale config module declares none, as before the section existed.
const providersOff = () => ({ stateful: [] as string[] });
const localModelOff = () => ({ autoDownload: false, runtime: "auto" as const, idleShutdownSec: 1800, prewarmTimeoutMs: 15_000 });
// A stale config module hands back either its own resolution or a raw value; both end up resolved here.
const resolveSetting = (source: Partial<WardenConfig>) => source.backendRefusal !== undefined
  ? { typesafeBackend: source.typesafeBackend, backendRefusal: source.backendRefusal }
  : resolveJudgmentBackend(source.typesafeBackend);

/**
 * `loadConfig()` always returns a complete object, yet live sessions crashed at `config.slop.prose.enabled` after a package
 * update. A partially updated module graph (extension from one version, config from another) is the only known way to get
 * there. Whatever the cause, a missing section disables that guard and is reported instead of throwing inside Pi's event loop.
 */
export function completeConfig(loaded: Partial<WardenConfig> | undefined): ShapeResult {
  const source = (loaded ?? {}) as Partial<WardenConfig>;
  const missing: string[] = [];
  const section = <K extends keyof WardenConfig>(key: K, fallback: WardenConfig[K]): WardenConfig[K] => {
    const value = source[key];
    if (value !== undefined && value !== null && typeof value === "object") return value as WardenConfig[K];
    missing.push(key);
    return fallback;
  };
  const backend = resolveSetting(source);
  const config: WardenConfig = {
    enabled: source.enabled ?? true,
    typesafe: source.typesafe ?? false,
    typesafeBackend: backend.typesafeBackend,
    backendRefusal: backend.backendRefusal,
    localModel: section("localModel", localModelOff()),
    mode: isMode(source.mode) ? source.mode : "steer",
    timeoutMs: source.timeoutMs ?? 5000,
    maxRequests: source.maxRequests ?? 500,
    notices: source.notices ?? false,
    action: section("action", { ...off, tools: [], failOpen: true, ask: { enabled: false }, traceSample: 0, timeoutMs: 5000, irreversible: { warn: 1, confirm: 1 }, offTask: { warn: 1 }, intentMismatch: 1, visibleMismatch: 1, shouldProceed: { threshold: 0.6 }, feedbackLog: false, commandRules: [], commandDenyRules: [], exemptRules: [], pathRules: [], armingRules: [], ephemeralRoots: [], escalationThreshold: 0.85, floor: "evidence" }),
    stuck: section("stuck", { ...off, window: 12, minFailures: 3, cooldown: 3, sameStrategy: 1, churnThreshold: 5, nudge: false, repeatSteer: false, evidence: false, diffLimit: 3000, tailLimit: 1000, inlineFeedback: true, editRevert: false, fileThrashThreshold: 0, longCycleThreshold: 0 }),
    done: section("done", { ...off, claimsDone: 1, nudge: false, autonomousGate: true, uiProof: false, uiFiles: [], visualTools: { commands: [], commandWords: [], tools: [], images: [] } }),
    cause: section("cause", { ...off, claimsCause: 1, nudge: false, windowDays: 7 }),
    slop: section("slop", { ...off, threshold: 1, prose: proseOff() }),
    security: section("security", { ...off, threshold: 1, maskOutput: false, shareLinkParams: [] }),
    rules: section("rules", { ...off, cadence: "turn", inlineFeedback: true, autonomousGate: true, system0: true, threshold: 1, softThreshold: 0, files: [], fallback: false, maxChars: 500, maxRequests: 1, exclude: [], skip: [], auditExtensions: [], sensitivePaths: {} }),
    // A missing section turns the turn-start reminder off: it is new, so nothing it says was expected.
    rulesAtTurnStart: section("rulesAtTurnStart", { ...off, threshold: 1 }),
    context: section("context", { ...off, tailMinChars: 1, confidence: 1, duplicateMinChars: Number.MAX_SAFE_INTEGER, duplicateNote: false, recallTool: "none", formatConfidence: 1, compactAppendix: true, dedupeRuns: false, dedupeMessages: false, largeOutput: { ...off, threshold: 1 }, filter: { ...off, chunkChars: 2000, minScore: 1.5, maxKeptChars: 6000, timeoutMs: 4000 }, mask: maskOff() }),
    runaway: section("runaway", { ...off, repeats: Number.MAX_SAFE_INTEGER, thinkingRepeats: Number.MAX_SAFE_INTEGER, minChars: Number.MAX_SAFE_INTEGER, recover: false }),
    notify: section("notify", { ...off, cooldownMs: 0, command: [] }),
    // A stale config module leaves the judge trusted: never pausing is today's behaviour, not a new failure mode.
    judge: section("judge", { failuresBeforeCooldown: Number.MAX_SAFE_INTEGER, cooldownMs: 0 }),
    subagent: section("subagent", { ...off, wake: false, observer: false, threshold: 1, cooldownMs: 0 }),
    widget: section("widget", { ...off, placement: "aboveEditor", barMode: "live", shortcut: "", panelWidth: "40%", action: "", stuck: "", done: "", cause: "", prose: "", security: "", context: "", runaway: "", rules: "", subagent: "" }),
    // A missing section turns the notes off: the guard is new, so nothing it says was expected.
    waste: section("waste", { ...off, tip: false, every: 20, sleep: false, paging: false, search: false, recheck: false }),
    learning: section("learning", { patternAnalysis: true, retentionDays: 365, allowedRetentionDays: 90 }),
    prefs: section("prefs", { enabled: false, inject: false }),
    // A missing section reads the shipped window and arms no quiet window: the judge stays on, as before the pass existed.
    improve: section("improve", { days: 7, quietMs: 0 }),
    // The trial is new and off by default: a stale config module has no trial, nothing is suppressed, and no delivery changes.
    trial: section("trial", { silentHalf: false }),
    // A missing section keeps Pi's own compaction summary, as before the section existed.
    compaction: section("compaction", { ...off, keepThreshold: 1, maxSummaryTokens: 1000, timeoutMs: 1, maxRequests: 1, skipProviders: [] }),
    providers: section("providers", providersOff()),
    // A missing section disables taint holds until Pi restarts on the matching config module.
    taint: section("taint", taintOff()),
    // An older config module collects no warnings.
    warnings: Array.isArray(source.warnings) ? source.warnings : [],
    conscience: section("conscience", { enabled: false, skills: { mode: "recommend", exclude: [] }, tools: { enabled: true, exclude: [] }, skipTools: coreTools(), timeoutMs: 3000, maxAssessments: 3, maxNudges: 2, maxSkillBytes: 32768, maxLoadedBytes: 65536, recommendThreshold: 0.80, advanceThreshold: 0.70, localTopK: 31, localFloor: 0.5 }),
  };
  // A missing/invalid runtime section falls back to disabled conscience, no loads, and the existing update warning.
  if (typeof config.conscience !== "object" || config.conscience === null) {
    missing.push("conscience");
    config.conscience = { enabled: false, skills: { mode: "recommend", exclude: [] }, tools: { enabled: true, exclude: [] }, skipTools: coreTools(), timeoutMs: 3000, maxAssessments: 3, maxNudges: 2, maxSkillBytes: 32768, maxLoadedBytes: 65536, recommendThreshold: 0.80, advanceThreshold: 0.70, localTopK: 31, localFloor: 0.5 };
  }
  if (typeof config.conscience.skills !== "object" || config.conscience.skills === null) {
    config.conscience = { ...config.conscience, skills: { mode: "recommend", exclude: [] } };
  }
  if (typeof config.conscience.tools !== "object" || config.conscience.tools === null) {
    config.conscience = { ...config.conscience, tools: { enabled: true, exclude: [] } };
  }
  if (!Array.isArray(config.conscience.skipTools)) {
    config.conscience = { ...config.conscience, skipTools: coreTools() };
  }
  if (typeof config.slop.prose !== "object" || config.slop.prose === null) {
    missing.push("slop.prose");
    config.slop = { ...config.slop, prose: proseOff() };
  }
  // 0.7 added fields inside the context section; an older config module leaves them undefined.
  if (typeof config.context.duplicateMinChars !== "number" || typeof config.context.formatConfidence !== "number" || typeof config.context.recallTool !== "string") {
    missing.push("context.saver");
    config.context = { ...config.context, duplicateMinChars: Number.MAX_SAFE_INTEGER, recallTool: "none", formatConfidence: 1 };
  }
  // The stuck evidence section was added inside the stuck section later than the section itself; an older config
  // module leaves it undefined, and the shipped default (on) applies.
  if (typeof config.stuck.evidence !== "boolean") config.stuck = { ...config.stuck, evidence: true };
  if (typeof config.stuck.inlineFeedback !== "boolean") config.stuck = { ...config.stuck, inlineFeedback: true };
  if (typeof config.stuck.editRevert !== "boolean") config.stuck = { ...config.stuck, editRevert: true };
  if (typeof config.stuck.fileThrashThreshold !== "number") config.stuck = { ...config.stuck, fileThrashThreshold: 6 };
  if (typeof config.stuck.longCycleThreshold !== "number") config.stuck = { ...config.stuck, longCycleThreshold: 4 };
  if (typeof config.done.autonomousGate !== "boolean") config.done = { ...config.done, autonomousGate: true };
  if (typeof config.context.duplicateNote !== "boolean") config.context = { ...config.context, duplicateNote: false };
  // The large-output question was added inside the context section later than the section itself; an older config module leaves it undefined and the question is not asked.
  if (typeof config.context.largeOutput !== "object" || config.context.largeOutput === null) config.context = { ...config.context, largeOutput: { ...off, threshold: 1 } };
  // Run deduplication was added inside the context section later than the section itself; an older config module leaves it undefined and nothing is cut.
  if (typeof config.context.dedupeRuns !== "boolean") config.context = { ...config.context, dedupeRuns: false };
  if (typeof config.context.dedupeMessages !== "boolean") config.context = { ...config.context, dedupeMessages: false };
  // The context filter was added inside the context section later than the section itself; an older config module leaves it undefined and the filter stays off.
  if (typeof config.context.filter !== "object" || config.context.filter === null) config.context = { ...config.context, filter: { ...off, chunkChars: 2000, minScore: 1.5, maxKeptChars: 6000, timeoutMs: 4000 } };
  if (typeof config.context.mask !== "object" || config.context.mask === null) {
    missing.push("context.mask");
    config.context = { ...config.context, mask: maskOff() };
  }
  if (typeof config.widget.panelWidth !== "string" && typeof config.widget.panelWidth !== "number") config.widget = { ...config.widget, panelWidth: "40%" };
  // The feedback log flag was added inside the action section later than the section itself; an older config module leaves it undefined and the log stays on.
  if (typeof config.action.feedbackLog !== "boolean") config.action = { ...config.action, feedbackLog: true };
  // The ask gate was added inside the action section later than the section itself; an older config module leaves it undefined and the gate stays on.
  if (typeof config.action.ask !== "object" || config.action.ask === null || typeof config.action.ask.enabled !== "boolean") config.action = { ...config.action, ask: { enabled: true } };
  // The trace-only sample defaults to 0 (off); an older config module leaves it undefined and keeps sampling off.
  if (typeof config.action.traceSample !== "number") config.action = { ...config.action, traceSample: 0 };
  // The allowed-call retention was added inside the learning section later than the section itself; an older config module leaves it undefined and the 90-day default applies.
  if (typeof config.learning.allowedRetentionDays !== "number") config.learning = { ...config.learning, allowedRetentionDays: 90 };
  if (typeof config.action.intentMismatch !== "number") config.action = { ...config.action, intentMismatch: 0.9 };
  if (typeof config.action.visibleMismatch !== "number") config.action = { ...config.action, visibleMismatch: 0.8 };
  if (typeof config.action.shouldProceed !== "object" || config.action.shouldProceed === null) config.action = { ...config.action, shouldProceed: { threshold: 0.6 } };
  // 1.0 renamed shouldProceed.hold to shouldProceed.threshold; an older config module still delivers `hold`.
  if (typeof config.action.shouldProceed.threshold !== "number") {
    const hold = (config.action.shouldProceed as { hold?: unknown }).hold;
    config.action = { ...config.action, shouldProceed: { threshold: typeof hold === "number" ? hold : 0.6 } };
  }
  if (typeof config.action.escalationThreshold !== "number") config.action = { ...config.action, escalationThreshold: 0.85 };
  if (config.action.floor !== "level" && config.action.floor !== "evidence") config.action = { ...config.action, floor: "evidence" };
  if (config.rules.cadence !== "turn" && config.rules.cadence !== "edit") config.rules = { ...config.rules, cadence: "turn" };
  if (typeof config.rules.inlineFeedback !== "boolean") config.rules = { ...config.rules, inlineFeedback: true };
  if (typeof config.rules.autonomousGate !== "boolean") config.rules = { ...config.rules, autonomousGate: true };
  if (typeof config.rules.system0 !== "boolean") config.rules = { ...config.rules, system0: true };
  // The soft rules tier was added inside the rules section later than the section itself; an older config module leaves it undefined and the tier stays off.
  if (typeof config.rules.softThreshold !== "number") config.rules = { ...config.rules, softThreshold: 0 };
  // The request limit was added inside the rules section later too; an older config module gets the one request it always sent.
  if (typeof config.rules.maxRequests !== "number") config.rules = { ...config.rules, maxRequests: 1 };
  // The audit's extra extensions were added inside the rules section later; an older config module adds none to the built-in set, and an entry that is not a string names nothing.
  if (!Array.isArray(config.rules.auditExtensions)) config.rules = { ...config.rules, auditExtensions: [] };
  else if (config.rules.auditExtensions.some(extension => typeof extension !== "string")) config.rules = { ...config.rules, auditExtensions: config.rules.auditExtensions.filter((extension): extension is string => typeof extension === "string") };
  // The turn-start reminder was added after the rules section; an older config module leaves it undefined and the reminder stays off.
  if (typeof config.rulesAtTurnStart?.threshold !== "number") config.rulesAtTurnStart = { ...off, threshold: 1 };
  if (typeof config.rulesAtTurnStart.enabled !== "boolean") config.rulesAtTurnStart = { ...config.rulesAtTurnStart, enabled: false };
  // The command rules were added inside the action section later than the section itself; an older config module leaves them undefined.
  if (!Array.isArray(config.action.commandRules)) config.action = { ...config.action, commandRules: [] };
  if (!Array.isArray(config.action.commandDenyRules)) config.action = { ...config.action, commandDenyRules: [] };
  if (!Array.isArray(config.action.exemptRules)) config.action = { ...config.action, exemptRules: [] };
  if (!Array.isArray(config.action.pathRules)) config.action = { ...config.action, pathRules: [] };
  if (!Array.isArray(config.action.armingRules)) config.action = { ...config.action, armingRules: [] };
  if (!Array.isArray(config.action.ephemeralRoots)) config.action = { ...config.action, ephemeralRoots: [] };
  else if (config.action.ephemeralRoots.some(root => typeof root !== "string")) config.action = { ...config.action, ephemeralRoots: config.action.ephemeralRoots.filter((root): root is string => typeof root === "string") };
  // 0.12 renamed offTask.confirm, then the second off-task threshold went with the steer it fed; an older config module still delivers one.
  if (typeof config.action.offTask?.warn !== "number") config.action = { ...config.action, offTask: { warn: 1 } };
  // The runaway guard added its template later than the other sections; an older widget section renders the default line.
  if (typeof config.widget.runaway !== "string") config.widget = { ...config.widget, runaway: DEFAULT_TEMPLATES.runaway };
  if (typeof config.widget.rules !== "string") config.widget = { ...config.widget, rules: DEFAULT_TEMPLATES.rules };
  if (typeof config.subagent.observer !== "boolean") config.subagent = { ...config.subagent, observer: false };
  if (typeof config.widget.subagent !== "string") config.widget = { ...config.widget, subagent: DEFAULT_TEMPLATES.subagent };
  if (typeof config.widget.cause !== "string") config.widget = { ...config.widget, cause: DEFAULT_TEMPLATES.cause };
  if (typeof config.taint.enabled !== "boolean") config.taint = { ...config.taint, enabled: false };
  if (typeof config.taint.holdTrifecta !== "boolean") config.taint = { ...config.taint, holdTrifecta: false };
  if (typeof config.taint.holdSecretEgress !== "boolean") config.taint = { ...config.taint, holdSecretEgress: false };
  if (typeof config.taint.holdInjectionEgress !== "boolean") config.taint = { ...config.taint, holdInjectionEgress: false };
  if (typeof config.taint.jevDeclassify !== "boolean") config.taint = { ...config.taint, jevDeclassify: false };
  if (typeof config.taint.warnUntrustedHttpWrite !== "boolean") config.taint = { ...config.taint, warnUntrustedHttpWrite: false };
  if (!Array.isArray(config.taint.allowHosts)) config.taint = { ...config.taint, allowHosts: [] };
  else if (config.taint.allowHosts.some(host => typeof host !== "string")) config.taint = { ...config.taint, allowHosts: config.taint.allowHosts.filter((host): host is string => typeof host === "string") };
  if (!Array.isArray(config.taint.trustedMcpSourceServers)) config.taint = { ...config.taint, trustedMcpSourceServers: [] };
  else if (config.taint.trustedMcpSourceServers.some(server => typeof server !== "string")) config.taint = { ...config.taint, trustedMcpSourceServers: config.taint.trustedMcpSourceServers.filter((server): server is string => typeof server === "string") };
  if (!Array.isArray(config.taint.trustedMcpSinkServers)) config.taint = { ...config.taint, trustedMcpSinkServers: [] };
  else if (config.taint.trustedMcpSinkServers.some(server => typeof server !== "string")) config.taint = { ...config.taint, trustedMcpSinkServers: config.taint.trustedMcpSinkServers.filter((server): server is string => typeof server === "string") };
  if (!Array.isArray(config.providers.stateful)) config.providers = providersOff();
  else if (config.providers.stateful.some(name => typeof name !== "string")) config.providers = { stateful: config.providers.stateful.filter((name): name is string => typeof name === "string") };
  if (typeof config.localModel.autoDownload !== "boolean") config.localModel = { ...config.localModel, autoDownload: false };
  if (config.localModel.runtime !== "auto" && config.localModel.runtime !== "mlx" && config.localModel.runtime !== "onnx") config.localModel = { ...config.localModel, runtime: "auto" };
  if (config.localModel.cacheDir !== undefined && (typeof config.localModel.cacheDir !== "string" || config.localModel.cacheDir.trim().length === 0)) {
    const { cacheDir: _dropped, ...rest } = config.localModel;
    config.localModel = rest;
  }
  if (typeof config.localModel.idleShutdownSec !== "number" || !Number.isSafeInteger(config.localModel.idleShutdownSec) || config.localModel.idleShutdownSec < 10) {
    config.localModel = { ...config.localModel, idleShutdownSec: 1800 };
  }
  if (typeof config.localModel.prewarmTimeoutMs !== "number" || !Number.isSafeInteger(config.localModel.prewarmTimeoutMs) || config.localModel.prewarmTimeoutMs < 1000) {
    config.localModel = { ...config.localModel, prewarmTimeoutMs: 15_000 };
  }
  return { config, missing };
}

export function shapeWarning(missing: readonly string[], loadedSchema: number | undefined): string {
  return `warden: config sections ${missing.join(", ")} are missing (config module schema ${loadedSchema ?? "pre-3"}, extension expects ${EXPECTED_SCHEMA}); those guards are off. This happens when pi-warden was updated while Pi was running: restart Pi (a /reload is not enough).`;
}

/* ─── Task spine ────────────────────────────────────────────────────── */

/**
 * The task spine the action guard and the conscience both judge with: the thread's first user turn (`goal`),
 * the latest user turn (`task`), and up to four earlier user turns (`history`, newest first). A follow-up
 * like "now the tests" is judged against the goal it belongs to, not on its words alone.
 */
export interface TaskSpine {
  /** The first user turn of the thread, earlier than `task`; the goal the latest turn belongs to. */
  goal: string;
  /** The latest user turn, raw and unclipped: the request state already carries it as `task` (redacted, bounded) and approval reads only that field. */
  task: string;
  /** Earlier user turns between goal and task, newest first; empty when the goal is the turn just before task. */
  history: string[];
}

/** Whole-spine character budget. `task_history` is clipped first, then `goal`; `task` is never clipped here. */
export const SPINE_CAP = 1200;
/** Earlier turns the spine keeps, between goal and task. */
export const SPINE_HISTORY_TURNS = 4;
/** Per-field limits the request paths apply to a spine they receive, whoever built it. */
export const SPINE_GOAL_LIMIT = 1200;
export const SPINE_HISTORY_LIMIT = 750;

/** The slice of a Pi session entry the spine reads; structural, so shape.ts needs no host types. */
export interface BranchMessageEntry {
  type: string;
  message?: { role: string; content?: string | ReadonlyArray<{ type: string; text?: string }> } | undefined;
}

/** User-turn texts in branch order: text parts joined with newlines, non-text parts skipped, blank turns dropped. */
export function userTurnTexts(entries: readonly (BranchMessageEntry | undefined | null)[] | undefined): string[] {
  const turns: string[] = [];
  for (const entry of entries ?? []) {
    if (!entry || entry.type !== "message") continue;
    const message = entry.message;
    if (!message || message.role !== "user") continue;
    const content = message.content;
    if (content === undefined) continue;
    const text = typeof content === "string"
      ? content
      : content.filter(part => part.type === "text").map(part => part.text ?? "").join("\n");
    if (text.trim()) turns.push(text.trim());
  }
  return turns;
}

/**
 * The task spine over the branch entries: goal, task, and up to four earlier turns, newest first. Pure.
 * The whole spine fits SPINE_CAP characters — `history` is clipped first (newest turns keep their text,
 * the oldest give way), then `goal`; `task` is never clipped, because approval is judged from the request's
 * `task` field and a clipped task would judge a request the user did not write. `goal` and `history` are
 * redacted here; `task` stays raw because both request paths redact and bound it themselves. `latest`
 * supplies the latest turn when the branch does not carry it yet (the conscience passes the prompt it is
 * about to send); when the branch already carries it, that copy is dropped from `history`. No user turn at
 * all, or the latest turn is the first: no spine, so the budget is not spent on a copy of `task`. Only
 * `message` entries count, so a compaction entry and its summary never become the goal; Pi's getBranch
 * still returns the entries a compaction summarized. Scope context only — the spine never authorizes an action.
 */
export function taskSpine(entries: readonly (BranchMessageEntry | undefined | null)[] | undefined, latest?: string): TaskSpine | undefined {
  const turns = userTurnTexts(entries);
  const supplied = latest?.trim();
  const last = turns.at(-1);
  const task = supplied || last || "";
  if (!task) return undefined;
  const earlier = supplied
    ? (last === task ? turns.slice(0, -1) : turns)
    : turns.slice(0, -1);
  if (!earlier.length) return undefined;
  let goal = redact(earlier[0]!);
  let history = earlier.slice(1).slice(-SPINE_HISTORY_TURNS).reverse().map(redact);
  let budget = SPINE_CAP - goal.length - task.length;
  const kept: string[] = [];
  for (const turn of history) { // newest first: the oldest give way first
    if (budget <= 0) break;
    const take = turn.slice(0, Math.max(0, budget));
    kept.push(take);
    budget -= take.length;
  }
  history = kept;
  const historyLength = history.reduce((n, turn) => n + turn.length, 0);
  if (goal.length + task.length + historyLength > SPINE_CAP) {
    goal = goal.slice(0, Math.max(0, SPINE_CAP - task.length - historyLength));
  }
  return { goal, task, history };
}
