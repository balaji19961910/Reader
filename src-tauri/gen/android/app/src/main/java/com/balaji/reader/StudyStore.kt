package com.balaji.reader

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * Study library storage on the phone: audio files (by Drive file id), the
 * per-track info the web layer sends (title, marks …), listening positions and
 * the Android Auto catalog. Shared by MainActivity (bridge) and StudyService.
 */
object StudyStore {
  private const val PREFS = "study"
  private val running = ConcurrentHashMap<String, Thread>()

  fun dir(ctx: Context): File = File(ctx.filesDir, "study").apply { mkdirs() }
  private fun metaDir(ctx: Context): File = File(dir(ctx), "meta").apply { mkdirs() }
  fun audioFile(ctx: Context, id: String): File = File(dir(ctx), "$id.audio")
  private fun safe(id: String) = id.replace(Regex("[^A-Za-z0-9_-]"), "_")

  // ---- files -----------------------------------------------------------------
  fun files(ctx: Context): JSONArray {
    val arr = JSONArray()
    dir(ctx).listFiles()?.filter { it.name.endsWith(".audio") }?.forEach {
      arr.put(JSONObject().put("id", it.name.removeSuffix(".audio")).put("size", it.length()))
    }
    return arr
  }

  fun delete(ctx: Context, id: String) {
    running.remove(id)?.interrupt()
    audioFile(ctx, safe(id)).delete()
    File(dir(ctx), "${safe(id)}.part").delete()
  }

  /** Download a Drive file to <id>.audio (via .part). Progress goes to [emit] as JSON. */
  fun download(ctx: Context, id: String, token: String, emit: (String) -> Unit) {
    if (running.containsKey(id)) return
    val app = ctx.applicationContext
    val t = Thread {
      val part = File(dir(app), "${safe(id)}.part")
      try {
        val conn = URL("https://www.googleapis.com/drive/v3/files/$id?alt=media").openConnection() as HttpURLConnection
        conn.setRequestProperty("Authorization", "Bearer $token")
        conn.connectTimeout = 30000
        conn.readTimeout = 60000 // a stalled transfer fails instead of hanging
        val code = conn.responseCode
        if (code != 200) throw Exception(if (code == 403 || code == 404) "Drive file not reachable — reconnect Drive" else "Drive error $code")
        val total = conn.contentLengthLong
        var done = 0L
        var lastEmit = 0L
        conn.inputStream.use { input ->
          part.outputStream().use { out ->
            val buf = ByteArray(256 * 1024)
            while (true) {
              if (Thread.currentThread().isInterrupted) throw InterruptedException()
              val n = input.read(buf)
              if (n < 0) break
              out.write(buf, 0, n)
              done += n
              val now = System.currentTimeMillis()
              if (now - lastEmit > 700) {
                lastEmit = now
                emit(JSONObject().put("id", id).put("state", "progress").put("done", done).put("total", total).toString())
              }
            }
          }
        }
        if (!part.renameTo(audioFile(app, safe(id)))) throw Exception("could not save the file")
        emit(JSONObject().put("id", id).put("state", "done").put("done", done).put("total", done).toString())
      } catch (e: InterruptedException) {
        part.delete()
        emit(JSONObject().put("id", id).put("state", "error").put("error", "cancelled").toString())
      } catch (e: Exception) {
        part.delete()
        emit(JSONObject().put("id", id).put("state", "error").put("error", e.message ?: "download failed").toString())
      } finally {
        running.remove(id)
      }
    }
    running[id] = t
    t.start()
  }

  fun cancel(id: String) {
    running.remove(id)?.interrupt()
  }

  // ---- copies over Wi-Fi from a paired device (the page fetches the chunks, these write them) --------------
  /** Start a copy: an empty <id>.part. */
  fun partStart(ctx: Context, id: String) {
    File(dir(ctx), "${safe(id)}.part").writeBytes(ByteArray(0))
  }
  /** Append one chunk at [offset] (chunks arrive in order). Returns the new length, or -1 when out of order. */
  fun partWrite(ctx: Context, id: String, offset: Long, bytes: ByteArray): Long {
    val part = File(dir(ctx), "${safe(id)}.part")
    if (part.length() != offset) return -1
    java.io.FileOutputStream(part, true).use { it.write(bytes) }
    return part.length()
  }
  /** Finish a copy: the .part becomes <id>.audio when it has [size] bytes. */
  fun partFinish(ctx: Context, id: String, size: Long): Boolean {
    val part = File(dir(ctx), "${safe(id)}.part")
    if (part.length() != size) {
      part.delete()
      return false
    }
    return part.renameTo(audioFile(ctx, safe(id)))
  }
  fun partAbort(ctx: Context, id: String) {
    File(dir(ctx), "${safe(id)}.part").delete()
  }
  /** Part of a downloaded track, for a paired device that copies it (null when this device does not have it). */
  fun readChunk(ctx: Context, id: String, offset: Long, len: Int): ByteArray? {
    val f = audioFile(ctx, safe(id))
    if (!f.exists() || offset < 0 || offset > f.length()) return null
    java.io.RandomAccessFile(f, "r").use { raf ->
      raf.seek(offset)
      val n = minOf(len.toLong(), f.length() - offset).toInt()
      val buf = ByteArray(n)
      raf.readFully(buf)
      return buf
    }
  }

  fun onWifi(ctx: Context): Boolean {
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
  }

  // ---- track info (title, subtitle, marks, duration) ------------------------------
  fun saveMeta(ctx: Context, meta: JSONObject) {
    File(metaDir(ctx), safe(meta.getString("id")) + ".json").writeText(meta.toString())
  }

