package com.balaji.reader

// Same-Wi-Fi sync, native side (Android). docs/SYNC-DESIGN.md §7; the desktop twin is src-tauri/src/lan.rs.
//
// The native side only moves bytes; pairing and request signatures are checked by the page (src/lan.ts):
//   * listener: a small HTTP/1.1 server; each request goes to the page as a "lan-request" event and the page
//     answers with respond(id, …). 30 s per request.
//   * fetch: a request to another device over a plain socket (Android's cleartext policy applies to its HTTP stack,
//     not to sockets, so the app stays HTTPS-only for everything else); the result comes back as a "lan-fetch" event.
//   * NSD (Bonjour): this device is announced as _reader._tcp; peers() lists the devices seen.
// It runs only while the app is open (MainActivity starts and stops it with the page).

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class LanServer(private val ctx: Context, private val emit: (String, String) -> Unit) {
  private data class Reply(val status: Int, val type: String, val body: ByteArray)

  private val pool = Executors.newCachedThreadPool()
  private val pending = ConcurrentHashMap<Long, LinkedBlockingQueue<Reply>>()
  private val peers = ConcurrentHashMap<String, JSONObject>()
  private val nextId = AtomicLong(1)
  @Volatile private var server: ServerSocket? = null
  private var nsd: NsdManager? = null
  private var regListener: NsdManager.RegistrationListener? = null
  private var discListener: NsdManager.DiscoveryListener? = null

  // ---- listener --------------------------------------------------------------------------------------------
  fun start(port: Int, name: String, kind: String): Int {
    server?.let { return it.localPort }
    val ss = ServerSocket()
    ss.reuseAddress = true
    ss.bind(InetSocketAddress(port))
    server = ss
    pool.execute {
      while (!ss.isClosed) {
        val s = try { ss.accept() } catch (e: Exception) { break }
        pool.execute { handle(s) }
      }
    }
    startNsd(port, name, kind)
    return ss.localPort
  }

  fun stop() {
    try { server?.close() } catch (_: Exception) {}
    server = null
    try { regListener?.let { nsd?.unregisterService(it) } } catch (_: Exception) {}
    try { discListener?.let { nsd?.stopServiceDiscovery(it) } } catch (_: Exception) {}
    regListener = null
    discListener = null
    peers.clear()
  }

  private fun readLine(inp: InputStream): String? {
    val out = ByteArrayOutputStream()
    while (true) {
      val b = inp.read()
      if (b < 0) return if (out.size() == 0) null else out.toString("UTF-8")
      if (b == '\n'.code) return out.toString("UTF-8").trimEnd('\r')
      out.write(b)
      if (out.size() > 8192) return null
    }
  }

  private fun handle(s: Socket) {
    s.soTimeout = 10_000
    try {
      val inp = BufferedInputStream(s.getInputStream())
      val first = readLine(inp) ?: return
      val parts = first.split(" ")
      val method = parts.getOrElse(0) { "" }
      val path = parts.getOrElse(1) { "/" }
      val headers = JSONObject()
      while (true) {
        val h = readLine(inp) ?: return
        if (h.isEmpty()) break
        val i = h.indexOf(':')
        if (i > 0) headers.put(h.substring(0, i).trim().lowercase(), h.substring(i + 1).trim())
        if (headers.length() > 64) return
      }
      val len = headers.optString("content-length", "0").toIntOrNull() ?: 0
      if (len > 1_000_000) return write(s, Reply(413, "text/plain", "too large".toByteArray()))
      val body = ByteArray(len)
      var got = 0
      while (got < len) { val n = inp.read(body, got, len - got); if (n < 0) break; got += n }
      val id = nextId.getAndIncrement()
      val q = LinkedBlockingQueue<Reply>(1)
      pending[id] = q
      val req = JSONObject().put("id", id).put("method", method).put("path", path).put("headers", headers)
        .put("body", String(body, Charsets.UTF_8)).put("remote", s.inetAddress?.hostAddress ?: "")
      emit("lan-request", req.toString())
      val reply = q.poll(30, TimeUnit.SECONDS) ?: Reply(504, "text/plain", "the app did not answer".toByteArray())
      pending.remove(id)
      write(s, reply)
    } catch (_: Exception) {
    } finally {
      try { s.close() } catch (_: Exception) {}
    }
  }

  private fun write(s: Socket, r: Reply) {
    val head = "HTTP/1.1 ${r.status} X\r\nContent-Type: ${r.type}\r\nContent-Length: ${r.body.size}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n"
    val out = s.getOutputStream()
    out.write(head.toByteArray())
    out.write(r.body)
    out.flush()
  }

  fun respond(id: Long, status: Int, type: String, bodyB64: String) {
    pending[id]?.offer(Reply(status, type, Base64.decode(bodyB64, Base64.NO_WRAP)))
  }

  // ---- requests to other devices ---------------------------------------------------------------------------
  fun fetch(reqId: String, url: String, method: String, headersJson: String, body: String) {
    pool.execute {
      val out = JSONObject().put("reqId", reqId)
      try {
        val u = URI(url)
        if (u.scheme != "http") throw IllegalArgumentException("only http:// on the local network")
        val port = if (u.port > 0) u.port else 80
        Socket().use { s ->
          s.connect(InetSocketAddress(u.host, port), 5_000)
          s.soTimeout = 30_000
          val path = (u.rawPath ?: "/").ifEmpty { "/" } + (u.rawQuery?.let { "?$it" } ?: "")
          val bytes = body.toByteArray(Charsets.UTF_8)
          val sb = StringBuilder("$method $path HTTP/1.1\r\nHost: ${u.host}:$port\r\nConnection: close\r\nContent-Length: ${bytes.size}\r\n")
          val hs = JSONObject(headersJson)
          for (k in hs.keys()) sb.append("$k: ${hs.getString(k)}\r\n")
          sb.append("\r\n")
          val o = s.getOutputStream()
          o.write(sb.toString().toByteArray())
          o.write(bytes)
          o.flush()
          val inp = BufferedInputStream(s.getInputStream())
          val status = (readLine(inp) ?: "").split(" ").getOrElse(1) { "0" }.toIntOrNull() ?: 0
          var len = -1
          var chunked = false
          while (true) {
            val h = readLine(inp) ?: break
            if (h.isEmpty()) break
            val lh = h.lowercase()
            if (lh.startsWith("content-length:")) len = h.substringAfter(':').trim().toIntOrNull() ?: -1
            if (lh.startsWith("transfer-encoding:") && lh.contains("chunked")) chunked = true
          }
          val buf = ByteArrayOutputStream()
          val chunk = ByteArray(65536)
          if (chunked) {
            // chunked replies: "<hex size>\r\n<bytes>\r\n" … "0\r\n\r\n"
            while (true) {
              val size = (readLine(inp) ?: break).substringBefore(';').trim().toIntOrNull(16) ?: break
              if (size == 0) break
              var left = size
              while (left > 0) {
                val n = inp.read(chunk, 0, minOf(chunk.size, left))
                if (n < 0) break
                buf.write(chunk, 0, n)
                left -= n
              }
              readLine(inp) // the CRLF after each chunk
              if (buf.size() > 16_000_000) break
            }
          } else while (len < 0 || buf.size() < len) {
            val n = inp.read(chunk, 0, if (len < 0) chunk.size else minOf(chunk.size, len - buf.size()))
            if (n < 0) break
            buf.write(chunk, 0, n)
            if (buf.size() > 16_000_000) break
          }
          out.put("status", status).put("body_b64", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP))
        }
      } catch (e: Exception) {
        out.put("error", e.message ?: e.javaClass.simpleName)
      }
      emit("lan-fetch", out.toString())
    }
  }

  // ---- Bonjour (NSD) ---------------------------------------------------------------------------------------
  private fun startNsd(port: Int, name: String, kind: String) {
    val m = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
    nsd = m
    val info = NsdServiceInfo().apply {
      serviceName = name
      serviceType = "_reader._tcp."
      setPort(port)
      setAttribute("kind", kind)
      setAttribute("device", name)
    }
    val reg = object : NsdManager.RegistrationListener {
      override fun onServiceRegistered(i: NsdServiceInfo) {}
      override fun onRegistrationFailed(i: NsdServiceInfo, e: Int) {}
      override fun onServiceUnregistered(i: NsdServiceInfo) {}
      override fun onUnregistrationFailed(i: NsdServiceInfo, e: Int) {}
    }
    regListener = reg
    try { m.registerService(info, NsdManager.PROTOCOL_DNS_SD, reg) } catch (_: Exception) {}
    val disc = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(t: String) {}
      override fun onDiscoveryStopped(t: String) {}
      override fun onStartDiscoveryFailed(t: String, e: Int) {}
      override fun onStopDiscoveryFailed(t: String, e: Int) {}
      override fun onServiceLost(i: NsdServiceInfo) { peers.remove(i.serviceName) }
      @Suppress("DEPRECATION")
      override fun onServiceFound(i: NsdServiceInfo) {
        if (i.serviceName == name) return
        try {
          m.resolveService(i, object : NsdManager.ResolveListener {
            override fun onResolveFailed(x: NsdServiceInfo, e: Int) {}
            override fun onServiceResolved(r: NsdServiceInfo) {
              val dev = r.attributes["device"]?.let { String(it) } ?: r.serviceName
              val k = r.attributes["kind"]?.let { String(it) } ?: ""
              val addr = r.host?.hostAddress ?: return
              peers[dev] = JSONObject().put("name", dev).put("kind", k).put("addresses", JSONArray().put(addr)).put("port", r.port)
            }
          })
        } catch (_: Exception) {}
      }
    }
    discListener = disc
    try { m.discoverServices("_reader._tcp.", NsdManager.PROTOCOL_DNS_SD, disc) } catch (_: Exception) {}
  }

  fun peers(): String = JSONArray(peers.values.toList()).toString()
}
