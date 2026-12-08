package app.globalmarketlab.mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth

class MarketStore(context: Context) : SQLiteOpenHelper(context, "market-lab.db", null, 1) {
    private val tables = mapOf(
        "index_bars" to 3, "quotes" to 4, "holdings" to 4, "backtests" to 2, "paper" to 5,
    )

    @Suppress("DEPRECATION")
    fun snapshot(paperSince: String?): JSONObject {
        val result = JSONObject()
        transaction { db ->
            for ((table, _) in tables) {
                val rows = JSONArray()
                db.rawQuery("SELECT * FROM $table", null).use { cursor ->
                    while (cursor.moveToNext()) {
                        val row = JSONArray()
                        repeat(cursor.columnCount) { column ->
                            row.put(when (cursor.getType(column)) {
                                android.database.Cursor.FIELD_TYPE_NULL -> JSONObject.NULL
                                android.database.Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(column)
                                android.database.Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(column)
                                else -> cursor.getString(column)
                            })
                        }
                        rows.put(row)
                    }
                }
                result.put(table, rows)
            }
        }
        return JSONObject().put("version", 1).put("tables", result).put("paperSince", paperSince ?: JSONObject.NULL)
    }

    fun restore(snapshot: JSONObject) {
        require(snapshot.getInt("version") == 1)
        val incoming = snapshot.getJSONObject("tables")
        if (!snapshot.isNull("paperSince")) LocalDate.parse(snapshot.getString("paperSince"))
        transaction { db ->
            for ((table, columns) in tables) {
                val rows = incoming.getJSONArray(table)
                db.delete(table, null, null)
                val placeholders = List(columns) { "?" }.joinToString(",")
                for (index in 0 until rows.length()) {
                    val row = rows.getJSONArray(index)
                    require(row.length() == columns)
                    db.execSQL("INSERT INTO $table VALUES ($placeholders)", Array<Any?>(columns) { column ->
                        val value = row.get(column)
                        require(value === JSONObject.NULL || value is String || value is Number)
                        if (value === JSONObject.NULL) null else value
                    })
                }
            }
            bars()
            paper()
            backtests()
        }
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE index_bars (day TEXT PRIMARY KEY, open REAL NOT NULL, close REAL NOT NULL)")
        db.execSQL("CREATE TABLE quotes (code TEXT PRIMARY KEY, name TEXT NOT NULL, day TEXT NOT NULL, close REAL NOT NULL)")
        db.execSQL("CREATE TABLE holdings (code TEXT PRIMARY KEY, name TEXT NOT NULL, shares INTEGER NOT NULL, cost REAL NOT NULL)")
        db.execSQL("CREATE TABLE backtests (id INTEGER PRIMARY KEY, result TEXT NOT NULL)")
        db.execSQL("CREATE TABLE paper (day TEXT PRIMARY KEY, cash REAL NOT NULL, units REAL NOT NULL, side TEXT, execution_price REAL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun putBars(bars: List<Bar>) = transaction { db ->
        bars.forEach { bar ->
            db.insertWithOnConflict("index_bars", null, ContentValues().apply {
                put("day", bar.date.toString()); put("open", bar.open); put("close", bar.close)
            }, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    fun bars(): List<Bar> = readableDatabase.rawQuery(
        "SELECT day, open, close FROM index_bars ORDER BY day", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Bar(LocalDate.parse(cursor.getString(0)), cursor.getDouble(1), cursor.getDouble(2)))
        }
    }

    fun hasBars(month: YearMonth): Boolean = readableDatabase.rawQuery(
        "SELECT 1 FROM index_bars WHERE day>=? AND day<? LIMIT 1",
        arrayOf(month.atDay(1).toString(), month.plusMonths(1).atDay(1).toString()),
    ).use { it.moveToFirst() }

    fun putQuotes(quotes: List<Quote>) = transaction { db ->
        quotes.forEach { quote ->
            db.execSQL(
                """INSERT OR REPLACE INTO quotes(code,name,day,close)
                    SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM quotes WHERE code=? AND day>?)""",
                arrayOf(quote.code, quote.name, quote.date.toString(), quote.close, quote.code, quote.date.toString()),
            )
        }
    }

    fun quote(code: String): Quote? = readableDatabase.rawQuery(
        "SELECT name,day,close FROM quotes WHERE code=?", arrayOf(code),
    ).use { if (it.moveToFirst()) Quote(code, it.getString(0), LocalDate.parse(it.getString(1)), it.getDouble(2)) else null }

    fun putHolding(holding: Holding) {
        writableDatabase.insertWithOnConflict("holdings", null, ContentValues().apply {
            put("code", holding.code); put("name", holding.name); put("shares", holding.shares); put("cost", holding.averageCost)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun deleteHolding(code: String) {
        writableDatabase.delete("holdings", "code=?", arrayOf(code))
    }

    fun holdings(): List<Holding> = readableDatabase.rawQuery(
        "SELECT code,name,shares,cost FROM holdings ORDER BY code", null,
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) add(Holding(cursor.getString(0), cursor.getString(1), cursor.getLong(2), cursor.getDouble(3)))
        }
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

    fun advancePaper(start: LocalDate, data: List<Bar>) = transaction { db ->
        var previous = paper().lastOrNull()?.first ?: PaperState(start, 1_000_000.0, 0.0, null)
        val signals = MarketEngine.signals(data)
        for ((index, bar) in data.withIndex()) {
            if (bar.date <= previous.date || index < MarketEngine.SLOW + 1) continue
            previous = MarketEngine.applySignal(previous, bar, signals[index])
            db.insertOrThrow("paper", null, ContentValues().apply {
                put("day", previous.date.toString()); put("cash", previous.cash); put("units", previous.units)
                put("side", previous.side)
                if (previous.side != null) put("execution_price", bar.open)
            })
        }
    }

    private fun transaction(block: (SQLiteDatabase) -> Unit) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            block(db)
            db.setTransactionSuccessful()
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
