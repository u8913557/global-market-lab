// 轉折通道訊號入口（P2）：實作已下沉 services/channel-signal
// （與 Space 同名同路徑），本檔保留自架扁平入口 re-export，
// 既有 import 路徑不變。
export {
  fetchStockDayCloses,
  loadChannelSignal,
} from "./services/channel-signal";
