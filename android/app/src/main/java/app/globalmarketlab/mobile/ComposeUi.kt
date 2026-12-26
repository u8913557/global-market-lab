package app.globalmarketlab.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import android.graphics.Paint
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 共用 Compose 元件（對照舊版手刻 View 的 card／label／control／metric／
 * heading／field／chooser／toggle／stockRow 等輔助函式）。
 * 各頁 Compose 檔一律用這裡的元件，不要各自手刻樣式。
 */

/** 內容卡片（舊版 card() 的等價物）。 */
@Composable
fun AppCard(
    title: String,
    modifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(16.dp, 13.dp, 16.dp, 13.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    title,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f).padding(0.dp, 0.dp, 0.dp, 8.dp),
                )
                actions()
            }
            content()
        }
    }
}

/** 大標題＋副標（舊版 heading() 的等價物）。 */
@Composable
fun SectionTitle(title: String, subtitle: String? = null, modifier: Modifier = Modifier) {
    Column(modifier.padding(0.dp, 3.dp, 0.dp, 10.dp)) {
        Text(title, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
        if (subtitle != null) {
            Text(subtitle, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 主要按鈕（金色填滿，舊版 control(selected = true) 的等價物）。 */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(48.dp),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
        ),
    ) {
        Text(text, fontSize = 14.sp)
    }
}

/** 次要按鈕（舊版 control(selected = false) 的等價物）。 */
@Composable
fun OutlineButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(48.dp),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
    ) {
        Text(text, fontSize = 14.sp)
    }
}

/** 文字按鈕。 */
@Composable
fun TextBtn(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    TextButton(onClick = onClick, enabled = enabled, modifier = modifier) {
        Text(text, fontSize = 14.sp)
    }
}

/** 單行輸入框（舊版 field() 的等價物）。 */
@Composable
fun AppTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    keyboardType: KeyboardType = KeyboardType.Text,
    singleLine: Boolean = true,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        modifier = modifier.fillMaxWidth(),
        singleLine = singleLine,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
    )
}

/** 下拉選單（舊版 chooser()／Spinner 的等價物）。 */
@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun AppDropdown(
    label: String,
    options: List<String>,
    selectedIndex: Int,
    onSelected: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = modifier,
    ) {
        OutlinedTextField(
            value = options.getOrNull(selectedIndex) ?: "",
            onValueChange = {},
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable).fillMaxWidth(),
            singleLine = true,
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            options.forEachIndexed { index, option ->
                DropdownMenuItem(
                    text = { Text(option) },
                    onClick = {
                        expanded = false
                        onSelected(index)
                    },
                )
            }
        }
    }
}

/** 左右一行的鍵值列。 */
@Composable
fun KvRow(
    name: String,
    value: String,
    valueColor: Color = MaterialTheme.colorScheme.onSurface,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(name, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, fontSize = 14.sp, color = valueColor, fontWeight = FontWeight.Bold)
    }
}

/** 指標卡（舊版 metric() 的等價物）。 */
@Composable
fun MetricCard(
    title: String,
    value: String?,
    detail: String?,
    color: Color = MaterialTheme.colorScheme.onSurface,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier,
        shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(10.dp)) {
            Text(title, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                value ?: "—",
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                color = color,
                maxLines = 1,
            )
            if (detail != null) {
                Text(detail, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** 兩欄指標列（舊版 metricRow() 的等價物）。 */
@Composable
fun MetricRow(
    left: @Composable () -> Unit,
    right: @Composable () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        androidx.compose.foundation.layout.Box(Modifier.weight(1f)) { left() }
        androidx.compose.foundation.layout.Box(Modifier.weight(1f)) { right() }
    }
}

/** 漲跌著色文字（舊版依 trendColor 著色的 label）。 */
@Composable
fun UpDownText(text: String, value: Double?, fontSizeSp: Int = 14, bold: Boolean = false) {
    Text(
        text,
        fontSize = fontSizeSp.sp,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
        color = trendColor(value),
    )
}

/** 無資料／待更新提示。 */
@Composable
fun EmptyHint(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        fontSize = 15.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier,
    )
}

/** 二選一切換（舊版 toggle() 的等價物）。 */
@Composable
fun SegmentedToggle(
    first: String,
    second: String,
    isFirst: Boolean,
    modifier: Modifier = Modifier,
    onSelect: (Boolean) -> Unit,
) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (isFirst) {
            PrimaryButton(first, onClick = { onSelect(true) }, modifier = Modifier.weight(1f))
            OutlineButton(second, onClick = { onSelect(false) }, modifier = Modifier.weight(1f))
        } else {
            OutlineButton(first, onClick = { onSelect(true) }, modifier = Modifier.weight(1f))
            PrimaryButton(second, onClick = { onSelect(false) }, modifier = Modifier.weight(1f))
        }
    }
}

/**
 * 分類按鈕列（2026-12-12 各頁分組切換共用，對照 Space 各頁的
 * groupbar：選中為填滿按鈕、未選為外框按鈕，手機橫向捲動）。
 * 放在頁首下方固定不捲動，下方內容依所選分組切換；切換時呼叫端
 * 捲回內容頂部（共用 activity.appState.scrollToTop() 或
 * LazyColumn 的 scrollToItem(0)）。
 */
