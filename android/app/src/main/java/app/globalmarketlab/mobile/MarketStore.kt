package app.globalmarketlab.mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId

class MarketStore(private val context: Context, name: String = "market-lab.db") :
    SQLiteOpenHelper(context, name, null, 26) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE index_bars (day TEXT PRIMARY KEY, open REAL NOT NULL, close REAL NOT NULL, high REAL, low REAL)")
        db.execSQL("""CREATE TABLE quotes (code TEXT PRIMARY KEY, name TEXT NOT NULL, day TEXT NOT NULL,
            close REAL NOT NULL, change REAL, market TEXT NOT NULL DEFAULT 'LISTED')""")
        createPersonalTables(db)
        createPaperSettings(db)
        createMarketTables(db)
        createBoardsTables(db)
        createReferenceTables(db)
        createOverviewTables(db)
        createForecastTable(db)
        createTradeTables(db)
        createSimTables(db)
        createSimArchives(db)
        createMethodParamTables(db)
        createMethodParamProposalsTable(db)
        createBacktestMultiRunsTable(db)
        createTargetPricesTable(db)
        createMantraStateTable(db)
        createSignalTables(db)
        createPatternTables(db)
        createUsCalendarTable(db)
        createFundamentalsTables(db)
        createEtfConstituentsTable(db)
        addFundingColumn(db)
        db.execSQL("CREATE TABLE backtests (id INTEGER PRIMARY KEY, result TEXT NOT NULL)")
        db.execSQL("CREATE TABLE paper (day TEXT PRIMARY KEY, cash REAL NOT NULL, units REAL NOT NULL, side TEXT, execution_price REAL)")
        db.execSQL("CREATE TABLE stock_bars (code TEXT NOT NULL, day TEXT NOT NULL, close REAL NOT NULL, PRIMARY KEY(code,day))")
    }

    private fun createPaperSettings(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE paper_settings (id INTEGER PRIMARY KEY CHECK (id=1), start_day TEXT NOT NULL, fast_ma INTEGER NOT NULL DEFAULT 10, slow_ma INTEGER NOT NULL DEFAULT 50)")
        val legacy = MarketSync.preferences(context).getString("paper_since", null)
        if (legacy != null) db.execSQL("INSERT INTO paper_settings (id, start_day) VALUES (1,?)", arrayOf(legacy))
    }

    private fun createMarketTables(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE watchlist (code TEXT PRIMARY KEY, name TEXT NOT NULL)")
        db.execSQL("CREATE TABLE market_turnover (day TEXT PRIMARY KEY, value REAL NOT NULL)")
    }

    private fun createReferenceTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE sector_closes (name TEXT NOT NULL, day TEXT NOT NULL,
            close REAL NOT NULL, change_pct REAL NOT NULL, PRIMARY KEY(name,day))""")
        db.execSQL("""CREATE TABLE calendar_events (market TEXT NOT NULL, day TEXT NOT NULL,
            code TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, cash REAL,
            PRIMARY KEY(market,day,code,kind))""")
    }

    private fun createOverviewTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE index_reference (id TEXT PRIMARY KEY, day TEXT NOT NULL,
            close REAL NOT NULL, change_pct REAL NOT NULL)""")
        db.execSQL("""CREATE TABLE public_announcements (code TEXT NOT NULL, day TEXT NOT NULL,
            time TEXT NOT NULL, subject TEXT NOT NULL, PRIMARY KEY(code,day,time,subject))""")
    }

    private fun createForecastTable(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE forecast_locks (method TEXT NOT NULL, target TEXT NOT NULL,
            stage TEXT NOT NULL, as_of TEXT NOT NULL, locked_at TEXT NOT NULL, probability REAL NOT NULL,
            details TEXT NOT NULL, actual REAL, grade TEXT, PRIMARY KEY(method,target,stage))""")
    }

    private fun createPersonalTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE holdings (account TEXT NOT NULL, code TEXT NOT NULL,
            name TEXT NOT NULL, shares INTEGER NOT NULL, cost REAL NOT NULL, revision TEXT,
            dirty INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (account, code))""")
        db.execSQL("CREATE TABLE dividends (key TEXT PRIMARY KEY, data TEXT NOT NULL, pending INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE sync_settings (server TEXT PRIMARY KEY)")
    }

    private fun addFundingColumn(db: SQLiteDatabase) {
        db.execSQL("ALTER TABLE stock_trades ADD COLUMN dividend_cents INTEGER NOT NULL DEFAULT 0 CHECK(dividend_cents >= 0)")
    }

    private fun createTradeTables(db: SQLiteDatabase) {
        db.execSQL("ALTER TABLE holdings ADD COLUMN buy_fee_cents INTEGER NOT NULL DEFAULT 0")
        db.execSQL("""CREATE TABLE stock_trades (
            id INTEGER PRIMARY KEY, account TEXT NOT NULL, code TEXT NOT NULL, side TEXT NOT NULL,
            day TEXT NOT NULL, shares INTEGER NOT NULL, price REAL NOT NULL, fee_cents INTEGER NOT NULL,
            realized_pnl REAL)""")
    }

    /**
     * 訊號燈的表（v19 新增，a42；v23 加 volume 欄，a58）：
     * - signal_bars：Yahoo 1 年日線 OHLCV（code＋day 主鍵），燈號計算的
     *   資料來源。與 stock_bars（只有收盤價，供方法六／口訣用）分開，
     *   避免 Yahoo 收盤價覆寫 TWSE STOCK_DAY 的收盤價。volume 是
     *   a58 型態與背離掃描的量價異常家族所需；舊列的 volume 為 NULL，
     *   下次抓取後才有量（量價家族在那之前跳過，不補造）。
     * - signal_lights：燈號歷史，一列一個 (date, market, symbol)，
     *   美股／台股以 market 分開；同日不覆寫（INSERT OR IGNORE），
     *   一個交易日的燈號一旦寫入就不改。snapshot 是指標快照＋逐條
     *   條件的 JSON（SignalLights.snapshotJson 的結構）。
     */
    private fun createSignalTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS signal_bars (code TEXT NOT NULL, day TEXT NOT NULL,
            open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
            volume REAL, PRIMARY KEY(code,day))""")
        db.execSQL("""CREATE TABLE IF NOT EXISTS signal_lights (date TEXT NOT NULL, market TEXT NOT NULL,
            symbol TEXT NOT NULL, light TEXT NOT NULL, snapshot TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY(date,market,symbol))""")
    }

    /**
     * 型態與背離掃描的表（v23 新增，a58；對照 Space migration 0029
     * pattern_signals）：一列一個 (basis_date, symbol, kind,
     * signal_date) 的掃描命中。basis_date 是掃描的基準交易日（該檔
     * 最新已完成日線）；signal_date 是事件本身的發生日；note 是一句
     * 含判定數字的事實說明；detail 是判定背後數字的 JSON。同鍵不覆寫
     * （INSERT OR IGNORE），一次掃描結果寫入後就不改。只存事實，
     * 不存方向判斷或建議。
     */
    private fun createPatternTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS pattern_signals (basis_date TEXT NOT NULL, symbol TEXT NOT NULL,
            category TEXT NOT NULL, kind TEXT NOT NULL, signal_date TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY(basis_date,symbol,kind,signal_date))""")
    }

    /** 寫入一筆掃描命中；同 (basis_date, symbol, kind, signal_date) 已存在時不覆寫，回傳是否寫入。 */
    fun putPatternSignalIfMissing(basisDate: LocalDate, symbol: String, hit: PatternHit): Boolean =
        writableDatabase.insertWithOnConflict(
            "pattern_signals",
            null,
            ContentValues().apply {
                put("basis_date", basisDate.toString())
                put("symbol", symbol)
                put("category", hit.category.name.lowercase())
                put("kind", hit.kind.name.lowercase())
                put("signal_date", hit.date.toString())
                put("note", hit.note)
                put("detail", hit.detailJson)
            },
            SQLiteDatabase.CONFLICT_IGNORE,
        ) > 0

    /**
     * 基本面表（v24 新增，a73；對照 Space migration 0035
     * fund_income_quarterly 與 twse_revenue_monthly）：
     * - fund_revenue_monthly：月營收（證交所 t187ap05_L／櫃買中心
     *   mopsfin_t187ap05_O），金額為千元；官方只給最新一月，歷史逐月累積。
     * - fund_income_quarterly：綜合損益表（t187ap06_L_*／mopsfin_t187ap06_O_*），
     *   金額為年初至該季底累計（千元），EPS 為累計 EPS；單季數值由讀取端推導。
     * 寫入一律 INSERT OR IGNORE（同年月／季＋代號＋市場已存在就不寫），
     * 已存期間就是官方資料，不覆寫、不補造。
     */
    private fun createFundamentalsTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS fund_revenue_monthly (year_month TEXT NOT NULL,
            code TEXT NOT NULL, market TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
            industry TEXT NOT NULL DEFAULT '', revenue_thousand REAL, mom_pct REAL,
            yoy_pct REAL, cum_revenue_thousand REAL, cum_yoy_pct REAL,
            report_date TEXT NOT NULL DEFAULT '', fetched_at INTEGER NOT NULL,
            PRIMARY KEY(year_month,code,market))""")
        db.execSQL("""CREATE TABLE IF NOT EXISTS fund_income_quarterly (year INTEGER NOT NULL,
            quarter INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
            market TEXT NOT NULL, industry_type TEXT NOT NULL, revenue_thousand REAL,
            gross_profit_thousand REAL, eps_cum REAL, report_date TEXT NOT NULL DEFAULT '',
            fetched_at INTEGER NOT NULL, PRIMARY KEY(year,quarter,code))""")
    }

    /** 寫入月營收列（同年月＋代號＋市場已存在就不寫）；回傳新寫入筆數。 */
    fun putRevenueRowsIfMissing(rows: List<FundRevenueRow>): Int = transaction { db ->
        var inserted = 0
        for (row in rows) {
            val rowId = db.insertWithOnConflict(
                "fund_revenue_monthly",
                null,
                ContentValues().apply {
                    put("year_month", row.yearMonth)
                    put("code", row.code)
                    put("market", row.market)
                    put("name", row.name)
                    put("industry", row.industry)
                    put("revenue_thousand", row.revenueThousand)
                    put("mom_pct", row.momPct)
                    put("yoy_pct", row.yoyPct)
                    put("cum_revenue_thousand", row.cumRevenueThousand)
                    put("cum_yoy_pct", row.cumYoyPct)
                    put("report_date", row.reportDate)
                    put("fetched_at", row.fetchedAt)
                },
                SQLiteDatabase.CONFLICT_IGNORE,
            )
            if (rowId > 0) inserted++
        }
        inserted
    }

    /** 寫入綜合損益表列（同年＋季＋代號已存在就不寫）；回傳新寫入筆數。 */
    fun putIncomeRowsIfMissing(rows: List<FundIncomeRow>): Int = transaction { db ->
        var inserted = 0
        for (row in rows) {
            val rowId = db.insertWithOnConflict(
                "fund_income_quarterly",
                null,
                ContentValues().apply {
                    put("year", row.year)
                    put("quarter", row.quarter)
                    put("code", row.code)
                    put("name", row.name)
                    put("market", row.market)
                    put("industry_type", row.industryType)
                    put("revenue_thousand", row.revenueThousand)
                    put("gross_profit_thousand", row.grossProfitThousand)
                    put("eps_cum", row.epsCum)
                    put("report_date", row.reportDate)
                    put("fetched_at", row.fetchedAt)
                },
                SQLiteDatabase.CONFLICT_IGNORE,
            )
            if (rowId > 0) inserted++
        }
        inserted
    }

    /** 某一檔的全部已存月營收（依年月遞增）。 */
    fun revenueFor(code: String): List<FundRevenueRow> = readableDatabase.rawQuery(
        """SELECT year_month, code, market, name, industry, revenue_thousand, mom_pct,
            yoy_pct, cum_revenue_thousand, cum_yoy_pct, report_date, fetched_at
            FROM fund_revenue_monthly WHERE code=? ORDER BY year_month""",
        arrayOf(code),
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                add(
                    FundRevenueRow(
                        yearMonth = cursor.getString(0),
                        code = cursor.getString(1),
                        market = cursor.getString(2),
                        name = cursor.getString(3),
                        industry = cursor.getString(4),
                        revenueThousand = if (cursor.isNull(5)) null else cursor.getDouble(5),
                        momPct = if (cursor.isNull(6)) null else cursor.getDouble(6),
                        yoyPct = if (cursor.isNull(7)) null else cursor.getDouble(7),
                        cumRevenueThousand = if (cursor.isNull(8)) null else cursor.getDouble(8),
                        cumYoyPct = if (cursor.isNull(9)) null else cursor.getDouble(9),
                        reportDate = cursor.getString(10),
                        fetchedAt = cursor.getLong(11),
                    ),
                )
            }
        }
    }

    /** 某一檔的全部已存綜合損益表（依年季遞增）。 */
    fun incomeFor(code: String): List<FundIncomeRow> = readableDatabase.rawQuery(
        """SELECT year, quarter, code, name, market, industry_type, revenue_thousand,
            gross_profit_thousand, eps_cum, report_date, fetched_at
            FROM fund_income_quarterly WHERE code=? ORDER BY year, quarter""",
        arrayOf(code),
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                add(
                    FundIncomeRow(
                        year = cursor.getInt(0),
                        quarter = cursor.getInt(1),
                        code = cursor.getString(2),
                        name = cursor.getString(3),
                        market = cursor.getString(4),
                        industryType = cursor.getString(5),
                        revenueThousand = if (cursor.isNull(6)) null else cursor.getDouble(6),
                        grossProfitThousand = if (cursor.isNull(7)) null else cursor.getDouble(7),
                        epsCum = if (cursor.isNull(8)) null else cursor.getDouble(8),
                        reportDate = cursor.getString(9),
                        fetchedAt = cursor.getLong(10),
                    ),
                )
            }
        }
    }

    /** 某基本面資料集最近一次抓取時間（毫秒 epoch），供節流判斷；沒有紀錄時為 null。 */
    fun fundLastFetched(table: String, market: String): Long? = readableDatabase.rawQuery(
        "SELECT max(fetched_at) FROM $table WHERE market=?",
        arrayOf(market),
    ).use { cursor ->
        if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else null
    }

    /**
     * ETF 成分股表（v25 新增，a74；對照 Space migration 0036＋0037
     * etf_constituents，含 source 欄）：
     * 每檔 ETF 的成分股快照（投信官網公布的持股明細為主；00878／00687B／
     * 00918 官網無法取得時以 CMoney 持股明細補齊，逐檔標示來源）。
     * 同一 ETF 同一資料日期的快照整批取代（先刪後寫），舊日期保留；
     * 抓取失敗不寫入，舊快照保留、卡上標示待更新。
     */
    private fun createEtfConstituentsTable(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS etf_constituents (id INTEGER PRIMARY KEY AUTOINCREMENT,
            etf_code TEXT NOT NULL, issuer TEXT NOT NULL DEFAULT '',
            constituent_code TEXT NOT NULL, constituent_name TEXT NOT NULL DEFAULT '',
            weight REAL NOT NULL, data_date TEXT NOT NULL, fetched_at INTEGER NOT NULL,
            source TEXT NOT NULL DEFAULT '')""")
        db.execSQL("""CREATE UNIQUE INDEX IF NOT EXISTS etf_constituents_unique
            ON etf_constituents (etf_code, data_date, constituent_code)""")
    }

    /** 寫入一檔 ETF 的成分股快照（同資料日期整批取代，舊日期保留）。 */
    fun putConstituentSnapshot(snapshot: EtfConstituentSnapshot) = transaction { db ->
        db.delete(
            "etf_constituents",
            "etf_code=? AND data_date=?",
            arrayOf(snapshot.etfCode, snapshot.dataDate),
        )
        for (row in snapshot.rows) {
            db.insertWithOnConflict(
                "etf_constituents",
                null,
                ContentValues().apply {
                    put("etf_code", snapshot.etfCode)
                    put("issuer", snapshot.issuer)
                    put("constituent_code", row.code)
                    put("constituent_name", row.name)
                    put("weight", row.weight)
                    put("data_date", snapshot.dataDate)
                    put("fetched_at", snapshot.fetchedAt)
                    put("source", snapshot.source)
                },
                SQLiteDatabase.CONFLICT_IGNORE,
            )
        }
    }

    /** 一檔 ETF 最新資料日期的成分股快照；沒有快照時為 null。 */
    fun latestConstituents(etfCode: String, before: String = "9999-12-31"): EtfConstituentSnapshot? = readableDatabase.rawQuery(
        """SELECT issuer, source, data_date, fetched_at, constituent_code, constituent_name, weight
            FROM etf_constituents WHERE etf_code=? AND data_date=(
              SELECT max(data_date) FROM etf_constituents WHERE etf_code=? AND data_date<?)
            ORDER BY weight DESC""",
        arrayOf(etfCode, etfCode, before),
    ).use { cursor ->
        if (!cursor.moveToFirst()) return null
        val issuer = cursor.getString(0)
        val source = cursor.getString(1)
        val dataDate = cursor.getString(2)
        val fetchedAt = cursor.getLong(3)
        val rows = buildList {
            do {
                add(EtfConstituentRow(cursor.getString(4), cursor.getString(5), cursor.getDouble(6)))
            } while (cursor.moveToNext())
        }
        EtfConstituentSnapshot(etfCode, issuer, source, dataDate, rows, fetchedAt)
    }

    /** 各 ETF 最新快照的摘要（issuer／source／dataDate／fetchedAt／檔數），供健檢卡新鮮度列。 */
    fun latestIndustries() = readableDatabase.rawQuery(
        "SELECT code, industry FROM fund_revenue_monthly WHERE industry<>'' ORDER BY year_month", null,
    ).use { cursor -> buildMap { while (cursor.moveToNext()) put(cursor.getString(0),cursor.getString(1)) } }

    fun constituentMetaAll(): List<EtfConstituentMeta> = readableDatabase.rawQuery(
        """SELECT e.etf_code, e.issuer, e.source, e.data_date, e.fetched_at, COUNT(*)
            FROM etf_constituents e
            JOIN (SELECT etf_code, max(data_date) AS d FROM etf_constituents GROUP BY etf_code) m
              ON m.etf_code = e.etf_code AND m.d = e.data_date
            GROUP BY e.etf_code, e.issuer, e.source, e.data_date, e.fetched_at""",
        null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                add(
                    EtfConstituentMeta(
                        etfCode = cursor.getString(0),
                        issuer = cursor.getString(1),
                        source = cursor.getString(2),
                        dataDate = cursor.getString(3),
                        fetchedAt = cursor.getLong(4),
                        count = cursor.getInt(5),
                    ),
                )
            }
        }
    }

    /** 成分股最近一次抓取時間（毫秒 epoch），供每月排程判斷；沒有紀錄時為 null。 */
    fun constituentLastFetched(): Long? = readableDatabase.rawQuery(
        "SELECT max(fetched_at) FROM etf_constituents",
        null,
    ).use { cursor ->
        if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else null
    }

    /**
     * 美股行事曆事件表（v20 新增，a45）：
     * - 手動 known 事件：13 檔下一季財報日（Space KNOWN_EVENTS 原樣移植，皆為預估）。
     * - 自動 auto 事件：Yahoo Finance chart events=div 抓到的已宣告除息（美東日期）。
     * 與台股 calendar_events 分表存放，台股刷新（replaceCalendar 按 market 刪除）
     * 永遠不會刪到美股事件；寫入一律 INSERT OR IGNORE（同日＋代號＋種類不覆寫）。
     */
    private fun createUsCalendarTable(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS us_calendar_events (day TEXT NOT NULL,
            symbol TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
            title TEXT NOT NULL, detail TEXT NOT NULL, source TEXT NOT NULL,
            time_label TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL,
            PRIMARY KEY(day,symbol,kind))""")
    }

    /** 寫入美股行事曆事件（同日＋代號＋種類已存在就不寫）；回傳新寫入筆數。 */
    internal fun putUsCalendarEventsIfMissing(events: List<UsCalendarEvent>): Int = transaction { db ->
        var inserted = 0
        for (event in events) {
            val rowId = db.insertWithOnConflict(
                "us_calendar_events",
                null,
                ContentValues().apply {
                    put("day", event.date.toString())
                    put("symbol", event.symbol)
                    put("name", event.name)
                    put("kind", event.kind)
                    put("title", event.title)
                    put("detail", event.detail)
                    put("source", event.source)
                    put("time_label", event.timeLabel)
                    put("origin", event.origin)
                },
                SQLiteDatabase.CONFLICT_IGNORE,
            )
            if (rowId > 0) inserted++
        }
        inserted
    }

    /** 全部美股行事曆事件（依日期、種類排序）。 */
    internal fun usCalendarEvents(): List<UsCalendarEvent> = readableDatabase.rawQuery(
        "SELECT day,symbol,name,kind,title,detail,source,time_label,origin FROM us_calendar_events ORDER BY day,kind,symbol",
        null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(
                UsCalendarEvent(
                    LocalDate.parse(cursor.getString(0)), cursor.getString(1), cursor.getString(2),
                    cursor.getString(3), cursor.getString(4), cursor.getString(5),
                    cursor.getString(6), cursor.getString(7), cursor.getString(8),
                ),
            )
        }
    }

    data class StoredSignalLight(
        val date: LocalDate,
        val market: String,
        val symbol: String,
        val light: String,
        val snapshot: String,
    )

    /** 寫入一檔的 Yahoo 日線 OHLCV（整批覆寫同一代號的舊日線；volume 為空時存 NULL）。 */
    fun putSignalBars(code: String, bars: List<Bar>) = transaction { db ->
        for (bar in bars) {
            db.execSQL(
                "INSERT OR REPLACE INTO signal_bars VALUES (?,?,?,?,?,?,?)",
                arrayOf<Any?>(code, bar.date.toString(), bar.open, bar.high, bar.low, bar.close, bar.volume),
            )
        }
    }

    /** 一檔的已存日線 OHLCV（依日期排序；高低價／成交量缺值時為 null，掃描引擎會因 NaN 跳過該家族，不會誤算）。 */
    fun signalBars(code: String): List<Bar> = readableDatabase.rawQuery(
        "SELECT day, open, high, low, close, volume FROM signal_bars WHERE code=? ORDER BY day",
        arrayOf(code),
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(
                Bar(
                    LocalDate.parse(cursor.getString(0)), cursor.getDouble(1), cursor.getDouble(4),
                    if (cursor.isNull(2)) null else cursor.getDouble(2),
                    if (cursor.isNull(3)) null else cursor.getDouble(3),
                    if (cursor.isNull(5)) null else cursor.getDouble(5),
                ),
            )
        }
    }

    /** 寫入一筆燈號歷史；同 (date, market, symbol) 已存在時不覆寫，回傳是否寫入。 */
    fun putSignalLightIfMissing(
        date: LocalDate,
        market: String,
        symbol: String,
        light: String,
        snapshot: String,
    ): Boolean = writableDatabase.insertWithOnConflict(
        "signal_lights",
        null,
        ContentValues().apply {
            put("date", date.toString())
            put("market", market)
            put("symbol", symbol)
            put("light", light)
            put("snapshot", snapshot)
        },
        SQLiteDatabase.CONFLICT_IGNORE,
    ) > 0

    /** 一檔最新的燈號歷史（供離線時顯示上次燈號；指標快照在 snapshot JSON 內）。 */
    fun latestSignalLight(market: String, symbol: String): StoredSignalLight? =
        readableDatabase.rawQuery(
            "SELECT date, market, symbol, light, snapshot FROM signal_lights " +
                "WHERE market=? AND symbol=? ORDER BY date DESC LIMIT 1",
            arrayOf(market, symbol),
        ).use { cursor ->
            if (!cursor.moveToFirst()) null
            else StoredSignalLight(
                LocalDate.parse(cursor.getString(0)), cursor.getString(1), cursor.getString(2),
                cursor.getString(3), cursor.getString(4),
            )
        }

    /** 某市場某基準日已寫入的燈號筆數（背景 Job 的冪等檢查用）。 */
    fun signalLightCount(market: String, date: LocalDate): Int =
        readableDatabase.rawQuery(
            "SELECT count(*) FROM signal_lights WHERE market=? AND date=?",
            arrayOf(market, date.toString()),
        ).use { cursor ->
            if (cursor.moveToFirst()) cursor.getInt(0) else 0
        }

    /**
     * 七本模擬帳戶的表（v11 新增；v21 加 era／stale 欄位與唯一索引）：
     * - sim_accounts：每本帳戶的現金、開局日、最後執行的檢查點（日期＋時段）、era。
     *   era＝重開局次數＋1（口訣帳戶 era 2 開局，見 MantraAccount.START_DATE）；
     *   重開局時 era＋1，舊 era 的交易／部位／快照改掛封存 key，讀端一律只計現行 era。
     * - sim_positions：每本帳戶的部位（均價已含買進手續費）。
     * - sim_trades：每筆交易（金額可由股數 × 價還原，不另存）；唯一索引
     *   (account_key, era, day, checkpoint, code, side) 擋重複買進／重跑寫入。
     * - sim_snapshots：每本帳戶每日的總值快照；stale＝1 表示快照估值沿用了
     *   非當日報價（缺價／舊價），不是當日價。
     * - sim_account_params：每本帳戶的參數（JSON）；sim_account_param_log：
     *   每次參數變更的紀錄（變更時間＋變更後的值）。
     */
    private fun createSimTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE sim_accounts (key TEXT PRIMARY KEY, cash REAL NOT NULL,
            start_day TEXT NOT NULL, last_day TEXT, last_checkpoint TEXT,
            era INTEGER NOT NULL DEFAULT 1)""")
        db.execSQL("""CREATE TABLE sim_positions (account_key TEXT NOT NULL, code TEXT NOT NULL,
            shares INTEGER NOT NULL, avg_cost REAL NOT NULL, era INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY(account_key, code))""")
        db.execSQL("""CREATE TABLE sim_trades (id INTEGER PRIMARY KEY, day TEXT NOT NULL,
            checkpoint TEXT NOT NULL, account_key TEXT NOT NULL, code TEXT NOT NULL,
            side TEXT NOT NULL, shares INTEGER NOT NULL, price REAL NOT NULL,
            commission REAL NOT NULL, tax REAL NOT NULL, cash_after REAL NOT NULL,
            realized_pnl REAL, signal TEXT NOT NULL, era INTEGER NOT NULL DEFAULT 1)""")
        db.execSQL("""CREATE TABLE sim_snapshots (account_key TEXT NOT NULL, day TEXT NOT NULL,
            total_value REAL NOT NULL, era INTEGER NOT NULL DEFAULT 1,
            stale INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account_key, day))""")
        db.execSQL("CREATE TABLE sim_account_params (account_key TEXT PRIMARY KEY, params TEXT NOT NULL)")
        db.execSQL("""CREATE TABLE sim_account_param_log (id INTEGER PRIMARY KEY,
            account_key TEXT NOT NULL, changed_at TEXT NOT NULL, params TEXT NOT NULL)""")
        db.execSQL("""CREATE UNIQUE INDEX IF NOT EXISTS idx_sim_trades_dedup
            ON sim_trades(account_key, era, day, checkpoint, code, side)""")
        db.execSQL("""CREATE INDEX IF NOT EXISTS idx_sim_trades_account_day
            ON sim_trades(account_key, day)""")
    }

    private fun createSimArchives(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE sim_archives (id INTEGER PRIMARY KEY, account_key TEXT NOT NULL,
            start_day TEXT NOT NULL, end_day TEXT NOT NULL, cash REAL NOT NULL,
            era INTEGER NOT NULL DEFAULT 1)""")
        db.execSQL("""CREATE UNIQUE INDEX IF NOT EXISTS idx_sim_archives_account_era_end
            ON sim_archives(account_key, era, end_day)""")
        db.execSQL("CREATE TABLE IF NOT EXISTS etf_bars (day TEXT PRIMARY KEY, open REAL NOT NULL, close REAL NOT NULL)")
        db.execSQL("""CREATE TABLE IF NOT EXISTS paper_runs (id INTEGER PRIMARY KEY, strategy TEXT NOT NULL,
            start_day TEXT NOT NULL, archived_day TEXT)""")
        db.execSQL("""CREATE TABLE IF NOT EXISTS paper_run_days (run_id INTEGER NOT NULL, day TEXT NOT NULL,
            cash REAL NOT NULL, units REAL NOT NULL, side TEXT, execution_price REAL, PRIMARY KEY(run_id,day))""")
    }

    /** 某表是否已有某欄（v21 遷移的 ALTER 守門：新安裝建表已含欄位時不重複加）。 */
    private fun hasColumn(db: SQLiteDatabase, table: String, column: String): Boolean =
        db.rawQuery("PRAGMA table_info($table)", null).use { cursor ->
            var found = false
            while (cursor.moveToNext()) {
                if (cursor.getString(1) == column) found = true
            }
            found
        }

    /**
     * v21 遷移（a46，架構檢視第 2／9 項）：
     * - sim_accounts／sim_positions／sim_trades／sim_snapshots／sim_archives
     *   補 era 欄位（sim_snapshots 另補 stale）；舊列回填：口訣帳戶 era 2、
     *   其餘 era 1；已封存列的 era 跟封存列走。
     * - 歷史若有同日多筆紀錄全部保留，只限制新寫入。
     */
    private fun migrateArchitectureV21(db: SQLiteDatabase) {
        if (!hasColumn(db, "sim_accounts", "era")) {
            db.execSQL("ALTER TABLE sim_accounts ADD COLUMN era INTEGER NOT NULL DEFAULT 1")
        }
        if (!hasColumn(db, "sim_positions", "era")) {
            db.execSQL("ALTER TABLE sim_positions ADD COLUMN era INTEGER NOT NULL DEFAULT 1")
        }
        if (!hasColumn(db, "sim_trades", "era")) {
            db.execSQL("ALTER TABLE sim_trades ADD COLUMN era INTEGER NOT NULL DEFAULT 1")
        }
        if (!hasColumn(db, "sim_snapshots", "era")) {
            db.execSQL("ALTER TABLE sim_snapshots ADD COLUMN era INTEGER NOT NULL DEFAULT 1")
        }
        if (!hasColumn(db, "sim_snapshots", "stale")) {
            db.execSQL("ALTER TABLE sim_snapshots ADD COLUMN stale INTEGER NOT NULL DEFAULT 0")
        }
        if (!hasColumn(db, "sim_archives", "era")) {
            db.execSQL("ALTER TABLE sim_archives ADD COLUMN era INTEGER NOT NULL DEFAULT 1")
        }
        db.execSQL("UPDATE sim_accounts SET era=2 WHERE key=?", arrayOf(MantraAccount.KEY))
        db.execSQL("UPDATE sim_archives SET era=2 WHERE account_key=?", arrayOf(MantraAccount.KEY))
        db.execSQL("UPDATE sim_trades SET era=2 WHERE account_key=?", arrayOf(MantraAccount.KEY))
        db.execSQL("UPDATE sim_positions SET era=2 WHERE account_key=?", arrayOf(MantraAccount.KEY))
        db.execSQL("UPDATE sim_snapshots SET era=2 WHERE account_key=?", arrayOf(MantraAccount.KEY))
        db.execSQL("""UPDATE sim_trades SET era=COALESCE((SELECT era FROM sim_archives
            WHERE sim_archives.id=CAST(substr(sim_trades.account_key,9) AS INTEGER)),1)
            WHERE account_key LIKE 'archive:%'""")
        db.execSQL("""UPDATE sim_positions SET era=COALESCE((SELECT era FROM sim_archives
            WHERE sim_archives.id=CAST(substr(sim_positions.account_key,9) AS INTEGER)),1)
            WHERE account_key LIKE 'archive:%'""")
        db.execSQL("""UPDATE sim_snapshots SET era=COALESCE((SELECT era FROM sim_archives
            WHERE sim_archives.id=CAST(substr(sim_snapshots.account_key,9) AS INTEGER)),1)
            WHERE account_key LIKE 'archive:%'""")
        protectSimHistory(db)
    }

    internal fun prepareSimRestore(db: SQLiteDatabase) {
        db.execSQL("DROP INDEX IF EXISTS idx_sim_trades_dedup")
        db.execSQL("DROP INDEX IF EXISTS idx_sim_archives_account_era_end")
        db.execSQL("DROP TRIGGER IF EXISTS protect_sim_trades")
        db.execSQL("DROP TRIGGER IF EXISTS protect_sim_archives")
    }

    internal fun protectSimHistory(db: SQLiteDatabase) {
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_sim_trades_account_day ON sim_trades(account_key, day)")
        fun guard(table: String, columns: String, index: String) {
            val duplicates = db.rawQuery("SELECT 1 FROM $table GROUP BY $columns HAVING count(*)>1 LIMIT 1", null)
                .use { it.moveToFirst() }
            if (!duplicates) {
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS $index ON $table($columns)")
                return
            }
            val matches = columns.split(",").joinToString(" AND ") { "$it=NEW.$it" }
            val action = if (table == "sim_trades") "IGNORE" else "ABORT,'duplicate archive'"
            db.execSQL("""CREATE TRIGGER IF NOT EXISTS protect_$table BEFORE INSERT ON $table
                WHEN EXISTS (SELECT 1 FROM $table WHERE $matches)
                BEGIN SELECT RAISE($action); END""")
        }
        guard("sim_trades", "account_key,era,day,checkpoint,code,side", "idx_sim_trades_dedup")
        guard("sim_archives", "account_key,era,end_day", "idx_sim_archives_account_era_end")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion == 1) {
            db.execSQL("ALTER TABLE holdings RENAME TO old_holdings")
            createPersonalTables(db)
            db.execSQL("""INSERT INTO holdings (account,code,name,shares,cost)
                SELECT '帳號一',code,name,shares,cost FROM old_holdings""")
            db.execSQL("DROP TABLE old_holdings")
        }
        if (oldVersion < 3) createPaperSettings(db)
        if (oldVersion < 4) {
            db.execSQL("ALTER TABLE quotes ADD COLUMN change REAL")
            createMarketTables(db)
        }
        if (oldVersion < 5) {
            db.execSQL("ALTER TABLE quotes ADD COLUMN market TEXT NOT NULL DEFAULT 'LISTED'")
            createReferenceTables(db)
        }
        if (oldVersion < 6) {
            db.execSQL("ALTER TABLE index_bars ADD COLUMN high REAL")
            db.execSQL("ALTER TABLE index_bars ADD COLUMN low REAL")
            createOverviewTables(db)
        }
        if (oldVersion < 7) createForecastTable(db)
        if (oldVersion < 8) {
            createTradeTables(db)
            val prefs = context.getSharedPreferences("holding_costs", Context.MODE_PRIVATE)
            db.rawQuery("SELECT DISTINCT account FROM holdings WHERE shares>0", null).use { accounts ->
                while (accounts.moveToNext()) {
                    val account = accounts.getString(0)
                    val fees = prefs.getLong(account, 0L)
                    val rows = readHoldings(db).filter { it.account == account }
                    val total = rows.sumOf { it.shares * it.averageCost }
                    if (fees <= 0 || total <= 0) continue
                    var cost = 0.0
                    var allocated = 0L
                    for (row in rows) {
                        cost += row.shares * row.averageCost
                        val next = Math.round(fees * (cost / total))
                        db.execSQL("UPDATE holdings SET buy_fee_cents=? WHERE account=? AND code=?",
                            arrayOf(next - allocated, row.account, row.code))
                        allocated = next
                    }
                }
            }
        }
        if (oldVersion <= 9) {
            // The earlier local simulation APK also used v9, without this table.
            db.execSQL("CREATE TABLE IF NOT EXISTS stock_bars (code TEXT NOT NULL, day TEXT NOT NULL, close REAL NOT NULL, PRIMARY KEY(code,day))")
        }
        if (oldVersion < 11) createSimTables(db)
        if (oldVersion < 12) createMethodParamTables(db)
        if (oldVersion < 13) createMantraStateTable(db)
        if (oldVersion < 14) createBoardsTables(db)
        if (oldVersion < 15) createMethodParamProposalsTable(db)
        if (oldVersion < 16) createBacktestMultiRunsTable(db)
        if (oldVersion < 17) createTargetPricesTable(db)
        if (oldVersion < 18) createSimArchives(db)
        if (oldVersion < 19) createSignalTables(db)
        if (oldVersion < 20) createUsCalendarTable(db)
        if (oldVersion < 21) migrateArchitectureV21(db)
        // a48：口訣 02 待買改逐檔排入日，mantra_state 新增 pending_buy_dates
        //（`代號:YYYY-MM-DD` 逗號分隔）；舊欄 pending_buy_date 續寫最早
        // 排入日，僅供 a48 之前資料的讀取 fallback。
        if (oldVersion < 22 && !hasColumn(db, "mantra_state", "pending_buy_dates")) {
            db.execSQL("ALTER TABLE mantra_state ADD COLUMN pending_buy_dates TEXT")
        }
        // a58：signal_bars 補 volume 欄（量價異常家族用）＋ pattern_signals
        // 歷史表。舊列的 volume 為 NULL，下次抓取後才有量。
        if (oldVersion < 23) {
            if (!hasColumn(db, "signal_bars", "volume")) {
                db.execSQL("ALTER TABLE signal_bars ADD COLUMN volume REAL")
            }
            createPatternTables(db)
        }
        // a73：基本面三圖（月營收＋綜合損益表，對照 Space migration 0035
        // fund_income_quarterly 與 twse_revenue_monthly）。
        if (oldVersion < 24) createFundamentalsTables(db)
        // a74：持股健檢 ETF 成分股（對照 Space migration 0036＋0037
        // etf_constituents，含 source 欄）。
        if (oldVersion < 25) createEtfConstituentsTable(db)
        if (oldVersion < 26) addFundingColumn(db)
        // oldVersion < 3 時 createPaperSettings 已用含均線欄位的定義建表，不用再 ALTER。
        if (oldVersion in 3..9) {
            db.execSQL("ALTER TABLE paper_settings ADD COLUMN fast_ma INTEGER NOT NULL DEFAULT 10")
            db.execSQL("ALTER TABLE paper_settings ADD COLUMN slow_ma INTEGER NOT NULL DEFAULT 50")
        }
    }

    fun putBars(bars: List<Bar>) = transaction { db ->
        bars.forEach { bar ->
            db.insertWithOnConflict("index_bars", null, ContentValues().apply {
                put("day", bar.date.toString()); put("open", bar.open); put("close", bar.close)
                put("high", bar.high); put("low", bar.low)
            }, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    fun bars(): List<Bar> = readableDatabase.rawQuery(
        "SELECT day, open, close, high, low FROM index_bars ORDER BY day", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Bar(LocalDate.parse(cursor.getString(0)), cursor.getDouble(1),
                cursor.getDouble(2), if (cursor.isNull(3)) null else cursor.getDouble(3),
                if (cursor.isNull(4)) null else cursor.getDouble(4)))
        }
    }

    fun hasBars(month: YearMonth, requireExtremes: Boolean = false): Boolean = readableDatabase.rawQuery(
        if (requireExtremes) """SELECT 1 FROM index_bars WHERE day>=? AND day<?
            GROUP BY substr(day,1,7) HAVING count(*)=count(high) AND count(*)=count(low)"""
        else "SELECT 1 FROM index_bars WHERE day>=? AND day<? LIMIT 1",
        arrayOf(month.atDay(1).toString(), month.plusMonths(1).atDay(1).toString()),
    ).use { it.moveToFirst() }

    /** Per-stock daily closes for the 方法六個股週預測. Only the close is kept;
     *  weekly expectation needs closes only. Months are stored independently so a
     *  later download only fetches months that are still missing. */
    fun putStockBars(code: String, bars: List<Pair<LocalDate, Double>>): Int = transaction { db ->
        var stored = 0
        for ((day, close) in bars) {
            db.execSQL("INSERT OR REPLACE INTO stock_bars VALUES (?,?,?)",
                arrayOf<Any>(code, day.toString(), close))
            stored++
        }
        stored
    }

    fun stockBars(code: String): List<Bar> = readableDatabase.rawQuery(
        "SELECT day, close FROM stock_bars WHERE code=? ORDER BY day", arrayOf(code),
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Bar(LocalDate.parse(cursor.getString(0)),
                cursor.getDouble(1), cursor.getDouble(1)))
        }
    }

    /** Months (YYYYMM) that already have at least one stored close for this code. */
    fun stockBarMonths(code: String): Set<Int> = readableDatabase.rawQuery(
        "SELECT DISTINCT CAST(substr(day,1,4) AS INTEGER)*100+CAST(substr(day,6,2) AS INTEGER) FROM stock_bars WHERE code=?",
        arrayOf(code),
    ).use { cursor ->
        buildSet { while (cursor.moveToNext()) add(cursor.getInt(0)) }
    }

    fun putQuotes(quotes: List<Quote>) = transaction { db ->
        quotes.forEach { quote ->
            db.execSQL(
                """INSERT OR REPLACE INTO quotes(code,name,day,close,change,market)
                    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM quotes WHERE code=? AND day>?)""",
                arrayOf<Any?>(quote.code, quote.name, quote.date.toString(), quote.close, quote.change, quote.market.name,
                    quote.code, quote.date.toString()),
            )
        }
    }

    fun quote(code: String): Quote? = quotes("WHERE code=?", arrayOf(code)).firstOrNull()

    fun latestQuotes(market: StockMarket = StockMarket.LISTED): List<Quote> = quotes(
        "WHERE market=? AND day=(SELECT max(day) FROM quotes WHERE market=?)",
        arrayOf(market.name, market.name),
    )

    fun searchQuotes(query: String): List<Quote> {
        val escaped = query.replace("!", "!!").replace("_", "!_").replace("%", "!%")
        return quotes(
            "WHERE code LIKE ? ESCAPE '!' OR name LIKE ? ESCAPE '!' ORDER BY (code = ?) DESC, code LIMIT 35",
            arrayOf("$escaped%", "%$escaped%", query),
        )
    }

    private fun quotes(suffix: String, args: Array<String>?) = readableDatabase.rawQuery(
        "SELECT code,name,day,close,change,market FROM quotes $suffix", args,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Quote(cursor.getString(0), cursor.getString(1),
                LocalDate.parse(cursor.getString(2)), cursor.getDouble(3),
                if (cursor.isNull(4)) null else cursor.getDouble(4), StockMarket.valueOf(cursor.getString(5))))
        }
    }

    fun breadth(): MarketBreadth? = readableDatabase.rawQuery(
        """SELECT day, sum(change>0), sum(change<0), sum(change=0) FROM quotes
            WHERE market='LISTED' AND day=(SELECT max(day) FROM quotes WHERE market='LISTED')
            AND change IS NOT NULL GROUP BY day""", null,
    ).use { cursor ->
        if (cursor.moveToFirst()) MarketBreadth(LocalDate.parse(cursor.getString(0)),
            cursor.getInt(1), cursor.getInt(2), cursor.getInt(3)) else null
    }

    fun putTurnover(values: List<Pair<LocalDate, Double>>) = transaction { db ->
        for ((day, value) in values) db.execSQL(
            "INSERT OR REPLACE INTO market_turnover VALUES (?,?)", arrayOf<Any>(day.toString(), value),
        )
    }

    fun latestTurnover(): Pair<LocalDate, Double>? = readableDatabase.rawQuery(
        "SELECT day,value FROM market_turnover ORDER BY day DESC LIMIT 1", null,
    ).use { if (it.moveToFirst()) LocalDate.parse(it.getString(0)) to it.getDouble(1) else null }

    fun turnoverSeries(): List<Pair<LocalDate, Double>> = readableDatabase.rawQuery(
        "SELECT day,value FROM market_turnover ORDER BY day", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(LocalDate.parse(cursor.getString(0)) to cursor.getDouble(1))
        }
    }

    private fun createBoardsTables(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE volume_rows (market TEXT NOT NULL, day TEXT NOT NULL,
            code TEXT NOT NULL, name TEXT NOT NULL, close REAL NOT NULL, change_pct REAL,
            volume REAL NOT NULL, value REAL NOT NULL, PRIMARY KEY(market,day,code))""")
        db.execSQL("""CREATE TABLE bwibbu (code TEXT PRIMARY KEY, day TEXT NOT NULL,
            pe REAL, pb REAL, yield REAL)""")
    }

    internal fun putVolumeRows(market: StockMarket, date: LocalDate, rows: List<VolumeRow>) = transaction { db ->
        db.delete("volume_rows", "market=? AND day=?", arrayOf(market.name, date.toString()))
        for (row in rows) {
            db.insertWithOnConflict("volume_rows", null, ContentValues().apply {
                put("market", market.name); put("day", date.toString())
                put("code", row.code); put("name", row.name); put("close", row.close)
                put("change_pct", row.changePct); put("volume", row.volume); put("value", row.value)
            }, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    internal fun volumeBoard(market: StockMarket): Pair<LocalDate, List<VolumeRow>>? = readableDatabase.rawQuery(
        """SELECT code,name,day,close,change_pct,volume,value FROM volume_rows
            WHERE market=? AND day=(SELECT max(day) FROM volume_rows WHERE market=?) ORDER BY volume DESC""",
        arrayOf(market.name, market.name),
    ).use { cursor ->
        var day: LocalDate? = null
        val rows = buildList {
            while (cursor.moveToNext()) {
                if (day == null) day = LocalDate.parse(cursor.getString(2))
                add(VolumeRow(cursor.getString(0), cursor.getString(1), market, cursor.getDouble(3),
                    if (cursor.isNull(4)) null else cursor.getDouble(4),
                    cursor.getDouble(5), cursor.getDouble(6)))
            }
        }
        day?.let { it to rows }
    }

    internal fun putBwibbu(date: LocalDate?, rows: Map<String, Bwibbu>) = transaction { db ->
        if (date == null || rows.isEmpty()) return@transaction
        db.delete("bwibbu", null, null)
        for ((code, bw) in rows) {
            db.insertWithOnConflict("bwibbu", null, ContentValues().apply {
                put("code", code); put("day", date.toString())
                put("pe", bw.pe); put("pb", bw.pb); put("yield", bw.yield)
            }, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    internal fun bwibbu(): Pair<LocalDate?, Map<String, Bwibbu>> = readableDatabase.rawQuery(
        "SELECT code,day,pe,pb,yield FROM bwibbu", null,
    ).use { cursor ->
        var day: LocalDate? = null
        val map = mutableMapOf<String, Bwibbu>()
        while (cursor.moveToNext()) {
            if (day == null) day = LocalDate.parse(cursor.getString(1))
            map[cursor.getString(0)] = Bwibbu(
                if (cursor.isNull(2)) null else cursor.getDouble(2),
                if (cursor.isNull(3)) null else cursor.getDouble(3),
                if (cursor.isNull(4)) null else cursor.getDouble(4))
        }
        day to map
    }

    fun putSectors(values: List<SectorClose>) = transaction { db ->
        for (row in values) db.execSQL("INSERT OR REPLACE INTO sector_closes VALUES (?,?,?,?)",
            arrayOf<Any>(row.name, row.date.toString(), row.close, row.changePct))
    }

    fun latestSectors(): List<SectorClose> = readableDatabase.rawQuery(
        """SELECT name,day,close,change_pct FROM sector_closes
            WHERE day=(SELECT max(day) FROM sector_closes) ORDER BY change_pct DESC,name""", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(SectorClose(cursor.getString(0), LocalDate.parse(cursor.getString(1)),
                cursor.getDouble(2), cursor.getDouble(3)))
        }
    }

    fun putIndexReference(rows: List<IndexReference>) = transaction { db ->
        for (row in rows) db.execSQL(
            """INSERT OR REPLACE INTO index_reference(id,day,close,change_pct)
                SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM index_reference WHERE id=? AND day>?)""",
            arrayOf<Any>(row.id, row.date.toString(), row.close, row.changePct, row.id, row.date.toString()),
        )
    }

    fun indexReferences(): List<IndexReference> = readableDatabase.rawQuery(
        "SELECT id,day,close,change_pct FROM index_reference", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(IndexReference(cursor.getString(0), LocalDate.parse(cursor.getString(1)),
                cursor.getDouble(2), cursor.getDouble(3)))
        }
    }

    fun putAnnouncements(rows: List<MarketAnnouncement>, from: LocalDate) = transaction { db ->
        db.delete("public_announcements", "day<?", arrayOf(from.toString()))
        for (row in rows) db.execSQL("INSERT OR IGNORE INTO public_announcements VALUES (?,?,?,?)",
            arrayOf(row.code, row.date.toString(), row.time, row.subject))
    }

    fun holdingAnnouncements(): List<MarketAnnouncement> = readableDatabase.rawQuery(
        """SELECT code,day,time,subject FROM public_announcements
            WHERE EXISTS(SELECT 1 FROM holdings WHERE holdings.code=public_announcements.code AND shares>0)
            ORDER BY day DESC,time DESC,code LIMIT 8""", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(MarketAnnouncement(cursor.getString(0), LocalDate.parse(cursor.getString(1)),
                cursor.getString(2), cursor.getString(3)))
        }
    }

    fun replaceCalendar(market: StockMarket, events: List<CalendarEvent>) = transaction { db ->
        db.delete("calendar_events", "market=?", arrayOf(market.name))
        for (event in events) db.execSQL("INSERT OR REPLACE INTO calendar_events VALUES (?,?,?,?,?,?)",
            arrayOf<Any?>(market.name, event.date.toString(), event.code, event.name, event.kind, event.cash))
    }

    /**
     * 過期行事曆事件清理（a67，對照 Space migration 0038＋
     * doRefreshCalendar 的 pruneExpiredCalendarEvents）：刪除最後一日
     * 早於 cutoff 的事件（Android 事件無 end_date，以 day 計），
     * 台股除權息與美股事件皆適用；回傳刪除筆數。
     */
    fun pruneExpiredCalendarEvents(cutoff: LocalDate): Int = transaction { db ->
        var deleted = 0
        deleted += db.delete("calendar_events", "day < ?", arrayOf(cutoff.toString()))
        deleted += db.delete("us_calendar_events", "day < ?", arrayOf(cutoff.toString()))
        deleted
    }

    fun calendarEvents(): List<CalendarEvent> = readableDatabase.rawQuery(
        "SELECT market,day,code,name,kind,cash FROM calendar_events ORDER BY day,code", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(CalendarEvent(StockMarket.valueOf(cursor.getString(0)),
                LocalDate.parse(cursor.getString(1)), cursor.getString(2), cursor.getString(3),
                cursor.getString(4), if (cursor.isNull(5)) null else cursor.getDouble(5)))
        }
    }

    fun watchlist(): List<WatchSymbol> = readableDatabase.rawQuery(
        "SELECT code,name FROM watchlist ORDER BY code", null,
    ).use { cursor ->
        buildList { while (cursor.moveToNext()) add(WatchSymbol(cursor.getString(0), cursor.getString(1))) }
    }

    internal fun saveForecasts(rows: List<ForecastLock>) = transaction { db ->
        for (row in rows) db.execSQL(
            """INSERT OR IGNORE INTO forecast_locks(method,target,stage,as_of,locked_at,probability,details)
                VALUES (?,?,?,?,?,?,?)""",
            arrayOf<Any>(row.method.name, row.target.toString(), row.stage.name, row.asOf.toString(),
                row.recordedAt.toString(), row.probability, row.details),
        )
    }

    internal fun forecasts(): List<ForecastLock> = forecastLocks(
        """SELECT method,target,stage,as_of,locked_at,probability,details,actual,grade FROM forecast_locks
            ORDER BY target DESC,locked_at DESC LIMIT 100""",
    )

    /**
     * 全量鎖定（a75）：八法共識的時間軸與統計要走全部已驗收定案日，
     * forecasts() 的 100 筆上限不夠用；共用同一列對映。
     */
    internal fun forecastLocksAll(): List<ForecastLock> = forecastLocks(
        """SELECT method,target,stage,as_of,locked_at,probability,details,actual,grade FROM forecast_locks
            ORDER BY target DESC,locked_at DESC""",
    )

    private fun forecastLocks(sql: String): List<ForecastLock> = readableDatabase.rawQuery(sql, null).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(ForecastLock(
                ForecastMethod.valueOf(cursor.getString(0)), LocalDate.parse(cursor.getString(1)),
                LockStage.valueOf(cursor.getString(2)), LocalDate.parse(cursor.getString(3)),
                LocalDateTime.parse(cursor.getString(4)), cursor.getDouble(5), cursor.getString(6),
                if (cursor.isNull(7)) null else cursor.getDouble(7), cursor.getString(8),
            ))
        }
    }

    internal fun gradeForecasts(bars: List<Bar>, params: Map<MethodParams.MethodKey, Map<String, Double>> = emptyMap()) = transaction { db ->
        val changes = bars.zipWithNext { a, b -> b.date.toString() to (b.close / a.close - 1) * 100 }.toMap()
        db.rawQuery("SELECT method,target,stage,probability FROM forecast_locks WHERE actual IS NULL", null)
            .use { cursor ->
                while (cursor.moveToNext()) {
                    val change = changes[cursor.getString(1)] ?: continue
                    // 驗收門檻用該方法目前的參數（方法一／三／七可調；方法四／五無門檻參數，用預設）。
                    // 已驗收的紀錄不重算。
                    val methodKey = MethodParams.MethodKey.entries.firstOrNull { it.name == cursor.getString(0) }
                    val methodParams = methodKey?.let { params[it] }
                    val up = methodParams?.get("upThreshold") ?: 55.0
                    val down = methodParams?.get("downThreshold") ?: 45.0
                    db.execSQL("UPDATE forecast_locks SET actual=?,grade=? WHERE method=? AND target=? AND stage=?",
                        arrayOf<Any>(change, ForecastEngine.grade(cursor.getDouble(3), change, up, down),
                            cursor.getString(0), cursor.getString(1), cursor.getString(2)))
                }
            }
    }

    fun addWatch(symbol: WatchSymbol) {
        writableDatabase.execSQL("INSERT OR REPLACE INTO watchlist VALUES (?,?)", arrayOf(symbol.code, symbol.name))
    }

    fun removeWatch(code: String) {
        writableDatabase.delete("watchlist", "code=?", arrayOf(code))
    }

    fun putHolding(holding: Holding) = transaction { db -> saveHolding(db, holding) }

    private fun saveHolding(db: SQLiteDatabase, holding: Holding) {
        val args = arrayOf(holding.account, holding.code)
        val values = ContentValues().apply {
            put("name", holding.name)
            put("shares", holding.shares)
            put("cost", holding.averageCost)
            put("buy_fee_cents", holding.buyFeeCents)
            put("dirty", 1)
        }
        if (db.update("holdings", values, "account=? AND code=?", args) == 0) {
            values.put("account", holding.account)
            values.put("code", holding.code)
            db.insertOrThrow("holdings", null, values)
        }
    }

    fun deleteHolding(holding: Holding) = transaction { db ->
        val args = arrayOf(holding.account, holding.code)
        if (db.delete("holdings", "account=? AND code=? AND revision IS NULL", args) == 0) {
            db.execSQL("UPDATE holdings SET shares=0,cost=0,buy_fee_cents=0,dirty=1 WHERE account=? AND code=?", args)
        }
    }

    fun holdings(): List<Holding> = readHoldings(readableDatabase)

    private fun readHoldings(db: SQLiteDatabase): List<Holding> = db.rawQuery(
        "SELECT code,name,shares,cost,account,buy_fee_cents FROM holdings WHERE shares>0 ORDER BY account,code", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Holding(cursor.getString(0), cursor.getString(1), cursor.getLong(2),
                cursor.getDouble(3), cursor.getString(4), cursor.getLong(5)))
        }
    }

    internal fun recordStockTrade(trade: StockTrade): Double? = synchronized(MarketSync) {
        transaction { db ->
            val later = db.rawQuery("SELECT 1 FROM stock_trades WHERE account=? AND code=? AND day>? LIMIT 1",
                arrayOf(trade.account, trade.code, trade.day.toString())).use { it.moveToFirst() }
            require(!later) { "這檔持股已有較晚的交易，請依成交日順序記錄。" }
            val old = readHoldings(db).find { it.account == trade.account && it.code == trade.code }
            val (holding, gain) = applyStockTrade(old, trade)
            saveHolding(db, holding)
            db.execSQL("""INSERT INTO stock_trades
                (account,code,side,day,shares,price,fee_cents,realized_pnl,dividend_cents) VALUES (?,?,?,?,?,?,?,?,?)""",
                arrayOf(trade.account, trade.code, if (trade.buy) "buy" else "sell",
                    trade.day.toString(), trade.shares, trade.price, trade.feeCents, gain, trade.dividendCents))
            if (trade.dividendCents > 0) checkIncome()
            gain
        }
    }

    internal fun recentStockTrades(): List<Pair<StockTrade, Double?>> = readableDatabase.rawQuery(
        "SELECT account,code,side,day,shares,price,fee_cents,realized_pnl,dividend_cents FROM stock_trades ORDER BY day DESC,id DESC LIMIT 50", null,
    ).use { cursor -> buildList {
        while (cursor.moveToNext()) add(StockTrade(cursor.getString(0), cursor.getString(1), "",
            cursor.getString(2) == "buy", cursor.getLong(4), cursor.getDouble(5),
            LocalDate.parse(cursor.getString(3)), cursor.getLong(6), cursor.getLong(8)) to
            if (cursor.isNull(7)) null else cursor.getDouble(7))
    } }

    /**
     * 全部手動買賣紀錄（不限筆數，依成交日排序）。總市值走勢
     * （HoldingsValueHistory）用它從目前持股反推每一個過去交易日的
     * 持有股數：當日股數＝目前股數－該日之後的買進＋該日之後的賣出。
     * recentStockTrades() 只取最近 50 筆，筆數一多就會漏算。
     */
    internal fun allStockTrades(): List<StockTrade> = readableDatabase.rawQuery(
        "SELECT account,code,side,day,shares,price,fee_cents,dividend_cents FROM stock_trades ORDER BY day,id", null,
    ).use { cursor -> buildList {
        while (cursor.moveToNext()) add(StockTrade(cursor.getString(0), cursor.getString(1), "",
            cursor.getString(2) == "buy", cursor.getLong(4), cursor.getDouble(5),
            LocalDate.parse(cursor.getString(3)), cursor.getLong(6), cursor.getLong(7)))
    } }

    fun dividends(): List<JSONObject> = readableDatabase.rawQuery(
        "SELECT data FROM dividends WHERE pending<>2", null,
    ).use { cursor ->
        buildList { while (cursor.moveToNext()) add(JSONObject(cursor.getString(0))) }
            .sortedByDescending { it.getString("payDate") }
    }

    fun addDividend(row: JSONObject) {
        val key = java.util.UUID.randomUUID().toString()
        writableDatabase.execSQL("INSERT INTO dividends VALUES (?,?,1)", arrayOf(key, row.put("key", key).toString()))
    }

    private fun receiptIdentity(row: JSONObject) =
        listOf("account","symbol","exDate","payDate").map { row.optString(it) } +
            listOf("units","netAmount").map { row.optDouble(it).toString() }

    fun confirmIncome(row: JSONObject, confirmed: Boolean) = synchronized(MarketSync) {
        transaction { db ->
            val key = if (row.has("id")) row.getLong("id").toString() else row.getString("key")
            val current = db.rawQuery("SELECT data FROM dividends WHERE key=? AND pending<>2", arrayOf(key))
                .use { require(it.moveToFirst()) { "紀錄已變動，請重新開啟" }; JSONObject(it.getString(0)) }
            require(receiptIdentity(row) == receiptIdentity(current))
            require(!confirmed || LocalDate.parse(current.getString("payDate")) <= taipeiToday())
            current.put("confirmed", confirmed)
            db.execSQL("UPDATE dividends SET data=? WHERE key=?", arrayOf(current.toString(), key))
            checkIncome()
        }
    }

    internal fun checkIncome() {
        val buys = allStockTrades().filter { it.dividendCents > 0 }
        if (buys.isNotEmpty()) require(availableIncome(dividends(), buys) >= 0) { "這筆變更會使已投入的股息超過當時可用金額，已取消變更。" }
    }

    fun deleteDividend(row: JSONObject) = synchronized(MarketSync) { transaction { db ->
        if (row.has("id")) writableDatabase.execSQL("UPDATE dividends SET pending=2 WHERE key=?", arrayOf(row.getLong("id").toString()))
        else db.delete("dividends", "key=?", arrayOf(row.getString("key")))
        checkIncome()
    } }

    fun syncServer(): String? = readableDatabase.rawQuery("SELECT server FROM sync_settings", null)
        .use { if (it.moveToFirst()) it.getString(0) else null }

    fun pendingPersonal(includeHoldings: Boolean): JSONObject {
        val holdings = JSONArray()
        val dividends = JSONArray()
        val deleted = JSONArray()
        transaction { db ->
            if (includeHoldings) db.rawQuery(
                "SELECT account,code,name,shares,cost,revision,buy_fee_cents FROM holdings WHERE dirty=1", null,
            ).use { rows ->
                while (rows.moveToNext()) holdings.put(JSONObject()
                    .put("account", rows.getString(0)).put("code", rows.getString(1))
                    .put("name", rows.getString(2)).put("shares", rows.getLong(3))
                    .put("averageCost", rows.getDouble(4))
                    .put("buyFeeCents", rows.getLong(6))
                    .put("revision", rows.getString(5) ?: JSONObject.NULL))
            }
            db.rawQuery("SELECT data,pending FROM dividends WHERE pending<>0", null).use { rows ->
                while (rows.moveToNext()) {
                    val row = JSONObject(rows.getString(0))
                    row.remove("confirmed")
                    if (rows.getInt(1) == 1) dividends.put(row) else deleted.put(row.getLong("id"))
                }
            }
        }
        return JSONObject().put("holdings", holdings).put("dividends", dividends).put("deletedDividends", deleted)
    }

    fun applyPersonal(server: String, response: JSONObject) = transaction { db ->
        val holdings = response.getJSONArray("holdings")
        val pendingHere = dividends().filter { !it.optBoolean("confirmed", true) }.map(::receiptIdentity).toSet()
        val dividends = response.getJSONArray("dividends")
        db.delete("holdings", null, null)
        db.delete("dividends", null, null)
        for (i in 0 until holdings.length()) {
            val row = holdings.getJSONObject(i)
            db.execSQL("""INSERT INTO holdings (account,code,name,shares,cost,revision,dirty,buy_fee_cents)
                VALUES (?,?,?,?,?,?,0,?)""", arrayOf<Any>(
                row.getString("account"), row.getString("code"), row.getString("name"),
                row.getLong("shares"), row.getDouble("averageCost"), row.getString("revision"),
                row.optLong("buyFeeCents"),
            ))
        }
        for (i in 0 until dividends.length()) {
            val row = dividends.getJSONObject(i)
            if (receiptIdentity(row) in pendingHere) row.put("confirmed", false)
            db.execSQL("INSERT INTO dividends VALUES (?,?,0)", arrayOf(row.getLong("id").toString(), row.toString()))
        }
        checkIncome()
        db.execSQL("INSERT OR IGNORE INTO sync_settings VALUES (?)", arrayOf(server))
    }

    fun saveBacktest(result: BacktestResult) {
        val snapshot = JSONObject()
            .put("from", result.from.toString()).put("to", result.to.toString()).put("strategy", result.strategy)
            .put("ending", result.endingValue).put("return", result.returnPct).put("drawdown", result.drawdownPct)
            .put("orders", result.filledOrders).put("benchmark", result.benchmarkPct).put("equity", JSONArray(result.equity))
        writableDatabase.insertOrThrow("backtests", null, ContentValues().apply { put("result", snapshot.toString()) })
    }

    fun backtests(): List<JSONObject> = readableDatabase.rawQuery(
        "SELECT result FROM backtests ORDER BY id DESC LIMIT 20", null,
    ).use { cursor -> buildList { while (cursor.moveToNext()) add(JSONObject(cursor.getString(0))) } }

    // ------------------------------------------------------------------
    // 多策略回測歷史紀錄（backtest_multi_runs，v16 新增）：
    // 舊 backtests 表只存加權指數單次回測的 JSON（無標的、無執行時間、
    // 無勝率／夏普等欄位），不敷多策略歷史使用，故另建新表，舊表不動。
    // 關鍵指標以欄位存（列表直接顯示）；完整結果以 detail JSON 存
    //（由 BacktestMulti 依 kind 編碼／解碼，見 detailLines）。
    // ------------------------------------------------------------------
    data class BacktestMultiRun(
        val id: Long = 0,
        val runAt: String,
        val kind: String,
        val code: String,
        val name: String,
        val strategy: String,
        val paramsLabel: String,
        val fromDay: String,
        val toDay: String,
        val returnPct: Double?,
        val benchmarkPct: Double?,
        val excessPct: Double?,
        val maxDrawdownPct: Double?,
        val maxDrawdownDays: Int?,
        val winRatePct: Double?,
        val profitFactor: Double?,
        val sharpe: Double?,
        val trades: Int,
        val note: String,
        val detail: String,
    )

    private fun createBacktestMultiRunsTable(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE backtest_multi_runs (id INTEGER PRIMARY KEY,
            run_at TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
            strategy TEXT NOT NULL, params_label TEXT NOT NULL DEFAULT '',
            from_day TEXT NOT NULL, to_day TEXT NOT NULL,
            return_pct REAL, benchmark_pct REAL, excess_pct REAL,
            max_drawdown_pct REAL, max_drawdown_days INTEGER,
            win_rate_pct REAL, profit_factor REAL, sharpe REAL,
            trades INTEGER NOT NULL DEFAULT 0,
            note TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '')""")
    }

    /** 寫入一筆多策略回測紀錄，回傳 row id。 */
    fun saveBacktestMultiRun(run: BacktestMultiRun): Long =
        writableDatabase.insertOrThrow("backtest_multi_runs", null, ContentValues().apply {
            put("run_at", run.runAt); put("kind", run.kind)
            put("code", run.code); put("name", run.name)
            put("strategy", run.strategy); put("params_label", run.paramsLabel)
            put("from_day", run.fromDay); put("to_day", run.toDay)
            put("return_pct", run.returnPct); put("benchmark_pct", run.benchmarkPct)
            put("excess_pct", run.excessPct); put("max_drawdown_pct", run.maxDrawdownPct)
            put("max_drawdown_days", run.maxDrawdownDays)
            put("win_rate_pct", run.winRatePct); put("profit_factor", run.profitFactor)
            put("sharpe", run.sharpe); put("trades", run.trades)
            put("note", run.note); put("detail", run.detail)
        })

    /** 多策略回測紀錄（依執行順序倒序，最多 limit 筆）。 */
    fun backtestMultiRuns(limit: Int = 50): List<BacktestMultiRun> =
        readableDatabase.rawQuery(
            """SELECT id,run_at,kind,code,name,strategy,params_label,from_day,to_day,
                return_pct,benchmark_pct,excess_pct,max_drawdown_pct,max_drawdown_days,
                win_rate_pct,profit_factor,sharpe,trades,note,detail
                FROM backtest_multi_runs ORDER BY id DESC LIMIT ?""",
            arrayOf(limit.toString()),
        ).use { cursor -> buildList { while (cursor.moveToNext()) add(readBacktestMultiRun(cursor)) } }

    /** 一筆多策略回測紀錄；不存在回傳 null。 */
    fun backtestMultiRun(id: Long): BacktestMultiRun? =
        readableDatabase.rawQuery(
            """SELECT id,run_at,kind,code,name,strategy,params_label,from_day,to_day,
                return_pct,benchmark_pct,excess_pct,max_drawdown_pct,max_drawdown_days,
                win_rate_pct,profit_factor,sharpe,trades,note,detail
                FROM backtest_multi_runs WHERE id=?""",
            arrayOf(id.toString()),
        ).use { if (it.moveToFirst()) readBacktestMultiRun(it) else null }

    /** 清除全部多策略回測紀錄（舊 backtests 表不受影響）。回傳刪除筆數。 */
    fun clearBacktestMultiRuns(): Int = writableDatabase.delete("backtest_multi_runs", null, null)

    /**
     * 使用者自填的目標價（研究紀錄，非投資建議；只存於本機資料庫）：
     * 每檔一列（code 為主鍵），沒填就沒有資料列；note 是可選的一句備註／理由。
     * v17 新增，不動既有持股／觀察名單資料。
     */
    data class TargetPrice(val code: String, val price: Double, val note: String = "")

    private fun createTargetPricesTable(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE target_prices (code TEXT PRIMARY KEY, price REAL NOT NULL, note TEXT NOT NULL DEFAULT '')")
    }

    /** 單一檔的目標價；未設定回傳 null。 */
    fun targetPrice(code: String): TargetPrice? =
        readableDatabase.rawQuery(
            "SELECT price,note FROM target_prices WHERE code=?", arrayOf(code),
        ).use { cursor ->
            if (cursor.moveToFirst()) TargetPrice(code, cursor.getDouble(0), cursor.getString(1)) else null
        }

    /** 全部目標價（以代號為 key）。 */
    fun targetPrices(): Map<String, TargetPrice> =
        readableDatabase.rawQuery("SELECT code,price,note FROM target_prices", null).use { cursor ->
            buildMap {
                while (cursor.moveToNext()) {
                    put(cursor.getString(0), TargetPrice(cursor.getString(0), cursor.getDouble(1), cursor.getString(2)))
                }
            }
        }

    /** 儲存（或覆寫）一檔目標價。 */
    fun saveTargetPrice(target: TargetPrice) {
        writableDatabase.insertWithOnConflict("target_prices", null, ContentValues().apply {
            put("code", target.code); put("price", target.price); put("note", target.note)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** 清除一檔目標價；回傳是否真的刪到資料列。 */
    fun clearTargetPrice(code: String): Boolean =
        writableDatabase.delete("target_prices", "code=?", arrayOf(code)) > 0

    private fun readBacktestMultiRun(cursor: android.database.Cursor): BacktestMultiRun =
        BacktestMultiRun(
            id = cursor.getLong(0), runAt = cursor.getString(1), kind = cursor.getString(2),
            code = cursor.getString(3), name = cursor.getString(4), strategy = cursor.getString(5),
            paramsLabel = cursor.getString(6), fromDay = cursor.getString(7), toDay = cursor.getString(8),
            returnPct = if (cursor.isNull(9)) null else cursor.getDouble(9),
            benchmarkPct = if (cursor.isNull(10)) null else cursor.getDouble(10),
            excessPct = if (cursor.isNull(11)) null else cursor.getDouble(11),
            maxDrawdownPct = if (cursor.isNull(12)) null else cursor.getDouble(12),
            maxDrawdownDays = if (cursor.isNull(13)) null else cursor.getInt(13),
            winRatePct = if (cursor.isNull(14)) null else cursor.getDouble(14),
            profitFactor = if (cursor.isNull(15)) null else cursor.getDouble(15),
            sharpe = if (cursor.isNull(16)) null else cursor.getDouble(16),
            trades = cursor.getInt(17), note = cursor.getString(18), detail = cursor.getString(19),
        )

    fun paper(): List<Pair<PaperState, Double?>> = readableDatabase.rawQuery(
        "SELECT day,cash,units,side,execution_price FROM paper ORDER BY day", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                val record = PaperState(LocalDate.parse(cursor.getString(0)), cursor.getDouble(1), cursor.getDouble(2), cursor.getString(3))
                add(record to if (cursor.isNull(4)) null else cursor.getDouble(4))
            }
        }
    }

    fun paperStart(): LocalDate? = readableDatabase.rawQuery(
        "SELECT start_day FROM paper_settings WHERE id=1", null,
    ).use { if (it.moveToFirst()) LocalDate.parse(it.getString(0)) else null }

    /** 雙均線模擬帳本的短／長均線天數；未設定時為預設 10／50。 */
    fun paperMa(): Pair<Int, Int> = readableDatabase.rawQuery(
        "SELECT fast_ma, slow_ma FROM paper_settings WHERE id=1", null,
    ).use {
        if (it.moveToFirst()) it.getInt(0) to it.getInt(1) else MarketEngine.FAST to MarketEngine.SLOW
    }

    /** 儲存雙均線參數；範圍不符時拋出例外，尚未開始模擬（無設定列）時回傳 false。 */
    fun savePaperMa(fast: Int, slow: Int): Boolean {
        val error = MarketEngine.validateMaParams(fast, slow)
        require(error == null) { requireNotNull(error) }
        val values = ContentValues().apply {
            put("fast_ma", fast)
            put("slow_ma", slow)
        }
        return writableDatabase.update("paper_settings", values, "id=1", null) > 0
    }

    fun startPaper(date: LocalDate) {
        writableDatabase.execSQL("INSERT OR IGNORE INTO paper_settings (id, start_day) VALUES (1,?)", arrayOf(date.toString()))
    }

    fun advancePaper(start: LocalDate, data: List<Bar>) = transaction { db ->
        val (fast, slow) = paperMa()
        var previous = paper().lastOrNull()?.first ?: PaperState(start, 1_000_000.0, 0.0, null)
        val signals = MarketEngine.signals(data, fast, slow)
        for ((index, bar) in data.withIndex()) {
            if (bar.date <= previous.date || index < slow + 1) continue
            previous = MarketEngine.applySignal(previous, bar, signals[index])
            db.insertOrThrow("paper", null, ContentValues().apply {
                put("day", previous.date.toString()); put("cash", previous.cash); put("units", previous.units)
                put("side", previous.side)
                if (previous.side != null) put("execution_price", bar.open)
            })
        }
    }

    // ------------------------------------------------------------------
    // 七本模擬帳戶（sim_accounts / sim_positions / sim_trades /
    // sim_snapshots / sim_account_params / sim_account_param_log）
    // ------------------------------------------------------------------
    /** 七本模擬帳戶第一次開啟時自動開局：各現金 NT$1,000,000、零持股。已開局時不動。 */
    fun ensureSimAccounts(today: LocalDate) = transaction { db ->
        for (key in SimAccounts.SimAccountKey.entries) {
            db.execSQL("INSERT OR IGNORE INTO sim_accounts(key,cash,start_day) VALUES (?,?,?)",
                arrayOf(key.key, SimAccounts.STARTING_CASH, today.toString()))
        }
    }

    internal data class SimArchive(
        val id: Long, val start: LocalDate, val end: LocalDate, val cash: Double,
        val era: Int = 1,
    )
    internal data class ArchivedSimTrade(val date: String, val checkpoint: String, val side: String,
        val code: String, val shares: Long, val price: Double, val signal: String, val era: Int = 1)

    internal fun previousPaperTrades(strategy: String): List<Pair<String, List<String>>> {
        val db = readableDatabase
        return db.rawQuery("SELECT id,start_day,archived_day FROM paper_runs WHERE strategy=? ORDER BY id DESC",
            arrayOf(strategy)).use { runs -> buildList {
            while (runs.moveToNext()) {
                val title = "舊版帳本 #${runs.getLong(0)} · ${runs.getString(1)}" +
                    if (runs.isNull(2)) "" else " ～ ${runs.getString(2)}"
                val trades = db.rawQuery("""SELECT day,side,execution_price,units,cash FROM paper_run_days
                    WHERE run_id=? AND side IS NOT NULL ORDER BY day DESC""", arrayOf(runs.getString(0)))
                    .use { rows -> buildList {
                        while (rows.moveToNext()) {
                            val side = if (rows.getString(1) == "buy") "買進" else "賣出"
                            add("${rows.getString(0)} · $side @ ${rows.getDouble(2)} · 成交後部位 ${rows.getDouble(3)} · 現金 ${rows.getDouble(4)}")
                        }
                    } }
                add(title to trades)
            }
        } }
    }

    internal fun simArchives(key: String): List<SimArchive> = readableDatabase.rawQuery(
        "SELECT id,start_day,end_day,cash,era FROM sim_archives WHERE account_key=? ORDER BY id DESC", arrayOf(key),
    ).use { rows -> buildList {
        while (rows.moveToNext()) add(SimArchive(rows.getLong(0), LocalDate.parse(rows.getString(1)),
            LocalDate.parse(rows.getString(2)), rows.getDouble(3), rows.getInt(4)))
    } }

    internal fun archivedSimTrades(archive: Long): List<ArchivedSimTrade> = readableDatabase.rawQuery(
        """SELECT day,checkpoint,side,code,shares,price,signal,era FROM sim_trades
            WHERE account_key=? ORDER BY day DESC,id DESC""", arrayOf("archive:$archive"),
    ).use { rows -> buildList {
        while (rows.moveToNext()) add(ArchivedSimTrade(rows.getString(0),
            SimAccounts.SimCheckpoint.valueOf(rows.getString(1)).label,
            SimAccounts.SimSide.valueOf(rows.getString(2)).label, rows.getString(3),
            rows.getLong(4), rows.getDouble(5), rows.getString(6), rows.getInt(7)))
    } }

    /** 一本帳戶的現行 era（sim_accounts.era；口訣帳戶為 2，其餘為重開局次數＋1）。 */
    fun simEra(key: String): Int = readableDatabase.rawQuery(
        "SELECT era FROM sim_accounts WHERE key=?", arrayOf(key),
    ).use { if (it.moveToFirst()) it.getInt(0) else 1 }

    /** 口訣帳戶的現行 era（同 simEra("mantra")；口訣統計與鎖定天數只計
     *  此 era，歷史以封存列透出 era，不篩除）。 */
    fun mantraEra(): Int = simEra(MantraAccount.KEY)

    private fun eraOf(db: SQLiteDatabase, key: String): Int =
        db.rawQuery("SELECT era FROM sim_accounts WHERE key=?", arrayOf(key)).use {
            if (it.moveToFirst()) it.getInt(0) else 1
        }

    /**
     * 中斷偵測／修復（a46，架構檢視第 1 項）：重啟若在封存列寫入後、
     * 帳戶翻 era 前中斷，帳本會停在非法中間態（交易雖包在 transaction
     * 內，舊版／外部中斷仍可能留下半成品）。
     * - 孤兒封存：封存列存在、帳戶 start_day 與 era 仍等於封存列的
     *   start_day／era，且沒有任何交易／部位／快照改掛該封存 key →
     *   刪掉孤兒封存列（帳戶現況未動，不用重建）。
     * - 已改掛未翻 era：交易等已改掛封存 key，但帳戶仍是舊 start_day／
     *   舊 era → 補翻 era、補開局快照、口訣待買清單最後刪除，完成重啟。
     * - 已完成的重啟（帳戶 era 已是封存 era＋1，或空帳重啟）不動。
     * 回傳修復筆數；重啟前一定先跑一次。
     */
    fun repairInterruptedRestarts(): Int = transaction { db -> repairInterruptedRestarts(db) }

    private fun repairInterruptedRestarts(db: SQLiteDatabase): Int {
        var repaired = 0
        val archives = db.rawQuery(
            "SELECT id,account_key,start_day,end_day,cash,era FROM sim_archives ORDER BY id",
            null,
        ).use { rows ->
            buildList {
                while (rows.moveToNext()) add(
                    SimArchive(
                        rows.getLong(0), LocalDate.parse(rows.getString(2)),
                        LocalDate.parse(rows.getString(3)), rows.getDouble(4), rows.getInt(5),
                    ) to rows.getString(1),
                )
            }
        }
        for ((archive, accountKey) in archives) {
            val renamed = db.rawQuery(
                "SELECT (SELECT COUNT(*) FROM sim_trades WHERE account_key=?) + " +
                    "(SELECT COUNT(*) FROM sim_positions WHERE account_key=?) + " +
                    "(SELECT COUNT(*) FROM sim_snapshots WHERE account_key=?)",
                arrayOf("archive:${archive.id}", "archive:${archive.id}", "archive:${archive.id}"),
            ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
            val account = db.rawQuery(
                "SELECT start_day,era FROM sim_accounts WHERE key=?", arrayOf(accountKey),
            ).use {
                if (it.moveToFirst()) LocalDate.parse(it.getString(0)) to it.getInt(1) else null
            } ?: continue
            val (accountStart, accountEra) = account
            if (accountStart != archive.start || accountEra != archive.era) continue
            if (renamed == 0) {
                db.delete("sim_archives", "id=?", arrayOf(archive.id.toString()))
                repaired++
            } else {
                // a48：翻 era 時一併清空 last_day／last_checkpoint——新 era
                // 尚未執行任何檢查點，舊 era 的最後檢查點日期不可留作現況。
                db.execSQL("UPDATE sim_accounts SET cash=?,start_day=?,era=?,last_day=NULL,last_checkpoint=NULL WHERE key=?",
                    arrayOf(SimAccounts.STARTING_CASH, archive.end.toString(), archive.era + 1, accountKey))
                db.execSQL("INSERT OR REPLACE INTO sim_snapshots VALUES (?,?,?,?,?)",
                    arrayOf(accountKey, archive.end.toString(), SimAccounts.STARTING_CASH, archive.era + 1, 0))
                if (accountKey == MantraAccount.KEY) db.delete("mantra_state", "key=?", arrayOf(accountKey))
                repaired++
            }
        }
        return repaired
    }

    /**
     * 重新開局（a46 重排，架構檢視第 1 項；整段包在單一 transaction）：
     * 1) 先修復可能的中斷殘留；2) 寫封存列（舊 era）；3) 舊交易／部位／
     * 快照改掛封存 key 並標舊 era；4) 帳戶翻 era（現金重開、開局日
     * 更新、last_day／last_checkpoint 清空——新 era 尚未執行任何檢查點，
     * a48）；5) 寫新 era 開局快照（當日總值＝開局現金）；6) 口訣待買
     * 清單最後刪除。刪持股（改掛封存）之後才翻 era，順序顛倒的中間態
     * 不會對外可見。
     */
    internal fun restartSimAccount(key: String, expectedArchive: Long?, date: LocalDate): Boolean = transaction { db ->
        require(key == MantraAccount.KEY || SimAccounts.SimAccountKey.entries.any { it.key == key })
        repairInterruptedRestarts(db)
        if (simArchives(key).firstOrNull()?.id != expectedArchive) return@transaction false
        val previous = db.rawQuery("SELECT start_day,cash FROM sim_accounts WHERE key=?", arrayOf(key)).use {
            if (it.moveToFirst()) it.getString(0) to it.getDouble(1) else null
        } ?: return@transaction false
        val oldEra = eraOf(db, key)
        val archived = db.insertOrThrow("sim_archives", null, ContentValues().apply {
            put("account_key", key)
            put("start_day", previous.first)
            put("end_day", date.toString())
            put("cash", previous.second)
            put("era", oldEra)
        })
        for (table in listOf("sim_trades", "sim_positions", "sim_snapshots")) {
            db.execSQL("UPDATE $table SET account_key=?,era=? WHERE account_key=?",
                arrayOf("archive:$archived", oldEra, key))
        }
        db.execSQL("UPDATE sim_accounts SET cash=?,start_day=?,era=?,last_day=NULL,last_checkpoint=NULL WHERE key=?",
            arrayOf(SimAccounts.STARTING_CASH, date.toString(), oldEra + 1, key))
        db.execSQL("INSERT OR REPLACE INTO sim_snapshots VALUES (?,?,?,?,?)",
            arrayOf(key, date.toString(), SimAccounts.STARTING_CASH, oldEra + 1, 0))
        if (key == MantraAccount.KEY) db.delete("mantra_state", "key=?", arrayOf(key))
        true
    }

    /** 口訣帳戶的跨日待買清單（口訣 02 次日買訊；與 sim_accounts 分開存，key 為 "mantra"）。 */
    private fun createMantraStateTable(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE mantra_state (key TEXT PRIMARY KEY, pending_buy TEXT NOT NULL DEFAULT '', pending_buy_date TEXT, pending_buy_dates TEXT)")
    }

    /** 七本帳戶的現況（現金、部位、今日已買進、交易筆數、最後檢查點日期）。 */
    fun simAccounts(): List<SimAccounts.SimAccountState> {
        val db = readableDatabase
        val rows = db.rawQuery("SELECT key,cash,start_day,last_day FROM sim_accounts ORDER BY key", null).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    // 口訣帳戶（key "mantra"）不在 SimAccountKey 列舉內，跳過（由 mantraAccount() 讀取）。
                    val key = SimAccounts.SimAccountKey.entries.firstOrNull { it.key == cursor.getString(0) } ?: continue
                    val lastDay = if (cursor.isNull(3)) LocalDate.parse(cursor.getString(2))
                    else LocalDate.parse(cursor.getString(3))
                    add(Triple(key, cursor.getDouble(1), lastDay))
                }
            }
        }
        val today = taipeiToday()
        return rows.map { (key, cash, lastDay) ->
            val positions = db.rawQuery(
                "SELECT code,shares,avg_cost FROM sim_positions WHERE account_key=?",
                arrayOf(key.key),
            ).use { cursor ->
                buildMap {
                    while (cursor.moveToNext()) put(cursor.getString(0),
                        SimAccounts.SimPosition(cursor.getString(0), cursor.getLong(1), cursor.getDouble(2)))
                }
            }
            // 交易筆數只計現行 era（a46）：舊 era 交易已改掛封存 key，
            // 再加 era 條件是第二道防線，封存列永遠不混進現行統計。
            val era = eraOf(db, key.key)
            val tradeCount = db.rawQuery(
                "SELECT COUNT(*) FROM sim_trades WHERE account_key=? AND era=?",
                arrayOf(key.key, era.toString()),
            ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
            // 當日買進不可當日賣出：只在最後檢查點就是今天時重建今日已買進紀錄。
            val boughtToday = if (lastDay == today) {
                db.rawQuery(
                    """SELECT code,SUM(shares) FROM sim_trades
                        WHERE account_key=? AND era=? AND day=? AND side='BUY' GROUP BY code""",
                    arrayOf(key.key, era.toString(), today.toString()),
                ).use { cursor ->
                    buildMap { while (cursor.moveToNext()) put(cursor.getString(0), cursor.getLong(1)) }
                }
            } else emptyMap()
            SimAccounts.SimAccountState(key, cash, positions, boughtToday, tradeCount, lastDay)
        }
    }

    /** 一本帳戶最近的交易紀錄（依日期、序號倒序；金額由股數 × 價還原）。
     *  預設只讀現行 era；傳 era 可讀指定 era（歷史透出 era、不篩除的
     *  讀法見 archivedSimTrades）。 */
    fun simTrades(
        key: SimAccounts.SimAccountKey,
        limit: Int = 20,
        era: Int? = null,
    ): List<SimAccounts.SimTrade> =
        readableDatabase.rawQuery(
            """SELECT day,checkpoint,code,side,shares,price,commission,tax,cash_after,realized_pnl,signal
                FROM sim_trades WHERE account_key=? AND era=? ORDER BY day DESC,id DESC LIMIT ?""",
            arrayOf(key.key, (era ?: simEra(key.key)).toString(), limit.toString()),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val shares = cursor.getLong(4)
                    val price = cursor.getDouble(5)
                    add(SimAccounts.SimTrade(
                        LocalDate.parse(cursor.getString(0)),
                        SimAccounts.SimCheckpoint.valueOf(cursor.getString(1)),
                        key, cursor.getString(2),
                        if (cursor.getString(3) == "BUY") SimAccounts.SimSide.BUY else SimAccounts.SimSide.SELL,
                        shares, price, SimAccounts.round2(shares * price),
                        cursor.getDouble(6), cursor.getDouble(7), cursor.getDouble(8),
                        if (cursor.isNull(9)) null else cursor.getDouble(9), cursor.getString(10),
                    ))
                }
            }
        }

    /** 該日期＋檢查點是否已執行過：已開局帳戶（start_day <= 該日）皆有該檢查點標記才算完成。 */
    fun simCheckpointDone(day: LocalDate, checkpoint: SimAccounts.SimCheckpoint): Boolean {
        val db = readableDatabase
        val expected = db.rawQuery(
            "SELECT COUNT(*) FROM sim_accounts WHERE start_day<=?",
            arrayOf(day.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        if (expected == 0) return false
        return db.rawQuery(
            "SELECT COUNT(*) FROM sim_accounts WHERE last_day=? AND last_checkpoint=?",
            arrayOf(day.toString(), checkpoint.name),
        ).use { it.moveToFirst() && it.getInt(0) >= expected }
    }

    // ------------------------------------------------------------------
    // 口訣帳戶 era 2（key "mantra"，與七本帳戶共用 sim_accounts /
    // sim_positions / sim_trades / sim_snapshots；待買清單另存 mantra_state）
    // ------------------------------------------------------------------
    /** 口訣帳戶第一次開啟時自動開局：現金與七本帳戶相同起跑點、零持股，開局日 2026-12-10，era 2。已開局時不動。 */
    fun ensureMantraAccount() = transaction { db ->
        db.execSQL("INSERT OR IGNORE INTO sim_accounts(key,cash,start_day,era) VALUES (?,?,?,2)",
            arrayOf(MantraAccount.KEY, SimAccounts.STARTING_CASH, MantraAccount.START_DATE.toString()))
    }

    /** 口訣帳戶現況（現金、部位、今日已買進、交易筆數、待買清單）；尚未開局回傳 null。 */
    fun mantraAccount(): MantraAccount.MantraAccountState? {
        val db = readableDatabase
        val row = db.rawQuery(
            "SELECT cash,start_day,last_day FROM sim_accounts WHERE key=?",
            arrayOf(MantraAccount.KEY),
        ).use {
            if (!it.moveToFirst()) return null
            Triple(it.getDouble(0), it.getString(1), if (it.isNull(2)) it.getString(1) else it.getString(2))
        }
        val (cash, _, lastDayText) = row
        val lastDay = LocalDate.parse(lastDayText)
        val positions = db.rawQuery(
            "SELECT code,shares,avg_cost FROM sim_positions WHERE account_key=?",
            arrayOf(MantraAccount.KEY),
        ).use { cursor ->
            buildMap {
                while (cursor.moveToNext()) put(cursor.getString(0),
                    SimAccounts.SimPosition(cursor.getString(0), cursor.getLong(1), cursor.getDouble(2)))
            }
        }
        val tradeCount = db.rawQuery(
            "SELECT COUNT(*) FROM sim_trades WHERE account_key=? AND era=?",
            arrayOf(MantraAccount.KEY, mantraEra().toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        val today = taipeiToday()
        val boughtToday = if (lastDay == today) {
            db.rawQuery(
                """SELECT code,SUM(shares) FROM sim_trades
                    WHERE account_key=? AND era=? AND day=? AND side='BUY' GROUP BY code""",
                arrayOf(MantraAccount.KEY, mantraEra().toString(), today.toString()),
            ).use { cursor ->
                buildMap { while (cursor.moveToNext()) put(cursor.getString(0), cursor.getLong(1)) }
            }
        } else emptyMap()
        val (pendingBuy, pendingBuyDates) = db.rawQuery(
            "SELECT pending_buy,pending_buy_date,pending_buy_dates FROM mantra_state WHERE key=?",
            arrayOf(MantraAccount.KEY),
        ).use {
            if (!it.moveToFirst()) emptySet<String>() to emptyMap()
            else {
                val buy = MantraAccount.decodePendingBuy(
                    it.getString(0), MantraAccount.universe(watchlist().map { symbol -> symbol.code }),
                )
                val fallback = if (it.isNull(1)) null else LocalDate.parse(it.getString(1))
                buy to MantraAccount.decodePendingBuyDates(
                    if (it.isNull(2)) null else it.getString(2), buy, fallback)
            }
        }
        return MantraAccount.MantraAccountState(
            cash = cash, positions = positions, boughtToday = boughtToday,
            tradeCount = tradeCount, lastDate = lastDay,
            openingTotal = SimAccounts.STARTING_CASH,
            pendingBuy = pendingBuy, pendingBuyDates = pendingBuyDates,
        )
    }

    /** 口訣帳戶最近的交易紀錄（依日期、序號倒序）。預設只讀現行 era；
     *  傳 era 可讀指定 era。 */
    fun mantraTrades(limit: Int = 20, era: Int? = null): List<MantraAccount.MantraTrade> =
        readableDatabase.rawQuery(
            """SELECT day,checkpoint,code,side,shares,price,cash_after,realized_pnl,signal
                FROM sim_trades WHERE account_key=? AND era=? ORDER BY day DESC,id DESC LIMIT ?""",
            arrayOf(MantraAccount.KEY, (era ?: mantraEra()).toString(), limit.toString()),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val shares = cursor.getLong(4)
                    val price = cursor.getDouble(5)
                    val signal = cursor.getString(8)
                    add(MantraAccount.MantraTrade(
                        LocalDate.parse(cursor.getString(0)),
                        SimAccounts.SimCheckpoint.valueOf(cursor.getString(1)),
                        cursor.getString(2),
                        if (cursor.getString(3) == "BUY") SimAccounts.SimSide.BUY else SimAccounts.SimSide.SELL,
                        shares, price, SimAccounts.round2(shares * price),
                        cursor.getDouble(6),
                        if (cursor.isNull(7)) null else cursor.getDouble(7),
                        signal,
                        signal.substringBefore("：").takeIf { it.length == 2 && it.all { c -> c.isDigit() } } ?: "",
                    ))
                }
            }
        }

    /** 寫入口訣帳戶一個檢查點的結果：現金、部位、交易、總值快照、待買清單（費稅皆為 0）。
     *  交易寫入為 INSERT OR IGNORE（唯一索引背書，重跑不重複寫）；快照帶
     *  現行 era，`stale` 為 true 時表示估值沿用了非當日報價。 */
    fun saveMantraCheckpoint(
        state: MantraAccount.MantraAccountState,
        trades: List<MantraAccount.MantraTrade>,
        date: LocalDate,
        checkpoint: SimAccounts.SimCheckpoint,
        prices: Map<String, Double>,
        stale: Boolean = false,
    ) = transaction { db ->
        val era = eraOf(db, MantraAccount.KEY)
        db.execSQL("UPDATE sim_accounts SET cash=?,last_day=?,last_checkpoint=? WHERE key=?",
            arrayOf(state.cash, date.toString(), checkpoint.name, MantraAccount.KEY))
        db.delete("sim_positions", "account_key=?", arrayOf(MantraAccount.KEY))
        for (pos in state.positions.values) {
            db.execSQL("INSERT OR REPLACE INTO sim_positions VALUES (?,?,?,?,?)",
                arrayOf(MantraAccount.KEY, pos.code, pos.shares, pos.avgCost, era))
        }
        for (trade in trades) {
            db.execSQL(
                """INSERT OR IGNORE INTO sim_trades(day,checkpoint,account_key,code,side,shares,price,
                    commission,tax,cash_after,realized_pnl,signal,era) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                arrayOf(trade.date.toString(), trade.checkpoint.name, MantraAccount.KEY,
                    trade.code, trade.side.name, trade.shares, trade.price, 0.0, 0.0,
                    trade.cashAfter, trade.realizedPnl, trade.signal, era),
            )
        }
        db.execSQL("INSERT OR REPLACE INTO sim_snapshots VALUES (?,?,?,?,?)",
            arrayOf(MantraAccount.KEY, date.toString(), state.totalValue(prices), era,
                if (stale) 1 else 0))
        db.execSQL("INSERT OR REPLACE INTO mantra_state VALUES (?,?,?,?)",
            arrayOf(MantraAccount.KEY, MantraAccount.encodePendingBuy(state),
                state.pendingBuyDates.values.minOrNull()?.toString(),
                MantraAccount.encodePendingBuyDates(state)))
    }

    /** 最近一次執行的檢查點（日期、時段、該檢查點的交易筆數）；尚未執行回傳 null。 */
    fun simLastCheckpoint(): Triple<LocalDate, SimAccounts.SimCheckpoint, Int>? {
        val db = readableDatabase
        val found = db.rawQuery(
            "SELECT last_day,last_checkpoint FROM sim_accounts WHERE last_day IS NOT NULL ORDER BY last_day DESC LIMIT 1",
            null,
        ).use {
            if (!it.moveToFirst()) null
            else LocalDate.parse(it.getString(0)) to SimAccounts.SimCheckpoint.valueOf(it.getString(1))
        } ?: return null
        val (day, checkpoint) = found
        val count = db.rawQuery(
            "SELECT COUNT(*) FROM sim_trades WHERE day=? AND checkpoint=?",
            arrayOf(day.toString(), checkpoint.name),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        return Triple(day, checkpoint, count)
    }

    /** 七本帳戶的參數組合：未存過的帳戶用預設值；儲存值經 SimParams.withValues 夾取。 */
    fun simParams(): SimAccounts.SimParams = readSimParams(readableDatabase)

    private fun readSimParams(db: SQLiteDatabase): SimAccounts.SimParams {
        var params = SimAccounts.SimParams.defaults()
        db.rawQuery("SELECT account_key,params FROM sim_account_params", null).use { cursor ->
            while (cursor.moveToNext()) {
                val key = SimAccounts.SimAccountKey.entries.firstOrNull { it.key == cursor.getString(0) }
                    ?: continue
                params = params.withValues(key, jsonToParamValues(cursor.getString(1)))
            }
        }
        return params
    }

    private fun jsonToParamValues(json: String): Map<String, Double> {
        val obj = JSONObject(json)
        return buildMap {
            val keys = obj.keys()
            while (keys.hasNext()) {
                val name = keys.next()
                obj.optDouble(name).takeIf { it.isFinite() }?.let { put(name, it) }
            }
        }
    }

    /**
     * 儲存一本帳戶的參數（先經 SimParams 夾取成合法值），並寫入變更紀錄。
     * 回傳夾取後的值。參數異動只影響之後的檢查點，已執行的交易不重算。
     */
    fun saveSimParams(key: SimAccounts.SimAccountKey, values: Map<String, Double>): Map<String, Double> =
        transaction { db ->
            val saved = readSimParams(db).withValues(key, values).valuesFor(key)
            val json = JSONObject().apply { saved.forEach { (name, value) -> put(name, value) } }.toString()
            db.execSQL("INSERT OR REPLACE INTO sim_account_params VALUES (?,?)", arrayOf(key.key, json))
            db.execSQL(
                "INSERT INTO sim_account_param_log(account_key,changed_at,params) VALUES (?,?,?)",
                arrayOf(key.key, LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString(), json),
            )
            saved
        }

    // ------------------------------------------------------------------
    // 七法方法參數（method_params / method_param_log）與個股方法六
    // 每週預測紀錄（weekly_stock_predictions）
    // 新參數只影響之後的預測／試算／鎖定，已鎖定的成績紀錄不重算。
    // ------------------------------------------------------------------
    private fun createMethodParamTables(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE method_params (method TEXT PRIMARY KEY, params TEXT NOT NULL, updated_at TEXT NOT NULL)")
        db.execSQL("""CREATE TABLE method_param_log (id INTEGER PRIMARY KEY,
            method TEXT NOT NULL, source TEXT NOT NULL, changed_at TEXT NOT NULL,
            before_json TEXT NOT NULL, after_json TEXT NOT NULL, note TEXT NOT NULL DEFAULT '')""")
        db.execSQL("""CREATE TABLE weekly_stock_predictions (code TEXT NOT NULL,
            target_friday TEXT NOT NULL, window_days INTEGER NOT NULL, expected_pct REAL NOT NULL,
            call TEXT NOT NULL, recorded_at TEXT NOT NULL, actual_pct REAL, outcome TEXT,
            PRIMARY KEY(code,target_friday,window_days))""")
    }

    /** 七法目前的參數組合；未存過的方法用預設值，儲存值經 sanitize 夾取。 */
    fun methodParams(): Map<MethodParams.MethodKey, Map<String, Double>> {
        val out = MethodParams.allDefaults().toMutableMap()
        readableDatabase.rawQuery("SELECT method,params FROM method_params", null).use { cursor ->
            while (cursor.moveToNext()) {
                val method = MethodParams.MethodKey.entries.firstOrNull { it.name == cursor.getString(0) } ?: continue
                out[method] = MethodParams.sanitize(method, jsonToParamValues(cursor.getString(1)))
            }
        }
        return out
    }

    /** 儲存一法參數（先經 MethodParams.sanitize 夾取），並寫入含前後值的變更紀錄。回傳夾取後的值。 */
    fun saveMethodParams(
        method: MethodParams.MethodKey,
        values: Map<String, Double>,
        source: String = "手動調整",
        note: String = "",
    ): Map<String, Double> = transaction { db ->
        val before = db.rawQuery(
            "SELECT params FROM method_params WHERE method=?", arrayOf(method.name),
        ).use {
            if (it.moveToFirst()) MethodParams.sanitize(method, jsonToParamValues(it.getString(0)))
            else MethodParams.defaults(method)
        }
        val saved = MethodParams.sanitize(method, values)
        val json = JSONObject().apply { saved.forEach { (key, value) -> put(key, value) } }.toString()
        val beforeJson = JSONObject().apply { before.forEach { (key, value) -> put(key, value) } }.toString()
        val now = LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString()
        db.execSQL("INSERT OR REPLACE INTO method_params VALUES (?,?,?)", arrayOf(method.name, json, now))
        db.execSQL(
            "INSERT INTO method_param_log(method,source,changed_at,before_json,after_json,note) VALUES (?,?,?,?,?,?)",
            arrayOf(method.name, source, now, beforeJson, json, note),
        )
        saved
    }

    /** 一法的最近參數調整紀錄（依時間倒序；前後值皆為夾取後的完整組合）。 */
    fun methodParamLog(method: MethodParams.MethodKey, limit: Int = 10): List<MethodParams.MethodParamLogEntry> =
        readableDatabase.rawQuery(
            """SELECT id,source,changed_at,before_json,after_json,note FROM method_param_log
                WHERE method=? ORDER BY id DESC LIMIT ?""",
            arrayOf(method.name, limit.toString()),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(MethodParams.MethodParamLogEntry(
                    cursor.getLong(0), method, cursor.getString(1), cursor.getString(2),
                    jsonToParamValues(cursor.getString(3)), jsonToParamValues(cursor.getString(4)),
                    cursor.getString(5),
                ))
            }
        }

    /** 待確認的自動優化提案（一法至多一筆）。 */
    data class MethodParamProposal(
        val method: MethodParams.MethodKey,
        val params: Map<String, Double>,
        val note: String,
        val createdAt: String,
    )

    private fun createMethodParamProposalsTable(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE method_param_proposals (
            method TEXT PRIMARY KEY, params TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)""")
    }

    /** 寫入／覆寫一法的待確認提案（參數先經 sanitize 夾取）。 */
    fun saveMethodParamProposal(
        method: MethodParams.MethodKey,
        values: Map<String, Double>,
        note: String,
    ) = transaction { db ->
        val saved = MethodParams.sanitize(method, values)
        val json = JSONObject().apply { saved.forEach { (key, value) -> put(key, value) } }.toString()
        val now = LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString()
        db.execSQL(
            "INSERT OR REPLACE INTO method_param_proposals VALUES (?,?,?,?)",
            arrayOf(method.name, json, note, now),
        )
    }

    /** 全部待確認提案（依提出時間排序）。 */
    fun methodParamProposals(): List<MethodParamProposal> =
        readableDatabase.rawQuery(
            "SELECT method,params,note,created_at FROM method_param_proposals ORDER BY created_at", null,
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val method = MethodParams.MethodKey.entries.firstOrNull { it.name == cursor.getString(0) }
                        ?: continue
                    add(MethodParamProposal(
                        method,
                        MethodParams.sanitize(method, jsonToParamValues(cursor.getString(1))),
                        cursor.getString(2), cursor.getString(3),
                    ))
                }
            }
        }

    /** 刪除一法的待確認提案（核准或拒絕後呼叫）。回傳是否確實刪到一筆。 */
    fun clearMethodParamProposal(method: MethodParams.MethodKey): Boolean = transaction { db ->
        db.delete("method_param_proposals", "method=?", arrayOf(method.name)) > 0
    }

    /** 只寫參數變更紀錄行（不改 method_params 現行值；供「待確認提案」等未套用事件用）。 */
    fun logMethodParamChange(
        method: MethodParams.MethodKey,
        before: Map<String, Double>,
        after: Map<String, Double>,
        source: String,
        note: String,
    ) = transaction { db ->
        val beforeJson = JSONObject().apply { before.forEach { (key, value) -> put(key, value) } }.toString()
        val afterJson = JSONObject().apply { after.forEach { (key, value) -> put(key, value) } }.toString()
        val now = LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString()
        db.execSQL(
            "INSERT INTO method_param_log(method,source,changed_at,before_json,after_json,note) VALUES (?,?,?,?,?,?)",
            arrayOf(method.name, source, now, beforeJson, afterJson, note),
        )
    }

    /** 記錄本週的個股週預測（INSERT OR IGNORE：同一檔、同一目標週五、同一窗口只記一次）。回傳新記錄筆數。 */
    fun recordStockWeeklyPredictions(predictions: List<StockWeeklyScores.StockWeeklyPrediction>): Int =
        transaction { db ->
            var recorded = 0
            val now = LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString()
            for (prediction in predictions) {
                val rowId = db.insertWithOnConflict("weekly_stock_predictions", null, ContentValues().apply {
                    put("code", prediction.code)
                    put("target_friday", prediction.targetFriday.toString())
                    put("window_days", prediction.windowDays)
                    put("expected_pct", prediction.expectedPct)
                    put("call", prediction.call.name)
                    put("recorded_at", now)
                }, SQLiteDatabase.CONFLICT_IGNORE)
                if (rowId != -1L) recorded++
            }
            recorded
        }

    /** 驗收尚未驗收的已記錄預測：以目標週五收盤 vs 前一週五收盤的實際週漲跌判定。回傳本次驗收筆數。 */
    fun gradeStockWeeklyPredictions(barsByCode: Map<String, List<Bar>>, flatBand: Double): Int =
        transaction { db ->
            val pending = db.rawQuery(
                """SELECT code,target_friday,window_days,expected_pct FROM weekly_stock_predictions
                    WHERE actual_pct IS NULL""", null,
            ).use { cursor ->
                buildList {
                    while (cursor.moveToNext()) add(Triple(cursor.getString(0), LocalDate.parse(cursor.getString(1)),
                        cursor.getInt(2) to cursor.getDouble(3)))
                }
            }
            var graded = 0
            for ((code, targetFriday, windowAndExpected) in pending) {
                val (windowDays, expected) = windowAndExpected
                val bars = barsByCode[code] ?: continue
                val actual = StockWeeklyScores.actualForTarget(bars, targetFriday) ?: continue
                val outcome = StockWeeklyScores.gradePrediction(expected, actual, flatBand)
                db.execSQL(
                    """UPDATE weekly_stock_predictions SET actual_pct=?,outcome=?
                        WHERE code=? AND target_friday=? AND window_days=?""",
                    arrayOf(actual, outcome, code, targetFriday.toString(), windowDays),
                )
                graded++
            }
            graded
        }

    /** 已記錄的個股週預測（含已驗收與待驗收；code 為空時取全部，依目標週五倒序，最多 200 筆）。 */
    fun stockWeeklyOutcomes(code: String? = null): List<StockWeeklyScores.StockWeeklyOutcome> =
        readableDatabase.rawQuery(
            """SELECT code,target_friday,window_days,expected_pct,call,actual_pct,outcome
                FROM weekly_stock_predictions """ +
                (if (code == null) "" else "WHERE code=? ") +
                "ORDER BY target_friday DESC LIMIT 200",
            if (code == null) null else arrayOf(code),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(StockWeeklyScores.StockWeeklyOutcome(
                    cursor.getString(0), LocalDate.parse(cursor.getString(1)), cursor.getInt(2),
                    cursor.getDouble(3), MarketCall.valueOf(cursor.getString(4)),
                    if (cursor.isNull(5)) null else cursor.getDouble(5), cursor.getString(6),
                ))
            }
        }

    /**
     * 寫入一個檢查點的全部結果（單一交易）：帳戶現金與部位、交易紀錄、
     * 當日總值快照，並標記七本帳戶最後執行的檢查點（供重複執行檢查用）。
     * 交易寫入為 INSERT OR IGNORE（唯一索引背書，檢查點重跑／DCA 重跑
     * 不會寫出第二筆）；快照帶現行 era，`staleByAccount` 標 true 的帳戶
     * 快照估值沿用了非當日報價，標 stale＝1。
     */
    fun saveSimCheckpoint(
        result: SimAccounts.SimCheckpointResult,
        prices: Map<String, Double>,
        staleByAccount: Map<String, Boolean> = emptyMap(),
    ) =
        transaction { db ->
            for (account in result.results) {
                val state = account.state
                val era = eraOf(db, state.key.key)
                db.execSQL("UPDATE sim_accounts SET cash=?,last_day=?,last_checkpoint=? WHERE key=?",
                    arrayOf(state.cash, result.date.toString(), result.checkpoint.name, state.key.key))
                db.delete("sim_positions", "account_key=?", arrayOf(state.key.key))
                for (pos in state.positions.values) {
                    db.execSQL("INSERT OR REPLACE INTO sim_positions VALUES (?,?,?,?,?)",
                        arrayOf(state.key.key, pos.code, pos.shares, pos.avgCost, era))
                }
                for (trade in account.trades) {
                    db.execSQL(
                        """INSERT OR IGNORE INTO sim_trades(day,checkpoint,account_key,code,side,shares,price,
                            commission,tax,cash_after,realized_pnl,signal,era) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        arrayOf(trade.date.toString(), trade.checkpoint.name, trade.accountKey.key,
                            trade.code, trade.side.name, trade.shares, trade.price, trade.commission,
                            trade.tax, trade.cashAfter, trade.realizedPnl, trade.signal, era),
                    )
                }
                db.execSQL("INSERT OR REPLACE INTO sim_snapshots VALUES (?,?,?,?,?)",
                    arrayOf(state.key.key, result.date.toString(), state.totalValue(prices), era,
                        if (staleByAccount[state.key.key] == true) 1 else 0))
            }
        }

    /** 某帳戶某月是否已有某代號某方向的交易（DCA 防重買的 SQL 層檢查，
     *  取代全量拉回記憶體再過濾；month 為 YearMonth，查 day >= 當月 1 日）。 */
    fun hasSimTradeThisMonth(
        accountKey: String,
        code: String,
        side: SimAccounts.SimSide,
        month: YearMonth,
    ): Boolean = readableDatabase.rawQuery(
        "SELECT 1 FROM sim_trades WHERE account_key=? AND code=? AND side=? AND day>=? LIMIT 1",
        arrayOf(accountKey, code, side.name, month.atDay(1).toString()),
    ).use { it.moveToFirst() }

    /** 一本帳戶某 era 的每日總值快照（日期、總值、是否沿用舊價）；預設現行 era。 */
    fun simSnapshotsForEra(
        key: String,
        era: Int? = null,
    ): List<Triple<LocalDate, Double, Boolean>> =
        readableDatabase.rawQuery(
            "SELECT day,total_value,stale FROM sim_snapshots WHERE account_key=? AND era=? ORDER BY day",
            arrayOf(key, (era ?: simEra(key)).toString()),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(Triple(
                    LocalDate.parse(cursor.getString(0)), cursor.getDouble(1),
                    cursor.getInt(2) != 0,
                ))
            }
        }

    internal fun <T> transaction(block: (SQLiteDatabase) -> T): T {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val result = block(db)
            db.setTransactionSuccessful()
            return result
        } finally {
            db.endTransaction()
        }
    }

    companion object {
        @Volatile private var instance: MarketStore? = null
        fun get(context: Context): MarketStore = instance ?: synchronized(this) {
            instance ?: MarketStore(context.applicationContext).also { instance = it }
        }
    }
}
