package app.globalmarketlab.mobile

import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * 口訣帳戶 era 2 的純邏輯引擎（對照 Space 版 server/src/actions.ts 的
 * executeBuy / executeSell 與 recordPortfolioTrade 的交易規則，以及
 * sim-trading.tsx 的 era 2 重開說明）。
 *
 * - Android 從來沒有口訣「交易」帳本：MantraReplay.kt 只是 8 則口訣的
 *   歷史評分重播（算對錯次數），不是交易帳本；本檔案是第一本口訣交易
 *   帳本，直接以 era 2 的新狀態開局，沒有舊帳本可封存。
 * - 開局：現金與七本比較帳戶共用 [SimAccounts.STARTING_CASH]、零持股、
 *   開局日 2026-12-10；開局日之前 [runMantraCheckpoint] 只回傳預告，
 *   不交易、不列入排名。
 * - 不含 UI、不寫 DB：逐檔盤中行情（昨收／開盤／最高／最低／現價）與
 *   日線收盤由呼叫端（整合層）在檢查點當下備齊，包成
 *   [MantraCheckpointInput] 傳入；本檔案只算訊號與交易，回傳更新後的
 *   [MantraAccountState] 與交易紀錄，由整合層再寫入 sim_accounts /
 *   sim_positions / sim_trades 等表（與七本帳戶同一套表、同一 key
 *   命名空間，見 [KEY]）。
 * - 交易規則（與 Space executeBuy / executeSell 逐項對齊）：
 *   整張買賣（1 張＝1,000 股）、不買零股、每次買訊只買 1 張（現金不
 *   夠買 1 張就不買）、費稅 0、當日買進當日不可賣；16 檔核心賣出時
 *   只賣超出 1 張的部分（建立部位後才適用——部位為 1 張時不賣），
 *   任選賣出時全數賣出可賣股數、賣光即空出換股名額（同時最多
 *   持有 10 檔任選）；同一檔同一檢查點最多一筆交易。
 * - 任選池由當下觀察名單動態推導：觀察名單扣除 16 檔核心（見 [pickPool]），
 *   觀察名單增減股票時任選池跟著變；觀察名單為空時才用 [DEFAULT_PICK_16] 備援。
 * - 訊號依八條口訣（見 [TEXTS]），大漲／大跌為相對昨日收盤 ±1%、
 *   小漲／小跌 ±0.3%～1%、橫盤 ±0.3% 內；檢查點與其他七本相同
 *   （09:05／12:10／13:20）。各檢查點的口訣分工與優先順序見 [decide]。
 * - 口訣 02「下午大跌次日買」是跨日訊號：12:10 判定後只記錄、不當
 *   日買，寫入 [MantraAccountState.pendingBuy]，次一交易日的第一個
 *   檢查點再執行（該檢查點若對同檔發出賣訊，賣訊優先、待買取消）。
 *   待買清單須由整合層隨帳戶現況一起持久化（見 [encodePendingBuy] /
 *   [decodePendingBuy]），否則跨日後遺失。
 */
object MantraAccount {
    /** 口訣帳戶在 sim_accounts 等表的 key（與七本帳戶同一命名空間）。 */
    const val KEY = "mantra"

    /** 口訣帳戶在比較區的顯示名稱。 */
    const val LABEL = "方法 2・口訣策略"

    /** era 2 開局日：2026-12-10（星期四）。此前只顯示預告，不交易。 */
    val START_DATE: LocalDate = LocalDate.of(2026, 12, 10)

    /** 1 張＝1,000 股；買賣皆以整張為單位，不買零股。 */
    const val LOT_SHARES = 1000L

    /** 任選標的同時持有上限（檔數）；換股須先全賣一檔、空出名額。 */
    const val MAX_PICK_SLOTS = 10

    /** 大漲／大跌門檻：相對昨日收盤 ±1%。 */
    const val BIG_MOVE_PCT = 1.0

    /** 橫盤帶：相對昨日收盤 ±0.3% 內；小漲／小跌為 ±0.3%～1%。 */
    const val FLAT_BAND_PCT = 0.3