@Composable
fun GroupBar(
    labels: List<String>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(0.dp, 2.dp, 0.dp, 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        labels.forEachIndexed { index, label ->
            if (index == selected) {
                Button(
                    onClick = { if (index != selected) onSelect(index) },
                    modifier = Modifier.height(40.dp),
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    ),
                ) { Text(label, fontSize = 14.sp) }
            } else {
                OutlinedButton(
                    onClick = { if (index != selected) onSelect(index) },
                    modifier = Modifier.height(40.dp),
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
                ) { Text(label, fontSize = 14.sp) }
            }
        }
    }
}

/** 折線圖的一條序列。 */
data class ChartSeries(val label: String, val values: List<Double>, val color: Color)

/**
 * 多序列折線圖（舊版 FocusEnhance.CloseLineView 的等價物）。
 * 只有收盤價一條時傳一條序列即可；MA 等疊加序列照樣傳入。
 * 座標軸（a48）：右側 4 檔價格刻度＋橫格線、左／底軸線；x 軸首末標籤
 * 由呼叫端傳入（首／末點日期），不傳則只畫格線與價格刻度。
 * 底部留白（a52，對照 Space 低標籤修復）：有 x 軸標籤時 40dp——
 * 最低價刻度標籤基線約在圖高 −48dp 處，日期標籤基線在圖高 −4dp，
 * 兩者相距約 40dp，不再像 16dp 留白時那樣擠在一起
 * （Space 版：圖高 190→206、padB 24→40，低標籤基線 179、日期 200，間距 21px；
 *  Android 以 dp 計，繪圖區高度隨圖高而定，不硬套 px 數）。
 * 零線模式（a55，未實現損益）：值域必含 0，畫出零線，曲線在跨零處
 * 分段著色（零上 [aboveColor]、零下 [belowColor]，面積淡填到零線），
 * 與 Space 的 pnlSegs 相同做法。
 */
