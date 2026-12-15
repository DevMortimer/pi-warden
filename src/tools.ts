/**
 * Knowledge of which tool inputs carry shell commands or file mutations across classic Pi tools,
 * context-mode (`ctx_*`), ACP bridge (`agy-*`), and batch `work` calls.
 */
import { homedir } from "node:os";
import { resolve } from "node:path";

export interface CommandView {
  /** Shell text to pattern-match and judge. Several commands are joined with newlines. */
  command: string;
  /** False when the code is not shell (JavaScript, Python …); pattern rules still run, the read-only shortcut does not. */
  shell: boolean;
}

export interface NormalizedEdit {
  oldText: string;
  newText: string;
}

export type WorkStep =
  | { op: "run"; command: string; cwd?: string }
  | { op: "write"; path: string; content?: string }
  | { op: "edit"; path: string; edits?: NormalizedEdit[] }
  | { op: "read"; path: string }
  | { op: "search"; path?: string };

export interface GuardedSubcall {
  id: string;
  /** Canonical tool name ("bash" | "write" | "edit" | "read" | original tool) for ActionGuard/RulesGuard/Arming parity. */
  tool: string;
  input: Record<string, unknown>;
  /** Session project root (`ctx.cwd`), never overridden by a step's working directory. */
  cwd: string;
  /** Resolved execution directory when a `work` `run` step sets `step.cwd` outside/different from `resolve(cwd)`. */
  execCwd?: string;
  /** Original unprefixed step command when `input.command` carries a synthesized `cd -- <execCwd> &&` prefix. */
  rawCommand?: string;
  stepIndex?: number;
}

const SHELL_LANGUAGES = new Set(["shell", "bash", "sh", "zsh", "powershell"]);
const FILE_READ_TOOLS = new Set(["read", "view_file", "agy-read"]);
const FILE_WRITE_TOOLS = new Set(["write", "edit", "agy-write", "agy-edit"]);

function resolveStepCwd(target: string, cwd: string): string {
  const trimmed = target.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return resolve(homedir(), trimmed.slice(2));
  return resolve(cwd, trimmed);
}

/** Quote a path for a shell `cd -- <dir>` prefix while keeping plain POSIX paths readable. */
export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Prefix a shell command with `cd -- <dir> &&` so guards and judges see the step working directory without spoofing project root. */
export function prefixStepCwd(stepCwd: string, command: string): string {
  return `cd -- ${shellQuote(stepCwd)} && ${command}`;
}

