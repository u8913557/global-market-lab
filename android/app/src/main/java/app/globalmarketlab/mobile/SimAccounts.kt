package app.globalmarketlab.mobile

import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * 模擬交易七本帳戶的純邏輯引擎（對照 Space 版 server/src/actions.ts 的
 * runSimCheckpoint / SIM_PARAM_DEFS / SIM_TEMPLATE_ACCOUNTS）。
 *
 * - 不含 UI、不寫 DB：價格、日線、週鎖定與 HHT 鎖定由呼叫端（整合層）從
 *   MarketStore / forecast_locks 讀取後，包成 [SimCheckpointInput] 傳入；
 *   本檔案只算訊號與交易，回傳更新後的 [SimAccountState] 與交易紀錄，
 *   由整合層再寫入 sim_accounts / sim_positions / sim_trades 等表。
 * - 七本帳戶開局相同：現金 NT$1,000,000、零持股；同一批 09:05／12:10／
 *   13:20 檢查點；同一套真實成本（見 [SimCosts]）。
 * - 口訣帳戶不在此檔：它的交易由助理的口訣檢查點另外記錄。
 */
object SimAccounts {
    /** 七本帳戶的開局現金（NT$），與 Space 的 STARTING_CASH 相同。 */
    const val STARTING_CASH = 1_000_000.0

    /** 0050：大盤代理，gp_model / dca / buyhold / weekly / hht / bbands 的交易標的。 */
    const val INDEX_PROXY = "0050"

    /**
     * DMAC 可交易宇宙 21 檔（只取代號，不含任何股數與成本）：
     * 與 Space 的 ALL_STOCKS（HOLDING_STOCKS + PICK_STOCKS）順序相同，
     * DMAC 買進時依此順序逐檔處理。觀察名單另外 11 檔（watch-only）
     * 不在可交易宇宙內，絕不列入。
     */
    val TRADABLE_UNIVERSE: List<String> = listOf(
        "0050", "0056", "00878", "00919", "2884", "006208", "00687B",
        "00646", "00662", "00679B", "00937B", "00918", "00891",
        "00927", "009800", "1101", "2330", "2454", "2317", "2382", "3231",
    )

    // ------------------------------------------------------------------
    // 成本模型（與 Space 回測 real mode 相同：engine.ts realCommission /
    // realTax、actions.ts tickKindOf）
    // ------------------------------------------------------------------
    object SimCosts {
        /** 手續費率 0.1425%。 */
        const val COMMISSION_RATE = 0.001425
        /** 手續費折扣 0.6 折。 */
        const val FEE_DISCOUNT = 0.6
        /** 每筆手續費低消 NT$20。 */
        const val MIN_COMMISSION = 20.0
        /** 賣出證交稅：ETF 0.1%。 */
        const val TAX_ETF = 0.001
        /** 賣出證交稅：股票 0.3%。 */
        const val TAX_STOCK = 0.003

        /** 代號開頭為 00 者為 ETF（含債券 ETF），其餘為股票（與 Space tickKindOf 相同）。 */
        fun isEtf(code: String): Boolean = code.startsWith("00")

        /** 一筆買賣的手續費：金額 × 0.1425% × 0.6 折，低消 NT$20。 */
        fun commission(amount: Double): Double =
            if (amount <= 0) 0.0 else max(MIN_COMMISSION, round2(amount * COMMISSION_RATE * FEE_DISCOUNT))

        /** 賣出證交稅（買進不課稅）：ETF 0.1%、股票 0.3%。 */
        fun tax(amount: Double, code: String): Double =
            if (amount <= 0) 0.0 else round2(amount * if (isEtf(code)) TAX_ETF else TAX_STOCK)

        /**
         * 現金可買的最大整數股數：先 floor(現金／價)，再逐股下修直到
         * 股數 × 價 ＋ 手續費 ≤ 現金（與 Space maxAffordableShares 相同）。
         */
        fun maxAffordableShares(cash: Double, price: Double): Long {
            if (price <= 0 || cash <= 0) return 0
            var shares = floor(cash / price).toLong()
            while (shares > 0 && shares * price + commission(shares * price) > cash) shares--
            return shares
        }
    }

    /** 金額四捨五入到分（與 Space roundMoney / round2 相同）。 */
    fun round2(value: Double): Double = Math.round(value * 100) / 100.0

    /** 均價四捨五入到小數 4 位（與 Space simBuy 的 avgCost 寫法相同）。 */
    fun round4(value: Double): Double = Math.round(value * 10_000) / 10_000.0

    // ------------------------------------------------------------------
    // 帳戶、檢查點與參數
    // ------------------------------------------------------------------
    /**
     * 七本帳戶的編號（a48：只有真正對應新制預測方法編號的帳戶才掛
     * 「方法 N」——方法 1 大盤預測、方法 6 週期望值、方法 7 HHT、
     * 方法 8 布林帶；雙均線交叉、定期定額、買進持有不是八方法之一，
     * 舊版誤掛的方法 3／4／5 正好撞上方法 3 技術指標投票、方法 4
     * ARIMAX、方法 5 LSTM，已拿掉。口訣帳戶另見 MantraAccount.LABEL
     *「方法 2・口訣策略」。）
     */
    enum class SimAccountKey(val key: String, val label: String) {
        GP_MODEL("gp_model", "方法 1・大盤預測模型"),
        MA_CROSS("ma_cross", "雙均線交叉"),
        DCA("dca", "定期定額"),
        BUYHOLD("buyhold", "買進持有"),
        WEEKLY("weekly", "方法 6・週期望值"),
        HHT("hht", "方法 7・HHT 策略"),
        BBANDS("bbands", "方法 8・布林帶均值回歸"),
    }

    enum class SimCheckpoint(val label: String) {
        C0905("09:05"), C1210("12:10"), C1320("13:20"),
    }

