package app.globalmarketlab.mobile

import android.database.Cursor
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URI
import java.time.Instant
import java.time.LocalDate

internal class LocalBackup(private val store: MarketStore) {
    internal data class Prepared(val tables: Map<String, List<Array<Any?>>>, val unavailable: Set<String>)

    fun create(): ByteArray = store.transaction { db ->
        val tables = JSONObject()
        for (table in schema) {
            val rows = JSONArray()
            db.rawQuery("SELECT ${table.columns} FROM ${table.name}", null).use { cursor ->
                while (cursor.moveToNext()) {
                    val row = JSONArray()
                    for (index in table.types.indices) {
                        row.put(when (cursor.getType(index)) {
                            Cursor.FIELD_TYPE_NULL -> JSONObject.NULL
                            Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(index)
                            Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(index)
                            Cursor.FIELD_TYPE_STRING -> cursor.getString(index)
                            else -> error("資料庫含有不支援備份的資料類型。")
                        })
                    }
                    rows.put(row)
                }
            }
            tables.put(table.name, rows)
        }
        JSONObject().put("format", FORMAT).put("version", 9)
            .put("createdAt", Instant.now().toString()).put("tables", tables)
            .toString().toByteArray(Charsets.UTF_8).also {
                require(it.size <= MAX_BYTES) { "目前資料超過 16 MB 備份上限。" }
            }
    }

