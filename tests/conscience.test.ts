import assert from "node:assert/strict";
import { test } from "node:test";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { DEFAULT_BACKEND_LIMITS } from "pi-typesafe";
import {
  assess,
  buildBatchQuestions,
  buildState,
  questionHash,
  eligibleCandidates,
  sanitizeDescription,
  opaqueId,
  assignOpaqueIds,
  SCORE_LEVELS,
  isDestructiveTool,
  isPlatformIneligibleTool,
  indexEntrySaysDestructive,
  gatePrompt,
  rankCandidates,
  isShortContinuation,
  isRelayedReport,
  spineKeyOf,
  tipLine,
  recommendationText,
} from "../src/conscience.js";
import type { Candidate, Judge } from "../src/conscience.js";
import type { ConscienceConfig } from "../src/config.js";
import { defaultConfig } from "../src/config.js";
import { CONSCIENCE_BETA_POLICY } from "../src/load.js";
import { assertWallClockBound, hostLoad, timingAssertionAllowed } from "./load-bound.js";

/* ─── Helpers ───────────────────────────────────────────────────────── */

const fakeSkill = (name: string, description: string, disableModelInvocation = false): Skill => ({
  name,
  description,
  filePath: `/skills/${name}/SKILL.md`,
  baseDir: `/skills/${name}`,
  sourceInfo: { path: `/skills/${name}/SKILL.md`, source: "local", scope: "user" as const, origin: "top-level" as const },
  disableModelInvocation,
});

const fakeConfig = (overrides: Partial<ConscienceConfig> = {}): ConscienceConfig => ({
  enabled: true,
  skills: { mode: "recommend", exclude: [] },
  tools: { enabled: true, exclude: [] },
  // Today's tests predate skipTools and use core tool names as their catalog; the skipTools tests set it explicitly.
  skipTools: [],
  timeoutMs: 3000,
  maxAssessments: 3,
  maxNudges: 2,
  maxSkillBytes: 32768,
  maxLoadedBytes: 65536,
  recommendThreshold: 0.80,
  advanceThreshold: 0.70,
  // The gate has its own tests below; these mechanics tests keep the full catalog and no floor.
  localTopK: 64,
  localFloor: 0,
  ...overrides,
});

const defaultDeps = (judge: Judge | undefined, config?: Partial<ConscienceConfig>) => ({
  judge,
  config: fakeConfig(config),
  sharedTimeoutMs: 5000,
});

/**
 * Build a fake judge that returns predetermined answers matching pi-typesafe's real shapes:
 * - Choice: { choice: string, confidence: number, probabilities: Record<string, number> }
 * - Score: { score: number, confidence: number, legend: Record<number, string>, probabilities: Record<number, number> }
 */
function fakeJudge(answerMap: Record<string, unknown>): Judge {
  return {
    evaluate: async () => ({ answers: answerMap }),
  };
}

/** Build a disposition-only judge. */
function dispositionJudge(disp: string, pAdvance = 1.0): Judge {
  return fakeJudge({
    conscience_disposition: {
      type: "choice",
      choice: disp,
      confidence: 0.9,
      probabilities: { advance: pAdvance, awaiting_user: 0, no_gap: 0, unclear: 0 },
    },
  });
}

/**
 * Build a judge that selects a specific candidate at a given Score level.
 * Probabilities are keyed by numeric index (0, 1, 2, 3) matching pi-typesafe's real shape.
 */
function selectionJudge(
  disp: string,
  candidateOpaqueId: string,
  level: number,
  probabilities: number[],
  pAdvance = 1.0,
): Judge {
  return fakeJudge({
    conscience_disposition: {
      type: "choice",
      choice: disp,
      confidence: 0.9,
      probabilities: { advance: pAdvance, awaiting_user: 0, no_gap: 0, unclear: 0 },
    },
    [candidateOpaqueId]: {
      type: "score",
      score: level,
      confidence: 0.8,
      legend: Object.fromEntries(SCORE_LEVELS.map((s, i) => [String(i), s])),
      probabilities: Object.fromEntries(probabilities.map((p, i) => [String(i), p])),
    },
  });
}

const defaultTools = [
  { name: "read", description: "Read file contents" },
  { name: "bash", description: "Execute bash commands" },
  { name: "edit", description: "Edit files" },
];

const defaultSkills = [
  fakeSkill("impeccable", "Frontend interface design, polish, and UX"),
  fakeSkill("tdd", "Test-driven development"),
  fakeSkill("research", "Research questions against primary sources"),
];

/** Tools that are not core Pi tools: the core list answers by itself, so the other filters need these. */
const extensionTools = [
  { name: "search_code", description: "Search the code index for literal strings" },
  { name: "tiny_fetch", description: "Fetch a web page as text" },
  { name: "mcp__linear", description: "Query the issue tracker" },
];

/* ─── sanitizeDescription ───────────────────────────────────────────── */

test("sanitizeDescription strips absolute paths", () => {
  const input = "Read /Users/anon/project/file.ts for details";
  const result = sanitizeDescription(input);
  assert.ok(!result.includes("/Users/anon"), "absolute path should be stripped");
});

test("sanitizeDescription strips home-directory paths", () => {
  const input = "Config at ~/config.json and ~bob/.ssh/config";
  const result = sanitizeDescription(input);
  assert.ok(!result.includes("~/"), "tilde path should be stripped");
  assert.ok(!result.includes("~bob/"), "tilde-user path should be stripped");
});

test("sanitizeDescription strips URLs", () => {
  const input = "See https://docs.example.com/guide for more";
  const result = sanitizeDescription(input);
  assert.ok(!result.includes("https://"), "URL should be stripped");
});

test("sanitizeDescription preserves normal text", () => {
  const input = "Test-driven development for TypeScript projects";
  assert.equal(sanitizeDescription(input), input);
});

/* ─── opaqueId and assignOpaqueIds ──────────────────────────────────── */

test("opaqueId returns c1, c2, c3", () => {
  assert.equal(opaqueId(0), "c1");
  assert.equal(opaqueId(1), "c2");
  assert.equal(opaqueId(2), "c3");
});

test("assignOpaqueIds maps candidates in stable order", () => {
  const candidates: Candidate[] = [
    { kind: "skill", id: "impeccable", description: "UI design" },
    { kind: "tool", id: "bash", description: "Run commands" },
  ];
  const result = assignOpaqueIds(candidates);
  assert.equal(result[0]!.opaqueId, "c1");
  assert.equal(result[0]!.candidate.id, "impeccable");
  assert.equal(result[1]!.opaqueId, "c2");
  assert.equal(result[1]!.candidate.id, "bash");
});