    /** 八條口訣原文（與 MantraReplay.kt 的 rules 逐字相同）。 */
    val TEXTS: Map<String, String> = mapOf(
        "01" to "早上大跌就要買，早上大漲就要賣",
        "02" to "下午大漲不追，下午大跌次日買",
        "03" to "早上大跌不割，不漲不跌就睡覺",
        "04" to "不沖高不賣，不跳水不買，橫盤不交易",
        "05" to "買陰不買陽，賣陽不賣陰",
        "06" to "逆勢而動，方為英雄",
        "07" to "高低盤整，再等一等",
        "08" to "高位橫盤再沖高，抓住時機趕緊拋",
    )

    /**
     * 16 檔核心（與 Space 的 HOLDING_STOCKS 相同，順序相同；只取代號，
     * 不含任何股數與成本）。
     */
    val CORE_16: List<String> = listOf(
        "0050", "0056", "00878", "00919", "006208", "00687B",
        "00646", "00662", "00679B", "00918", "00891",
        "00927", "00937B", "009800", "1101", "2884",
    )

    /**
     * 備援任選池：原寫死的 16 檔任選（與 Space 的 MANTRA_PICK_SYMBOLS 相同，
     * 只取代號，含 ETF 00713／00929）。僅在觀察名單為空時使用（見 [pickPool]），
     * 平時不參與推導；觀察名單有任何一檔時一律以觀察名單為準。
     */
    val DEFAULT_PICK_16: List<String> = listOf(
        "2330", "2454", "2317", "2382", "3231",
        "2303", "2603", "2881", "2412", "6669",
        "3017", "2308", "3711", "2408", "00713", "00929",
    )

    /**
     * 任選池：當下觀察名單扣除 16 檔核心（與 Space 相同推導：任選＝觀察名單 − 核心）。
     * - watchlistCodes：呼叫端傳入的當下觀察名單代號（MarketStore.watchlist()，
     *   SQLite watchlist 表，執行期可新增／移除；去重後使用，順序不重要）。
     * - 觀察名單增減股票時任選池跟著變：新增一檔非核心 → 進任選池；
     *   移除一檔任選 → 離開任選池。已持有部位不受影響（部位仍列在明細，
     *   唯離開宇宙的代號不再被評估、不再發出新訊號）。
     * - 備援：觀察名單為空（全新安裝尚未加入任何觀察股、或讀取失敗）時，
     *   改用 [DEFAULT_PICK_16]，口訣帳戶仍可交易；觀察名單有任何一檔時不用備援。
     */
    fun pickPool(watchlistCodes: List<String>): List<String> {
        val picks = watchlistCodes.filter { it !in CORE_16 }.distinct()
        return if (picks.isEmpty()) DEFAULT_PICK_16 else picks
    }

    /**
     * 口訣帳戶可交易宇宙：16 檔核心＋任選池（任選池由觀察名單動態推導，見 [pickPool]；
     * 七本帳戶的 21 檔宇宙 [SimAccounts.TRADABLE_UNIVERSE] 不動）。
     */
    fun universe(watchlistCodes: List<String>): List<String> = CORE_16 + pickPool(watchlistCodes)

    /** 該日期是否已到 era 2 開局日（已到才交易、才列入排名）。 */
    fun isLive(date: LocalDate): Boolean = !date.isBefore(START_DATE)

    /** 開局日之前的預告文字（供比較區在 12/10 之前顯示）。 */
    fun previewMessage(date: LocalDate): String =
        if (isLive(date)) ""
        else "口訣帳戶將於 2026-12-10 開局（現金與七本帳戶相同起跑點、零持股），" +
            "今日為預告，尚未納入排名。"

    // ------------------------------------------------------------------
    // 檢查點輸入（呼叫端負責備齊資料）
    // ------------------------------------------------------------------
    /**
     * 一檔在檢查點當下的盤中行情。
     * - prevClose：昨日收盤（MIS 的 y 欄位；取不到時用最近一日收盤）。
     * - open／high／low：今日開盤／截至目前最高／最低（MIS 的 o／h／l
     *   欄位；取不到為 null，該欄位用不到的口訣自動跳過）。
     * - price：檢查點當下價格（09:05 約為開盤價；12:10／13:20 為盤中價）。
     */
    data class MantraSession(
        val prevClose: Double,
        val open: Double?,
        val high: Double?,
        val low: Double?,
        val price: Double,
    )