    enum class SimSide(val label: String) { BUY("買進"), SELL("賣出") }

    /** gp_model 參數：技術子模型上漲機率的進／出場門檻。 */
    data class GpParams(val entryThreshold: Double = 55.0, val exitThreshold: Double = 45.0)

    /** DMAC 參數：短／長均線天數（SMA）。 */
    data class DmacParams(val fastPeriod: Int = 10, val slowPeriod: Int = 50)

    /** DCA 參數：每月投入金額（NT$）。 */
    data class DcaParams(val monthlyAmount: Double = 10_000.0)

    /** weekly 參數：兩窗口平均期望值的持平帶寬（±%）。 */
    data class WeeklyParams(val flatBand: Double = WeeklyExpectation.FLAT_BAND)

    /** hht 參數：跟進方法七每日鎖定的機率門檻。 */
    data class HhtParams(val buyThreshold: Double = 55.0, val sellThreshold: Double = 45.0)

    /** bbands 參數：布林帶均線天數與標準差倍數。 */
    data class BbParams(val period: Int = 20, val multiplier: Double = 2.0)

    /**
     * 七本帳戶的參數集中結構（買進持有無參數）。預設值與 Space 的
     * SIM_PARAM_DEFS 完全一致；[sanitize] 依各參數的範圍與步進夾取，
     * DMAC 另保證短均線小於長均線。參數異動只影響之後的檢查點，
     * 已執行的交易與歷史紀錄不重算。
     */
    data class SimParams(
        val gp: GpParams = GpParams(),
        val dmac: DmacParams = DmacParams(),
        val dca: DcaParams = DcaParams(),
        val weekly: WeeklyParams = WeeklyParams(),
        val hht: HhtParams = HhtParams(),
        val bbands: BbParams = BbParams(),
    ) {
        companion object {
            fun defaults(): SimParams = SimParams()
        }

        /** 依 Space 的 SIM_PARAM_DEFS 範圍與步進，把全部參數夾取成合法值。 */
        fun sanitize(): SimParams {
            val gpEntry = snap(gp.entryThreshold, 51.0, 95.0, 1.0)
            val gpExit = snap(gp.exitThreshold, 5.0, 49.0, 1.0)
            var fast = snap(dmac.fastPeriod.toDouble(), 2.0, 60.0, 1.0).toInt()
            val slow = snap(dmac.slowPeriod.toDouble(), 10.0, 250.0, 1.0).toInt()
            // DMAC 短均線須小於長均線（與 Space sanitizeSimParams 相同）。
            if (fast >= slow) fast = max(2, slow - 1)
            return SimParams(
                gp = GpParams(gpEntry, gpExit),
                dmac = DmacParams(fast, slow),
                dca = DcaParams(snap(dca.monthlyAmount, 1_000.0, 200_000.0, 500.0)),
                weekly = WeeklyParams(snap(weekly.flatBand, 0.05, 1.0, 0.05)),
                hht = HhtParams(
                    snap(hht.buyThreshold, 51.0, 90.0, 1.0),
                    snap(hht.sellThreshold, 10.0, 49.0, 1.0),
                ),
                bbands = BbParams(
                    snap(bbands.period.toDouble(), 5.0, 60.0, 1.0).toInt(),
                    snap(bbands.multiplier, 0.5, 4.0, 0.1),
                ),
            )
        }

        private fun snap(value: Double, min: Double, max: Double, step: Double): Double {
            val clamped = value.coerceIn(min, max)
            val steps = Math.round((clamped - min) / step)
            return Math.round((min + steps * step) * 1000) / 1000.0
        }

        /** 參數面板讀值：回傳該帳戶目前的參數（key → 值）。 */
        fun valuesFor(key: SimAccountKey): Map<String, Double> = when (key) {
            SimAccountKey.GP_MODEL -> mapOf(
                "gpEntry" to gp.entryThreshold, "gpExit" to gp.exitThreshold,
            )
            SimAccountKey.MA_CROSS -> mapOf(
                "fastPeriod" to dmac.fastPeriod.toDouble(),
                "slowPeriod" to dmac.slowPeriod.toDouble(),
            )
            SimAccountKey.DCA -> mapOf("dcaAmount" to dca.monthlyAmount)
            SimAccountKey.BUYHOLD -> emptyMap()
            SimAccountKey.WEEKLY -> mapOf("flatBand" to weekly.flatBand)
            SimAccountKey.HHT -> mapOf(
                "buyThreshold" to hht.buyThreshold,
                "sellThreshold" to hht.sellThreshold,
            )
            SimAccountKey.BBANDS -> mapOf(
                "bbPeriod" to bbands.period.toDouble(),
                "bbMult" to bbands.multiplier,
            )
        }

        /** 參數面板寫值：套用該帳戶的新參數（未知 key 忽略），回傳夾取後的新組合。 */
        fun withValues(key: SimAccountKey, values: Map<String, Double>): SimParams {
            val next = when (key) {
                SimAccountKey.GP_MODEL -> copy(gp = GpParams(
                    values["gpEntry"] ?: gp.entryThreshold,
                    values["gpExit"] ?: gp.exitThreshold,
                ))
                SimAccountKey.MA_CROSS -> copy(dmac = DmacParams(
                    (values["fastPeriod"] ?: dmac.fastPeriod.toDouble()).toInt(),
                    (values["slowPeriod"] ?: dmac.slowPeriod.toDouble()).toInt(),
                ))
                SimAccountKey.DCA -> copy(dca = DcaParams(
                    values["dcaAmount"] ?: dca.monthlyAmount,
                ))
                SimAccountKey.BUYHOLD -> this
                SimAccountKey.WEEKLY -> copy(weekly = WeeklyParams(
                    values["flatBand"] ?: weekly.flatBand,
                ))
                SimAccountKey.HHT -> copy(hht = HhtParams(
                    values["buyThreshold"] ?: hht.buyThreshold,
                    values["sellThreshold"] ?: hht.sellThreshold,
                ))
                SimAccountKey.BBANDS -> copy(bbands = BbParams(
                    (values["bbPeriod"] ?: bbands.period.toDouble()).toInt(),
                    values["bbMult"] ?: bbands.multiplier,
                ))
            }
            return next.sanitize()
        }
    }

