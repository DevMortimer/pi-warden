import * as tui from "@earendil-works/pi-tui";
import { createPanels } from "./panel-core.js";
export { WARDEN_S1_CREDIT } from "./panel-core.js";
export type { PanelActions, PanelController, PanelUi } from "./panel-core.js";
export const { TracePanel, ConfigPanel, openTracePanel, openConfigPanel } = createPanels(tui);
