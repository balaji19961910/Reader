import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Release signing config, read from keystore.properties (never committed).
val keystoreProperties = Properties().apply {
    val propFile = rootProject.file("keystore.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "com.balaji.reader"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.balaji.reader"
        minSdk = 24
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        create("release") {
            if (keystoreProperties.containsKey("storeFile")) {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
            if (keystoreProperties.containsKey("storeFile")) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // Study player + Android Auto (MediaLibraryService)
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-session:1.5.1")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")
// ---------------------------------------------------------------------------------------------
// Every APK that is built is also copied to Google Drive → My Drive/ReaderApp (like the audio in
// "UPSC Audio"), so it can be installed on the phone from Drive. The Drive for desktop folder is found on
// this machine (~/Library/CloudStorage/GoogleDrive-*/My Drive); no machine path is kept in git.
//   READER_DRIVE_FOLDER=<name>   another folder in My Drive        READER_APK_TO_DRIVE=0   do not copy
// Debug APKs overwrite one Reader-debug.apk; signed release APKs are kept per version. Unsigned APKs
// (no keystore.properties) cannot be installed and are not copied. A missing Drive never fails the build.
// ---------------------------------------------------------------------------------------------
tasks.matching { it.name.matches(Regex("assemble\\w*(Debug|Release)")) }.configureEach {
    val buildType = if (name.endsWith("Debug")) "debug" else "release"
    val outDir = layout.buildDirectory.dir("outputs/apk")
    val version = tauriProperties.getProperty("tauri.android.versionName", "0")
    doLast {
        if (System.getenv("READER_APK_TO_DRIVE") == "0") return@doLast
        val cloud = File(System.getProperty("user.home"), "Library/CloudStorage")
        val myDrive = cloud.listFiles()?.filter { it.name.startsWith("GoogleDrive-") }
            ?.map { File(it, "My Drive") }?.firstOrNull { it.isDirectory }
        if (myDrive == null) {
            println("APK → Drive: Google Drive for desktop not found, not copied.")
            return@doLast
        }
        val apk = outDir.get().asFile.walkTopDown()
            .filter { it.isFile && it.extension == "apk" && it.parentFile.name == buildType && !it.name.contains("unsigned") }
            .maxByOrNull { it.lastModified() }
        if (apk == null) {
            println("APK → Drive: no installable $buildType APK (unsigned release? add keystore.properties).")
            return@doLast
        }
        val dest = File(myDrive, System.getenv("READER_DRIVE_FOLDER") ?: "ReaderApp").apply { mkdirs() }
        val name = if (buildType == "debug") "Reader-debug.apk" else "Reader-$version.apk"
        apk.copyTo(File(dest, name), overwrite = true)
        println("APK → Drive: ${apk.name} → My Drive/${dest.name}/$name (${apk.length() / 1_000_000} MB)")
    }
}