    /**
     * 參數面板的欄位定義（與 Space SIM_PARAM_DEFS 的 key／範圍／步進／
     * 預設值相同；買進持有 defs 為空）。decimals 為面板顯示的小數位數。
     */
    data class SimParamDef(
        val key: String, val label: String, val min: Double, val max: Double,
        val step: Double, val def: Double, val decimals: Int,
    )

    fun paramDefs(key: SimAccountKey): List<SimParamDef> = when (key) {
        SimAccountKey.GP_MODEL -> listOf(
            SimParamDef("gpEntry", "進場門檻（上漲機率 ≥ %）", 51.0, 95.0, 1.0, 55.0, 0),
            SimParamDef("gpExit", "出場門檻（上漲機率 ≤ %）", 5.0, 49.0, 1.0, 45.0, 0),
        )
        SimAccountKey.MA_CROSS -> listOf(
            SimParamDef("fastPeriod", "短均線天數（SMA）", 2.0, 60.0, 1.0, 10.0, 0),
            SimParamDef("slowPeriod", "長均線天數（SMA）", 10.0, 250.0, 1.0, 50.0, 0),
        )
        SimAccountKey.DCA -> listOf(
            SimParamDef("dcaAmount", "每月投入金額（NT$）", 1_000.0, 200_000.0, 500.0, 10_000.0, 0),
        )
        SimAccountKey.BUYHOLD -> emptyList()
        SimAccountKey.WEEKLY -> listOf(
            SimParamDef("flatBand", "持平帶寬（±%）", 0.05, 1.0, 0.05, 0.3, 2),
        )
        SimAccountKey.HHT -> listOf(
            SimParamDef("buyThreshold", "偏漲跟進門檻（鎖定機率 ≥ %）", 51.0, 90.0, 1.0, 55.0, 0),
            SimParamDef("sellThreshold", "偏跌跟進門檻（鎖定機率 ≤ %）", 10.0, 49.0, 1.0, 45.0, 0),
        )
        SimAccountKey.BBANDS -> listOf(
            SimParamDef("bbPeriod", "均線天數", 5.0, 60.0, 1.0, 20.0, 0),
            SimParamDef("bbMult", "標準差倍數（σ）", 0.5, 4.0, 0.1, 2.0, 1),
        )
    }

    // ------------------------------------------------------------------
    // 帳戶現況與交易紀錄（純資料，不碰 DB）
    // ------------------------------------------------------------------
    /** 一檔部位：均價已含買進手續費（與 Space simBuy 的 avgCost 相同）。 */
    data class SimPosition(val code: String, val shares: Long, val avgCost: Double)

    data class SimTrade(
        val date: LocalDate, val checkpoint: SimCheckpoint, val accountKey: SimAccountKey,
        val code: String, val side: SimSide, val shares: Long, val price: Double,
        val amount: Double, val commission: Double, val tax: Double,
        val cashAfter: Double, val realizedPnl: Double?, val signal: String,
    )

    /**
     * 一本帳戶的現況。boughtToday 為「今日已買進股數」——當日買進的股
     * 不可當日賣出（與 Space simSell 的賣出鎖定相同）；換日（lastDate
     * 與檢查點日期不同）時由引擎自動清空，整合層不需另外處理。
     */
    data class SimAccountState(
        val key: SimAccountKey,
        val cash: Double,
        val positions: Map<String, SimPosition> = emptyMap(),
        val boughtToday: Map<String, Long> = emptyMap(),
        val tradeCount: Int = 0,
        val lastDate: LocalDate? = null,
        val openingTotal: Double = STARTING_CASH,
    ) {
        /** 部位市值（無即時價時以均價估，與 Space getSimAccounts 的 fallback 相同）。 */
        fun positionsValue(prices: Map<String, Double>): Double =
            round2(positions.values.sumOf { (prices[it.code] ?: it.avgCost) * it.shares })

        /** 總值＝現金＋部位市值。 */
        fun totalValue(prices: Map<String, Double>): Double =
            round2(cash + positionsValue(prices))

        /** 開局至今報酬率（%），排名的依據。 */
        fun returnPct(prices: Map<String, Double>): Double =
            if (openingTotal > 0) (totalValue(prices) / openingTotal - 1) * 100 else 0.0
    }

    /** 開一本新帳戶：現金 NT$1,000,000、零持股。 */
    fun newAccount(key: SimAccountKey, startDate: LocalDate? = null): SimAccountState =
        SimAccountState(key = key, cash = STARTING_CASH, lastDate = startDate)

    // ------------------------------------------------------------------
    // 檢查點輸入（呼叫端負責備齊資料）
    // ------------------------------------------------------------------
    /**
     * 方法六週鎖定：週五 21:35 鎖定後保存的下週方向。meanExpectedPct 為
     * 3 個月與 6 個月兩窗口期望週漲幅的平均（見 [weeklyLockFromSummary]）。
     * 檢查點只認 targetFriday 為本週五的鎖定；鎖定在週五做出、整週有效，
     * 檢查點不得每跑一次就重算（否則週內日線變動會改變期望值）。
     */
    data class WeeklyLock(
        val targetFriday: LocalDate,
        val meanExpectedPct: Double,
        val detail: String = "",
    )