    /**
     * 一個檢查點的全部輸入。
     * - sessions：每檔的盤中行情；缺行情的代號該檢查點不交易。
     * - stockCloses：每檔 date < 今日的日線收盤（只供口訣 08 判斷昨收
     *   是否位於近 20 日收盤高位區；不足 20 筆的代號 08 不發訊）。
     */
    data class MantraCheckpointInput(
        val date: LocalDate,
        val checkpoint: SimAccounts.SimCheckpoint,
        val sessions: Map<String, MantraSession>,
        val stockCloses: Map<String, List<Double>> = emptyMap(),
    )

    // ------------------------------------------------------------------
    // 帳戶現況與交易紀錄（純資料，不碰 DB）
    // ------------------------------------------------------------------
    /**
     * 口訣帳戶的現況（欄位與 [SimAccounts.SimAccountState] 一一對應，
     * 另加口訣 02 的跨日待買清單）。
     * - boughtToday：今日已買進股數——當日買進的股不可當日賣出；換日
     *   （lastDate 與檢查點日期不同）時由引擎自動清空。
     * - pendingBuy：口訣 02「下午大跌次日買」排入的待買代號；
     *   pendingBuyDates 為每檔各自的排入日期（a48：舊版共用單一
     *   pendingBuyDate 時，後排入的檔會把先排入檔的執行日往後推；
     *   每檔須在自己排入日的次一交易日執行）。
     */
    data class MantraAccountState(
        val key: String = KEY,
        val cash: Double,
        val positions: Map<String, SimAccounts.SimPosition> = emptyMap(),
        val boughtToday: Map<String, Long> = emptyMap(),
        val tradeCount: Int = 0,
        val lastDate: LocalDate? = null,
        val openingTotal: Double = SimAccounts.STARTING_CASH,
        val pendingBuy: Set<String> = emptySet(),
        val pendingBuyDates: Map<String, LocalDate> = emptyMap(),
    ) {
        /** 部位市值（無即時價時以均價估，與七本帳戶的 fallback 相同）。 */
        fun positionsValue(prices: Map<String, Double>): Double =
            SimAccounts.round2(positions.values.sumOf { (prices[it.code] ?: it.avgCost) * it.shares })

        /** 總值＝現金＋部位市值。 */
        fun totalValue(prices: Map<String, Double>): Double =
            SimAccounts.round2(cash + positionsValue(prices))

        /** 開局至今報酬率（%），排名的依據。 */
        fun returnPct(prices: Map<String, Double>): Double =
            if (openingTotal > 0) (totalValue(prices) / openingTotal - 1) * 100 else 0.0

        /**
         * 轉成七本帳戶的現況型別（供整合層在 SimAccountKey 加入 mantra
         * 後，把口訣帳戶併入同一批排名／明細流程時呼叫；待買清單不帶入，
         * 須另外以 [encodePendingBuy] 持久化）。
         */
        fun toSimAccountState(key: SimAccounts.SimAccountKey): SimAccounts.SimAccountState =
            SimAccounts.SimAccountState(
                key = key, cash = cash, positions = positions,
                boughtToday = boughtToday, tradeCount = tradeCount,
                lastDate = lastDate, openingTotal = openingTotal,
            )
    }

    /** 一筆口訣帳戶交易（費稅為 0：commission 與 tax 恆為 0，不寫入本型別）。 */
    data class MantraTrade(
        val date: LocalDate,
        val checkpoint: SimAccounts.SimCheckpoint,
        val code: String,
        val side: SimAccounts.SimSide,
        val shares: Long,
        val price: Double,
        val amount: Double,
        val cashAfter: Double,
        val realizedPnl: Double?,
        val signal: String,
        val mantra: String,
    ) {
        /**
         * 轉成七本帳戶的交易型別（供整合層在 SimAccountKey 加入 mantra
         * 後，把口訣交易寫入同一張 sim_trades 表時呼叫；手續費與稅皆為 0）。
         */
        fun toSimTrade(key: SimAccounts.SimAccountKey): SimAccounts.SimTrade =
            SimAccounts.SimTrade(
                date, checkpoint, key, code, side, shares, price, amount,
                0.0, 0.0, cashAfter, realizedPnl, signal,
            )
    }

