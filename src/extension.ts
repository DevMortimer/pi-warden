import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { ensureApiKey } from "pi-typesafe/ui";
import * as panels from "./panel.js";
import { statusWidget } from "./widget-render.js";
import wardenExtension from "./extension-core.js";
export * from "./extension-core.js";
export default function piWarden(host: ExtensionAPI): void {
  wardenExtension(host, { dirs: { agentDir: getAgentDir(), configDirName: CONFIG_DIR_NAME }, tui, panels, statusWidget, ensureApiKey });
}