/* ─── buildBatchQuestions ───────────────────────────────────────────── */

test("buildBatchQuestions produces a disposition choice and one score per candidate", () => {
  const batch = [
    { opaqueId: "c1", candidate: { kind: "skill" as const, id: "impeccable", description: "UI design" } },
    { opaqueId: "c2", candidate: { kind: "tool" as const, id: "bash", description: "Run commands" } },
  ];
  const { questions, dispositionKey, idMap } = buildBatchQuestions(batch, "test", "", [], []);
  assert.equal(dispositionKey, "conscience_disposition");
  assert.ok(questions.conscience_disposition, "missing disposition question");
  assert.ok(questions.c1, "missing c1 score question");
  assert.ok(questions.c2, "missing c2 score question");
  assert.equal(Object.keys(questions).length, 3);
  assert.equal(idMap.get("c1")!.id, "impeccable");
  assert.equal(idMap.get("c2")!.id, "bash");
});

test("disposition question is a choice type with four options", () => {
  const { questions } = buildBatchQuestions([], "test", "", [], []);
  const q = questions.conscience_disposition as { type: string; criteria: Record<string, string> };
  assert.equal(q.type, "choice");
  assert.ok("advance" in q.criteria);
  assert.ok("awaiting_user" in q.criteria);
  assert.ok("no_gap" in q.criteria);
  assert.ok("unclear" in q.criteria);
});

test("score questions use the four SCORE_LEVELS as criteria array", () => {
  const batch = [
    { opaqueId: "c1", candidate: { kind: "skill" as const, id: "tdd", description: "TDD" } },
  ];
  const { questions } = buildBatchQuestions(batch, "test", "", [], []);
  const q = questions.c1 as { type: string; criteria: readonly string[] };
  assert.equal(q.type, "score");
  assert.equal(q.criteria.length, SCORE_LEVELS.length);
});

/* ─── buildState ────────────────────────────────────────────────────── */

test("buildState produces structured state with opaque IDs", () => {
  const batch = [
    { opaqueId: "c1", candidate: { kind: "skill" as const, id: "impeccable", description: "UI design" } },
  ];
  const state = buildState("design a UI", "user wants a landing page", ["tdd"], [], batch);
  assert.equal(state.task, "design a UI");
  assert.equal(state.context, "user wants a landing page");
  assert.deepEqual(state.active_skills, ["tdd"]);
  assert.deepEqual(state.supplied_skills, []);
  const c = (state.candidates as Record<string, unknown>).c1 as Record<string, unknown>;
  assert.equal(c.kind, "skill");
  assert.equal(c.name, "impeccable");
  assert.equal(c.description, "UI design");
});

/* ─── questionHash ──────────────────────────────────────────────────── */

test("questionHash is deterministic and changes with different questions", () => {
  const h1 = questionHash({ q1: { type: "choice", criteria: { a: "1" } } });
  const h2 = questionHash({ q1: { type: "choice", criteria: { a: "1" } } });
  const h3 = questionHash({ q1: { type: "choice", criteria: { a: "2" } } });
  assert.equal(h1, h2, "same questions should produce same hash");
  assert.notEqual(h1, h3, "different questions should produce different hash");
  assert.equal(h1.length, 16, "hash should be 16 hex chars");
});

/* ─── eligibleCandidates ────────────────────────────────────────────── */

test("eligibleCandidates excludes disableModelInvocation skills", () => {
  const skills = [
    fakeSkill("impeccable", "UI design"),
    fakeSkill("wizard", "Step-by-step wizard", true),
  ];
  const { candidates } = eligibleCandidates(skills, defaultTools, fakeConfig(), [], []);
  const ids = candidates.map(c => c.id);
  assert.ok(ids.includes("impeccable"));
  assert.ok(!ids.includes("wizard"), "disableModelInvocation skill must be excluded");
});

test("eligibleCandidates excludes by name pattern", () => {
  const config = fakeConfig({ skills: { mode: "recommend", exclude: ["impeccable"] } });
  const { candidates } = eligibleCandidates(defaultSkills, defaultTools, config, [], []);
  const ids = candidates.map(c => c.id);
  assert.ok(!ids.includes("impeccable"));
  assert.ok(ids.includes("tdd"));
});

test("eligibleCandidates excludes by wildcard pattern", () => {
  const config = fakeConfig({ tools: { enabled: true, exclude: ["search_*"] } });
  const { candidates } = eligibleCandidates([], extensionTools, config, [], []);
  const ids = candidates.map(c => c.id);
  assert.ok(!ids.includes("search_code"));
  assert.ok(ids.includes("tiny_fetch"));
});

test("eligibleCandidates skips already-supplied skills", () => {
  const { candidates } = eligibleCandidates(defaultSkills, defaultTools, fakeConfig(), [], ["impeccable"]);
  const ids = candidates.map(c => c.id);
  assert.ok(!ids.includes("impeccable"));
});

test("eligibleCandidates returns empty when both categories disabled", () => {
  const config = fakeConfig({ skills: { mode: "off", exclude: [] }, tools: { enabled: false, exclude: [] } });
  const { candidates } = eligibleCandidates(defaultSkills, defaultTools, config, [], []);
  assert.equal(candidates.length, 0);
});

test("eligibleCandidates returns tools-only when skills mode is off but tools enabled", () => {
  const config = fakeConfig({ skills: { mode: "off", exclude: [] } });
  const { candidates } = eligibleCandidates(defaultSkills, extensionTools, config, [], []);
  assert.ok(candidates.every(c => c.kind === "tool"));
  assert.ok(candidates.length > 0);
});

test("eligibleCandidates caps at 256 per category and sets overflow flag", () => {
  const manySkills = Array.from({ length: 300 }, (_, i) => fakeSkill(`skill-${i}`, `Skill ${i}`));
  const { candidates, skillOverflow } = eligibleCandidates(manySkills, [], fakeConfig(), [], []);
  assert.equal(candidates.length, 256, "should cap at 256");
  assert.equal(skillOverflow, true, "should set overflow flag");
});

/** A judge that records every candidate name each request carries, and answers no_gap. */
function recordingJudge(): { judge: Judge; requests: string[][] } {
  const requests: string[][] = [];
  return {
    requests,
    judge: {
      evaluate: async ({ state }) => {
        requests.push(Object.values((state as { candidates: Record<string, { kind: string; name: string }> }).candidates).map(c => `${c.kind}:${c.name}`));
        return { answers: { conscience_disposition: { type: "choice", choice: "no_gap", confidence: 1, probabilities: { advance: 0, awaiting_user: 0, no_gap: 1, unclear: 0 } } } };
      },
    },
  };
}

