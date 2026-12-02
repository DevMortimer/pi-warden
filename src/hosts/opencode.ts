import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { parsePatch } from "diff";
import type { WardenConfig } from "../config.js";
import { describeTarget, projectPath } from "../rules.js";
import type { RulesTarget } from "../rules.js";
import { changedLinesTarget, globalConfig, headlessTimeoutMs, notesText, RulesRun } from "./headless.js";
import { FILE_BYTES, object } from "./io.js";
import { HostState } from "./state.js";

interface ToolResult {
  output?: unknown;
  content?: string | readonly unknown[];
  metadata?: unknown;
}

export type AfterEvent = {
  readonly tool: string;
  readonly input: unknown;
  readonly sessionID: string;
  readonly messageID: string;
  readonly id: string;
} & ({ readonly status: "completed"; result: ToolResult } | { readonly status: "error" });

interface PluginContext {
  location: { workspaceID?: string; project: { id: string; directory: string } };
  session: { get(input: { sessionID: string }): Promise<{ projectID: string; location: { directory: string; workspaceID?: string } }> };
  tool: { hook(name: "execute.after", listener: (event: AfterEvent) => Promise<void>): Promise<unknown> };
}

const RULES_DEADLINE_MS = 8000;
const MAX_RULES_DEADLINE_MS = 60_000;

export function rulesDeadlineMs(config: WardenConfig): number {
  return Math.min(MAX_RULES_DEADLINE_MS, Math.max(RULES_DEADLINE_MS, headlessTimeoutMs(config) + 2000));
}

function stringifyOutput(output: unknown): string {
  if (typeof output === "string") return output;
  try { return JSON.stringify(output) ?? String(output); }
  catch { return String(output); }
}

/** OpenCode supplies the applied diff even when its edit tool matched the requested text with different whitespace. */
export async function openCodeTarget(tool: string, input: unknown, result: ToolResult, project: string, directory = project): Promise<RulesTarget | undefined> {
  if (!object(input) || typeof input.path !== "string" || !input.path) return undefined;
  const file = await realpath(resolve(directory, input.path)).catch(() => undefined);
  const path = file && projectPath(file, project);
  if (!path) return undefined;
  if (tool === "write") {
    if (typeof input.content !== "string" || Buffer.byteLength(input.content) > FILE_BYTES) return undefined;
    return describeTarget("write", { path: file, content: input.content }, project);
  }
  if (tool !== "edit" || !object(result.metadata) || !Array.isArray(result.metadata.files)) return undefined;
  const [change] = result.metadata.files;
  if (result.metadata.files.length !== 1 || !object(change) || typeof change.file !== "string" || typeof change.patch !== "string") return undefined;
  if (Buffer.byteLength(change.patch) > FILE_BYTES) return undefined;
  const editedFile = await realpath(resolve(directory, change.file)).catch(() => undefined);
  if (editedFile !== file) return undefined;
  const diffs = parsePatch(change.patch);
  if (diffs.length !== 1 || !diffs[0]?.hunks.length) return undefined;
  const chunks = diffs[0].hunks.map(({ lines }) => ({
    oldLines: lines.filter(line => line[0] === " " || line[0] === "-").map(line => line.slice(1)),
    newLines: lines.filter(line => line[0] === " " || line[0] === "+").map(line => line.slice(1)),
    added: lines.filter(line => line[0] === "+").map(line => line.slice(1)),
  }));
  return changedLinesTarget(path, chunks);
}

async function noteFor(
  ctx: PluginContext,
  event: Extract<AfterEvent, { status: "completed" }>,
  signal: AbortSignal,
  extendDeadline: (ms: number) => void,
): Promise<string> {
  if (ctx.location.workspaceID) return "";
  const config = await globalConfig(signal);
  if (!config.enabled || !config.rules.enabled) return "";
  extendDeadline(rulesDeadlineMs(config));
  const session = await ctx.session.get({ sessionID: event.sessionID });
  if (session.projectID !== ctx.location.project.id || session.location.workspaceID) return "";
  const project = await realpath(ctx.location.project.directory);
  const directory = await realpath(session.location.directory);
  if (directory !== project && !projectPath(directory, project)) return "";
  const target = await openCodeTarget(event.tool, event.input, event.result, project, directory);
  if (!target) return "";
  const state = new HostState("opencode", event.sessionID, config.maxRequests, signal);
  await state.prepare();
  if (!state.once("processed", JSON.stringify([event.messageID, event.id]))) return "";
  return notesText(await new RulesRun(project, config, state, signal).notes(target));
}

export default {
  id: "pi-warden",
  async setup(ctx: PluginContext): Promise<void> {
    await ctx.tool.hook("execute.after", async event => {
      if (event.status !== "completed" || (event.tool !== "write" && event.tool !== "edit")) return;
      const controller = new AbortController();
      const startedAt = Date.now();
      let timer = setTimeout(() => controller.abort(), RULES_DEADLINE_MS);
      const extendDeadline = (ms: number): void => {
        if (ms <= RULES_DEADLINE_MS || controller.signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), Math.max(0, ms - (Date.now() - startedAt)));
      };
      let note: string;
      try {
        const expired = new Promise<never>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error("Deadline reached.")), { once: true });
        });
        note = await Promise.race([noteFor(ctx, event, controller.signal, extendDeadline), expired]);
      } catch {
        note = "pi-warden: project rules could not be checked for this change.";
      } finally {
        clearTimeout(timer);
      }
      if (!note) return;
      const { content, output } = event.result;
      if (Array.isArray(content) && content.length) {
        event.result = { ...event.result, content: [...content, { type: "text", text: note }] };
      } else {
        // OpenCode renders the output itself when the result has no content blocks.
        const text = typeof content === "string" ? content : stringifyOutput(output);
        event.result = { ...event.result, content: text ? `${text}\n\n${note}` : note };
      }
    });
  },
};
