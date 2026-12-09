package app.globalmarketlab.mobile

import kotlin.math.abs

/**
 * 七法的方法參數：定義、預設值、驗證與夾取（對照 Space 版
 * server/src/actions.ts 的 METHOD_PARAM_DEFS / sanitizeMethodParams）。
 *
 * - 純邏輯，不含 UI、不寫 DB：參數的讀寫與紀錄由整合層經 MarketStore
 *   新增的 method_params / method_param_log 兩表處理（見整合步驟）。
 * - 買進持有不是預測方法，沒有參數面板；它的「無參數」說明已在
 *   MainActivity.simParamPanel（defs 為空時）處理，本檔不重複。
 * - 新參數只影響之後的預測／試算／鎖定，已鎖定的成績紀錄不重算。
 *   本檔只定義「參數長什麼樣子」；各引擎（ForecastEngine、HHT、
 *   WeeklyExpectation）改用參數的接線見整合步驟 6–7。
 */
object MethodParams {

    /** 七個預測方法（與成績頁的切換順序一致）。 */
    enum class MethodKey(val label: String, val note: String) {
        GP(
            "方法一・大盤預測模型",
            "可調的是能逐日回測的技術子模型（基準上漲比例天數、5 日動能與月線乖離的權重／上限）與方向門檻；籌碼、融資、選擇權、台指期夜盤與國際指數訊號沒有歷史序列可回測，權重維持固定並逐項公開於試算的訊號明細。",
        ),
        MANTRA(
            "方法二・口訣預測",
            "影響歷史回測的日線近似判定（大漲／大跌門檻、橫盤帶）；每日即時判斷依口訣原文與盤中情境，不受參數影響。參數變更後，回測快照要重新計算才會反映新參數。",
        ),
        TECH(
            "方法三・技術指標投票",
            "每淨票百分點與偏漲／偏跌門檻共同決定要幾票才出方向；RSI 與布林 %B 門檻決定該票怎麼投；國際票門檻是美股／日經／KOSPI 漲跌超過多少才算一票（KD、MACD、均線三票的規則沒有可調門檻）。",
        ),
        ARIMA(
            "方法四・ARIMAX 統計基準",
            "階數上限決定 AIC 在多大的 (p, q) 範圍內選階；配適視窗是估計時最多用多少筆收盤差分。配適視窗在 160 日滾動回測裡幾乎不 binding（回測視窗本身只有 160 日），因此不在自動優化的搜尋範圍，只影響即時配適與鎖定。",
        ),
        LSTM(
            "方法五・LSTM 深度學習",
            "序列視窗是每次鎖定時餵給 AI 的最近交易日數（收盤、漲跌、K、D、RSI、MACD 柱、MA5、MA20）。AI 預測無法回放歷史，自動優化不適用於本方法，僅支援手動調整。",
        ),
        WEEKLY(
            "方法六・週期望值預測",
            "兩個窗口長度決定各用多少個交易日的週漲幅算期望值（短窗口自動保持小於長窗口）；持平帶寬決定期望值多接近 0 算持平，也用於本方法的驗收口徑。參數變更影響之後的鎖定與驗收，已驗收的紀錄不重算。",
        ),
        HHT(
            "方法七・HHT 週期預測",
            "分解窗口與 IMF 個數上限決定 EMD 怎麼拆解指數序列；機率映射幅度決定能量加權方向分數（−1~+1）換算成上漲機率的倍率；偏漲／偏跌門檻沿用全站共同規則。已鎖定的紀錄不因參數變更重算。",
        ),
    }

    /** 單一參數的欄位定義（與 Space 的 ParamDef 相同欄位）。 */
    data class MethodParamDef(
        val key: String,
        val label: String,
        val min: Double,
        val max: Double,
        val step: Double,
        val def: Double,
        val decimals: Int,
    )

    /** 一筆參數調整紀錄（前後值皆為夾取後的完整參數組合）。 */
    data class MethodParamLogEntry(
        val id: Long,
        val method: MethodKey,
        val source: String,
        val changedAt: String,
        val before: Map<String, Double>,
        val after: Map<String, Double>,
        val note: String,
    )