    /**
     * 方法七 HHT 每日鎖定：07:30 定案優先，無定案時用前晚 21:30 初估。
     * dataQualityOk 為 false（被標記資料品質問題）的鎖定絕不交易；
     * Android 的 forecast_locks 目前沒有資料品質欄位，整合層在該欄位
     * 落地前一律傳 true，落地後改由該欄位決定。
     */
    data class HhtLock(
        val date: LocalDate,
        val direction: MarketCall,
        val probability: Double?,
        val stage: LockStage,
        val dataQualityOk: Boolean = true,
    )

    /**
     * 一個檢查點的全部輸入。
     * - prices：各代號的檢查點即時價（0050 與 21 檔宇宙；缺價的代號該檢查點不交易）。
     * - indexCloses：加權指數日線收盤，截至最近已收盤交易日（不含今日盤中價；
     *   gp 技術子模型只用已收盤資料，至少需要 30 筆，見 [techProbability]）。
     * - stockCloses：每檔 date < 今日的日線收盤（DMAC／布林帶以檢查點即時價
     *   當作當日收盤接上去，判斷前一根與當根的穿越；資料不足 slow+1／period+1
     *   筆的代號跳過，絕不中斷整個檢查點）。
     * - isFirstSessionOfMonth：今日是否為本月第一個交易日（DCA 用；整合層
     *   以指數日線判斷：上一筆收盤的月份與本月不同即為是）。日線逾 10 天
     *   未更新或完全沒有時，上一筆收盤的月份不可信（見 [indexBarsStale]），
     *   isFirstSessionOfMonth 一律為 false，寧可跳過本月 DCA 也不月中誤買。
     */
    data class SimCheckpointInput(
        val date: LocalDate,
        val checkpoint: SimCheckpoint,
        val prices: Map<String, Double>,
        val indexCloses: List<Double>,
        val stockCloses: Map<String, List<Double>>,
        val weeklyLock: WeeklyLock?,
        val hhtLock: HhtLock?,
        val isFirstSessionOfMonth: Boolean,
        /**
         * 加權指數日線是否逾 10 天未更新／完全沒有（a48，架構檢視）：
         * 為 true 時 isFirstSessionOfMonth 不可信，evalDca 直接不動作。
         * 10 天是上限：台灣最長休市（春節含週末）不到 10 天，超過即
         * 代表日線同步已斷，不是假日間隔。
         */
        val indexBarsStale: Boolean = false,
        /**
         * DCA 本月是否已買過（a46，架構檢視第 29 項）：整合層以 SQL 查
         * 本月該帳戶是否已有 0050 買進；為 true 時 evalDca 直接不動作，
         * 不靠檢查點「同一日＋時段只跑一次」的單一防線擋重複買進。
         */
        val dcaAlreadyBoughtThisMonth: Boolean = false,
    )

    /** 一本帳戶在一個檢查點的結果：更新後現況、本檢查點的交易、訊號文字。 */
    data class SimAccountResult(
        val key: SimAccountKey,
        val state: SimAccountState,
        val trades: List<SimTrade>,
        val signals: List<String>,
    )

    data class SimCheckpointResult(
        val date: LocalDate,
        val checkpoint: SimCheckpoint,
        val results: List<SimAccountResult>,
    )

    /** 排名輸出：依開局報酬率由高到低。 */
    data class SimRankedAccount(
        val key: SimAccountKey,
        val totalValue: Double,
        val returnPct: Double,
        val cash: Double,
        val positionsValue: Double,
    )

    // ------------------------------------------------------------------
    // 檢查點執行
    // ------------------------------------------------------------------
    /**
     * 執行一個檢查點：依序評估七本帳戶，各帳戶的評估失敗只影響該帳戶
     * （訊號寫入該帳戶的 signals，不中斷其他帳戶，與 Space
     * runSimCheckpoint 的 try/catch 相同）。
     * 未傳入現況的帳戶視為新開局（現金 NT$1,000,000、零持股）。
     */
    fun runSimCheckpoint(
        input: SimCheckpointInput,
        states: Map<SimAccountKey, SimAccountState>,
        params: SimParams = SimParams.defaults(),
    ): SimCheckpointResult {
        val cleanParams = params.sanitize()
        val results = SimAccountKey.entries.map { key ->
            val book = AccountBook(key, states[key] ?: newAccount(key), input)
            runCatching {
                when (key) {
                    SimAccountKey.GP_MODEL -> evalGp(book, input, cleanParams.gp)
                    SimAccountKey.MA_CROSS -> evalDmac(book, input, cleanParams.dmac)
                    SimAccountKey.DCA -> evalDca(book, input, cleanParams.dca)
                    SimAccountKey.BUYHOLD -> evalBuyhold(book, input)
                    SimAccountKey.WEEKLY -> evalWeekly(book, input, cleanParams.weekly)
                    SimAccountKey.HHT -> evalHht(book, input, cleanParams.hht)
                    SimAccountKey.BBANDS -> evalBbands(book, input, cleanParams.bbands)
                }
            }.onFailure { error ->
                book.signals.add("${key.label}：本檢查點評估失敗（${error.message}），未交易。")
            }
            SimAccountResult(key, book.finish(), book.trades, book.signals)
        }
        return SimCheckpointResult(input.date, input.checkpoint, results)
    }

    /**
     * 排名：輸入七本帳戶現況與即時價，依開局報酬率由高到低排序
     * （與 Space getSimAccounts 的 returnSinceStartPct 排序相同；
     * 較晚開局的 weekly / hht / bbands 也以同一 NT$1,000,000 開局為基準）。
     */
    fun rankAccounts(
        states: List<SimAccountState>,
        prices: Map<String, Double>,
    ): List<SimRankedAccount> = states.map { state ->
        val positionsValue = state.positionsValue(prices)
        SimRankedAccount(
            state.key, state.totalValue(prices),
            state.returnPct(prices), state.cash, positionsValue,
        )
    }.sortedByDescending { it.returnPct }