    fun read(input: InputStream): Prepared {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            require(output.size() + read <= MAX_BYTES) { "備份檔超過 16 MB。" }
            output.write(buffer, 0, read)
        }
        val data = JSONObject(output.toString(Charsets.UTF_8.name()))
        val version = data.getInt("version")
        require(data.getString("format") == FORMAT && version in 1..9) { "不支援這份備份的格式。" }
        Instant.parse(data.getString("createdAt"))
        val tables = data.getJSONObject("tables")
        val unavailable = buildSet {
            if (version == 1) addAll(listOf("watchlist", "market_turnover"))
            if (version < 3) addAll(listOf("sector_closes", "calendar_events"))
            if (version < 4) addAll(listOf("index_reference", "public_announcements"))
            if (version < 5) add("forecast_locks")
            if (version < 6) add("stock_trades")
            if (version < 8) addAll(simTables)
            if (version < 7) addAll(legacyPaperTables)
        }
        require(tables.length() == schema.size - unavailable.size) { "備份缺少資料表或包含不支援的資料。" }
        val legacyMantra = mutableSetOf(MantraAccount.KEY)
        if (version == 8) {
            val archives = tables.getJSONArray("sim_archives")
            for (i in 0 until archives.length()) {
                val archive = archives.getJSONArray(i)
                if (archive.getString(1) == MantraAccount.KEY) legacyMantra.add("archive:" + archive.getLong(0))
            }
        }
        return Prepared(schema.associate { table ->
            val rows = if (table.name in unavailable) JSONArray() else tables.getJSONArray(table.name)
            if (table.name == "sync_settings" || table.name == "paper_settings") require(rows.length() <= 1)
            table.name to List(rows.length()) { index ->
                val row = rows.getJSONArray(index)
                if (table.name == "quotes") {
                    if (version == 1 && row.length() == 4) row.put(JSONObject.NULL)
                    if (version < 3 && row.length() == 5) row.put(StockMarket.LISTED.name)
                }
                if (version < 4 && table.name == "index_bars" && row.length() == 3) {
                    row.put(JSONObject.NULL).put(JSONObject.NULL)
                }
                if (version < 6 && table.name == "holdings" && row.length() == 7) row.put(0)
                if (version < 9 && table.name == "stock_trades" && row.length() == 9) row.put(0)
                if (version == 8) when (table.name) {
                    "sim_accounts", "sim_positions" -> row.put(if (row.getString(0) in legacyMantra) 2 else 1)
                    "sim_trades" -> row.put(if (row.getString(3) in legacyMantra) 2 else 1)
                    "sim_snapshots" -> row.put(if (row.getString(0) in legacyMantra) 2 else 1).put(0)
                    "sim_archives" -> row.put(if (row.getString(1) in legacyMantra) 2 else 1)
                    "mantra_state" -> row.put(JSONObject.NULL)
                }
                require(row.length() == table.types.length)
                Array(table.types.length) { column -> checked(row.get(column), table.types[column]) }
                    .also { checkPayload(table.name, it) }
            }
        }, unavailable)
    }

    fun restore(backup: Prepared) = synchronized(SimCheckpointRunner) {
        synchronized(MarketSync) {
            store.transaction { db ->
                store.prepareSimRestore(db)
                for (table in schema) {
                    if (table.name in backup.unavailable && (table.name in simTables || table.name in legacyPaperTables)) continue
                    db.delete(table.name, null, null)
                    val placeholders = List(table.types.length) { "?" }.joinToString(",")
                    val sql = "INSERT INTO ${table.name} (${table.columns}) VALUES ($placeholders)"
                    for (row in backup.tables.getValue(table.name)) db.execSQL(sql, row)
                }
                store.protectSimHistory(db)
                store.checkIncome()
            }
        }
    }

    private fun checked(value: Any, type: Char): Any? {
        if (value === JSONObject.NULL && type.isLowerCase()) return null
        return when (type.uppercaseChar()) {
            'N' -> (value as Number).toDouble().also { require(it.isFinite()) }
            'I' -> when (value) {
                is Int -> value.toLong()
                is Long -> value
                else -> error("備份中的整數欄位格式不正確。")
            }
            'D' -> (value as String).also { LocalDate.parse(it) }
            'S' -> value as String
            else -> error("找不到備份欄位格式。")
        }
    }

    private fun checkPayload(table: String, row: Array<Any?>) {
        when (table) {
            "index_bars" -> require(row[1] as Double > 0 && row[2] as Double > 0)
            "quotes" -> require(row[3] as Double > 0 && row[5] in StockMarket.entries.map { it.name })
            "holdings" -> {
                require(row[0] in setOf("帳號一", "帳號二"))
                require(row[3] as Long >= 0 && row[4] as Double >= 0 && row[6] in listOf(0L, 1L))
                require(row[5] == null || (row[5] as String).matches(Regex("[0-9a-f]{64}")))
                require(row[7] as Long in 0L..100_000_000_000_000L)
            }
            "stock_trades" -> {
                require(row[1] in setOf("帳號一", "帳號二") && row[3] in setOf("buy", "sell"))
                require((row[2] as String).matches(Regex("[0-9][0-9A-Z]{3,9}")))
                require(row[5] as Long > 0 && row[6] as Double > 0 && row[7] as Long >= 0)
                val funded = row[9] as Long
                require(funded >= 0 && (funded == 0L || (row[3] == "buy" && funded <= Math.round((row[5] as Long) * (row[6] as Double) * 100) + (row[7] as Long))))
            }
            "dividends" -> {
                val record = JSONObject(row[1] as String)
                for (key in listOf("symbol", "name", "account")) record.getString(key)
                LocalDate.parse(record.getString("exDate"))
                LocalDate.parse(record.getString("payDate"))
                for (key in listOf("units", "perUnit", "grossAmount", "netAmount")) {
                    require(record.getDouble(key).isFinite())
                }
                when (row[2]) {
                    0L, 2L -> require(record.getLong("id") > 0 && row[0] == record.getLong("id").toString())
                    1L -> require(row[0] == record.getString("key"))
                    else -> error("備份中的股息同步狀態無效。")
                }
            }
            "backtests" -> {
                val result = JSONObject(row[1] as String)
                result.getString("strategy")
                LocalDate.parse(result.getString("from"))
                LocalDate.parse(result.getString("to"))
                for (key in listOf("ending", "return", "drawdown", "benchmark")) {
                    require(result.getDouble(key).isFinite())
                }
                result.getInt("orders")
                val equity = result.getJSONArray("equity")
                for (i in 0 until equity.length()) require(equity.getDouble(i).isFinite())
            }
            "sync_settings" -> {
                val endpoint = URI(row[0] as String)
                require(endpoint.scheme == "https" && endpoint.host != null && endpoint.userInfo == null &&
                    endpoint.query == null && endpoint.fragment == null && endpoint.path.endsWith("/sync/personal"))
            }
            "paper" -> require(row[3] in listOf(null, "buy", "sell"))
            "paper_settings" -> require(row[0] == 1L)
            "market_turnover" -> require(row[1] as Double >= 0)
            "sector_closes" -> require(row[2] as Double > 0)
            "calendar_events" -> require(row[0] in StockMarket.entries.map { it.name })
            "index_reference" -> require(row[2] as Double > 0)
            "forecast_locks" -> {
                require(row[0] in ForecastMethod.entries.map { it.name } && row[2] in LockStage.entries.map { it.name })
                java.time.LocalDateTime.parse(row[4] as String)
                require((row[5] as Double) in 0.0..100.0)
            }
        }
    }

    private data class Table(val name: String, val columns: String, val types: String)

    private companion object {
        const val FORMAT = "global-market-lab-android-backup"
        const val MAX_BYTES = 16 * 1024 * 1024
        val simTables = setOf("sim_accounts", "sim_positions", "sim_trades", "sim_snapshots",
            "sim_account_params", "sim_account_param_log", "mantra_state", "sim_archives")
        val legacyPaperTables = setOf("etf_bars", "paper_runs", "paper_run_days")
        val schema = listOf(
            Table("index_bars", "day,open,close,high,low", "DNNnn"),
            Table("quotes", "code,name,day,close,change,market", "SSDNnS"),
            Table("holdings", "account,code,name,shares,cost,revision,dirty,buy_fee_cents", "SSSINsII"),
            Table("stock_trades", "id,account,code,side,day,shares,price,fee_cents,realized_pnl,dividend_cents", "ISSSDINInI"),
            Table("dividends", "key,data,pending", "SSI"),
            Table("backtests", "id,result", "IS"),
            Table("paper", "day,cash,units,side,execution_price", "DNNsn"),
            Table("sync_settings", "server", "S"),
            Table("paper_settings", "id,start_day", "ID"),
            Table("watchlist", "code,name", "SS"),
            Table("market_turnover", "day,value", "DN"),
            Table("sector_closes", "name,day,close,change_pct", "SDNN"),
            Table("calendar_events", "market,day,code,name,kind,cash", "SDSSSn"),
            Table("index_reference", "id,day,close,change_pct", "SDNN"),
            Table("public_announcements", "code,day,time,subject", "SDSS"),
            Table("forecast_locks", "method,target,stage,as_of,locked_at,probability,details,actual,grade", "SDSDSNSns"),
            Table("sim_accounts", "key,cash,start_day,last_day,last_checkpoint,era", "SNDdsI"),
            Table("sim_positions", "account_key,code,shares,avg_cost,era", "SSINI"),
            Table("sim_trades", "id,day,checkpoint,account_key,code,side,shares,price,commission,tax,cash_after,realized_pnl,signal,era", "IDSSSSINNNNnSI"),
            Table("sim_snapshots", "account_key,day,total_value,era,stale", "SDNII"),
            Table("sim_account_params", "account_key,params", "SS"),
            Table("sim_account_param_log", "id,account_key,changed_at,params", "ISSS"),
            Table("mantra_state", "key,pending_buy,pending_buy_date,pending_buy_dates", "SSds"),
            Table("sim_archives", "id,account_key,start_day,end_day,cash,era", "ISDDNI"),
            Table("etf_bars", "day,open,close", "DNN"),
            Table("paper_runs", "id,strategy,start_day,archived_day", "ISDd"),
            Table("paper_run_days", "run_id,day,cash,units,side,execution_price", "IDNNsn"),
        )
    }
}