    /** 各方法的參數定義（key／範圍／步進／預設值與 Space 完全一致）。 */
    fun defs(method: MethodKey): List<MethodParamDef> = when (method) {
        MethodKey.GP -> listOf(
            MethodParamDef("baseWindow", "基準天數（近 N 日上漲比例）", 40.0, 200.0, 5.0, 100.0, 0),
            MethodParamDef("momWeight", "5 日動能權重（每 +1% 加幾點）", 0.0, 3.0, 0.1, 1.5, 1),
            MethodParamDef("momCap", "動能調整上限（±百分點）", 2.0, 12.0, 0.5, 6.0, 1),
            MethodParamDef("devWeight", "月線乖離權重（每 +1% 加幾點）", 0.0, 3.0, 0.1, 1.0, 1),
            MethodParamDef("devCap", "乖離調整上限（±百分點）", 1.0, 10.0, 0.5, 5.0, 1),
            MethodParamDef("upThreshold", "偏漲門檻（機率 ≥）", 51.0, 70.0, 1.0, 55.0, 0),
            MethodParamDef("downThreshold", "偏跌門檻（機率 ≤）", 30.0, 49.0, 1.0, 45.0, 0),
        )
        MethodKey.MANTRA -> listOf(
            MethodParamDef("bigMove", "大漲／大跌門檻（%）", 0.5, 2.0, 0.1, 1.0, 1),
            MethodParamDef("flatBand", "橫盤／持平帶（±%）", 0.1, 0.6, 0.05, 0.3, 2),
        )
        MethodKey.TECH -> listOf(
            MethodParamDef("ppPerVote", "每淨票百分點", 2.0, 10.0, 0.5, 5.0, 1),
            MethodParamDef("upThreshold", "偏漲門檻（機率 ≥）", 51.0, 70.0, 1.0, 55.0, 0),
            MethodParamDef("downThreshold", "偏跌門檻（機率 ≤）", 30.0, 49.0, 1.0, 45.0, 0),
            MethodParamDef("rsiUp", "RSI 偏漲門檻（≥）", 50.0, 70.0, 1.0, 55.0, 0),
            MethodParamDef("rsiDown", "RSI 偏跌門檻（≤）", 30.0, 50.0, 1.0, 45.0, 0),
            MethodParamDef("bbThreshold", "布林 %B 門檻（>）", 0.3, 0.7, 0.05, 0.5, 2),
            MethodParamDef("intlBand", "國際票門檻（±%）", 0.1, 1.0, 0.05, 0.3, 2),
        )
        MethodKey.ARIMA -> listOf(
            MethodParamDef("maxP", "AR 階數上限 p", 0.0, 4.0, 1.0, 2.0, 0),
            MethodParamDef("maxQ", "MA 階數上限 q", 0.0, 4.0, 1.0, 2.0, 0),
            MethodParamDef("fitWindow", "配適視窗（差分筆數）", 120.0, 400.0, 10.0, 250.0, 0),
        )
        MethodKey.LSTM -> listOf(
            MethodParamDef("windowDays", "序列視窗（交易日）", 15.0, 60.0, 1.0, 30.0, 0),
        )
        MethodKey.WEEKLY -> listOf(
            MethodParamDef("windowA", "短窗口（交易日）", 30.0, 120.0, 5.0, 60.0, 0),
            MethodParamDef("windowB", "長窗口（交易日）", 60.0, 240.0, 5.0, 120.0, 0),
            MethodParamDef("flatBand", "持平帶寬（±%）", 0.1, 1.0, 0.05, 0.3, 2),
        )
        MethodKey.HHT -> listOf(
            MethodParamDef("windowDays", "分解窗口（交易日）", 100.0, 250.0, 10.0, 160.0, 0),
            MethodParamDef("maxImfs", "IMF 個數上限", 4.0, 8.0, 1.0, 6.0, 0),
            MethodParamDef("probScale", "機率映射幅度（分數 ×N）", 10.0, 50.0, 5.0, 30.0, 0),
            MethodParamDef("upThreshold", "偏漲門檻（機率 ≥）", 51.0, 70.0, 1.0, 55.0, 0),
            MethodParamDef("downThreshold", "偏跌門檻（機率 ≤）", 30.0, 49.0, 1.0, 45.0, 0),
        )
    }

    /** 該方法的預設參數組合（key → 預設值）。 */
    fun defaults(method: MethodKey): Map<String, Double> =
        defs(method).associate { it.key to it.def }

    /** 全部七法的預設參數組合。 */
    fun allDefaults(): Map<MethodKey, Map<String, Double>> =
        MethodKey.entries.associateWith { defaults(it) }