/** First non-empty file path field used across Pi (`path`), Claude/ACP (`file_path`, `Path`), and `work` steps. */
export function inputPathOf(input: Record<string, unknown>): string {
  for (const key of ["path", "file_path", "Path"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

export function isFileReadTool(tool: string): boolean {
  return FILE_READ_TOOLS.has(tool);
}

export function isFileWriteTool(tool: string): boolean {
  return FILE_WRITE_TOOLS.has(tool);
}

function normalizeEdits(input: Record<string, unknown>): NormalizedEdit[] | undefined {
  if (Array.isArray(input.edits)) {
    return input.edits
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .map(item => ({
        oldText: typeof item.oldText === "string" ? item.oldText : typeof item.old_string === "string" ? item.old_string : typeof item.Target === "string" ? item.Target : "",
        newText: typeof item.newText === "string" ? item.newText : typeof item.new_string === "string" ? item.new_string : typeof item.Replacement === "string" ? item.Replacement : "",
      }));
  }
  if (Array.isArray(input.Edits)) {
    return input.Edits
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .map(item => ({
        oldText: typeof item.Target === "string" ? item.Target : typeof item.oldText === "string" ? item.oldText : "",
        newText: typeof item.Replacement === "string" ? item.Replacement : typeof item.newText === "string" ? item.newText : "",
      }));
  }
  if (typeof input.oldText === "string" || typeof input.newText === "string") {
    return [{ oldText: typeof input.oldText === "string" ? input.oldText : "", newText: typeof input.newText === "string" ? input.newText : "" }];
  }
  if (typeof input.old_string === "string" || typeof input.new_string === "string") {
    return [{ oldText: typeof input.old_string === "string" ? input.old_string : "", newText: typeof input.new_string === "string" ? input.new_string : "" }];
  }
  if (typeof input.Target === "string" || typeof input.Replacement === "string") {
    return [{ oldText: typeof input.Target === "string" ? input.Target : "", newText: typeof input.Replacement === "string" ? input.Replacement : "" }];
  }
  return undefined;
}

/** Extract recognized steps from a batch `work` call input. */
export function workStepsOf(input: Record<string, unknown>): WorkStep[] {
  if (!Array.isArray(input.steps)) return [];
  const out: WorkStep[] = [];
  for (const rawStep of input.steps) {
    if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) continue;
    const step = rawStep as Record<string, unknown>;
    const op = typeof step.op === "string" ? step.op.trim() : "";
    if (op === "run") {
      const command = typeof step.command === "string" ? step.command : "";
      if (!command.trim()) continue;
      const cwd = typeof step.cwd === "string" && step.cwd.trim() ? step.cwd.trim() : undefined;
      out.push(cwd ? { op: "run", command, cwd } : { op: "run", command });
    } else if (op === "write") {
      const path = inputPathOf(step);
      if (!path) continue;
      const content = typeof step.content === "string" ? step.content : typeof step.Content === "string" ? step.Content : undefined;
      out.push(content !== undefined ? { op: "write", path, content } : { op: "write", path });
    } else if (op === "edit") {
      const path = inputPathOf(step);
      if (!path) continue;
      const edits = normalizeEdits(step);
      out.push(edits ? { op: "edit", path, edits } : { op: "edit", path });
    } else if (op === "read") {
      const path = inputPathOf(step);
      if (!path) continue;
      out.push({ op: "read", path });
    } else if (op === "search") {
      const path = inputPathOf(step);
      out.push(path ? { op: "search", path } : { op: "search" });
    }
  }
  return out;
}

function commandsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => (item && typeof item === "object" ? (item as { command?: unknown }).command : undefined)).filter((command): command is string => typeof command === "string");
}

