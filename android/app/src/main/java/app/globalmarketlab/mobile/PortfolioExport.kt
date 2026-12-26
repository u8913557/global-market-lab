package app.globalmarketlab.mobile

import java.io.OutputStream

internal fun MarketStore.exportPortfolio(xml: Boolean, output: OutputStream) {
    val rows = transaction {
        buildList<List<Any>> {
            add(listOf("類型","日期","帳戶","代號","股數","單價或含費均價","手續費","股息投入","實收股息","入帳狀態"))
            holdings().forEach { add(listOf("持股","",it.account,it.code,it.shares,it.totalCost/it.shares)) }
            allStockTrades().forEach {
                add(listOf(if (it.buy) "買進" else "賣出", it.day.toString(), it.account, it.code,
                    it.shares,it.price,it.feeCents/100.0,it.dividendCents/100.0))
            }
            dividends().forEach {
                add(listOf("股息",it.optString("payDate"),it.optString("account"),it.optString("symbol"),
                    it.optDouble("units",0.0),it.optDouble("perUnit",0.0),it.optDouble("fee",0.0),"",
                    it.optDouble("netAmount",0.0),if(settled(listOf(it)).isEmpty()) "待入帳" else "已入帳"))
            }
        }
    }
    val writer = output.bufferedWriter()
    if (xml) writer.write("""<?xml version="1.0" encoding="UTF-8"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="資產"><Table>""")
    else writer.write("\uFEFF")
    for (row in rows) {
        if (xml) writer.write("<Row>")
        writer.write(row.joinToString(if (xml) "" else ",") { cell ->
            val s = cell.toString().filter { it >= ' ' }
            if (xml) {
                val type = if (cell is Number) "Number" else "String"
                val safe = s.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;")
                """<Cell><Data ss:Type="$type">$safe</Data></Cell>"""
            } else {
                val safe = if (cell is String && s.trimStart().firstOrNull() in listOf('=', '+', '-', '@')) "'$s" else s
                "\"" + safe.replace("\"","\"\"") + "\""
            }
        })
        if (xml) writer.write("</Row>")
        writer.write("\r\n")
    }
    if (xml) writer.write("</Table></Worksheet></Workbook>")
    writer.flush()
}