    /**
     * 夾取／對齊（與 Space sanitizeMethodParams 相同）：
     * 未知 key 丟棄、缺 key 補預設、超出範圍夾取、依步進對齊到小數 3 位。
     * 方法六另保證短窗口小於長窗口（短窗口 ≥ 長窗口時退為長窗口 −5，
     * 下限 30，與 Space 相同）。
     */
    fun sanitize(method: MethodKey, raw: Map<String, Double>?): Map<String, Double> {
        val out = defaults(method).toMutableMap()
        if (raw != null) {
            for (def in defs(method)) {
                val value = raw[def.key] ?: continue
                if (!value.isFinite()) continue
                val clamped = value.coerceIn(def.min, def.max)
                val steps = Math.round((clamped - def.min) / def.step)
                out[def.key] = Math.round((def.min + steps * def.step) * 1000) / 1000.0
            }
        }
        if (method == MethodKey.WEEKLY) {
            val short = out.getValue("windowA")
            val long = out.getValue("windowB")
            if (short >= long) out["windowA"] = maxOf(30.0, long - 5.0)
        }
        return out
    }

    /**
     * 面板輸入驗證：把每欄文字轉數字；空白或非數字回傳錯誤訊息
     *（第一個出錯的欄位），全部合法時回傳夾取後的參數組合。
     * 範圍外的值不拒絕，而是夾取並在 [clampedNotes] 列出說明
     *（與 SimAccounts.SimParams.sanitize 的做法一致）。
     */
    fun tryParse(method: MethodKey, texts: Map<String, String>): Pair<Map<String, Double>?, String?> {
        val parsed = mutableMapOf<String, Double>()
        for (def in defs(method)) {
            val text = texts[def.key]?.trim().orEmpty()
            val value = text.toDoubleOrNull()
            if (text.isEmpty() || value == null) {
                return null to "「${def.label}」請輸入數字。"
            }
            parsed[def.key] = value
        }
        return sanitize(method, parsed) to null
    }

    /** 列出輸入值被夾取／對齊的欄位（存檔後向使用者說明用）。 */
    fun clampedNotes(method: MethodKey, input: Map<String, Double>, saved: Map<String, Double>): List<String> =
        defs(method).mapNotNull { def ->
            val before = input[def.key] ?: return@mapNotNull null
            val after = saved[def.key] ?: def.def
            if (before != after) {
                "「${def.label}」${formatParam(before, def.decimals)} 已調整為 " +
                    "${formatParam(after, def.decimals)}（範圍 ${formatParam(def.min, def.decimals)}–" +
                    "${formatParam(def.max, def.decimals)}）"
            } else null
        }

    /** 前後值有變動的欄位差異行（調整紀錄顯示用）。 */
    fun diffLines(method: MethodKey, before: Map<String, Double>, after: Map<String, Double>): List<String> =
        defs(method).mapNotNull { def ->
            val old = before[def.key] ?: def.def
            val new = after[def.key] ?: def.def
            if (old != new) {
                "${def.label}：${formatParam(old, def.decimals)} → ${formatParam(new, def.decimals)}"
            } else null
        }

    /** 正規化參數移動量（與 Space paramMoveSize 相同，供自動優化用）。 */
    data class ParamMove(val total: Double, val maxSingle: Double, val large: Boolean)

    /**
     * 兩組參數間的移動量：每欄移動占其允許範圍的比例。
     * 大幅變動（需使用者確認才套用）的定義：任一欄移動 ≥ 範圍的 25%，
     * 或各欄移動比例總和 ≥ 0.5。
     */
    fun paramMoveSize(method: MethodKey, a: Map<String, Double>, b: Map<String, Double>): ParamMove {
        var total = 0.0
        var maxSingle = 0.0
        for (def in defs(method)) {
            val dist = abs((a[def.key] ?: def.def) - (b[def.key] ?: def.def)) / (def.max - def.min)
            total += dist
            if (dist > maxSingle) maxSingle = dist
        }
        return ParamMove(total, maxSingle, maxSingle >= 0.25 || total >= 0.5)
    }

    /** 依小數位數格式化一個參數值（面板顯示用）。 */
    fun formatParam(value: Double, decimals: Int): String =
        String.format(java.util.Locale.TAIWAN, "%.${decimals}f", value)
}
