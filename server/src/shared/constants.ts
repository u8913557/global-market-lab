// shared/constants — 跨端（server/client、自架同步同名同路徑）純常數。
// P2 收斂：55/45 方向門檻、0.6 手續費折扣、5bps 滑價、台股 session
// 窗原本散落各檔字面值；數值與語意不變，只改引用處。改門檻/成本
// 假設只改這裡，並同步檢視方法參數面板預設（def 值引用本檔）。

/** 方向判讀門檻：上漲機率 ≥55 偏漲、≤45 偏跌、之間持平。
 *  方法參數可調門檻（upThreshold/downThreshold 等）的預設值亦同；
 *  RSI 55/45（methods rsiUp/rsiDown、燈號 rsiWeak=45）是不同語意，
 *  不共用本常數。 */
export const DIRECTION_UP_THRESHOLD = 55;
export const DIRECTION_DOWN_THRESHOLD = 45;

/** 真實模式手續費折扣預設：0.1425% × 0.6（六折），最低 NT$20。
 *  模擬帳（SIM_FEE_DISCOUNT）與回測預設共用。 */
export const DEFAULT_FEE_DISCOUNT = 0.6;

/** 真實模式固定滑價預設（bps）：回測/走勢驗證未指定時用。 */
export const DEFAULT_SLIPPAGE_BPS = 5;

/** 轉折通道再平衡滑價假設（bps）：買 = 收盤×(1+0.0005)、
 *  賣 = 收盤×(1−0.0005)，與回測預設同值但語意獨立（通道帳
 *  專屬假設，REPORT.md §8），故分開命名、不互相綁定。 */
export const CHANNEL_SLIPPAGE_BPS = 5;

/** 台股 session 窗（台北時間，分鐘自午夜起算）。 */
export const TW_SESSION_OPEN_MIN = 9 * 60; // 09:00 開盤
export const TW_SESSION_CLOSE_MIN = 13 * 60 + 30; // 13:30 收盤
/** 收盤後資料寬限：13:35 起視為收盤資料已定版（多處 freshness
 *  判定用 13:35 而非 13:30，語意與收盤時刻不同，分開命名）。 */
export const TW_SESSION_CLOSE_GRACE_MIN = 13 * 60 + 35;

/** 台指期夜盤窗（台北時間分鐘）：15:00 開、次日 05:00 收。 */
export const TAIFEX_NIGHT_START_MIN = 15 * 60;
export const TAIFEX_NIGHT_END_MIN = 5 * 60;

/** 轉折通道目標倍數：偏多 1.5 倍（0050/00631L 各半）、偏空
 *  0.5 倍（0050/現金各半）。訊號狀態機、五 k 投票目標與
 *  兩端文案共用；歷史敘述（某日鎖定為偏空 0.5 倍、融資版
 *  假設等）是史實紀錄，不引用本常數。 */
export const CHANNEL_TARGET_BULLISH = 1.5;
export const CHANNEL_TARGET_BEARISH = 0.5;

/** 長歷史回測命中率判讀門檻：≥55 偏有效、≤45 偏無效。
 *  與方向門檻同值但語意不同（一個是機率、一個是命中率），
 *  分開命名、不互相綁定（P2 定版）。 */
export const HIT_RATE_EFFECTIVE_THRESHOLD = 55;
export const HIT_RATE_INEFFECTIVE_THRESHOLD = 45;