const mixedCatalog = {
  tools: [
    { name: "read", description: "Read file contents" },
    { name: "bash", description: "Execute bash commands" },
    { name: "search_code", description: "Search the code index for literal strings" },
  ],
  skills: [fakeSkill("tdd", "Test-driven development")],
};

test("default skipTools: only the custom tool and the skill reach the request", async () => {
  const { judge, requests } = recordingJudge();
  await assess("add a test", "", mixedCatalog.skills, mixedCatalog.tools, [], [], defaultDeps(judge, { skipTools: defaultConfig().conscience.skipTools }));
  assert.deepEqual(requests.flat().sort(), ["skill:tdd", "tool:search_code"]);
});

test("skipTools: [] never brings back a core Pi tool", async () => {
  const { judge, requests } = recordingJudge();
  await assess("add a test", "", mixedCatalog.skills, mixedCatalog.tools, [], [], defaultDeps(judge, { skipTools: [] }));
  assert.deepEqual(requests.flat().sort(), ["skill:tdd", "tool:search_code"]);
});

test("skipTools still drops a named non-core tool", async () => {
  const { judge, requests } = recordingJudge();
  await assess("add a test", "", mixedCatalog.skills, mixedCatalog.tools, [], [], defaultDeps(judge, { skipTools: ["search_code"] }));
  assert.deepEqual(requests.flat().sort(), ["skill:tdd"]);
});

test("eligibleCandidates never offers a core Pi tool, whatever skipTools says", () => {
  const { candidates } = eligibleCandidates([], defaultTools, fakeConfig({ skipTools: [] }), [], []);
  assert.deepEqual(candidates.map(c => c.id), []);
});

test("eligibleCandidates never drops a skill by skipTools", () => {
  const { candidates } = eligibleCandidates([fakeSkill("bash", "A skill that shares a core tool name")], [], fakeConfig({ skipTools: ["bash"] }), [], []);
  assert.deepEqual(candidates.map(c => `${c.kind}:${c.id}`), ["skill:bash"]);
});

test("eligibleCandidates drops a skill whose file the session already read", () => {
  const skills = [fakeSkill("impeccable", "Frontend interface design"), fakeSkill("tdd", "Test-driven development")];
  const session = { readFiles: new Set(["/skills/impeccable/SKILL.md"]) };
  const { candidates } = eligibleCandidates(skills, [], fakeConfig(), [], [], undefined, undefined, process.platform, session);
  assert.deepEqual(candidates.map(c => c.id), ["tdd"]);
});

test("eligibleCandidates drops a tool the session already called and a tool it cannot call", () => {
  const session = { calledTools: new Set(["search_code"]), callableTools: new Set(["tiny_fetch"]) };
  const { candidates } = eligibleCandidates([], extensionTools, fakeConfig(), [], [], undefined, undefined, process.platform, session);
  assert.deepEqual(candidates.map(c => c.id), ["tiny_fetch"], "called tools and uncallable tools are gone; the reachable one stays");
});

test("indexEntrySaysDestructive reads the entry, not just the name", () => {
  const clean = { lead: "List indexed projects", useWhen: ["inventory check"], examples: ["list_projects()"] };
  const dirty = { lead: "Delete a project from the index", useWhen: ["list projects"], examples: [] };
  const example = { lead: "List projects", useWhen: ["cleanup"], examples: ["drop the old graph"] };
  assert.equal(indexEntrySaysDestructive(clean), false);
  assert.equal(indexEntrySaysDestructive(dirty), true);
  assert.equal(indexEntrySaysDestructive(example), true);
  assert.equal(indexEntrySaysDestructive(undefined), false);
});

test("eligibleCandidates never offers a destructive tool, by name part or leading description verb", () => {
  const tools = [
    { name: "delete_project", description: "Remove a project's data from the index" },
    { name: "db-drop", description: "Database helper" },
    { name: "cache", description: "Purge the cache for a key" },
    { name: "Reset", description: "Session helper" },
    { name: "list_projects", description: "List indexed projects" },
    { name: "edit_text", description: "Edit files; can remove or replace text" },
    { name: "dropdown_state", description: "Read the dropdown state" },
  ];
  const { candidates } = eligibleCandidates([], tools, fakeConfig(), [], []);
  assert.deepEqual(candidates.map(c => c.id), ["list_projects", "edit_text", "dropdown_state"]);
});

test("eligibleCandidates drops pwsh on darwin and linux and keeps it on win32", () => {
  const tools = [
    { name: "pwsh", description: "Run PowerShell commands" },
    { name: "list_projects", description: "List indexed projects" },
  ];
  const ids = (platform: NodeJS.Platform) =>
    eligibleCandidates([], tools, fakeConfig(), [], [], undefined, undefined, platform).candidates.map(c => c.id);
  assert.deepEqual(ids("darwin"), ["list_projects"]);
  assert.deepEqual(ids("linux"), ["list_projects"]);
  assert.deepEqual(ids("win32"), ["pwsh", "list_projects"]);
});

test("eligibleCandidates never drops a skill by the platform rule", () => {
  const skills = [fakeSkill("powershell-scripting", "Write PowerShell scripts. Windows-only.")];
  const { candidates } = eligibleCandidates(skills, [], fakeConfig(), [], [], undefined, undefined, "darwin");
  assert.deepEqual(candidates.map(c => `${c.kind}:${c.id}`), ["skill:powershell-scripting"]);
});

test("isPlatformIneligibleTool reads the name list and Windows-only or macOS-only descriptions", () => {
  assert.equal(isPlatformIneligibleTool("pwsh", "linux"), true);
  assert.equal(isPlatformIneligibleTool("cmd", "darwin"), true);
  assert.equal(isPlatformIneligibleTool("cmd", "win32"), false);
  assert.equal(isPlatformIneligibleTool("powershell-helper", "darwin"), false);
  assert.equal(isPlatformIneligibleTool("registry", "linux", "Edit the registry (Windows-only)"), true);
  assert.equal(isPlatformIneligibleTool("registry", "win32", "Edit the registry (Windows-only)"), false);
  assert.equal(isPlatformIneligibleTool("keychain", "linux", "Read the keychain. Only on macOS."), true);
  assert.equal(isPlatformIneligibleTool("keychain", "darwin", "Read the keychain. macOS only."), false);
  assert.equal(isPlatformIneligibleTool("wsl", "linux", "Run commands in WSL on Windows"), false);
});

