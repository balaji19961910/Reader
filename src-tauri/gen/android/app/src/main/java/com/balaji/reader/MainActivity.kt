package com.balaji.reader

import android.Manifest
import android.app.PictureInPictureParams
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Rational
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

class MainActivity : TauriActivity() {
  @Volatile private var volumePaging = true
  @Volatile private var pipEnabled = false
  @Volatile private var pendingFile: String? = null
  private var webView: WebView? = null
  private val REQ_AUDIO_FOLDER = 4201
  private val REQ_BOOK_FOLDER = 4205 // a folder of books on this phone (Library → Add folder)
  private val BOOK_EXTS = setOf("epub", "pdf", "mobi", "azw", "azw3", "cbz", "txt", "md", "fb2")

  // Android WebView lacks the Web Speech API, so TTS uses the native engine.
  private var tts: TextToSpeech? = null
  @Volatile private var ttsReady = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    volumePaging = getSharedPreferences("reader", Context.MODE_PRIVATE)
      .getBoolean("volumePaging", true)
    initTts()
    handleIntent(intent)
  }

  private fun initTts() {
    tts = TextToSpeech(this) { status ->
      if (status == TextToSpeech.SUCCESS) {
        tts?.language = Locale.getDefault()
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(id: String?) {}
          override fun onDone(id: String?) = dispatchTts("tts-end", "")
          @Deprecated("deprecated") override fun onError(id: String?) = dispatchTts("tts-end", "")
          // word boundary (API 26+) → highlight the spoken word
          override fun onRangeStart(id: String?, start: Int, end: Int, frame: Int) =
            dispatchTts("tts-boundary", start.toString())
        })
        ttsReady = true
      }
    }
  }

  private fun dispatchTts(name: String, detail: String) {
    val wv = webView ?: return
    wv.post {
      wv.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('$name',{detail:${JSONObject.quote(detail)}}))",
        null,
      )
    }
  }

  override fun onDestroy() {
    try { lan.stop() } catch (_: Exception) {}
    tts?.shutdown()
    tts = null
    controllerFuture?.let { MediaController.releaseFuture(it) }
    controllerFuture = null
    controller = null
    super.onDestroy()
  }

  // ---- Study player (StudyService) -------------------------------------------
  private var controllerFuture: ListenableFuture<MediaController>? = null
  @Volatile private var controller: MediaController? = null
  private val ui = Handler(Looper.getMainLooper())

  private fun withController(fn: (MediaController) -> Unit) {
    ui.post {
      controller?.let { fn(it); return@post }
      val future = controllerFuture ?: MediaController.Builder(
        this, SessionToken(this, ComponentName(this, StudyService::class.java)),
      ).buildAsync().also { controllerFuture = it }
      future.addListener({
        runCatching { future.get() }.getOrNull()?.let { c ->
          controller = c
          fn(c)
        }
      }, MoreExecutors.directExecutor())
    }
  }

  private fun studyStateJson(): String? {
    val c = controller ?: return null
    val mid = c.currentMediaItem?.mediaId ?: return null
    if (!mid.startsWith("tr:")) return null
    val id = mid.removePrefix("tr:").substringBefore('#')
    val meta = StudyStore.meta(this, id) ?: return null
    val pos = StudyStore.partStart(meta, StudyStore.partOf(mid)) + c.currentPosition / 1000.0
    return JSONObject()
      .put("id", id).put("pos", pos).put("dur", meta.optDouble("duration", 0.0))
      .put("playing", c.isPlaying).put("rate", c.playbackParameters.speed.toDouble())
      .toString()
  }

  // push the player state to the web layer once a second while visible
  private val stateLoop = object : Runnable {
    override fun run() {
      studyStateJson()?.let { dispatchTts("study-state", it) }
      ui.postDelayed(this, 1000)
    }
  }

  override fun onResume() {
    super.onResume()
    if (controller != null || StudyStore.lastTrack(this) != null) withController { }
    ui.removeCallbacks(stateLoop)
    ui.post(stateLoop)
  }

  override fun onPause() {
    ui.removeCallbacks(stateLoop)
    super.onPause()
  }

  private fun askNotificationPermission() {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4202)
    }
  }

  // Called when the WebView is created — register the JS bridge BEFORE the page
  // loads so window.ReaderNative is reliably available (fixes the toggle never
  // reaching native, which left volume keys dead when paging was off).
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // follow the phone's own text size (Settings → Display → Font size), so larger text works here too (antislop R-39)
    webView.settings.textZoom = (resources.configuration.fontScale * 100).toInt().coerceIn(85, 200)
    webView.addJavascriptInterface(Bridge(), "ReaderNative")
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleIntent(intent)
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    if (pipEnabled) enterPipMode()
  }

  // Hardware back → let the web layer navigate (close sheet / overlay / go to
  // library / up a folder). It calls ReaderNative.exitApp() when there's nothing
  // left to go back to.
  @Deprecated("deprecated")
  override fun onBackPressed() {
    val wv = webView ?: findWebView(window.decorView)
    if (wv != null) {
      wv.post {
        wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('reader-back'))", null)
      }
    } else {
      @Suppress("DEPRECATION")
      super.onBackPressed()
    }
  }

  // Folder picker (SAF) → copy audio files to cache → hand paths to the web layer.
  @Deprecated("deprecated")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == REQ_BOOK_FOLDER && resultCode == RESULT_OK) {
      val tree = data?.data ?: return
      // keep read access after a restart; the page stores the folder's uri (device-local, never in git)
      try { contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
      val label = DocumentFile.fromTreeUri(this, tree)?.name ?: "Folder"
      dispatchTts("book-folder", JSONObject().put("uri", tree.toString()).put("label", label).toString())
      return
    }
    if (requestCode != REQ_AUDIO_FOLDER || resultCode != RESULT_OK) return
    val tree = data?.data ?: return
    Thread {
      try {
        val dir = DocumentFile.fromTreeUri(this, tree) ?: return@Thread
        val exts = setOf("m4b", "m4a", "mp4", "mp3", "aac", "ogg", "oga", "opus", "wav", "flac")
        val arr = JSONArray()
        var n = 0
        for (f in dir.listFiles()) {
          val name = f.name ?: continue
          val ext = name.substringAfterLast('.', "").lowercase()
          if (!f.isFile) continue
          if (!exts.contains(ext) && f.type?.startsWith("audio/") != true) continue
          val cacheFile = File(cacheDir, "ab_${n++}_$name")
          contentResolver.openInputStream(f.uri)?.use { input ->
            cacheFile.outputStream().use { out -> input.copyTo(out) }
          }
          arr.put(JSONObject().put("name", name).put("path", cacheFile.absolutePath))
        }
        val json = arr.toString()
        runOnUiThread {
          val wv = webView ?: return@runOnUiThread
          wv.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('audio-folder',{detail:${JSONObject.quote(json)}}))",
            null,
          )
        }
      } catch (e: Exception) {
        e.printStackTrace()
      }
    }.start()
  }

  // same-Wi-Fi sync (LanServer.kt): started and stopped by the page
  private val lan by lazy { LanServer(this) { name, detail -> dispatchTts(name, detail) } }

  inner class Bridge {
    @JavascriptInterface
    fun lanStart(port: Int, name: String, kind: String): Int = try { lan.start(port, name, kind) } catch (e: Exception) { -1 }

    @JavascriptInterface
    fun lanStop() = lan.stop()

    // ---- book folders on this phone (Storage Access Framework) ----
    @JavascriptInterface
    fun pickBookFolder() {
      runOnUiThread {
        try {
          startActivityForResult(
            Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION),
            REQ_BOOK_FOLDER,
          )
        } catch (e: Exception) { e.printStackTrace() }
      }
    }

    /** Books in a picked folder (two levels deep), answered as a "book-folder-list" event. */
    @JavascriptInterface
    fun listBookFolder(treeUri: String) {
      Thread {
        val out = JSONObject().put("uri", treeUri)
        try {
          val root = DocumentFile.fromTreeUri(this@MainActivity, Uri.parse(treeUri)) ?: throw Exception("no access")
          val arr = JSONArray()
          fun walk(d: DocumentFile, prefix: String, depth: Int) {
            for (f in d.listFiles()) {
              val name = f.name ?: continue
              if (f.isDirectory && depth < 2) walk(f, "$prefix$name/", depth + 1)
              else if (f.isFile && BOOK_EXTS.contains(name.substringAfterLast('.', "").lowercase()))
                arr.put(JSONObject().put("name", name).put("rel", prefix + name).put("size", f.length()).put("modified", f.lastModified()).put("uri", f.uri.toString()))
            }
          }
          walk(root, "", 0)
          out.put("items", arr)
        } catch (e: Exception) {
          out.put("error", e.message ?: "cannot read the folder")
        }
        dispatchTts("book-folder-list", out.toString())
      }.start()
    }

    /** Part of a file from a picked folder, as base64 (the page reads 4 MB at a time). */
    @JavascriptInterface
    fun readDocChunk(docUri: String, offset: Long, len: Int): String = try {
      contentResolver.openInputStream(Uri.parse(docUri))?.use { inp ->
        var skip = offset
        while (skip > 0) { val n = inp.skip(skip); if (n <= 0) break; skip -= n }
        val buf = ByteArray(len)
        var got = 0
        while (got < len) { val n = inp.read(buf, got, len - got); if (n < 0) break; got += n }
        android.util.Base64.encodeToString(buf, 0, got, android.util.Base64.NO_WRAP)
      } ?: ""
    } catch (e: Exception) { "" }

    @JavascriptInterface
    fun lanRespond(id: Long, status: Int, type: String, bodyB64: String) = lan.respond(id, status, type, bodyB64)

    @JavascriptInterface
    fun lanPeers(): String = lan.peers()

    @JavascriptInterface
    fun lanFetch(reqId: String, url: String, method: String, headersJson: String, body: String) =
      lan.fetch(reqId, url, method, headersJson, body)

    // --- Study library: native files, player and Android Auto ---
    @JavascriptInterface
    fun studyAvailable(): Boolean = true

    @JavascriptInterface
    fun studyDownload(id: String, token: String, name: String) {
      StudyStore.download(this@MainActivity, id, token) { json -> dispatchTts("study-dl", json) }
    }

    @JavascriptInterface
    fun studyCancel(id: String) = StudyStore.cancel(id)

    @JavascriptInterface
    fun studyDelete(id: String) {
      StudyStore.delete(this@MainActivity, id)
    }

    @JavascriptInterface
    fun studyFiles(): String = StudyStore.files(this@MainActivity).toString()

    // audio copies over Wi-Fi (chunks are base64 across the bridge, 4 MB at a time)
    @JavascriptInterface
    fun studyPartStart(id: String) = StudyStore.partStart(this@MainActivity, id)

    @JavascriptInterface
    fun studyPartWrite(id: String, offset: Double, b64: String): Double =
      StudyStore.partWrite(this@MainActivity, id, offset.toLong(), android.util.Base64.decode(b64, android.util.Base64.NO_WRAP)).toDouble()

    @JavascriptInterface
    fun studyPartFinish(id: String, size: Double): Boolean = StudyStore.partFinish(this@MainActivity, id, size.toLong())

    @JavascriptInterface
    fun studyPartAbort(id: String) = StudyStore.partAbort(this@MainActivity, id)

    @JavascriptInterface
    fun studyReadChunk(id: String, offset: Double, len: Double): String =
      StudyStore.readChunk(this@MainActivity, id, offset.toLong(), len.toInt())?.let { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) } ?: ""

    @JavascriptInterface
    fun studyOnWifi(): Boolean = StudyStore.onWifi(this@MainActivity)

    @JavascriptInterface
    fun studyPositions(): String = StudyStore.positions(this@MainActivity).toString()

    @JavascriptInterface
    fun studySaveCatalog(json: String) {
      runCatching { StudyStore.saveCatalog(this@MainActivity, json) }
    }

    @JavascriptInterface
    fun studyCurrent(): String? = studyStateJson()

    @JavascriptInterface
    fun studyPlay(json: String) {
      val meta = runCatching { JSONObject(json) }.getOrNull() ?: return
      // a per-subtopic file comes with "set" (its set's track ids, in subtopic order) and "setMeta" (each file's info)
      meta.optJSONArray("setMeta")?.let { list ->
        for (k in 0 until list.length()) StudyStore.saveMeta(this@MainActivity, list.getJSONObject(k))
        meta.remove("setMeta")
      }
      StudyStore.saveMeta(this@MainActivity, meta)
      val rate = meta.optDouble("rate", 1.0).toFloat()
      StudyStore.saveRate(this@MainActivity, rate)
      runOnUiThread { askNotificationPermission() }
      val start = meta.optDouble("start", 0.0)
      withController { c ->
        c.setMediaItem(MediaItem.Builder().setMediaId("tr:${meta.getString("id")}@$start").build())
        c.setPlaybackSpeed(rate)
        c.prepare()
        c.play()
      }
    }

    @JavascriptInterface
    fun studyCommand(cmd: String, arg: String) {
      withController { c ->
        val id = c.currentMediaItem?.mediaId?.removePrefix("tr:")?.substringBefore('#') ?: return@withController
        val meta = StudyStore.meta(this@MainActivity, id) ?: return@withController
        val part = StudyStore.partOf(c.currentMediaItem?.mediaId)
        val global = StudyStore.partStart(meta, part) + c.currentPosition / 1000.0
        val first = c.currentMediaItemIndex - part // this file's first item in the queue (a set queues several files)
        val seekTo = { sec: Double ->
          val (i, off) = StudyStore.locate(meta, sec.coerceAtLeast(0.0).coerceAtMost(meta.optDouble("duration", 0.0).takeIf { it > 0 } ?: Double.MAX_VALUE))
          c.seekTo(first + i, off)
        }
        when (cmd) {
          "toggle" -> if (c.isPlaying) c.pause() else c.play()
          "seek" -> seekTo(arg.toDoubleOrNull() ?: 0.0)
          "skip" -> seekTo(global + (arg.toDoubleOrNull() ?: 0.0))
          "rate" -> {
            val r = arg.toFloatOrNull() ?: 1f
            c.setPlaybackSpeed(r)
            StudyStore.saveRate(this@MainActivity, r)
          }
          "stop" -> c.stop()
        }
      }
    }

    // Pick a folder of audio files (Storage Access Framework).
    @JavascriptInterface
    fun pickAudioFolder() {
      runOnUiThread {
        try {
          startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), REQ_AUDIO_FOLDER)
        } catch (e: Exception) {
          e.printStackTrace()
        }
      }
    }

    @JavascriptInterface
    fun setVolumePaging(enabled: Boolean) {
      volumePaging = enabled
      getSharedPreferences("reader", Context.MODE_PRIVATE)
        .edit().putBoolean("volumePaging", enabled).apply()
    }

    // Picture-in-Picture: float the reader over other apps (YouTube-style).
    @JavascriptInterface
    fun enterPip() {
      runOnUiThread { enterPipMode() }
    }

    @JavascriptInterface
    fun setPipEnabled(enabled: Boolean) {
      pipEnabled = enabled
    }

    // File association: hand the cold-start opened file to the web layer.
    @JavascriptInterface
    fun getPendingFile(): String? {
      val f = pendingFile
      pendingFile = null
      return f
    }

    // --- Text to speech (native Android engine) ---
    @JavascriptInterface
    fun ttsAvailable(): Boolean = ttsReady

    @JavascriptInterface
    fun ttsSpeak(text: String, rate: Float) {
      val t = tts ?: return
      t.setSpeechRate(rate)
      t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "u")
    }

    @JavascriptInterface
    fun ttsStop() {
      tts?.stop()
    }

    // Open the Google sign-in page in the system browser / Custom Tab. The
    // reversed-client-id redirect comes back via the intent-filter → handleIntent.
    @JavascriptInterface
    fun openAuthUrl(url: String) {
      runOnUiThread {
        try {
          startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (e: Exception) {
          e.printStackTrace()
        }
      }
    }

    // Lets the web layer pick the debug vs release Google OAuth client id.
    @JavascriptInterface
    fun isDebugBuild(): Boolean = BuildConfig.DEBUG

    // Called by the web layer when hardware-back has nothing left to undo.
    @JavascriptInterface
    fun exitApp() {
      runOnUiThread { finish() }
    }
  }

  private fun enterPipMode() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val params = PictureInPictureParams.Builder()
        .setAspectRatio(Rational(2, 3))
        .build()
      enterPictureInPictureMode(params)
    }
  }

  // Copy the incoming "Open with" file into cache and notify the web layer.
  private fun handleIntent(intent: Intent?) {
    val uri = intent?.data ?: return
    // Google OAuth redirect (reversed client id scheme) → hand the code to the web layer.
    if (uri.scheme?.startsWith("com.googleusercontent.apps") == true) {
      val wv = webView ?: findWebView(window.decorView)
      wv?.post {
        wv.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('oauth-code',{detail:${JSONObject.quote(uri.toString())}}))",
          null,
        )
      }
      return
    }
    if (intent.action != Intent.ACTION_VIEW && intent.action != Intent.ACTION_SEND) return
    try {
      val name = queryName(uri) ?: "book"
      val cacheFile = File(cacheDir, name)
      contentResolver.openInputStream(uri)?.use { input ->
        cacheFile.outputStream().use { output -> input.copyTo(output) }
      }
      val path = cacheFile.absolutePath
      pendingFile = path
      // also push it to the running page (listener attached on boot)
      val wv = webView ?: findWebView(window.decorView)
      wv?.postDelayed({
        wv.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('open-file-android',{detail:${JSONObject.quote(path)}}))",
          null,
        )
      }, 1200)
    } catch (e: Exception) {
      e.printStackTrace()
    }
  }

  private fun queryName(uri: Uri): String? {
    if (uri.scheme == "file") return uri.lastPathSegment
    return contentResolver.query(uri, null, null, null, null)?.use { cursor ->
      val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
    }
  }

  private fun findWebView(view: View?): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        findWebView(view.getChildAt(i))?.let { return it }
      }
    }
    return null
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (volumePaging) {
      val dir = when (keyCode) {
        KeyEvent.KEYCODE_VOLUME_DOWN -> "next"
        KeyEvent.KEYCODE_VOLUME_UP -> "prev"
        else -> null
      }
      if (dir != null) {
        val wv = webView ?: findWebView(window.decorView)
        wv?.post {
          wv.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('reader-volume',{detail:'$dir'}))",
            null,
          )
        }
        return true // consume → no system volume change while paging is on
      }
    }
    return super.onKeyDown(keyCode, event)
  }
}
