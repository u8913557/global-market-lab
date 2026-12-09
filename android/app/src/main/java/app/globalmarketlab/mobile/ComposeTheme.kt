package app.globalmarketlab.mobile

import android.content.Context
import android.os.Build
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * App 配色（沿用舊版深色金色系）與 Material 3 Expressive 主題。
 *
 * 舊版手刻 View 的顏色：
 * 底色 #0D141E、表面 #121E2D、磚塊 #172535、邊框 #2A3F53、
 * 主文字 #EBF3FC、次文字 #A8BED5、強調金 #F5BB46、
 * 上漲紅 #FF847E、下跌綠 #7ED489（台股慣例紅漲綠跌）。
 */
val DarkBackground = Color(0xFF0D141E)
val DarkSurface = Color(0xFF121E2D)
val DarkTile = Color(0xFF172535)
val DarkBorder = Color(0xFF2A3F53)
val PrimaryText = Color(0xFFEBF3FC)
val MutedText = Color(0xFFA8BED5)
val AccentGold = Color(0xFFF5BB46)
val HeaderBackground = Color(0xFF0C1B2C)
val SelectedTile = Color(0xFF1D2C3C)
val UpRed = Color(0xFFFF847E)
val DownGreen = Color(0xFF7ED489)

private fun marketDarkScheme(): ColorScheme = darkColorScheme(
    primary = AccentGold,
    onPrimary = Color.Black,
    primaryContainer = SelectedTile,
    onPrimaryContainer = PrimaryText,
    secondary = Color(0xFF8FB8D8),
    onSecondary = Color.Black,
    tertiary = DownGreen,
    onTertiary = Color.Black,
    background = DarkBackground,
    onBackground = PrimaryText,
    surface = DarkSurface,
    onSurface = PrimaryText,
    surfaceVariant = DarkTile,
    onSurfaceVariant = MutedText,
    surfaceTint = AccentGold,
    outline = DarkBorder,
    outlineVariant = DarkBorder,
    error = UpRed,
    onError = Color.White,
    surfaceContainerLowest = DarkBackground,
    surfaceContainerLow = DarkSurface,
    surfaceContainer = DarkTile,
    surfaceContainerHigh = SelectedTile,
    surfaceContainerHighest = Color(0xFF24374C),
)

/** 漲跌文字顏色（台股慣例：漲紅跌綠，無變化回主文字色）。 */
fun trendColor(value: Double?): Color = when {
    value == null || value == 0.0 -> PrimaryText
    value > 0 -> UpRed
    else -> DownGreen
}

/**
 * App 主題：Material 3 Expressive（material3 1.3.0 起穩定）。
 * 本 App 只有深色模式。Android 12 以上開動態取色，以下用固定深色盤。
 */
@Composable
fun MarketLabTheme(
    dynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val colorScheme = if (dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        dynamicDarkColorScheme(context)
    } else {
        marketDarkScheme()
    }
    MaterialExpressiveTheme(
        colorScheme = colorScheme,
        content = content,
    )
}