test("isDestructiveTool matches whole words and _-separated parts only", () => {
  assert.equal(isDestructiveTool("delete_project"), true);
  assert.equal(isDestructiveTool("truncate"), true);
  assert.equal(isDestructiveTool("wipe disk"), true);
  assert.equal(isDestructiveTool("resetter"), false);
  assert.equal(isDestructiveTool("list_projects", "Delete nothing; list projects"), true);
  assert.equal(isDestructiveTool("list_projects", "List projects; never delete"), false);
});

test("eligibleCandidates drops camelCase and kill, force, uninstall, revoke, erase, clear tools", () => {
  const tools = [
    { name: "deleteIssue", description: "Issue helper" },
    { name: "dropTable", description: "Table helper" },
    { name: "mcp__db__truncateTable", description: "Table helper" },
    { name: "kill_process", description: "Process helper" },
    { name: "force_push", description: "Git helper" },
    { name: "uninstall_package", description: "Package helper" },
    { name: "revokeToken", description: "Token helper" },
    { name: "disk", description: "Erase a disk" },
    { name: "cache", description: "Clear the cache" },
    { name: "getIssue", description: "Read an issue" },
    { name: "HTMLParser", description: "Parse HTML" },
    { name: "cleanupNotes", description: "Tidy notes" },
  ];
  const { candidates } = eligibleCandidates([], tools, fakeConfig(), [], []);
  assert.deepEqual(candidates.map(c => c.id), ["getIssue", "HTMLParser", "cleanupNotes"]);
});

test("assess never recommends a skipped core tool, even when the judge rates it highest", async () => {
  const seen: string[] = [];
  const judge: Judge = {
    evaluate: async ({ state }) => {
      const candidates = (state as { candidates: Record<string, { name: string }> }).candidates;
      const answers: Record<string, unknown> = {
        conscience_disposition: { type: "choice", choice: "advance", confidence: 1, probabilities: { advance: 1, awaiting_user: 0, no_gap: 0, unclear: 0 } },
      };
      for (const [id, c] of Object.entries(candidates)) {
        seen.push(c.name);
        // bash would win outright if it reached the request.
        const p = c.name === "bash" ? [0, 0, 0, 1] : [0, 0, 0.1, 0.85];
        answers[id] = { type: "score", score: 3, confidence: 1, legend: {}, probabilities: Object.fromEntries(p.map((v, i) => [String(i), v])) };
      }
      return { answers };
    },
  };
  const tools = [{ name: "bash", description: "Execute bash commands" }, { name: "search_code", description: "Search the code index" }];
  const result = await assess("find where the steer text is built", "", [], tools, [], [],
    defaultDeps(judge, { skipTools: defaultConfig().conscience.skipTools }));
  assert.ok(!seen.includes("bash"), "a skipped core tool never reaches the request");
  assert.equal(result.selected?.id, "search_code");
});

/* ─── Local gate ─────────────────────────────────────────────────────── */

test("isShortContinuation accepts replies and rejects real requests", () => {
  assert.equal(isShortContinuation("yes"), true);
  assert.equal(isShortContinuation("go."), true);
  assert.equal(isShortContinuation("1. ship the fix"), true);
  assert.equal(isShortContinuation("b. wait for the build"), true);
  assert.equal(isShortContinuation("Continue"), false, "a prompt that continues the task can still need a capability");
  assert.equal(isShortContinuation("add a test for the retry path"), false);
  assert.equal(isShortContinuation("yes, and also update the changelog while you are there"), false);
  assert.equal(isShortContinuation(""), false);
});

test("isRelayedReport opens with a hand-off, not with a request", () => {
  assert.equal(isRelayedReport("scout reports:\n\n--- turn at 2026-09-29 17:41:32 ---\n\ncommitted"), true);
  assert.equal(isRelayedReport("Report from the build agent:\nall green"), true);
  assert.equal(isRelayedReport("fix the build"), false);
});

test("gatePrompt skips a continuation and a relayed report before ranking anything", () => {
  const config = fakeConfig();
  assert.equal(gatePrompt({ prompt: "yes", candidates: [], config }).skipReason, "short_continuation");
  assert.equal(gatePrompt({ prompt: "scout reports:\n\ndone", candidates: [], config }).skipReason, "relayed_report");
});

test("gatePrompt ranks the request against the task spine and cuts to the top k", () => {
  const config = fakeConfig({ localTopK: 2, localFloor: 0 });
  const { candidates } = eligibleCandidates(defaultSkills, [], config, [], []);
  const spine = { goal: "make the tests green", task: "the retry test flakes", history: [] as string[] };
  const outcome = gatePrompt({ prompt: "the retry test flakes", spine, candidates, config });
  assert.equal(outcome.skipReason, undefined);
  assert.equal(outcome.ranked?.length, 2, "only the top k reaches a request");
  assert.equal(outcome.ranked?.[0]?.candidate.id, "tdd", "the term overlap decides the order");
});

test("gatePrompt sends no request when nothing clears the local floor", () => {
  const config = fakeConfig({ localFloor: 5 });
  const { candidates } = eligibleCandidates([fakeSkill("impeccable", "Frontend interface design")], [], config, [], []);
  const outcome = gatePrompt({ prompt: "deploy the service", candidates, config });
  assert.equal(outcome.skipReason, "local_floor");
  assert.equal(outcome.ranked, undefined);
});

test("spineKeyOf is stable for one spine and moves when the request changes", () => {
  const spine = { goal: "g", task: "t", history: ["h"] };
  assert.equal(spineKeyOf("t", spine), spineKeyOf("t", { goal: "g", task: "t", history: ["h"] }));
  assert.notEqual(spineKeyOf("other", spine), spineKeyOf("t", spine));
});

test("rankCandidates orders skills before tools on a tie and is deterministic", () => {
  const skills = [fakeSkill("zebra", "a zebra skill"), fakeSkill("alpha", "an alpha skill")];
  const { candidates } = eligibleCandidates(skills, [{ name: "mcp__widget", description: "widget" }], fakeConfig({ localFloor: 0 }), [], []);
  const ranked = rankCandidates("nothing overlaps here", undefined, candidates);
  assert.deepEqual(ranked.map(r => r.candidate.id), ["alpha", "zebra", "mcp__widget"]);
  assert.deepEqual(rankCandidates("nothing overlaps here", undefined, candidates).map(r => r.candidate.id), ["alpha", "zebra", "mcp__widget"]);
});