    /** 本週五（nextOrSame 星期五），與 WeeklyExpectation 內部的週切分相同。 */
    fun fridayOfWeek(date: LocalDate): LocalDate =
        date.with(TemporalAdjusters.nextOrSame(DayOfWeek.FRIDAY))

    /**
     * 由方法六週預測摘要組成週鎖定（供整合層在週五 21:35 鎖定時呼叫一次
     * 並保存；檢查點傳入保存的鎖定）。方向取兩窗口期望值的平均；
     * 任一窗口無期望值時以另一窗口為準，兩者皆無時回傳 null。
     */
    fun weeklyLockFromSummary(summary: WeeklySummary?): WeeklyLock? {
        if (summary == null) return null
        val expected = summary.scores.mapNotNull { it.expectedPct }
        if (expected.isEmpty()) return null
        val mean = expected.average()
        val detail = summary.scores
            .sortedBy { it.sessions }
            .joinToString("；") { score ->
                val text = score.expectedPct?.let { "${signed(it)}%" } ?: "無期望值"
                "${score.sessions}日期望 $text"
            }
        return WeeklyLock(summary.targetFriday, mean, detail)
    }

    /**
     * 由 forecast_locks 挑出今日的方法七 HHT 鎖定：07:30 定案（FINAL）
     * 優先，無定案時用前晚 21:30 初估（PREVIEW）；無鎖定回傳 null。
     * 方向以方法七自己的 55／45 門檻判定（ForecastEngine.call），
     * 帳戶的跟進門檻另外在 evalHht 把關，不影響鎖定本身。
     */
    fun hhtLockFromForecasts(locks: List<ForecastLock>, today: LocalDate): HhtLock? {
        val candidates = locks.filter { it.method == ForecastMethod.HHT && it.target == today }
        val lock = candidates.firstOrNull { it.stage == LockStage.FINAL }
            ?: candidates.firstOrNull { it.stage == LockStage.PREVIEW }
            ?: return null
        return HhtLock(today, ForecastEngine.call(lock.probability), lock.probability, lock.stage)
    }

    // ------------------------------------------------------------------
    // 方法一技術子模型（Space techProbability：actions.ts TECH_SUB_DEFAULTS）
    // ------------------------------------------------------------------
    /**
     * 技術子模型參數（預設值即 Space 長期沿用的公開值；模擬交易的 gp_model
     * 帳戶固定用預設值，不跟方法一面板的手動調整走）。
     */
    data class TechSubParams(
        val baseWindow: Int = 100,
        val momWeight: Double = 1.5,
        val momCap: Double = 6.0,
        val devWeight: Double = 1.0,
        val devCap: Double = 5.0,
    )

    /**
     * 方法一技術子模型的上漲機率（對照 Space actions.ts techProbability）：
     * 基礎機率＝近 baseWindow 個交易日的上漲比例，加上 5 日動能（每 +1%
     * 加 momWeight 點，上限 momCap）與 MA20 乖離（每 +1% 加 devWeight 點，
     * 上限 devCap），結果夾在 5–95%。
     *
     * closes 為加權指數日線收盤（已收盤資料，愈新愈後）。基礎機率取最後
     * baseWindow 個交易日的漲跌：需 baseWindow + 1 筆收盤才能算滿
     * baseWindow 個漲跌，資料較少時以現有的漲跌計算；無收盤時回傳 50。
     * 注意：Space 的 changePct 由 TWSE 直接提供，含歷史首日的漲跌；
     * 本函式只有收盤價，歷史不足 baseWindow + 1 筆時分母為現有的漲跌
     * 筆數（比 Space 的天數分母少 1，差距約上漲率／筆數，30 筆時約
     * 1.7 點內）；滿 baseWindow + 1 筆後與 Space 完全一致。
     * 動能取 last 對 5 個交易日前收盤的漲幅（需 ≥ 6 筆），乖離取 last
     * 對近 20 日均線的偏離（需 ≥ 20 筆）。
     */
    fun techProbability(closes: List<Double>, p: TechSubParams = TechSubParams()): Double {
        if (closes.isEmpty()) return 50.0
        val last = closes.last()
        val window = closes.takeLast(p.baseWindow + 1)
        val changes = window.zipWithNext { a, b -> b > a }
        val base = if (changes.isEmpty()) 50.0
        else changes.count { it }.toDouble() / changes.size * 100
        var adj = 0.0
        if (closes.size >= 6) {
            val ref = closes[closes.size - 6]
            if (ref > 0) {
                val mom5 = (last - ref) / ref * 100
                adj += (mom5 * p.momWeight).coerceIn(-p.momCap, p.momCap)
            }
        }
        if (closes.size >= 20) {
            val ma20 = closes.takeLast(20).average()
            if (ma20 > 0) {
                val dev = (last - ma20) / ma20 * 100
                adj += (dev * p.devWeight).coerceIn(-p.devCap, p.devCap)
            }
        }
        return (base + adj).coerceIn(5.0, 95.0)
    }

