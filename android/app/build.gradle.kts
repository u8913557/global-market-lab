plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.globalmarketlab.mobile"
    compileSdk = 35
    defaultConfig {
        applicationId = "app.globalmarketlab.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 14
        versionName = "0.3.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
    }
}

kotlin { jvmToolchain(17) }

dependencies {
    // Compose BOM 2025.05.00：Compose 1.8.0、Material 3 1.3.0（含 MaterialExpressiveTheme）、
    // activity-compose 1.10.1。刻意沿用現有工具鏈（AGP 8.9.2、Kotlin 2.1.21、compileSdk 35）
    // 可直接建置的組合；最新 BOM 2026.12.00 需 AGP 9.1.1＋Kotlin 2.2.10＋compileSdk 37，
    // 待日後有編譯環境驗證後再升（BOM 一行即可換）。
    val composeBom = platform("androidx.compose:compose-bom:2025.05.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}
