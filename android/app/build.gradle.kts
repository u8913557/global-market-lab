plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.globalmarketlab.mobile"
    compileSdk = 35
    defaultConfig {
        applicationId = "app.globalmarketlab.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 13
        versionName = "0.2.10"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { jvmToolchain(17) }

dependencies { testImplementation("junit:junit:4.13.2") }
