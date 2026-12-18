// Barrel for the per-page modules (split 2026-11-30). Only the
// calendar page is re-exported here: 市場 (market.tsx) and 成績
// (pages-scores.tsx) are lazy-loaded by App directly, and
// re-exporting them here would pull their chunks back into the
// main bundle (2026-12-16 整併：成績頁改 lazy).
export { CalendarPage } from "./pages-calendar";
export { XRow } from "./shared";
