// Barrel for the per-page modules (split 2026-11-30): the page
// implementations live in pages-boards / pages-calendar /
// pages-scores; this file only re-exports the public surface the
// app shell imports.
export { BoardsPage, BoardGuide, type BoardTabKey } from "./pages-boards";
export { CalendarPage } from "./pages-calendar";
export { ScoresPage } from "./pages-scores";
export { XRow } from "./shared";
