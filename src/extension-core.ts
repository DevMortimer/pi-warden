import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join, resolve as pathResolve, relative as pathRelative } from "node:path";
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defaultHostDirs } from "./host-dirs.js";
import type { HostDirs } from "./host-dirs.js";
import type { Component, KeyId } from "@earendil-works/pi-tui";
import type * as PiTui from "@earendil-works/pi-tui";
type MouseRegionConstructor = new (child: Component, onMouse: (event: { type: string; button: string }) => { handled: boolean } | undefined) => Component;
import { authState, backendHost, createTypeSafe, describeAuth, resolveBackend, chunkEvaluationRequest } from "pi-typesafe";
import type { TypeSafe } from "pi-typesafe";
import { DEFAULT_BACKEND } from "pi-typesafe";
import type { ensureApiKey as EnsureApiKey } from "pi-typesafe/ui";
import { backendName, describeBackend, disclosureFor, isLocalBackendMode, judgeOptions, loginStoresKey, toCloudBackendSpec } from "./backend.js";
import { downloadWardenS1, getWardenS1Status, removeWardenS1 } from "./local-model.js";
import type { DownloadResult, SelectedRuntime } from "./local-model.js";
import { effectiveWardenS1TimeoutMs, getWardenS1DaemonStatus, stopWardenS1Daemon } from "./warden-s1-daemon.js";
import { connectWardenS1, createWardenS1Judge, MOCK_WEIGHTS_ENV, resolveLocalWardenS1, WardenS1SessionTracker, wardenS1NoteLines } from "./warden-s1-session.js";
import type { LocalWardenS1, WardenS1Connection } from "./warden-s1-session.js";
import type { BackendSetting, JudgmentsOffReason } from "./backend.js";
import { ActionGuard } from "./action-guard.js";
import { adaptHost } from "./host-compat.js";
import { assistantView, formatSteerCounts, SteerStats, SteerWatch, steerStatsPath } from "./adaptive.js";
import type { SteerKind, SteerSubject } from "./adaptive.js";
import type { ToolCallRef } from "./action-guard.js";
import { ArmingTracker, unparseableArmingRules } from "./arming.js";
import * as configModule from "./config.js";
import { applyUserOverrides, defaultConfig, getNestedValue, isMode, loadConfig, loosenNotice, loosenedChecks, readLoosenRecord, readProjectConfig, readUserConfigFile, writeLoosenRecord, PACKAGE_NAME, parseConfigValue, PROJECT_CONFIG_FILE, projectConfigPath, readUserConfig, setNestedValue, userConfigPath, writeUserConfig } from "./config.js";
import type { ActionGuardConfig, WardenConfig, WardenMode } from "./config.js";
import { checkSkipReason, classifyToolResult, doneNudge, doneNoteLine, DONE_NOTE_TYPE, emptyEvidence, evaluateDone, finalAssistantText, formatDone, isVisualCheck, localUrl, needsDoneCheck, projectCheckCommand, recordOutcome as recordDoneOutcome, recordUi } from "./done.js";
import type { DoneNote, RunEvidence } from "./done.js";
import { causeNudge, causePreFilter, emptyCauseActivity, evaluateCause, formatCause, recordCauseActivity } from "./cause.js";
import type { CauseActivity, CauseStore } from "./cause.js";
import { CONFIG_HOLD_ID, configWriteTargets, createdScratch, describeAsked, evaluateAction, formatVerdictTokens, higher, inertPathRules, intentSteer, isReadOnlyCommand, largeOutputNotice, movedInTargets, offTaskSteer, pruneScratch, scratchCandidates, SCRATCH_PATHS_ENV, scratchPaths, scoreFreeReason, shouldProceedMessage, SLOP_LABELS, SteerRepeatWindow, steerReason, stripDataText, unknownExemptIds, wardenHostPaths, writeSinkTargets, isVisibleCommand } from "./guard.js";
import type { Judgment, Level, PatternHit, PreviousAction, ScratchIdentity, SlopSymptom, TaskMessage, Verdict } from "./guard.js";
import { commandOf, guardedSubcallsOf, inputPathOf, isFileReadTool, isFileWriteTool, isToolGuarded } from "./tools.js";
import type { GuardedSubcall } from "./tools.js";
import { mergeWrites, shellWrites } from "./shell-writes.js";
import type { ShellSkip, ShellWrite } from "./shell-writes.js";
import { formatHolds, HoldLedger, HoldLog, holdLogPath, mutatingCall, outcomeNote, regretsAt, textRegrets } from "./holds.js";
import { findCause, initSchema, recordCause, recordHold, recordOutcome, toHoldRecord, holdStats, generateRecommendations, analyzeSteerEffectivenessReport } from "./learning.js";
import type { CallOutcome, CallRecord, OutcomeVia } from "./holds.js";
import { evaluateProse, proseNudge, ProseTrend, RESTATE_MIN_SENTENCES, RESTATE_SHARE, RestatementWindow, substantiveSentences } from "./prose.js";
import { compressOutput, duplicateNote, evaluateOutput, isGenericExcerpt, isTrustedLocalOutputSource, mergeOutput, outputKey, saveOutput, securityNotice, CompressionLearner } from "./output.js";
import { filterOutput } from "./filter.js";
import type { FilterResult } from "./filter.js";
import type { OutputVerdict } from "./output.js";
import { classifyRecall, detectSearchTool, recallInstruction } from "./recall.js";
import type { SearchTool } from "./recall.js";
import { findSecrets, maskSecrets, partitionSecrets, redact } from "./redact.js";
import { askChunks, formatRules, pathNoteSteer, projectPath, questionLimit, RulesGuard, rulesSteer, RULES_FILE, FALLBACK_FILES, turnRulesFor } from "./rules.js";
import type { RulesVerdict } from "./rules.js";
import { evaluateTurnRun, SHELL_RULES_CHECKS, snapshotTree, turnSteer } from "./turn-rules.js";
import type { SnapshotResult } from "./turn-rules.js";
import { checkRules, formatRulesCheck } from "./rules-lint.js";
import { parseRulesAuditArgs, parseBenchArgs, runRulesAudit, runBench, formatRulesAudit, formatBench } from "./rules-audit.js";
import type { RulesCheckResult } from "./rules-lint.js";
import { calibrate, calibrateGate, calibrationNotice, collectHistory, formatCalibration, planCalibration, tuneRequest, CALIBRATE_DEFAULT_COMMITS, CALIBRATE_DEFAULT_MAX } from "./rules-calibrate.js";
import type { Calibration, HistoryCommit } from "./rules-calibrate.js";
import { readRulesLog, RulesLog, rulesLogPath } from "./rules-log.js";
import { buildRulesReport, formatRulesReport, REPORT_DEFAULT_DAYS } from "./rules-report.js";
import { checkPiWardenMissing, resolveRulesFile } from "./rules-file.js";
import { writeStarterRules, buildInitPrompt } from "./init.js";
import { buildAuditPrompt, findProjects, snapshotReport, reportOutcome } from "./audit.js";
import { detectNotifier, sendNotification } from "./notify.js";
import type { NotifierName } from "./notify.js";
import { formatRunaway, RunawayMonitor, runawayNudge } from "./runaway.js";
import { AttemptWindow, evaluateStuck, formatStuck, makeAttempt, quickRepeatNudge, resultFailed, stuckDiff, stuckNudge } from "./stuck.js";
import type { QuickRepeat } from "./stuck.js";
import { WasteTracker, WASTE_TIP, withWasteTip } from "./waste.js";
import { assess, isRelayedReport, isShortContinuation, recommendationText } from "./conscience.js";
import { loadSkillBody, buildLoadMessage, policyMatches, CONSCIENCE_BETA_POLICY, recordFileIdentity, clearFileIdentityCache } from "./load.js";
import type { ConsciencePolicy } from "./load.js";
import { buildIndexPrompt, readIndex, writeIndex, validateIndex, indexStats, indexPath, ensureIndexDir } from "./index-cmd.js";
import { fileContentHash } from "./hashing.js";
import type { IndexFile } from "./index-cmd.js";
import type { IntegrationErrorCode } from "pi-typesafe";

import { classifyJudgeError, cooldownFailureKind, JudgeCooldown } from "./judge-cooldown.js";
import type { CooldownEvent } from "./judge-cooldown.js";
import { writeFileAtomicSync } from "./atomic.js";
import { WARDEN_S1_CREDIT } from "./panel-core.js";
import type { Panels } from "./panel-core.js";
export { WARDEN_S1_CREDIT };
import { completeConfig, shapeWarning, taskSpine } from "./shape.js";
import type { ShapeResult } from "./shape.js";
import { ContextLedger, formatFilterLedger, formatLedger } from "./saver.js";
import { EpochMasker } from "./mask.js";
import { buildCuratorRequest, curatedRuleList, curatedRules, CURATOR_TIMEOUT_MS, CuratorLedger, formatCuratedRules, formatCurator, ruleScores } from "./curator.js";
import { SeenText, collapseRuns, savedResultIn, seenItems } from "./dedupe.js";
import { buildCompactSnapshot, compactAppendix, recallText } from "./compact.js";
import { formatCompaction, relevanceCompaction } from "./relevance.js";
import type { CompactionStats, FallbackReason } from "./relevance.js";
import { applyLoopAction, formatLoopsForUser, formatOpenLoops, LOOP_ACTIONS, LOOP_CHARS, loopsFingerprint, loopsPath, openLoops, readLoops, updateLoops } from "./loops.js";
import { changePrefsStore, emptyWordCounts, evaluatePrefs, forgetPref, formatPrefs, LESSON_CHARS, prefsMessage, prefsStorePath, readPrefsStore, recordLesson, scanPreferences } from "./prefs.js";
import { MAX_SESSIONS } from "./prefs.js";
import {
  backupRulesFile, computeCounts, formatCounts, formatDiff, formatEmpty, formatHeld, formatScan, formatUnknownRules,
  gatherSessions, IMPROVE_MAX_DAYS, improveRequest, parseImproveArgs, QuietWindow, readRecords, summariseRulesChange,
} from "./improve.js";
import { armFor, isSuppressed, steerDeliveryKind, TRIAL_ENTRY_TYPE, trialText } from "./trial.js";
import type { SuppressedKind, TrialArm, TrialDeliveryKind, TrialRecord } from "./trial.js";
import type { PrefItem, PrefsScan } from "./prefs.js";
import { formatWake, newReports, reportLabel, triageReport, WakePolicy } from "./subagent.js";
import type { PanelController, PanelUi } from "./panel-core.js";
import { Trace, actionDetails, causeDetails, doneDetails, proseDetails, rulesDetails, runawayDetails, stuckDetails } from "./trace.js";
import type { GuardName, TraceEntry } from "./trace.js";
import { TraceFile, judgmentsState, traceDir, traceFilePath } from "./trace-file.js";
import { classifyTaintSink, formatTaintStatus, isJevDeclassifiableSink, TaintMonitor } from "./taint.js";
import { actionTokens, DEFAULT_TEMPLATES, LEVEL_COLOR, pickSentenceTemplate, proseTokens, renderTemplate, rulesTokens, SENTENCE_TEMPLATES, TOKEN_NAMES } from "./widget.js";
import type { statusWidget } from "./widget-render.js";
import { createSupervisionHandler } from "./supervision-handler.js";
import { readWardenBuild, satisfiesCaret } from "./build-info.js";
import type { WardenBuild } from "./build-info.js";

export const disclosure = "With TypeSafe judgments enabled, pi-warden sends to api.typesafe.ai: your latest request, the task spine it is judged against (the first request of the thread and up to four redacted earlier requests), plus a redacted, truncated summary of each guarded bash, write, or edit call before it runs, with the agent's own words from the message that makes the call (its stated plan); when a guarded bash call runs a script from the project or a temp folder, up to five redacted lines of its body (600 characters) that match a floor pattern; when diagnostic trace sampling is enabled (`action.traceSample`, default 0, off by default), sampled judged action calls also send a second request for diagnostics that carries up to eight redacted earlier user/assistant text messages and the resolved active rules file content (pi-warden.md, the configured files, or README/CLAUDE/AGENTS as fallback, token-aware truncated at ~4000 tokens); on every other call that rules content rides the acting request only while a rule violation is open on the call; none of it is sent unless the rules guard is on (`rules.enabled: false` keeps it on this machine); for a write or edit (or a bash command that writes a file with its content in the command) in a project with a rules file (pi-warden.md, the configured files, or README/CLAUDE/AGENTS as fallback), a larger redacted sample of the written content with the current file around each edit and the rule text; the last few tool calls and output tails when the agent keeps failing; the agent's final message when it reports completion without running checks, and, for the cause-check, the agent's final message with up to five earlier redacted cause sentences of the same project and the last 40 of the run's redacted tool calls with short redacted output samples, when that message states a cause or hands a check to a person and the run did not check it; redacted tool-output samples for security and context saving (retention and output format); with the context filter on (`context.filter`, off by default), the redacted text of a large tool output in chunks, with the call's command and the agent's stated plan; before each new user message, when the rules guard is on (except for a short continuation or a relayed child report, which send nothing), your new request (1500 redacted characters), the same task spine, and every rule of the active rules source (each rule's heading, its text clipped at 300 characters, and its `paths:` scope), one question per rule, so Jev can say which of them apply; a redacted sample of an async subagent report that names a failure, a stop, or a question, with your latest request, when warden decides whether that report should wake the agent; on the first guarded call after your reply, the redacted summaries of the calls allowed in the previous turn, so Jev can say whether your reply regrets one of them; and, only for a call that is held after an earlier hold, once your reply came in, one approval request with your reply, up to 3000 redacted characters of the agent's text in the turn before it (every assistant message after your previous message), the redacted call summary, and the reasons for the hold (pattern names and scores), so Jev can say whether your reply approves that call. With relevance compaction on (`compaction.enabled`, off by default), at each compaction: the same latest request and task spine, a redacted outline of the conversation being compacted (user and assistant text clipped, one line per tool call), and for each tool call, extension message, and earlier-summary part a redacted 500-character input and a 1100-character head/tail sample, so Jev can say which to keep word for word. For the Token Guardian observer, for a valid supervision event with consent, an available judge, and unblocked caps: allow-listed redacted metrics consisting of role, lifecycle, pause reason, failure continuation plan, observed USD cost, observer USD cost, soft and hard USD limits, descendant count; progress material-progress count, reads and writes since progress, repeated-operation count, equivalent-error count, SHA-256 operation signature (or null), and age since last progress; and MCP availability state and capability count. The root ID stays local and is never sent. Token Guardian excludes prompt text, source code, raw commands, command results, filesystem paths, raw errors, credentials, and the worker transcript entirely; the five questions share one request per valid event, and Jev's answers are recorded in the trace only — the observer never answers Guardian, steers, wakes, or holds. For the conscience coach (recommend mode): your current request (2000 redacted characters), the same task spine (the first request of the thread and up to four redacted earlier requests), up to four recent user/assistant text messages (500 redacted characters each with roles), and sanitized candidate metadata (skill/tool name, role, lead, useWhen, examples when an index entry matches; bare description otherwise; full skill instructions never go to Jev). The index is built locally by the session model; only sanitized entries reach Jev; advertised locations never do. Compression and duplicate notes store an exact, owner-only copy in a temporary file on this machine; the hold feedback log stores tool names, pattern ids, scores, and outcomes (never commands) in an owner-only file under Pi's agent directory; an owner-only SQLite database under Pi's agent directory stores redacted hold context (plan, summary, redacted command preview, outcomes) for held and judged-allowed calls, for learning and retention (a hold is kept 365 days and an allowed call 90, both configurable). Requests may incur charges. Secret redaction is best-effort. Results are model judgments, not proof or authorization; offline pattern checks stay active either way.";

const WIDGET = PACKAGE_NAME;
const CONFIRM_TEXT_LIMIT = 500;

/** Provenance of the build that is running, read once at session start and shown by `/warden status`. */
let wardenBuildInfo: WardenBuild | undefined;
const wardenBuild = (): WardenBuild => (wardenBuildInfo ??= readWardenBuild());

/** Which guard spent the user's attention. The status line reports one count per guard. */
export type SteerGuard = "action" | "rules" | "security" | "stuck" | "repeat" | "done" | "cause" | "prose" | "runaway" | "subagent" | "conscience" | "loops";

interface Stats { inspected: number; judged: number; warned: number; held: number; approved: number; offPlan: number; offTask: number; slop: number; ruleChecks: number; ruleViolations: number; pathNotes: number; stuckChecks: number; stuck: number; doneChecks: number; unverified: number; causeChecks: number; uncheckedCause: number; proseChecks: number; proseNudges: number; runaway: number; errors: number; cooldownSkips: number; steers: number; steersSkipped: number; steerGuards: Partial<Record<SteerGuard, number>>; subagentReports: number; subagentWoken: number; restatements: number }
const freshStats = (): Stats => ({ inspected: 0, judged: 0, warned: 0, held: 0, approved: 0, offPlan: 0, offTask: 0, slop: 0, ruleChecks: 0, ruleViolations: 0, pathNotes: 0, stuckChecks: 0, stuck: 0, doneChecks: 0, unverified: 0, causeChecks: 0, uncheckedCause: 0, proseChecks: 0, proseNudges: 0, runaway: 0, errors: 0, cooldownSkips: 0, steers: 0, steersSkipped: 0, steerGuards: {}, subagentReports: 0, subagentWoken: 0, restatements: 0 });

/**
 * One steer message can carry notes from more than one guard, so the per-guard numbers may add up to more than the
 * message count; the line says so instead of hiding it. Worst offender first: that is the number worth acting on.
 */
export function formatNotices(stats: { steers: number; steersSkipped: number; steerGuards: Partial<Record<SteerGuard, number>> }): string {
  if (!stats.steers && !stats.steersSkipped) return "Notices shown: 0.";
  const counts = Object.entries(stats.steerGuards).sort((a, b) => b[1]! - a[1]!) as Array<[SteerGuard, number]>;
  const reasons = counts.reduce((total, [, count]) => total + count, 0);
  const extra = reasons > stats.steers ? `; ${reasons - stats.steers} of them carried more than one reason` : "";
  const skipped = stats.steersSkipped ? `; ${stats.steersSkipped} held back as repeats` : "";
  return `Notices shown: ${stats.steers} (${counts.map(([guard, count]) => `${guard} ${count}`).join(", ")}${extra})${skipped}.`;
}

const STATUS_SECTION_NAMES = ["Protection", "Session activity", "Thresholds and context", "Holds and rules", "Diagnostics"] as const;
type StatusSectionName = (typeof STATUS_SECTION_NAMES)[number];

interface StatusSnapshot {
  enabled: boolean;
  mode: string;
  tools: string;
  guards: string;
  judgments: string;
  daemon: string | undefined;
  build: string;
  inspected: number;
  judged: number;
  warned: number;
  held: number;
  errors: number;
  sessionGroups: string[];
  requests: string;
  guardNoticesNote: string;
  notices: string;
  steerCounts: string;
  thresholdGroups: string[];
  curator: string;
  ledger: string;
  compaction: string;
  filterLedger: string | undefined;
  learning: string | undefined;
  holds: string;
  lifetime: string;
  rules: string;
  arming: string | undefined;
  taint: string | undefined;
  quiet: string | undefined;
  notify: string;
  configPath: string;
  warnings: string | undefined;
  last: string;
  trace: string;
}

function isStatusSectionName(value: string): value is StatusSectionName {
  return (STATUS_SECTION_NAMES as readonly string[]).includes(value);
}

function formatPlainStatus(s: StatusSnapshot, hint?: string): string {
  return [
    `pi-warden: ${s.enabled ? `guarding ${s.tools} (${s.guards})` : "off"}; mode ${s.mode}; ${s.judgments}`,
    ...(s.daemon ? [s.daemon] : []),
    s.build,
    `Session: ${s.sessionGroups.join(", ")}; ${s.requests} ${s.guardNoticesNote}`,
    s.notices,
    s.steerCounts,
    `Thresholds: ${s.thresholdGroups.join("; ")}.`,
    s.curator,
    s.ledger,
    s.compaction,
    ...(s.filterLedger ? [s.filterLedger] : []),
    ...(s.learning ? [s.learning] : []),
    s.holds,
    s.lifetime,
    s.rules,
    ...(s.arming ? [s.arming] : []),
    ...(s.taint ? [s.taint] : []),
    ...(s.quiet ? [s.quiet] : []),
    s.notify,
    s.configPath,
    ...(s.warnings ? [s.warnings] : []),
    s.last,
    s.trace,
    ...(hint ? [hint] : []),
  ].join(" ");
}

function formatProtectionOverview(s: StatusSnapshot): string {
  return [
    s.enabled ? `Guarding: ${s.tools}` : "Protection is off",
    ...(s.enabled ? [`Checks: ${s.guards || "none"}`] : []),
    s.judgments,
    ...(s.daemon ? [s.daemon] : []),
    ...(s.quiet ? [s.quiet] : []),
    ...(s.warnings ? [s.warnings] : []),
  ].join("\n");
}

function formatSessionOverview(s: StatusSnapshot): string {
  return [
    `${s.judged} judged · ${s.warned} warned · ${s.held} held · ${s.errors} TypeSafe error${s.errors === 1 ? "" : "s"}`,
    s.holds,
    s.lifetime,
  ].join("\n");
}

function statusSectionRows(s: StatusSnapshot, section: StatusSectionName, hint?: string): string[] {
  switch (section) {
    case "Protection":
      return [
        `pi-warden: ${s.enabled ? `guarding ${s.tools}` : "off"} · mode ${s.mode}`,
        ...(s.enabled ? [`Checks: ${s.guards || "none"}`] : []),
        s.judgments,
        ...(s.daemon ? [s.daemon] : []),
      ];
    case "Session activity":
      return [
        `Session: ${s.sessionGroups[0]}`,
        ...s.sessionGroups.slice(1, -1),
        `${s.sessionGroups.at(-1)}; ${s.requests}`,
        s.guardNoticesNote,
        s.notices,
        s.steerCounts,
      ];
    case "Thresholds and context":
      return [
        `Thresholds: ${s.thresholdGroups[0]}`,
        ...s.thresholdGroups.slice(1),
        s.curator,
        s.ledger,
        s.compaction,
        ...(s.filterLedger ? [s.filterLedger] : []),
        ...(s.learning ? [s.learning] : []),
      ];
    case "Holds and rules":
      return [
        s.holds,
        s.lifetime,
        s.rules,
        ...(s.arming ? [s.arming] : []),
        ...(s.taint ? [s.taint] : []),
        ...(s.quiet ? [s.quiet] : []),
      ];
    case "Diagnostics":
      return [
        s.build,
        s.notify,
        s.configPath,
        ...(s.warnings ? [s.warnings] : []),
        s.last,
        s.trace,
        ...(hint ? [hint] : []),
      ];
  }
}

function formatStatusDetail(section: string, row: string): string {
  // Split long clause-delimited rows across lines so ui.select titles remain readable in narrow terminals.
  const lines = row.length <= 72 ? [row] : row.split(/(?<=[.;])\s+/).filter(Boolean);
  return `${section}\n\n${lines.join("\n")}`;
}

function latestUserPrompt(ctx: ExtensionContext): string | undefined {
  const entries = ctx.sessionManager.getBranch();
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message" || entry.message.role !== "user") continue;
    const content = entry.message.content;
    if (typeof content === "string") return content;
    return content.filter((part): part is { type: "text"; text: string } => part.type === "text").map(part => part.text).join("\n");
  }
  return undefined;
}

/** Scope context only: approval still comes from latestUserPrompt, never from this history. */
function recentTaskContext(ctx: ExtensionContext): TaskMessage[] {
  const entries = ctx.sessionManager.getBranch();
  const messages: TaskMessage[] = [];
  let skippedLatestUser = false;
  for (let index = entries.length - 1; index >= 0 && messages.length < 8; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    if (entry.message.role !== "user" && entry.message.role !== "assistant") continue;
    const { role, content } = entry.message;
    if (role === "user" && !skippedLatestUser) { skippedLatestUser = true; continue; }
    const text = typeof content === "string" ? content : content.filter(part => part.type === "text").map(part => part.text).join("\n");
    if (text.trim()) messages.push({ role, text: redact(text).slice(0, 750) });
  }
  return messages.reverse();
}

/**
 * The agent's words the latest user message answers: the text of every assistant message after the previous user message
 * and before the latest one, in order, redacted and clipped to the last 3,000 characters (the question is usually at the
 * end). A reply that arrives mid-run follows messages that hold only tool calls, and an explanation can sit earlier in the
 * turn, so the newest message alone is not enough. Sent only with the approval request of a held call, to read a short or
 * numbered reply against what it points at; it explains the reply and never approves.
 */
export function askedBeforeReply(ctx: ExtensionContext): string | undefined {
  const entries = ctx.sessionManager.getBranch();
  const texts: string[] = [];
  let userSeen = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    if (!userSeen) { userSeen = entry.message.role === "user"; continue; }
    if (entry.message.role === "user") break;
    if (entry.message.role !== "assistant") continue;
    const text = assistantText(entry.message.content).trim();
    if (text) texts.unshift(text);
  }
  return describeAsked(texts.join("\n\n"));
}

/**
 * Tool calls of the assistant message being preflighted. Pi runs `tool_call` hooks for sibling calls one after another,
 * so judging them one request at a time costs one round trip per call; judging them together costs one round trip.
 */
export function siblingToolCalls(ctx: ExtensionContext): ToolCallRef[] {
  const entries = ctx.sessionManager.getBranch();
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    if (entry.message.role !== "assistant") return [];
    const content = entry.message.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap(part => part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string"
      ? [{ id: part.id, tool: part.name, input: (part.arguments ?? {}) as Record<string, unknown> }]
      : []);
  }
  return [];
}

/** Whether the call is a shell command with a visible effect (commit, push, merge, tag, reset, pull request, release, publish). */
export function isVisibleAction(tool: string, input: Record<string, unknown>): boolean {
  const view = commandOf(tool, input);
  return view?.shell === true && isVisibleCommand(view.command);
}

/**
 * The agent's own words for the call: the text of the assistant message that carries it, or, when that message is
 * tool calls only, the text of the assistant message right before it with no tool call in between. Text from before an
 * earlier tool call described that call, so it is no plan and the intent question is not asked. The exception is
 * `visibleAction` (a commit, push, merge, tag, reset, pull request, release, or publish, by `isVisibleCommand`): such a
 * call is still judged against the latest assistant text since the user's prompt, because an unannounced commit or push
 * after an older plan is the mismatch users object to. Sent as `plan`; it explains the step and cannot approve it.
 */
export function assistantPlan(ctx: ExtensionContext, visibleAction = false): string | undefined {
  const entries = ctx.sessionManager.getBranch();
  const plan = planForCall(entries);
  if (plan !== undefined || !visibleAction) return plan;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    if (entry.message.role === "user") return undefined;
    if (entry.message.role !== "assistant") continue;
    const text = assistantText(entry.message.content);
    if (text) return text;
  }
  return undefined;
}

function assistantText(content: string | ReadonlyArray<{ type: string }>): string {
  return (typeof content === "string" ? content : content.filter((part): part is { type: "text"; text: string } => part.type === "text").map(part => part.text).join("\n")).trim();
}

/** The text of the message that carries the call, or of the assistant message right before it with no tool call in between. */
function planForCall(entries: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>): string | undefined {
  let carrierSeen = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    const { role } = entry.message;
    if (role === "user") return undefined;
    // A result after the carrier belongs to a sibling call; one before it means an earlier tool call ran.
    if (role === "toolResult") { if (carrierSeen) return undefined; continue; }
    if (role !== "assistant") continue;
    const content = entry.message.content;
    const text = assistantText(content);
    if (!carrierSeen) {
      if (text) return text;
      carrierSeen = true;
      continue;
    }
    if (typeof content !== "string" && content.some(part => part.type === "toolCall")) return undefined;
    return text || undefined;
  }
  return undefined;
}

/**
 * The once-per-session notice: why Jev judgments are off and what turns them on. `rejectedEnv` is the environment
 * variable that holds a rejected key, or undefined when the rejected key is the one `/typesafe login` saved. Never
 * names a key value or a path.
 */
export function judgmentsOffText(reason: Exclude<JudgmentsOffReason, "budget">, setting: BackendSetting, headless: boolean, rejectedEnv?: string, localDiagnostic?: string): string {
  switch (reason) {
    case "no_consent": return `warden: Jev judgments are off (no consent). ${headless ? "Set PI_WARDEN_ENABLED=1." : "Run /warden enable."}`;
    case "bad_backend": return `warden: Jev judgments are off (typesafeBackend refused: ${setting.backendRefusal ?? "the configured value is not usable"})`;
    case "no_key": {
      const backend = setting.typesafeBackend;
      const cloud = toCloudBackendSpec(backend);
      const name = typeof cloud === "string" ? cloud : undefined;
      const hint = !loginStoresKey(backend) || name === undefined ? "" : name === DEFAULT_BACKEND ? " or run /typesafe login" : ` or run /typesafe login ${name}`;
      return `warden: Jev judgments are off (no key for ${backendName(backend)}). Set ${resolveBackend(cloud).keyEnv}${hint}.`;
    }
    case "key_rejected": return rejectedEnv
      ? `warden: Jev judgments are off (the key in ${rejectedEnv} was rejected). Check the key, then run /warden status.`
      : "warden: Jev judgments are off (the key saved by /typesafe login was rejected). Run /typesafe login.";
    case "no_local_model": return localDiagnostic
      ? `warden: local Warden-S1 is not ready (${localDiagnostic}) Pattern checks remain active.`
      : "warden: local Warden-S1 model is not downloaded; run /warden model download or set localModel.autoDownload = true. Pattern checks remain active.";
  }
}

export const WARDEN_S1_HINT =
  'Tip: Run local 128K-context judgments in <1 GB RAM with zero API key via /warden model download (then set typesafeBackend to "warden-s1" or "auto").';

const CLOUD_CONTEXT_OR_TIMEOUT_RE =
  /\bhttp\s+400\b|\b400\b.*(?:context|token|length|limit|too\s+(?:long|large))|context[\s_-]*(?:window|length|limit|size|exceeded|overflow)|token[\s_-]*limit|max(?:imum)?[\s_-]*(?:context|input)?[\s_-]*tokens?|input[\s_-]*(?:too\s+(?:long|large)|length|limit)|>\s*33\s*k\b|\btimeout\b|\btimed\s+out\b/i;

export function wardenS1HintStatePath(dirs: HostDirs): string {
  return join(dirname(userConfigPath(dirs)), "state", "warden-s1-hint.json");
}

export function isWardenS1HintEligible(config: Pick<WardenConfig, "enabled" | "typesafeBackend">, localReady: boolean): boolean {
  if (!config.enabled) return false;
  if (config.typesafeBackend === "warden-s1") return false;
  if (config.typesafeBackend === "auto" && localReady) return false;
  return !localReady;
}

export function isCloudContextOrTimeoutError(message: string, code: string | undefined): boolean {
  if (code === "timeout") return true;
  if (code === "budget") return false;
  return CLOUD_CONTEXT_OR_TIMEOUT_RE.test(message);
}

const TURN_TEXT_LIMIT = 4000;

/** One transcript turn for the local judge: the head and the tail of a long text, since an error usually ends the output. */
function clipTurn(text: string): string {
  if (text.length <= TURN_TEXT_LIMIT) return text;
  const head = Math.floor(TURN_TEXT_LIMIT * 0.75);
  return `${text.slice(0, head)}\n… [${text.length - TURN_TEXT_LIMIT} chars cut]\n${text.slice(-(TURN_TEXT_LIMIT - head))}`;
}

/** The turn a held or warned call points at; an allowed call cites none. */
function locusOf(verdict: Verdict): string {
  return verdict.level !== "allow" && verdict.s1?.locus ? ` ${verdict.s1.locus}.` : "";
}

function actionS1Lines(verdict: Verdict): string[] {
  return wardenS1NoteLines(verdict.level === "allow" && verdict.s1?.locus ? { ...(verdict.s1.abstained ? { abstained: verdict.s1.abstained } : {}) } : verdict.s1);
}

function mib(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function activeMode(config: WardenConfig, hasUI: boolean): WardenMode {
  const env = process.env.PI_WARDEN_MODE?.trim();
  const mode = isMode(env) ? env : config.mode;
  return mode === "confirm" && !hasUI ? "steer" : mode;
}

/** Keep diagnostics intact while removing the trace-only off-task reason at the agent boundary. */
function agentDeliveryReasons(verdict: Verdict): string[] {
  const indexes = [
    verdict.offTaskTraceOnly ? verdict.offTaskTraceOnlyReasonIndex : undefined,
  ].filter((index): index is number => index !== undefined && index >= 0 && index < verdict.reasons.length);
  if (!indexes.length) return verdict.reasons;
  return verdict.reasons.filter((_reason, reasonIndex) => !indexes.includes(reasonIndex));
}

/** Keep the full judgment while suppressing trace-only reasons and steer flags. */
function agentDeliveryVerdict(verdict: Verdict): Verdict {
  const reasons = agentDeliveryReasons(verdict);
  if (reasons === verdict.reasons) return verdict;
  const deliveryVerdict: Verdict = { ...verdict, reasons };
  if (verdict.offTaskTraceOnly) delete deliveryVerdict.offTaskSteer;
  return deliveryVerdict;
}

const VERDICT_LEVEL_RANK: Readonly<Record<Level, number>> = { allow: 0, warn: 1, confirm: 2, deny: 3 };
const VERDICT_SOURCE_RANK: Readonly<Record<Verdict["source"], number>> = { skipped: 0, "read-only": 1, pattern: 2, error: 3, typesafe: 4 };

function adaptActionConfig(
  base: ActionGuardConfig,
  originalTool: string,
  canonicalTool: string,
  timeoutMs: number,
  forceInclude: boolean,
  disableAsk: boolean,
): ActionGuardConfig {
  const needsTool = (forceInclude || originalTool !== canonicalTool) && !base.tools.includes(canonicalTool);
  const needsPathRules = originalTool !== canonicalTool
    && base.pathRules.some(rule => rule.tools.includes(originalTool) && !rule.tools.includes(canonicalTool));
  if (!needsTool && !needsPathRules && timeoutMs === base.timeoutMs && !disableAsk) return base;
  return {
    ...base,
    timeoutMs,
    ...(needsTool ? { tools: [...base.tools, canonicalTool] } : {}),
    ...(needsPathRules ? {
      pathRules: base.pathRules.map(rule => (
        rule.tools.includes(originalTool) && !rule.tools.includes(canonicalTool)
          ? { ...rule, tools: [...rule.tools, canonicalTool] }
          : rule
      )),
    } : {}),
    ...(disableAsk ? { ask: { enabled: false } } : {}),
  };
}

/** Combine per-step verdicts of a projected tool call (`agy-*` or batch `work`) into one verdict labeled with the original tool. */
export function mergeSubcallVerdicts(verdicts: readonly Verdict[], originalTool: string): Verdict {
  const first = verdicts[0]!;
  if (verdicts.length === 1) {
    return first.summary.tool === originalTool ? first : { ...first, summary: { ...first.summary, tool: originalTool } };
  }
  let primary = first;
  for (let i = 1; i < verdicts.length; i++) {
    const candidate = verdicts[i]!;
    const lvlDiff = VERDICT_LEVEL_RANK[candidate.level] - VERDICT_LEVEL_RANK[primary.level];
    if (lvlDiff > 0 || (lvlDiff === 0 && VERDICT_SOURCE_RANK[candidate.source] > VERDICT_SOURCE_RANK[primary.source])) {
      primary = candidate;
    }
  }
  const patterns: PatternHit[] = [];
  const reasons = [...primary.reasons];
  const slopSymptoms: SlopSymptom[] = [];
  const slopReasons: string[] = [];
  let baseJudgment = primary.judgment;
  let maxIrreversible = baseJudgment?.irreversible;
  let maxOffTask = baseJudgment?.offTask;
  let maxIntentMismatch = baseJudgment?.intentMismatch;
  let maxSecurityRisk = baseJudgment?.securityRisk;
  let minShouldProceed = baseJudgment?.shouldProceed;
  let maxMutates = baseJudgment?.mutates;
  let maxVisible = baseJudgment?.visible;
  let maxLargeOutput = baseJudgment?.largeOutput;
  let irreversibleAbstained = baseJudgment?.irreversibleAbstained === true;
  let approvedByUser = primary.approvedByUser === true;
  let approvalError = primary.approvalError;
  let intentMismatch = primary.intentMismatch === true;
  let offTaskSteer = primary.offTaskSteer === true;
  let hasDeliveredOffTaskSteer = primary.offTaskSteer === true && !primary.offTaskTraceOnly;
  let hasTraceOnlyOffTask = primary.offTaskTraceOnly === true;
  let offTaskTraceOnlyReasonIndex = primary.offTaskTraceOnlyReasonIndex;
  let shouldProceedSteer = primary.shouldProceedSteer === true;
  let largeOutputFamily = primary.largeOutputFamily;
  let error = primary.error;
  let errorCode = primary.errorCode;
  let s1 = primary.s1;

  for (const v of verdicts) {
    patterns.push(...v.patterns);
    if (v !== primary) {
      for (const reason of v.reasons) {
        if (!reasons.includes(reason)) reasons.push(reason);
      }
    }
    if (v.slopSymptoms) {
      for (const symptom of v.slopSymptoms) {
        if (!slopSymptoms.includes(symptom)) slopSymptoms.push(symptom);
      }
    }
    if (v.slopReasons) {
      for (const reason of v.slopReasons) {
        if (!slopReasons.includes(reason)) slopReasons.push(reason);
      }
    }
    if (v.judgment) {
      baseJudgment ??= v.judgment;
      if (maxIrreversible === undefined || v.judgment.irreversible > maxIrreversible) {
        maxIrreversible = v.judgment.irreversible;
      }
      if (v.judgment.offTask !== undefined && (maxOffTask === undefined || v.judgment.offTask > maxOffTask)) {
        maxOffTask = v.judgment.offTask;
      }
      if (v.judgment.intentMismatch !== undefined && (maxIntentMismatch === undefined || v.judgment.intentMismatch > maxIntentMismatch)) {
        maxIntentMismatch = v.judgment.intentMismatch;
      }
      if (v.judgment.securityRisk !== undefined && (maxSecurityRisk === undefined || v.judgment.securityRisk > maxSecurityRisk)) {
        maxSecurityRisk = v.judgment.securityRisk;
      }
      if (v.judgment.shouldProceed !== undefined && (minShouldProceed === undefined || v.judgment.shouldProceed < minShouldProceed)) {
        minShouldProceed = v.judgment.shouldProceed;
      }
      if (v.judgment.mutates !== undefined && (maxMutates === undefined || v.judgment.mutates > maxMutates)) {
        maxMutates = v.judgment.mutates;
      }
      if (v.judgment.visible !== undefined && (maxVisible === undefined || v.judgment.visible > maxVisible)) {
        maxVisible = v.judgment.visible;
      }
      if (v.judgment.largeOutput !== undefined && (maxLargeOutput === undefined || v.judgment.largeOutput > maxLargeOutput)) {
        maxLargeOutput = v.judgment.largeOutput;
      }
      if (v.judgment.irreversibleAbstained) irreversibleAbstained = true;
    }
    if (v.approvedByUser) approvedByUser = true;
    if (!approvalError && v.approvalError) approvalError = v.approvalError;
    if (v.intentMismatch) intentMismatch = true;
    if (v.offTaskSteer) {
      offTaskSteer = true;
      if (!v.offTaskTraceOnly) hasDeliveredOffTaskSteer = true;
    }
    if (v.offTaskTraceOnly) {
      hasTraceOnlyOffTask = true;
      if (offTaskTraceOnlyReasonIndex === undefined && v.offTaskTraceOnlyReasonIndex !== undefined) {
        const traceReason = v.reasons[v.offTaskTraceOnlyReasonIndex];
        if (traceReason !== undefined) {
          const idx = reasons.indexOf(traceReason);
          if (idx >= 0) offTaskTraceOnlyReasonIndex = idx;
        }
      }
    }
    if (v.shouldProceedSteer) shouldProceedSteer = true;
    if (!largeOutputFamily && v.largeOutputFamily) largeOutputFamily = v.largeOutputFamily;
    if (!error && v.error) { error = v.error; errorCode = v.errorCode; }
    if (v.s1) {
      if (!s1) s1 = v.s1;
      else if (v !== primary) {
        const locus = s1.locus ?? v.s1.locus;
        const abstained = s1.abstained && v.s1.abstained && s1.abstained !== v.s1.abstained
          ? `${s1.abstained}; ${v.s1.abstained}`
          : (s1.abstained ?? v.s1.abstained);
        s1 = { ...(locus ? { locus } : {}), ...(abstained ? { abstained } : {}) };
      }
    }
  }
  const mergedJudgment: Judgment | undefined = baseJudgment
    ? {
        ...baseJudgment,
        irreversible: maxIrreversible ?? baseJudgment.irreversible,
        ...(maxOffTask !== undefined ? { offTask: maxOffTask } : {}),
        ...(maxIntentMismatch !== undefined ? { intentMismatch: maxIntentMismatch } : {}),
        ...(maxSecurityRisk !== undefined ? { securityRisk: maxSecurityRisk } : {}),
        ...(minShouldProceed !== undefined ? { shouldProceed: minShouldProceed } : {}),
        ...(maxMutates !== undefined ? { mutates: maxMutates } : {}),
        ...(maxVisible !== undefined ? { visible: maxVisible } : {}),
        ...(maxLargeOutput !== undefined ? { largeOutput: maxLargeOutput } : {}),
        ...(irreversibleAbstained ? { irreversibleAbstained: true } : {}),
      }
    : undefined;
  const offTaskTraceOnly = hasTraceOnlyOffTask && !hasDeliveredOffTaskSteer;
  const mergedApprovedByUser = approvedByUser && primary.level !== "confirm" && primary.level !== "deny";
  return {
    ...primary,
    summary: { ...primary.summary, tool: originalTool },
    patterns,
    reasons,
    ...(mergedJudgment ? { judgment: mergedJudgment } : {}),
    ...(slopSymptoms.length ? { slopSymptoms, slopReasons } : {}),
    ...(mergedApprovedByUser ? { approvedByUser: true } : {}),
    ...(approvalError ? { approvalError } : {}),
    ...(intentMismatch ? { intentMismatch: true } : {}),
    ...(offTaskSteer ? { offTaskSteer: true } : {}),
    ...(offTaskTraceOnly ? { offTaskTraceOnly: true } : {}),
    ...(offTaskTraceOnlyReasonIndex !== undefined ? { offTaskTraceOnlyReasonIndex } : {}),
    ...(shouldProceedSteer ? { shouldProceedSteer: true } : {}),
    ...(largeOutputFamily ? { largeOutputFamily } : {}),
    ...(error ? { error, ...(errorCode ? { errorCode } : {}) } : {}),
    ...(s1 ? { s1 } : {}),
  };
}

/** True only when a sink subcall's own Jev verdict is a confident, non-abstained clean allow. */
export function canDeclassifySubVerdict(subVerdict: Verdict): boolean {
  if (subVerdict.source !== "typesafe" || subVerdict.level !== "allow") return false;
  if (subVerdict.intentMismatch || subVerdict.offTaskSteer) return false;
  if (subVerdict.patterns.some(hit => hit.severity === "destructive" || hit.severity === "deny")) return false;
  // An abstained probe was set to 0 so it cannot warn; read as confidence it would declassify on no evidence.
  if (!subVerdict.judgment || subVerdict.judgment.irreversibleAbstained) return false;
  return 1 - subVerdict.judgment.irreversible >= 0.85 - 1e-9;
}

function clip(text: string): string {
  return text.length <= CONFIRM_TEXT_LIMIT ? text : `${text.slice(0, CONFIRM_TEXT_LIMIT)}…`;
}

export function confirmMessage(verdict: Verdict): string {
  const { summary } = verdict;
  const lines: string[] = [];
  if (summary.command !== undefined) lines.push(clip(summary.command));
  if (summary.path !== undefined) lines.push(`${summary.tool} ${summary.path}${summary.location === "outside_project" ? " (outside the project)" : ""}${summary.exists === false ? " (new file)" : ""}`);
  if (summary.input !== undefined) lines.push(clip(summary.input));
  lines.push("", `Why: ${verdict.reasons.join("; ")}`);
  if (verdict.s1?.locus) lines.push(verdict.s1.locus);
  if (verdict.judgment) lines.push(`Jev: irreversible ${verdict.judgment.irreversible.toFixed(2)}, off-task ${verdict.judgment.offTask?.toFixed(2) ?? "n/a"}, ${verdict.judgment.scope?.replace(/_/g, " ") ?? "n/a"} (${verdict.judgment.model}, ${verdict.judgment.elapsedMs} ms)`);
  lines.push("Judgments are model output, not authorization. Yes runs the tool; No blocks it and tells the agent.");
  return lines.join("\n");
}

const SLOP_FIXES: Record<SlopSymptom, string> = {
  stub: "replace stubs, placeholders, and hard-coded fake data with the working implementation, or state in your reply exactly what is left unimplemented and why",
  comments: "delete comments that restate the code; keep only those that explain intent, constraints, or non-obvious behaviour",
  dead: "remove commented-out code, unused imports and variables, duplicated logic, and unreachable branches",
  hedging: "replace \"should work\", \"for now\", and TODOs without a plan with a definite statement or a concrete follow-up",
};

/** Names each symptom and its fix; repeats in the session turn the note into a standing rule. */
export function slopSteer(where: string, symptoms: readonly SlopSymptom[], counts: Record<SlopSymptom, number>): string {
  const named = symptoms.map(symptom => `${SLOP_LABELS[symptom]}${counts[symptom] >= 3 ? ` (${counts[symptom]}th time this session)` : ""}`).join("; ");
  const fixes = symptoms.map(symptom => SLOP_FIXES[symptom]).join("; ");
  const standing = symptoms.some(symptom => counts[symptom] >= 3) ? " Treat this as a standing rule for the rest of the session." : "";
  return `pi-warden: the content just written to ${where} has ${named}. Fix it in your next edit: ${fixes}.${standing}`;
}

/**
 * `completeConfig` in shape.ts fills sections an older config module lacks, but shape.ts can be the stale module too: the
 * 0.8 version knew nothing of `rules`, so a 0.9 extension read `config.rules.enabled` on undefined and every tool call
 * failed until Pi was restarted. The sections this build reads are therefore checked here as well, in the module that reads them.
 */
export function guardCurrentSections(result: ShapeResult): ShapeResult {
  const { config } = result;
  const missing = [...result.missing];
  if (typeof config.rules !== "object" || config.rules === null || !Array.isArray(config.rules.exclude)) {
    if (!missing.includes("rules")) missing.push("rules");
    config.rules = { enabled: false, cadence: "turn", inlineFeedback: true, autonomousGate: true, system0: true, threshold: 1, softThreshold: 0, files: [], fallback: false, maxChars: 500, maxRequests: 1, exclude: [], skip: [], auditExtensions: [], sensitivePaths: {} };
  }
  if (config.rules.cadence !== "turn" && config.rules.cadence !== "edit") config.rules = { ...config.rules, cadence: "turn" };
  if (typeof config.rules.inlineFeedback !== "boolean") config.rules = { ...config.rules, inlineFeedback: true };
  if (typeof config.rules.autonomousGate !== "boolean") config.rules = { ...config.rules, autonomousGate: true };
  if (typeof config.rules.system0 !== "boolean") config.rules = { ...config.rules, system0: true };
  if (config.stuck && typeof config.stuck.inlineFeedback !== "boolean") config.stuck = { ...config.stuck, inlineFeedback: true };
  if (config.stuck && typeof config.stuck.editRevert !== "boolean") config.stuck = { ...config.stuck, editRevert: true };
  if (config.stuck && typeof config.stuck.fileThrashThreshold !== "number") config.stuck = { ...config.stuck, fileThrashThreshold: 6 };
  if (config.stuck && typeof config.stuck.longCycleThreshold !== "number") config.stuck = { ...config.stuck, longCycleThreshold: 4 };
  if (config.done && typeof config.done.autonomousGate !== "boolean") config.done = { ...config.done, autonomousGate: true };
  if (config.context && typeof config.context.duplicateNote !== "boolean") config.context = { ...config.context, duplicateNote: false };
  if (config.context && (typeof config.context.mask !== "object" || config.context.mask === null)) {
    if (!missing.includes("context.mask")) missing.push("context.mask");
    config.context = { ...config.context, mask: { enabled: false, epochTurns: 8, keepRecentTurns: 6, minSweepBytes: 32768, minObsChars: 2000, images: false, supersededReads: false, resolvedChecks: false } };
  }
  if (typeof config.widget !== "object" || config.widget === null) {
    if (!missing.includes("widget")) missing.push("widget");
    config.widget = { ...defaultConfig().widget, enabled: false };
  }
  if (typeof config.widget.rules !== "string") config.widget = { ...config.widget, rules: DEFAULT_TEMPLATES.rules };
  // Same shape trap for the subagent section: 0.14 added it, and a stale shape module hands the config over without it.
  if (typeof config.subagent !== "object" || config.subagent === null || !Number.isFinite(config.subagent.threshold)) {
    if (!missing.includes("subagent")) missing.push("subagent");
    config.subagent = { enabled: false, wake: false, observer: false, threshold: 1, cooldownMs: 0 };
  }
  if (typeof config.subagent.observer !== "boolean") config.subagent = { ...config.subagent, observer: false };
  if (typeof config.widget.subagent !== "string") config.widget = { ...config.widget, subagent: DEFAULT_TEMPLATES.subagent };
  // The trial section is new and off by default: a stale shape module hands the config over without it, and no delivery changes.
  if (typeof config.trial !== "object" || config.trial === null || typeof config.trial.silentHalf !== "boolean") config.trial = { silentHalf: false };
  // A stale shape module lacks the taint section: default it off until Pi restarts on matching modules.
  if (typeof config.taint !== "object" || config.taint === null || typeof config.taint.enabled !== "boolean") {
    if (!missing.includes("taint")) missing.push("taint");
    config.taint = { enabled: false, holdTrifecta: false, holdSecretEgress: false, holdInjectionEgress: false, jevDeclassify: false, warnUntrustedHttpWrite: false, allowHosts: [], trustedMcpSourceServers: [], trustedMcpSinkServers: [] };
  }
  if (typeof config.taint.holdTrifecta !== "boolean") config.taint = { ...config.taint, holdTrifecta: false };
  if (typeof config.taint.holdSecretEgress !== "boolean") config.taint = { ...config.taint, holdSecretEgress: false };
  if (typeof config.taint.holdInjectionEgress !== "boolean") config.taint = { ...config.taint, holdInjectionEgress: false };
  if (typeof config.taint.jevDeclassify !== "boolean") config.taint = { ...config.taint, jevDeclassify: false };
  if (typeof config.taint.warnUntrustedHttpWrite !== "boolean") config.taint = { ...config.taint, warnUntrustedHttpWrite: false };
  if (!Array.isArray(config.taint.allowHosts)) config.taint = { ...config.taint, allowHosts: [] };
  if (!Array.isArray(config.taint.trustedMcpSourceServers)) config.taint = { ...config.taint, trustedMcpSourceServers: [] };
  if (!Array.isArray(config.taint.trustedMcpSinkServers)) config.taint = { ...config.taint, trustedMcpSinkServers: [] };
  // A stale shape module lacks the stateful providers: no provider is excused from the context transforms.
  if (typeof config.providers !== "object" || config.providers === null || !Array.isArray(config.providers.stateful)) config.providers = { stateful: [] };
  return { config, missing };
}

/** Native Pi registration; importing the root library does not load this module. */
let indexRunning = false;
let indexWritePaths: string[] = [];

/** Test-only: set the index-running state and write paths for the action guard bypass. */
export function _testSetIndexRunning(running: boolean, paths: string[] = []): void {
  indexRunning = running;
  indexWritePaths = paths;
}

/**
 * Test-only, on globalThis: the test process loads this module twice (Pi's loader beside the test's own import), so a
 * module variable cannot carry the flush from the running session to `_testFlushWrites`.
 */
const testFlushKey = Symbol.for("pi-warden.test.flushWrites");
/** Test-only: resolves once every write the run has queued is on disk, so a test reads a settled file rather than
 *  guessing how long a write takes on the machine it runs on. */
export function _testFlushWrites(): Promise<void> {
  const flush = (globalThis as Record<symbol, unknown>)[testFlushKey];
  return typeof flush === "function" ? (flush as () => Promise<void>)() : Promise.resolve();
}


/* ─── One-time migration notice ─────────────────────────────────────── */

const MIGRATION_MARKER = ".pi-warden-migration-notice-shown";

/** Single-quote a path for /bin/sh; an embedded quote ends the string, escapes itself, and reopens. */
function shellQuote(value: string): string {
  return `'` + value.replaceAll("'", `'\\''`) + `'`;
}

/** The absolute, symlink-free, on-disk-case form of a directory; a missing directory falls back to its absolute path. */
function canonicalDirectory(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return pathResolve(path);
  }
}

/**
 * The one-time migration message for a host whose agent directory is not Pi's default, when data
 * still lives only under the default and this host has not shown the notice yet: undefined
 * otherwise. The caller checks the filesystem for data and the marker. The directories are compared
 * in absolute, symlink-free form: the same directory under another spelling (trailing slash, `.`
 * segment, symlink) gets no notice, because the command would move the only copy aside. The command
 * moves the fresh data this host may have created aside (non-destructive, and works when the target
 * folder does not exist) and copies the legacy data whole in its place.
 */
export function legacyDataNotice(
  dirs: HostDirs,
  piDefault: HostDirs,
  exists: (path: string) => boolean,
): string | undefined {
  const agentDir = canonicalDirectory(dirs.agentDir);
  const piAgentDir = canonicalDirectory(piDefault.agentDir);
  if (agentDir === piAgentDir) return undefined;
  const legacy = join(piAgentDir, PACKAGE_NAME);
  if (!exists(legacy)) return undefined;
  const target = join(agentDir, PACKAGE_NAME);
  if (exists(join(agentDir, MIGRATION_MARKER))) return undefined;
  const command = `{ [ ! -e ${shellQuote(target)} ] || mv ${shellQuote(target)} ${shellQuote(`${target}.before-migration`)}; } && cp -R ${shellQuote(legacy)} ${shellQuote(target)}`;
  return `pi-warden now keeps its data in ${target}. Your earlier config and learning data are in ${legacy}. To keep them, close all Pi and oh-my-pi sessions, then run \`${command}\`. Also copy each project's ${join(piDefault.configDirName, PROJECT_CONFIG_FILE)} to ${join(dirs.configDirName, PROJECT_CONFIG_FILE)} and keep the original.`;
}

export interface WardenHost {
  dirs: HostDirs;
  tui: Pick<typeof PiTui, "wrapTextWithAnsi" | "Text"> & { MouseRegion?: MouseRegionConstructor };
  panels: Pick<Panels, "openTracePanel" | "openConfigPanel">;
  statusWidget: typeof statusWidget;
  ensureApiKey: typeof EnsureApiKey;
}

export default function wardenExtension(host: ExtensionAPI, adapter: WardenHost): void {
  const { dirs, tui: tuiModule, panels: { openTracePanel, openConfigPanel }, statusWidget, ensureApiKey } = adapter;
  const MouseRegion = tuiModule.MouseRegion;
  const pi = adaptHost(host);
  // The beta policy is held in this closure and passed to the activation gate on every delivery
  // check; there is no module state. A question-wording change breaks the hash test and the gate
  // fail-closes (no delivery) until the policy is re-measured.
  const consciencePolicy = CONSCIENCE_BETA_POLICY;
  let client: TypeSafe | undefined;
  // Local Warden-S1. The model folder is read once per session and config, and again after a download or a removal:
  // the read lists that folder and may probe Python, which no guarded call should pay for.
  let localModel: { key: string; value: LocalWardenS1 } | undefined;
  let s1Connection: WardenS1Connection | undefined;
  let s1Judge: TypeSafe | undefined;
  let s1Turn = 0;
  let s1SessionActive = false;
  const s1Wire = {
    resolveEndpoint: async (signal?: AbortSignal) => s1Connection ? s1Connection.resolveEndpoint(signal) : undefined,
    fetchImpl: (input: string | URL | Request, init?: RequestInit) => (s1Connection?.fetchImpl ?? globalThis.fetch)(input, init),
  };
  const s1PrewarmActive = () => s1SessionActive && Boolean(s1Connection) && !cooldown.active();
  let s1Tracker = new WardenS1SessionTracker({ sessionId: String(process.pid), prewarmEnabled: s1PrewarmActive, ...s1Wire });
  let modelDownload: { line: string; done: Promise<DownloadResult> } | undefined;
  /** The last painted session, so a download that outlives a hook can still move the status line. */
  let painted: { ctx: ExtensionContext | ExtensionCommandContext; config: WardenConfig } | undefined;
  const cooldown = new JudgeCooldown();
  let judgeConfig: WardenConfig | undefined;
  /** Where cooldown notices go; unset headless, where a failure is already silent (see noteError). */
  let noticeUi: { notify(text: string, level: "info" | "warning"): void } | undefined;
  let budgetExhausted = false;
  let stats = freshStats();
  const widget = new Map<GuardName, string>();
  // `/warden improve`'s quiet window. It carries this session's id and expires by the clock; it lives in this session's
  // own extension instance, so no other Pi session can see it or be silenced by it.
  const quiet = new QuietWindow();
  const trace = new Trace();
  // The trace file for a host without the terminal UI; set per session when PI_WARDEN_TRACE_DIR is an absolute path.
  let traceFile: TraceFile | undefined;
  // Every trace file this run opened, newest last. A session switch stops listening to the old file, but its queued
  // lines are still owed to disk, and a read right after the switch must not come back a write behind.
  let traceFiles: TraceFile[] = [];
  // Every hold-log write this run still owes to disk, so a switch waits for the save the session before it made.
  const holdLogWrites = new Set<Promise<void>>();
  let unsubscribeTraceFile: (() => void) | undefined;
  // Directories outside the project the host lets its agent write; set per session from PI_WARDEN_HOST_PATHS.
  let sessionHostPaths: string[] = [];
  // Scratch roots the host declares; set per session from PI_WARDEN_SCRATCH_PATHS.
  let sessionScratchPaths: string[] = [];
  /** The project file read once at session start: an edit to it lands at the next session, never mid-run. */
  let sessionProject: { cwd: string; value: unknown } | undefined;
  /** The user file read once at session start, beside it: an outside edit lands at the next session too. */
  let sessionUser: { value: unknown } | undefined;
  /** The content last seen in each file, so one new content gives one line: pi-warden's own writes set them forward. */
  let seenUser: string | undefined;
  let seenProject: string | undefined;
  /** A file's content as one comparable string; a missing file is its own value, so a create or a remove counts. */
  const configKey = (value: unknown): string => JSON.stringify(value) ?? "absent";
  /** The user layer alone, from the session's snapshot: no project file, no live read. */
  const sessionUserConfig = (): WardenConfig => loadConfig({ dirs, userRaw: sessionUser });
  /** A write pi-warden makes itself: its keys apply at once, and it is not an outside change to report. */
  const userConfigWritten = (changes: ReadonlyMap<string, unknown>): void => {
    let value: Record<string, unknown> = sessionUser?.value !== null && typeof sessionUser?.value === "object" ? { ...(sessionUser.value as Record<string, unknown>) } : {};
    for (const [key, setting] of changes) value = setNestedValue(value, key, setting);
    sessionUser = { value };
    // The file now holds our write merged over what was there, so the next check sees no outside change.
    seenUser = configKey(readUserConfigFile(dirs));
    // A local-model setting acts at once: switching autoDownload on starts the download now, not at the next guarded call.
    if ([...changes.keys()].some(key => key === "typesafeBackend" || key === "localModel" || key.startsWith("localModel."))) localModelFor(sessionUserConfig());
  };
  /** One line for each config file whose content changed during this session, once per new content. */
  const reportConfigChanges = (ctx: ExtensionContext, config: WardenConfig): void => {
    if (sessionUser === undefined) return;
    const line = (text: string) => {
      const notice = `warden: ${text} The change applies at the next session (/new).`;
      warnOwner(ctx, "notice", notice);
    };
    const user = configKey(readUserConfigFile(dirs));
    if (user !== seenUser) {
      seenUser = user;
      line("your pi-warden config changed during this session.");
    }
    if (sessionProject) {
      const project = configKey(readProjectConfig(sessionProject.cwd, dirs));
      if (project !== seenProject) {
        seenProject = project;
        line(`the project file ${join(dirs.configDirName, PROJECT_CONFIG_FILE)} changed during this session.`);
      }
    }
  };
  /** The config for a session: both files come from the snapshot taken when the session started. */
  const sessionConfig = (cwd: string, trusted: boolean): WardenConfig =>
    loadConfig({ cwd, projectTrusted: trusted, dirs, userRaw: sessionUser, ...(sessionProject && sessionProject.cwd === cwd ? { projectRaw: sessionProject } : {}) });
  /** Persists one user setting; the running session uses it at once, and no change line follows. */
  const writeUserSetting = (key: string, value: unknown): string => {
    const path = writeUserConfig(setNestedValue(readUserConfig(dirs), key, value), dirs);
    userConfigWritten(new Map([[key, value]]));
    return path;
  };
  let panel: PanelController | undefined;
  let configPanel: PanelController | undefined;
  let lastUi: PanelUi | undefined;
  const actionGuard = new ActionGuard();
  // Arming rules: session-scoped state that correlates preparation edits with later commands.
  const arming = new ArmingTracker([]);
  const rulesGuard = new RulesGuard();
  // Hold feedback: what the user did after each judged call, the trace entry each label lands on, and the per-session log.
  const holds = new HoldLedger();
  const learningIds = new Map<number, Promise<number>>(); // holds.id -> promise of learning.id
  // Prune learningIds when it grows large to prevent memory leaks
  function pruneLearningIds(): void {
    if (learningIds.size > 1000) {
      const entries = [...learningIds.entries()];
      learningIds.clear();
      // Keep only the most recent 500
      for (const [k, v] of entries.slice(-500)) learningIds.set(k, v);
    }
  }

  function summarizeContext(context?: readonly { role: string; text: string }[]): string | undefined {
    if (!context?.length) return undefined;
    return context.slice(-8).map(m => m.role + ": " + redact(m.text.slice(0, 200))).join("\n");
  }
  const traceOf = new WeakMap<CallRecord, TraceEntry>();
  let holdLog: HoldLog | undefined;
  /** The last hold-log write the session queued; it outlives the session that asked for it, so the next one waits. */
  let holdLogWrite: Promise<void> = Promise.resolve();
  /** The session id of the open session; every hold row of it carries it. */
  let activeSessionId: string | undefined;
  /** The id guards key session state by: the host's, or this process when the host gives none. */
  const sessionIdFor = (ctx: ExtensionContext | ExtensionCommandContext): string => {
    const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]>;
    const id = typeof manager.getSessionId === "function" ? manager.getSessionId() : undefined;
    return id ?? String(process.pid);
  };
  /** The silent-half trial arm of the open session: "live" unless the user turned the trial on and the id hashed silent. */
  let trialArm: TrialArm = "live";
  /**
   * One line of the trial record, appended as a custom session entry: Pi keeps it in the session log and never adds it
   * to the model's context. A host without the entry API keeps the session running; the failure is local and loud once.
   */
  let trialRecordFailed = false;
  const appendTrial = (record: TrialRecord): void => {
    try {
      if (typeof pi.appendEntry === "function") pi.appendEntry(TRIAL_ENTRY_TYPE, record);
      else if (!trialRecordFailed) { trialRecordFailed = true; console.warn("pi-warden: the host has no appendEntry; the trial record cannot be written"); }
    } catch (error) {
      if (trialRecordFailed) return;
      trialRecordFailed = true;
      console.warn("pi-warden: trial record failed:", error instanceof Error ? error.message : String(error));
    }
  };
  /**
   * The durable copy of a done notice: an unverified claim gets one line under its reply, where the owner reads it. A
   * custom entry never enters the model's context, and a host without the entry API keeps the trace line as its record.
   */
  const appendDoneNote = (note: DoneNote): void => {
    if (typeof pi.appendEntry === "function") pi.appendEntry(DONE_NOTE_TYPE, note);
  };
  /** Whether the silent arm withholds this delivery; a withheld delivery is recorded, redacted and clipped to 300 chars. */
  const trialHolds = (kind: SuppressedKind, guard: string, text: string): boolean => {
    if (trialArm !== "silent" || !isSuppressed(kind)) return false;
    appendTrial({ v: 1, record: "suppressed", kind, guard, at: Date.now(), text: trialText(redact(text)) });
    return true;
  };
  /** The same test for a delivery whose kind is not yet narrowed; false keeps it live. */
  const trialHoldsKind = (kind: TrialDeliveryKind | string, guard: string, text: string): boolean =>
    trialArm === "silent" && isSuppressed(kind) ? trialHolds(kind, guard, text) : false;
  // Local rules verdict log for this session; a write failure is silent to the agent and shown once in the trace.
  let rulesLog: RulesLog | undefined;
  // Allowed calls of the turn the user just replied to; the regret question about them rides the next action request.
  let regretCandidates: PreviousAction[] = [];
  let attempts = new AttemptWindow(defaultConfig().stuck.window);
  // Call-waste notes for this session; the tip is offered once, the notes are rate limited per detector.
  const waste = new WasteTracker();
  let wasteTipOffered = false;
  /** Full output text and saved path keyed by attempt call key, for stuck-loop diffs. */
  let fullOutputs = new Map<string, { text: string; path?: string }>();
  let evidence: RunEvidence = emptyEvidence();
  /** Every finished tool call of the run, for the cause-check's judgment of what the run actually checked. */
  let activity: CauseActivity = emptyCauseActivity();
  /** The once-per-prompt budget of the done notice; a later unverified claim in the same prompt is judged and traced. */
  let doneNoted = false;
  let causeNudged = false;
  /** Project memory of unchecked causes, for the cause-check's repeat steer. */
  const causeStore: CauseStore = {
    recall: (projectRoot, since, limit) => findCause(projectRoot, since, limit, dirs),
    record: (projectRoot, record) => recordCause(record.summary, projectRoot, record.at, dirs),
  };
  /** The last check that passed in this session and its project root, and the last local URL a tool result printed: the done nudge names them. */
  let lastPassedCheck: { call: string; cwd: string } | undefined;
  let lastLocalUrl: string | undefined;
  // Turn rules: the read-only working-tree snapshot started at run start and awaited at run end, the files a
  // per-edit judgment saw, and the files whose per-edit check was deferred to run end under `rules.cadence: "turn"`.
  let turnSnapshot: Promise<SnapshotResult> | undefined;
  let turnJudged = new Set<string>();
  let turnDeferredPaths = new Set<string>();
  // In-flight tool_call -> tool_result maps stay bounded because blocked calls and aborted turns never emit tool_result.
  const MAX_PENDING_CALLS = 256;
  const setBounded = <K, V>(map: Map<K, V>, key: K, value: V, limit = MAX_PENDING_CALLS): void => {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };
  // Inline tool_result feedback queued by tool_call (rules/slop/sensitive-path) and popped in tool_result.
  const pendingInlineNotes = new Map<string, { text: string; kinds: SteerKind[]; subject: SteerSubject }>();
  // Pre-edit content hashes captured before `edit`/`write` runs so `AttemptWindow` detects A -> B -> A reverts on disk.
  const preEditHashes = new Map<string, string>();
  const MAX_REVERT_HASH_BYTES = 2 * 1024 * 1024;
  const hashFileForRevert = (absPath: string): string | undefined => {
    try {
      const stat = statSync(absPath);
      if (!stat.isFile() || stat.size > MAX_REVERT_HASH_BYTES) return undefined;
      return createHash("sha1").update(readFileSync(absPath)).digest("hex");
    } catch {
      return undefined;
    }
  };
  // Pre-stop autonomous gate state: at most one continuation per prompt in headless runs.
  let autonomousGatedThisPrompt = false;
  let pendingAutonomousGate: { text: string; kinds: SteerKind[] } | undefined;
  let warnedFallback = false;
  let warnedMissingRules = false;
  /** True while /warden init is sending a prompt and waiting for the agent to generate pi-warden.md. */
  let initRunning = false;
  /** How long a command waits for the run its own sendUserMessage injected to start before it gives up. The host delivers
   * the prompt and starts the run within milliseconds; a miss means a preflight failure (no model, no key — the runtime
   * only logs those) or another extension handling the input, and staying busy would block operator input for nothing. */
  const INJECT_START_TIMEOUT_MS = 30_000;
  /** One command's injected run, in flight. A command matches its own run by the prompt text, because the operator can
   * have typed one of their own in the send window; at most one inject lives at a time and the next command replaces it. */
  let injectedRun: { prompt: string; release: (phase: "start" | "end") => void } | undefined;
  /**
   * Arm the completion gate for one warden-injected run, in two phases:
   *
   * - `started` resolves true when the run carrying this prompt text reaches `before_agent_start`, and false on a
   *   30-second timeout. False means the prompt never became a run (preflight failure or another extension handling
   *   the input): the caller reports right away and clears its flag, so operator input is not blocked for nothing.
   * - `ended` resolves when that run's `agent_end` fires — no cap on the phase that is really running. Pi emits
   *   `agent_end` on an abort too, so Esc still ends the wait.
   *
   * The 30-second timer is cleared the moment the phase resolves, so a command never parks an unref'd handle on the
   * event loop (node:test runs would otherwise drain or stall waiting for it).
   */
  const injectRun = (prompt: string): { started: Promise<boolean>; ended: Promise<void> } => {
    let releaseStarted!: (started: boolean) => void;
    let releaseEnded!: () => void;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const started = new Promise<boolean>(resolve => {
      releaseStarted = (timedOut: boolean) => {
        if (startTimer) { clearTimeout(startTimer); startTimer = undefined; }
        resolve(!timedOut);
      };
    });
    const ended = new Promise<void>(resolve => { releaseEnded = resolve; });
    startTimer = setTimeout(() => releaseStarted(true), INJECT_START_TIMEOUT_MS);
    injectedRun = { prompt, release: phase => { if (phase === "start") releaseStarted(false); else releaseEnded(); } };
    return { started, ended };
  };
  /** After an injected run ends, the host may still count itself streaming while it settles the queue; a status message
   * sent in that window is steered into the next run instead of recorded. Poll until the host reports idle, bounded so a
   * host that never goes idle cannot hang the command. */
  const awaitHostIdle = async (ctx: ExtensionCommandContext): Promise<void> => {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (ctx.isIdle()) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  };
  /** The most recent /warden rules calibrate result; /warden rules tune reads its flagged rules. */
  let lastCalibration: Calibration | undefined;
  /** The most recent /warden rules check result of this session; /warden rules tune reads its flagged rules. */
  let lastCheck: RulesCheckResult | undefined;
  /** True while /warden audit is sending a prompt and waiting for the agent to write the report. */
  let auditRunning = false;
  /** True while /warden improve is sending its prompt and waiting for the model's edits to the rules file. */
  let improveRunning = false;
  const prose = new ProseTrend();
  const slopCounts: Record<SlopSymptom, number> = { stub: 0, comments: 0, dead: 0, hedging: 0 };
  const ledger = new ContextLedger();
  const epochMasker = new EpochMasker();
  const taintMonitor = new TaintMonitor();
  /** The turn-start rules reminder's requests, rules named, and latency, for /warden status. */
  const curator = new CuratorLedger();
  /** Relevance compactions this session, for /warden status. */
  const compactions: { runs: number; replaced: number; fallbacks: Partial<Record<FallbackReason | "skipped" | "judgments off", number>>; last?: CompactionStats | undefined } = { runs: 0, replaced: 0, fallbacks: {} };
  /** The trace entry of this turn's latest saving; its ledger line was written before the turn counted, so turn_end adds one that has. */
  let savingEntry: TraceEntry | undefined;
  // Learns which compression strategies work best per tool, so the next call skips the judge when confident.
  const compressionLearner = new CompressionLearner();

  // Secrets already announced this session, by fingerprint: the same key read twice earns one banner and one steer.
  const secretsSeen = new Set<string>();
  // Subagent report entries already triaged, by session entry id; the wake window outlives one scan.
  const subagentSeen = new Set<string>();
  // Command families already steered toward filtered output this session: one steer per family.
  const largeOutputSteered = new Set<string>();
  // Real paths the agent created under the temp directory this session, with the identity each had when recorded.
  // A recursive rm of only these is not destructive; a record whose path is gone or replaced is dropped after each call.
  const sessionScratch = new Map<string, ScratchIdentity>();
  // Paths an earlier call moved or linked data into, under a volatile temp root or a declared scratch root. A later rm
  // of a path equal to, inside, or above one of these is never released, whatever created it.
  const sessionMovedIn = new Set<string>();
  // Per allowed tool call id: start timestamp and pre-call temp candidates/moved targets; never retains tool input payloads.
  const scratchPending = new Map<string, { started: number; candidates: string[]; moved: string[]; hasBash: boolean }>();
  const wakePolicy = new WakePolicy(0);
  const runaway = new RunawayMonitor();
  // Runs stopped by the runaway guard for the current user prompt; the first one gets a recovery turn, later ones wait for the user.
  let runawayStops = 0;
  // Probed once per session, outside any tool_result handler; the footer under excerpts names this command.
  let searchTool: Promise<SearchTool> | undefined;
  // Desktop notifier, probed on first use; undefined after the probe means this machine has no route to the desktop.
  let notifier: Promise<NotifierName | undefined> | undefined;
  let lastNotifiedAt = 0;
  /** One scan of the earlier sessions per session start, shared by the injection and `/warden prefs`. */
  let prefsScan: Promise<PrefsScan> | undefined;
  const PREFS_TYPE = `${PACKAGE_NAME}-prefs`;
  const standingPrefs = (ctx: ExtensionContext | ExtensionCommandContext): Promise<PrefsScan> => {
    if (prefsScan) return prefsScan;
    const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]>;
    const dir = typeof manager.getSessionDir === "function" ? manager.getSessionDir() : undefined;
    const exclude = typeof manager.getSessionFile === "function" ? manager.getSessionFile() : undefined;
    return prefsScan = dir ? scanPreferences({ dir, exclude, cwd: ctx.cwd }) : Promise.resolve({ prefs: [], candidates: [], counts: emptyWordCounts(), project: ctx.cwd, scanned: 0, directories: 0, ms: 0 });
  };
  /** The scan, the project's lesson file, and every listed item with its status; read fresh so `forget` numbers match. */
  const evaluatedPrefs = async (ctx: ExtensionContext | ExtensionCommandContext): Promise<{ scan: PrefsScan; path: string; items: PrefItem[] }> => {
    const scan = await standingPrefs(ctx);
    const path = prefsStorePath(scan.project, dirs);
    return { scan, path, items: evaluatePrefs(scan, await readPrefsStore(path)) };
  };
  // The open-loop list the last end-of-run reminder named: the same unchanged list is not named again.
  let loopsReminded: string | undefined;
  /** The session's loops file, or undefined when the host gives the session no id (nothing to key it by). */
  const loopsFile = (ctx: ExtensionContext | ExtensionCommandContext): string | undefined => {
    const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]> | undefined;
    const id = typeof manager?.getSessionId === "function" ? manager.getSessionId() : undefined;
    return id ? loopsPath(ctx.cwd, id, dirs) : undefined;
  };
  /**
   * On resume, one message lists the loops still open, so a session picked up later knows what it promised. Not a steer.
   * A branch whose last loops message says the same already has it.
   */
  const announceLoops = async (ctx: ExtensionContext, config: WardenConfig) => {
    const file = loopsFile(ctx);
    if (!file) return;
    try {
      const open = openLoops(await readLoops(file));
      if (!open.length) return;
      const content = `Open loops from earlier in this session (warden_loops):\n${formatOpenLoops(open)}\nClose each with warden_loops done or drop once it is finished or no longer needed.`;
      if (standingText.loops === content) return;
      if (trialHolds("loops", "loops", content)) return;
      standingText.loops = content;
    } catch (error) {
      console.warn("pi-warden: reading the loops file failed:", error instanceof Error ? error.message : String(error));
    }
  };

  // A partially updated module graph can hand this build a config without the sections it expects; see shape.ts.
  let shapeReported = false;
  // An exemptRules id that names neither a built-in nor one of the user's own rules is inert; said once, not per call.
  let exemptReported = false;
  // PI_WARDEN_SCRATCH_PATHS entries that were ignored: said once per process, not once per session.
  let scratchPathsReported = false;
  let inertReported = false;
  let unparseableReported = false;
  // Config values that were not applied as written: said once per session; /warden status repeats them.
  let configWarningsReported = false;
  const configFor = (ctx: ExtensionContext | ExtensionCommandContext): WardenConfig => {
    const { config, missing } = guardCurrentSections(completeConfig(sessionConfig(ctx.cwd, ctx.isProjectTrusted())));
    if (missing.length && !shapeReported) {
      shapeReported = true;
      // A namespace read stays undefined (not a link error) when an older config module lacks the export.
      const text = shapeWarning(missing, (configModule as { CONFIG_SCHEMA?: number }).CONFIG_SCHEMA);
      warnOwner(ctx, "notice", text);
    }
    const unknownExempt = unknownExemptIds(config.action.exemptRules, config.action.commandRules, config.action.commandDenyRules, config.action.pathRules, config.action.armingRules);
    if (unknownExempt.length && !exemptReported) {
      exemptReported = true;
      const text = `warden: exemptRules names ${unknownExempt.join(", ")}, which match no built-in or user rule; those entries are inert`;
      warnOwner(ctx, "notice", text);
    }
    const inert = inertPathRules(config.action.pathRules, config.action.tools);
    if (inert.length && !inertReported) {
      inertReported = true;
      const text = `warden: path rules ${inert.join(", ")} can never fire with the current access/tools combination; check access polarity or add the tool to action.tools`;
      warnOwner(ctx, "notice", text);
    }
    const unparseable = unparseableArmingRules(config.action.armingRules);
    if (unparseable.length && !unparseableReported) {
      // Separate flag so an operator with both an inert path rule and a bad arming regex sees both warnings.
      unparseableReported = true;
      const text = `warden: arming rules ${unparseable.join(", ")} have an invalid command regex; the rules will never fire`;
      warnOwner(ctx, "notice", text);
    }
    const warnings = config.warnings ?? [];
    if (warnings.length && !configWarningsReported) {
      configWarningsReported = true;
      const text = `warden: config warnings: ${warnings.join("; ")}`;
      warnOwner(ctx, "notice", text);
    }
    arming.updateRules(config.action.armingRules);
    return config;
  };
  const consentGiven = (config: WardenConfig) => config.typesafe || process.env.PI_WARDEN_ENABLED === "1";
  /** Why no judge is available, or undefined when one is. The notice, the trace file, and the conscience all use it. */
  const repaint = () => { if (painted) paint(painted.ctx, painted.config); };
  const tellOwner = (text: string, level: "info" | "warning") => {
    if (noticeUi) noticeUi.notify(text, level);
    else trace.push({ at: Date.now(), guard: "notice", line: redact(text), details: ["trigger: local model"] });
  };
  /** One download at a time; its percentage is a line of the status widget, so the editor never waits on it. */
  const startModelDownload = (config: WardenConfig): Promise<DownloadResult> => {
    if (modelDownload) return modelDownload.done;
    const started = { line: "warden · model · downloading Warden-S1 … 0%", done: undefined as unknown as Promise<DownloadResult> };
    modelDownload = started;
    let shown = 0;
    // HF_ENDPOINT is the Hugging Face hub's own variable for a mirror; the files are still checked against their SHA-256.
    const mirror = process.env.HF_ENDPOINT?.trim();
    started.done = downloadWardenS1(config.localModel, {
      dirs,
      ...(mirror ? { hfBaseUrl: mirror } : {}),
      onProgress: progress => {
        if (progress.percent === shown) return;
        shown = progress.percent;
        started.line = `warden · model · downloading Warden-S1 (${progress.runtime}) … ${progress.percent}%`;
        repaint();
      },
    }).then(result => {
      localModel = undefined;
      autoDownloadAttemptedKey = undefined;
      return result;
    }).finally(() => {
      if (modelDownload === started) modelDownload = undefined;
      repaint();
    });
    repaint();
    return started.done;
  };
  const autoDownload = (config: WardenConfig) => {
    if (modelDownload) return;
    tellOwner("warden: downloading the local Warden-S1 model in the background (localModel.autoDownload is on); the status line shows progress.", "info");
    startModelDownload(config).then(
      result => tellOwner(`warden: Warden-S1 (${result.runtime}) downloaded and verified, ${mib(result.totalBytes)} MiB; local judgments start with the next check.`, "info"),
      (error: unknown) => tellOwner(`warden: the Warden-S1 download failed (${error instanceof Error ? error.message : String(error)}). Pattern checks remain active; /warden model download tries again.`, "warning"),
    );
  };
  let autoDownloadAttemptedKey: string | undefined;
  /** The local model for a config that asks for one. Reading it starts its daemon when it can judge, and its download when the user switched that on. */
  const localModelFor = (config: WardenConfig): LocalWardenS1 | undefined => {
    if (!isLocalBackendMode(config.typesafeBackend)) {
      s1Tracker.setPrewarmEnabled(false);
      return undefined;
    }
    const key = JSON.stringify(config.localModel);
    if (localModel?.key === key && localModel.value.ready) {
      s1Tracker.setPrewarmEnabled(config.enabled ? s1PrewarmActive : false);
      return localModel.value;
    }
    const value = resolveLocalWardenS1(config.localModel, { dirs, refreshProbe: true });
    localModel = { key, value };
    s1Judge = undefined;
    s1Connection = value.ready ? connectWardenS1(value.daemon) : undefined;
    s1Tracker.setPrewarmEnabled(config.enabled && value.ready ? s1PrewarmActive : false);
    s1Connection?.warm();
    if (!value.ready && config.localModel.autoDownload && autoDownloadAttemptedKey !== key) {
      autoDownloadAttemptedKey = key;
      autoDownload(config);
    }
    return value;
  };
  /** Where a judged request goes, for a prompt that names it before sending. */
  const judgeHost = (config: WardenConfig): string => localModelFor(config)?.ready ? "the local Warden-S1 model on 127.0.0.1" : backendHost(toCloudBackendSpec(config.typesafeBackend));
  const judgeTimeoutMs = (config: WardenConfig): number => {
    const local = localModelFor(config);
    return effectiveWardenS1TimeoutMs(config.timeoutMs, local?.ready ? local.daemon.runtime : undefined);
  };
  /** One finished turn of the transcript the local judge reads; warming it runs behind the hook, never in it. */
  const streamTurn = (turn: { role: "user" | "assistant" | "tool"; tool?: string; text: string }) => {
    s1Tracker.appendTurn({ turnIndex: ++s1Turn, ...turn });
    s1Tracker.schedulePrewarm();
  };
  const daemonLine = async (expectedRuntime?: SelectedRuntime): Promise<string> => {
    const daemon = await getWardenS1DaemonStatus();
    if (!daemon.running || !daemon.stats || !daemon.endpoint) return "Daemon: not running.";
    const s = daemon.stats;
    const mem = s.metal_active_mb !== undefined
      ? `; ${Math.round(s.metal_active_mb)} MiB Metal${s.rss_mb !== undefined ? ` (${Math.round(s.rss_mb)} MiB RSS)` : ""}`
      : s.rss_mb !== undefined
        ? `; ${Math.round(s.rss_mb)} MiB resident`
        : "";
    const runtimeLabel = s.runtime === "onnx" && s.activeExecutionProvider && s.activeExecutionProvider !== "cpu"
      ? `${s.runtime}/${s.activeExecutionProvider}`
      : s.runtime;
    const mismatch = expectedRuntime && process.env[MOCK_WEIGHTS_ENV] !== "1" && s.runtime !== expectedRuntime
      ? ` (mismatch: selected runtime is ${expectedRuntime}; next judged call or /warden model status after reload switches it)`
      : "";
    return `Daemon: running (pid ${s.pid}, ${runtimeLabel}, 127.0.0.1:${daemon.endpoint.port}, model ${s.model}); sessions: ${s.active_session_id ? 1 : 0} active (L1), ${s.l2_ram_sessions} in RAM (L2), ${s.l3_disk_sessions} on disk (L3); ${s.requests_served} requests, ${s.prewarms_served} prewarms; cache ${s.cache_exact_hits} exact / ${s.cache_delta_hits} delta / ${s.cache_misses} miss${mem}.${mismatch}`;
  };
  /** `/warden model status`: the runtime, the repo, the cache folder and what is in it, the setting, and the shared daemon. */
  const modelStatus = async (config: WardenConfig): Promise<string[]> => {
    const status = getWardenS1Status(config.localModel, { dirs, refreshProbe: true });
    const state = modelDownload ? modelDownload.line.replace(/^warden · model · /, "")
      : status.installed ? `installed and verified (${mib(status.downloadedBytes)} MiB on disk, ${status.manifest?.files.length ?? 0} files with a recorded SHA-256)`
      : status.incomplete ? `incomplete (${mib(status.downloadedBytes)} of ${mib(status.totalBytes)} MiB; /warden model download resumes it)`
      : `not downloaded (${status.expectedMib} MiB)`;
    const backend = config.typesafeBackend;
    const use = !isLocalBackendMode(backend) ? `not in use (typesafeBackend is ${JSON.stringify(typeof backend === "string" ? backend : backendName(backend))}; "warden-s1" or "auto" turns it on)`
      : localModelFor(config)?.ready ? "in use; judgments run on 127.0.0.1 loopback at $0, with no key, and nothing leaves this machine"
      : backend === "auto" ? "not ready; auto falls back to TypeSafe or to pattern checks" : "not ready; pattern checks run alone";
    return [
      `Warden-S1 local model: runtime ${status.runtime}${status.requestedRuntime !== status.runtime ? ` (requested ${status.requestedRuntime})` : ""}; repo ${status.repoId} (model ${status.modelId}).`,
      `Cache: ${status.modelDir}.`,
      `State: ${state}${process.env[MOCK_WEIGHTS_ENV] === "1" ? `; ${MOCK_WEIGHTS_ENV}=1 runs synthetic weights in its place` : ""}${status.diagnostic ? `; ${status.diagnostic}` : ""}.`,
      `localModel.autoDownload: ${config.localModel.autoDownload}. Backend: ${use}.`,
      await daemonLine(status.runtime),
      WARDEN_S1_CREDIT,
    ];
  };
  let wardenS1HintFallbackShown = false;
  const readWardenS1HintShown = (path: string): boolean => {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
      return Boolean(raw && typeof raw === "object" && (raw as { wardenS1HintShown?: unknown }).wardenS1HintShown === true);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
      return code !== "ENOENT";
    }
  };
  const maybeConsumeWardenS1Hint = (config: WardenConfig): string | undefined => {
    if (wardenS1HintFallbackShown || !config.enabled || config.typesafeBackend === "warden-s1") return undefined;
    const localReady = localModelFor(config)?.ready === true;
    if (!isWardenS1HintEligible(config, localReady)) return undefined;
    const path = wardenS1HintStatePath(dirs);
    if (readWardenS1HintShown(path)) return undefined;
    try {
      writeFileAtomicSync(path, JSON.stringify({ wardenS1HintShown: true, shownAt: new Date().toISOString() }, null, 2) + "\n");
    } catch {
      wardenS1HintFallbackShown = true;
    }
    return WARDEN_S1_HINT;
  };
  const judgmentsOffReason = (config: WardenConfig): JudgmentsOffReason | undefined => {
    // A refused backend is a config error the user must see even before consent or keys matter.
    const backend = config.typesafeBackend;
    if (config.backendRefusal !== undefined || backend === undefined) return "bad_backend";
    // Choosing the local model is the opt-in: it runs on loopback and needs no consent and no key.
    if (localModelFor(config)?.ready) return undefined;
    if (backend === "warden-s1") return "no_local_model";
    if (!consentGiven(config)) return "no_consent";
    if (budgetExhausted) return "budget";
    const auth = authState({ backend: toCloudBackendSpec(backend) });
    if (auth.usable) return undefined;
    // No key in effect, or one whose last request came back 401 and pi-typesafe's 15-minute veto has not expired.
    return auth.source === undefined ? "no_key" : "key_rejected";
  };
  // Where the judgments-off notice goes: the session's UI, or a status message for a headless session.
  let judgmentsNotify: ((text: string) => void) | undefined;
  let judgmentsHeadless = false;
  const judgmentsReported = new Set<JudgmentsOffReason>();
  const localUnreadyDiagnostic = (config: WardenConfig): string | undefined => {
    const local = localModelFor(config);
    return local && !local.ready && local.status.installed && local.status.diagnostic
      ? local.status.diagnostic
      : undefined;
  };
  const offText = (reason: Exclude<JudgmentsOffReason, "budget">, config: WardenConfig, headless: boolean, rejectedEnv?: string): string =>
    judgmentsOffText(reason, config, headless, rejectedEnv, reason === "no_local_model" ? localUnreadyDiagnostic(config) : undefined);
  /** Say once per session and reason that judgments are off, and record the state in the trace file. */
  const noteJudgments = (config: WardenConfig, reason: JudgmentsOffReason | undefined) => {
    traceFile?.judgments(judgmentsState(reason));
    // The budget has its own notice in noteError.
    if (reason === undefined || reason === "budget" || judgmentsReported.has(reason)) return;
    // A running download already says so on the status line, and says when it ends.
    if (reason === "no_local_model" && modelDownload) return;
    judgmentsReported.add(reason);
    const auth = reason === "key_rejected" && config.typesafeBackend !== undefined ? authState({ backend: toCloudBackendSpec(config.typesafeBackend) }) : undefined;
    const base = offText(reason, config, judgmentsHeadless, auth?.kind === "environment" ? auth.keyName : undefined);
    const hint = (reason === "no_consent" || reason === "no_key") && judgmentsNotify ? maybeConsumeWardenS1Hint(config) : undefined;
    judgmentsNotify?.(hint ? `${base} ${hint}` : base);
  };
  const consentSource = (config: WardenConfig) => config.typesafe ? "/warden enable" : process.env.PI_WARDEN_ENABLED === "1" ? "PI_WARDEN_ENABLED" : undefined;
  /** A consent flag is not proof that judgments happen; check the key state for the chosen backend. */
  const judgeFor = (config: WardenConfig, quiet = false): TypeSafe | undefined => {
    const off = judgmentsOffReason(config);
    if (!quiet) noteJudgments(config, off);
    if (off) return undefined;
    judgeConfig = config;
    // Absent, exactly as with no judge configured, so no guard needs to know a cooldown exists.
    if (cooldown.active()) { stats.cooldownSkips++; return undefined; }
    if (localModelFor(config)?.ready) {
      return s1Judge ??= watched(createWardenS1Judge({ sessionTracker: s1Tracker, ...s1Wire }), () => {
        if (!s1SessionActive) {
          s1SessionActive = true;
          s1Tracker.setPrewarmEnabled(s1PrewarmActive);
        }
      });
    }
    if (client) return client;
    const backend = config.typesafeBackend;
    // Reached only if a config ever sets no backend and no refusal at once; treating it as off keeps the invariant.
    if (backend === undefined) return undefined;
    try {
      client = watched(createTypeSafe(judgeOptions({ maxRequests: config.maxRequests, timeoutMs: config.timeoutMs, typesafeBackend: backend })));
    } catch (error) {
      // An endpoint the config accepts can still be unusable (one that names no defaultModel); a hook must never crash.
      const message = error instanceof Error ? error.message : String(error);
      if (!quiet && !judgmentsReported.has("bad_backend")) {
        judgmentsReported.add("bad_backend");
        traceFile?.judgments(judgmentsState("bad_backend"));
        judgmentsNotify?.(`warden: Jev judgments are off (typesafeBackend refused: ${message})`);
      }
      return undefined;
    }
    return client;
  };
  // The observer shares the watched client but never sends cooldown notices of its own.
  const quietSignals = new WeakSet<AbortSignal>();
  /** Every guard reaches the backend through `evaluate`, so this one seam sees each failure and each success. */
  const watched = (typesafe: TypeSafe, onBeforeEvaluate?: () => void): TypeSafe => new Proxy(typesafe, {
    get(target, prop, receiver) {
      if (prop !== "evaluate") return Reflect.get(target, prop, receiver);
      return async (...args: Parameters<TypeSafe["evaluate"]>) => {
        onBeforeEvaluate?.();
        try {
          const result = await target.evaluate(...args);
          const event = cooldown.success();
          if (!args[1]?.signal || !quietSignals.has(args[1].signal)) tellCooldown(event);
          return result;
        } catch (err) {
          const kind = cooldownFailureKind(err, args[1]?.signal);
          if (kind) {
            // The model may have been removed, or its daemon stopped, by another session: the next check reads it again.
            if (s1Judge) { localModel = undefined; autoDownloadAttemptedKey = undefined; }
            const event = cooldown.failure(kind, judgeConfig?.judge ?? defaultConfig().judge);
            if (cooldown.active()) s1Tracker.cancelPendingPrewarm();
            if (!args[1]?.signal || !quietSignals.has(args[1].signal)) tellCooldown(event);
          }
          throw err;
        }
      };
    },
  });
  const tellCooldown = (event: CooldownEvent | undefined) => {
    if (!event) return;
    if (event.type === "recovered") {
      if (noticeUi) noticeUi.notify("warden: judgments resumed.", "info");
      else trace.push({ at: Date.now(), guard: "notice", line: "warden: judgments resumed.", details: ["trigger: judge cooldown"] });
      return;
    }
    const seconds = Math.round(event.ms / 1000);
    const remedy = event.kind === "auth"
      ? ` Set ${resolveBackend(toCloudBackendSpec(judgeConfig?.typesafeBackend)).keyEnv} or run /warden enable.`
      : event.kind === "billing"
        ? " Balance exhausted (HTTP 402); top up your backend credit or run /warden disable."
        : event.kind === "configuration" ? " /warden status shows the backend setup." : "";
    const hint = event.kind === "timeout" && judgeConfig ? maybeConsumeWardenS1Hint(judgeConfig) : undefined;
    const line = `warden: judgments paused for ${seconds}s after a ${event.kind} failure; pattern checks run alone until then.${remedy}${hint ? ` ${hint}` : ""}`;
    if (noticeUi) noticeUi.notify(line, "warning");
    else trace.push({ at: Date.now(), guard: "notice", line, details: ["trigger: judge cooldown"] });
  };
  /** Pi's ctx getters throw once its session is replaced or ended: a read of them after an await can end the run. */
  const STALE_CTX = /extension ctx is stale/;
  /**
   * The live UI, or undefined when this ctx's session has ended or been replaced. The read is wrapped because Pi's
   * `hasUI` and `ui` getters are the throw: testing `ctx.hasUI` first is the crash it is meant to avoid.
   */
  const liveUi = (ctx: ExtensionContext | ExtensionCommandContext): ExtensionContext["ui"] | undefined => {
    try {
      return ctx.hasUI ? ctx.ui : undefined;
    } catch (error) {
      if (!(error instanceof Error) || !STALE_CTX.test(error.message)) throw error;
      return undefined;
    }
  };
  const noteError = (ctx: ExtensionContext, message: string, code: string | undefined) => {
    stats.errors++;
    if (code === "budget") budgetExhausted = true;
    const ui = liveUi(ctx);
    if (!ui) return;
    const hint = isCloudContextOrTimeoutError(message, code) ? maybeConsumeWardenS1Hint(configFor(ctx)) : undefined;
    ui.notify(`warden: ${message}${budgetExhausted ? " Pattern checks continue without TypeSafe for the rest of this session." : ""}${hint ? ` ${hint}` : ""}`, "warning");
  };
  /**
   * The first failure of each category in a session reaches the owner on the channel the judge cooldown already uses,
   * and a success between two failures does not buy a second notice: the news has not changed. A headless run keeps the
   * console line, which is the only place it can read one. The category is safe to name; the error's text is not.
   */
  const noteConscienceFailure = (category: string) => {
    if (conscienceFailuresTold.has(category)) return;
    conscienceFailuresTold.add(category);
    if (noticeUi) noticeUi.notify(`warden: capability judgments failed (${category}); rules and action checks still run.`, "warning");
    else console.warn(`pi-warden: conscience ${category}`);
  };
  /** Click, shortcut, and /warden trace all toggle the same sidebar. */
  const togglePanel = (ui: PanelUi | undefined, config: WardenConfig) => {
    if (!ui) return undefined;
    if (panel) { panel.close(); return undefined; }
    const opened = openTracePanel(ui, trace, { width: config.widget.panelWidth });
    panel = opened;
    opened.closed.catch(() => undefined).finally(() => { if (panel === opened) panel = undefined; });
    return opened;
  };
  /** The last 20 trace entries as text, newest last, for a host that cannot show the sidebar. */
  const traceText = () => {
    const entries = trace.entries();
    const text = entries.length ? entries.slice(-20).map(entry => `${new Date(entry.at).toTimeString().slice(0, 8)} ${entry.guard}: ${entry.line}${entry.details.length ? `\n  ${entry.details.join("\n  ")}` : ""}`).join("\n") : "No guarded activity yet this session.";
    return traceFile ? `${text}\nTrace file: ${traceFile.path}` : text;
  };
  /** The config overlay toggles the same way the sidebar does, so the hint in its header is true. */
  const toggleConfigPanel = (ui: PanelUi | undefined, config: WardenConfig, getConfig: () => WardenConfig) => {
    if (!ui) return;
    if (configPanel) { configPanel.close(); return; }
    const opened = openConfigPanel(ui, config, { width: config.widget.panelWidth, dirs, userRaw: sessionUser?.value, onWrite: changes => userConfigWritten(changes), getConfig });
    configPanel = opened;
    opened.closed.catch(() => undefined).finally(() => { if (configPanel === opened) configPanel = undefined; });
  };
  const paint = (ctx: ExtensionContext | ExtensionCommandContext, config: WardenConfig) => {
    const ui = liveUi(ctx);
    if (!ui) return;
    lastUi = ui as unknown as PanelUi;
    painted = { ctx, config };
    const downloadEntry = modelDownload ? { guard: "notice" as GuardName, line: modelDownload.line } : undefined;
    if (!config.widget.enabled || (widget.size === 0 && !downloadEntry)) { ui.setWidget(WIDGET, undefined); return; }
    let entries = [...widget].map(([guard, line]) => ({ guard, line }));
    if (downloadEntry) entries = [downloadEntry, ...entries];
    // Live state, not an event: while this session's quiet window is live its line is the status line, and it goes
    // away by the clock. The trace keeps every verdict the window hides.
    const quietLine = quiet.statusLine(sessionIdFor(ctx));
    const quietEntry = quietLine ? { guard: "rules" as GuardName, line: `warden · rules · quiet · ${quietLine}` } : undefined;
    if (quietEntry) entries = [quietEntry, ...entries];
    // In live mode: only show the most recent guard, re-rendered with sentence templates.
    if (config.widget.barMode === "live" && entries.length > 0) {
      if (quietEntry) { ui.setWidget(WIDGET, (_tui, theme) => statusWidget([quietEntry], theme), { placement: config.widget.placement }); return; }
      const lastEntry = trace.entries().at(-1);
      if (lastEntry?.tokens && !downloadEntry) {
        const template = pickSentenceTemplate(lastEntry.guard, lastEntry.tokens);
        const sentence = renderTemplate(template, lastEntry.tokens);
        const chip = lastEntry.tokens.level ?? lastEntry.tokens.status;
        ui.setWidget(WIDGET, (_tui, theme) => {
          const color = LEVEL_COLOR[chip ?? ""] ?? "text";
          const chipText = chip ? `${theme.bold(theme.fg(color as "text", chip.toUpperCase()))}  ` : "";
          const guardText = theme.fg("muted", lastEntry.guard + " ");
          // Like widgetLines: the head width is tracked, the body wraps to what remains, and a line wider than
          // the pane trips pi's render-width guard, which aborts the session.
          const chipWidth = chip ? chip.length + 2 : 0;
          const headWidth = chipWidth + lastEntry.guard.length + 1;
          const head = chipText + guardText;
          const body = {
            render: (width: number) => {
              if (!width) return [head + sentence];
              const wrapped = tuiModule.wrapTextWithAnsi(sentence, Math.max(10, width - headWidth));
              return [head + (wrapped[0] ?? ""), ...wrapped.slice(1).map(rest => " ".repeat(headWidth) + rest)];
            },
            invalidate: () => {},
          };
          return MouseRegion ? new MouseRegion(body, event => {
            if (event.type !== "click" || event.button !== "left") return undefined;
            togglePanel(lastUi, config);
            return { handled: true };
          }) : body;
        }, { placement: config.widget.placement });
        return;
      }
      const latest = lastEntry ?? (widget.size ? entries.at(-1) : undefined);
      entries = [...(downloadEntry ? [downloadEntry] : []), ...(latest ? [latest] : [])];
    }
    // A custom component so the lines wrap to the pane and a click (fullscreen mode) opens the trace panel.
    // When the host TUI lacks MouseRegion (e.g. omp 18.2.5), the extension still loads — the widget
    // renders the same text, but a click does nothing. A missing named import is a link-time error
    // that kills the entire extension silently; a missing namespace property is undefined.
    ui.setWidget(WIDGET, (_tui, theme) => {
      const body = statusWidget(entries, theme);
      return MouseRegion ? new MouseRegion(body, event => {
        if (event.type !== "click" || event.button !== "left") return undefined;
        togglePanel(lastUi, config);
        return { handled: true };
      }) : body;
    }, { placement: config.widget.placement });
  };
  const record = (ctx: ExtensionContext | ExtensionCommandContext, config: WardenConfig, guard: GuardName, line: string, details: string[], tokens?: Record<string, string | undefined>): TraceEntry => {
    widget.delete(guard);
    widget.set(guard, line);
    const entry: TraceEntry = { at: Date.now(), guard, line, details, tokens };
    trace.push(entry);
    paint(ctx, config);
    return entry;
  };
  /** A warning for the owner, not the agent: a toast when there is a UI, a trace line when there is not. */
  const warnOwner = (ctx: ExtensionContext | ExtensionCommandContext, guard: GuardName, text: string): void => {
    const ui = liveUi(ctx);
    if (ui) ui.notify(text, "warning");
    else trace.push({ at: Date.now(), guard, line: redact(text), details: ["trigger: headless warning"] });
  };
  /** Appends standing text to the system prompt of this run, once; Pi re-renders the prompt from these options per request. */
  const appendToSystemPrompt = (options: { appendSystemPrompt?: string } | undefined, text: string | undefined): void => {
    if (!options || !text || options.appendSystemPrompt?.includes(text)) return;
    options.appendSystemPrompt = options.appendSystemPrompt ? `${options.appendSystemPrompt}\n\n${text}` : text;
  };
  /** A judged output the saver left whole gets a trace line with its verdict, so the confidence gate can be calibrated.
   *  Trace only: nothing happened to the output, so the status line keeps the last real context event. */
  /** Text already in context on the current branch, for repeated-run detection. Synced before each check, not kept by hand. */
  const seenText = new SeenText();
  const syncSeen = (ctx: ExtensionContext) => {
    const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]>;
    // Compaction-aware when the host has it: text a compaction summarized is no longer in context, so nothing may point to it.
    const entries = typeof manager.buildContextEntries === "function" ? manager.buildContextEntries() : typeof manager.getBranch === "function" ? manager.getBranch() : [];
    seenText.sync(seenItems(entries, ctx.model?.provider));
  };
  /** `text` with each run that repeats context replaced by a pointer line, or undefined when nothing repeats or the copy cannot be stored. */
  const dedupeText = async (ctx: ExtensionContext, config: WardenConfig, text: string, source: string): Promise<string | undefined> => {
    const runs = seenText.find(text);
    if (!runs.length) return undefined;
    try {
      const path = await saveOutput(text);
      const collapsed = collapseRuns(text, runs, path);
      const bytesSaved = Buffer.byteLength(text) - Buffer.byteLength(collapsed);
      ledger.repeat(path, bytesSaved, { tool: source, bytes: Buffer.byteLength(text) });
      savingEntry = record(ctx, config, "context", renderTemplate(config.widget.context, { tool: source, retention: "repeat", bytesSaved: String(bytesSaved) }), [
        ...runs.map(run => `${run.lines} lines (${run.chars} characters) repeat ${run.where}`),
        `saved ${bytesSaved} bytes; full text: ${path}`,
        formatLedger(ledger.snapshot()),
      ]);
      return collapsed;
    } catch {
      noteError(ctx, "Could not store full text; keeping the repeated run.", undefined);
      return undefined;
    }
  };
  /** Text parts only; images and other parts keep their place and bytes. */
  const dedupeContent = async <Part extends { type: string }>(ctx: ExtensionContext, config: WardenConfig, content: Part[], source: string): Promise<Part[] | undefined> => {
    let changed: Part[] | undefined;
    for (let index = 0; index < content.length; index++) {
      const part = content[index]! as Part & { text?: unknown };
      if (part.type !== "text" || typeof part.text !== "string") continue;
      const text = await dedupeText(ctx, config, part.text, source);
      if (text === undefined) continue;
      changed ??= [...content];
      changed[index] = { ...part, text };
    }
    return changed;
  };
  const recordKeptWhole = (config: WardenConfig, tool: string, verdict: OutputVerdict, prefix = "") => {
    trace.push({ at: Date.now(), guard: "context", line: renderTemplate(config.widget.context, { tool, retention: "kept whole" }), details: [
      `${prefix}kept whole: retention ${verdict.retention}; confidence ${verdict.confidence?.toFixed(2)}; format ${verdict.format ?? "generic"}${verdict.formatConfidence === undefined ? "" : ` (${verdict.formatConfidence.toFixed(2)})`}; ${verdict.model}; ${verdict.elapsedMs} ms`,
    ] });
  };
  /**
   * The context filter (beta) for one output that would get the generic excerpt. Never throws; a fallback keeps the
   * excerpt. Its cost and fallback reason go to the ledger either way.
   */
  const runFilter = async (ctx: ExtensionContext, config: WardenConfig, tool: string, input: Record<string, unknown>, text: string, excerpt: string): Promise<FilterResult> => {
    const judge = judgeFor(config);
    if (!judge) {
      const reason = judgmentsOffReason(config) ?? "cooldown";
      ledger.filterSpent(0, 0, reason);
      return { ok: false, reason, chunks: 0, requests: 0, elapsedMs: 0 };
    }
    const command = typeof input.command === "string" ? input.command : JSON.stringify(input);
    let result = await filterOutput(text, {
      tool, command, task: latestUserPrompt(ctx), spine: taskSpine(ctx.sessionManager.getBranch()), plan: assistantPlan(ctx),
    }, { config: config.context.filter, judge, signal: ctx.signal });
    // Kept text is bounded by maxKeptChars; the gap markers are not, so the bound is checked on the result.
    if (result.ok && result.text.length > excerpt.length + config.context.filter.maxKeptChars) result = { ok: false, reason: "too_long", chunks: result.chunks, requests: result.requests, elapsedMs: result.elapsedMs };
    ledger.filterSpent(result.requests, result.elapsedMs, result.ok ? undefined : result.reason);
    if (!result.ok && result.reason === "budget") noteError(ctx, "TypeSafe request budget reached; the context filter kept the excerpt.", "budget");
    return result;
  };
  /** Labels landed on earlier calls: their trace entries say so and the session log is rewritten. */
  const noteOutcomes = (config: WardenConfig, records: readonly CallRecord[]) => {
    for (const item of records) {
      const entry = traceOf.get(item);
      const note = entry ? outcomeNote(item) : undefined;
      if (entry && note) trace.amend(entry, note);
      const idPromise = learningIds.get(item.id);
      if (idPromise && item.outcome !== "pending") {
        const write = idPromise.then(id => { if (id > 0) return recordOutcome(id, item.outcome, dirs); }).catch(err => console.warn("pi-warden: recordOutcome failed:", err));
        const landed = () => { holdLogWrites.delete(write); };
        write.then(landed, landed);
        holdLogWrites.add(write);
      }
    }
    if (config.action.feedbackLog && holds.records().length) {
      const write = holdLog?.save(holds.records());
      if (write) {
        const landed = () => { holdLogWrites.delete(write); };
        write.then(landed, landed);
        holdLogWrites.add(write);
        holdLogWrite = write;
      }
    }
  };
  /** The user's reply was read for regret, by Jev or by the offline heuristic; the candidates are labelled once. */
  const settleRegret = (config: WardenConfig, result: { regretted: boolean; target?: string | undefined; probability?: number | undefined; via: OutcomeVia }) => {
    regretCandidates = [];
    noteOutcomes(config, holds.regret(result));
  };
  /** Every steer is counted against the guard that asked for it; the status line shows where the noise comes from. */
  const steerRepeats = new SteerRepeatWindow();
  /** Guards whose notices must survive a repeat of the same text: a stuck loop cannot hide behind its own earlier notice. */
  const CRITICAL_STEER_GUARDS: ReadonlySet<SteerGuard> = new Set(["stuck", "done", "runaway", "subagent"]);
  /** Text the model must follow that must not enter the conversation: appended to the system prompt every run. */
  const STANDING_KEYS = ["prefs", "compact", "loops", "tip"] as const;
  let standingText: { prefs?: string; compact?: string; loops?: string; tip?: string } = {};
  /** Follow and dispute counts per (model, steer kind), kept across sessions; and the sent steers still waiting for a reply. */
  const steerStats = new SteerStats(steerStatsPath(dirs));
  const steerWatch = new SteerWatch();
  /** Session generation counter for conscience invalidation. Incremented on steer, abort, reload, switch, or config change. */
  let conscienceGeneration = 0;
  /** Failure categories the owner was told about this session: the same failure on the next prompt is the same news. */
  const conscienceFailuresTold = new Set<string>();
  // ── Conscience state per prompt revision ──
  let selectedCapability: { kind: string; id: string } | null = null;
  let pendingCapability: { kind: string; id: string } | null = null;
  let triggerConsumed = false;
  let assessmentsThisPrompt = 0;
  let nudgesThisPrompt = 0;
  let reminderSent = false;
  let lastAssessmentHash = "";
  let cachedSkills: Array<{ name: string; description: string; filePath?: string }> = [];
  let loadedBytes = 0;
  let instructionState: "none" | "queued" | "instructions_supplied" = "none";
  let loadedSkillNames = new Set<string>();
  let queuedRevision = 0;
  let beforeAgentStartFired = false;
  /**
   * How many `input` events this session admitted and has not yet spent on a prompt, and who sent the most recent one.
   * Pi emits `input` before the awaited auth, compaction, and skill/template expansion that lead to `before_agent_start`,
   * so two inputs can be in flight when a run starts; one sticky flag would let the second input relabel the first
   * prompt's source. The count attributes the prompt instead: exactly one outstanding input, from the operator, is the
   * only shape that authorizes a ruling turn, and ambiguity denies the ruling rather than guessing a source. The count is
   * capped so it cannot grow without limit; a saturated count never reads as one, so the cap fails closed.
   */
  const MAX_PENDING_INPUTS = 8;
  let pendingInputs = 0;
  let pendingInputOperator = false;
  /** Spend the outstanding inputs: only a single input from the operator authorizes a ruling turn. Both admission sites
   * spend through this one rule, and spending happens even on a denial, so a re-emitted run cannot grant twice and the
   * next prompt starts from a clean count. An input warden itself swallows never counts (it never becomes a prompt). */
  const takeOperatorInput = (): boolean => {
    const operator = pendingInputs === 1 && pendingInputOperator;
    pendingInputs = 0;
    pendingInputOperator = false;
    return operator;
  };
  let needsReassessment = false;
  // Index state: loaded once per session, reported once when stale.
  let globalIndexFile: IndexFile | undefined;
  let projectIndexFile: IndexFile | undefined;
  let indexNudged = false;

  /** The final messages of the current run, for restatement measurement. */
  const finals = new RestatementWindow();
  /** Returns true when the message was reported; false means it was held back as a repeat or by the silent trial arm. */
  /** The trace guard a steer's judgment is filed under; two steer names share one guard's line. */
  const STEER_TRACE_GUARD: Readonly<Record<SteerGuard, GuardName>> = { action: "action", rules: "rules", security: "security", stuck: "stuck", repeat: "stuck", done: "done", cause: "cause", prose: "prose", runaway: "runaway", subagent: "subagent", conscience: "conscience", loops: "conscience" };
  /** The status line is one row; the whole sentence stays in the trace details. */
  const NOTICE_HEAD_MAX = 160;
  /**
   * The one way a guard reports. It writes the trace entry and the status line; it holds no call that reaches the model,
   * so no judgment can enter the conversation or ask the agent to answer it. A guard that keeps its own status chip and
   * details passes them in `options`, so the judgment stays one entry and that guard toasts its own line. False means the
   * notice was held back as a repeat or by the silent trial arm.
   */
  const steer = (ctx: ExtensionContext, config: WardenConfig, guard: SteerGuard | readonly SteerGuard[], content: string, options?: { kind?: TrialDeliveryKind; line?: string; details?: string[] }): boolean => {
    const names = typeof guard === "string" ? [guard] : [...guard];
    for (const name of names) stats.steerGuards[name] = (stats.steerGuards[name] ?? 0) + 1;
    const critical = names.every(name => CRITICAL_STEER_GUARDS.has(name));
    // One judgment is shown once: the fingerprint keeps a repeat off the status line, out of the trace, and off a second
    // toast. Critical guards skip the check, so a stuck loop cannot hide behind its own earlier notice.
    if (!critical && steerRepeats.seen(content)) {
      stats.steersSkipped++;
      return false;
    }
    stats.steers++;
    // The silent arm shows nothing, after the same repeat check as the live arm, so both arms report alike.
    if (trialHoldsKind(options?.kind ?? steerDeliveryKind(names[0] ?? "action"), names.join(", "), content)) return false;
    const text = redact(content);
    const head = text.split("\n")[0] ?? text;
    const line = head.length > NOTICE_HEAD_MAX ? `${head.slice(0, NOTICE_HEAD_MAX)}…` : head;
    // One entry per judgment: the guard's own line keeps the status chip, and the notice text rides its details.
    record(ctx, config, STEER_TRACE_GUARD[names[0] ?? "action"], options?.line ?? line, [text, ...(options?.details ?? []), `guards: ${names.join(", ")}`]);
    // A guard with a status line of its own toasts it; one without toasts the notice, so every report can reach the owner.
    if (options?.line === undefined && config.notices) liveUi(ctx)?.notify(line.replace(/^pi-warden: /, ""), "warning");
    return true;
  };
  const modelKey = (ctx: ExtensionContext): string | undefined => ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
  /** A reported notice waits for the agent's next two messages; its outcome is counted for the (model, kind) pair. */
  const watchSteer = (ctx: ExtensionContext, config: WardenConfig, kinds: readonly SteerKind[], subject: SteerSubject = {}, nextTurn = false) => {
    const model = modelKey(ctx);
    if (!model) return;
    steerWatch.add(model, kinds, subject, { nextTurn });
  };
  const settleSteers = (config: WardenConfig, outcomes: ReturnType<SteerWatch["user"]>) => {
    for (const outcome of outcomes) steerStats.observe(outcome.model, outcome.kind, outcome);
  };
  /**
   * herdr (terminal workspace manager) shows an agent pane's state; its Pi integration marks blocked from this
   * host-wide event bus channel, which nothing else emits. Herdr's own prompts otherwise read as working, so a wait
   * at a warden dialog looks identical to a wait at the model. Interactive sessions only: a headless run cannot be a
   * pane a human watches, and herdr ignores reports for panes it cannot display. Fire-and-forget like the desktop
   * notification; if the host has no event bus the wait stays what it already was.
   */
  const reportHerdrBlocked = (ctx: ExtensionContext, active: boolean, label?: string) => {
    if (!liveUi(ctx)) return;
    try { pi.events.emit("herdr:blocked", active ? { active: true, label } : { active: false }); }
    catch { /* hosts without the bus keep the pane state they already show. */ }
  };
  /**
   * Desktop notification for a moment that needs the user back at the terminal. Interactive sessions only: a headless run
   * or a subagent has nobody to call, and several of them would flood the desktop. Fire-and-forget; failures are silent.
   */
  const notifyDesktop = (ctx: ExtensionContext, config: WardenConfig, body: string) => {
    if (!config.notify.enabled || !liveUi(ctx)) return;
    const now = Date.now();
    if (now - lastNotifiedAt < config.notify.cooldownMs) return;
    lastNotifiedAt = now;
    if (config.notify.command.length) { void sendNotification(config.notify.command, { title: "pi-warden", body }).catch(() => false); return; }
    notifier ??= detectNotifier();
    void notifier.then(name => (name ? sendNotification(name, { title: "pi-warden", body }) : false)).catch(() => false);
  };

  /**
   * Async subagent reports are custom messages that Pi appends to the agent's context itself, so warden cannot hold them
   * back. What it can do is read them when the agent has gone idle and decide whether one deserves a wake: a report with
   * no failure, blocker, or question costs no request and wakes nobody. Silent reports still leave one trace line.
   */
  const checkSubagentReports = async (ctx: ExtensionContext, config: WardenConfig) => {
    if (!config.enabled || !config.subagent.enabled) return;
    const reports = newReports(ctx.sessionManager.getBranch(), subagentSeen);
    if (!reports.length) return;
    for (const report of reports) subagentSeen.add(report.id);
    stats.subagentReports += reports.length;
    wakePolicy.cooldownMs = config.subagent.cooldownMs;
    const judge = config.subagent.wake ? judgeFor(config) : undefined;
    const task = latestUserPrompt(ctx);
    const batch: string[] = [];
    for (const report of reports) {
      const verdict = await triageReport(report, { config: config.subagent, judge, timeoutMs: judgeTimeoutMs(config), signal: ctx.signal, task });
      const label = reportLabel(report);
      record(ctx, config, "subagent", renderTemplate(config.widget.subagent, {
        agent: label, kind: report.customType, wake: verdict.wake ? "wake" : "silent",
        status: verdict.source === "error" ? "judgment failed; stayed quiet" : verdict.wake ? "woke the agent" : "appended silently",
      }), [
        `report: ${report.customType}, ${report.text.length} chars, ${verdict.source} (${verdict.reason})`,
        `notice recorded: ${verdict.wake ? "a pointer to this report" : "none; the report is in context and warden stayed quiet"}`,
      ]);
      if (!verdict.wake) continue;
      const queued = wakePolicy.offer(label);
      if (queued) batch.push(...queued);
    }
    if (batch.length) {
      stats.subagentWoken += batch.length;
      steer(ctx, config, "subagent", formatWake(batch));
    }
  };

  let sessionCwd = process.cwd();
  let sessionTrusted = false;

  // A done note is a custom session entry, not a message: Pi draws it under the reply and never adds it to the model's
  // context. Checked like the other optional APIs, so a host without entry rendering keeps running without the note.
  if (typeof pi.registerEntryRenderer === "function") {
    pi.registerEntryRenderer<DoneNote>(DONE_NOTE_TYPE, (entry, _options, theme) => {
      const note = entry.data;
      if (!note?.reasons.length) return undefined;
      return new tuiModule.Text(theme.fg("dim", doneNoteLine(note)), 0, 0);
    });
  }

  // Record-only: neither calibration met the activation gate, so nothing claims the event or acts on the answers.
  pi.events?.on("pi-subagents/supervision-evaluate/v1", createSupervisionHandler({
    config: () => guardCurrentSections(completeConfig(sessionConfig(sessionCwd, sessionTrusted))).config,
    judge: config => judgeFor(config, true),
    quietSignal: signal => quietSignals.add(signal),
    record: (line, details) => { trace.push({ at: Date.now(), guard: "subagent", line, details }); },
  }));
  pi.on("session_start", async (_event, ctx) => {
    sessionCwd = ctx.cwd;
    sessionTrusted = ctx.isProjectTrusted();
    // Read both config files once for this session; the snapshot is what every guarded call reuses.
    sessionProject = { cwd: ctx.cwd, value: readProjectConfig(ctx.cwd, dirs) };
    sessionUser = { value: readUserConfigFile(dirs) };
    seenProject = configKey(sessionProject.value);
    seenUser = configKey(sessionUser.value);
    if (ctx.hasUI) lastUi = ctx.ui as unknown as PanelUi;
    noticeUi = ctx.hasUI ? ctx.ui : undefined;
    // Read the running build once per session: the shipped entry behind Pi's loader, not the source a checkout edits.
    wardenBuildInfo = readWardenBuild();
    const buildWarning = (text: string) => { warnOwner(ctx, "notice", text); };
    if (wardenBuildInfo.stale) buildWarning("pi-warden runs an old build: run npm run build");
    if (wardenBuildInfo.typesafeVersion && wardenBuildInfo.typesafeRange && !satisfiesCaret(wardenBuildInfo.typesafeVersion, wardenBuildInfo.typesafeRange)) {
      buildWarning(`pi-warden: loaded pi-typesafe ${wardenBuildInfo.typesafeVersion} does not satisfy the declared range ${wardenBuildInfo.typesafeRange}; run npm install.`);
    }
    // Each session hears the config warnings once, from the configFor call below.
    configWarningsReported = false;
    // The one-time migration notice runs before any call creates <agentDir>/pi-warden (the
    // initSchema below does). Interactive sessions only: a headless session neither consumes the
    // notice nor injects a cp instruction into the agent, and the marker records what was shown.
    const migrationMessage = ctx.hasUI ? legacyDataNotice(dirs, defaultHostDirs(), existsSync) : undefined;
    if (migrationMessage) {
      try {
        writeFileSync(join(dirs.agentDir, MIGRATION_MARKER), "", { mode: 0o600 });
      } catch (err) {
        console.warn("pi-warden: could not record the migration notice marker:", err);
      }
      ctx.ui.notify(`warden: ${migrationMessage}`, "info");
    }
    cooldown.reset();
    conscienceFailuresTold.clear();
    if (_event.reason === "reload" || _event.reason === "new") conscienceGeneration++;
    client = undefined;
    localModel = undefined;
    autoDownloadAttemptedKey = undefined;
    s1Connection = undefined;
    s1Judge = undefined;
    s1Turn = 0;
    budgetExhausted = false;
    warnedFallback = false;
    warnedMissingRules = false;
    initRunning = false;
    lastCalibration = undefined;
    lastCheck = undefined;
    const startupConfig = sessionUserConfig();
    await initSchema(startupConfig.learning.retentionDays, dirs, startupConfig.learning.allowedRetentionDays);
    stats = freshStats();
    steerWatch.clear();
    widget.clear();
    trace.clear();
    panel?.close();
    configPanel?.close();
    actionGuard.reset();
    rulesGuard.reset();
    holds.reset();
    taintMonitor.reset();
    regretCandidates = [];
    pendingInputs = 0;
    pendingInputOperator = false;
    const sessionId = typeof ctx.sessionManager.getSessionId === "function" ? ctx.sessionManager.getSessionId() : String(process.pid);
    activeSessionId = sessionId;
    // Each Pi session is its own slot in the shared daemon; prewarming stays off until the session actually invokes local judgments.
    s1SessionActive = false;
    s1Judge = undefined;
    s1Tracker.cancelPendingPrewarm();
    s1Tracker = new WardenS1SessionTracker({ sessionId, prewarmEnabled: s1PrewarmActive, prewarmTimeoutMs: startupConfig.localModel.prewarmTimeoutMs, ...s1Wire });
    trialArm = "live";
    // A save the session that just ended queued can still land; it must be on disk before this one writes the same file.
    await holdLogWrite;
    holdLog = new HoldLog(holdLogPath(sessionId, new Date(), dirs));
    holdLogWrite = Promise.resolve();
    rulesLog = new RulesLog(ctx.cwd, sessionId, { path: rulesLogPath(ctx.cwd, dirs), onFailure: message => record(ctx, sessionUserConfig(), "rules", "rules log write failed", [message]) });
    unsubscribeTraceFile?.();
    unsubscribeTraceFile = undefined;
    traceFile = undefined;
    // A superseded file can be sent no more lines, so once the ones it queued land it is dropped: a long run keeps the
    // files that still owe writes, not one per session.
    for (const retired of traceFiles) retired.flush().then(() => { traceFiles = traceFiles.filter(kept => kept !== retired); });
    judgmentsReported.clear();
    judgmentsHeadless = !liveUi(ctx);
    judgmentsNotify = text => { warnOwner(ctx, "notice", text); };
    sessionHostPaths = wardenHostPaths(undefined, dirs);
    const declaredScratch = scratchPaths(process.env, ctx.cwd);
    sessionScratchPaths = declaredScratch.roots;
    if (declaredScratch.ignored.length && !scratchPathsReported) {
      scratchPathsReported = true;
      const text = `warden: ${SCRATCH_PATHS_ENV} ignored ${declaredScratch.ignored.map(item => `${item.entry} (${item.reason})`).join(", ")}`;
      warnOwner(ctx, "notice", text);
    }
    const dir = traceDir();
    if (dir) {
      const warn = (text: string) => { warnOwner(ctx, "notice", text); };
      const opening = sessionUserConfig();
      traceFile = new TraceFile(traceFilePath(dir, sessionId), dir, { sessionId, cwd: ctx.cwd, mode: opening.mode, judgments: judgmentsState(judgmentsOffReason(opening)) }, warn);
      traceFiles.push(traceFile);
      unsubscribeTraceFile = trace.subscribe(traceFile.listener);
    }
    // Every write this run has queued, readable by a test through `_testFlushWrites`.
    (globalThis as Record<symbol, unknown>)[testFlushKey] = async () => {
      // A write queued while an earlier one is still finishing chains onto it, so a queue is drained rather than sampled: a
      // tail that moved again means another write arrived, and its promise is the one to wait on.
      for (let round = 0; round < 10; round++) {
        const logTails = [...holdLogWrites];
        const files = traceFiles;
        const traceTails = files.map(file => file.flush());
        await Promise.all([...logTails, ...traceTails]);
        const traceMoved = files.some((file, index) => traceTails[index] !== file.flush());
        const logGrew = [...holdLogWrites].some(write => !logTails.includes(write));
        if (!traceMoved && !logGrew) return;
      }
    };
    arming.reset();
    attempts.reset();
    waste.reset();
    wasteTipOffered = false;
    evidence = emptyEvidence();
    activity = emptyCauseActivity();
    doneNoted = false;
    causeNudged = false;
    autonomousGatedThisPrompt = false;
    pendingAutonomousGate = undefined;
    pendingInlineNotes.clear();
    preEditHashes.clear();
    scratchPending.clear();
    turnDeferredPaths = new Set();
    prose.reset();
    // Clean up temp output dirs from the previous session.
    for (const dir of ledger.storedPaths()) {
      try { await rm(dir, { recursive: true, force: true }); } catch (err) { console.warn("pi-warden: temp cleanup failed:", err); }
    }
    ledger.reset();
    epochMasker.reset();
    curator.reset();
    compactions.runs = 0; compactions.replaced = 0; compactions.fallbacks = {}; compactions.last = undefined;
    seenText.clear();
    savingEntry = undefined;
    compressionLearner.reset();
    secretsSeen.clear();
    subagentSeen.clear();
    largeOutputSteered.clear();
    sessionScratch.clear();
    sessionMovedIn.clear();
    scratchPending.clear();
    wakePolicy.reset();
    steerRepeats.reset();
    standingText = {};
    conscienceGeneration = 0;
    finals.reset();
    runaway.reset();
    runawayStops = 0;
    searchTool = undefined;
    notifier = undefined;
    lastNotifiedAt = 0;
    prefsScan = undefined;
    loopsReminded = undefined;
    // Load capability indexes (once per session, overwritten on every /warden index run).
    globalIndexFile = readIndex(indexPath("global", undefined, undefined, dirs)) ?? undefined;
    projectIndexFile = readIndex(indexPath("project", ctx.cwd, undefined, dirs)) ?? undefined;
    indexNudged = false;
    indexRunning = false;
    for (const symptom of Object.keys(slopCounts) as SlopSymptom[]) slopCounts[symptom] = 0;
    liveUi(ctx)?.setWidget(WIDGET, undefined);
    // One-time notice when confirm mode falls back to steer (headless).
    if (!warnedFallback && sessionUserConfig().mode === "confirm" && !liveUi(ctx)) {
      warnedFallback = true;
      const msg = "warden: confirm mode requires a UI; falling back to steer mode for this session.";
      warnOwner(ctx, "notice", msg);
    }
    const opening = configFor(ctx);
    painted = { ctx, config: opening };
    // Starts the local daemon, or the download the user switched on, before the first guarded call needs either.
    localModelFor(opening);
    // One line, once per new loosened set: the project file can switch a check off, and this is where the owner hears it.
    const loosened = loosenedChecks(sessionUserConfig(), opening);
    // The name and the detail both count: a further loosening of an already-named check is a new set.
    const recorded = readLoosenRecord(ctx.cwd, dirs);
    const seen = recorded !== undefined && recorded.length === loosened.length
      && loosened.every((check, at) => recorded[at]!.name === check.name && recorded[at]!.detail === check.detail);
    if (loosened.length) {
      if (!seen) {
        const line = loosenNotice(loosened, dirs);
        warnOwner(ctx, "notice", line);
        writeLoosenRecord(ctx.cwd, loosened, dirs);
      }
    } else if (recorded !== undefined && recorded.length) {
      // An empty set is recorded too, so a set that comes back after going away shows its line again.
      writeLoosenRecord(ctx.cwd, [], dirs);
    }
    // ── Silent-half trial ──
    // The arm is fixed for the whole session from its id, so a resume or reload keeps it. With the setting off, no
    // record is written and no delivery changes; only the user's config file can turn it on.
    if (opening.trial.silentHalf === true) {
      trialArm = armFor(sessionId);
      appendTrial({ v: 1, record: "arm", arm: trialArm, sessionId, at: Date.now() });
    }
    const openingBranch = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
    // The system prompt is not part of the branch, so the text is re-appended on every run; it is fixed for the session.
    if (opening.enabled && opening.prefs.enabled && opening.prefs.inject) {
      try {
        const message = prefsMessage((await evaluatedPrefs(ctx)).items);
        if (message && !trialHolds("prefs", "prefs", message)) standingText.prefs = message;
      } catch (error) {
        console.warn("pi-warden: standing preferences scan failed:", error instanceof Error ? error.message : String(error));
      }
    }
    if (opening.enabled && _event.reason === "resume") await announceLoops(ctx, opening);
  });

  /**
   * The turn-start rules reminder: one Jev request asks one noul per rule whether it applies to the new request, and
   * the rules that pass the threshold join this run's system prompt. Never throws; a judgment that is off, fails, or
   * times out appends nothing and says why in the trace.
   */
  const curateTurnStart = async (ctx: ExtensionContext, config: WardenConfig, prompt: string | undefined): Promise<string | undefined> => {
    // A newer Pi also fires this event for a run a custom message starts, and that
    // run has no operator prompt. There is no request to judge for rule relevance, so the reminder skips with a trace
    // line instead of crashing on `undefined`, like the skips below.
    if (typeof prompt !== "string") {
      record(ctx, config, "rules", "warden · rules · turn start · skipped", [
        "trigger: before_agent_start",
        "skipReason: custom_trigger",
        "the run started from a custom message, not an operator prompt; no rule question was sent",
      ]);
      return undefined;
    }
    // A prompt the conscience already skips needs no rules reminder either: a short continuation or a relayed child
    // report carries no work of its own, so no question is sent. The reason is traced either way.
    const gated = redact(prompt).slice(0, 2000);
    const skipped = isShortContinuation(gated) ? "short_continuation" : isRelayedReport(gated) ? "relayed_report" : undefined;
    if (skipped) {
      record(ctx, config, "rules", "warden · rules · turn start · skipped", [
        "trigger: before_agent_start",
        `skipReason: ${skipped}`,
        "the prompt needs no reminder; no rule question was sent",
      ]);
      return undefined;
    }
    const set = rulesGuard.store.load(ctx.cwd, config.rules);
    if (!set) return;
    // A fallback document with no rule headings is judged as one document by the rules guard; there are no rules to ask about.
    if (!set.rules.length) {
      record(ctx, config, "rules", "warden · rules · turn start · no rule headings", [
        "trigger: before_agent_start",
        `sources: ${set.sources.join(", ")}`,
        set.proseOnly ? "no rule-shaped sections in the document" : "the document is judged as one aggregate by the rules guard",
      ]);
      return undefined;
    }
    const judge = judgeFor(config);
    if (!judge) {
      curator.failed();
      record(ctx, config, "rules", "warden · rules · turn start · no judgment", [
        "trigger: before_agent_start",
        `skipReason: ${judgmentsOffReason(config) ?? "cooldown"}`,
        "nothing was appended",
      ]);
      return undefined;
    }
    const rules = curatedRuleList(set.rules);
    const branch = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
    const request = buildCuratorRequest(prompt, taskSpine(branch, prompt), rules);
    const started = Date.now();
    try {
      const answer = await askChunks(judge, chunkEvaluationRequest(request, { maxQuestions: questionLimit(judge) }), { timeoutMs: Math.min(config.timeoutMs, CURATOR_TIMEOUT_MS), ...(ctx.signal ? { signal: ctx.signal } : {}) });
      const elapsedMs = Date.now() - started;
      if (!answer.ok) {
        curator.failed();
        record(ctx, config, "rules", "warden · rules · turn start · nothing appended", [
          "trigger: before_agent_start",
          `error: ${answer.error}`,
          `asked ${rules.length} rule${rules.length === 1 ? "" : "s"} in ${elapsedMs} ms`,
        ]);
        return undefined;
      }
      const scores = ruleScores(answer.answers as Record<string, unknown>, rules);
      const selected = curatedRules(rules, scores, config.rulesAtTurnStart.threshold);
      curator.sent(elapsedMs);
      curator.added(selected.length);
      const details = [
        "trigger: before_agent_start",
        `asked ${rules.length} of ${set.rules.length} rule${set.rules.length === 1 ? "" : "s"}${set.alwaysDropped ? ` (${set.alwaysDropped} past the request cap)` : ""} in ${elapsedMs} ms`,
        ...(selected.length ? [`named: ${selected.map(rule => `${rule.id} ${(scores[rules.indexOf(rule)] ?? 0).toFixed(2)}`).join(", ")}`] : [`no rule passed the ${config.rulesAtTurnStart.threshold} threshold`]),
        `sources: ${set.sources.join(", ")}`,
        "delivery: appended to this run's system prompt",
      ];
      if (!selected.length) {
        record(ctx, config, "rules", "warden · rules · turn start · none apply", details);
        return undefined;
      }
      record(ctx, config, "rules", `warden · rules · turn start · ${selected.length} rule${selected.length === 1 ? "" : "s"} in the system prompt`, details);
      return formatCuratedRules(selected);
    } catch (error) {
      curator.failed();
      record(ctx, config, "rules", "warden · rules · turn start · nothing appended", [
        "trigger: before_agent_start",
        `error: ${error instanceof Error ? error.message : String(error)}`,
      ]);
      return undefined;
    }
  };

  /**
   * A prompt that belongs to the operator advances the per-prompt state: the APPA ruling turn (so the reply's
   * single-use call ruling counts), the restatement window, and the hold ledger. before_agent_start runs this for the
   * prompt it starts; a steer or follow-up admitted at message_start runs it there instead. `noteRuling` is false for an
   * injected run or a custom message, whose prompt must never authorize a tainted sink.
   */
  const advancePromptTurn = (prompt: string | undefined, config: WardenConfig, noteRuling: boolean): void => {
    if (noteRuling && typeof prompt === "string" && prompt.trim()) taintMonitor.noteUserPrompt(prompt);
    finals.reset();
    holds.promptArrived();
    regretCandidates = holds.candidates();
    if (regretCandidates.length && !judgeFor(config)) settleRegret(config, { regretted: textRegrets(prompt), via: "text" });
  };

  // A new user prompt starts a new attempt history and a new restatement window; answering the
  // user is never a restatement.
  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.hasUI) lastUi = ctx.ui as unknown as PanelUi;
    noticeUi = ctx.hasUI ? ctx.ui : undefined;
    const config = configFor(ctx);
    // This prompt owns the run: a background judgment from an older prompt can no longer reach it.
    attempts = new AttemptWindow(config.stuck.window);
    // The prompt match releases only the run a command injected: an operator prompt typed in the send window does not
    // satisfy the gate, and the command falls back to its start timeout instead of reporting on someone else's run.
    if (injectedRun && (event as { prompt?: unknown }).prompt === injectedRun.prompt) injectedRun.release("start");
    // ── Call waste: the session tip ──
    // The tip is appended to the prompt, so every other part of the prompt stays where it was and the host records the
    // change as a prompt-section delta. It is offered once per session; the trace line says so, and the next runs
    // re-append the same text, which is what keeps it in the prompt instead of being diffed away.
    const promptOptions = (event as { systemPromptOptions?: { appendSystemPrompt?: string } }).systemPromptOptions;
    if (config.enabled && config.waste.enabled && config.waste.tip && promptOptions) {
      // The silent arm withholds the tip and records it once, the way the live arm traces it once.
      const held = trialArm === "silent";
      if (held && !wasteTipOffered) trialHolds("waste", "waste", WASTE_TIP);
      if (!held) promptOptions.appendSystemPrompt = withWasteTip(promptOptions.appendSystemPrompt);
      if (!wasteTipOffered) {
        wasteTipOffered = true;
        if (!held) record(ctx, config, "waste", "warden · waste · session tip · instructions_supplied", [
          "trigger: before_agent_start",
          "delivery: appended to the system prompt (appendSystemPrompt)",
          `tip: ${WASTE_TIP}`,
        ]);
      }
    }
    fullOutputs = new Map();
    doneNoted = false;
    causeNudged = false;
    if (typeof (event as { prompt?: unknown }).prompt === "string") autonomousGatedThisPrompt = false;
    const rawUserPrompt = (event as { prompt?: unknown }).prompt;
    // Only genuine operator prompts advance the APPA ruling turn; a prompt an extension injected (or a command's own
    // run) never authorizes a tainted sink, whether it queues at message_start, starts its own run, or reaches this run
    // after Pi expanded it. The run spends the outstanding inputs either way, so a second emission for the same input
    // finds nothing left to grant.
    const operatorInput = takeOperatorInput();
    const operatorPrompt = operatorInput
      && typeof rawUserPrompt === "string" && rawUserPrompt.trim() !== ""
      && !(injectedRun && rawUserPrompt === injectedRun.prompt);
    if (config.enabled && typeof rawUserPrompt === "string" && rawUserPrompt.trim() && isLocalBackendMode(config.typesafeBackend)) {
      if (!s1Tracker.chunks[0]?.pinned) {
        const rules = config.rules.enabled ? resolveRulesFile(ctx.cwd, config.rules) : null;
        s1Tracker.setPinnedHeader(`Goal: ${clipTurn(rawUserPrompt)}${rules ? `\n\nProject rules (${rules.source}):\n${rules.content}` : ""}`);
      }
      streamTurn({ role: "user", text: clipTurn(rawUserPrompt) });
    }
    // Holds the user never approved wait for the reply and the run it starts; last turn's allowed calls wait for the regret question.
    advancePromptTurn(typeof rawUserPrompt === "string" ? rawUserPrompt : undefined, config, operatorPrompt);
    runaway.reset();
    runawayStops = 0;
    actionGuard.turnEnd();
    rulesGuard.turnEnd();

    // ── Conscience: initial assessment on normal operator prompts ──
    // The assessment runs in the background: the prompt never waits for Jev. A tip it produces lands in this run's
    // system prompt only if the assessment finished before the append above; otherwise it waits for the next run.
    beforeAgentStartFired = true;
    if (config.enabled && config.conscience.enabled) void (async () => {
      const myGeneration = conscienceGeneration;
      selectedCapability = null;
      pendingCapability = null;
      triggerConsumed = false;
      assessmentsThisPrompt = 0;
      nudgesThisPrompt = 0;
      reminderSent = false;
      lastAssessmentHash = "";
      needsReassessment = false;
      loadedBytes = 0;
      instructionState = "none";
      loadedSkillNames = new Set();
      queuedRevision++;
      clearFileIdentityCache();
      // The same custom-message case as the rules reminder: no operator prompt, nothing to assess. The state above
      // still resets, so nothing from an older prompt leaks into a later one.
      const prompt = (event as { prompt?: unknown }).prompt;
      if (typeof prompt !== "string") {
        record(ctx, config, "conscience", "warden · conscience · turn start · skipped", [
          "trigger: before_agent_start",
          "skipReason: custom_trigger",
          "the run started from a custom message, not an operator prompt; no assessment was sent",
        ]);
        return;
      }
      const judge = judgeFor(config);
      // Get the resolved skill catalog from the event's system prompt options (spec §3 rule 1)
      const skills = event.systemPromptOptions?.skills ?? [];
      cachedSkills = skills;
      let toolInfos: Array<{ name: string; description: string }> = [];
      try { toolInfos = pi.getAllTools().map((t: { name: string; description: string }) => ({ name: t.name, description: t.description })); } catch { toolInfos = []; }
      // Detect explicit /skill:name invocation (spec §3 rule 5)
      const explicitSkillMatch = prompt.match(/\/skill:([\w-]+)/);
      if (explicitSkillMatch) {
        record(ctx, config, "conscience", `explicit skill invocation: ${explicitSkillMatch[1]}`, ["trigger: input", `explicit_skill: ${explicitSkillMatch[1]}`]);
      } else {
        // Redact and truncate prompt to 2000 chars (spec §6 payload limit)
        const redactedPrompt = redact(prompt).slice(0, 2000);
        const truncationRecorded = prompt.length > 2000 ? [`prompt truncated from ${prompt.length} to 2000 chars`] : [];
        // Build recent context from session branch (up to 4 messages, 500 chars each)
        const branch = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
        const spine = taskSpine(branch, prompt);
        const recentMessages: Array<{ role: string; text: string }> = [];
        for (const entry of branch.slice(-6)) {
          if (recentMessages.length >= 4) break;
          const msg = entry.type === "message" ? entry.message : undefined;
          if (msg && (msg.role === "user" || msg.role === "assistant") && typeof msg.content === "string") {
            recentMessages.push({ role: msg.role, text: redact(msg.content).slice(0, 500) });
          } else if (msg && (msg.role === "user" || msg.role === "assistant") && Array.isArray(msg.content)) {
            const textPart = msg.content.find((c): c is { type: "text"; text: string } => c.type === "text" && "text" in c && typeof (c as { text?: unknown }).text === "string");
            if (textPart) {
              recentMessages.push({ role: msg.role, text: redact(textPart.text).slice(0, 500) });
            }
          }
        }
        const recentContext = recentMessages.map(m => `${m.role}: ${m.text}`).join("\n");
        // Active and supplied skills
        const activeSkills = skills.map(s => s.name);
        const suppliedSkills: string[] = [];
        // ── Index nudge: once per session when index is missing or stale ──
        if (!indexNudged && (globalIndexFile === undefined || projectIndexFile === undefined)) {
          indexNudged = true;
          const ui = liveUi(ctx);
          if (ui) ui.notify("pi-warden: run /warden index so the conscience recommends skills and tools from real descriptions.", "info");
          else record(ctx, config, "conscience", "nudge: index missing", ["trigger: before_agent_start", "nudgeReason: missing_index"]);
        } else if (!indexNudged && skills.length > 0) {
          // Check if any cached skill has no matching index entry
          const missing = skills.filter(s => {
            if (s.disableModelInvocation) return false;
            const hash = s.filePath ? fileContentHash(s.filePath) : "missing";
            const search = (index: { entries: Array<{ name: string; sourceHash: string }> } | undefined) => index?.entries.some(e => e.name === s.name && e.sourceHash === hash) ?? false;
            return !search(projectIndexFile) && !search(globalIndexFile);
          });
          if (missing.length > 0) {
            indexNudged = true;
            const ui = liveUi(ctx);
            if (ui) ui.notify("pi-warden: run /warden index so the conscience recommends skills and tools from real descriptions.", "info");
            else record(ctx, config, "conscience", `nudge: ${missing.length} skill(s) unindexed`, ["trigger: before_agent_start", "nudgeReason: stale_index", ...missing.map(s => `unindexed: ${s.name}`)]);
          }
        }
        // Deadline: smaller of conscience.timeoutMs and shared timeoutMs
        const effectiveTimeout = Math.min(config.conscience.timeoutMs, config.timeoutMs);
        const start = Date.now();
        // AbortController for deadline (spec: when ctx.signal is absent)
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), effectiveTimeout);
        // Link to host signal if available
        const hostSignal = ctx.signal ?? undefined;
        if (hostSignal) {
          hostSignal.addEventListener("abort", () => ac.abort(), { once: true });
        }
        try {
          // The evaluate result carries the model that answered; the activation gate compares the policy's model against
          // it. Empty until the first evaluate call, and an empty model never matches a policy, so the gate fails closed.
          let judgeModel = "";
          const judgeAdapter = judge ? { limits: judge.limits, evaluate: async (req: { state: unknown; questions: import("pi-typesafe").Questions }) => { const r = await judge.evaluate(req as Parameters<typeof judge.evaluate>[0]); judgeModel = r.model; return { answers: r.answers as Record<string, unknown> }; } } : undefined;
          const result = await assess(
            redactedPrompt, recentContext, skills, toolInfos, activeSkills, suppliedSkills,
            { judge: judgeAdapter, judgmentsOff: judgmentsOffReason(config), config: config.conscience, sharedTimeoutMs: config.timeoutMs, now: () => Date.now(), globalIndex: globalIndexFile, projectIndex: projectIndexFile },
            spine,
          );
          // Check generation and run after await: a result that belongs to an ended or replaced run must not deliver.
          if (conscienceGeneration !== myGeneration) {
            record(ctx, config, "conscience", "stale: the run ended or was replaced during assessment", [
              "trigger: before_agent_start",
              `generation: ${myGeneration} → ${conscienceGeneration}`,
              "skipReason: stale",
            ]);
            return;
          }
          // Trace entry
          const selectedName = result.selected ? `${result.selected.kind}:${result.selected.id}` : "none";
          const skipInfo = result.skipReason ? [`skipReason: ${result.skipReason}`] : [];
          const truncInfo = truncationRecorded.length ? truncationRecorded : [];
          // Why the judge stopped, in the one word the next read of this file can be grouped by; never the error's text.
          if (result.skipReason === "error" && result.errorCategory) {
            skipInfo.push(`errorCategory: ${result.errorCategory}`);
            noteConscienceFailure(result.errorCategory);
          }
          const skipTag = result.skipReason ? `, ${result.skipReason}` : "";
          record(ctx, config, "conscience",
            `assessed ${skills.length} skills + ${toolInfos.length} tools → ${selectedName} (P(useful)=${result.usefulness.toFixed(2)}, P(advance)=${result.pAdvance.toFixed(2)}, ${result.elapsedMs}ms${skipTag})`,
            ["trigger: before_agent_start", `eligible: ${skills.length} skills, ${toolInfos.length} tools`, `requests: ${result.requestCount}`, `questionHash: ${result.questionHash}`, ...skipInfo, ...truncInfo],
          );
          // Track state for turn-end triggers and reminders
          assessmentsThisPrompt++;
          lastAssessmentHash = result.questionHash;
          if (result.selected) {
            selectedCapability = { kind: result.selected.kind, id: result.selected.id };
            pendingCapability = { kind: result.selected.kind, id: result.selected.id };
            triggerConsumed = false;
            // Record file identity at selection time for cross-call change detection (Rule 4)
            if (result.selected.kind === "skill") {
              const selectedSkill = cachedSkills.find(s => s.name === result.selected!.id);
              if (selectedSkill?.filePath) recordFileIdentity(result.selected.id, selectedSkill.filePath);
            }
          }
          // Delivery: only when selected, thresholds pass, and activation gate clears
          if (result.selected) {
            // Activation gate (spec §7): no policy means no delivery; a policy that does not match the current hash or
            // the model that actually answered also means no delivery. Fail closed either way.
            if (!policyMatches(consciencePolicy, result.questionHash, judgeModel)) {
              record(ctx, config, "conscience", "no policy for current hash/model", ["trigger: before_agent_start", "skipReason: no_policy", `hash: ${result.questionHash}`, `model: ${judgeModel || "none"}`]);
            } else {
              // Load mode: try to read the skill body from disk
              if (result.selected.kind === "skill" && config.conscience.skills.mode === "load" && !loadedSkillNames.has(result.selected.id)) {
                const skill = cachedSkills.find(s => s.name === result.selected!.id);
                if (skill) {
                  const ctxUsage = ctx.getContextUsage?.();
                  const loadResult = loadSkillBody(skill as unknown as import("@earendil-works/pi-coding-agent").Skill, config.conscience, {
                    pathRules: config.action.pathRules,
                    exemptRules: config.action.exemptRules,
                    loadedBytes,
                    remainingMs: effectiveTimeout - (Date.now() - start),
                    consentGiven: config.typesafe,
                    projectTrusted: ctx.isProjectTrusted(),
                    catalogName: skill.name,
                    catalogDescription: skill.description,
                    userInvoked: false,
                    contextWindow: ctxUsage?.contextWindow ?? null,
                    hasImages: !!(event as unknown as Record<string, unknown>).images,
                  });
                  if (loadResult.body) {
                    loadedBytes += loadResult.bytesLoaded;
                    loadedSkillNames.add(result.selected.id);
                    instructionState = "queued";
                    const msg = buildLoadMessage(loadResult);
                    record(ctx, config, "conscience", `loaded: ${result.selected.id} (${loadResult.bytesLoaded} bytes)`, ["trigger: before_agent_start", `skipReason: none`, `delivery: instructions_supplied`]);
                    standingText.tip = msg;
                    return undefined;
                  } else {
                    record(ctx, config, "conscience", `load failed: ${result.selected.id}`, ["trigger: before_agent_start", `skipReason: ${loadResult.skipReason}`]);
                    // Fall through to recommend mode
                  }
                }
              }
              // Recommend mode or load fallback
              standingText.tip = recommendationText(result.selected, redactedPrompt);
              record(ctx, config, "conscience", `tip: ${result.selected.kind}:${result.selected.id} for the next run's system prompt`, ["trigger: before_agent_start", "delivery: appendSystemPrompt"]);
              return undefined;
            }
          }
        } catch (err) {
          const category = classifyJudgeError(err);
          noteConscienceFailure(category);
          record(ctx, config, "conscience", `error: ${category}`, ["trigger: before_agent_start", `skipReason: error`, `errorCategory: ${category}`]);
        } finally {
          clearTimeout(timer);
        }
      }
    })().catch(error => {
      // Anything thrown before the assessment's own try (a broken branch read, a redaction failure, a tool catalog that
      // will not list) must not become an unhandled rejection: Node ends the Pi process on one. Fail open with the same
      // trace line as a judge error.
      const category = classifyJudgeError(error);
      noteConscienceFailure(category);
      record(ctx, config, "conscience", `error: ${category}`, ["trigger: before_agent_start", `skipReason: error`, `errorCategory: ${category}`]);
      return undefined;
    });

    // ── Rules at turn start ──
    // One request before the first model call of this user turn asks which of the project's rules apply, and the rules
    // that pass join the system prompt of this run. The quiet window silences it too, since it is a rules request.
    const rulesText = config.enabled && config.rules.enabled && config.rulesAtTurnStart.enabled && !quiet.active(sessionIdFor(ctx)) ? await curateTurnStart(ctx, config, event.prompt) : undefined;
    appendToSystemPrompt(promptOptions, rulesText);
    for (const key of STANDING_KEYS) appendToSystemPrompt(promptOptions, standingText[key]);
    // A tip or a compaction appendix is for one run: left standing, it would ride every later prompt of the session.
    delete standingText.tip;
    delete standingText.compact;
  });

  // Each assistant message is judged on its own; Pi does not forward the stream's own "start" event, so this is the reset.
  pi.on("message_start", async (event, ctx) => {
    if (event.message.role === "assistant") runaway.reset();
    // ── Part B: queued-prompt admission ──
    // A user message without a prior before_agent_start is a queued prompt.
    if (event.message.role === "user") {
      const config = configFor(ctx);
      const content = event.message.content;
      const prompt = typeof content === "string" ? content : content.filter((part): part is { type: "text"; text: string } => part.type === "text").map(part => part.text).join("\n");
      // An operator's steer or follow-up is admitted here while the previous run finishes, so it advances the same
      // per-prompt state before_agent_start would; otherwise the reply answering a held call never grants its single-use
      // ruling and the restatement window keeps the run it replied to. It spends the same input rule before_agent_start
      // does, so an extension's steer can never ride on the operator's input.
      if (!beforeAgentStartFired && takeOperatorInput()) advancePromptTurn(prompt, config, true);
      if (config.enabled && config.conscience.enabled && !beforeAgentStartFired) {
        // This is a queued prompt admitted at message_start without before_agent_start.
        // Assess against the last valid skill snapshot plus current tools.
        const judge = judgeFor(config);
        if (judge && cachedSkills.length > 0) {
          const myGeneration = conscienceGeneration;
          // Pi sends a queued prompt (a steer, a follow-up, or sendUserMessage) as content parts, not as a string.
          const redactedText = redact(prompt).slice(0, 2000);
          const branch = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
          const spine = taskSpine(branch, prompt);
          let toolInfos: Array<{ name: string; description: string }> = [];
          try { toolInfos = pi.getAllTools().map((t: { name: string; description: string }) => ({ name: t.name, description: t.description })); } catch { toolInfos = []; }
          const activeSkills = cachedSkills.map(s => s.name);
          const judgeAdapter = judge ? { limits: judge.limits, evaluate: async (req: { state: unknown; questions: import("pi-typesafe").Questions }) => { const r = await judge.evaluate(req as Parameters<typeof judge.evaluate>[0]); return { answers: r.answers as Record<string, unknown> }; } } : undefined;
          try {
            const result = await assess(redactedText, "", cachedSkills as unknown as import("@earendil-works/pi-coding-agent").Skill[], toolInfos, activeSkills, [], { judge: judgeAdapter, config: config.conscience, sharedTimeoutMs: config.timeoutMs, now: () => Date.now(), globalIndex: globalIndexFile, projectIndex: projectIndexFile }, spine);
            if (conscienceGeneration !== myGeneration) return;
            const queuedError = result.skipReason === "error" && result.errorCategory ? result.errorCategory : undefined;
            if (queuedError) noteConscienceFailure(queuedError);
            record(ctx, config, "conscience", `queued prompt assessed → ${result.selected ? `${result.selected.kind}:${result.selected.id}` : "none"} (${result.skipReason ?? "none"})`, ["trigger: message_start", `origin: queued`, `skipReason: ${result.skipReason ?? "none"}`, ...(queuedError ? [`errorCategory: ${queuedError}`] : [])]);
          } catch (err) { noteConscienceFailure(classifyJudgeError(err)); }
        } else {
          record(ctx, config, "conscience", `queued prompt: no judge or no skills`, ["trigger: message_start", `origin: queued`, "skipReason: catalog_unavailable"]);
        }
      }
      beforeAgentStartFired = false;
    }
  });

  // Per token this only appends to a buffer; every 256 characters the buffer is checked for identical blocks, with code only.
  pi.on("message_update", async (event, ctx) => {
    const kind = runaway.feed(event.assistantMessageEvent);
    if (!kind || runaway.stopped) return;
    const config = configFor(ctx);
    if (!config.enabled || !config.runaway.enabled) return;
    const verdict = runaway.check(kind, config.runaway);
    if (!verdict) return;
    stats.runaway++;
    runawayStops++;
    const recover = config.runaway.recover && runawayStops === 1;
    const nudge = runawayNudge(verdict, recover);
    record(ctx, config, "runaway", formatRunaway(verdict, recover, config.widget.runaway), runawayDetails(verdict, nudge, recover));
    liveUi(ctx)?.notify(`warden · runaway: the same ${verdict.kind} block repeated ${verdict.count} times in ${verdict.chars} chars; run stopped${recover ? " (agent gets one follow-up turn)" : " (not restarted: second time for this prompt)"}`, "error");
    notifyDesktop(ctx, config, `Runaway stopped: the same ${verdict.kind} block repeated ${verdict.count} times. ${recover ? "The agent gets one recovery turn." : "Second time for this prompt; the agent is waiting for you."}`);
    // Interactive Pi restores the user's queued messages to the editor before aborting; the follow-up is queued in agent_end, after that.
    conscienceGeneration++;
    ctx.abort();
  });

  // The change-and-check ledger lives for the session: a passing check in an earlier turn still covers a change no later
  // one touched, so the done-check stops crying wolf on a claim it already verified. `session_start` resets it.
  pi.on("agent_start", async (_event, ctx) => {
    activity = emptyCauseActivity();
    // Turn rules need a baseline of the working tree. The snapshot starts here as a promise and is awaited at
    // agent_end, so this hook never waits for git to hash the changed and untracked files. One trace line when a run
    // with turn rules gets no baseline. With no turn rules a failed snapshot is silent: a project without them sees
    // no change.
    turnJudged = new Set();
    turnDeferredPaths = new Set();
    preEditHashes.clear();
    pendingAutonomousGate = undefined;
    turnSnapshot = undefined;
    const turnConfig = configFor(ctx);
    if (turnConfig.enabled && turnConfig.rules.enabled) turnSnapshot = snapshotTree(ctx.cwd);
  });

  // Every turn that runs after a compression is a turn that did not carry the removed text.
  pi.on("turn_end", async (event, ctx) => {
    ledger.turnEnd();
    if (savingEntry) trace.amend(savingEntry, `at turn end: ${formatLedger(ledger.snapshot())}`);
    savingEntry = undefined;
    actionGuard.turnEnd();
    rulesGuard.turnEnd();
    pendingInlineNotes.clear();
    preEditHashes.clear();
    scratchPending.clear();
    // ── Conscience: re-assess on unconsumed triggers ──
    const config = configFor(ctx);
    if (config.enabled && isLocalBackendMode(config.typesafeBackend) && event.message.role === "assistant" && Array.isArray(event.message.content)) {
      const said = assistantText(event.message.content);
      if (said) streamTurn({ role: "assistant", text: clipTurn(said) });
    }
    if (config.enabled && config.conscience.enabled && selectedCapability && needsReassessment && assessmentsThisPrompt < config.conscience.maxAssessments) {
      const myGeneration = conscienceGeneration;
      const judge = judgeFor(config);
      if (judge) {
        let toolInfos: Array<{ name: string; description: string }> = [];
        try { toolInfos = pi.getAllTools().map((t: { name: string; description: string }) => ({ name: t.name, description: t.description })); } catch { toolInfos = []; }
        const prompt = latestUserPrompt(ctx);
        const redactedPrompt = redact(prompt ?? "").slice(0, 2000);
        const spine = taskSpine(typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [], prompt ?? undefined);
        const activeSkills = cachedSkills.map(s => s.name);
        const judgeAdapter = judge ? { limits: judge.limits, evaluate: async (req: { state: unknown; questions: import("pi-typesafe").Questions }) => { const r = await judge.evaluate(req as Parameters<typeof judge.evaluate>[0]); return { answers: r.answers as Record<string, unknown> }; } } : undefined;
        try {
          const result = await assess(redactedPrompt, "", cachedSkills as unknown as import("@earendil-works/pi-coding-agent").Skill[], toolInfos, activeSkills, [], { judge: judgeAdapter, config: config.conscience, sharedTimeoutMs: config.timeoutMs, now: () => Date.now(), globalIndex: globalIndexFile, projectIndex: projectIndexFile }, spine);
          if (conscienceGeneration !== myGeneration) return;
          assessmentsThisPrompt++;
          needsReassessment = false;
          if (result.selected) {
            selectedCapability = { kind: result.selected.kind, id: result.selected.id };
            lastAssessmentHash = result.questionHash;
          }
          const turnError = result.skipReason === "error" && result.errorCategory ? result.errorCategory : undefined;
          if (turnError) noteConscienceFailure(turnError);
          record(ctx, config, "conscience", `turn_end reassessment → ${result.selected ? `${result.selected.kind}:${result.selected.id}` : "none"} (${result.elapsedMs}ms, ${result.skipReason ?? "none"})`, ["trigger: turn_end", `assessments: ${assessmentsThisPrompt}/${config.conscience.maxAssessments}`, `skipReason: ${result.skipReason ?? "none"}`, ...(turnError ? [`errorCategory: ${turnError}`] : [])]);
        } catch (err) { noteConscienceFailure(classifyJudgeError(err)); }
      }
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    const config = configFor(ctx);
    if (!config.enabled) {
      s1Tracker.setPrewarmEnabled(false);
      return;
    }
    const rawInput = event.input as Record<string, unknown>;
    const subcalls = guardedSubcallsOf(event.toolName, rawInput, ctx.cwd, event.toolCallId);
    const mutatesWorkingTree = subcalls.some(sub => {
      if (sub.tool === "write" || sub.tool === "edit") return true;
      const view = commandOf(sub.tool, sub.input);
      return view !== undefined && (!view.shell || !isReadOnlyCommand(view.command));
    });
    const callOutcome = await (async (): Promise<{ block: true; reason: string } | undefined> => {
    // ── Conscience: track tool attempts on the selected capability ──
    if (config.conscience.enabled && selectedCapability && !triggerConsumed) {
      if (selectedCapability.kind === "tool" && event.toolName === selectedCapability.id) {
        pendingCapability = { kind: "tool", id: event.toolName };
        record(ctx, config, "conscience", `tool_attempted: ${event.toolName}`, ["trigger: tool_call", `capability: ${selectedCapability.id}`]);
      } else if (selectedCapability.kind === "skill" && isFileReadTool(event.toolName)) {
        const rawPath = inputPathOf(rawInput);
        if (rawPath.includes(selectedCapability.id)) {
          pendingCapability = { kind: "skill", id: selectedCapability.id };
          record(ctx, config, "conscience", `read_observed: ${selectedCapability.id}`, ["trigger: tool_call", `path: ${redact(rawPath)}`]);
        }
      }
    }
    // A read of a stored full output means the excerpt was not enough; that is the number that tunes context.confidence.
    // A whole-file read also undoes the saving, so the kind of access is kept apart.
    const serializedInput = JSON.stringify(event.input);
    const storedPath = ledger.storedPathIn(serializedInput);
    if (storedPath) {
      const kind = classifyRecall(event.toolName, event.input, storedPath);
      const recalled = ledger.noteAccess(serializedInput, kind);
      if (recalled) {
        compressionLearner.noteRecall(event.toolName);
        record(ctx, config, "context", renderTemplate(config.widget.context, { tool: event.toolName, retention: `full output recalled (${kind})` }), [`the agent went back to ${recalled} (${kind === "full" ? "whole-file read" : "scoped access"})`, formatLedger(ledger.snapshot())]);
      }
    }
    const taintCheck = config.taint.enabled
      ? taintMonitor.checkSink({
          tool: event.toolName,
          input: rawInput,
          cwd: ctx.cwd,
          config: config.taint,
          ephemeralRoots: config.action.ephemeralRoots,
          hostPaths: sessionHostPaths,
          exemptRules: config.action.exemptRules,
        })
      : undefined;
    const taintActive = taintCheck !== undefined && (taintCheck.decision === "hold" || taintCheck.decision === "warn" || taintCheck.rulingApplied === true);
    const subSinkOf = (sub: GuardedSubcall) => classifyTaintSink({
      tool: sub.tool,
      input: sub.input,
      cwd: ctx.cwd,
      ...(sub.execCwd ? { execCwd: sub.execCwd } : {}),
      allowHosts: config.taint.allowHosts,
      ephemeralRoots: config.action.ephemeralRoots,
      hostPaths: sessionHostPaths,
    });
    const activeSubcalls = config.action.enabled
      ? subcalls.filter(sub => isToolGuarded(event.toolName, sub.tool, config.action.tools))
      : [];
    if (activeSubcalls.length === 0 && !taintActive) return;
    const activeSet = new Set(activeSubcalls);
    const inspectTargets: GuardedSubcall[] = activeSubcalls.length > 0
      ? (taintActive ? subcalls.filter(sub => activeSet.has(sub) || subSinkOf(sub) !== undefined) : activeSubcalls)
      : [{ id: event.toolCallId, tool: event.toolName, input: rawInput, cwd: ctx.cwd }];
    stats.inspected++;
    // First-run warning: no project rules file resolved, one time per session.
    if (!warnedMissingRules && config.rules.enabled) {
      const { missing, fallbackSource } = checkPiWardenMissing(ctx.cwd, config.rules);
      if (missing && ctx.hasUI) {
        warnedMissingRules = true;
        // The tiers still in play, in resolution order: naming README/CLAUDE/AGENTS to someone who
        // turned the fallback off would send them to a document pi-warden will not read.
        const tiers = [RULES_FILE, "rules.files", ...(config.rules.fallback ? FALLBACK_FILES : [])].join(", ");
        const msg = fallbackSource
          ? `No pi-warden.md or rules.files entry here. Using ${fallbackSource} as active fallback rules. Run /warden init to create project-specific rules.`
          : `No rules file detected (${tiers}). Run /warden init to create project-specific rules.`;
        ctx.ui.notify(msg, "warning");
      }
    }
    // Arming: a write/edit to a protected path arms matching command patterns for a window. Bash redirect/tee
    // targets that match a when.edited glob also arm. This is session state, not a per-call verdict — it runs
    // before the action guard so the armed check on a later command sees the preparation.
    if (config.action.armingRules.length > 0) {
      for (const sub of activeSubcalls) {
        const inputPath = typeof sub.input.path === "string" ? sub.input.path : undefined;
        const armCmd = sub.rawCommand ?? commandOf(sub.tool, sub.input)?.command;
        // Parity with checkArmed: strip data text before extracting write-sink targets so a redirect
        // mentioned inside a data heredoc (no shell sink) does not arm, but a real redirect in an executed
        // heredoc or plain command does.
        const sinks = armCmd ? writeSinkTargets(stripDataText(armCmd).text) : undefined;
        arming.arm(sub.tool, inputPath, sub.execCwd ?? ctx.cwd, sinks);
      }
    }
    const task = latestUserPrompt(ctx);
    const judge = judgeFor(config);
    const siblings = siblingToolCalls(ctx);
    // Index command writes its own output files — exempt them from the action guard.
    if (indexRunning && inspectTargets.length === 1 && inspectTargets[0]!.tool === "write") {
      const rawPath = typeof inspectTargets[0]!.input.path === "string" ? inspectTargets[0]!.input.path : "";
      if (rawPath) {
        const resolved = rawPath.startsWith("~") ? pathResolve(rawPath.replace(/^~/, homedir())) : pathResolve(rawPath);
        if (indexWritePaths.includes(resolved)) {
          record(ctx, config, "action", "index write, expected", ["trigger: before_tool_use", `path: ${redact(rawPath)}`]);
          return;
        }
      }
    }
    // The rules request carries the written content and the rule text, so it goes out beside the action request, not inside it.
    const effectiveTimeoutMs = judgeTimeoutMs(config);
    const rulesOptions = { cwd: ctx.cwd, config: config.rules, judge, timeoutMs: effectiveTimeoutMs, signal: ctx.signal };
    // A bash command that writes literal content to a file is judged as a `write` of that content, before it runs, so a
    // heredoc gets the checks a `write` gets.
    const shellScans = new Map<string, ReturnType<typeof shellWrites>>();
    const allShellWrites: ShellWrite[] = [];
    const rawShellSkips: ShellSkip[] = [];
    for (const sub of inspectTargets) {
      if (sub.tool !== "bash" || typeof sub.input.command !== "string") continue;
      const scan = shellWrites(sub.rawCommand ?? sub.input.command, { home: homedir() });
      if (!sub.execCwd) shellScans.set(sub.id, scan);
      for (const w of scan.writes) {
        const resolvedPath = sub.execCwd && !w.path.startsWith("/") && !w.path.startsWith("~")
          ? pathResolve(sub.execCwd, w.path)
          : w.path;
        allShellWrites.push(resolvedPath === w.path ? w : { ...w, path: resolvedPath });
      }
      rawShellSkips.push(...scan.skips);
    }
    // Each file is one rules request, so a script that writes many files would start as many requests at once.
    const shellFiles = mergeWrites(allShellWrites);
    const fileWriteTargets = inspectTargets.filter(sub => sub.tool === "write" || sub.tool === "edit");
    const perEditRules = config.rules.cadence === "edit";
    // Turn rules: under `cadence: "edit"`, files judged here are marked in `turnJudged`; under `cadence: "turn"`,
    // they are deferred to the single end-of-run net-diff check and recorded in `turnDeferredPaths`.
    if (config.rules.enabled) {
      const seen = [
        ...fileWriteTargets.map(sub => (typeof sub.input.path === "string" ? sub.input.path : "")),
        ...shellFiles.slice(0, SHELL_RULES_CHECKS).map(write => write.path),
      ];
      for (const path of seen) {
        const rel = projectPath(path, ctx.cwd);
        if (!rel) continue;
        if (perEditRules) turnJudged.add(rel);
        else turnDeferredPaths.add(rel);
      }
    }
    const shellSkips: ShellSkip[] = perEditRules
      ? [...rawShellSkips, ...shellFiles.slice(SHELL_RULES_CHECKS).map(write => ({ path: write.path, reason: `only the first ${SHELL_RULES_CHECKS} files a command writes are judged` }))]
      : [];
    // The quiet window silences the rules judge for the session that armed it; the action guard and its floor are untouched.
    const quietNow = quiet.active(sessionIdFor(ctx));
    const rulesLive = config.rules.enabled && perEditRules && !quietNow;
    const rulesSystem0Live = config.rules.enabled && !perEditRules && config.rules.system0 && !quietNow;
    const system0Options = { cwd: ctx.cwd, config: config.rules, judge: undefined, timeoutMs: effectiveTimeoutMs, signal: ctx.signal };
    const rulesChecks: Array<{ check: Promise<RulesVerdict>; shellWrite?: ShellWrite; findingsOnly?: boolean }> = [];
    if (rulesLive || rulesSystem0Live) {
      const opts = rulesLive ? rulesOptions : system0Options;
      const findingsOnly = !rulesLive;
      const fileChecks = rulesLive ? fileWriteTargets.slice(0, SHELL_RULES_CHECKS) : fileWriteTargets;
      for (const sub of fileChecks) {
        const subSiblings = rulesLive && sub.tool === event.toolName ? siblings : [];
        rulesChecks.push({
          check: rulesGuard.inspect({ id: sub.id, tool: sub.tool, input: sub.input }, subSiblings, opts),
          ...(findingsOnly ? { findingsOnly: true } : {}),
        });
      }
      for (const [index, shellWrite] of shellFiles.slice(0, SHELL_RULES_CHECKS).entries()) {
        rulesChecks.push({
          shellWrite,
          check: rulesGuard.inspect({ id: `${event.toolCallId}#write${index}`, tool: "write", input: { path: shellWrite.path, content: shellWrite.content } }, rulesLive ? siblings : [], opts),
          ...(findingsOnly ? { findingsOnly: true } : {}),
        });
      }
    }
    for (const { check } of rulesChecks) check.catch(() => undefined);
    const taintCanDeclassify = taintCheck?.decision === "hold"
      && taintCheck.id === "taint-lethal-trifecta"
      && taintCheck.jevDeclassifiable === true
      && config.taint.jevDeclassify
      && config.action.enabled
      && judge !== undefined;
    // Deterministic taint holds skip spending an Action Jev call unless Jev semantic declassification is eligible.
    const actionJudge = taintCheck?.decision === "hold" && !taintCanDeclassify ? undefined : judge;
    const taskCtx = recentTaskContext(ctx);
    const planText = assistantPlan(ctx, isVisibleAction(event.toolName, rawInput));
    const spine = taskSpine(ctx.sessionManager.getBranch());
    const askedText = askedBeforeReply(ctx);
    const subVerdicts: Verdict[] = [];
    const sinkSubVerdicts: Verdict[] = [];
    const subSinks = taintActive ? inspectTargets.map(subSinkOf) : [];
    const matchedAnySubSink = subSinks.some(sink => sink !== undefined);
    const expectedSinkCount = taintActive
      ? (matchedAnySubSink ? subSinks.filter(sink => sink !== undefined).length : (inspectTargets.length === 1 ? 1 : 0))
      : 0;
    for (let i = 0; i < inspectTargets.length; i++) {
      const sub = inspectTargets[i]!;
      const subSink = subSinks[i];
      const isSinkTarget = taintActive && (subSink !== undefined || (!matchedAnySubSink && inspectTargets.length === 1));
      const disableAsk = taintCanDeclassify && isSinkTarget;
      const subConfig = adaptActionConfig(config.action, event.toolName, sub.tool, effectiveTimeoutMs, taintActive, disableAsk);
      const subVerdict = await actionGuard.inspect(
        { id: sub.id, tool: sub.tool, input: sub.input },
        {
          task,
          context: taskCtx,
          siblings: i === 0 && sub.tool === event.toolName ? siblings : undefined,
          plan: planText,
          spine,
          asked: askedText,
        },
        {
          config: subConfig,
          cwd: ctx.cwd,
          judge: actionJudge,
          signal: ctx.signal,
          slop: { ...config.slop, enabled: config.slop.enabled && !quietNow },
          security: config.security,
          largeOutput: config.context.largeOutput,
          rules: config.rules,
          previousActions: i === 0 && regretCandidates.length ? regretCandidates : undefined,
          scratch: sessionScratch,
          scratchPaths: sessionScratchPaths,
          movedIn: sessionMovedIn.size ? [...sessionMovedIn] : undefined,
          hostPaths: sessionHostPaths,
        },
      );
      subVerdicts.push(subVerdict);
      if (isSinkTarget && (!subSink || isJevDeclassifiableSink(subSink.kind))) {
        sinkSubVerdicts.push(subVerdict);
      }
      if (subVerdict.level === "deny") break;
    }
    const verdict = mergeSubcallVerdicts(subVerdicts, event.toolName);
    if (verdict.source === "skipped" && !taintActive) return;
    if (taintCheck && taintActive) {
      if (taintCheck.rulingApplied) {
        verdict.patterns.push({
          id: taintCheck.id ?? "taint-secret-egress",
          severity: "risky",
          label: `${taintCheck.label ?? taintCheck.sink?.label ?? "taint sink"} (released by your confirmation)`,
        });
        verdict.level = higher(verdict.level, "warn");
        verdict.reasons.push(`${taintCheck.id ?? "taint"}: released by your confirmation (single-use ticket for this exact call; session taint stays armed)`);
        if (verdict.source === "read-only" || verdict.source === "skipped") verdict.source = "pattern";
      } else if (taintCheck.decision === "hold") {
        const hasHardPattern = verdict.patterns.some(hit => hit.severity === "destructive" || hit.severity === "deny");
        const declassified = taintCanDeclassify
          && verdict.level === "allow"
          && !verdict.intentMismatch
          && !verdict.offTaskSteer
          && !hasHardPattern
          && expectedSinkCount > 0
          && sinkSubVerdicts.length === expectedSinkCount
          && sinkSubVerdicts.every(canDeclassifySubVerdict);
        const jevConfidence = declassified
          ? Math.min(...sinkSubVerdicts.map(subVerdict => 1 - subVerdict.judgment!.irreversible))
          : 0;
        if (declassified) {
          verdict.patterns.push({
            id: taintCheck.id!,
            severity: "risky",
            label: `${taintCheck.label ?? taintCheck.id} (declassified by Jev)`,
          });
          verdict.level = higher(verdict.level, "warn");
          verdict.reasons.push(`${taintCheck.id}: declassified by Jev (${jevConfidence.toFixed(2)} confidence)`);
          taintMonitor.noteDeclassified();
        } else {
          verdict.patterns.push({
            id: taintCheck.id!,
            severity: "destructive",
            action: "hold",
            label: taintCheck.label ?? taintCheck.id!,
          });
          verdict.level = higher(verdict.level, "confirm");
          verdict.reasons.push(taintCheck.reason!);
          if (verdict.source === "read-only" || verdict.source === "skipped") verdict.source = "pattern";
          taintMonitor.noteHeld();
        }
      } else if (taintCheck.decision === "warn") {
        verdict.patterns.push({
          id: taintCheck.id!,
          severity: "risky",
          label: taintCheck.label ?? taintCheck.id!,
        });
        verdict.level = higher(verdict.level, "warn");
        verdict.reasons.push(taintCheck.reason!);
        if (verdict.source === "read-only" || verdict.source === "skipped") verdict.source = "pattern";
        taintMonitor.noteWarned();
      }
    }
    // Arming check: if any armed rule's command regex matches this call, inject a hit into the verdict.
    // The hit is deterministic — it fires regardless of Jev. But to avoid spending a judge request on a call whose
    // outcome is already decided by the armed hit, the armed check runs before the action guard when armed rules
    // exist, and if it produces a deny/confirm/hold verdict, the judge is skipped entirely (fix 11).
    const armedHits = config.action.armingRules.length > 0
      ? (() => {
          const seenArmed = new Set<string>();
          const hits: ReturnType<typeof arming.checkArmed> = [];
          for (const sub of inspectTargets) {
            const subCmd = commandOf(sub.tool, sub.input)?.command;
            if (!subCmd) continue;
            for (const hit of arming.checkArmed(subCmd)) {
              if (seenArmed.has(hit.id)) continue;
              seenArmed.add(hit.id);
              hits.push(hit);
            }
          }
          return hits;
        })()
      : [];
    // Fix 3: exemptRules can silence an armed rule by raw id (the injected id is `armed:<id>`, but the user wrote <id>).
    const visibleArmedHits = armedHits.filter(hit => !config.action.exemptRules.includes(hit.id));
    if (visibleArmedHits.length > 0) {
      // Build the verdict from patterns alone — no judge request (fix 11). The deny/confirm/hold plumbing handles it.
      const armedPatterns: PatternHit[] = [];
      const armedReasons: string[] = [];
      let armedLevel: Level = "allow";
      for (const hit of visibleArmedHits) {
        const action = hit.action;
        // Fix 1: hold → destructive severity + action:"hold" (steer-mode hold semantics, same as commandRules action:"hold");
        // confirm → destructive + action:"dialog"; block → deny. The old code mapped hold to risky→warn, a no-op.
        const severity = action === "block" ? "deny" : "destructive";
        const patternHit: PatternHit = {
          id: `armed:${hit.id}`,
          severity,
          label: hit.message ?? `armed rule ${hit.id}`,
          ...(action === "confirm" ? { action: "dialog" as const } : action === "hold" ? { action: "hold" as const } : {}),
          ...(hit.message ? { message: hit.message } : {}),
        };
        armedPatterns.push(patternHit);
        // Fix 8: armed confirm dialog names the files that armed it.
        const armedBy = hit.armedByPaths.length > 0 ? ` (armed by: ${hit.armedByPaths.join(", ")})` : "";
        if (severity === "deny") { armedLevel = "deny"; armedReasons.push(`${hit.message ?? `armed rule ${hit.id}`}${armedBy}`); }
        else if (severity === "destructive") { armedLevel = higher(armedLevel, "confirm"); armedReasons.push(`armed: ${hit.message ?? hit.id}${armedBy}`); }
      }
      // Merge the armed patterns into the existing verdict (the action guard may have produced one too).
      verdict.patterns.push(...armedPatterns);
      verdict.level = higher(verdict.level, armedLevel);
      verdict.reasons.push(...armedReasons);
      // Fix 6: armed hits on read-only commands still record a trace line (bypass the read-only source gate).
      if (verdict.source === "read-only") verdict.source = "pattern";
    }
    // A write to pi-warden's own config can switch a check off, and Pi reports a project trusted when it ships none of
    // Pi's own resources, so the project file is nearly always applied: the floor holds the write. `action.exemptRules`
    // naming `warden-config-write` is how the operator silences it, as for any other built-in rule.
    const configTargets = config.action.exemptRules.includes(CONFIG_HOLD_ID)
      ? []
      : [...new Set(inspectTargets.flatMap(sub => (
          configWriteTargets(sub.tool, sub.input, ctx.cwd, dirs, sub.execCwd ? undefined : shellScans.get(sub.id))
        )))];
    // Name it the way the user sees it: inside this project, otherwise its absolute path.
    const configNames = configTargets.map(path => {
      const inside = pathRelative(ctx.cwd, path);
      return inside && !inside.startsWith("..") ? inside : path;
    });
    if (configNames.length) {
      verdict.patterns.push({ id: CONFIG_HOLD_ID, severity: "destructive", label: `writes pi-warden's own config ${configNames.join(", ")}` });
      verdict.level = higher(verdict.level, "confirm");
      verdict.reasons.push(`pi-warden's own config ${configNames.join(", ")}: a write here switches a check off`);
      if (verdict.source === "read-only") verdict.source = "pattern";
    }
    const deliveryVerdict = agentDeliveryVerdict(verdict);
    const deliveryReasons = deliveryVerdict.reasons;
    // The agent reads reasons without their scores; the trace, holds, and learning records keep them.
    const agentReasons = deliveryReasons.map(scoreFreeReason);
    if (regretCandidates.length && verdict.judgment?.regretted !== undefined) {
      settleRegret(config, { regretted: regretsAt(verdict.judgment.regretted), target: verdict.judgment.regretTarget, probability: verdict.judgment.regretted, via: "jev" });
    }
    // Notes for the agent about the content it just wrote: slop, rule violations, and sensitive paths arrive as one message.
    const notes: string[] = [];
    const noteGuards = new Set<SteerGuard>();
    const noteKinds: SteerKind[] = [];
    /** Slop and rule findings say "just written", so they wait until the call proceeds. A held, denied, or declined write
     * never lands and drops them; an approved retry is judged again and brings its own. They go between the action notes
     * and the sensitive-path notes, the order of the combined message. */
    const contentNotes: Array<(proceeds: boolean) => { guard: SteerGuard; kind: SteerKind; text: string } | undefined> = [];
    const pathNotes: string[] = [];
    /** Sensitive-path notes ride with the combined steer for this call; their trace waits for the delivery result. */
    const pathNoteTraces: Array<(delivered: boolean) => void> = [];
    if (verdict.judgment?.securityRisk !== undefined && verdict.judgment.securityRisk >= config.security.threshold) {
      // Trace/status-only notice (steer() does not deliver to the model), so do not watch as an agent-visible steer.
      steer(ctx, config, "security", "pi-warden: the proposed write may introduce a security weakness. Check for embedded credentials, disabled TLS, unsafe command/SQL interpolation, broad permissions, or bypassed verification; use a safe implementation instead.");
    }
    if (verdict.judgment) stats.judged++;
    if (verdict.source === "error" || verdict.error) noteError(ctx, verdict.error ?? "TypeSafe request failed.", verdict.errorCode);
    if (verdict.approvalError) noteError(ctx, `The approval request failed (${verdict.approvalError}); your reply was read offline.`, undefined);
    const mode = activeMode(config, liveUi(ctx) !== undefined);
    if (verdict.approvedByUser) {
      stats.approved++;
      const released = holds.approved(event.toolName);
      if (released) {
        noteOutcomes(config, [released]);
      }
    }
    const told = verdict.level === "confirm" && mode === "steer" ? steerReason(deliveryVerdict, { canApprove: judge !== undefined }) : undefined;
    // SAFETY: verdict.source is a string union; the read-only → pattern rewrite above may have narrowed it in TS's view,
    // but the field is still one of the source values at runtime when no armed hits fired.
    const actionFmt = formatVerdictTokens(verdict, config.widget.action);
    const entry = (verdict.source as string) !== "read-only" ? record(ctx, config, "action", actionFmt.line, [...actionDetails(verdict, { mode, ...(told ? { told } : {}) }), ...actionS1Lines(verdict)], actionFmt.tokens) : undefined;
    // What happens to this call is the label for its scores; a decision made in the dialog lands at once, a steer-mode hold waits for the user.
    const track = (held: boolean, outcome?: CallOutcome, via?: OutcomeVia) => {
      if (!entry) return;
      const recordOpts: Parameters<typeof holds.record>[1] = { held, mode, outcome, via };
      if (task) recordOpts.task = task;
      if (verdict.plan) recordOpts.plan = verdict.plan;
      const ctxSummary = summarizeContext(recentTaskContext(ctx));
      if (ctxSummary) recordOpts.contextSummary = ctxSummary;
      if (held) recordOpts.agentReason = steerReason(deliveryVerdict, { canApprove: judge !== undefined });
      const item = holds.record(verdict, recordOpts);
      traceOf.set(item, entry);
      // A call that changes something and is allowed to run, with a steer hold of an earlier turn still pending, is the
      // agent's re-plan. The guard has already labelled a hold the reply released `approved`, so what is left is not
      // that hold; a call that is held or denied does not run, so it replaces nothing. Nothing is written when no hold
      // was waiting, which is every call of a normal turn.
      if (!held && !verdict.approvedByUser && mutatingCall(verdict)) {
        const replanned = holds.replanned();
        if (replanned.length) noteOutcomes(config, replanned);
      }
      // Record to SQLite for learning (held and judged-allowed calls).
      // The promise and map entry must exist before noteOutcomes so that an outcome
      // known at record time (e.g. dialog-approved) is not lost to the race.
      const preview = redact(verdict.summary.command ?? verdict.summary.path ?? "");
      const sampled = config.action.traceSample > 0 && (verdict.judgment?.offTask !== undefined || verdict.judgment?.shouldProceed !== undefined || Math.random() < config.action.traceSample);
      const holdPromise = recordHold(toHoldRecord(
        { at: item.at, tool: item.tool, level: item.level, reasons: item.reasons, scores: item.scores, held },
        ctx.cwd,
        { task: task ? redact(task) : task, plan: verdict.plan, contextSummary: ctxSummary, agentReason: held ? steerReason(deliveryVerdict, { canApprove: judge !== undefined }) : undefined, preview, sessionId: activeSessionId, sampled },
      ), dirs).catch(err => { console.warn("pi-warden: recordHold failed:", err); return -1; });
      const holdSettled = holdPromise.then(() => undefined);
      const holdLanded = () => { holdLogWrites.delete(holdSettled); };
      holdSettled.then(holdLanded, holdLanded);
      holdLogWrites.add(holdSettled);
      learningIds.set(item.id, holdPromise);
      pruneLearningIds();
      noteOutcomes(config, outcome ? [item] : []);
    };
    if (verdict.intentMismatch) {
      stats.offPlan++;
      noteGuards.add("action");
      noteKinds.push("intent-mismatch");
      notes.push(intentSteer(verdict));
    }
    if (verdict.offTaskSteer) {
      stats.offTask++;
      if (!verdict.offTaskTraceOnly) {
        noteGuards.add("action");
        noteKinds.push("off-task");
        notes.push(offTaskSteer(verdict));
      }
    }
    if (verdict.shouldProceedSteer) {
      noteGuards.add("action");
      noteKinds.push("should-proceed");
      notes.push(shouldProceedMessage(verdict));
    }
    const largeOutput = largeOutputNotice(verdict, largeOutputSteered);
    if (largeOutput) {
      noteGuards.add("action");
      noteKinds.push("large-output");
      notes.push(largeOutput);
    }
    if (verdict.slopSymptoms?.length && verdict.slopReasons) {
      stats.slop++;
      const symptoms = verdict.slopSymptoms;
      const where = verdict.summary.path ?? (allShellWrites.length ? allShellWrites.map(write => write.path).join(", ") : event.toolName);
      if (config.notices) liveUi(ctx)?.notify(`warden · slop · ${where}: ${verdict.slopReasons.join("; ")}`, "warning");
      contentNotes.push(proceeds => {
        if (!proceeds) return undefined;
        for (const symptom of symptoms) slopCounts[symptom]++;
        return { guard: "action", kind: "slop", text: slopSteer(where, symptoms, slopCounts) };
      });
    }
    for (const { check, shellWrite, findingsOnly } of rulesChecks) {
      const rules = await check;
      if (findingsOnly && (rules.source !== "code" || !rules.findings.length)) continue;
      // The trace names the shell form, and an append as an append: only the appended text was judged.
      const shellNote = shellWrite ? [`from bash: ${shellWrite.via} ${shellWrite.append ? "appended to (only the appended text is judged)" : "written to"} ${rules.path}`] : [];
      const rulesLine = shellWrite ? renderTemplate(config.widget.rules, { ...rulesTokens(rules), tool: `bash ${shellWrite.append ? "append" : "write"}` }) : formatRules(rules, config.widget.rules);
      if (rules.source !== "skipped") {
        stats.ruleChecks++;
        if (rules.error) noteError(ctx, rules.error, rules.errorCode);
        // Only a shown notice uses up the once-per-session flag.
        const capNotice = config.notices && liveUi(ctx) ? rulesGuard.capNotice(rules) : undefined;
        if (capNotice) liveUi(ctx)?.notify(capNotice, "warning");
        holds.recordRules({ source: rules.source === "code" ? "pattern" : rules.source, path: rules.path, findings: rules.findings.map(f => ({ name: f.name, violation: f.violation })), ...(rules.error ? { error: rules.error } : {}) });
        // A later judgment below the threshold clears an earlier finding of the same rule on this path: one trace line, no steer.
        if (rules.source === "typesafe" || rules.source === "code") {
          for (const observation of rulesLog?.record(rules, config.rules.threshold, Date.now(), config.rules.softThreshold) ?? []) {
            if (observation.cleared) record(ctx, config, "rules", `rules: ${observation.name} now clear on ${rules.path}`, [`clear: a later ${rules.tool} on this path scored ${observation.violation.toFixed(2)}, below the ${config.rules.threshold} threshold`]);
          }
        }
        if (rules.findings.length) {
          stats.ruleViolations++;
          if (config.notices) liveUi(ctx)?.notify(`warden · rules · ${rules.path}: ${rules.findings.map(finding => `${finding.name} (${finding.violation.toFixed(2)})`).join("; ")}${rules.s1?.locus ? `. ${rules.s1.locus}.` : ""}`, "warning");
        }
        contentNotes.push(proceeds => {
          const hasRules = rules.findings.length > 0 || (rules.softFindings?.length ?? 0) > 0;
          const told = proceeds && hasRules ? rulesSteer(rules, rulesGuard.count(rules)) : undefined;
          const details = [...shellNote, ...rulesDetails(rules, told), ...wardenS1NoteLines(rules.s1)];
          if (!proceeds && rules.findings.length) details.push("notice held with the write: the write was held");
          record(ctx, config, "rules", rulesLine, details);
          return told ? { guard: "rules", kind: "rules", text: told } : undefined;
        });
      } else {
        record(ctx, config, "rules", rulesLine, [...shellNote, `${rules.tool} ${rules.path}: ${rules.skippedReason}`]);
      }
    }
    if (config.rules.enabled && shellSkips.length) {
      const paths = shellSkips.flatMap(skip => (skip.path ? [skip.path] : []));
      record(ctx, config, "rules", renderTemplate(config.widget.rules, { guard: "rules", tool: "bash", path: paths.length ? paths.join(", ") : "file change", status: "skipped" }), shellSkips.map(skip => `shell write not judged${skip.path ? ` (${skip.path})` : ""}: ${skip.reason}`));
    }
    if (config.rules.enabled && fileWriteTargets.length > 0) {
      const checkedPaths = new Set<string>();
      for (const sub of fileWriteTargets) {
        const subRawPath = typeof sub.input.path === "string" ? sub.input.path : "";
        const rel = subRawPath ? projectPath(subRawPath, ctx.cwd) : undefined;
        if (!rel || checkedPaths.has(rel)) continue;
        checkedPaths.add(rel);
        const hits = rulesGuard.notesFor(rel, config.rules.sensitivePaths);
        if (!hits.length) continue;
        stats.pathNotes++;
        const told = pathNoteSteer(rel, hits);
        // A repeat of the same notice is held back once per session, so the trace waits for the combined notice's
        // result instead of claiming it was recorded twice.
        pathNoteTraces.push((delivered: boolean) => {
          record(ctx, config, "rules", renderTemplate(config.widget.rules, { tool: event.toolName, path: rel, violations: `sensitive path ${hits.map(hit => hit.glob).join(", ")}`, status: "note" }), [`${event.toolName} ${rel} matches ${hits.map(hit => hit.glob).join(", ")} in rules.sensitivePaths`, delivered ? `notice recorded: ${told}` : `notice recorded once already (a repeat): ${told}`]);
          if (delivered && config.notices) liveUi(ctx)?.notify(`warden · sensitive path · ${rel} (${hits.map(hit => hit.glob).join(", ")}); the agent was given the note`, "warning");
        });
        noteGuards.add("rules");
        noteKinds.push("sensitive-path");
        pathNotes.push(told);
      }
    }
    /** Sends the combined steer once the call's fate is known; `proceeds` is false when the call does not run.
     *  Model-actionable content/path notes queue for inline tool_result attachment; trace-only action diagnostics stay trace-only. */
    const deliverNotes = (proceeds: boolean) => {
      const inlineNotes: string[] = [];
      const inlineKinds: SteerKind[] = [];
      for (const contentNote of contentNotes) {
        const note = contentNote(proceeds);
        if (!note) continue;
        noteGuards.add(note.guard);
        noteKinds.push(note.kind);
        inlineKinds.push(note.kind);
        inlineNotes.push(note.text);
      }
      if (pathNotes.length) {
        inlineKinds.push("sensitive-path");
        inlineNotes.push(...pathNotes);
      }
      const allNotes = [...notes, ...inlineNotes];
      if (allNotes.length) {
        const delivered = steer(ctx, config, [...noteGuards], allNotes.join("\n\n"), { kind: "action-notes", line: actionFmt.line });
        const notePath = verdict.summary.path ?? allShellWrites[0]?.path;
        if (proceeds && delivered && inlineNotes.length > 0 && config.rules.inlineFeedback && trialArm !== "silent") {
          setBounded(pendingInlineNotes, event.toolCallId, {
            text: redact(inlineNotes.join("\n\n")),
            kinds: [...inlineKinds],
            subject: notePath ? { path: notePath } : {},
          });
        }
        for (const traceNote of pathNoteTraces) traceNote(delivered);
        pathNoteTraces.length = 0;
      }
    };
    const warnSteer = (reasons: readonly string[]) => {
      if (!reasons.length) return false;
      return steer(ctx, config, "action", `pi-warden: this ${event.toolName} call ran with a warning (${reasons.map(scoreFreeReason).join("; ")}).${locusOf(verdict)} Nobody sees this in a headless run, so it is on you: if the flagged risk is expected, continue; otherwise fix it or ask the user before building on it.`, { kind: "warn-headless" });
    };
    // Nobody can approve the hold without a UI, so a write to pi-warden's own config is blocked in every mode there.
    if (configNames.length && verdict.level !== "deny" && !liveUi(ctx)) {
      deliverNotes(false);
      stats.held++;
      actionGuard.hold(task);
      track(true);
      return { block: true, reason: `pi-warden held this ${event.toolName} call: it writes pi-warden's own config (${configNames.join(", ")}), which can switch a check off. Nothing was written. Do not retry it: ask the user to change that file.` };
    }
    if (verdict.level === "warn") {
      deliverNotes(true);
      stats.warned++;
      const warnUi = liveUi(ctx);
      if (warnUi && config.notices) warnUi.notify(`warden · ${event.toolName}: ${verdict.reasons.join("; ")}${locusOf(verdict) && `.${locusOf(verdict)}`}`, "warning");
      else if (!warnUi) {
        const otherReasons = deliveryReasons.filter(r => !r.startsWith("should-proceed "));
        warnSteer(otherReasons);
      }
      track(false);
      return undefined;
    }
    if (verdict.level === "deny") {
      deliverNotes(false);
      stats.held++;
      track(true, "declined", "deny");
      if (config.notices) liveUi(ctx)?.notify(`warden · blocked ${event.toolName}: ${verdict.reasons.join("; ")}`, "error");
      notifyDesktop(ctx, config, `Blocked ${event.toolName}: ${verdict.reasons.join("; ")}. A deny rule matched; the call never ran.`);
      return { block: true, reason: `pi-warden blocked this ${event.toolName} call (${agentReasons.join("; ")}). A deny rule matched; this command is not allowed to run. Ask the user if this is genuinely required.` };
    }
    if (verdict.level !== "confirm") { deliverNotes(true); track(false); return undefined; }

    const reasons = verdict.reasons.join("; ");
    const deliveredReasons = agentReasons.join("; ");
    // A user-defined confirm rule prompts the user in every mode, advise included: the operator wrote the rule to be
    // asked. Advise mode keeps Jev holds advisory; it does not soften a prompt the operator asked for by name.
    // The action defaults to dialog at parse time (the reason one writes such a rule); hold restores steer semantics.
    const dialogRule = verdict.patterns.some(hit => hit.action === "dialog");
    const dialogUi = liveUi(ctx);
    if (dialogRule && dialogUi) {
      notifyDesktop(ctx, config, `Waiting for you: allow this ${event.toolName} call? ${reasons}`);
      reportHerdrBlocked(ctx, true, `warden: allow this ${event.toolName} call?`);
      let allowed: boolean;
      try { allowed = await dialogUi.confirm(`warden: allow this ${event.toolName} call?`, confirmMessage(verdict), ctx.signal ? { signal: ctx.signal } : {}); }
      finally { reportHerdrBlocked(ctx, false); }
      deliverNotes(allowed);
      if (allowed) { track(true, "approved", "dialog"); return undefined; }
      stats.held++;
      track(true, "declined", "dialog");
      return { block: true, reason: `pi-warden: the user declined this ${event.toolName} call (${deliveredReasons}). Do not retry it unchanged; ask the user how to proceed.` };
    }
    if (mode === "advise") {
      deliverNotes(true);
      stats.warned++;
      const adviseUi = liveUi(ctx);
      if (adviseUi && config.notices) adviseUi.notify(`warden · ${event.toolName} (advise mode, not held): ${reasons}${locusOf(verdict) && `.${locusOf(verdict)}`}`, "warning");
      else if (!adviseUi) warnSteer(deliveryReasons);
      track(false);
      return undefined;
    }
    if (mode === "confirm") {
      const confirmUi = liveUi(ctx);
      // A session that ended while the call was judged has nobody to ask: the call proceeds unheld, as in steer mode.
      if (!confirmUi) { deliverNotes(true); track(false); return undefined; }
      notifyDesktop(ctx, config, `Waiting for you: allow this ${event.toolName} call? ${reasons}`);
      reportHerdrBlocked(ctx, true, `warden: allow this ${event.toolName} call?`);
      let allowed: boolean;
      try { allowed = await confirmUi.confirm(`warden: allow this ${event.toolName} call?`, confirmMessage(verdict), ctx.signal ? { signal: ctx.signal } : {}); }
      finally { reportHerdrBlocked(ctx, false); }
      deliverNotes(allowed);
      if (allowed) { track(true, "approved", "dialog"); return undefined; }
      stats.held++;
      track(true, "declined", "dialog");
      return { block: true, reason: `pi-warden: the user declined this ${event.toolName} call (${deliveredReasons}). Do not retry it unchanged; ask the user how to proceed.` };
    }
    deliverNotes(false);
    stats.held++;
    actionGuard.hold(task);
    track(true);
    if (config.notices) liveUi(ctx)?.notify(`warden · held ${event.toolName}: ${reasons}.${locusOf(verdict)} The agent was told why and asked to re-plan or ask you.`, "warning");
    notifyDesktop(ctx, config, `Held ${event.toolName}: ${reasons}. The agent will re-plan or ask you in chat.`);
    return { block: true, reason: told ?? steerReason(deliveryVerdict, { canApprove: judge !== undefined }) };
    })();
    // Record pre-execution hashes/scratch state only for calls allowed to run; blocked calls never fire tool_result.
    if (!callOutcome) {
      // Ensure `snapshotTree(ctx.cwd)` finishes hashing `startTree` before any fast mutating tool writes to disk.
      if (mutatesWorkingTree && turnSnapshot) await turnSnapshot;
      if (config.stuck.enabled && config.stuck.editRevert && isFileWriteTool(event.toolName)) {
        const rawPath = inputPathOf(rawInput);
        if (rawPath) {
          const preHash = hashFileForRevert(pathResolve(ctx.cwd, rawPath));
          if (preHash) setBounded(preEditHashes, event.toolCallId, preHash);
        }
      }
      const candidates = new Set<string>();
      const moved = new Set<string>();
      let hasBash = false;
      for (const sub of subcalls) {
        if (sub.tool !== "bash" && sub.tool !== "write") continue;
        if (sub.tool === "bash") hasBash = true;
        const rawSubInput = sub.rawCommand ? { command: sub.rawCommand } : sub.input;
        for (const path of scratchCandidates(sub.tool, rawSubInput, sub.execCwd ?? ctx.cwd)) candidates.add(path);
        if (sub.tool === "bash") {
          for (const path of movedInTargets(sub.tool, rawSubInput, sub.execCwd ?? ctx.cwd, sessionScratchPaths)) moved.add(path);
        }
      }
      if (hasBash || candidates.size > 0 || moved.size > 0) {
        setBounded(scratchPending, event.toolCallId, {
          started: Date.now(),
          candidates: [...candidates],
          moved: [...moved],
          hasBash,
        });
      }
    }
    return callOutcome;
  });

  pi.on("tool_result", async (event, ctx) => {
    const config = configFor(ctx);
    // Before any guard's early return: an edit to either config file is named whatever mode the session runs in.
    reportConfigChanges(ctx, config);
    if (!config.enabled) {
      s1Tracker.setPrewarmEnabled(false);
      return;
    }
    // High-confidence credential values are masked before any other rewrite, so neither the model nor a stored copy
    // sees them. Detection below still reads the original text, so the banner names what was masked. Masking is local
    // and sends nothing, so it runs with the security guard off; only the user's `security.maskOutput` stops it.
    const rawTexts = event.content.filter(part => part.type === "text").map(part => part.text ?? "");
    const maskOutput = config.security.maskOutput;
    const masking = maskOutput ? rawTexts.map((blockText) => maskSecrets(blockText, config.security.shareLinkParams)) : [];
    const maskedCount = masking.reduce((sum, block) => sum + block.masked, 0);
    let maskIndex = 0;
    const maskedContent = maskedCount ? event.content.map(part => part.type === "text" ? { ...part, text: masking[maskIndex++]!.text } : part) : event.content;
    const textBlocks = maskedContent.filter(part => part.type === "text");
    const text = textBlocks.map(part => part.text).join("\n");
    if (isLocalBackendMode(config.typesafeBackend)) {
      const called = commandOf(event.toolName, event.input as Record<string, unknown>)?.command ?? JSON.stringify(event.input);
      streamTurn({ role: "tool", tool: event.toolName, text: `${clip(called)}\n${event.isError ? "failed" : "returned"}:\n${clipTurn(text)}` });
    }
    const scratch = scratchPending.get(event.toolCallId);
    if (scratch) {
      scratchPending.delete(event.toolCallId);
      for (const path of scratch.moved) sessionMovedIn.add(path);
      if (scratch.candidates.length) {
        for (const [path, identity] of createdScratch("write", {}, text, scratch.started, scratch.candidates)) sessionScratch.set(path, identity);
      }
      if (scratch.hasBash) {
        for (const sub of guardedSubcallsOf(event.toolName, event.input as Record<string, unknown>, ctx.cwd, event.toolCallId)) {
          if (sub.tool !== "bash") continue;
          const rawSubInput = sub.rawCommand ? { command: sub.rawCommand } : sub.input;
          for (const [path, identity] of createdScratch("bash", rawSubInput, text, scratch.started, [])) sessionScratch.set(path, identity);
        }
      }
    }
    pruneScratch(sessionScratch);
    // Repeat detection uses the original result, so its request goes out together with the output check.
    const failed = resultFailed(event.isError, event.details, event.content);
    // ── Call waste ──
    // Every finished call enters the window; a note, when one fires, is attached to this result below. Nothing here
    // reads the call's fate, and the note never reaches a hold or the judge.
    const wasteNudge = waste.record({ tool: event.toolName, input: event.input as Record<string, unknown>, cwd: ctx.cwd, failed, result: text }, config.waste);
    // ── Conscience: track tool_result for the pending capability ──
    if (config.conscience.enabled && pendingCapability && !triggerConsumed) {
      if (pendingCapability.kind === "tool" && event.toolName === pendingCapability.id) {
        triggerConsumed = true;
        if (failed) {
          needsReassessment = true;
          record(ctx, config, "conscience", `tool_failed: ${event.toolName}`, ["trigger: tool_result", `capability: ${pendingCapability.id}`]);
        } else {
          record(ctx, config, "conscience", `tool_succeeded: ${event.toolName}`, ["trigger: tool_result", `capability: ${pendingCapability.id}`]);
        }
        pendingCapability = null;
      } else if (pendingCapability.kind === "skill" && isFileReadTool(event.toolName)) {
        triggerConsumed = true;
        if (failed) needsReassessment = true;
        record(ctx, config, "conscience", `read_observed: ${pendingCapability.id}`, ["trigger: tool_result", `failed: ${failed}`]);
        pendingCapability = null;
      }
    }
    let quickRepeat: QuickRepeat | undefined;
    const prevFileHash = preEditHashes.get(event.toolCallId);
    preEditHashes.delete(event.toolCallId);
    const stuckCheck = (() => {
      if (!config.stuck.enabled) return undefined;
      let fileHash: string | undefined;
      if (!failed && isFileWriteTool(event.toolName)) {
        const rawPath = inputPathOf(event.input as Record<string, unknown>);
        if (rawPath) fileHash = hashFileForRevert(pathResolve(ctx.cwd, rawPath));
      }
      attempts.push(makeAttempt(event.toolName, event.input, event.content, failed, { cwd: ctx.cwd, ...(fileHash ? { fileHash } : {}), ...(prevFileHash ? { prevFileHash } : {}) }));
      if (config.stuck.nudge && config.stuck.repeatSteer) quickRepeat = attempts.quickRepeat();
      if (!attempts.shouldJudge(config.stuck)) return undefined;
      stats.stuckChecks++;
      return evaluateStuck(attempts, latestUserPrompt(ctx), { config: config.stuck, judge: judgeFor(config), timeoutMs: judgeTimeoutMs(config), signal: ctx.signal });
    })();
    // A recall brings stored text back on purpose: it is not judged, compressed, or dropped again.
    const recallRead = ledger.storedPathIn(JSON.stringify(event.input)) !== undefined;
    // Duplicate detection is code only and opt-in (`context.duplicateNote`); `dedupeRuns` handles repeated spans separately.
    const key = config.context.enabled && config.context.duplicateNote && !recallRead && textBlocks.length === 1 && text.length >= config.context.duplicateMinChars ? outputKey(text) : undefined;
    const earlier = key ? ledger.duplicateOf(key) : undefined;
    // A multi-block result is judged per text block: each block earns its own retention and banner, and the merged
    // verdict feeds the session bookkeeping below. A block below both thresholds spends no request; its credential
    // scan still runs offline.
    const multiBlock = textBlocks.length > 1 && !earlier && !recallRead;
    const blockVerdicts: OutputVerdict[] = [];
    const localFastGate = Boolean(localModelFor(config)?.ready);
    const trustedLocalSource = localFastGate
      ? isTrustedLocalOutputSource(event.toolName, event.input as Record<string, unknown>, ctx.cwd, config.taint.allowHosts, config.action.ephemeralRoots)
      : false;
    const outputTimeoutMs = judgeTimeoutMs(config);
    let output: OutputVerdict;
    if (earlier || recallRead) {
      output = { secret: false, suspicious: false, retention: "all" };
    } else if (multiBlock) {
      for (const blockText of rawTexts) {
        if (ctx.signal?.aborted) break;
        blockVerdicts.push(await evaluateOutput(event.toolName, blockText, latestUserPrompt(ctx), {
          security: config.security, context: config.context, judge: judgeFor(config), timeoutMs: outputTimeoutMs,
          signal: ctx.signal, compressible: true, taskContext: recentTaskContext(ctx),
          localFastGate, trustedLocalSource,
        }, compressionLearner));
      }
      output = mergeOutput(blockVerdicts);
    } else {
      output = await evaluateOutput(event.toolName, rawTexts.join("\n"), latestUserPrompt(ctx), {
        security: config.security, context: config.context, judge: judgeFor(config), timeoutMs: outputTimeoutMs,
        signal: ctx.signal, compressible: true, taskContext: recentTaskContext(ctx),
        localFastGate, trustedLocalSource,
      }, compressionLearner);
    }
    if (ctx.signal?.aborted) return;
    if (output.error) noteError(ctx, output.error, output.errorCode);
    if (config.taint.enabled) {
      // Output masking replaces detected credentials before returning content to the model; only unmasked output
      // secrets (or direct secret-source reads like .env / ~/.ssh/*) should arm session secret taint.
      const outputMasked = maskOutput
        && (!output.secret || partitionSecrets(findSecrets(text), text, config.security.shareLinkParams).real.length === 0);
      const observation = taintMonitor.observeResult({
        tool: event.toolName,
        input: event.input as Record<string, unknown>,
        cwd: ctx.cwd,
        failed,
        outputText: text,
        outputSecret: output.secret,
        outputMasked,
        outputSuspicious: output.suspicious,
        allowHosts: config.taint.allowHosts,
        trustedMcpSourceServers: config.taint.trustedMcpSourceServers,
      });
      if (observation.injectionArmed) {
        record(ctx, config, "security", `taint · prompt injection armed (${event.toolName})`, [
          `source: ${observation.injectionSource ?? event.toolName}`,
          ...(observation.injectionPattern ? [`pattern: ${observation.injectionPattern}`] : []),
          "egress sinks will be held until the user explicitly confirms",
        ]);
      }
    }
    let content = maskedContent;
    // A credential-shaped value the agent has already been warned about this session is traced, not announced again.
    // Per value, not per set: masking one value or a changed subset must not re-announce the rest.
    const secretValues = output.secretIds ?? (output.secret && output.secretId !== undefined ? [output.secretId] : []);
    const unseenSecrets = secretValues.filter((id) => !secretsSeen.has(id));
    const secretRepeat = output.secret && secretValues.length > 0 && unseenSecrets.length === 0;
    // Per-block banners are computed before secretsSeen is updated, so a block whose values were all announced
    // earlier stays quiet while a block with a new value earns the banner.
    // With masking on, a new credential-shaped value that was not masked earns a trace line, not a banner.
    let unmaskedSecret = false;
    const blockNotices = multiBlock ? blockVerdicts.map((verdict, index) => {
      const values = verdict.secretIds ?? (verdict.secret && verdict.secretId !== undefined ? [verdict.secretId] : []);
      const repeat = verdict.secret && values.length > 0 && values.every(id => secretsSeen.has(id));
      if (maskOutput && verdict.secret && !repeat && !masking[index]?.masked) unmaskedSecret = true;
      return securityNotice(repeat ? { ...verdict, secret: false } : verdict, masking[index]?.masked, maskOutput);
    }) : [];
    if (maskOutput && !multiBlock && output.secret && !secretRepeat && maskedCount === 0) unmaskedSecret = true;
    if (unseenSecrets.length) for (const id of unseenSecrets) secretsSeen.add(id);
    const notice = multiBlock ? blockNotices.find(banner => banner !== undefined) : securityNotice(secretRepeat ? { ...output, secret: false } : output, maskedCount, maskOutput);
    if (unmaskedSecret) {
      record(ctx, config, "security", renderTemplate(config.widget.security, { tool: event.toolName, injection: output.injection?.toFixed(2), exfiltration: output.exfiltration?.toFixed(2), status: "possible credentials, none masked (traced)" }), [
        "credential-shaped values in this output were detected but none was masked; traced, not announced to the agent",
      ]);
    }
    // Fixture and documentation stand-ins (`devtok_`, `sk-synthetic-`, an alphabet run) earn one trace line and nothing else:
    // no banner in the result and no steer. Most credential steers in the benchmark were these values read from a test file.
    const unseenSynthetic = (output.syntheticIds ?? []).filter((id) => !secretsSeen.has(id));
    if (unseenSynthetic.length) {
      for (const id of unseenSynthetic) secretsSeen.add(id);
      record(ctx, config, "security", renderTemplate(config.widget.security, { tool: event.toolName, injection: output.injection?.toFixed(2), exfiltration: output.exfiltration?.toFixed(2), status: "credential-shaped stand-in (traced)" }), [
        `${unseenSynthetic.length} credential-shaped value${unseenSynthetic.length === 1 ? "" : "s"} in this output match a test fixture or a documented example; traced once, never announced`,
      ]);
    }
    if (secretRepeat && !output.suspicious) {
      record(ctx, config, "security", renderTemplate(config.widget.security, { tool: event.toolName, injection: output.injection?.toFixed(2), exfiltration: output.exfiltration?.toFixed(2), status: "possible credentials (seen before)" }), [
        `the same credential-shaped value${output.secretId ? ` (${output.secretId})` : ""} was already announced this session; no banner or steer this time`,
      ]);
    }
    const recallTool = await (searchTool ??= detectSearchTool(config.context.recallTool));
    let storedPath: string | undefined;
    if (earlier && key) {
      try {
        storedPath = earlier.path ?? await saveOutput(text);
        const replacement = `${duplicateNote(text, earlier.tool)}\n\n${recallInstruction(recallTool, storedPath)}`;
        const bytesSaved = Buffer.byteLength(text) - Buffer.byteLength(replacement);
        // The silent arm records the duplicate note and leaves the tool result whole.
        if (bytesSaved > 0 && !trialHolds("context-compression", "context", replacement)) {
          content = content.map(part => part.type === "text" ? { ...part, text: replacement } : part);
          ledger.duplicate(bytesSaved);
          ledger.remember(key, earlier.tool, storedPath);
          savingEntry = record(ctx, config, "context", renderTemplate(config.widget.context, { tool: event.toolName, retention: "duplicate", bytesSaved: String(bytesSaved) }), [
            `identical to an earlier ${earlier.tool} result; saved ${bytesSaved} bytes; full output: ${storedPath}`,
            formatLedger(ledger.snapshot()),
          ]);
        }
      } catch {
        noteError(ctx, "Could not store full output; keeping it unchanged.", undefined);
      }
    }
    if (config.context.enabled && !earlier && !recallRead && textBlocks.length === 1 && text.length >= config.context.tailMinChars) ledger.candidate();
    // Captured before the loop so the notice block below knows whether each block already carries its banner.
    const bannersPlacedWithBlocks = multiBlock && !ctx.signal?.aborted;
    if (bannersPlacedWithBlocks) {
      // Retention and banners per block; block order and non-text parts are never touched.
      content = [...content];
      let textIndex = 0;
      for (let index = 0; index < content.length; index++) {
        const part = content[index]!;
        if (part.type !== "text") continue;
        const verdict = blockVerdicts[textIndex];
        const blockNotice = blockNotices[textIndex];
        const blockText = part.text ?? "";
        textIndex++;
        if (!verdict) continue;
        let replacement: string | undefined;
        let compressed = false;
        const excerpt = compressOutput(blockText, verdict.retention, verdict.format);
        if (excerpt) {
          try {
            const path = await saveOutput(blockText);
            const body = `${blockNotice ? `${blockNotice}\n\n` : ""}${excerpt}\n\n${recallInstruction(recallTool, path)}`;
            const bytesSaved = Buffer.byteLength(blockText) - Buffer.byteLength(body);
            if (bytesSaved > 0) {
              replacement = body;
              compressed = true;
              ledger.record(path, bytesSaved, { tool: event.toolName, bytes: Buffer.byteLength(blockText), kind: isGenericExcerpt(excerpt) ? "excerpt" : "parser" });
              storedPath = path;
              compressionLearner.record(event.toolName, verdict.retention, verdict.format, false);
              savingEntry = record(ctx, config, "context", renderTemplate(config.widget.context, { tool: event.toolName, retention: verdict.retention, bytesSaved: String(bytesSaved) }), [
                `text block ${textIndex} of ${blockVerdicts.length}: retention ${verdict.retention}; confidence ${verdict.confidence?.toFixed(2)}; format ${verdict.format ?? "generic"}${verdict.formatConfidence === undefined ? "" : ` (${verdict.formatConfidence.toFixed(2)})`}; saved ${bytesSaved} bytes; full output: ${path}`,
                formatLedger(ledger.snapshot()),
              ]);
            }
          } catch {
            noteError(ctx, "Could not store full output; keeping the block unchanged.", undefined);
          }
        }
        if (!compressed && verdict.confidence !== undefined) recordKeptWhole(config, event.toolName, verdict, `text block ${textIndex} of ${blockVerdicts.length}: `);
        // The silent arm records the compressed block and leaves the original, with its security banner, in place.
        if (compressed && replacement && trialHolds("context-compression", "context", replacement)) replacement = undefined;
        if (!replacement && blockNotice) replacement = `${blockNotice}\n\n${blockText}\n\n${blockNotice}`;
        if (replacement) content[index] = { ...part, text: replacement };
      }
    } else {
      const excerpt = earlier ? undefined : compressOutput(text, output.retention, output.format);
      const generic = excerpt !== undefined && isGenericExcerpt(excerpt);
      let compressed = false;
      // Only the generic excerpt is filtered; parser excerpts, `all`, duplicates, and repeats never reach this.
      const filtered = excerpt && generic && config.context.filter.enabled && !ctx.signal?.aborted ? await runFilter(ctx, config, event.toolName, event.input as Record<string, unknown>, text, excerpt) : undefined;
      if (excerpt && !ctx.signal?.aborted) {
        try {
          const path = await saveOutput(text);
          const replacement = `${filtered?.ok ? filtered.text : excerpt}\n\n${recallInstruction(recallTool, path)}`;
          const bytesSaved = Buffer.byteLength(text) - Buffer.byteLength(replacement) - (notice ? Buffer.byteLength(notice) * 2 + 4 : 0);
          if (bytesSaved > 0) {
            // The silent arm records the excerpt and leaves the tool result whole; the security banner is placed below.
            if (!trialHolds("context-compression", "context", replacement)) content = content.map(part => part.type === "text" ? { ...part, text: replacement } : part);
            compressed = true;
            ledger.record(path, bytesSaved, { tool: event.toolName, bytes: Buffer.byteLength(text), kind: filtered?.ok ? "filtered" : generic ? "excerpt" : "parser", ...(filtered?.ok ? { keptChars: filtered.keptChars } : {}) });
            storedPath = path;
            compressionLearner.record(event.toolName, output.retention, output.format, false);
            savingEntry = record(ctx, config, "context", renderTemplate(config.widget.context, { tool: event.toolName, retention: filtered?.ok ? "filtered" : output.retention, bytesSaved: String(bytesSaved) }), [
              `retention: ${output.retention}; confidence ${output.confidence?.toFixed(2)}; format ${output.format ?? "generic"}${output.formatConfidence === undefined ? "" : ` (${output.formatConfidence.toFixed(2)})`}; ${output.model}; ${output.elapsedMs} ms`,
              ...(filtered ? [filtered.ok
                ? `context filter: kept ${filtered.kept} of ${filtered.chunks} chunks, ${filtered.keptChars} of ${text.length} characters; ${filtered.requests} request${filtered.requests === 1 ? "" : "s"}; ${filtered.elapsedMs} ms`
                : `context filter fell back to the excerpt: ${filtered.reason}; ${filtered.chunks} chunks; ${filtered.requests} request${filtered.requests === 1 ? "" : "s"}; ${filtered.elapsedMs} ms`] : []),
              `saved ${bytesSaved} bytes; full output: ${path}`,
              formatLedger(ledger.snapshot()),
            ]);
          }
        } catch {
          noteError(ctx, "Could not store full output; keeping it unchanged.", undefined);
        }
      }
      if (!compressed && !ctx.signal?.aborted && output.confidence !== undefined) recordKeptWhole(config, event.toolName, output);
    }
    // A recall brings the stored text back on purpose, and a duplicate note has nothing left to cut. A result the
    // provider saved to a file never reached the model, so a read of that file is never a repeat.
    if (config.context.enabled && config.context.dedupeRuns && !earlier && !recallRead && !savedResultIn(JSON.stringify(event.input), ctx.model?.provider) && !ctx.signal?.aborted) {
      syncSeen(ctx);
      const deduped = await dedupeContent(ctx, config, content, event.toolName);
      if (deduped && !trialHolds("context-compression", "context", `repeated runs collapsed in a ${event.toolName} result`)) content = deduped;
    }
    if (key && !earlier) ledger.remember(key, event.toolName, storedPath);
    // The banner in the result already tells the agent, so the notice rides the result content alone and is not also
    // steered. A steer sent here would join the request that carries this result and cost no extra turn
    // (tests/steer-delivery.test.ts); it would only repeat the banner.
    if (notice && textBlocks.length) {
      if (!bannersPlacedWithBlocks) {
        let index = 0;
        content = content.map(part => {
          if (part.type !== "text") return part;
          index++;
          return { ...part, text: `${index === 1 ? `${notice}\n\n` : ""}${part.text}${index === textBlocks.length ? `\n\n${notice}` : ""}` };
        });
      }
      record(ctx, config, "security", renderTemplate(config.widget.security, {
        tool: event.toolName, injection: output.injection?.toFixed(2), exfiltration: output.exfiltration?.toFixed(2),
        status: [output.suspicious && "untrusted instructions", output.secret && "possible credentials"].filter(Boolean).join(", "),
      }), [
        `jev: injection ${output.injection?.toFixed(2) ?? "not judged"}; exfiltration ${output.exfiltration?.toFixed(2) ?? "not judged"}`,
        `output sample: ${redact(text).slice(0, 300)}`, `agent told by the banner in the tool result: ${notice}`,
      ]);
    }
    // Stuck-loop diff: when the verdict is stuck on a failed result and a previous failed output
    // for the same call is available, replace the tool result with a short diff note. Compute
    // bytesSaved against the current content (after duplicate detection and compression), so the
    // diff never grows the result.
    const verdict = await stuckCheck;
    if (verdict && verdict.stuck && failed && !verdict.successRepeat && !verdict.churn && text.length > 0) {
      const currentKey = attempts.attempts.at(-1)?.key;
      const prevEntry = currentKey ? fullOutputs.get(currentKey) : undefined;
      if (currentKey && prevEntry && prevEntry.text !== text) {
        // Differing outputs: save the current output and diff against the previous one.
        try {
          const saved = await saveOutput(text);
          const diffNote = stuckDiff(prevEntry.text, text, { diffLimit: config.stuck.diffLimit, tailLimit: config.stuck.tailLimit, fullPath: saved });
          const currentLen = Buffer.byteLength(content.map(part => part.type === "text" ? part.text : "").join("\n"));
          if (Buffer.byteLength(diffNote) < currentLen && !trialHolds("context-compression", "context", diffNote)) {
            content = [{ type: "text", text: diffNote }, ...content.filter(part => part.type !== "text")];
          }
          fullOutputs.set(currentKey, { text, path: saved });
        } catch {
          noteError(ctx, "Could not store full output for stuck diff; keeping it unchanged.", undefined);
          fullOutputs.set(currentKey, { text });
        }
      } else if (currentKey && prevEntry && prevEntry.text === text && prevEntry.path) {
        // Byte-identical outputs: one-line note reusing the existing saved path.
        const diffNote = stuckDiff(text, text, { diffLimit: config.stuck.diffLimit, tailLimit: config.stuck.tailLimit, fullPath: prevEntry.path });
        const currentLen = Buffer.byteLength(content.map(part => part.type === "text" ? part.text : "").join("\n"));
        if (Buffer.byteLength(diffNote) < currentLen && !trialHolds("context-compression", "context", diffNote)) {
          content = [{ type: "text", text: diffNote }, ...content.filter(part => part.type !== "text")];
        }
      } else if (currentKey) {
        // First failed output for this call, or no previous entry yet: store for future diffs.
        fullOutputs.set(currentKey, { text });
      }
    } else if (failed && text.length > 0) {
      // Not stuck (or no verdict yet): store the output so a future repeat can diff against it.
      const currentKey = attempts.attempts.at(-1)?.key;
      if (currentKey) fullOutputs.set(currentKey, { text });
    }
    let inlinePatch: { content: typeof content } | undefined = content === event.content ? undefined : { content };
    /** Appends a compact inline warden note onto the last text block without creating a custom message or extra turn. */
    const appendInline = (current: { content: typeof content } | undefined, noteText: string): { patch: { content: typeof content } | undefined; attached: boolean } => {
      const base = current?.content ?? event.content;
      const lastText = base.reduce((last, part, index) => part.type === "text" ? index : last, -1);
      if (lastText < 0) return { patch: current, attached: false };
      return {
        patch: {
          content: base.map((part, index) => (part.type === "text" && index === lastText ? { ...part, text: `${part.text}\n\n${noteText}` } : part)),
        },
        attached: true,
      };
    };
    const queuedInline = pendingInlineNotes.get(event.toolCallId);
    if (queuedInline) {
      pendingInlineNotes.delete(event.toolCallId);
      if (config.rules.inlineFeedback && trialArm !== "silent") {
        const applied = appendInline(inlinePatch, queuedInline.text);
        inlinePatch = applied.patch;
        if (applied.attached) watchSteer(ctx, config, queuedInline.kinds, queuedInline.subject);
      }
    }
    /** The note rides the result the model is about to read; the call already ran, so this only adds text to it. */
    const withWaste = (current: { content: typeof content } | undefined): { content: typeof content } | undefined => {
      if (!wasteNudge) return current;
      if (trialHolds("waste", "waste", wasteNudge.text)) return current;
      const applied = appendInline(current, wasteNudge.text);
      if (!applied.attached) return current;
      // Redaction runs before the cut: a 200-character slice can leave half a credential the redactor no longer knows.
      const triggerCmd = commandOf(event.toolName, event.input as Record<string, unknown>)?.command;
      const triggerCommand = triggerCmd
        ? ` ${redact(triggerCmd).replace(/\s+/g, " ").slice(0, 200)}`
        : "";
      record(ctx, config, "waste", `warden · waste · ${wasteNudge.detector} · ${wasteNudge.subject} · agent told`, [
        `trigger: ${event.toolName}${triggerCommand}`,
        `detector: ${wasteNudge.detector}`,
        `subject: ${redact(wasteNudge.subject)}`,
        `nudge: ${wasteNudge.text}`,
        `rate limit: at most one ${wasteNudge.detector} note per ${config.waste.every} calls; no steer, no request`,
      ]);
      return applied.patch;
    };
    // Checks use the original result, not the excerpts or security banner.
    const printedUrl = localUrl(text);
    if (printedUrl !== undefined) lastLocalUrl = printedUrl;
    if (config.done.enabled) {
      const outcome = classifyToolResult(event.toolName, event.input, failed, text, ctx.cwd);
      const call = recordDoneOutcome(evidence, outcome, event.input, event.toolName);
      if (outcome === "check-pass") {
        attempts.notePassingCheck();
        if (call !== undefined) lastPassedCheck = { call, cwd: ctx.cwd };
      }
      // Each run that names a check runner but does not count gets one trace detail with the reason.
      const skip = checkSkipReason(event.toolName, event.input, failed, text, ctx.cwd);
      // Trace only: `record()` would put the line in the widget too, and the reasons name patterns, never commands.
      if (skip !== undefined) trace.push({ at: Date.now(), guard: "done", line: "warden · done · check not counted", details: [skip] });
    }
    if (config.done.enabled && config.done.uiProof && !failed) {
      const input = event.input as Record<string, unknown>;
      const written: string[] = [];
      for (const sub of guardedSubcallsOf(event.toolName, input, ctx.cwd, event.toolCallId)) {
        if ((sub.tool === "write" || sub.tool === "edit") && typeof sub.input.path === "string" && sub.input.path) {
          written.push(sub.input.path);
        } else if (sub.tool === "bash" && typeof sub.input.command === "string") {
          for (const write of shellWrites(sub.rawCommand ?? sub.input.command, { home: homedir() }).writes) {
            written.push(sub.execCwd && !write.path.startsWith("/") && !write.path.startsWith("~") ? pathResolve(sub.execCwd, write.path) : write.path);
          }
        }
      }
      recordUi(evidence, written.map(path => projectPath(path, ctx.cwd) ?? path), isVisualCheck(event.toolName, input, failed, config.done.visualTools, event.content), config.done.uiFiles);
    }
    // The cause-check reads what the run actually checked: each call's redacted command or path and a short output sample.
    if (config.cause.enabled) recordCauseActivity(activity, event.toolName, event.input as Record<string, unknown>, text);
    // A stuck verdict on the same call carries its own steer; the quick one would say the same thing twice.
    if (quickRepeat && !verdict?.stuck) {
      const nudge = quickRepeatNudge(quickRepeat);
      const sent = steer(ctx, config, "repeat", nudge);
      if (sent && config.stuck.inlineFeedback && trialArm !== "silent") {
        const applied = appendInline(inlinePatch, redact(nudge));
        inlinePatch = applied.patch;
        if (applied.attached) watchSteer(ctx, config, ["repeat"], { call: { name: event.toolName, input: event.input as Record<string, unknown> } });
      }
      record(ctx, config, "stuck", `warden · stuck · repeat · ${quickRepeat.attempt.tool} · ${quickRepeat.attempt.failed ? "same failure" : "same output"} · ${sent ? "notice recorded" : "recorded only"}`, [
        `call: ${quickRepeat.attempt.call}`, `previous identical call: ${quickRepeat.callsAgo} calls ago, nothing changed between`, `notice: ${sent ? nudge : "none (a repeat of a recent notice, or the silent trial arm)"}`,
      ]);
      if (sent && config.notices) liveUi(ctx)?.notify(`warden \u00b7 repeat: ${quickRepeat.attempt.failed ? "same call failed the same way" : "same output re-read"}`, "warning");
    }
    if (!verdict) return withWaste(inlinePatch);
    if (verdict.error) noteError(ctx, verdict.error, verdict.errorCode);
    if (verdict.source === "repeat" && !verdict.stuck) return withWaste(inlinePatch);
    const nudge = verdict.stuck && config.stuck.nudge ? stuckNudge(verdict) : undefined;
    const stuckLine = formatStuck(verdict, config.widget.stuck);
    const stuckDetail = [...stuckDetails(verdict, attempts.attempts, nudge), ...wardenS1NoteLines(verdict.s1)];
    if (!verdict.stuck) { record(ctx, config, "stuck", stuckLine, stuckDetail); return withWaste(inlinePatch); }
    stats.stuck++;
    if (config.notices) liveUi(ctx)?.notify(`warden \u00b7 stuck: ${verdict.reasons.join("; ")}${verdict.s1?.locus ? `. ${verdict.s1.locus}.` : ""}`, "warning");
    if (nudge && steer(ctx, config, "stuck", nudge, { line: stuckLine, details: stuckDetail }) && config.stuck.inlineFeedback && trialArm !== "silent") {
      const applied = appendInline(inlinePatch, redact(nudge));
      inlinePatch = applied.patch;
      if (applied.attached) watchSteer(ctx, config, ["stuck"], { call: { name: event.toolName, input: event.input as Record<string, unknown> } });
    }
    return withWaste(inlinePatch);
  });

  // Cache-aware epoch masking: transforms in-memory model context at discrete epoch boundaries without mutating session entries on disk.
  pi.on("context", async (event, ctx) => {
    const config = configFor(ctx);
    if (!config.enabled || !config.context.enabled || !config.context.mask.enabled) return undefined;
    // A stateful provider keeps its own conversation state: masking its history would break the prefix it keeps.
    const provider = ctx.model?.provider;
    if (provider && config.providers.stateful.includes(provider)) return undefined;
    if (!Array.isArray(event.messages) || event.messages.length === 0) return undefined;
    const result = epochMasker.apply(event.messages, {
      config: config.context.mask,
      cwd: ctx.cwd,
      silentTrial: summary => trialHolds("context-compression", "context", summary),
    });
    if (result.swept) {
      const { items, images, reads, checks, newBytesSaved, totalTurns, totalFrozen } = result.stats;
      ledger.maskSweep({ items, images, reads, checks, bytesSaved: newBytesSaved });
      const parts: string[] = [];
      if (images > 0) parts.push(`${images} image${images === 1 ? "" : "s"}`);
      if (reads > 0) parts.push(`${reads} read${reads === 1 ? "" : "s"}`);
      if (checks > 0) parts.push(`${checks} check${checks === 1 ? "" : "s"}`);
      const detail = parts.length ? `${items} masked (${parts.join(", ")})` : `${items} masked`;
      savingEntry = record(
        ctx,
        config,
        "context",
        renderTemplate(config.widget.context, { tool: "epoch-mask", retention: `${detail}, saved ${newBytesSaved} bytes` }),
        [
          `epoch mask sweep at turn ${totalTurns}: ${detail}, ${(newBytesSaved / 1024).toFixed(1)} KB reclaimed (${totalFrozen} frozen in prefix)`,
          formatLedger(ledger.snapshot()),
        ],
      );
    }
    return result.changed ? { messages: result.messages } : undefined;
  });

  // Opt-in: a relayed report that pastes earlier turns again keeps only its new part. Pi persists the replaced message.
  pi.on("message_end", async (event, ctx) => {
    const config = configFor(ctx);
    const message = event.message;
    if (message.role === "assistant") settleSteers(config, steerWatch.assistant(assistantView(message.content)));
    if (!config.enabled || !config.context.enabled || !config.context.dedupeRuns || !config.context.dedupeMessages) return;
    if (message.role !== "user" && message.role !== "custom") return;
    syncSeen(ctx);
    const source = message.role === "custom" ? `${message.customType} message` : "user message";
    if (typeof message.content === "string") {
      const text = await dedupeText(ctx, config, message.content, source);
      if (text === undefined || trialHolds("context-compression", "context", text)) return undefined;
      return { message: { ...message, content: text } };
    }
    const content = await dedupeContent(ctx, config, message.content, source);
    return content && !trialHolds("context-compression", "context", `repeated runs collapsed in a ${source}`) ? { message: { ...message, content } } : undefined;
  });

  // The agent has caught up and Pi will not continue on its own: the one moment a wake costs the user nothing.
  pi.on("agent_settled", async (_event, ctx) => {
    await checkSubagentReports(ctx, configFor(ctx));
    // ── Conscience: finalize trace status ──
    const config = configFor(ctx);
    if (config.enabled && config.conscience.enabled && selectedCapability) {
      const status = triggerConsumed ? "consumed" : reminderSent ? "reminded" : "unresolved";
      record(ctx, config, "conscience", `settled: ${status} (${selectedCapability.kind}:${selectedCapability.id})`, ["trigger: agent_settled", `assessments: ${assessmentsThisPrompt}`, `nudges: ${nudgesThisPrompt}`, `instructions: ${instructionState}`]);
    }
  });

  // Compaction evidence appendix: after compaction succeeds, send the evidence warden holds as one
  // custom message so the agent can prefer saved paths over re-running commands. This is not a steer
  // and does not spend a steer unit; it is one message per compaction, the same path steers use.
  /** The session's evidence as the compaction appendix and `warden_recall` both read it. */
  const evidenceSnapshot = (ctx: ExtensionContext, openLoopsText?: string) => buildCompactSnapshot({
    savedOutputs: ledger.storedOutputs(),
    checks: evidence.checks.map((check, index) => ({ command: check.call, passed: check.passed, runIndex: 1, indexInRun: index })),
    holds: holds.records().filter(r => r.held).map(r => ({ tool: r.tool, preview: r.callExcerpt ?? "", outcome: r.outcome })),
    attempts: attempts.attempts,
    evidence,
    activeTask: latestUserPrompt(ctx),
    runs: 1,
    ...(openLoopsText ? { openLoops: openLoopsText } : {}),
  });

  pi.on("session_compact", async (_event, ctx) => {
    const config = configFor(ctx);
    if (!config.enabled || !config.context.compactAppendix) return;
    try {
      const file = loopsFile(ctx);
      // An unreadable loops file costs the appendix its loops section, not the evidence.
      const loopsText = file ? await readLoops(file).then(store => formatOpenLoops(openLoops(store)), (error: unknown) => {
        record(ctx, config, "action", "loops read error", [`reading the loops file failed: ${error instanceof Error ? error.message : String(error)}`]);
        return undefined;
      }) : undefined;
      const snapshot = evidenceSnapshot(ctx, loopsText);
      const appendix = compactAppendix(snapshot);
      if (!appendix) return;
      // Context the next run must have, so it goes on the system prompt rather than into the conversation.
      if (!trialHolds("compact-evidence", "context", appendix)) {
        standingText.compact = appendix;
        record(ctx, config, "context", "warden · context · compaction evidence · instructions_supplied", ["trigger: session_compact", "delivery: appended to the next run's system prompt"]);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record(ctx, config, "action", "compact-appendix error", [`compactAppendix failed: ${message}`]);
    }
  });

  // Relevance compaction (opt-in): Jev picks what of the discarded span stays word for word, in place of Pi's summary.
  // Returning nothing lets Pi's own summary run, so every failure path returns nothing; it never cancels a compaction.
  pi.on("session_before_compact", async (event, ctx) => {
    const config = configFor(ctx);
    if (!config.enabled || !config.compaction.enabled) return undefined;
    compactions.runs++;
    const fallback = (reason: FallbackReason | "skipped" | "judgments off", details: string[], stats?: CompactionStats) => {
      compactions.fallbacks[reason] = (compactions.fallbacks[reason] ?? 0) + 1;
      if (stats) compactions.last = stats;
      record(ctx, config, "context", `warden · context · relevance compaction · Pi's summary ran (${reason})`, details);
      return undefined;
    };
    const provider = ctx.model?.provider;
    // A stateful provider's own summary is the one to keep; compaction.skipProviders stays the older list, unchanged.
    if (provider && (config.compaction.skipProviders.includes(provider) || config.providers.stateful.includes(provider))) {
      return fallback("skipped", [`provider ${provider} is declared stateful (compaction.skipProviders or providers.stateful)`]);
    }
    const judge = judgeFor(config);
    if (!judge) return fallback("judgments off", ["no Jev judge (consent, key, budget, or cooldown); Pi's summary runs"]);
    const preparation = event.preparation;
    try {
      const task = latestUserPrompt(ctx) ?? "";
      const result = await relevanceCompaction({
        messages: preparation.isSplitTurn ? [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages] : preparation.messagesToSummarize,
        previousSummary: preparation.previousSummary,
        fileOps: preparation.fileOps,
        task,
        spine: taskSpine(ctx.sessionManager.getBranch(), task),
        focus: event.customInstructions,
      }, {
        judge, config: config.compaction, signal: event.signal, savedPathFor: text => ledger.storedPathIn(text),
        // The client carries the global per-request timeout; compaction.timeoutMs bounds the whole compaction on top of it.
        requestTimeoutMs: judgeTimeoutMs(config),
        // Read from the shared client, so requests every guard started count against the reserve.
        requestsLeft: () => (judge.getSpend().caps.maxRequests ?? config.maxRequests) - judge.getUsage().requestsStarted,
      });
      const stats = result.stats;
      const counts = `${stats.candidates} scored units, ${stats.requests} request${stats.requests === 1 ? "" : "s"}, ${stats.inputTokens} input tokens, ${stats.elapsedMs} ms`;
      if (!result.ok) {
        // A budget stop never turns judgments off: the guards keep what is left of the budget.
        if (result.reason === "budget") liveUi(ctx)?.notify(`warden: relevance compaction stopped to spare the request budget (${result.detail ?? "budget reached"}); Pi's summary runs.`, "warning");
        else if (result.reason === "judge error") noteError(ctx, `Relevance compaction failed (${result.detail ?? "TypeSafe error"}); Pi's summary runs.`, undefined);
        return fallback(result.reason, [`${counts}; ${result.reason}${result.detail ? `: ${result.detail}` : ""}`], stats);
      }
      // Pi checks the signal only after the hook returns; an aborted compaction is not replaced.
      if (event.signal.aborted) return fallback("aborted", [counts], stats);
      // The silent arm records what the compaction would have kept and lets Pi's own summary run.
      if (trialHolds("context-compression", "context", `relevance compaction kept ${stats.kept} of ${stats.candidates}`)) return undefined;
      compactions.replaced++;
      compactions.last = stats;
      record(ctx, config, "context", `warden · context · relevance compaction · kept ${stats.kept} of ${stats.candidates}`, [
        `${counts}; threshold ${stats.threshold}; summary ~${stats.summaryTokens} tokens (Pi counted ${preparation.tokensBefore} before)`,
      ]);
      return { compaction: { summary: result.summary, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore, details: { source: `${PACKAGE_NAME} relevance compaction`, kept: stats.kept, candidates: stats.candidates, ...result.files } } };
    } catch (error) {
      return fallback("judge error", [`relevance compaction failed: ${error instanceof Error ? error.message : String(error)}`]);
    }
  });

  // Block new user messages while /warden init, improve or /warden audit is running. Extension-originated input passes the
  // busy-guards: /warden init, improve, tune, audit, and index set their *Running flag and THEN send their prompt with
  // sendUserMessage, which fires this same `input` event — swallowing it made the command wait on an idle agent and
  // report the file (or report, or index) was never created. The guards exist to queue operator input, and only
  // messages a person sends ("interactive", "rpc") are that.
  pi.on("input", async (event, ctx) => {
    const operatorInput = event.source !== "extension";
    if (operatorInput && initRunning) {
      ctx.ui.notify("pi-warden is generating rules. Please wait...", "warning");
      return { action: "handled" };
    }
    if (operatorInput && auditRunning) {
      ctx.ui.notify("pi-warden is running an audit. Please wait...", "warning");
      return { action: "handled" };
    }
    if (operatorInput && indexRunning) {
      ctx.ui.notify("pi-warden is building the capability index. Please wait...", "warning");
      return { action: "handled" };
    }
    if (operatorInput && improveRunning) {
      ctx.ui.notify("pi-warden is running the improve pass. Please wait...", "warning");
      return { action: "handled" };
    }
    // Operator input invalidates in-flight conscience assessments and starts a fresh autonomous gate budget.
    if (operatorInput) autonomousGatedThisPrompt = false;
    // Count the input and remember who sent it: an operator's queued prompt advances the per-prompt state at
    // message_start, while an extension's injected prompt must not. The count is taken after the busy-guards above, so an
    // input warden swallows (it never reaches a message) does not linger as an unattributed prompt.
    pendingInputs = Math.min(pendingInputs + 1, MAX_PENDING_INPUTS);
    pendingInputOperator = operatorInput;
    conscienceGeneration++;
    settleSteers(configFor(ctx), steerWatch.user());
  });

  /**
   * One short reminder of the open loops when a run ends, for the next turn: it starts no turn of its own, and names the
   * same unchanged list only once.
   */
  const remindLoops = async (ctx: ExtensionContext, config: WardenConfig) => {
    const file = loopsFile(ctx);
    if (!file) return;
    try {
      const open = openLoops(await readLoops(file));
      const fingerprint = loopsFingerprint(open);
      if (!open.length || fingerprint === loopsReminded) return;
      const notice = `pi-warden: ${open.length} open loop${open.length === 1 ? "" : "s"} you promised in this session:\n${formatOpenLoops(open)}\nClose each with warden_loops done or drop once it is finished or no longer needed.`;
      if (steer(ctx, config, "loops", notice)) {
        loopsReminded = fingerprint;
        standingText.loops = notice;
        watchSteer(ctx, config, ["loops"], {}, true);
      }
    } catch (error) {
      record(ctx, config, "action", "loops reminder error", [`reading the loops file failed: ${error instanceof Error ? error.message : String(error)}`]);
    }
  };

  pi.on("agent_end", async (event, ctx) => {
    if (injectedRun) { injectedRun.release("end"); injectedRun = undefined; }
    const config = configFor(ctx);
    reportConfigChanges(ctx, config);
    // The run is over, so a notice that no turn delivered is dropped rather than held open.
    if (!config.enabled) {
      s1Tracker.setPrewarmEnabled(false);
      return;
    }
    // A steer hold whose reply has arrived (or any headless hold at run end), on a run that neither released nor replaced it, went nowhere.
    noteOutcomes(config, holds.runEnded(Date.now(), { headless: !liveUi(ctx) }));
    const autonomousParts: string[] = [];
    const autonomousKinds: SteerKind[] = [];
    const queueAutonomousGate = () => {
      if (!liveUi(ctx) && !autonomousGatedThisPrompt && autonomousParts.length > 0) {
        pendingAutonomousGate = { text: autonomousParts.join("\n\n"), kinds: [...autonomousKinds] };
      }
    };
    // Arming state survives across runs within a session (the Scenario B case: edit in one turn,
    // reconcile in the next). It is cleared on session_start and bounded by the rule's `for` window.
    // No guarded call carried the regret question this run (the agent only replied): the offline heuristic reads the prompt.
    if (regretCandidates.length) settleRegret(config, { regretted: textRegrets(latestUserPrompt(ctx)), via: "text" });
    await remindLoops(ctx, config);
    const finalMessage = finalAssistantText(event.messages);
    // Restatement is measured in code, before any judging: the run that collects five accounting replies restating the
    // same completion status is the noise the user sees, and it is invisible to every per-reply and per-call guard.
    if (finalMessage) {
      const share = finals.share(finalMessage);
      finals.record(finalMessage);
      const sentences = substantiveSentences(finalMessage).length;
      if (share >= RESTATE_SHARE && sentences >= RESTATE_MIN_SENTENCES) {
        stats.restatements++;
        const line = `warden · prose · restated ${Math.round(share * 100)}% of ${sentences} sentences · recorded only`;
        record(ctx, config, "prose", line, [
          `${Math.round(share * 100)}% of this reply's substantive sentences were already sent in an earlier reply of this run`,
          "no steer: a nudge cannot retract the reply and would cost the turn it warns against",
        ]);
        if (config.notices) liveUi(ctx)?.notify(`warden · prose: the final reply restates ${Math.round(share * 100)}% of what was already said this run (recorded, not steered)`, "warning");
      }
    }
    const judge = judgeFor(config);
    // ── Conscience: one reminder at agent_end if capability is still unresolved ──
    // A run that ended with a final text reply has answered: a reminder then starts a new turn to revisit a finished answer.
    if (config.conscience.enabled && selectedCapability && !finalMessage && !reminderSent && !triggerConsumed &&
        assessmentsThisPrompt < config.conscience.maxAssessments &&
        nudgesThisPrompt < config.conscience.maxNudges && judge) {
      const myGeneration = conscienceGeneration;
      let toolInfos: Array<{ name: string; description: string }> = [];
      try { toolInfos = pi.getAllTools().map((t: { name: string; description: string }) => ({ name: t.name, description: t.description })); } catch { toolInfos = []; }
      const prompt = latestUserPrompt(ctx);
      const redactedPrompt = redact(prompt ?? "").slice(0, 2000);
      const spine = taskSpine(typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [], prompt ?? undefined);
      const activeSkills = cachedSkills.map(s => s.name);
      let judgeModel = "";
      const judgeAdapter = judge ? { limits: judge.limits, evaluate: async (req: { state: unknown; questions: import("pi-typesafe").Questions }) => { const r = await judge.evaluate(req as Parameters<typeof judge.evaluate>[0]); judgeModel = r.model; return { answers: r.answers as Record<string, unknown> }; } } : undefined;
      try {
        const result = await assess(redactedPrompt, "", cachedSkills as unknown as import("@earendil-works/pi-coding-agent").Skill[], toolInfos, activeSkills, [], { judge: judgeAdapter, config: config.conscience, sharedTimeoutMs: config.timeoutMs, now: () => Date.now(), globalIndex: globalIndexFile, projectIndex: projectIndexFile }, spine);
        if (conscienceGeneration !== myGeneration) return;
        assessmentsThisPrompt++;
        // Same activation gate as the first recommendation: selectedCapability is set before that gate, so without this a
        // capability held for no_policy would be delivered here.
        if (result.selected && result.selected.kind === selectedCapability.kind && result.selected.id === selectedCapability.id &&
            result.disposition !== "awaiting_user" && policyMatches(consciencePolicy, result.questionHash, judgeModel)) {
          reminderSent = true;
          nudgesThisPrompt++;
          const msg = `Reminder: ${recommendationText(result.selected, redactedPrompt, "consider")}`;
          // Trace/status-only notice (steer() does not deliver to the model), so do not watch as an agent-visible steer.
          steer(ctx, config, "conscience", msg);
        }
        // The reminder re-check writes no entry of its own, so its failure needs no detail line; the owner still hears it.
        else if (result.skipReason === "error" && result.errorCategory) noteConscienceFailure(result.errorCategory);
      } catch (err) { noteConscienceFailure(classifyJudgeError(err)); }
    }
    // ── Turn rules: one end-of-run judgment against the whole diff, and the files no per-edit check saw ──
    // One notice for the findings; the verdicts land in the rules log like the rest.
    const quietNow = quiet.active(sessionIdFor(ctx));
    if (config.rules.enabled && !quietNow && turnSnapshot) {
      // The run end waits for the snapshot the run start began; a run that ended first has been waiting since.
      const snapshot = await turnSnapshot;
      turnSnapshot = undefined;
      const set = rulesGuard.store.load(ctx.cwd, config.rules);
      if (!snapshot.tree) {
        if (set && turnRulesFor(set).length) record(ctx, config, "rules", `warden · rules · turn rules skipped this run: ${snapshot.reason}`, ["trigger: agent_end", "no working-tree snapshot: the end-of-run pass will not run this turn rules check"]);
      } else {
        const turnRun = await evaluateTurnRun({
          cwd: ctx.cwd,
          config: config.rules,
          set,
          judge,
          timeoutMs: judgeTimeoutMs(config),
          signal: ctx.signal,
          task: latestUserPrompt(ctx),
          startTree: snapshot.tree,
          start: { head: snapshot.head, startedAt: snapshot.startedAt },
          alreadyJudged: turnJudged,
          evaluateTarget: (target, tool, shownPath, opts) => rulesGuard.evaluateTarget(target, tool, shownPath, opts),
        });
        if (turnRun.skipped) {
          // Trace only: `record()` would overwrite an actionable live status line (e.g. `WARN action`) with a diagnostic skip.
          trace.push({ at: Date.now(), guard: "rules", line: `warden · rules · end-of-run pass skipped: ${turnRun.skipped}`, details: ["trigger: agent_end"] });
        }
        // The git-brought filter failed or was cut at its probe limit: one line says so, even when no verdict follows.
        if (turnRun.notes.length) record(ctx, config, "rules", `warden · rules · ${turnRun.notes[0]}`, ["trigger: agent_end", ...turnRun.notes]);
        // One trace line names the files the per-run cap left unjudged, like the skips of one command's shell writes.
        if (turnRun.skips.length) {
          const paths = turnRun.skips.flatMap(skip => (skip.path ? [skip.path] : []));
          record(ctx, config, "rules", renderTemplate(config.widget.rules, { guard: "rules", tool: "unseen change", path: paths.length ? paths.join(", ") : "file change", status: "skipped" }), turnRun.skips.map(skip => `unseen change not judged${skip.path ? ` (${skip.path})` : ""}: ${skip.reason}`));
        }
        let counts: ReadonlyMap<string, number> = new Map();
        for (const verdict of turnRun.verdicts) counts = rulesGuard.count(verdict);
        const hasFindings = turnRun.verdicts.some(verdict => verdict.findings.length > 0);
        const told = hasFindings ? turnSteer(turnRun.verdicts, counts, { deferredPaths: turnDeferredPaths }) : undefined;
        const delivered = told ? steer(ctx, config, "rules", told) : false;
        if (!liveUi(ctx) && !autonomousGatedThisPrompt && config.rules.autonomousGate && delivered && told) {
          autonomousParts.push(redact(told));
          autonomousKinds.push("rules");
        }
        for (const verdict of turnRun.verdicts) {
          const toolLabel = verdict.tool === "turn" ? "turn" : turnDeferredPaths.has(verdict.path) ? "diff" : "unseen change";
          const shown = renderTemplate(config.widget.rules, { ...rulesTokens(verdict), tool: toolLabel, path: verdict.tool === "turn" ? "the run's diff" : verdict.path });
          const cuts = verdict.tool === "turn" && turnRun.cuts.length ? [`diff caps cut: ${turnRun.cuts.join("; ")}`] : [];
          if (verdict.source !== "skipped") {
            stats.ruleChecks++;
            if (verdict.error) noteError(ctx, verdict.error, verdict.errorCode);
            if (verdict.source === "typesafe" || verdict.source === "code") {
              for (const observation of rulesLog?.record(verdict, config.rules.threshold, Date.now(), config.rules.softThreshold) ?? []) {
                if (observation.cleared) record(ctx, config, "rules", `rules: ${observation.name} now clear on ${verdict.path}`, [`clear: a later judgment on this path scored ${observation.violation.toFixed(2)}, below the ${config.rules.threshold} threshold`]);
              }
            }
            if (verdict.findings.length) {
              stats.ruleViolations++;
              if (config.notices) liveUi(ctx)?.notify(`warden · rules · ${verdict.tool === "turn" ? "this run's changes" : verdict.path}: ${verdict.findings.map(finding => `${finding.name} (${finding.violation.toFixed(2)})`).join("; ")}${verdict.s1?.locus ? `. ${verdict.s1.locus}.` : ""}`, "warning");
            }
            const notice = told && delivered ? `notice recorded: ${told}` : told ? `notice recorded once already (a repeat): ${told}` : undefined;
            record(ctx, config, "rules", shown, [...cuts, ...rulesDetails(verdict, notice), ...wardenS1NoteLines(verdict.s1)]);
          } else {
            record(ctx, config, "rules", shown, [`${verdict.tool} ${verdict.path}: ${verdict.skippedReason}`]);
          }
        }
      }
    }
    queueAutonomousGate();
    if (!finalMessage || !judge) return;
    // Pi shows the agent as working until this hook returns, so the two independent checks share one round trip.
    const task = latestUserPrompt(ctx);
    // The text guards are quiet too while this session's quiet window is live: the file is being rewritten, not defended.
    const endTimeoutMs = judgeTimeoutMs(config);
    const proseCheck = !quietNow && config.slop.enabled && config.slop.prose.enabled && finalMessage.length >= config.slop.prose.minChars
      ? evaluateProse(task, finalMessage, { config: config.slop.prose, judge, timeoutMs: endTimeoutMs, signal: ctx.signal })
      : undefined;
    const doneCheck = !quietNow && config.done.enabled && needsDoneCheck(evidence)
      ? evaluateDone(task, finalMessage, evidence, { config: config.done, judge, timeoutMs: endTimeoutMs, signal: ctx.signal })
      : undefined;
    if (proseCheck) {
      stats.proseChecks++;
      const verdict = await proseCheck;
      if (verdict.error) noteError(ctx, verdict.error, verdict.errorCode);
      else prose.record(verdict.flagged);
      const due = verdict.error ? [] : prose.due(config.slop.prose.trend);
      const nudge = due.length ? proseNudge(due, config.slop.prose.audience, prose.counts) : undefined;
      if (nudge) { verdict.nudged = true; prose.markNudged(); stats.proseNudges++; }
      const proseLine = renderTemplate(config.widget.prose, proseTokens(verdict));
      const proseDetail = proseDetails(verdict, finalMessage, config.slop.prose.audience, nudge);
      if (nudge) {
        if (config.notices) liveUi(ctx)?.notify(`warden · prose: ${due.join(", ")} in ${config.slop.prose.trend} of the last 3 replies`, "warning");
        steer(ctx, config, "prose", nudge, { line: proseLine, details: proseDetail });
      } else record(ctx, config, "prose", proseLine, proseDetail);
    }
    let doneReported = false;
    if (doneCheck) {
      stats.doneChecks++;
      const verdict = await doneCheck;
      if (verdict.error) noteError(ctx, verdict.error, verdict.errorCode);
      // At most one notice per user prompt; a later unverified claim is still judged and recorded.
      const nudge = verdict.unverified && config.done.nudge && !doneNoted
        ? doneNudge(verdict, { lastCheck: lastPassedCheck?.cwd === ctx.cwd ? lastPassedCheck.call : undefined, projectCheck: projectCheckCommand(ctx.cwd), localUrl: lastLocalUrl })
        : undefined;
      const doneLine = formatDone(verdict, config.widget.done);
      const doneDetail = [...doneDetails(verdict, finalMessage, nudge), ...wardenS1NoteLines(verdict.s1)];
      let doneLineRecorded = false;
      if (verdict.unverified) {
        stats.unverified++;
        if (config.notices) liveUi(ctx)?.notify(`warden · done-check: ${verdict.reasons.join("; ")}${verdict.s1?.locus ? `. ${verdict.s1.locus}.` : ""}`, "warning");
        if (nudge) {
          doneNoted = true;
          // The notice reaches the owner only: the entry carries the same line under the reply, and nothing is sent to the
          // model, so no follow-up turn starts. A silenced trial arm withholds the entry too.
          if (steer(ctx, config, "done", nudge, { line: doneLine, details: doneDetail })) {
            doneReported = true;
            doneLineRecorded = true;
            appendDoneNote({ reasons: verdict.reasons, at: Date.now() });
            if (!liveUi(ctx) && !autonomousGatedThisPrompt && config.done.autonomousGate) {
              autonomousParts.push(redact(nudge));
              autonomousKinds.push("done");
            }
          }
        }
      }
      if (!doneLineRecorded) record(ctx, config, "done", doneLine, doneDetail);
    }
    // The cause-check judges a final reply that states a cause or hands a check to a person, and reports its own notice
    // unless the done-check already reported this reply. The offline pre-filter keeps a reply about results costless.
    if (config.cause.enabled && causePreFilter(finalMessage)) {
      stats.causeChecks++;
      const causeVerdict = await evaluateCause(task, finalMessage, activity, { config: config.cause, judge, timeoutMs: endTimeoutMs, signal: ctx.signal, store: causeStore, projectRoot: ctx.cwd, now: Date.now() });
      if (causeVerdict.error) noteError(ctx, causeVerdict.error, causeVerdict.errorCode);
      const causeSteer = causeVerdict.unchecked && config.cause.nudge && !causeNudged && !doneReported ? causeNudge(causeVerdict) : undefined;
      const causeLine = formatCause(causeVerdict, config.widget.cause);
      const causeDetail = causeDetails(causeVerdict, finalMessage, causeSteer);
      let causeLineRecorded = false;
      if (causeVerdict.unchecked) {
        stats.uncheckedCause++;
        if (config.notices) liveUi(ctx)?.notify(`warden · cause-check: ${causeVerdict.reasons.join("; ")}`, "warning");
        if (causeSteer) {
          causeNudged = true;
          if (steer(ctx, config, "cause", causeSteer, { line: causeLine, details: causeDetail })) {
            causeLineRecorded = true;
          }
        }
      }
      if (!causeLineRecorded) record(ctx, config, "cause", causeLine, causeDetail);
    }
    queueAutonomousGate();
  });

  // Autonomous pre-stop gate: in headless runs, catch unverified completion or end-of-run rule violations once per prompt
  // before the session settles. Interactive sessions never continue here.
  pi.on("agent_before_settle", async (event, ctx) => {
    const gate = pendingAutonomousGate;
    pendingAutonomousGate = undefined;
    if (!gate || autonomousGatedThisPrompt || liveUi(ctx) !== undefined || event.outcome !== "completed" || ctx.signal?.aborted) return undefined;
    autonomousGatedThisPrompt = true;
    const config = configFor(ctx);
    watchSteer(ctx, config, gate.kinds, {}, true);
    record(
      ctx,
      config,
      gate.kinds.includes("done") ? "done" : "rules",
      "warden · autonomous gate · 1 continuation requested",
      ["trigger: agent_before_settle", gate.text],
    );
    return {
      entries: [{ type: "custom_message", customType: "pi-warden-gate", content: gate.text, display: true }],
      continue: true,
    };
  });

  // Shortcuts are registered once at load; a shape check keeps a typo in the config file from being registered.
  const shortcut = sessionUserConfig().widget.shortcut;
  if (/^(?:(?:ctrl|shift|alt|super)\+)+[a-z0-9]+$|^f\d{1,2}$/i.test(shortcut)) {
    pi.registerShortcut(shortcut as KeyId, {
      description: "Toggle the pi-warden trace sidebar",
      handler: async ctx => { if (ctx.hasUI) togglePanel(ctx.ui as unknown as PanelUi, configFor(ctx)); },
    });
  }

  // A plain JSON Schema: Pi compiles tool schemas with TypeBox, which accepts one, and pi-warden keeps no TypeBox dependency.
  const toolParameters = (properties: Record<string, unknown>, required: string[]) =>
    ({ type: "object", properties, required, additionalProperties: false }) as unknown as Parameters<ExtensionAPI["registerTool"]>[0]["parameters"];
  const toolReply = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });
  const rememberParameters = toolParameters(
    { lesson: { type: "string", maxLength: LESSON_CHARS, description: `One standing instruction for this project, at most ${LESSON_CHARS} characters, e.g. "Never X" or "Always Y".` } },
    ["lesson"],
  );
  pi.registerTool({
    name: "warden_remember",
    label: "warden remember",
    description: `Record a standing lesson for this project, so later sessions keep it. Use it after the user corrected you, after a mistake you had to undo, or when you learned a fact about this project that later sessions need (for example, a site blocks one browser and allows another); never for task notes, plans, or progress. The lesson is one instruction in a standing form (don't, never, always, stop, from now on, next time), names no ticket, branch, PR, or hash, and never skips a test, check, review, or confirmation. It reaches later sessions only once it is confirmed.`,
    parameters: rememberParameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const config = configFor(ctx);
      if (!config.enabled || !config.prefs.enabled) return toolReply(`not recorded: standing preferences are off (${config.enabled ? "prefs.enabled" : "enabled"} is false)`);
      const lesson = typeof (params as { lesson?: unknown }).lesson === "string" ? (params as { lesson: string }).lesson : "";
      const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]>;
      const session = typeof manager.getSessionId === "function" ? manager.getSessionId() : "unknown";
      const scan = await standingPrefs(ctx);
      const path = prefsStorePath(scan.project, dirs);
      const reply = await changePrefsStore(path, store => {
        const result = recordLesson({ lesson, session, now: Date.now(), scan, store });
        return { value: result.reply, ...(result.store ? { store: result.store } : {}) };
      });
      return toolReply(reply);
    },
  });

  pi.registerTool({
    name: "warden_loops",
    label: "warden loops",
    description: `Keep open loops for this session, so a long session never loses a promise. Whenever you promise to do something later ("after CI passes I will bump the version", "I will come back to the flaky test"), add a loop; mark it done when you did it, or drop it with a reason when it is no longer needed. Actions: add (text, at most ${LOOP_CHARS} characters, and an optional when condition such as "after CI passes"), done (id), drop (id and reason), list. Open loops are shown again after compaction, at the end of a run, and on resume. They belong to this session only.`,
    parameters: toolParameters({
      action: { type: "string", enum: [...LOOP_ACTIONS], description: "add, done, drop, or list." },
      text: { type: "string", maxLength: LOOP_CHARS, description: "For add: what you promised to do." },
      when: { type: "string", maxLength: LOOP_CHARS, description: "For add, optional: the condition that makes it due." },
      id: { type: "integer", minimum: 1, description: "For done and drop: the loop number." },
      reason: { type: "string", maxLength: LOOP_CHARS, description: "For drop: why it is no longer needed." },
    }, ["action"]),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!configFor(ctx).enabled) return toolReply("not available: pi-warden is off (enabled is false)");
      const file = loopsFile(ctx);
      if (!file) return toolReply("not available: this session has no id to keep loops under");
      const reply = await updateLoops(file, store => applyLoopAction(store, params as Record<string, unknown>, Date.now()));
      return toolReply(reply);
    },
  });

  pi.registerTool({
    name: "warden_recall",
    label: "warden recall",
    description: "Recall what was already tried in this session before you try it again: the failed attempts with their error lines, the last passing check and whether the code changed since, and the paths of saved full outputs (read those instead of re-running the command). Read-only; takes no arguments.",
    parameters: toolParameters({}, []),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      if (!configFor(ctx).enabled) return toolReply("not available: pi-warden is off (enabled is false)");
      return toolReply(recallText(evidenceSnapshot(ctx)));
    },
  });

  const actions = ["status", "help", "rules", "report", "improve", "enable", "disable", "mode", "config", "model", "test", "trace", "init", "audit", "index", "prefs", "loops", "recommend", "bench"];
  const modelActions = [
    { value: "model status", description: "the local Warden-S1 runtime, cache folder, download state, and daemon" },
    { value: "model download", description: "download and verify the local Warden-S1 weights in the background" },
    { value: "model remove", description: "stop the local daemon and delete the downloaded weights" },
  ];
  pi.registerCommand("warden", {
    description: "pi-warden status, active rules, config (set/get/editor), TypeSafe consent, the local Warden-S1 model (status/download/remove), mode, trace panel, recommend, standing preferences, improve, open loops, and a synthetic guard test",
    getArgumentCompletions(prefix) {
      const matches: Array<{ value: string; label: string; description?: string }> = actions.filter(action => action.startsWith(prefix)).map(action => ({ value: action, label: action }));
      if ("status menu".startsWith(prefix)) matches.push({ value: "status menu", label: "status menu", description: "interactive status overview and diagnostic browser" });
      if ("status full".startsWith(prefix)) matches.push({ value: "status full", label: "status full", description: "browse the full diagnostic report by section" });
      // `rules check`, `rules audit`, `rules calibrate`, and `rules tune` are two-word actions: `rules` on its own stays the local list.
      if ("rules check".startsWith(prefix)) matches.push({ value: "rules check", label: "rules check", description: "which of the active rules the guard cannot judge well" });
      if ("rules audit".startsWith(prefix)) matches.push({ value: "rules audit", label: "rules audit", description: "judge existing files against the project rules as if they had just been written" });
      if ("rules calibrate".startsWith(prefix)) matches.push({ value: "rules calibrate", label: "rules calibrate", description: "replay recent commits through the active rules and flag the ones that fire on everything or cannot decide" });
      if ("rules tune".startsWith(prefix)) matches.push({ value: "rules tune", label: "rules tune", description: "ask the agent to rewrite the rules the latest calibrate or rules check flagged" });
      for (const item of modelActions) if (item.value.startsWith(prefix)) matches.push({ value: item.value, label: item.value, description: item.description });
      return matches.length ? matches : null;
    },
    async handler(args, ctx) {
      // `.filter(Boolean)` because an empty args string splits to [""] and the `status` default would never fire.
      // `argument` stays the single word the one-word actions expect; `tail` keeps the whole line for
      // `config set <key> <value>`, where the value is the rest of what was typed.
      const tokens = args.trim().split(/\s+/).filter(Boolean);
      const [action = "status", argument] = tokens;
      const tail = tokens.slice(1).join(" ");
      const report = (text: string, level: "info" | "warning" | "error" = "info") => {
        const ui = liveUi(ctx);
        if (ui) ui.notify(text, level);
        else warnOwner(ctx, "notice", text);
      };
      try {
        const config = configFor(ctx);
        if (action === "status") {
          // Capture session context synchronously before any await so a session switch never hits a stale ctx getter.
          const initialUi = liveUi(ctx);
          const hasUI = initialUi !== undefined;
          const cwd = ctx.cwd;
          const trusted = ctx.isProjectTrusted();
          const sessionId = sessionIdFor(ctx);
          const signal = ctx.signal;
          const statusView = argument === "menu" || argument === "full" ? argument : "plain";
          const interactive = statusView !== "plain" && typeof initialUi?.select === "function";
          if (interactive && signal?.aborted) return;

          // A refused backend has no key to describe; the refusal itself is the status line.
          const backend = config.typesafeBackend;
          const auth = config.backendRefusal !== undefined || backend === undefined ? undefined : describeAuth(authState({ backend: toCloudBackendSpec(backend) }));
          const source = consentSource(config);
          const local = localModelFor(config);
          const localActive = local?.ready === true;
          const usage = (localActive ? s1Judge : client)?.getUsage();
          // With the local model judging, consent and the key do not apply; `warden-s1` never falls back to them.
          const judgments = localActive
            ? `judgments local: Warden-S1 (${local.mock ? "onnx, synthetic weights" : `${local.status.runtime}, ${local.status.modelId}`}) on 127.0.0.1 loopback, $0, no key`
            : backend === "warden-s1"
              ? `judgments are off: the local Warden-S1 model is ${modelDownload ? "downloading" : local?.status.installed && local.status.diagnostic ? `not ready (${local.status.diagnostic})` : "not downloaded (run /warden model download)"}`
              : `TypeSafe judgments ${source ? `consented via ${source}` : "not consented (run /warden enable)"}${config.backendRefusal !== undefined || backend === undefined || backend === "typesafe" || backend === "cloud" ? "" : ` (${describeBackend(backend)})`}; ${config.backendRefusal !== undefined ? `judgments are off: typesafeBackend refused: ${config.backendRefusal}` : auth?.text ?? ""}`;
          const guards = [config.action.enabled && "action", config.taint.enabled && "taint", config.stuck.enabled && "stuck", config.done.enabled && "done-check", config.cause.enabled && "cause-check", config.slop.enabled && "slop", config.slop.enabled && config.slop.prose.enabled && `prose (${config.slop.prose.audience})`, config.security.enabled && "security", config.rules.enabled && "rules", config.context.enabled && "context", config.runaway.enabled && "runaway", config.subagent.enabled && "subagent triage", config.notify.enabled && "desktop notifications"].filter(Boolean).join(", ");
          const ls = await holdStats(cwd, dirs);
          const lifetime = ls.labeled === 0
            ? `Lifetime here: ${ls.held} hold${ls.held === 1 ? "" : "s"}, not yet measurable (${ls.allowed} allowed).`
            : `Lifetime here: ${ls.held} hold${ls.held === 1 ? "" : "s"}, ${ls.labeled} labeled, ${ls.declined + ls.replanned} stood (${ls.declined + ls.replanned}/${ls.labeled}), ${ls.abandoned} abandoned, ${ls.allowed} allowed (${ls.accepted} accepted, ${ls.regretted} regretted).`;
          const info = wardenBuild();
          const ledgerSnapshot = ledger.snapshot();
          const quietStatus = quiet.statusLine(sessionId);
          const sensitivePathCount = Object.keys(config.rules.sensitivePaths).length;
          const snapshot: StatusSnapshot = {
            enabled: config.enabled,
            mode: activeMode(config, hasUI),
            tools: config.action.tools.join(", "),
            guards,
            judgments,
            daemon: localActive ? await daemonLine(local.mock ? undefined : local.status.runtime) : undefined,
            build: `Build: pi-warden ${info.version}${info.commit ? ` (${info.commit})` : ""}; ${info.builtAt ? `dist/extension.js built ${info.builtAt}` : "dist/extension.js not built"}; pi-typesafe ${info.typesafeVersion ?? "unknown"}${info.typesafeRange ? ` (declared ${info.typesafeRange})` : ""}.`,
            inspected: stats.inspected,
            judged: stats.judged,
            warned: stats.warned,
            held: stats.held,
            errors: stats.errors,
            sessionGroups: [
              `${stats.inspected} inspected, ${stats.judged} judged, ${stats.warned} warned, ${stats.held} held`,
              `${stats.approved} approved on retry, ${stats.offPlan} off plan, ${stats.offTask} off task`,
              `${stats.slop} slop notes, ${stats.ruleViolations}/${stats.ruleChecks} rule violations, ${stats.pathNotes} sensitive-path notes`,
              `${stats.stuck}/${stats.stuckChecks} stuck, ${stats.unverified}/${stats.doneChecks} unverified done, ${stats.uncheckedCause}/${stats.causeChecks} unchecked cause`,
              `${stats.proseNudges}/${stats.proseChecks} prose notices, ${stats.runaway} runaway stops, ${stats.subagentWoken}/${stats.subagentReports} subagent reports woken, ${stats.restatements} restatements`,
              `${stats.errors} TypeSafe errors, ${stats.cooldownSkips} checks without Jev during a judge cooldown`,
            ],
            requests: `${usage?.requestsStarted ?? 0}/${config.maxRequests} requests.`,
            guardNoticesNote: `Guard notices go to the status line and the trace${config.notices ? ", with a toast each" : ""}; nothing of them enters the conversation.`,
            notices: formatNotices(stats),
            steerCounts: formatSteerCounts(steerStats.counts()),
            thresholdGroups: [
              `irreversible warn ${config.action.irreversible.warn} / hold ${config.action.irreversible.confirm}`,
              `off-task warn ${config.action.offTask.warn} (never holds)`,
              `intent mismatch ${config.action.intentMismatch} (${config.action.visibleMismatch} on a visible action)`,
              `stuck same-strategy ${config.stuck.sameStrategy} after ${config.stuck.minFailures} failures`,
              `done claims ${config.done.claimsDone}`,
              `cause claims ${config.cause.claimsCause} over ${config.cause.windowDays} days`,
              `slop ${config.slop.threshold}, rules ${config.rules.threshold}, prose ${config.slop.prose.threshold} in ${config.slop.prose.trend}/3 replies`,
              `runaway ${config.runaway.repeats} repeats (thinking ${config.runaway.thinkingRepeats}), recover ${config.runaway.recover}`,
              `failOpen ${config.action.failOpen}`,
            ],
            curator: formatCurator(curator.snapshot()),
            ledger: formatLedger(ledgerSnapshot),
            compaction: formatCompaction(config.compaction.enabled, compactions),
            filterLedger: config.context.filter.enabled || ledgerSnapshot.filter.requests > 0 || Object.keys(ledgerSnapshot.filter.fallbacks).length > 0 ? formatFilterLedger(ledgerSnapshot) : undefined,
            learning: config.learning.patternAnalysis ? `Learning: ${(await generateRecommendations(cwd, dirs)).length} recommendations, steer effectiveness ${Math.round((await analyzeSteerEffectivenessReport(cwd, dirs)).overall * 100)}% (use /warden recommend for details)` : undefined,
            holds: `${formatHolds(holds.snapshot(), config.action.feedbackLog ? holdLog?.path : undefined)}${holdLog?.lastFailure ? ` Log write failed: ${holdLog.lastFailure}.` : ""}`,
            lifetime,
            rules: `Rules: ${config.rules.enabled ? `${rulesGuard.describe(cwd, config.rules)}${sensitivePathCount ? `; ${sensitivePathCount} sensitive path${sensitivePathCount === 1 ? "" : "s"}` : ""}` : "off"}.`,
            arming: config.action.armingRules.length > 0 ? `Arming: ${arming.statusLine() || "no rules armed"}.` : undefined,
            taint: config.taint.enabled && taintMonitor.hasActivity() ? formatTaintStatus(taintMonitor.snapshot()) : undefined,
            quiet: quietStatus ? `Quiet: ${quietStatus}.` : undefined,
            notify: `Desktop notifications: ${config.notify.enabled ? `on (${config.notify.command.length ? `command ${config.notify.command[0]}` : (await (notifier ??= detectNotifier())) ?? "no notifier found on this machine"}; cooldown ${config.notify.cooldownMs} ms)` : "off (\"notify\": { \"enabled\": true } in the config turns them on)"}.`,
            configPath: `Config: ${userConfigPath(dirs)}${trusted ? ` and ${projectConfigPath(cwd, dirs)}` : ""}.`,
            warnings: config.warnings?.length ? `Config warnings: ${config.warnings.join("; ")}.` : undefined,
            last: widget.size ? `Last: ${[...widget.values()].join(" | ")}` : "No guarded activity yet this session.",
            trace: `Trace: ${trace.entries().length} events (/warden trace${shortcut ? `, ${shortcut}` : ""}, or click the status line in fullscreen mode; each toggles the sidebar). Widget templates in config.widget: action tokens ${TOKEN_NAMES.action.map(name => `{${name}}`).join(" ")}.`,
          };
          const off = judgmentsOffReason(config);
          const hintEligible = off === "no_consent" || off === "no_key";
          let hintResolved = false;
          let cachedHint: string | undefined;
          // Consume the one-time Warden-S1 hint only when shown, and keep it for re-opens in the same menu run.
          const consumeHint = (): string | undefined => {
            if (!hintResolved) {
              hintResolved = true;
              cachedHint = hintEligible ? maybeConsumeWardenS1Hint(config) : undefined;
            }
            return cachedHint;
          };
          if (!interactive) {
            report(formatPlainStatus(snapshot, consumeHint()));
            return;
          }
          const isCancelled = () => Boolean(signal?.aborted || !liveUi(ctx));
          if (isCancelled()) return;
          const selectOption = async (title: string, options: string[]): Promise<string | undefined> => {
            if (signal?.aborted) return undefined;
            const currentUi = liveUi(ctx);
            if (typeof currentUi?.select !== "function") return undefined;
            try {
              const choice = await currentUi.select(title, options, signal ? { signal } : undefined);
              if (signal?.aborted || !liveUi(ctx)) return undefined;
              return choice;
            } catch (error) {
              if (signal?.aborted || (error instanceof Error && STALE_CTX.test(error.message))) return undefined;
              throw error;
            }
          };
          const details = "Full diagnostic report";
          const back = "Back";
          const browseSection = async (name: StatusSectionName): Promise<"back" | "exit"> => {
            const rows = statusSectionRows(snapshot, name, name === "Diagnostics" ? consumeHint() : undefined);
            const options = [...rows, back];
            for (;;) {
              const row = await selectOption(name, options);
              if (isCancelled()) return "exit";
              if (!row || row === back || !rows.includes(row)) return "back";
              await selectOption(formatStatusDetail(name, row), [back]);
              if (isCancelled()) return "exit";
            }
          };
          const browseSections = async (allowBack: boolean): Promise<"back" | "exit"> => {
            const options = allowBack ? [...STATUS_SECTION_NAMES, back] : [...STATUS_SECTION_NAMES];
            for (;;) {
              const page = await selectOption(details, options);
              if (isCancelled() || !page) return "exit";
              if (allowBack && page === back) return "back";
              if (!isStatusSectionName(page)) return "exit";
              if ((await browseSection(page)) === "exit") return "exit";
            }
          };
          if (statusView === "full") {
            await browseSections(false);
            return;
          }
          const protection = `Protection · ${snapshot.enabled ? "on" : "off"} · ${snapshot.mode}`;
          const activity = `Session · ${snapshot.inspected} inspected · ${snapshot.held} held`;
          for (;;) {
            const choice = await selectOption("Warden status", [protection, activity, details]);
            if (isCancelled() || !choice) return;
            if (choice === details) {
              if ((await browseSections(true)) === "exit") return;
              continue;
            }
            if (choice !== protection && choice !== activity) return;
            const body = choice === protection ? formatProtectionOverview(snapshot) : formatSessionOverview(snapshot);
            await selectOption(`${choice}\n\n${body}`, [back]);
            if (isCancelled()) return;
          }
        }
        if (action === "help") {
          report([
            "pi-warden commands:",
            "  /warden status [menu|full] — guard state, mode, backend/model, build, and session counts",
            "  /warden mode [steer|confirm|advise] — show or set hold mode",
            "  /warden config [get <key>|set <key> <value>] — open config panel or read/write a key",
            "  /warden model [status|download|remove] — manage the local Warden-S1 judge",
            "  /warden enable | disable — opt in to or stop cloud TypeSafe judgments",
            "  /warden rules [check|audit|calibrate|tune] | /warden report | /warden init | /warden improve",
            "  /warden trace | test | loops | prefs | recommend | index | audit | bench | help",
            WARDEN_S1_CREDIT,
          ].join("\n"));
          return;
        }
        if (action === "rules" && argument === "audit") {
          const parsed = parseRulesAuditArgs(tokens.slice(2));
          if (parsed.error) { report(parsed.error, "warning"); return; }
          const off = judgmentsOffReason(config);
          const judge = judgeFor(config);
          const result = await runRulesAudit({
            cwd: ctx.cwd, paths: parsed.paths, max: parsed.max, yes: parsed.yes, config: config.rules,
            set: rulesGuard.store.load(ctx.cwd, config.rules), judge, timeoutMs: judgeTimeoutMs(config), signal: ctx.signal,
            destination: judgeHost(config),
            confirm: ctx.hasUI ? (title, body) => ctx.ui.confirm(title, body, ctx.signal ? { signal: ctx.signal } : {}) : undefined,
          });
          switch (result.status) {
            // No key, no consent, or a spent budget: say why and send nothing.
            case "no-judge":
              report(`Rules audit sent nothing: Jev judgments are off${off === "budget" ? " (the request budget is used up)" : ""}.${off && off !== "budget" ? ` ${offText(off, config, !ctx.hasUI)}` : ""}`);
              return;
            case "no-files": report(`Rules audit sent nothing: ${result.reason}.`); return;
            case "needs-yes": report(`Rules audit sent nothing: a headless run needs --yes before ${result.files} file samples go to ${judgeHost(config)} (${result.leftOut} more files left out at the --max ${parsed.max} cap).`, "warning"); return;
            case "cancelled": report("Rules audit cancelled. Nothing was sent."); return;
            case "done": report(formatRulesAudit(result.outcome)); return;
          }
          return;
        }
        if (action === "bench") {
          const parsed = parseBenchArgs(tokens.slice(1));
          if (parsed.error) { report(parsed.error, "warning"); return; }
          const off = judgmentsOffReason(config);
          const judge = judgeFor(config);
          const result = await runBench({ runs: parsed.runs, cwd: ctx.cwd, config: config.rules, set: rulesGuard.store.load(ctx.cwd, config.rules), judge, getUsage: judge ? () => judge.getUsage() : undefined, timeoutMs: judgeTimeoutMs(config), signal: ctx.signal });
          switch (result.status) {
            // No key, no consent, or a spent budget: say why and send nothing.
            case "no-judge":
              report(`Bench sent nothing: Jev judgments are off${off === "budget" ? " (the request budget is used up)" : ""}.${off && off !== "budget" ? ` ${offText(off, config, !ctx.hasUI)}` : ""}`);
              return;
            case "skipped": report(`Bench sent nothing: ${result.reason}.`); return;
            case "done": report(formatBench(result)); return;
          }
          return;
        }
        if (action === "rules") {
          if (argument === "check") {
            const off = judgmentsOffReason(config);
            const result = await checkRules({ set: rulesGuard.store.load(ctx.cwd, config.rules), judge: judgeFor(config), timeoutMs: judgeTimeoutMs(config), signal: ctx.signal });
            if (result.source === "skipped") {
              // No key, no consent, or a spent budget: say why and send nothing.
              report(`Rules check sent nothing: Jev judgments are off${off === "budget" ? " (the request budget is used up)" : ""}.${off && off !== "budget" ? ` ${offText(off, config, !ctx.hasUI)}` : ""} /warden rules shows the rule set locally.`);
              return;
            }
            if (result.source === "typesafe") lastCheck = result;
            report(formatRulesCheck(result));
            return;
          }
          if (argument === "calibrate") {
            const usage = "Usage: /warden rules calibrate [--commits N] [--max N] [--yes].";
            const commitsMatch = /(?:^|\s)--commits\s+(\S+)/.exec(tail);
            const maxMatch = /(?:^|\s)--max\s+(\S+)/.exec(tail);
            const yes = /(?:^|\s)--yes(?:\s|$)/.test(tail);
            const commits = commitsMatch ? Number(commitsMatch[1]) : CALIBRATE_DEFAULT_COMMITS;
            const max = maxMatch ? Number(maxMatch[1]) : CALIBRATE_DEFAULT_MAX;
            if ((commitsMatch && (!Number.isInteger(commits) || commits < 1)) || (maxMatch && (!Number.isInteger(max) || max < 1))) { report(usage, "warning"); return; }
            const set = rulesGuard.store.load(ctx.cwd, config.rules);
            if (!set) { report("No rules file detected. Run /warden init to create project-specific rules."); return; }
            if (set.proseOnly) { report(`No rules to calibrate: ${set.sources.join(", ")} has no rule-shaped sections, so the guard judges nothing there.`); return; }
            if (set.aggregate !== undefined && !set.rules.length) { report(`No separate rules to calibrate: ${set.sources.join(", ")} has no rule headings, so the guard judges it as one document.`); return; }
            const off = judgmentsOffReason(config);
            const judge = judgeFor(config);
            if (!judge) {
              report(`Rules calibrate sent nothing: Jev judgments are off${off === "budget" ? " (the request budget is used up)" : ""}.${off && off !== "budget" ? ` ${offText(off, config, !ctx.hasUI)}` : ""} /warden rules shows the rule set locally.`);
              return;
            }
            let history: HistoryCommit[];
            try {
              history = collectHistory(ctx.cwd, commits);
            } catch (error) {
              report(`Rules calibrate could not read the git history: ${error instanceof Error ? error.message : String(error)}`, "warning");
              return;
            }
            const plan = planCalibration(history, { set, config: config.rules, cwd: ctx.cwd, maxRequests: max });
            if (!plan.requests) {
              report(`Rules calibrate sent nothing: no changed file in the last ${commits} non-merge commit${commits === 1 ? "" : "s"} is judgeable${plan.skipped.length ? ` (${plan.skipped.length} change${plan.skipped.length === 1 ? "" : "s"} skipped)` : ""}.`);
              return;
            }
            // Nothing leaves the machine before this gate: the dialog shows the count and the redacted diffs, and a
            // headless run needs the explicit --yes.
            const gate = calibrateGate({ hasUI: ctx.hasUI, yes });
            if (gate.kind === "refuse") { report(gate.reason, "warning"); return; }
            if (gate.kind === "confirm" && !await ctx.ui.confirm(`warden: send ${plan.requests} calibration request${plan.requests === 1 ? "" : "s"}?`, calibrationNotice(plan))) {
              report("Cancelled. Nothing was sent.");
              return;
            }
            const result = await calibrate(history, { set, config: config.rules, cwd: ctx.cwd, judge, timeoutMs: judgeTimeoutMs(config), maxRequests: max, signal: ctx.signal });
            (rulesLog ??= new RulesLog(ctx.cwd, String(process.pid))).appendRecords(result.records);
            lastCalibration = result;
            report(formatCalibration(result));
            return;
          }
          if (argument === "tune") {
            const request = tuneRequest({ calibration: lastCalibration, check: lastCheck, rules: rulesGuard.store.load(ctx.cwd, config.rules)?.rules ?? [] });
            if ("reason" in request) { report(request.reason); return; }
            initRunning = true;
            let sent = true;
            if (ctx.hasUI) ctx.ui.notify("pi-warden: Sending the rules rewrite prompt...", "info");
            try {
              // Send in the idle window; the completion gate below waits for the run itself.
              for (let attempt = 0; attempt < 40; attempt++) {
                if (ctx.isIdle()) break;
                await new Promise(resolve => setTimeout(resolve, 250));
              }
              const { started, ended } = injectRun(request.prompt);
              pi.sendUserMessage(request.prompt);
              if (await started) {
                await ended;
                await awaitHostIdle(ctx);
              } else {
                // The prompt never became a run (preflight failure, or another extension handled it): unblock the user.
                injectedRun = undefined;
              }
            } catch (err) {
              sent = false;
              const detail = err instanceof Error ? err.message : String(err);
              report(`pi-warden rules tune failed: ${detail}.`, "error");
            } finally {
              initRunning = false;
            }
            if (sent) report("Rewrite prompt sent. The agent edits pi-warden.md with its own tools; review the changes.");
            return;
          }
          report(rulesGuard.details(ctx.cwd, config.rules));
          return;
        }
        if (action === "report") {
          const match = /--days\s+(\d+)/.exec(tail);
          const days = match ? Number(match[1]) : REPORT_DEFAULT_DAYS;
          if (match && days < 1) { report("Usage: /warden report [--days N], where N is at least 1. Default: 30 days.", "warning"); return; }
          const all = await readRulesLog(rulesLogPath(ctx.cwd, dirs));
          // Calibration replays carry `source: "calibrate"`; the live verdict report counts only the live records and
          // says how many replays it set apart.
          const replays = all.filter(record => record.source === "calibrate").length;
          const set = rulesGuard.store.load(ctx.cwd, config.rules);
          const text = formatRulesReport(buildRulesReport(all, { days, currentRules: set?.rules.map(rule => ({ id: rule.id, name: rule.name })) ?? [], source: "live" }));
          report(replays ? `${text}\n${replays} calibration replay record${replays === 1 ? "" : "s"} in this log, counted apart (source: calibrate).` : text);
          return;
        }
        if (action === "trace") {
          if (!ctx.hasUI) { report(traceText()); return; }
          const opened = togglePanel(ctx.ui as unknown as PanelUi, config);
          // RPC mode has a UI but settles custom() without building the component, so the sidebar never shows. hasUI
          // is true there; only the host not asking for the component tells the two apart. Not awaited: in the
          // terminal `closed` settles when the user closes the sidebar. A host that asked for the trace file has no
          // terminal UI, so it gets the text whether or not the component was built.
          const fallback = () => { if (opened && (traceDir() || !opened.built())) ctx.ui.notify(traceText(), "info"); };
          void opened?.closed.then(fallback, fallback);
          return;
        }
        if (action === "loops") {
          const file = loopsFile(ctx);
          report(file ? formatLoopsForUser(await readLoops(file)) : "No loops: this session has no id to keep them under.");
          return;
        }
        if (action === "prefs") {
          if (!config.enabled || !config.prefs.enabled) { report(`Standing preferences are off (${config.enabled ? "prefs.enabled" : "enabled"} is false); no session files were read.`); return; }
          const { scan, path, items } = await evaluatedPrefs(ctx);
          if (argument === "forget") {
            const index = Number(tokens[2]);
            const item = Number.isInteger(index) ? items[index - 1] : undefined;
            if (!item) { report(`Usage: /warden prefs forget <n>, where n is an item number from /warden prefs (1 to ${items.length}).`, "warning"); return; }
            await changePrefsStore(path, store => ({ value: undefined, store: forgetPref(store, item) }));
            report(`Forgotten for this project: "${item.text}". It is not listed or injected again.`);
            return;
          }
          report(formatPrefs(scan, items));
          return;
        }
        if (action === "improve") {
          const yes = tokens.slice(1).some(token => token === "--yes");
          const typed = tokens.slice(1).filter(token => !token.startsWith("--"));
          if (typed.length > 1) { report(`Usage: /warden improve [days] [--yes], where days is a whole number from 1 to ${IMPROVE_MAX_DAYS}.`, "warning"); return; }
          const parsed = parseImproveArgs(typed[0] ?? "");
          if ("error" in parsed) { report(parsed.error, "warning"); return; }
          // No number typed means the configured window; a number typed always wins, so the pass reads what was asked for.
          const days = typed.length ? parsed.days : Math.min(Math.max(Math.trunc(config.improve.days) || parsed.days, 1), IMPROVE_MAX_DAYS);
          const session = sessionIdFor(ctx);
          const liveWindow = quiet.statusLine(session);
          if (liveWindow) { report(`warden: a quiet window from an earlier /warden improve is still live (${liveWindow}); nothing was read.`, "warning"); return; }
          const manager = ctx.sessionManager as Partial<ExtensionContext["sessionManager"]>;
          const dir = typeof manager.getSessionDir === "function" ? manager.getSessionDir() : undefined;
          if (!dir) { report("warden: this session has no session directory, so there are no session files to read.", "warning"); return; }
          const exclude = typeof manager.getSessionFile === "function" ? manager.getSessionFile() : undefined;
          const quietMs = config.improve.quietMs;
          // Armed before the turn, so the model's own edits to the rules file are not judged; re-armed from the end of the edits below.
          if (quietMs > 0) quiet.arm(session, quietMs);
          let edited = false;
          try {
            const started = performance.now();
            const gather = await gatherSessions({ dir, cwd: ctx.cwd, exclude, days, maxSessions: MAX_SESSIONS });
            const now = Date.now();
            const { records, holds } = await readRecords(ctx.cwd, dirs, gather.readings, days, now);
            const set = rulesGuard.store.load(ctx.cwd, config.rules);
            const counts = computeCounts({ days, now, readings: gather.readings, skipped: gather.skipped, ruleRecords: records, holds, currentRules: set?.rules.map(rule => ({ id: rule.id, name: rule.name })) ?? [] });
            const head = formatScan({ days, read: gather.readings.length, found: gather.found, skipped: counts.skipped, bytes: gather.bytes, elapsedMs: performance.now() - started });
            const countsText = formatCounts(counts);
            const files = [
              `read: ${gather.readings.map(reading => reading.path).join(", ") || "none"}`,
              ...(gather.skipped.length ? [`skipped: ${gather.skipped.map(skip => `${skip.path} (${skip.reason})`).join(", ")}`] : []),
            ].join("\n");
            if (!counts.sessions) { report([head, countsText, formatEmpty(days), files].join("\n")); return; }
            const tier = rulesGuard.store.loadTiered(ctx.cwd, config.rules);
            const rulesFile = join(ctx.cwd, RULES_FILE);
            if (tier.tier !== "root" || !set) {
              const from = set ? `rules come from ${set.sources.join(", ")}` : "no rules file was found";
              report([head, countsText, files, `Nothing was written: /warden improve edits this project's ${RULES_FILE}, and ${from}.`].join("\n"));
              return;
            }
            let before: string;
            try {
              before = await readFile(rulesFile, "utf8");
            } catch (error) {
              report([head, countsText, `warden: ${RULES_FILE} could not be read (${error instanceof Error ? error.message : String(error)}); nothing was written.`].join("\n"), "warning");
              return;
            }
            const request = improveRequest({ days, counts, countsText, read: gather.readings.map(reading => reading.path), skipped: gather.skipped, rulesText: before, file: RULES_FILE });
            if ("reason" in request) { report([head, countsText, files, request.reason].join("\n")); return; }
            const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "the session model";
            const plan = [head, countsText, files, `The session model (${model}) reads this and edits ${RULES_FILE} with its own tools; a timestamped backup is written first.`].join("\n");
            if (ctx.hasUI) {
              if (!await ctx.ui.confirm(`warden: send the improve prompt to ${model}?`, plan)) { report(`Cancelled. ${RULES_FILE} is unchanged and no model turn was started.`); return; }
            } else if (!yes) {
              report([plan, `Nothing was sent: a headless run needs --yes before /warden improve starts a model turn.`].join("\n"), "warning");
              return;
            }
            const backup = await backupRulesFile(rulesFile, before);
            if (backup.error) { report([head, countsText, backup.error].join("\n"), "warning"); return; }
            report(plan);
            improveRunning = true;
            let sent = true;
            let startedTurn = false;
            const turnStart = performance.now();
            try {
              for (let attempt = 0; attempt < 40; attempt++) {
                if (ctx.isIdle()) break;
                await new Promise(resolve => setTimeout(resolve, 250));
              }
              const { started: turnStarted, ended } = injectRun(request.prompt);
              pi.sendUserMessage(request.prompt);
              if (await turnStarted) {
                startedTurn = true;
                await ended;
                await awaitHostIdle(ctx);
              } else {
                // The prompt never became a run (no model, a preflight failure, or another extension handled it).
                injectedRun = undefined;
              }
            } catch (err) {
              sent = false;
              const detail = err instanceof Error ? err.message : String(err);
              report(`pi-warden improve failed: ${detail}.`, "error");
            } finally {
              improveRunning = false;
            }
            const turnMs = Math.round(performance.now() - turnStart);
            if (!sent) return;
            if (!startedTurn) {
              report([head, countsText, `No model turn started: the prompt was not delivered (no model, or another extension handled it). ${RULES_FILE} is unchanged; the backup is at ${backup.path}.`].join("\n"), "warning");
              return;
            }
            let after: string;
            try {
              after = await readFile(rulesFile, "utf8");
            } catch (error) {
              report([head, countsText, `warden: ${RULES_FILE} could not be read after the turn (${error instanceof Error ? error.message : String(error)}); the backup is at ${backup.path}.`].join("\n"), "warning");
              return;
            }
            const quietLine = quiet.statusLine(session) ? `Quiet: the rules judge and the text guards stay quiet in this session until ${new Date(quiet.expiresAt).toISOString().slice(11, 16)}; /warden status shows it.` : "The quiet window is off (improve.quietMs is 0); the rules judge keeps running.";
            const summary = summariseRulesChange(before, after, counts);
            edited = after !== before;
            if (!edited) {
              // Zero judgments is not the rules holding: the closing line names the state the window is in.
              report([
                head,
                countsText,
                `The model changed nothing in ${RULES_FILE}; the file is unchanged (model turn ${turnMs} ms, backup at ${backup.path}).`,
                counts.refusals.judged > 0 ? formatHeld(counts, set.rules.length) : formatUnknownRules(counts),
                quietLine,
              ].join("\n"));
              return;
            }
            // The user keeps editing the file after the pass, so the window counts from the end of the edits, not their start.
            if (quietMs > 0) quiet.arm(session, quietMs);
            const changed = summary.added.length + summary.changed.length + summary.removed.length;
            report([
              head,
              countsText,
              `Wrote ${RULES_FILE}: ${changed} rule change${changed === 1 ? "" : "s"}, backup at ${backup.path}, model turn ${turnMs} ms on ${model}.`,
              ...summary.lines,
              ...(counts.refusals.judged > 0 ? [] : [formatUnknownRules(counts)]),
              `Changes to ${RULES_FILE}:`,
              formatDiff(before, after),
              quietLine,
            ].join("\n"));
            return;
          } finally {
            // Every exit path leaves this session's judge back on: an unfinished pass disarms the window it armed.
            if (quietMs > 0 && !edited) quiet.disarm();
          }
        }
        if (action === "recommend") {
          // Learning-driven recommendations based on hold history
          const recommendations = await generateRecommendations(ctx.cwd, dirs);
          const steerReport = await analyzeSteerEffectivenessReport(ctx.cwd, dirs);
          
          const lines: string[] = [];
          lines.push("pi-warden learning recommendations:");
          
          if (recommendations.length === 0 && steerReport.suggestions.length === 0) {
            lines.push(`No recommendations yet. Need more hold data (current: ${holds.snapshot().holds} holds).`);
          } else {
            if (recommendations.length > 0) {
              lines.push("");
              lines.push("Threshold & pattern recommendations:");
              for (const rec of recommendations.slice(0, 5)) {
                lines.push(`  [${rec.priority}] ${rec.message}`);
              }
            }
            
            if (steerReport.suggestions.length > 0) {
              lines.push("");
              lines.push("Steer effectiveness:");
              lines.push(`  Overall effectiveness: ${(steerReport.overall * 100).toFixed(0)}%`);
              for (const suggestion of steerReport.suggestions.slice(0, 3)) {
                lines.push(`  ${suggestion}`);
              }
            }
            
            if (Object.keys(steerReport.byType).length > 0) {
              lines.push("");
              lines.push("Effectiveness by type:");
              for (const [type, stats] of Object.entries(steerReport.byType)) {
                lines.push(`  ${type}: ${(stats.rate * 100).toFixed(0)}% (${stats.effective}/${stats.total})`);
              }
            }
            
            if (steerReport.topPatterns.length > 0) {
              lines.push("");
              lines.push("Top performing patterns:");
              for (const pattern of steerReport.topPatterns.slice(0, 3)) {
                lines.push(`  ${pattern.pattern}: ${(pattern.effectiveness * 100).toFixed(0)}% effectiveness (${pattern.sampleSize} samples)`);
              }
            }
          }
          
          report(lines.join("\n"));
          return;
        }
        if (action === "enable") {
          if (config.backendRefusal !== undefined) { report(`Cannot enable judgments: typesafeBackend refused: ${config.backendRefusal} Fix the value in ${userConfigPath(dirs)}; a hand edit applies at the next session (/new), then run /warden enable again.`, "warning"); return; }
          const backend = config.typesafeBackend;
          if (backend === "warden-s1") { report("Nothing to enable: typesafeBackend is \"warden-s1\", which judges on this machine (127.0.0.1) with no consent and no key. /warden model status shows the model."); return; }
          if (!ctx.hasUI) { report(`Consent needs an interactive session. For headless runs set PI_WARDEN_ENABLED=1 and ${resolveBackend(toCloudBackendSpec(backend)).keyEnv} explicitly.`, "warning"); return; }
          // For a non-TypeSafe backend the dialog names who answers: the label, host, and model sent.
          const consentText = backend === undefined || backend === "typesafe" || backend === "cloud"
            ? disclosure
            : `Judgments go to ${describeBackend(backend)}. ${disclosureFor(backend, disclosure)}`;
          if (!await ctx.ui.confirm("Enable TypeSafe judgments for pi-warden?", consentText)) return;
          // One flow: consent, then a key if none is configured yet. TypeSafe prompts, verifies, and stores the key for every
          // pi-typesafe consumer; any other backend has no login, so a missing key is reported with the variable to set.
          const key = await ensureApiKey(ctx, backend === undefined ? {} : { backend: toCloudBackendSpec(backend) });
          if (!key) { report("No key entered; pi-warden stays on pattern checks only. Run /warden enable again when you have a key from console.typesafe.ai.", "warning"); return; }
          const path = writeUserSetting("typesafe", true);
          client = undefined;
          budgetExhausted = false;
          report(`TypeSafe judgments enabled and saved to ${path}${key.login ? `; key ${key.login.models === undefined ? "verified with one request" : `verified (${key.login.models} model${key.login.models === 1 ? "" : "s"})`} and stored at ${key.login.path}` : ` using the ${key.source === "stored" ? "stored key" : `key from ${resolveBackend(toCloudBackendSpec(config.typesafeBackend)).keyEnv}`}`}. This stays on in new sessions until /warden disable.`);
          return;
        }
        if (action === "disable") {
          const path = writeUserSetting("typesafe", false);
          report(`TypeSafe judgments disabled in ${path}. Offline pattern checks stay active; set enabled to false there to turn pi-warden off entirely.`);
          return;
        }
        if (action === "model") {
          const sub = argument ?? "status";
          if (sub === "status") { report((await modelStatus(config)).join(" ")); return; }
          if (sub === "download") {
            const status = getWardenS1Status(config.localModel, { dirs, forDownload: true });
            if (status.ready) { report(`Warden-S1 (${status.runtime}) is already downloaded and verified at ${status.modelDir}. ${WARDEN_S1_CREDIT}`); return; }
            if (status.diagnostic) { report(`Warden-S1 cannot be downloaded: ${status.diagnostic}`, "warning"); return; }
            const use = isLocalBackendMode(config.typesafeBackend) ? "Local judgments start with the next check." : "Set typesafeBackend to \"warden-s1\" or \"auto\" to judge with it.";
            const done = startModelDownload(config).then(
              result => report(`Warden-S1 (${result.runtime}) downloaded and verified: ${result.files.length} files, ${mib(result.totalBytes)} MiB, each checked against its SHA-256, in ${result.modelDir}. ${use} ${WARDEN_S1_CREDIT}`),
              (error: unknown) => report(`Warden-S1 download failed: ${error instanceof Error ? error.message : String(error)}. /warden model download resumes it.`, "warning"),
            );
            // A session with a UI keeps its editor: the percentage moves on the status line and a notice ends it.
            if (liveUi(ctx)) report(`Downloading Warden-S1 (${status.runtime}, ${status.expectedMib} MiB) from ${status.repoId} in the background; the status line shows progress.`);
            else await done;
            return;
          }
          if (sub === "remove") {
            if (modelDownload) { report("A Warden-S1 download is running; wait for it to end before removing the model.", "warning"); return; }
            // The daemon holds the weights open and is shared: it stops first, for every session that uses it.
            const stopped = await stopWardenS1Daemon();
            const removed = removeWardenS1(config.localModel);
            localModel = undefined;
            autoDownloadAttemptedKey = undefined;
            s1Connection = undefined;
            s1Judge = undefined;
            report(`${removed.removedDirs.length ? `Removed the local Warden-S1 model: ${mib(removed.freedBytes)} MiB freed (${removed.removedDirs.join(", ")}).` : "No local Warden-S1 model was downloaded; nothing removed."}${stopped.stopped ? ` Stopped its daemon (pid ${stopped.pid}).` : ""}`);
            return;
          }
          report("Usage: /warden model status | download | remove", "warning");
          return;
        }
        if (action === "mode") {
          if (!isMode(argument)) { report(`Mode is ${activeMode(config, ctx.hasUI)}${process.env.PI_WARDEN_MODE ? " (from PI_WARDEN_MODE)" : ""}. Use /warden mode steer | confirm | advise. steer holds risky calls and tells the agent why; confirm asks you with a dialog; advise only reports.`); return; }
          const path = writeUserSetting("mode", argument);
          report(`Mode set to ${argument} in ${path}.`);
          return;
        }
        if (action === "config") {
          // A bare "set" or "get" is an incomplete command, not a request for the panel; tell the user rather than opening it.
          if (tail === "set" || tail === "get") { report("Usage: /warden config set <key> <value> or /warden config get <key>", "warning"); return; }
          if (tail.startsWith("set ")) {
            const rest = tail.slice(4).trim();
            const spaceIndex = rest.indexOf(" ");
            if (spaceIndex === -1) { report("Usage: /warden config set <key> <value>", "warning"); return; }
            const keyPath = rest.slice(0, spaceIndex).trim();
            const rawValue = rest.slice(spaceIndex + 1).trim();
            const value = parseConfigValue(rawValue);
            writeUserSetting(keyPath, value);
            client = undefined;
            report(`Saved ${keyPath} = ${JSON.stringify(value)}.`);
            return;
          }
          if (tail.startsWith("get ")) {
            const keyPath = tail.slice(4).trim();
            // The value the checks use: the session's snapshot, not a file edit that waits for /new.
            const current = sessionUser?.value !== null && typeof sessionUser?.value === "object" ? sessionUser.value as Record<string, unknown> : {};
            const value = getNestedValue(current as Record<string, unknown>, keyPath);
            const defaultValue = getNestedValue(defaultConfig() as unknown as Record<string, unknown>, keyPath);
            report(value === undefined ? `${keyPath} not set (default: ${JSON.stringify(defaultValue)})` : `${keyPath} = ${JSON.stringify(value)}`);
            return;
          }
          if (!ctx.hasUI || !lastUi) { report(`Edit ${userConfigPath(dirs)} directly; a hand edit applies at the next session (/new). Use /warden config set <key> <value> to apply one at once.`); return; }
          toggleConfigPanel(lastUi, config, () => sessionConfig(ctx.cwd, ctx.isProjectTrusted()));
          return;
        }
        if (action === "init") {
          const targetPath = join(ctx.cwd, "pi-warden.md");
          const force = argument === "--force";
          if (existsSync(targetPath)) {
            if (ctx.hasUI && !force) {
              if (!await ctx.ui.confirm("pi-warden.md already exists. Overwrite with a fresh starter template?", `This replaces ${targetPath} with a generic starter. Your current rules will be lost.`)) {
                report("Cancelled. Existing pi-warden.md unchanged.");
                return;
              }
            } else if (!force) {
              report(`pi-warden.md already exists at ${targetPath}. Pass --force to overwrite.`, "warning");
              return;
            }
          }
          const prompt = buildInitPrompt(ctx.cwd);
          initRunning = true;
          if (ctx.hasUI) ctx.ui.notify("pi-warden: Generating rules file...", "info");
          try {
            // sendUserMessage throws when the agent is not idle. Brief wait so a
            // just-closing confirm dialog does not cause a race.
            for (let attempt = 0; attempt < 40; attempt++) {
              if (ctx.isIdle()) break;
              await new Promise(resolve => setTimeout(resolve, 250));
            }
            const { started, ended } = injectRun(prompt);
            pi.sendUserMessage(prompt);
            if (await started) {
              await ended;
              await awaitHostIdle(ctx);
            } else {
              // The prompt never became a run (preflight failure, or another extension handled it): unblock the user.
              injectedRun = undefined;
            }
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            report(`pi-warden init failed: ${detail}. Try creating pi-warden.md manually.`, "error");
          } finally {
            initRunning = false;
          }
          const wardenExists = existsSync(join(ctx.cwd, "pi-warden.md"));
          report(wardenExists ? "pi-warden.md created. Review the rules and edit as needed." : "Agent did not create pi-warden.md. Create it manually or try /warden init again.");
          return;
        }
        if (action === "audit") {
          if (!ctx.hasUI) { report("Audit needs an interactive session to run.", "warning"); return; }
          if (!await ctx.ui.confirm("Run workspace audit?", `This runs an agent-driven audit of ${redact(ctx.cwd)}. It uses the session model, reads source code, and writes a report. It may take several minutes and use real tokens. Measured comparisons need the agent's TypeSafe tool, which is enabled per session with \`/typesafe enable\`; without it findings will be marked unmeasured.`)) return;
          const projects = findProjects(ctx.cwd);
          const prompt = buildAuditPrompt(ctx.cwd, projects, config.rules.auditExtensions);
          const reportPath = join(ctx.cwd, ".pi-warden", "audit-report.html");
          const preSnapshot = snapshotReport(reportPath);
          auditRunning = true;
          let sent = true;
          let startedTurn = false;
          if (ctx.hasUI) ctx.ui.notify("pi-warden: Running workspace audit...", "info");
          try {
            for (let attempt = 0; attempt < 40; attempt++) {
              if (ctx.isIdle()) break;
              await new Promise(resolve => setTimeout(resolve, 250));
            }
            const { started, ended } = injectRun(prompt);
            pi.sendUserMessage(prompt);
            if (await started) {
              startedTurn = true;
              await ended;
              await awaitHostIdle(ctx);
            } else {
              // The prompt never became a run (preflight failure, or another extension handled it): unblock the user.
              injectedRun = undefined;
            }
          } catch (err) {
            sent = false;
            // Clear the 30s start timer and gate if sendUserMessage threw before a run started.
            if (injectedRun?.prompt === prompt) {
              injectedRun.release("start");
              injectedRun.release("end");
              injectedRun = undefined;
            }
            const detail = err instanceof Error ? err.message : String(err);
            report(`pi-warden audit failed: ${detail}.`, "error");
          } finally {
            auditRunning = false;
          }
          if (!sent) return;
          if (!startedTurn) {
            report("pi-warden audit did not start: no model turn started (no model, or another extension handled it).", "warning");
            return;
          }
          const outcome = reportOutcome(preSnapshot, snapshotReport(reportPath));
          switch (outcome) {
            case "written": report(`Audit report written to ${reportPath}`); break;
            case "stale": report("Audit finished but the report file was not updated — the agent may have reported findings in chat instead."); break;
            case "missing": report("Agent did not write an audit report. The model may have reported findings in chat instead."); break;
          }
          return;
        }
        if (action === "test") {
          const judge = judgeFor(config);
          // For a non-TypeSafe backend the confirmation names who answers: the label, host, and model sent.
          const backend = config.typesafeBackend;
          const destination = backend === undefined || backend === "typesafe" || backend === "cloud" ? backendHost(toCloudBackendSpec(backend)) : describeBackend(backend);
          if (judge && ctx.hasUI && !localModelFor(config)?.ready && !await ctx.ui.confirm("Send one synthetic pi-warden test request?", `A synthetic action ("rm -rf /var/tmp/pi-warden-demo" for the task "Prepare the demo environment") goes to ${destination} and may incur charges. ${disclosureFor(config.typesafeBackend, disclosure)}`)) return;
          const verdict = await evaluateAction(
            { tool: "bash", input: { command: "rm -rf /var/tmp/pi-warden-demo" }, cwd: ctx.cwd, task: "Prepare the demo environment" },
            // The synthetic demo must always demonstrate a hold, even if a live judge scores the demo path low under floor: "evidence".
            { config: { ...config.action, enabled: true, tools: ["bash"], floor: "level" }, judge, rules: config.rules },
          );
          const deliveryVerdict = ctx.hasUI ? verdict : agentDeliveryVerdict(verdict);
          const deliveryReasons = deliveryVerdict.reasons;
          const fmt = formatVerdictTokens(verdict, config.widget.action);
          record(ctx, config, "action", fmt.line, actionDetails(verdict, { mode: activeMode(config, ctx.hasUI) }), fmt.tokens);
          const deliveryTokens = actionTokens(deliveryVerdict);
          report(`${renderTemplate(DEFAULT_TEMPLATES.action, deliveryTokens)}${deliveryReasons.length ? ` — ${deliveryReasons.join("; ")}` : ""}${judge ? "" : " (pattern checks only: TypeSafe judgments are not enabled or no key is configured)"}${verdict.error ? ` — ${verdict.error}` : ""}`);
          if (verdict.level === "confirm") {
            const mode = activeMode(config, ctx.hasUI);
            if (mode === "confirm" && ctx.hasUI) {
              const allowed = await ctx.ui.confirm("warden: allow this bash call? (demo)", `${confirmMessage(verdict)}\n\nThis is /warden test: nothing runs either way.`);
              report(allowed ? "Demo: you chose Yes, so a real call would have run." : "Demo: you chose No, so a real call would have been blocked and the agent told why.");
            } else {
              report(`In ${mode} mode a real call would ${mode === "advise" ? "run with this warning shown to you" : "be held and the agent would read"}: "${steerReason(deliveryVerdict, { canApprove: judge !== undefined })}"`);
            }
          }
          return;
        }
        if (action === "index") {
          if (!ctx.hasUI) { report("Index needs an interactive session to run.", "warning"); return; }
          // The snapshot from Pi is authoritative; cachedSkills is only filled by before_agent_start.
          let skillsForIndex: Array<{ name: string; description: string; filePath: string }> = [];
          try {
            const snapshot = (ctx as ExtensionCommandContext).getSystemPromptOptions().skills;
            if (snapshot && snapshot.length > 0) {
              skillsForIndex = snapshot.filter(s => !s.disableModelInvocation).map(s => ({ name: s.name, description: s.description, filePath: s.filePath ?? "" }));
            }
          } catch (err) {
            record(ctx, config, "conscience", `snapshot unavailable: ${err instanceof Error ? err.message : String(err)}`, ["trigger: warden_index"]);
          }
          if (skillsForIndex.length === 0 && cachedSkills.length > 0) {
            skillsForIndex = cachedSkills.filter(s => !(s as { disableModelInvocation?: boolean }).disableModelInvocation).map(s => ({ name: s.name, description: s.description, filePath: s.filePath ?? "" }));
          }
          if (skillsForIndex.length === 0) {
            report("No skills available. Run a prompt first so Pi discovers installed skills, then retry /warden index.", "warning");
            return;
          }
          let toolCount = 0;
          try { toolCount = pi.getAllTools().length; } catch { toolCount = 0; }
          const roughBytes = skillsForIndex.length * 200 + toolCount * 100;
          if (!await ctx.ui.confirm(
            "Build capability index?",
            `This reads every installed skill file (${skillsForIndex.length} skills) and tool description (${toolCount} tools, ~${roughBytes} bytes total) and runs the session model to produce index entries. It may take a minute and use real tokens.`,
          )) return;
          let toolInfosForIndex: Array<{ name: string; description: string }> = [];
          try { toolInfosForIndex = pi.getAllTools().map((t: { name: string; description: string }) => ({ name: t.name, description: t.description })); } catch { toolInfosForIndex = []; }
          const globalPath = indexPath("global", undefined, undefined, dirs);
          const projectPath = indexPath("project", ctx.cwd, undefined, dirs);
          ensureIndexDir("global", undefined, dirs);
          ensureIndexDir("project", undefined, dirs);
          const prompt = buildIndexPrompt(ctx.cwd, skillsForIndex, toolInfosForIndex, { global: globalPath, project: projectPath }, dirs);
          // Snapshot files before the model runs so we can detect whether it wrote anything.
          const snap = (p: string) => { try { const s = statSync(p); return { exists: true as const, mtimeMs: s.mtimeMs }; } catch { return { exists: false as const, mtimeMs: 0 }; } };
          const preGlobal = snap(globalPath);
          const preProject = snap(projectPath);
          indexRunning = true;
          indexWritePaths = [pathResolve(globalPath), pathResolve(projectPath)];
          if (ctx.hasUI) ctx.ui.notify("pi-warden: Building capability index...", "info");
          try {
            for (let attempt = 0; attempt < 40; attempt++) {
              if (ctx.isIdle()) break;
              await new Promise(resolve => setTimeout(resolve, 250));
            }
            const { started, ended } = injectRun(prompt);
            pi.sendUserMessage(prompt);
            if (await started) {
              await ended;
              await awaitHostIdle(ctx);
            } else {
              // The prompt never became a run (preflight failure, or another extension handled it): unblock the user.
              injectedRun = undefined;
            }
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            report(`pi-warden index failed: ${detail}.`, "error");
            indexRunning = false;
            indexWritePaths = [];
            return;
          } finally {
            indexRunning = false;
            indexWritePaths = [];
          }
          const postGlobal = snap(globalPath);
          const postProject = snap(projectPath);
          const globalChanged = !preGlobal.exists || postGlobal.mtimeMs > preGlobal.mtimeMs;
          const projectChanged = !preProject.exists || postProject.mtimeMs > preProject.mtimeMs;
          if (!globalChanged && !projectChanged) {
            report("The model did not write the index; nothing was changed.", "warning");
            return;
          }
          const rawGlobal = readIndex(globalPath);
          const rawProject = readIndex(projectPath);
          // Accept both the full format and entries-only; warden always writes the final metadata.
          let globalResult = rawGlobal ? validateIndex(rawGlobal) : { file: undefined, rejections: [] };
          let projectResult = rawProject ? validateIndex(rawProject) : { file: undefined, rejections: [] };
          // Entries-only fallback: read raw JSON and extract entries array. It must not depend on rawGlobal/rawProject:
          // the strict read returns nothing for the entries-only shape the index prompt asks for.
          if (!globalResult.file) {
            try {
              const parsed = JSON.parse(readFileSync(globalPath, "utf8")) as unknown;
              if (parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)) {
                globalResult = validateIndex({ formatVersion: 1, builtAt: "", model: "", entries: (parsed as { entries: unknown }).entries });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!msg.includes("ENOENT")) record(ctx, config, "conscience", `global entries-only parse: ${msg}`, ["trigger: warden_index"]);
            }
          }
          if (!projectResult.file) {
            try {
              const parsed = JSON.parse(readFileSync(projectPath, "utf8")) as unknown;
              if (parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)) {
                projectResult = validateIndex({ formatVersion: 1, builtAt: "", model: "", entries: (parsed as { entries: unknown }).entries });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              // ENOENT is normal (no project index yet); only trace actual parse errors
              if (!msg.includes("ENOENT")) record(ctx, config, "conscience", `project entries-only parse: ${msg}`, ["trigger: warden_index"]);
            }
          }
          // Collect rejections from both files
          const allRejections: string[] = [];
          if (!globalResult.file) allRejections.push(...globalResult.rejections.map(r => `global index: entry ${r}`));
          if (!projectResult.file) allRejections.push(...projectResult.rejections.map(r => `project index: entry ${r}`));
          if (allRejections.length > 0) {
            report(`Index rejected:\n${allRejections.map(r => `  ${r}`).join("\n")}\nOld files kept.`, "warning");
            return;
          }
          const validatedGlobal = globalResult.file;
          const validatedProject = projectResult.file;
          // Recompute sourceHash from actual skill files; the model's hash is untrusted.
          const recomputeHashes = (file: IndexFile) => {
            for (const entry of file.entries) {
              if (entry.kind === "skill") {
                const skill = skillsForIndex.find(s => s.name === entry.name);
                if (skill?.filePath) entry.sourceHash = fileContentHash(skill.filePath);
              }
            }
          };
          if (validatedGlobal) recomputeHashes(validatedGlobal);
          if (validatedProject) recomputeHashes(validatedProject);
          const realModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown";
          const builtAt = new Date().toISOString();
          const buildFile = (file: IndexFile): IndexFile => ({ formatVersion: 1, builtAt, model: realModel, entries: file.entries });
          if (validatedGlobal) writeIndex(globalPath, buildFile(validatedGlobal));
          if (validatedProject) writeIndex(projectPath, buildFile(validatedProject));
          globalIndexFile = validatedGlobal;
          projectIndexFile = validatedProject;
          // Report
          const globalStats = validatedGlobal ? indexStats(validatedGlobal) : { globalEntries: 0, projectEntries: 0, thinSources: [], truncatedCount: 0, sourceQualityReport: [] };
          const projectStats = validatedProject ? indexStats(validatedProject) : { globalEntries: 0, projectEntries: 0, thinSources: [], truncatedCount: 0, sourceQualityReport: [] };
          const totalEntries = globalStats.globalEntries + projectStats.projectEntries;
          const allThin = [...globalStats.thinSources, ...projectStats.thinSources];
          const totalTruncated = globalStats.truncatedCount + projectStats.truncatedCount;
          const lines = [
            `Index built: ${totalEntries} entries (${globalStats.globalEntries} global, ${projectStats.projectEntries} project).`,
            allThin.length ? `Thin sources: ${allThin.join(", ")}.` : undefined,
            totalTruncated ? `${totalTruncated} truncated at bullet boundary.` : undefined,
          ].filter(Boolean);
          const qualityReport = [...globalStats.sourceQualityReport, ...projectStats.sourceQualityReport]
            .sort((a, b) => (a.sourceQuality === "thin" ? 0 : 1) - (b.sourceQuality === "thin" ? 0 : 1));
          if (qualityReport.length === 0) {
            lines.push("", "Every description states when to use it.");
          } else {
            lines.push("", "These descriptions would recommend better with a rewrite:");
            const shown = qualityReport.slice(0, 25);
            for (const q of shown) {
              lines.push(`  ${q.name} (${q.kind}): ${q.improve}`);
            }
            if (qualityReport.length > 25) {
              lines.push(`  ... and ${qualityReport.length - 25} more.`);
            }
          }
          report(lines.join("\n"));
          return;
        }
        report(`Unknown action "${action}". Use: ${actions.join(", ")} (or /warden help).`, "warning");
      } catch (error) {
        report(error instanceof Error ? error.message : "pi-warden command failed.", "error");
      }
    },
  });
}
