import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { statusWidget as renderStatus, widgetLines as renderLines } from "./widget-render-core.js";
import type { WidgetEntry } from "./widget-render-core.js";
import type { ThemeLike } from "./widget.js";
export type { WidgetEntry } from "./widget-render-core.js";
export function statusWidget(entries: readonly WidgetEntry[], theme: ThemeLike) {
  return renderStatus(entries, theme, wrapTextWithAnsi);
}
export function widgetLines(entries: readonly WidgetEntry[], theme: ThemeLike, width = 0) {
  return renderLines(entries, theme, width, wrapTextWithAnsi);
}