@Composable
fun TrendChart(
    series: List<ChartSeries>,
    modifier: Modifier = Modifier,
    heightDp: Int = 180,
    xStartLabel: String? = null,
    xEndLabel: String? = null,
    /**
     * 月份標示（a53，對照 Space monthStarts）：每月首個紀錄點的
     * 序號 → 「N月」標籤。序號以第一條序列的位置計（各序列等長時
     * 與 Space 的 points 序號一致）。非空時底部留白加大到 56dp，
     * 日期列上移、月份列畫在日期列下方，非首月另畫垂直分隔虛線。
     */
    monthLabels: List<Pair<Int, String>> = emptyList(),
    /** 零線模式（a55）：值域含 0、畫零線、跨零分段著色。 */
    zeroLine: Boolean = false,
    /** 零線模式下零上／零下的曲線顏色；不傳則用序列本身的顏色。 */
    aboveColor: Color? = null,
    belowColor: Color? = null,
) {
    val all = series.flatMap { it.values }
    if (all.size < 2) {
        EmptyHint("資料不足")
        return
    }
    val rawLo = all.min()
    val rawHi = all.max()
    val lo = if (zeroLine) minOf(rawLo, 0.0) else rawLo
    val hi = if (zeroLine) maxOf(rawHi, 0.0) else rawHi
    val span = (hi - lo).takeIf { it > 0 } ?: 1.0
    // 極值內縮 5%（舊版 CloseLineView 同款做法），最高／最低點不貼邊。
    val padLo = lo - span * 0.05
    val padHi = hi + span * 0.05
    val padSpan = padHi - padLo
    val gridColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f)
    val axisColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
    val labelColor = MaterialTheme.colorScheme.onSurfaceVariant
    Canvas(modifier.fillMaxWidth().height(heightDp.dp)) {
        val labelW = 48.dp.toPx()
        val hasXLabels = xStartLabel != null || xEndLabel != null
        val bottomPad = when {
            monthLabels.isNotEmpty() -> 56.dp.toPx()
            hasXLabels -> 40.dp.toPx()
            else -> 8.dp.toPx()
        }
        val padL = 4.dp.toPx()
        val padT = 6.dp.toPx()
        val plotW = size.width - padL - labelW
        val plotH = size.height - padT - bottomPad
        fun y(v: Double): Float = (padT + (1 - (v - padLo) / padSpan) * plotH).toFloat()
        fun x(i: Int, n: Int): Float = padL + plotW * i / (n - 1).coerceAtLeast(1)
        val textPaint = Paint().apply {
            color = labelColor.toArgb()
            textSize = 10.sp.toPx()
            isAntiAlias = true
        }
        // 橫格線＋右側價格刻度（hi、2/3、1/3、lo 四檔，標籤為實際值）。
        // 零線模式時值為 0 的那檔不畫格線（零線另外畫，避免重疊）。
        for (v in listOf(hi, lo + span * 2 / 3, lo + span / 3, lo)) {
            if (zeroLine && v == 0.0) continue
            drawLine(gridColor, Offset(padL, y(v)), Offset(padL + plotW, y(v)), strokeWidth = 1f)
            textPaint.textAlign = Paint.Align.LEFT
            drawContext.canvas.nativeCanvas.drawText(
                fmt2(v), padL + plotW + 4.dp.toPx(), y(v) + 3.dp.toPx(), textPaint)
        }
        // 零線（a55）：值域含 0 時畫在 y(0)，零上為賺、零下為虧的分界。
        if (zeroLine) {
            drawLine(
                axisColor, Offset(padL, y(0.0)), Offset(padL + plotW, y(0.0)),
                strokeWidth = 1.2.dp.toPx(),
            )
        }
        // 左 y 軸與底 x 軸。
        drawLine(axisColor, Offset(padL, padT), Offset(padL, padT + plotH), strokeWidth = 1.5f)
        drawLine(axisColor, Offset(padL, padT + plotH), Offset(padL + plotW, padT + plotH), strokeWidth = 1.5f)
        // x 軸首末標籤（有月份列時上移一列，月份列畫在最下方）。
        val dateBaseline = if (monthLabels.isNotEmpty()) size.height - 22.dp.toPx()
        else size.height - 4.dp.toPx()
        xStartLabel?.let {
            textPaint.textAlign = Paint.Align.LEFT
            drawContext.canvas.nativeCanvas.drawText(it, padL, dateBaseline, textPaint)
        }
        xEndLabel?.let {
            textPaint.textAlign = Paint.Align.RIGHT
            drawContext.canvas.nativeCanvas.drawText(it, padL + plotW, dateBaseline, textPaint)
        }
        // 月份標示：每月首點下方畫「N月」，非首月加垂直分隔虛線
        // （a53，對照 Space：日期列 h−22、月份列 h−6、分隔線自圖頂至繪圖區底）。
        if (monthLabels.isNotEmpty() && series.isNotEmpty()) {
            val n = series.first().values.size
            val dash = PathEffect.dashPathEffect(floatArrayOf(2f, 4f), 0f)
            for ((index, label) in monthLabels) {
                if (index !in 0 until n) continue
                val mx = x(index, n)
                if (index > 0) {
                    drawLine(
                        gridColor,
                        Offset(mx, padT),
                        Offset(mx, padT + plotH),
                        strokeWidth = 1f,
                        pathEffect = dash,
                    )
                }
                textPaint.textAlign = when (index) {
                    0 -> Paint.Align.LEFT
                    n - 1 -> Paint.Align.RIGHT
                    else -> Paint.Align.CENTER
                }
                drawContext.canvas.nativeCanvas.drawText(
                    label, mx, size.height - 6.dp.toPx(), textPaint)
            }
        }
        for (s in series) {
            if (s.values.size < 2) continue
            val points = s.values.mapIndexed { i, v ->
                Offset(x(i, s.values.size), y(v))
            }
            if (!zeroLine) {
                val path = Path().apply {
                    moveTo(points[0].x, points[0].y)
                    for (point in points.drop(1)) lineTo(point.x, point.y)
                }
                drawPath(
                    path,
                    color = s.color,
                    style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawCircle(color = s.color, radius = 3.dp.toPx(), center = points.last())
                continue
            }
            // 零線模式：跨零處線性內插出交點，分段著色、面積淡填到零線。
            val upColor = aboveColor ?: s.color
            val downColor = belowColor ?: s.color
            val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
            var cur = mutableListOf(points[0])
            var curUp = s.values[0] >= 0
            fun flushSegment() {
                if (cur.size < 2) return
                val color = if (curUp) upColor else downColor
                val area = Path().apply {
                    moveTo(cur[0].x, y(0.0))
                    lineTo(cur[0].x, cur[0].y)
                    for (point in cur.drop(1)) lineTo(point.x, point.y)
                    lineTo(cur.last().x, y(0.0))
                    close()
                }
                drawPath(area, color = color, alpha = 0.1f)
                val path = Path().apply {
                    moveTo(cur[0].x, cur[0].y)
                    for (point in cur.drop(1)) lineTo(point.x, point.y)
                }
                drawPath(path, color = color, style = stroke)
            }
            for (i in 1 until points.size) {
                val prev = s.values[i - 1]
                val v = s.values[i]
                if ((prev >= 0) == (v >= 0)) {
                    cur.add(points[i])
                } else {
                    val t = kotlin.math.abs(prev) / (kotlin.math.abs(prev) + kotlin.math.abs(v))
                    val cross = Offset(
                        points[i - 1].x + t.toFloat() * (points[i].x - points[i - 1].x),
                        y(0.0),
                    )
                    cur.add(cross)
                    flushSegment()
                    cur = mutableListOf(cross, points[i])
                    curUp = v >= 0
                }
            }
            flushSegment()
            drawCircle(
                color = if (s.values.last() >= 0) upColor else downColor,
                radius = 3.dp.toPx(),
                center = points.last(),
            )
        }
    }
}

private fun fmt2(v: Double) = String.format(java.util.Locale.TAIWAN, "%.2f", v)