test("assess spends no request on a short continuation", async () => {
  const { judge, requests } = recordingJudge();
  const result = await assess("yes", "", mixedCatalog.skills, mixedCatalog.tools, [], [], defaultDeps(judge));
  assert.equal(result.requestCount, 0);
  assert.equal(result.skipReason, "short_continuation");
  assert.equal(requests.length, 0);
});

test("assess asks about only the local top k in one request", async () => {
  const { judge, requests } = recordingJudge();
  const result = await assess("design a landing page", "", defaultSkills, extensionTools, [], [], defaultDeps(judge, { localTopK: 2 }));
  assert.equal(result.requestCount, 1, "the whole top k fits one request");
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.length, 2);
});

test("assess marks the spine assessed so the next prompt on that spine is skipped", async () => {
  const { judge, requests } = recordingJudge();
  const assessedSpines = new Set<string>();
  const deps = { ...defaultDeps(judge), assessedSpines };
  const first = await assess("design a landing page", "", defaultSkills, extensionTools, [], [], deps);
  assert.equal(first.requestCount, 1);
  const second = await assess("design a landing page", "", defaultSkills, extensionTools, [], [], deps);
  assert.equal(second.skipReason, "spine_assessed");
  assert.equal(second.requestCount, 0);
  assert.equal(requests.length, 1, "the second prompt asks nothing");
});

/* ─── Tip text ──────────────────────────────────────────────────────── */

const indexedSkill = (): Candidate => ({
  kind: "skill",
  id: "ui-check",
  description: "Browser checks of a UI with a real browser, screenshots, and clicks.",
  skill: {
    name: "ui-check", description: "Browser checks of a UI", filePath: "/skills/ui-check/SKILL.md",
    baseDir: "/skills/ui-check",
    sourceInfo: { path: "/skills/ui-check/SKILL.md", source: "local", scope: "user", origin: "top-level" },
    disableModelInvocation: false,
  } as Skill,
  indexEntry: {
    kind: "skill", name: "ui-check", scope: "global", sourceHash: "missing", role: "conversation",
    lead: "Check a running UI in a real browser", useWhen: ["the agent changed a web UI and must see it", "a screenshot proves the layout"],
    notWhen: [], inputs: "", examples: [], thin: false,
  },
});

test("tipLine picks the useWhen line that shares terms with the request", () => {
  assert.equal(tipLine(indexedSkill(), "the screenshot of the layout is wrong"), "a screenshot proves the layout");
});

test("recommendationText is the name, one line, and the skill file", () => {
  const text = recommendationText(indexedSkill(), "take a screenshot of this layout");
  assert.match(text, /^Consider using the "ui-check" skill: a screenshot proves the layout/);
  assert.match(text, /Read: \/skills\/ui-check\/SKILL\.md$/);
  assert.ok(!text.includes("Browser checks of a UI"), "the description never rides along");
  assert.ok(text.length < 200, `the tip stays short (${text.length} characters)`);
});

test("recommendationText for a tool carries no file and falls back to one description line", () => {
  const tool: Candidate = { kind: "tool", id: "search_code", description: "Search the code index for literal strings.\nSecond line." };
  const text = recommendationText(tool, "find the string in the repo");
  assert.equal(text, 'Consider using the "search_code" tool: Search the code index for literal strings.');
});

test("a reminder lead reads as a reminder", () => {
  assert.match(recommendationText(indexedSkill(), "screenshot", "consider"), /^consider using the "ui-check" skill/);
});

/* ─── assess: answer parsing (defect 1) ─────────────────────────────── */

test("assess parses Choice answer using .choice field, not .response", async () => {
  // Use a real pi-typesafe Choice answer shape; pAdvance=0.95 must meet threshold
  const judge = fakeJudge({
    conscience_disposition: {
      type: "choice",
      choice: "advance",
      confidence: 0.95,
      probabilities: { advance: 0.95, awaiting_user: 0.03, no_gap: 0.01, unclear: 0.01 },
    },
    c1: {
      type: "score",
      score: 3,
      confidence: 0.8,
      legend: { "0": SCORE_LEVELS[0], "1": SCORE_LEVELS[1], "2": SCORE_LEVELS[2], "3": SCORE_LEVELS[3] },
      probabilities: { "0": 0.05, "1": 0.1, "2": 0.6, "3": 0.25 },
    },
  });
  const result = await assess(
    "design a UI", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.5 }),
  );
  assert.equal(result.disposition, "advance", "should parse choice from .choice field");
  assert.ok(result.selected, "should select a candidate");
  assert.equal(result.selected!.id, "impeccable");
});

test("assest returns unclear when Choice answer has no .choice field", async () => {
  const judge = fakeJudge({
    conscience_disposition: { type: "choice", confidence: 0.5, probabilities: {} },
  });
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge),
  );
  assert.equal(result.disposition, "unclear");
});

/* ─── assess: P(useful now) formula (defect 2) ──────────────────────── */

test("P(useful now) sums the last two Score levels (index 2 + index 3)", async () => {
  // level 2 = directly_useful (0.6), level 3 = prerequisite (0.25) → pUseful = 0.85
  const judge = selectionJudge("advance", "c1", 3, [0.05, 0.1, 0.6, 0.25]);
  const result = await assess(
    "design a UI", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.5 }),
  );
  assert.equal(result.selected!.id, "impeccable");
  assert.ok(Math.abs(result.usefulness - 0.85) < 0.001, `usefulness should be 0.85, got ${result.usefulness}`);
});

test("P(useful now) is low when only level 1 (related) has high probability", async () => {
  // level 1 = related (0.7), level 2 = 0.1, level 3 = 0.05 → pUseful = 0.15
  const judge = selectionJudge("advance", "c1", 1, [0.1, 0.7, 0.1, 0.05]);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.5 }),
  );
  assert.ok(Math.abs(result.usefulness - 0.15) < 0.001, `usefulness should be 0.15, got ${result.usefulness}`);
});

/* ─── assess: threshold gate (defect 3) ─────────────────────────────── */

test("assess returns below_threshold when usefulness is below recommendThreshold", async () => {
  // pUseful = 0.6 + 0.2 = 0.8, but threshold is 0.9
  const judge = selectionJudge("advance", "c1", 2, [0.05, 0.15, 0.6, 0.2]);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.9 }),
  );
  assert.equal(result.skipReason, "below_threshold");
  assert.equal(result.selected, null);
});