/** Extract the command text a tool call would execute, or undefined for tools that run no commands. */
export function commandOf(tool: string, input: Record<string, unknown>): CommandView | undefined {
  switch (tool) {
    case "bash":
    case "powershell":
      return typeof input.command === "string" ? { command: input.command, shell: true } : undefined;
    case "agy-bash": {
      const command = typeof input.command === "string" ? input.command : typeof input.CommandLine === "string" ? input.CommandLine : undefined;
      return command !== undefined ? { command, shell: true } : undefined;
    }
    case "ctx_execute":
    case "ctx_execute_file": {
      if (typeof input.code !== "string") return undefined;
      const language = typeof input.language === "string" ? input.language.toLowerCase() : "";
      return { command: input.code, shell: SHELL_LANGUAGES.has(language) };
    }
    case "ctx_batch_execute": {
      const commands = commandsOf(input.commands);
      return commands.length ? { command: commands.join("\n"), shell: true } : undefined;
    }
    case "work": {
      const commands = workStepsOf(input)
        .filter((step): step is Extract<WorkStep, { op: "run" }> => step.op === "run")
        .map(step => step.command);
      return commands.length ? { command: commands.join("\n"), shell: true } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Project a tool call into canonical subcalls so `agy-*` and batch `work` share the exact same
 * `ActionGuard`, `RulesGuard`, `ArmingTracker`, and `configWriteTargets` rules as `bash`/`write`/`edit`.
 */
export function guardedSubcallsOf(
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
  toolCallId: string,
): GuardedSubcall[] {
  switch (tool) {
    case "agy-bash": {
      const command = typeof input.command === "string" ? input.command : typeof input.CommandLine === "string" ? input.CommandLine : undefined;
      return [{ id: toolCallId, tool: "bash", input: command !== undefined ? { ...input, command } : input, cwd }];
    }
    case "agy-write": {
      const path = inputPathOf(input);
      const content = typeof input.content === "string" ? input.content : typeof input.Content === "string" ? input.Content : undefined;
      return [{
        id: toolCallId,
        tool: "write",
        input: { ...input, ...(path ? { path } : {}), ...(content !== undefined ? { content } : {}) },
        cwd,
      }];
    }
    case "agy-edit": {
      const path = inputPathOf(input);
      const edits = normalizeEdits(input);
      return [{
        id: toolCallId,
        tool: "edit",
        input: { ...input, ...(path ? { path } : {}), ...(edits ? { edits } : {}) },
        cwd,
      }];
    }
    case "agy-read": {
      const path = inputPathOf(input);
      return [{ id: toolCallId, tool: "read", input: path ? { ...input, path } : input, cwd }];
    }
    case "work": {
      const out: GuardedSubcall[] = [];
      const steps = workStepsOf(input);
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        if (step.op === "run") {
          const projectRoot = resolve(cwd);
          const stepCwd = step.cwd ? resolveStepCwd(step.cwd, cwd) : projectRoot;
          const customCwd = stepCwd !== projectRoot;
          out.push({
            id: `${toolCallId}#step${i}`,
            tool: "bash",
            input: { command: customCwd ? prefixStepCwd(stepCwd, step.command) : step.command },
            cwd,
            ...(customCwd ? { execCwd: stepCwd, rawCommand: step.command } : {}),
            stepIndex: i,
          });
        } else if (step.op === "write") {
          out.push({
            id: `${toolCallId}#step${i}`,
            tool: "write",
            input: { path: step.path, ...(step.content !== undefined ? { content: step.content } : {}) },
            cwd,
            stepIndex: i,
          });
        } else if (step.op === "edit") {
          out.push({
            id: `${toolCallId}#step${i}`,
            tool: "edit",
            input: { path: step.path, ...(step.edits ? { edits: step.edits } : {}) },
            cwd,
            stepIndex: i,
          });
        } else if (step.op === "read") {
          out.push({
            id: `${toolCallId}#step${i}`,
            tool: "read",
            input: { path: step.path },
            cwd,
            stepIndex: i,
          });
        }
      }
      return out;
    }
    default:
      return [{ id: toolCallId, tool, input, cwd }];
  }
}

/** True when a projected subcall is covered by `action.tools` via either its original tool name or canonical equivalent. */
export function isToolGuarded(originalTool: string, canonicalTool: string, configuredTools: readonly string[]): boolean {
  if (originalTool === "work" && canonicalTool === "read") {
    return configuredTools.includes("read");
  }
  return configuredTools.includes(originalTool) || configuredTools.includes(canonicalTool);
}

/** Tools whose calls carry commands and should be guarded by default. */
export const COMMAND_TOOLS = ["bash", "powershell", "ctx_execute", "ctx_batch_execute", "ctx_execute_file"];

/**
 * Core Pi tools: the model always has them, so a recommendation that names one says nothing new.
 * The conscience never offers them, whatever `conscience.skipTools` is set to; the list also carries
 * the names Pi core ships on other platforms or may add (`think`, `task`, the todo pair).
 */
export const CORE_PI_TOOLS: ReadonlySet<string> = new Set([
  "bash", "edit", "find", "grep", "ls", "powershell", "read", "write",
  "glob", "think", "webfetch", "task", "todowrite", "todoread",
]);

/** Text that signals failure in tool output when the tool itself did not flag an error (context-mode reports exit codes inline). */
export function outputReportsFailure(text: string): boolean {
  return /(?:^|\n)\s*Command exited with code [1-9]\d*\b/.test(text) || /(?:^|\n)\s*\(timed out\)\s*$/.test(text);
}