    /** 一個檢查點的結果：更新後現況、本檢查點的交易、訊號文字。 */
    data class MantraAccountResult(
        val state: MantraAccountState,
        val trades: List<MantraTrade>,
        val signals: List<String>,
    )

    data class MantraCheckpointResult(
        val date: LocalDate,
        val checkpoint: SimAccounts.SimCheckpoint,
        val result: MantraAccountResult,
        val preview: Boolean,
    )

    /** 開一本新帳戶：現金與七本帳戶相同起跑點、零持股（era 2 開局狀態）。 */
    fun newAccount(): MantraAccountState =
        MantraAccountState(cash = SimAccounts.STARTING_CASH)

    /** 待買清單的持久化字串（逗號分隔代號；空清單為空字串）。 */
    fun encodePendingBuy(state: MantraAccountState): String =
        state.pendingBuy.sorted().joinToString(",")

    /**
     * 還原待買清單（未知代號忽略；格式錯誤不拋錯、回傳空集合）。
     * universe 為當下觀察名單推導出的宇宙（見 [universe]）：已離開觀察名單的
     * 代號不再是可交易宇宙，待買一併失效。
     */
    fun decodePendingBuy(text: String?, universe: List<String>): Set<String> =
        text.orEmpty().split(",").map { it.trim() }.filter { it in universe }.toSet()

    /** 待買清單逐檔排入日的持久化字串（`代號:YYYY-MM-DD` 逗號分隔；空為空字串）。 */
    fun encodePendingBuyDates(state: MantraAccountState): String =
        state.pendingBuyDates.entries.sortedBy { it.key }
            .joinToString(",") { (code, date) -> "$code:$date" }

    /**
     * 還原待買逐檔排入日（未知代號／格式錯誤的段忽略）。舊版資料只有單一
     * pending_buy_date、沒有逐檔日期時，以 fallbackDate 補齊各檔（舊語義）；
     * 新寫入後一律為逐檔日期。
     */
    fun decodePendingBuyDates(
        text: String?,
        pendingBuy: Set<String>,
        fallbackDate: LocalDate? = null,
    ): Map<String, LocalDate> {
        val parsed = text.orEmpty().split(",").mapNotNull { segment ->
            val parts = segment.trim().split(":")
            if (parts.size != 2) return@mapNotNull null
            val code = parts[0].trim()
            val date = runCatching { LocalDate.parse(parts[1].trim()) }.getOrNull()
            if (code in pendingBuy && date != null) code to date else null
        }.toMap()
        if (fallbackDate == null) return parsed
        val out = parsed.toMutableMap()
        for (code in pendingBuy) out.putIfAbsent(code, fallbackDate)
        return out
    }

    // ------------------------------------------------------------------
    // 檢查點執行
    // ------------------------------------------------------------------
    /**
     * 執行一個檢查點：依序評估宇宙各檔（universe 由呼叫端以當下觀察名單
     * 推導，見 [universe]），各檔的評估失敗只影響該檔（訊號寫入 signals，
     * 不中斷其他檔，與七本帳戶的 try/catch 相同）。
     * 開局日之前回傳預告（preview = true），現況原封不動、不交易。
     */
    fun runMantraCheckpoint(
        input: MantraCheckpointInput,
        state: MantraAccountState,
        universe: List<String>,
    ): MantraCheckpointResult {
        if (!isLive(input.date)) {
            return MantraCheckpointResult(
                input.date, input.checkpoint,
                MantraAccountResult(state, emptyList(), listOf(previewMessage(input.date))),
                preview = true,
            )
        }
        val book = MantraBook(state, input, universe)
        for (code in universe) {
            runCatching { evalCode(book, input, code) }.onFailure { error ->
                book.signals.add("口訣策略：$code 本檢查點評估失敗（${error.message}），未交易。")
            }
        }
        return MantraCheckpointResult(
            input.date, input.checkpoint,
            MantraAccountResult(book.finish(), book.trades, book.signals),
            preview = false,
        )
    }