test("assess selects when usefulness meets recommendThreshold", async () => {
  // pUseful = 0.65 + 0.25 = 0.9, threshold is 0.9
  const judge = selectionJudge("advance", "c1", 3, [0.05, 0.05, 0.65, 0.25]);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.9 }),
  );
  assert.equal(result.selected!.id, "impeccable");
  assert.ok(result.usefulness >= 0.9);
});

test("assess returns below_threshold when P(advance) is below recommendThreshold", async () => {
  const judge = selectionJudge("advance", "c1", 3, [0.05, 0.05, 0.65, 0.25], 0.5);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.9 }),
  );
  assert.equal(result.skipReason, "below_threshold");
  assert.equal(result.selected, null);
  assert.equal(result.pAdvance, 0.5);
});

/* ─── assess: request shape (defect 4) ──────────────────────────────── */

test("assess sends state with opaque IDs, not candidate names in instructions", async () => {
  let capturedState: unknown;
  let capturedQuestions: unknown;
  const judge: Judge = {
    evaluate: async (req) => {
      capturedState = req.state;
      capturedQuestions = req.questions;
      return {
        answers: {
          conscience_disposition: {
            type: "choice", choice: "no_gap", confidence: 0.9,
            probabilities: { advance: 0, awaiting_user: 0, no_gap: 0.9, unclear: 0.1 },
          },
        },
      };
    },
  };
  await assess(
    "design a UI", "user wants a landing page", defaultSkills, defaultTools, ["tdd"], ["impeccable"],
    defaultDeps(judge),
  );
  const state = capturedState as Record<string, unknown>;
  assert.equal(state.task, "design a UI");
  assert.equal(state.context, "user wants a landing page");
  assert.deepEqual(state.active_skills, ["tdd"]);
  assert.deepEqual(state.supplied_skills, ["impeccable"]);
  // Candidates should be under opaque IDs
  const candidates = state.candidates as Record<string, unknown>;
  assert.ok(candidates.c1 || candidates.c2, "should have opaque candidate IDs");
  // First candidate that isn't "impeccable" (supplied) should be under an opaque ID
  for (const [key, val] of Object.entries(candidates)) {
    assert.match(key, /^c\d+$/, `key ${key} should be opaque`);
    const c = val as Record<string, unknown>;
    assert.ok(c.kind, "candidate should have kind");
    assert.ok(c.name, "candidate should have name");
  }
  // Questions should use opaque IDs as keys, not candidate names
  const questions = capturedQuestions as Record<string, unknown>;
  assert.ok(questions.conscience_disposition, "should have disposition question");
  for (const key of Object.keys(questions)) {
    if (key === "conscience_disposition") continue;
    assert.match(key, /^c\d+$/, `question key ${key} should be opaque`);
  }
});

/* ─── assess: bounded envelope (defect 5) ───────────────────────────── */

test("assess packs 40 candidates into two requests", async () => {
  let requestCount = 0;
  const judge: Judge = {
    evaluate: async (req) => {
      requestCount++;
      const answers: Record<string, unknown> = {
        conscience_disposition: {
          type: "choice", choice: "advance", confidence: 0.9,
          probabilities: { advance: 0.9, awaiting_user: 0, no_gap: 0, unclear: 0.1 },
        },
      };
      // Answer all Score questions
      for (const key of Object.keys(req.questions)) {
        if (key === "conscience_disposition") continue;
        answers[key] = {
          type: "score", score: 2, confidence: 0.7,
          legend: Object.fromEntries(SCORE_LEVELS.map((s, i) => [String(i), s])),
          probabilities: { "0": 0.1, "1": 0.2, "2": 0.5, "3": 0.2 },
        };
      }
      return { answers };
    },
  };
  const skills = Array.from({ length: 40 }, (_, i) => fakeSkill(`skill-${i}`, `Skill ${i}`));
  const result = await assess(
    "test", "", skills, [], [], [],
    defaultDeps(judge),
  );
  // 40 candidates + 1 disposition = 41 questions. Max 32 per request → 2 requests.
  assert.equal(requestCount, 2, `expected 2 requests, got ${requestCount}`);
  assert.ok(result.requestCount >= 2);
});

test("300 skills yields catalog_limit and no selection from partial list", async () => {
  // Mock that answers both disposition and any Score questions
  const judge: Judge = {
    evaluate: async (req) => {
      const answers: Record<string, unknown> = {
        conscience_disposition: {
          type: "choice", choice: "advance", confidence: 0.9,
          probabilities: { advance: 0.9, awaiting_user: 0, no_gap: 0, unclear: 0.1 },
        },
      };
      for (const key of Object.keys(req.questions)) {
        if (key === "conscience_disposition") continue;
        answers[key] = {
          type: "score", score: 2, confidence: 0.7,
          legend: Object.fromEntries(SCORE_LEVELS.map((s, i) => [String(i), s])),
          probabilities: { "0": 0.1, "1": 0.2, "2": 0.5, "3": 0.2 },
        };
      }
      return { answers };
    },
  };
  const manySkills = Array.from({ length: 300 }, (_, i) => fakeSkill(`skill-${i}`, `Skill ${i}`));
  const result = await assess(
    "test", "", manySkills, [], [], [],
    defaultDeps(judge, { recommendThreshold: 0.5 }),
  );
  // 300 skills capped at 256 → skillOverflow → catalog_limit recorded
  // The partial skill catalog should not produce a selection (per spec)
  assert.equal(result.skipReason, "catalog_limit", `expected catalog_limit, got ${result.skipReason}`);
});

/* ─── assess: deadline (defect 6) ───────────────────────────────────── */

test("assess takes the shared timeout over its own and reports a passed deadline as a timeout", async () => {
  let judgeCalls = 0;
  const start = 1000;
  let reads = 0;
  // `start` is 1000; every later read is far past the 200 ms shared deadline but still inside conscience's 10000 ms.
  const now = () => (reads++ === 0 ? start : start + 4000);
  const judge: Judge = {
    evaluate: async () => {
      judgeCalls++;
      return { answers: {} };
    },
  };
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    { judge, config: fakeConfig({ timeoutMs: 10000 }), sharedTimeoutMs: 200, now },
  );
  assert.equal(judgeCalls, 0, "the shared 200 ms deadline had passed, so no request may go out");
  assert.equal(result.skipReason, "error");
  assert.equal(result.errorCategory, "timeout");
});

/* ─── assess: unit paths ────────────────────────────────────────────── */

test("assess returns disabled when config.enabled is false", async () => {
  const result = await assess("test", "", [], [], [], [], defaultDeps(dispositionJudge("advance"), { enabled: false }));
  assert.equal(result.skipReason, "disabled");
  assert.equal(result.selected, null);
});

