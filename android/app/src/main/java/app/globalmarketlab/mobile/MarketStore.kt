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

class MarketStore(private val context: Context, name: String = "market-lab.db") :
    SQLiteOpenHelper(context, name, null, 10) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE index_bars (day TEXT PRIMARY KEY, open REAL NOT NULL, close REAL NOT NULL, high REAL, low REAL)")
        db.execSQL("""CREATE TABLE quotes (code TEXT PRIMARY KEY, name TEXT NOT NULL, day TEXT NOT NULL,
            close REAL NOT NULL, change REAL, market TEXT NOT NULL DEFAULT 'LISTED')""")
        createPersonalTables(db)
        createPaperSettings(db)
        createMarketTables(db)
        createReferenceTables(db)
        createOverviewTables(db)
        createForecastTable(db)
        createTradeTables(db)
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

    private fun createTradeTables(db: SQLiteDatabase) {
        db.execSQL("ALTER TABLE holdings ADD COLUMN buy_fee_cents INTEGER NOT NULL DEFAULT 0")
        db.execSQL("""CREATE TABLE stock_trades (
            id INTEGER PRIMARY KEY, account TEXT NOT NULL, code TEXT NOT NULL, side TEXT NOT NULL,
            day TEXT NOT NULL, shares INTEGER NOT NULL, price REAL NOT NULL, fee_cents INTEGER NOT NULL,
            realized_pnl REAL)""")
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
        if (oldVersion < 9) {
            db.execSQL("CREATE TABLE stock_bars (code TEXT NOT NULL, day TEXT NOT NULL, close REAL NOT NULL, PRIMARY KEY(code,day))")
        }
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

    internal fun forecasts(): List<ForecastLock> = readableDatabase.rawQuery(
        """SELECT method,target,stage,as_of,locked_at,probability,details,actual,grade FROM forecast_locks
            ORDER BY target DESC,locked_at DESC LIMIT 100""", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(ForecastLock(
                ForecastMethod.valueOf(cursor.getString(0)), LocalDate.parse(cursor.getString(1)),
                LockStage.valueOf(cursor.getString(2)), LocalDate.parse(cursor.getString(3)),
                LocalDateTime.parse(cursor.getString(4)), cursor.getDouble(5), cursor.getString(6),
                if (cursor.isNull(7)) null else cursor.getDouble(7), cursor.getString(8),
            ))
        }
    }

    internal fun gradeForecasts(bars: List<Bar>) = transaction { db ->
        val changes = bars.zipWithNext { a, b -> b.date.toString() to (b.close / a.close - 1) * 100 }.toMap()
        db.rawQuery("SELECT method,target,stage,probability FROM forecast_locks WHERE actual IS NULL", null)
            .use { cursor ->
                while (cursor.moveToNext()) {
                    val change = changes[cursor.getString(1)] ?: continue
                    db.execSQL("UPDATE forecast_locks SET actual=?,grade=? WHERE method=? AND target=? AND stage=?",
                        arrayOf<Any>(change, ForecastEngine.grade(cursor.getDouble(3), change),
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
                (account,code,side,day,shares,price,fee_cents,realized_pnl) VALUES (?,?,?,?,?,?,?,?)""",
                arrayOf(trade.account, trade.code, if (trade.buy) "buy" else "sell",
                    trade.day.toString(), trade.shares, trade.price, trade.feeCents, gain))
            gain
        }
    }

    internal fun recentStockTrades(): List<Pair<StockTrade, Double?>> = readableDatabase.rawQuery(
        "SELECT account,code,side,day,shares,price,fee_cents,realized_pnl FROM stock_trades ORDER BY day DESC,id DESC LIMIT 50", null,
    ).use { cursor -> buildList {
        while (cursor.moveToNext()) add(StockTrade(cursor.getString(0), cursor.getString(1), "",
            cursor.getString(2) == "buy", cursor.getLong(4), cursor.getDouble(5),
            LocalDate.parse(cursor.getString(3)), cursor.getLong(6)) to
            if (cursor.isNull(7)) null else cursor.getDouble(7))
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

    fun deleteDividend(row: JSONObject) {
        if (row.has("id")) writableDatabase.execSQL("UPDATE dividends SET pending=2 WHERE key=?", arrayOf(row.getLong("id").toString()))
        else writableDatabase.delete("dividends", "key=?", arrayOf(row.getString("key")))
    }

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
                    if (rows.getInt(1) == 1) dividends.put(row) else deleted.put(row.getLong("id"))
                }
            }
        }
        return JSONObject().put("holdings", holdings).put("dividends", dividends).put("deletedDividends", deleted)
    }

    fun applyPersonal(server: String, response: JSONObject) = transaction { db ->
        val holdings = response.getJSONArray("holdings")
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
            db.execSQL("INSERT INTO dividends VALUES (?,?,0)", arrayOf(row.getLong("id").toString(), row.toString()))
        }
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
        require(error == null) { error }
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