    /**
     * 評估一檔在一個檢查點的動作（同一檔同一檢查點最多一筆交易）。
     * 優先順序：賣訊 ＞ 買訊 ＞ 口訣 02 待買執行；口訣 02 當日只排入、
     * 不買入（見 [decide]）。
     */
    private fun evalCode(book: MantraBook, input: MantraCheckpointInput, code: String) {
        val session = input.sessions[code]
        if (session == null) {
            book.signals.add("口訣策略：$code 本檢查點無盤中行情，未交易。")
            return
        }
        if (session.price <= 0 || session.prevClose <= 0) {
            book.signals.add("口訣策略：$code 盤中行情異常（現價或昨收 ≤ 0），未交易。")
            return
        }
        val pendingDate = book.pendingBuyDates[code]
        val pending = code in book.pendingBuy &&
            pendingDate != null && input.date > pendingDate
        val closes = input.stockCloses[code] ?: emptyList()
        val decision = decide(code, session, closes, input.checkpoint)
        when {
            decision.side == SimAccounts.SimSide.SELL -> {
                book.sell(code, session.price, decision.reason, decision.mantra)
                book.dropPending(code)
            }
            decision.side == SimAccounts.SimSide.BUY -> {
                book.buy(code, session.price, decision.reason, decision.mantra)
                book.dropPending(code)
            }
            decision.setPending -> {
                book.setPending(code)
                book.signals.add(decision.reason)
            }
            pending -> {
                book.buy(code, session.price, "02：前一日下午大跌，次日買訊：買進 1 張 $code", "02")
                book.dropPending(code)
            }
            decision.reason.isNotEmpty() -> book.signals.add(decision.reason)
        }
    }