    // ------------------------------------------------------------------
    // 各帳戶訊號評估（private）
    // ------------------------------------------------------------------
    /**
     * gp_model：方法一技術子模型訊號（[techProbability]：100 日上漲比例＋
     * 動量＋MA20 乖離）。機率 ≥ 進場門檻時現金全數買進 0050、≤ 出場門檻時
     * 0050 全數賣出轉現金，介於中間維持現狀。
     * 日線不足 30 筆時本檢查點不交易（與 Space runSimCheckpoint 的
     * hist.length < 30 門檻相同）。
     */
    private fun evalGp(book: AccountBook, input: SimCheckpointInput, params: GpParams) {
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("gp_model：0050 無即時價，本檢查點不交易。")
            return
        }
        if (input.indexCloses.size < 30) {
            book.signals.add("gp_model：指數日線不足 30 筆，技術子模型無法計算，本檢查點不交易。")
            return
        }
        val prob = techProbability(input.indexCloses)
        val probTxt = "技術子模型上漲機率 ${fmt1(prob)}%"
        when {
            prob >= params.entryThreshold -> {
                book.buyAll(INDEX_PROXY, price,
                    "$probTxt ≥ ${fmt1(params.entryThreshold)}%：現金全數買進 0050")
            }
            prob <= params.exitThreshold -> {
                book.sellAll(INDEX_PROXY, price,
                    "$probTxt ≤ ${fmt1(params.exitThreshold)}%：0050 全數賣出轉現金")
            }
            else -> book.signals.add("$probTxt，介於門檻之間，維持現狀。")
        }
    }

    /**
     * ma_cross（DMAC）：21 檔逐檔各自的雙均線訊號。均線以前一日收盤計算
     * 前一根、接上檢查點即時價計算當根；黃金交叉（短均線由下上穿長均線）
     * 買進至等權重目標（帳本總值 ÷ 21）、死亡交叉全數賣出。
     * 單一檔資料不足或無價時跳過該檔，不中斷其他檔。
     */
    private fun evalDmac(book: AccountBook, input: SimCheckpointInput, params: DmacParams) {
        // 範圍檢查用 Space 的 DMAC 定義（短 2–60、長 10–250、短＜長）；
        // 不沿用 MarketEngine.validateMaParams，它的長均線上限是 200。
        val rangeError = when {
            params.fastPeriod !in 2..60 -> "短均線須為 2–60 日。"
            params.slowPeriod !in 10..250 -> "長均線須為 10–250 日。"
            params.fastPeriod >= params.slowPeriod -> "短均線須小於長均線。"
            else -> null
        }
        if (rangeError != null) {
            book.signals.add("DMAC：$rangeError")
            return
        }
        val equity = book.equity(input.prices)
        val targetValue = equity / TRADABLE_UNIVERSE.size
        for (code in TRADABLE_UNIVERSE) {
            val price = input.prices[code] ?: continue
            val closes = input.stockCloses[code] ?: continue
            if (closes.size < params.slowPeriod + 1) continue
            val fastPrev = sma(closes, params.fastPeriod) ?: continue
            val slowPrev = sma(closes, params.slowPeriod) ?: continue
            val withNow = closes + price
            val fastNow = sma(withNow, params.fastPeriod) ?: continue
            val slowNow = sma(withNow, params.slowPeriod) ?: continue
            if (fastPrev <= slowPrev && fastNow > slowNow) {
                val held = book.positions[code]?.shares ?: 0L
                val want = floor((targetValue - held * price) / price).toLong()
                if (want > 0) {
                    book.buy(code, price, want,
                        "DMAC 黃金交叉（SMA${params.fastPeriod} ${fmt2(fastNow)} 上穿 " +
                            "SMA${params.slowPeriod} ${fmt2(slowNow)}）：買進至等權重目標")
                }
            } else if (fastPrev >= slowPrev && fastNow < slowNow) {
                book.sellAll(code, price,
                    "DMAC 死亡交叉（SMA${params.fastPeriod} ${fmt2(fastNow)} 下穿 " +
                        "SMA${params.slowPeriod} ${fmt2(slowNow)}）：全數賣出")
            }
        }
    }

    /**
     * dca：每月第一個交易日的 09:05 檢查點，固定金額買進 0050
     *（整數股數、餘額留現金），其餘時點不動作。
     */
    private fun evalDca(book: AccountBook, input: SimCheckpointInput, params: DcaParams) {
        if (input.checkpoint != SimCheckpoint.C0905) return
        // a48：指數日線過期時無法確認是否為本月第一個交易日——不猜，
        // 本檢查點不動作（日線補齊後若仍是本月首個交易日，下一個
        // 09:05 檢查點會再判斷；本月已買過另有 dcaAlreadyBoughtThisMonth 守門）。
        if (input.indexBarsStale) {
            book.signals.add("DCA：加權指數日線逾 10 天未更新，無法確認是否為本月第一個交易日，本檢查點不動作。")
            return
        }
        if (!input.isFirstSessionOfMonth) {
            book.signals.add("DCA：非本月第一個交易日，本檢查點不動作。")
            return
        }
        // a46：本月已買過（DB 查到的既有買進）就不再買，防檢查點重跑／
        // 手動重跑造成同月兩筆 DCA 買進；DB 層另有 sim_trades 唯一索引背書。
        if (input.dcaAlreadyBoughtThisMonth) {
            book.signals.add("DCA：本月已有 0050 買進紀錄，本檢查點不重複買進。")
            return
        }
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("DCA：0050 無即時價，本檢查點不交易。")
            return
        }
        val shares = floor(params.monthlyAmount / price).toLong()
        if (shares <= 0) {
            book.signals.add("DCA：每月投入金額不足買進 1 股 0050。")
            return
        }
        book.buy(INDEX_PROXY, price, shares,
            "DCA 月投：每月第一個交易日固定 NT$${fmt0(params.monthlyAmount)} 買進 0050")
    }

    /** buyhold：開局第一個檢查點把現金全數買進 0050，之後不再交易。 */
    private fun evalBuyhold(book: AccountBook, input: SimCheckpointInput) {
        if (book.tradeCount > 0) return
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("買進持有：0050 無即時價，開局買進順延到下一個檢查點。")
            return
        }
        book.buyAll(INDEX_PROXY, price, "買進持有開局：現金全數買進 0050，之後不再交易")
    }

    /**
     * weekly：方法六週期望值。本週部位跟隨週五鎖定：兩窗口平均期望值
     * 超過 ＋持平帶判偏漲（現金全數買進 0050）、低於 −持平帶判偏跌
     *（0050 全數賣出轉現金）、帶內維持現狀。每個檢查點都評估一次——
     * 第一筆交易後帳戶已在目標狀態，後續檢查點自然不再動作，
     * 直到次週五的新鎖定生效。
     */
    private fun evalWeekly(book: AccountBook, input: SimCheckpointInput, params: WeeklyParams) {
        val lock = input.weeklyLock
        if (lock == null) {
            book.signals.add("weekly：本週尚無方法六週鎖定，本檢查點不交易。")
            return
        }
        if (lock.targetFriday != fridayOfWeek(input.date)) {
            book.signals.add("weekly：週鎖定目標週五 ${lock.targetFriday} 與本週不符，本檢查點不交易。")
            return
        }
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("weekly：0050 無即時價，本檢查點不交易。")
            return
        }
        val mean = lock.meanExpectedPct
        val band = params.flatBand
        val avgTxt = "兩窗口平均 ${signed(mean)}%（±${fmt2(band)}% 持平帶判" +
            if (mean > band) "偏漲" else if (mean < -band) "偏跌" else "持平"
        val detail = if (lock.detail.isEmpty()) "" else "${lock.detail}；"
        when {
            mean > band -> book.buyAll(INDEX_PROXY, price,
                "方法六週鎖定（目標週五 ${lock.targetFriday}）：$detail$avgTxt）→ 現金全數買進 0050")
            mean < -band -> book.sellAll(INDEX_PROXY, price,
                "方法六週鎖定（目標週五 ${lock.targetFriday}）：$detail$avgTxt）→ 0050 全數賣出轉現金")
            else -> book.signals.add(
                "方法六週鎖定（目標週五 ${lock.targetFriday}）：$detail$avgTxt），維持現狀。")
        }
    }

    /**
     * hht：方法七 HHT 每日鎖定決定當日部位。偏漲買進、偏跌賣出、持平
     * 維持現狀；帳戶的跟進門檻另外把關——偏漲鎖定機率未達買進門檻、
     * 或偏跌鎖定機率未達賣出門檻時維持現狀（鎖定未記錄機率時只依方向跟進）。
     * 資料品質有問題的鎖定不採用，當日無鎖定不交易。
     */
    private fun evalHht(book: AccountBook, input: SimCheckpointInput, params: HhtParams) {
        val lock = input.hhtLock
        if (lock == null || lock.date != input.date) {
            book.signals.add("hht：今日尚無方法七 HHT 鎖定，本檢查點不交易。")
            return
        }
        if (!lock.dataQualityOk) {
            book.signals.add("hht：今日 HHT 鎖定被標記資料品質問題，不採用。")
            return
        }
        if (lock.direction == MarketCall.FLAT) {
            book.signals.add("hht：今日 HHT 鎖定為持平，維持現狀。")
            return
        }
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("hht：0050 無即時價，本檢查點不交易。")
            return
        }
        val prob = lock.probability
        val probTxt = prob?.let { "上漲機率 ${fmt1(it)}%" } ?: "機率未記錄"
        val kindTxt = if (lock.stage == LockStage.FINAL) "定案" else "初估"
        val gatedOut = prob != null && (
            lock.direction == MarketCall.UP && prob < params.buyThreshold ||
                lock.direction == MarketCall.DOWN && prob > params.sellThreshold
            )
        if (gatedOut) {
            book.signals.add(
                "hht：今日 HHT ${input.date} $kindTxt${lock.direction.label}（$probTxt）未達跟進門檻，維持現狀。")
            return
        }
        if (lock.direction == MarketCall.UP) {
            book.buyAll(INDEX_PROXY, price,
                "方法七 HHT ${input.date} $kindTxt${lock.direction.label}（$probTxt，" +
                    "跟進門檻 ≥${fmt1(params.buyThreshold)}%）：現金全數買進 0050")
        } else {
            book.sellAll(INDEX_PROXY, price,
                "方法七 HHT ${input.date} $kindTxt${lock.direction.label}（$probTxt，" +
                    "跟進門檻 ≤${fmt1(params.sellThreshold)}%）：0050 全數賣出轉現金")
        }
    }

    /**
     * bbands：布林帶均值回歸（母體標準差，與 Space bbandsSeries 相同）。
     * 以 0050 日線收盤算布林帶，檢查點價格下穿下軌時現金全數買進、
     * 上穿上軌時全數賣出；穿越以前一日收盤與當根軌道的位置判斷，
     * 未穿越維持現狀。
     */
    private fun evalBbands(book: AccountBook, input: SimCheckpointInput, params: BbParams) {
        val price = input.prices[INDEX_PROXY]
        if (price == null) {
            book.signals.add("bbands：0050 無即時價，本檢查點不交易。")
            return
        }
        val closes = input.stockCloses[INDEX_PROXY]
        if (closes == null || closes.size < params.period + 1) {
            book.signals.add("bbands：0050 日線不足 ${params.period + 1} 筆，布林帶無法計算。")
            return
        }
        val prev = bollingerLast(closes, params.period, params.multiplier) ?: return
        val now = bollingerLast(closes + price, params.period, params.multiplier) ?: return
        val lastClose = closes.last()
        val bandTxt = "${params.period} 日・${fmt1(params.multiplier)}σ" +
            "（上軌 ${fmt2(now.upper)}／中軌 ${fmt2(now.mid)}／下軌 ${fmt2(now.lower)}）"
        if (lastClose >= prev.lower && price < now.lower) {
            book.buyAll(INDEX_PROXY, price, "布林帶均值回歸：價格 $price 下穿下軌（$bandTxt）→ 現金全數買進 0050")
        } else if (lastClose <= prev.upper && price > now.upper) {
            book.sellAll(INDEX_PROXY, price, "布林帶均值回歸：價格 $price 上穿上軌（$bandTxt）→ 0050 全數賣出轉現金")
        } else {
            book.signals.add("布林帶均值回歸：價格 $price 未穿越軌道（$bandTxt），維持現狀。")
        }
    }

    // ------------------------------------------------------------------
    // 交易執行（private：只改帳本工作複本，不碰 DB）
    // ------------------------------------------------------------------
    /**
     * 一個檢查點內一本帳戶的工作帳本。同一檔同一檢查點只會產生一筆買進
     * 或一筆賣出（各帳戶的規則本身每檢查點每檔最多一個動作，與 Space
     * simBuy / simSell 的重複交易防護結果相同）。
     */
    private class AccountBook(
        val key: SimAccountKey,
        initial: SimAccountState,
        input: SimCheckpointInput,
    ) {
        var cash = initial.cash
        val positions = initial.positions.toMutableMap()
        // 換日清空今日已買進紀錄（當日買進不可當日賣出）。
        val boughtToday = (if (initial.lastDate == input.date) initial.boughtToday else emptyMap())
            .toMutableMap()
        var tradeCount = initial.tradeCount
        val trades = mutableListOf<SimTrade>()
        val signals = mutableListOf<String>()
        private val date = input.date
        private val checkpoint = input.checkpoint
        private val openingTotal = initial.openingTotal

        fun equity(prices: Map<String, Double>): Double =
            round2(cash + positions.values.sumOf { (prices[it.code] ?: it.avgCost) * it.shares })

        fun buyAll(code: String, price: Double, signal: String): SimTrade? =
            buy(code, price, Long.MAX_VALUE, signal)

        /**
         * 買進整數股：股數取 min(指定股數, 現金可買股數)；手續費併入成本
         *（均價＝（原成本＋本次總成本）／總股數），現金扣總成本。
         * 股數 ≤ 0 時不交易、回傳 null。
         */
        fun buy(code: String, price: Double, wantedShares: Long, signal: String): SimTrade? {
            val shares = min(wantedShares, SimCosts.maxAffordableShares(cash, price))
            if (shares <= 0) {
                signals.add("$signal：現金不足或已持有，無可買股數。")
                return null
            }
            val amount = round2(shares * price)
            val commission = SimCosts.commission(amount)
            val totalCost = round2(amount + commission)
            val cashAfter = round2(cash - totalCost)
            val old = positions[code]
            val totalShares = (old?.shares ?: 0L) + shares
            val avgCost = if (old == null) round4(totalCost / shares)
            else round4((old.avgCost * old.shares + totalCost) / totalShares)
            positions[code] = SimPosition(code, totalShares, avgCost)
            boughtToday[code] = (boughtToday[code] ?: 0L) + shares
            cash = cashAfter
            tradeCount++
            val trade = SimTrade(date, checkpoint, key, code, SimSide.BUY, shares, price,
                amount, commission, 0.0, cashAfter, null, signal)
            trades.add(trade)
            signals.add("${key.label}：買進 $code $shares 股 @ $price（$signal）")
            return trade
        }

        /**
         * 全數賣出可賣股數（扣除今日剛買進的股數，當日買進不可賣）。
         * 手續費＋證交稅由賣出金額扣除；已實現損益＝實收 − 均價 × 股數。
         * 無部位或無可賣股數時不交易、回傳 null。
         */
        fun sellAll(code: String, price: Double, signal: String): SimTrade? {
            val pos = positions[code]
            if (pos == null || pos.shares <= 0) {
                signals.add("$signal：無 $code 部位可賣。")
                return null
            }
            val sellable = max(0L, pos.shares - (boughtToday[code] ?: 0L))
            if (sellable <= 0) {
                signals.add("$signal：$code 皆為今日買進，不可當日賣出。")
                return null
            }
            val amount = round2(sellable * price)
            val commission = SimCosts.commission(amount)
            val tax = SimCosts.tax(amount, code)
            val proceeds = round2(amount - commission - tax)
            val realizedPnl = round2(proceeds - pos.avgCost * sellable)
            val cashAfter = round2(cash + proceeds)
            val remaining = pos.shares - sellable
            if (remaining > 0) positions[code] = pos.copy(shares = remaining)
            else positions.remove(code)
            cash = cashAfter
            tradeCount++
            val trade = SimTrade(date, checkpoint, key, code, SimSide.SELL, sellable, price,
                amount, commission, tax, cashAfter, realizedPnl, signal)
            trades.add(trade)
            signals.add("${key.label}：賣出 $code $sellable 股 @ $price（$signal）")
            return trade
        }

        fun finish(): SimAccountState = SimAccountState(
            key = key, cash = cash, positions = positions.toMap(),
            boughtToday = boughtToday.toMap(), tradeCount = tradeCount,
            lastDate = date, openingTotal = openingTotal,
        )
    }

    // ------------------------------------------------------------------
    // 小工具（private）
    // ------------------------------------------------------------------
    /** 簡單移動平均（取最後 period 筆；不足回傳 null）。 */
    private fun sma(values: List<Double>, period: Int): Double? {
        if (values.size < period) return null
        return values.takeLast(period).average()
    }

    private data class Bollinger(val mid: Double, val upper: Double, val lower: Double)

    /**
     * 最後一根的布林帶（母體標準差：變異數除以 period，與 Space
     * bbandsSeries 相同）。資料不足 period 筆回傳 null。
     */
    private fun bollingerLast(values: List<Double>, period: Int, mult: Double): Bollinger? {
        if (values.size < period) return null
        val window = values.takeLast(period)
        val mid = window.average()
        val variance = window.sumOf { (it - mid) * (it - mid) } / period
        val sd = sqrt(variance)
        return Bollinger(mid, mid + mult * sd, mid - mult * sd)
    }

    private fun fmt0(value: Double) = String.format(java.util.Locale.TAIWAN, "%.0f", value)
    private fun fmt1(value: Double) = String.format(java.util.Locale.TAIWAN, "%.1f", value)
    private fun fmt2(value: Double) = String.format(java.util.Locale.TAIWAN, "%.2f", value)
    private fun signed(value: Double) = String.format(java.util.Locale.TAIWAN, "%+.2f", value)
}
