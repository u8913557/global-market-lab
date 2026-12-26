// pages-boards — barrel（P3 拆分）：實作在 ./pages-boards/ 子模組，
// 對外 export 名稱與拆分前逐一相同，呼叫端 import 路徑不變。
export { LabeledSeg, BoardGuide } from "./pages-boards/guide";
export { BoardsContent } from "./pages-boards/content";
export type { BoardTabKey } from "./pages-boards/content";