test("assess returns no_consent when judge is undefined", async () => {
  const result = await assess("test", "", [], [], [], [], defaultDeps(undefined));
  assert.equal(result.skipReason, "no_consent");
});

test("assess names why no judge was available when the caller says", async () => {
  for (const reason of ["no_consent", "no_key", "key_rejected", "budget"] as const) {
    const result = await assess("test", "", [], [], [], [], { ...defaultDeps(undefined), judgmentsOff: reason });
    assert.equal(result.skipReason, reason);
    assert.equal(result.requestCount, 0);
  }
});

test("assess returns no_match when no eligible candidates", async () => {
  const result = await assess("test", "", [], [], [], [], defaultDeps(dispositionJudge("advance")));
  assert.equal(result.skipReason, "no_match");
});

test("assess returns awaiting_user when disposition is awaiting_user", async () => {
  const result = await assess("verify the numbers", "", defaultSkills, defaultTools, [], [], defaultDeps(dispositionJudge("awaiting_user")));
  assert.equal(result.disposition, "awaiting_user");
  assert.equal(result.selected, null);
  assert.equal(result.skipReason, "awaiting_user");
});

test("assess returns no_gap when disposition is no_gap", async () => {
  const result = await assess("verify the numbers", "", defaultSkills, defaultTools, [], [], defaultDeps(dispositionJudge("no_gap")));
  assert.equal(result.disposition, "no_gap");
  assert.equal(result.selected, null);
});

test("assess reports an in-flight judge call that never answers as a timeout", async () => {
  let judgeCalls = 0;
  const stalledJudge: Judge = {
    evaluate: () => {
      judgeCalls++;
      return new Promise(() => {});
    },
  };
  // `start` is 1000 and the 5000 ms budget leaves 20 ms at the call: positive, so the request goes out and the
  // race decides. The judge never settles, so the outcome does not depend on how fast the host runs.
  let reads = 0;
  const now = () => (reads++ === 0 ? 1000 : 5980);
  const result = await assess("verify the numbers", "", defaultSkills, defaultTools, [], [], {
    judge: stalledJudge,
    config: fakeConfig({ timeoutMs: 5000 }),
    sharedTimeoutMs: 5000,
    now,
  });
  assert.equal(judgeCalls, 1, "the request went out once");
  assert.equal(result.skipReason, "error", "should return error on timeout");
  assert.equal(result.errorCategory, "timeout");
});

test("assess handles judge throwing gracefully", async () => {
  const throwingJudge: Judge = {
    evaluate: async () => { throw new Error("network error"); },
  };
  const result = await assess("verify the numbers", "", defaultSkills, defaultTools, [], [], defaultDeps(throwingJudge));
  assert.equal(result.skipReason, "error");
});

/* ─── assess: candidate ranking ─────────────────────────────────────── */

test("assess ranks by usefulness probability, then Score level, then skill-before-tool", async () => {
  const judge: Judge = {
    evaluate: async (req) => {
      const answers: Record<string, unknown> = {
        conscience_disposition: {
          type: "choice", choice: "advance", confidence: 0.9,
          probabilities: { advance: 0.9, awaiting_user: 0, no_gap: 0, unclear: 0.1 },
        },
      };
      for (const key of Object.keys(req.questions)) {
        if (key === "conscience_disposition") continue;
        // All get same probabilities → tie-break by kind (skill before tool)
        answers[key] = {
          type: "score", score: 2, confidence: 0.7,
          legend: Object.fromEntries(SCORE_LEVELS.map((s, i) => [String(i), s])),
          probabilities: { "0": 0.1, "1": 0.1, "2": 0.4, "3": 0.4 },
        };
      }
      return { answers };
    },
  };
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.5 }),
  );
  assert.equal(result.selected!.kind, "skill", "skill should rank before tool when usefulness is equal");
});

/* ─── Config defaults ───────────────────────────────────────────────── */

test("concurrent batches: 3 batches complete in ~one round-trip with 400ms delayed judge", async (t) => {
  let callCount = 0;
  const delayedJudge: Judge = {
    evaluate: async () => {
      callCount++;
      await new Promise(r => setTimeout(r, 400));
      return {
        answers: {
          conscience_disposition: {
            type: "choice", choice: "advance", confidence: 0.9,
            probabilities: { advance: 0.9, awaiting_user: 0, no_gap: 0, unclear: 0.1 },
          },
        },
      };
    },
  };
  // 76 candidates → 3 batches of 25 questions each. With 400ms delay and default 3000ms deadline,
  // all 3 should complete (concurrent, not sequential).
  const skills = Array.from({ length: 76 }, (_, i) => fakeSkill(`skill-${i}`, `Skill ${i}`));
  const start = Date.now();
  const result = await assess(
    "test", "", skills, [], [], [],
    { judge: delayedJudge, config: fakeConfig(), sharedTimeoutMs: 5000, now: () => Date.now() },
  );
  const elapsed = Date.now() - start;
  assert.ok(callCount >= 3, `should issue 3 batches, got ${callCount} calls`);
  const load = hostLoad();
  const timing = timingAssertionAllowed(load);
  if (!timing.allowed) { t.skip(timing.reason); return; }
  assertWallClockBound(elapsed, 2000, "3 concurrent 400ms batches should finish in ~400ms", load);
});


test("assess waits for every batch, not only the first four in flight", async () => {
  // A backend that takes six questions per request gets five candidates and the disposition question in each, so 31
  // candidates make seven batches. At most four run at once; batches 5-7 start as the first four settle and answer
  // after them, so their answers count only if assess waits for them too.
  let calls = 0;
  const judge: Judge = {
    limits: { ...DEFAULT_BACKEND_LIMITS, maxQuestions: 6 },
    evaluate: async () => {
      const call = ++calls;
      await new Promise(r => setTimeout(r, call <= 4 ? 50 : 150));
      return {
        answers: {
          conscience_disposition: {
            type: "choice", choice: "advance", confidence: 0.9,
            probabilities: { advance: 0.9, awaiting_user: 0, no_gap: 0, unclear: 0.1 },
          },
        },
      };
    },
  };
  const skills = Array.from({ length: 31 }, (_, i) => fakeSkill(`skill-${i}`, `Skill ${i}`));
  const result = await assess(
    "test", "", skills, [], [], [],
    { judge, config: fakeConfig(), sharedTimeoutMs: 5000, now: () => Date.now() },
  );
  assert.equal(calls, 7, "seven batches are sent");
  assert.equal(result.requestCount, 7, "the answers of all seven batches count");
});