  fun meta(ctx: Context, id: String): JSONObject? {
    val f = File(metaDir(ctx), safe(id) + ".json")
    return if (f.exists()) runCatching { JSONObject(f.readText()) }.getOrNull() else null
  }

  // ---- catalog for Android Auto -----------------------------------------------------
  fun saveCatalog(ctx: Context, json: String) {
    File(dir(ctx), "catalog.json").writeText(json)
    // every catalog track is also known as a track (so the car can resolve it)
    runCatching {
      val chapters = JSONObject(json).getJSONArray("chapters")
      for (i in 0 until chapters.length()) {
        val tracks = chapters.getJSONObject(i).getJSONArray("tracks")
        for (k in 0 until tracks.length()) saveMeta(ctx, tracks.getJSONObject(k))
      }
    }
  }

  fun catalog(ctx: Context): JSONObject =
    runCatching { JSONObject(File(dir(ctx), "catalog.json").readText()) }.getOrElse { JSONObject().put("chapters", JSONArray()) }

  // ---- positions -------------------------------------------------------------------
  fun positions(ctx: Context): JSONObject =
    runCatching { JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("pos", "{}")!!) }
      .getOrElse { JSONObject() }

  fun savePosition(ctx: Context, id: String, sec: Double, dur: Double) {
    val all = positions(ctx)
    val p = all.optJSONObject(id) ?: JSONObject()
    p.put("t", sec).put("dur", dur).put("updated", System.currentTimeMillis())
    if (dur > 0 && sec >= dur - 15 && !p.has("finished")) p.put("finished", System.currentTimeMillis())
    all.put(id, p)
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString("pos", all.toString()).putString("last", id).apply()
  }

  fun lastTrack(ctx: Context): String? =
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("last", null)

  fun rate(ctx: Context): Float = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getFloat("rate", 1f)
  fun saveRate(ctx: Context, r: Float) =
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putFloat("rate", r).apply()

  fun resumeAt(ctx: Context, id: String): Double {
    val p = positions(ctx).optJSONObject(id) ?: return 0.0
    return if (p.has("finished")) 0.0 else p.optDouble("t", 0.0)
  }

  // ---- media items ---------------------------------------------------------------------
  /** Parts of a track: its chapter marks, with a part at 0 if the first mark starts later. */
  fun marks(meta: JSONObject): List<Pair<Double, String>> {
    val out = mutableListOf<Pair<Double, String>>()
    val arr = meta.optJSONArray("marks") ?: JSONArray()
    for (i in 0 until arr.length()) {
      val m = arr.getJSONObject(i)
      out.add(m.optDouble("t", 0.0) to m.optString("title", ""))
    }
    if (out.isEmpty() || out[0].first > 0.5) out.add(0, 0.0 to meta.optString("title", "Start"))
    return out
  }

  /** Global seconds → (part index, offset ms inside the part). */
  fun locate(meta: JSONObject, sec: Double): Pair<Int, Long> {
    val parts = marks(meta)
    var i = 0
    for (k in parts.indices) if (parts[k].first <= sec + 0.05) i = k
    return i to ((sec - parts[i].first) * 1000).toLong().coerceAtLeast(0)
  }

  fun partStart(meta: JSONObject, index: Int): Double = marks(meta).getOrNull(index)?.first ?: 0.0

  /** One clipped MediaItem per part, so the car shows the subtopic as the title. */
  fun items(ctx: Context, meta: JSONObject): List<MediaItem> {
    val id = meta.getString("id")
    val uri = Uri.fromFile(audioFile(ctx, safe(id)))
    val parts = marks(meta)
    return parts.mapIndexed { i, (start, title) ->
      val end = parts.getOrNull(i + 1)?.first
      MediaItem.Builder()
        .setMediaId("tr:$id#$i")
        .setUri(uri)
        .setClippingConfiguration(
          MediaItem.ClippingConfiguration.Builder()
            .setStartPositionMs((start * 1000).toLong())
            .setEndPositionMs(if (end != null) (end * 1000).toLong() else C.TIME_END_OF_SOURCE)
            .build(),
        )
        .setMediaMetadata(
          MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(meta.optString("subtitle"))
            .setAlbumTitle(meta.optString("title"))
            .setTrackNumber(i + 1)
            .setTotalTrackCount(parts.size)
            .setIsBrowsable(false)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER)
            .build(),
        )
        .build()
    }
  }

  fun hasAudio(ctx: Context, id: String) = audioFile(ctx, safe(id)).exists()

  // ---- per-subtopic files: one playlist -----------------------------------------------
  /** The part number inside its own track, from a queue item's media id ("tr:<id>#<part>"). */
  fun partOf(mediaId: String?): Int = mediaId?.substringAfter('#', "")?.toIntOrNull() ?: 0

  /**
   * The tracks to queue when [id] starts: [id], then the next files of its per-subtopic set while they are on the
   * phone (a missing file ends the queue; the web layer downloads it and goes on). A track with no set: just [id].
   */
  fun queueFrom(ctx: Context, id: String): List<JSONObject> {
    val meta = meta(ctx, id) ?: return emptyList()
    val set = meta.optJSONArray("set") ?: return listOf(meta)
    val ids = (0 until set.length()).map { set.getString(it) }
    val from = ids.indexOf(id)
    if (from < 0) return listOf(meta)
    val out = mutableListOf(meta)
    for (k in from + 1 until ids.size) {
      val m = meta(ctx, ids[k]) ?: break
      if (!hasAudio(ctx, ids[k])) break
      out.add(m)
    }
    return out
  }
}
