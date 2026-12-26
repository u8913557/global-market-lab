// 國際指數入口（P2）：實作已下沉 services/intl-bars（與 Space
// 同名同路徑，自 shared-snapshot 拆出），本檔保留自架扁平入口
// re-export，既有 import 路徑不變。
export { fetchIntlIndices } from "./services/intl-bars";