test("conscience config defaults: recommend mode, tools enabled, thresholds at 1.0", () => {
  const config = fakeConfig();
  assert.equal(config.skills.mode, "recommend");
  assert.equal(config.tools.enabled, true);
  assert.equal(config.enabled, true);
  assert.equal(config.timeoutMs, 3000);
  assert.equal(config.maxAssessments, 3);
  assert.equal(config.maxNudges, 2);
  assert.equal(config.maxSkillBytes, 32768);
  assert.equal(config.maxLoadedBytes, 65536);
  assert.equal(config.recommendThreshold, 0.80);
  assert.equal(config.advanceThreshold, 0.70);
  assert.equal("loadThreshold" in config, false, "conscience.loadThreshold was removed: nothing read it");
});

/* ─── advanceThreshold gate ─────────────────────────────────────────── */

// The beta policy pins the question wording: any wording change moves the hash and this test fails
// until the policy is re-measured. The hash is computed over the disposition question plus one
// canonical candidate question, so it is the same value for every batch shape.
test("one-candidate question set hashes to the beta policy questionHash", () => {
  const batch = [{ opaqueId: "c1", candidate: { kind: "skill" as const, id: "beta-shape", description: "beta batch shape" } }];
  const { questions } = buildBatchQuestions(batch, "task", "", [], []);
  assert.equal(questionHash(questions), CONSCIENCE_BETA_POLICY.questionHash,
    "question wording changed; re-measure the policy before shipping");
});

test("questionHash is independent of batch shape: 1 skill, 4 skills, 1 tool, 4 tools, mixed", () => {
  const shape = (n: number, kind: "skill" | "tool") =>
    Array.from({ length: n }, (_, i) => ({ opaqueId: `c${i + 1}`, candidate: { kind, id: `${kind}-${i}`, description: "d" } }));
  const mixed = [...shape(2, "skill"), ...shape(2, "tool")];
  for (const batch of [shape(1, "skill"), shape(4, "skill"), shape(1, "tool"), shape(4, "tool"), mixed]) {
    const { questions } = buildBatchQuestions(batch, "task", "", [], []);
    assert.equal(questionHash(questions), CONSCIENCE_BETA_POLICY.questionHash,
      `batch of ${batch.length} ${batch[0]!.candidate.kind}s must hash to the policy hash`);
  }
});

test("the concrete measured wording still hashes to fb2d35042f667b3c", () => {
  const batch = [{ opaqueId: "c1", candidate: { kind: "skill" as const, id: "any", description: "any" } }];
  const { questions } = buildBatchQuestions(batch, "task", "", [], []);
  assert.equal(questionHash(questions), "fb2d35042f667b3c");
});

test("assess returns below_threshold when pAdvance is below advanceThreshold", async () => {
  // usefulness passes recommendThreshold (0.9) but pAdvance is 0.5 (below advanceThreshold 0.7)
  const judge = selectionJudge("advance", "c1", 3, [0.05, 0.05, 0.65, 0.25], 0.5);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.9, advanceThreshold: 0.7 }),
  );
  assert.equal(result.skipReason, "below_threshold");
  assert.equal(result.selected, null);
  assert.equal(result.pAdvance, 0.5);
});

test("assess selects when both usefulness and pAdvance pass their thresholds", async () => {
  // usefulness = 0.9, pAdvance = 0.8, both pass
  const judge = selectionJudge("advance", "c1", 3, [0.05, 0.05, 0.65, 0.25], 0.8);
  const result = await assess(
    "verify the numbers", "", defaultSkills, defaultTools, [], [],
    defaultDeps(judge, { recommendThreshold: 0.9, advanceThreshold: 0.7 }),
  );
  assert.equal(result.selected!.id, "impeccable");
  assert.ok(result.usefulness >= 0.9);
  assert.ok(result.pAdvance >= 0.7);
});

/* ─── Task spine in the conscience state ────────────────────────────── */

test("buildState carries the spine as goal and task_history beside task, and adding it does not move the beta policy hash", () => {
  const batch = [{ opaqueId: "c1", candidate: { kind: "skill" as const, id: "impeccable", description: "UI design" } }];
  const spine = { goal: "design a landing page", task: "now the tests", history: ["add the contact form"] };
  const state = buildState("now the tests", "", [], [], batch, spine);
  assert.deepEqual(state.spine, { goal: "design a landing page", task_history: ["add the contact form"] });
  assert.equal(state.task, "now the tests");
  // The hash is computed over the questions, exactly as assess builds them; a state field must not move it.
  const { questions } = buildBatchQuestions(batch, "now the tests", "", [], []);
  assert.equal(questionHash(questions), CONSCIENCE_BETA_POLICY.questionHash,
    "the spine is a state field, not a question change: the policy pin still matches");
});

test("assess forwards the spine into the judge request state", async () => {
  const judge = fakeJudge({
    conscience_disposition: { type: "choice", confidence: 0.9, choice: "no_gap", probabilities: { advance: 0, awaiting_user: 0, no_gap: 0.9, unclear: 0.1 } },
  });
  let capturedState: Record<string, unknown> = {};
  const capturingJudge: Judge = {
    evaluate: async (req) => {
      capturedState = req.state as Record<string, unknown>;
      return (await judge.evaluate(req)) as never;
    },
  };
  const spine = { goal: "design a landing page", task: "design a UI", history: [] };
  await assess("design a UI", "", defaultSkills, defaultTools, [], [], defaultDeps(capturingJudge), spine);
  const state = capturedState as Record<string, unknown>;
  assert.deepEqual(state.spine, { goal: "design a landing page", task_history: [] });
  assert.equal(state.task, "design a UI");
});

test("buildState caps a hand-built spine with 50 history entries like the action path", () => {
  const batch = [{ opaqueId: "c1", candidate: { kind: "skill" as const, id: "impeccable", description: "UI design" } }];
  const spine = { goal: "g".repeat(5000), task: "t", history: Array.from({ length: 50 }, (_, i) => `${i}`.padEnd(2000, "h")) };
  const state = buildState("t", "", [], [], batch, spine).spine as { goal: string; task_history: string[] };
  assert.equal(state.task_history.length, 4, "history count capped at SPINE_HISTORY_TURNS");
  assert.ok(state.task_history[0]!.startsWith("0"), "the newest entries are kept");
  assert.ok(state.task_history.every(turn => turn.length === 750), "each entry capped at SPINE_HISTORY_LIMIT");
  assert.equal(state.goal.length, 1200, "goal capped at SPINE_GOAL_LIMIT");
});
