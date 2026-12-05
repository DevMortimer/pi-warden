import type { WardenConfig } from "../config.js";
import { redact } from "../redact.js";
import { showsFailure, WASTE_WINDOW, wasteNudge } from "../waste.js";
import type { OneRead, WasteCall, WasteDetector } from "../waste.js";
import { CALL_COMMAND_LIMIT } from "./state.js";
import type { HostState } from "./state.js";

/** With every detector off no note can fire, and this host has no trace to record a call in, so nothing is kept. */
export const wasteActive = (config: WardenConfig): boolean => config.enabled && config.waste.enabled
  && (config.waste.sleep || config.waste.paging || config.waste.search || config.waste.recheck);

/** A host's finished call in the shape of Pi's own tools: a shell command and its output, or the files a file tool wrote. */
export type HostCall = { readonly cwd: string; readonly failed: boolean } & (
  | { readonly tool: "bash"; readonly command: string; readonly output: string }
  | { readonly tool: "write" | "edit"; readonly path: string }
  | { readonly tool: "apply_patch"; readonly paths: readonly string[] }
);

/**
 * A call as its record keeps it, redacted: the command, clipped, or the paths a file tool wrote. Of the output only
 * whether it showed a failure is kept, since that is all a detector reads of a command's result.
 */
function keptCall(call: HostCall): WasteCall {
  const cwd = redact(call.cwd);
  if (call.tool === "bash") return { tool: "bash", input: { command: redact(call.command).slice(0, CALL_COMMAND_LIMIT) }, cwd, failed: call.failed || showsFailure(call.output), result: "" };
  const input = call.tool === "apply_patch" ? { paths: call.paths.map(path => redact(path)) } : { path: redact(call.path) };
  return { tool: call.tool, input, cwd, failed: call.failed, result: "" };
}

/**
 * Pi's call-waste notes for one finished call of a host whose hooks run in separate processes. Each agent of a session
 * numbers its calls, so a detector sees that agent's latest `WASTE_WINDOW` calls, across prompts as in Pi. A note claims
 * every call number its rate limit covers, oldest first, so two hooks finishing together cannot both give one
 * detector's note inside `waste.every` calls: a claim that loses leaves only numbers below the winner's.
 */
async function wasteCheck(config: WardenConfig, state: HostState, agent: string | undefined, identity: string, call: HostCall, oneRead: OneRead): Promise<string | undefined> {
  const stored = keptCall(call);
  const index = state.recordCall(agent, identity, stored);
  if (index === undefined) return undefined;
  const window = [...await state.calls(agent, index - WASTE_WINDOW + 1, index - 1), stored];
  const fired = (detector: WasteDetector, at: number): string => JSON.stringify([agent ?? null, detector, at]);
  const nudge = wasteNudge(window, config.waste, detector => {
    for (let at = Math.max(0, index - config.waste.every + 1); at <= index; at++) if (!state.once("waste", fired(detector, at))) return false;
    return true;
  }, oneRead);
  return nudge && `pi-warden: ${nudge.text}`;
}

/**
 * The note for the model on one call's result, as Pi attaches it to the result; a paging note offers the host's own
 * `oneRead`. It is decided in code, so it needs no consent, key or request, and a waste check that throws costs only
 * its note, never the hook's other work.
 */
export function wasteNote(config: WardenConfig, state: HostState, agent: string | undefined, identity: string, call: HostCall, oneRead: OneRead): Promise<string | undefined> {
  return wasteCheck(config, state, agent, identity, call, oneRead).catch(() => undefined);
}
