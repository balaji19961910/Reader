package com.balaji.reader

import android.app.PendingIntent
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject

/**
 * Plays Study audio natively (ExoPlayer) and serves the browse tree that
 * Android Auto shows:  Continue · <subject> → <chapter> → <voice/edition>.
 * Only tracks that are on the phone are listed (no streaming in the car).
 * Each subtopic is its own queue item, so the car shows "Ch 2 · 6 — …" as the title. A per-subtopic file
 * (one file per subtopic) is queued with the next files of its set, so they play as one gapless queue.
 *
 * Media ids:  root · continue · subj:<name> · ch:<key> · tr:<trackId>[@<sec>] · tr:<trackId>#<part>
 */
class StudyService : MediaLibraryService() {
  private var session: MediaLibrarySession? = null
  private lateinit var player: ExoPlayer
  private val handler = Handler(Looper.getMainLooper())

  override fun onCreate() {
    super.onCreate()
    player = ExoPlayer.Builder(this)
      .setAudioAttributes(
        AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(),
        true, // handle audio focus (calls, navigation prompts)
      )
      .setHandleAudioBecomingNoisy(true) // headphones out → pause
      .setSeekBackIncrementMs(30_000)
      .setSeekForwardIncrementMs(30_000)
      .build()
    player.setPlaybackSpeed(StudyStore.rate(this))
    player.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) = savePosition()
      override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) = onTrackChanged()
      override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_ENDED) savePosition(ended = true)
      }
    })
    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    session = MediaLibrarySession.Builder(this, player, Callback())
      .setSessionActivity(open)
      .build()
    handler.post(tick)
  }

  // save the listening position every 5 s while playing
  private val tick = object : Runnable {
    override fun run() {
      if (player.isPlaying) savePosition()
      handler.postDelayed(this, 5000)
    }
  }

  private fun currentTrackId(): String? =
    player.currentMediaItem?.mediaId?.takeIf { it.startsWith("tr:") }?.removePrefix("tr:")?.substringBefore('#')

  private fun savePosition(ended: Boolean = false) {
    val id = currentTrackId() ?: return
    val meta = StudyStore.meta(this, id) ?: return
    val dur = meta.optDouble("duration", 0.0)
    val pos = if (ended) dur else StudyStore.partStart(meta, StudyStore.partOf(player.currentMediaItem?.mediaId)) + player.currentPosition / 1000.0
    StudyStore.savePosition(this, id, pos, dur)
  }

  // the queue moved on to the next subtopic's file: the one before was heard to its end
  private var playingTrack: String? = null
  private fun onTrackChanged() {
    val id = currentTrackId()
    val before = playingTrack
    if (before != null && id != null && before != id) {
      val m = StudyStore.meta(this, before)
      val d = m?.optDouble("duration", 0.0) ?: 0.0
      if (d > 0 && StudyStore.queueFrom(this, before).any { it.optString("id") == id }) StudyStore.savePosition(this, before, d, d)
    }
    playingTrack = id
    savePosition()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

  override fun onTaskRemoved(rootIntent: Intent?) {
    savePosition()
    if (!player.playWhenReady || player.mediaItemCount == 0) stopSelf()
  }

  override fun onDestroy() {
    savePosition()
    handler.removeCallbacks(tick)
    session?.run {
      player.release()
      release()
    }
    session = null
    super.onDestroy()
  }

  // ---- browse tree ---------------------------------------------------------------
  private fun folder(id: String, title: String, subtitle: String? = null, playable: Boolean = false): MediaItem =
    MediaItem.Builder()
      .setMediaId(id)
      .setMediaMetadata(
        MediaMetadata.Builder()
          .setTitle(title)
          .setSubtitle(subtitle)
          .setIsBrowsable(!playable)
          .setIsPlayable(playable)
          .setMediaType(if (playable) MediaMetadata.MEDIA_TYPE_AUDIO_BOOK else MediaMetadata.MEDIA_TYPE_FOLDER_AUDIO_BOOKS)
          .build(),
      )
      .build()

  private fun trackItem(t: JSONObject): MediaItem {
    val id = t.getString("id")
    val pos = StudyStore.positions(this).optJSONObject(id)
    val dur = t.optDouble("duration", 0.0)
    val pct = if (pos == null || dur <= 0) 0 else if (pos.has("finished")) 100 else (100 * pos.optDouble("t") / dur).toInt()
    return folder("tr:$id", t.optString("subtitle").substringAfter(" · "), if (pct > 0) "$pct% heard" else null, playable = true)
  }

  private fun children(parentId: String): List<MediaItem> {
    val chapters = StudyStore.catalog(this).optJSONArray("chapters") ?: return emptyList()
    val list = (0 until chapters.length()).map { chapters.getJSONObject(it) }
    return when {
      parentId == ROOT -> buildList {
        val last = StudyStore.lastTrack(this@StudyService)
        val lastMeta = last?.let { StudyStore.meta(this@StudyService, it) }
        if (lastMeta != null && StudyStore.hasAudio(this@StudyService, last)) {
          add(folder("tr:$last", "Continue: " + lastMeta.optString("title"), lastMeta.optString("subtitle"), playable = true))
        }
        list.map { it.optString("subject") }.distinct().forEach { add(folder("subj:$it", it)) }
      }
      parentId.startsWith("subj:") -> list.filter { it.optString("subject") == parentId.removePrefix("subj:") }
        .map { folder("ch:" + it.getString("key"), it.optString("title"), "${it.getJSONArray("tracks").length()} on phone") }
      parentId.startsWith("ch:") -> list.firstOrNull { it.getString("key") == parentId.removePrefix("ch:") }
        ?.getJSONArray("tracks")?.let { arr -> (0 until arr.length()).map { trackItem(arr.getJSONObject(it)) } }
        ?: emptyList()
      else -> emptyList()
    }
  }

  /** A request for "tr:<id>" or "tr:<id>@<sec>" → the track's parts + where to start. */
  private fun resolve(mediaId: String): MediaSession.MediaItemsWithStartPosition? {
    if (!mediaId.startsWith("tr:")) return null
    val body = mediaId.removePrefix("tr:").substringBefore('#')
    val id = body.substringBefore('@')
    val meta = StudyStore.meta(this, id) ?: return null
    if (!StudyStore.hasAudio(this, id)) return null
    val sec = body.substringAfter('@', "").toDoubleOrNull() ?: StudyStore.resumeAt(this, id)
    val (index, offset) = StudyStore.locate(meta, sec)
    // per-subtopic files: this file and the next ones on the phone in one queue, so ExoPlayer goes from one
    // subtopic to the next with no gap (and with the screen off)
    val items = StudyStore.queueFrom(this, id).flatMap { StudyStore.items(this, it) }
    playingTrack = null
    return MediaSession.MediaItemsWithStartPosition(items, index, offset)
  }

  private inner class Callback : MediaLibrarySession.Callback {

    override fun onGetLibraryRoot(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      params: LibraryParams?,
    ): ListenableFuture<LibraryResult<MediaItem>> =
      Futures.immediateFuture(LibraryResult.ofItem(folder(ROOT, "Study"), params))

    override fun onGetChildren(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      parentId: String,
      page: Int,
      pageSize: Int,
      params: LibraryParams?,
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
      val all = children(parentId)
      val from = (page * pageSize).coerceAtMost(all.size)
      val to = (from + pageSize).coerceAtMost(all.size)
      return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, to)), params))
    }

    override fun onGetItem(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      mediaId: String,
    ): ListenableFuture<LibraryResult<MediaItem>> {
      val id = mediaId.removePrefix("tr:").substringBefore('#').substringBefore('@')
      val meta = StudyStore.meta(this@StudyService, id)
      return Futures.immediateFuture(
        if (meta != null) LibraryResult.ofItem(trackItem(meta), null)
        else LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE),
      )
    }

    override fun onSetMediaItems(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
      mediaItems: MutableList<MediaItem>,
      startIndex: Int,
      startPositionMs: Long,
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
      val first = mediaItems.getOrNull(if (startIndex in mediaItems.indices) startIndex else 0)
      val resolved = first?.let { resolve(it.mediaId) }
      return if (resolved != null) Futures.immediateFuture(resolved)
      else Futures.immediateFailedFuture(UnsupportedOperationException("not on the phone"))
    }

    override fun onAddMediaItems(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
      mediaItems: MutableList<MediaItem>,
    ): ListenableFuture<MutableList<MediaItem>> {
      val out = mutableListOf<MediaItem>()
      for (m in mediaItems) resolve(m.mediaId)?.let { out.addAll(it.mediaItems) }
      return Futures.immediateFuture(out)
    }

    // "Play" from the car / Bluetooth with nothing loaded → the last track, where it stopped.
    override fun onPlaybackResumption(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
      val last = StudyStore.lastTrack(this@StudyService)
      val resolved = last?.let { resolve("tr:$it") }
      return if (resolved != null) Futures.immediateFuture(resolved)
      else Futures.immediateFailedFuture(UnsupportedOperationException("nothing to resume"))
    }
  }

  companion object {
    const val ROOT = "root"
  }
}