    /**
     * 一檔的口訣判決（只決定方向與理由，不動帳本）。
     *
     * 漲跌幅皆以昨日收盤為基準：大漲／大跌 ±1%（[BIG_MOVE_PCT]）、
     * 橫盤 ±0.3% 內（[FLAT_BAND_PCT]）、小漲／小跌介於其間。
     * 各檢查點只用當下已知的資訊：
     * - 09:05（早上）：口訣 01——開盤較昨收跌 ≥1% 買、漲 ≥1% 賣；
     *   開盤價取不到時以現價代開盤（09:05 現價約為開盤價）。口訣 03
     *   （早上大跌不割）與 07（高低盤整等待）在本檢查點不產生交易，
     *   01 已涵蓋早上大跌買進、不割即不賣出。
     * - 12:10（下午）：口訣 04 優先——盤中最高較昨收漲 ≥1% 為沖高賣、
     *   最低跌 ≥1% 為跳水買；其次口訣 06——現價較昨收漲 ≥1% 逆勢賣；
     *   現價跌 ≥1% 時口訣 02 優先於 06 的逆勢買——下午大跌不當日買，
     *   只排入次日買訊（setPending），次一交易日才執行。
     * - 13:20（近收盤）：口訣 08 優先——昨收位於近 20 日收盤高位區
     *   （不低於最高收盤的 99%）、開盤在 ±0.3% 內橫盤、且盤中最高再
     *   漲 ≥1% 為沖高賣；其次口訣 04（沖高賣／跳水買）；再其次口訣 06
     *   （現價漲 ≥1% 逆勢賣／跌 ≥1% 逆勢買）；最後口訣 05——現價較開
     *   盤跌 ≥0.3% 為陰線買、漲 ≥0.3% 為陽線賣（價差在橫盤帶內不動作，
     *   避免無意義換手）。
     * 註：口訣 04／08 的「沖高賣／跳水買」以盤中最高／最低觸及門檻為
     * 準，不另要求收盤自高點回落／自低點反彈——回落／反彈幅度是 Space
     * 回測的驗證條件，不是觸發條件。
     */
    private fun decide(
        code: String,
        session: MantraSession,
        closesBeforeToday: List<Double>,
        checkpoint: SimAccounts.SimCheckpoint,
    ): Decision {
        val prevClose = session.prevClose
        val price = session.price
        val curChg = pctChange(prevClose, price)
        val openChg = session.open?.let { pctChange(prevClose, it) }
        val highChg = session.high?.let { pctChange(prevClose, it) }
        val lowChg = session.low?.let { pctChange(prevClose, it) }
        val openToClose = session.open?.let { pctChange(it, price) }
        val nearHigh20 = closesBeforeToday.size >= 20 &&
            prevClose >= 0.99 * (closesBeforeToday.takeLast(20).maxOrNull() ?: 0.0)
        return when (checkpoint) {
            SimAccounts.SimCheckpoint.C0905 -> {
                val morningChg = openChg ?: curChg
                val basis = if (openChg != null) "開盤" else "現價"
                when {
                    morningChg <= -BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.BUY, "01",
                        "01：早上大跌（${basis}較昨收 ${fmtSigned(morningChg)}%）：買進 1 張 $code",
                    )
                    morningChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "01",
                        "01：早上大漲（${basis}較昨收 ${fmtSigned(morningChg)}%）：賣出 $code（核心留 1 張、任選全賣）",
                    )
                    else -> Decision(null, "", "")
                }
            }
            SimAccounts.SimCheckpoint.C1210 -> {
                when {
                    highChg != null && highChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "04",
                        "04：盤中沖高（最高較昨收 ${fmtSigned(highChg)}%）：賣出 $code",
                    )
                    lowChg != null && lowChg <= -BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.BUY, "04",
                        "04：盤中跳水（最低較昨收 ${fmtSigned(lowChg)}%）：買進 1 張 $code",
                    )
                    curChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "06",
                        "06：下午逆勢（現價較昨收 ${fmtSigned(curChg)}%）：賣出 $code",
                    )
                    curChg <= -BIG_MOVE_PCT -> Decision(
                        null, "02",
                        "02：下午大跌（現價較昨收 ${fmtSigned(curChg)}%），次日買訊，已排入次一交易日買進。",
                        setPending = true,
                    )
                    else -> Decision(null, "", "")
                }
            }
            SimAccounts.SimCheckpoint.C1320 -> {
                when {
                    nearHigh20 && openChg != null && abs(openChg) <= FLAT_BAND_PCT &&
                        highChg != null && highChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "08",
                        "08：高位橫盤再沖高（昨收近 20 日高點、開盤 ${fmtSigned(openChg)}%、最高 ${fmtSigned(highChg)}%）：賣出 $code",
                    )
                    highChg != null && highChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "04",
                        "04：盤中沖高（最高較昨收 ${fmtSigned(highChg)}%）：賣出 $code",
                    )
                    lowChg != null && lowChg <= -BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.BUY, "04",
                        "04：盤中跳水（最低較昨收 ${fmtSigned(lowChg)}%）：買進 1 張 $code",
                    )
                    curChg >= BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "06",
                        "06：逆勢（現價較昨收 ${fmtSigned(curChg)}%）：賣出 $code",
                    )
                    curChg <= -BIG_MOVE_PCT -> Decision(
                        SimAccounts.SimSide.BUY, "06",
                        "06：逆勢（現價較昨收 ${fmtSigned(curChg)}%）：買進 1 張 $code",
                    )
                    openToClose != null && openToClose <= -FLAT_BAND_PCT -> Decision(
                        SimAccounts.SimSide.BUY, "05",
                        "05：陰線（現價較開盤 ${fmtSigned(openToClose)}%）：買進 1 張 $code",
                    )
                    openToClose != null && openToClose >= FLAT_BAND_PCT -> Decision(
                        SimAccounts.SimSide.SELL, "05",
                        "05：陽線（現價較開盤 ${fmtSigned(openToClose)}%）：賣出 $code",
                    )
                    else -> Decision(null, "", "")
                }
            }
        }
    }

    /** 一檔的判決結果：方向（null 為不交易）、觸發口訣、理由、是否排入口訣 02 次日買。 */
    private data class Decision(
        val side: SimAccounts.SimSide?,
        val mantra: String,
        val reason: String,
        val setPending: Boolean = false,
    )

    // ------------------------------------------------------------------
    // 交易執行（private：只改帳本工作複本，不碰 DB）
    // ------------------------------------------------------------------
    /**
     * 一個檢查點內口訣帳戶的工作帳本（寫法對照 SimAccounts.AccountBook：
     * 同一檔同一檢查點只會產生一筆買進或一筆賣出）。
     * 費稅為 0：買進現金只扣金額、均價即成交價的加權平均；賣出實收即
     * 金額、已實現損益＝（賣價 − 均價）× 股數。
     */
    private class MantraBook(
        initial: MantraAccountState,
        input: MantraCheckpointInput,
        universe: List<String>,
    ) {
        /** 任選集合：宇宙扣除 16 檔核心（由當下觀察名單推導，見 [pickPool]）。 */
        private val pickSet: Set<String> = universe.filter { it !in CORE_16 }.toSet()
        var cash = initial.cash
        val positions = initial.positions.toMutableMap()
        // 換日清空今日已買進紀錄（當日買進不可當日賣出）。
        val boughtToday = (if (initial.lastDate == input.date) initial.boughtToday else emptyMap())
            .toMutableMap()
        val pendingBuy = initial.pendingBuy.toMutableSet()
        val pendingBuyDates = initial.pendingBuyDates.toMutableMap()
        var tradeCount = initial.tradeCount
        val trades = mutableListOf<MantraTrade>()
        val signals = mutableListOf<String>()
        private val date = input.date
        private val checkpoint = input.checkpoint
        private val openingTotal = initial.openingTotal

        fun setPending(code: String) {
            pendingBuy.add(code)
            pendingBuyDates[code] = date
        }

        fun dropPending(code: String) {
            pendingBuy.remove(code)
            pendingBuyDates.remove(code)
        }

        /**
         * 買進 1 張（與 Space executeBuy 的預設買法相同：指定 1 張、
         * 向下取整到現金買得起的整張數；現金不夠買 1 張就不買）。
         * 手續費為 0，均價＝（原成本＋本次金額）／總股數。
         */
        fun buy(code: String, price: Double, signal: String, mantra: String): MantraTrade? {
            // 任選換股名額：未持有該任選、且已持有 10 檔任選時不買（與 Space
            // executeBuy 的 MAX_PICK_SLOTS 檢查相同；換股須先全賣一檔）。
            // pickSet 由當下觀察名單推導，觀察名單增減時跟著變。
            if (code in pickSet && (positions[code]?.shares ?: 0L) <= 0L) {
                val heldPicks = positions.count { (heldCode, pos) ->
                    heldCode in pickSet && pos.shares > 0L
                }
                if (heldPicks >= MAX_PICK_SLOTS) {
                    signals.add("$signal：任選名額已滿（最多同時持有 $MAX_PICK_SLOTS 檔），須先全賣一檔任選空出名額才能買進 $code。")
                    return null
                }
            }
            val affordableLots = floor(cash / (price * LOT_SHARES)).toLong()
            val lots = min(1L, affordableLots)
            if (lots <= 0) {
                signals.add("$signal：現金不足買 1 張（1 張約 NT$${fmt0(price * LOT_SHARES)}）。")
                return null
            }
            val shares = lots * LOT_SHARES
            val amount = SimAccounts.round2(shares * price)
            val cashAfter = SimAccounts.round2(cash - amount)
            val old = positions[code]
            val totalShares = (old?.shares ?: 0L) + shares
            val avgCost = if (old == null) SimAccounts.round4(price)
            else SimAccounts.round4((old.avgCost * old.shares + amount) / totalShares)
            positions[code] = SimAccounts.SimPosition(code, totalShares, avgCost)
            boughtToday[code] = (boughtToday[code] ?: 0L) + shares
            cash = cashAfter
            tradeCount++
            val trade = MantraTrade(date, checkpoint, code, SimAccounts.SimSide.BUY, shares,
                price, amount, cashAfter, null, signal, mantra)
            trades.add(trade)
            signals.add("口訣策略：買進 $code $shares 股 @ $price（$signal）")
            return trade
        }

        /**
         * 賣出可賣股數（與 Space executeSell 相同：先扣今日剛買進的股數，
         * 當日買進不可賣；16 檔核心只賣超出 1 張的部分——部位建立後每檔
         * 最少保留 1 張；任選賣出全部可賣股數，賣光即空出換股名額）。
         * 費稅為 0；已實現損益＝（賣價 − 均價）× 股數。
         */
        fun sell(code: String, price: Double, signal: String, mantra: String): MantraTrade? {
            val pos = positions[code]
            if (pos == null || pos.shares <= 0) {
                signals.add("$signal：無 $code 部位可賣。")
                return null
            }
            val sellable = max(0L, pos.shares - (boughtToday[code] ?: 0L))
            val ruleShares = if (code in CORE_16) pos.shares - LOT_SHARES else pos.shares
            val shares = min(ruleShares, sellable)
            if (shares <= 0) {
                if (sellable <= 0) {
                    signals.add("$signal：$code 皆為今日買進，不可當日賣出。")
                } else {
                    signals.add("$signal：$code 僅持有 ${pos.shares} 股，核心部位建立後最少保留 1 張，不賣出。")
                }
                return null
            }
            val amount = SimAccounts.round2(shares * price)
            val realizedPnl = SimAccounts.round2((price - pos.avgCost) * shares)
            val cashAfter = SimAccounts.round2(cash + amount)
            val remaining = pos.shares - shares
            if (remaining > 0) positions[code] = pos.copy(shares = remaining)
            else positions.remove(code)
            cash = cashAfter
            tradeCount++
            val trade = MantraTrade(date, checkpoint, code, SimAccounts.SimSide.SELL, shares,
                price, amount, cashAfter, realizedPnl, signal, mantra)
            trades.add(trade)
            signals.add("口訣策略：賣出 $code $shares 股 @ $price（$signal）")
            return trade
        }

        fun finish(): MantraAccountState = MantraAccountState(
            key = KEY, cash = cash, positions = positions.toMap(),
            boughtToday = boughtToday.toMap(), tradeCount = tradeCount,
            lastDate = date, openingTotal = openingTotal,
            pendingBuy = pendingBuy.toSet(), pendingBuyDates = pendingBuyDates.toMap(),
        )
    }

    // ------------------------------------------------------------------
    // 排名（與七本帳戶合併用）
    // ------------------------------------------------------------------
    /** 一列排名（欄位與 [SimAccounts.SimRankedAccount] 相同，key 為字串、供合併排序用）。 */
    data class RankedRow(
        val key: String,
        val label: String,
        val totalValue: Double,
        val returnPct: Double,
        val cash: Double,
        val positionsValue: Double,
    )

    /** 口訣帳戶的排名列（開局日之前回傳 null，不列入排名）。 */
    fun rankRow(state: MantraAccountState, prices: Map<String, Double>, date: LocalDate): RankedRow? {
        if (!isLive(date)) return null
        val positionsValue = state.positionsValue(prices)
        return RankedRow(
            KEY, LABEL, state.totalValue(prices),
            state.returnPct(prices), state.cash, positionsValue,
        )
    }

    /**
     * 合併排名：七本帳戶的排名列＋口訣帳戶的排名列（null 時不加入），
     * 依開局報酬率由高到低排序（與 [SimAccounts.rankAccounts] 相同規則）。
     */
    fun mergeRanking(
        simRanked: List<SimAccounts.SimRankedAccount>,
        mantraRow: RankedRow?,
    ): List<RankedRow> {
        val rows = simRanked.map {
            RankedRow(it.key.key, it.key.label, it.totalValue, it.returnPct, it.cash, it.positionsValue)
        }.toMutableList()
        if (mantraRow != null) rows.add(mantraRow)
        return rows.sortedByDescending { it.returnPct }
    }

    // ------------------------------------------------------------------
    // 小工具（private）
    // ------------------------------------------------------------------
    /** 漲跌幅（%）：(b - a) / a * 100（與 MantraReplay.kt 的 pct 相同）。 */
    private fun pctChange(a: Double, b: Double): Double = (b - a) / a * 100

    private fun fmt0(value: Double) = String.format(java.util.Locale.TAIWAN, "%.0f", value)
    private fun fmtSigned(value: Double) = String.format(java.util.Locale.TAIWAN, "%+.2f", value)
}
