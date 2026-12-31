package com.roost.browser

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import android.view.View
import android.view.MotionEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebResourceResponse
import android.webkit.WebViewClient
import android.util.Base64
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import android.widget.FrameLayout
import androidx.activity.result.ActivityResult
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.webkit.ProxyConfig
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.io.BufferedReader
import java.io.StringReader
import java.lang.reflect.Proxy as JavaProxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor

@CapacitorPlugin(name = "RoostNative")
class RoostNativePlugin : Plugin() {

    private data class TabView(val id: String, val webView: WebView, var faviconDataUrl: String? = null, val isPrivate: Boolean = false)

    private val tabs = ConcurrentHashMap<String, TabView>()
    private val seenStreams = ConcurrentHashMap<String, Long>()
    private val lastUrlByTab = ConcurrentHashMap<String, String>()
    private val lastChromeTapByTab = ConcurrentHashMap<String, Long>()

    private fun notifySafe(event: String, data: JSObject) {
        try {
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
                notifyListeners(event, data)
            } else {
                activity.runOnUiThread { notifyListeners(event, data) }
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "notifySafe $event failed", e)
        }
    }


    @Volatile private var isNativeFullscreen = false

    @Volatile private var mixedContent = true
    @Volatile private var ignoreCertErrors = false
    @Volatile private var autoplayEnabled = true
    @Volatile private var keepAwakeEnabled = false
    @Volatile private var customUserAgent: String? = null

    @Volatile private var proxyMode: String = "off"
    @Volatile private var proxyHost: String = ""
    @Volatile private var proxyPort: Int = 0
    @Volatile private var proxyTls: Boolean = false

    private var wgBackend: GoBackend? = null
    @Volatile private var wgConnected: Boolean = false
    private var pendingWgConfigText: String? = null

    @Volatile private var blockAdsEnabled = false

    private var backCallbackRegistered = false
    @Volatile private var lastShownTabId: String? = null
    private val lastSiteNotifyByTab = ConcurrentHashMap<String, Long>()

    // Le shell web signale si l'app est au premier plan : les notifications
    // de sites partent alors en bloc flottant interne plutôt qu'en
    // notification système.
    @Volatile private var appVisible = true

    @PluginMethod
    fun getNativeInfo(call: PluginCall) {
        val ret = JSObject()
        var version = ""
        try {
            val pi = context.packageManager.getPackageInfo(context.packageName, 0)
            version = pi.versionName ?: ""
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "getNativeInfo failed", e)
        }
        ret.put("versionName", version)
        call.resolve(ret)
    }

    @PluginMethod
    fun setAppVisible(call: PluginCall) {
        appVisible = call.getBoolean("visible") ?: true
        call.resolve()
    }

    private val adHostPatterns = listOf(
        "doubleclick.net", "googlesyndication.com", "googleadservices.com",
        "googletagmanager.com", "adservice.google.", "pagead2.googlesyndication.com",
        "amazon-adsystem.com", "adnxs.com", "adsrvr.org", "pubmatic.com",
        "rubiconproject.com", "taboola.com", "outbrain.com", "criteo.com",
        "scorecardresearch.com", "analytics.google.com", "graph.facebook.com/tr",
        "bat.bing.com", "ads.yahoo.com", "smartadserver.com", "adform.net",
        "thetradedesk.net", "quantserve.com", "quantcast.com", "moatads.com",
        "adsafeprotected.com", "ads.twitter.com", "ads.linkedin.com",
        "snap.licdn.com", "hotjar.com", "segment.com", "mixpanel.com",
        "amplitude.com", "fullstory.com", "clarity.ms", "mc.yandex.ru",
        "adsystem", "adservice", "adsbygoogle", "popads.net", "popcash.net",
        "exoclicks.com", "juicyads.com", "adsterra.com", "hilltopads.com",
        "propellerads.com", "monetag.com", "infolinks.com", "media.net",
        "buysellads.com", "zedo.com", "revcontent.com", "adskeeper.com",
        "mgid.com", "adcash.com", "evadav.com", "richpush.com", "streamableads"
    )

    // --- Bloqueur de pub réseau (liste EasyList intégrée, assets) ---
    @Volatile private var adHostsCache: Set<String>? = null

    private fun adHostsSet(): Set<String>? {
        adHostsCache?.let { return it }
        synchronized(this) {
            adHostsCache?.let { return it }
            val loaded: Set<String>? = try {
                val stream = activity.assets.open("adblock_hosts.txt")
                stream.bufferedReader().useLines { lines ->
                    lines.map { it.trim() }.filter { it.isNotEmpty() }.toCollection(HashSet())
                }
            } catch (e: Exception) {
                android.util.Log.w("RoostNative", "adblock_hosts load failed", e)
                null
            }
            adHostsCache = loaded
            return loaded
        }
    }

    private fun isAdHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val set = adHostsSet() ?: return false
        var h = host.lowercase()
        while (true) {
            if (set.contains(h)) return true
            val idx = h.indexOf('.')
            if (idx < 0) return false
            h = h.substring(idx + 1)
        }
    }

    // Hôtes « de confiance » de la session : domaines des pages ouvertes et
    // hôtes ayant servi un flux. Le bloqueur pub ne doit jamais couper
    // l'infrastructure d'un site ouvert (EPG, lecteur, segments).
    private val trustedHosts = mutableSetOf<String>()

    private fun rememberTrustedHost(host: String?) {
        val h = host?.lowercase()?.takeIf { it.isNotBlank() } ?: return
        synchronized(trustedHosts) {
            trustedHosts.add(h)
            while (trustedHosts.size > 128) {
                val it = trustedHosts.iterator()
                if (it.hasNext()) {
                    it.next()
                    it.remove()
                } else break
            }
        }
    }

    private fun isTrustedHost(host: String?): Boolean {
        val h = host?.lowercase()?.takeIf { it.isNotBlank() } ?: return false
        return synchronized(trustedHosts) {
            trustedHosts.any { known ->
                h == known || h.endsWith(".$known") || known.endsWith(".$h")
            }
        }
    }

    private fun isPlaylistPath(path: String?): Boolean {
        val p = path?.lowercase() ?: return false
        return p.endsWith(".m3u8") || p.endsWith(".mpd")
    }

    // --- Proxy de flux média (sites mHub/IPTV : flux http dans pages https) ---
    // La WebView refuse les flux http sur les pages https (contenu mixte ou
    // directives CSP des sites qui forcent le https). On télécharge le flux
    // nous-mêmes et on le sert au lecteur du site comme réponse locale :
    // le navigateur ne bloque plus rien et le lecteur démarre.
    private val mediaExtensions = listOf(
        ".m3u8", ".mpd", ".mp4", ".m4v", ".m4s", ".ts", ".aac", ".mp3",
        ".webm", ".mov", ".mkv", ".m4a", ".ogg", ".wav", ".flac"
    )

    private fun isMediaRequest(request: android.webkit.WebResourceRequest): Boolean {
        val path = (request.url?.path ?: return false).lowercase()
        if (mediaExtensions.any { path.endsWith(it) }) return true
        val accept = request.requestHeaders?.get("Accept")?.lowercase() ?: ""
        return accept.contains("video/") ||
            accept.contains("application/vnd.apple.mpegurl") ||
            accept.contains("application/x-mpegurl") ||
            accept.contains("application/dash+xml")
    }

    private fun interceptMedia(request: android.webkit.WebResourceRequest): android.webkit.WebResourceResponse? {
        if (!isMediaRequest(request)) {
            // Segments sans extension (CDN HLS des sites type mHub) : même
            // hôte qu'une playlist déjà vue = flux probable, on proxe aussi
            // (sauf documents/scripts/styles/images évidents, laissés au
            // navigateur).
            val path = request.url?.path?.lowercase() ?: return null
            if (!isTrustedHost(request.url?.host)) return null
            val denied = listOf(
                ".html", ".htm", ".js", ".mjs", ".css", ".png", ".jpg", ".jpeg",
                ".gif", ".svg", ".webp", ".ico", ".woff", ".woff2", ".json"
            )
            if (denied.any { path.endsWith(it) }) return null
        }
        val method = request.method?.uppercase()
        if (method != null && method != "GET" && method != "HEAD") return null
        val urlObj = request.url ?: return null
        val urlStr = urlObj.toString()
        fetchMedia(urlStr, request)?.let { return it }
        // Le site a peut-être forcé le https (CSP upgrade-insecure-requests)
        // sur un serveur http seul : retenter la même adresse en http.
        if (urlObj.scheme == "https") {
            return fetchMedia("http" + urlStr.substring(5), request)
        }
        return null
    }

    private fun fetchMedia(
        urlStr: String,
        request: android.webkit.WebResourceRequest
    ): android.webkit.WebResourceResponse? {
        var conn: java.net.HttpURLConnection? = null
        return try {
            val c = java.net.URL(urlStr).openConnection() as java.net.HttpURLConnection
            conn = c
            c.instanceFollowRedirects = true
            c.useCaches = false
            c.connectTimeout = 8000
            c.readTimeout = 30000
            val method = request.method?.uppercase() ?: "GET"
            c.requestMethod = if (method == "HEAD") "HEAD" else "GET"
            request.requestHeaders?.forEach { (k, v) ->
                if (!k.equals("Host", true) && !k.equals("Content-Length", true) &&
                    !k.equals("Connection", true)
                ) {
                    try {
                        c.setRequestProperty(k, v)
                    } catch (e: Exception) {
                    }
                }
            }
            if (c.getRequestProperty("User-Agent") == null) {
                customUserAgent?.let { c.setRequestProperty("User-Agent", it) }
            }
            if (c.getRequestProperty("Cookie") == null) {
                try {
                    val cookie = android.webkit.CookieManager.getInstance().getCookie(urlStr)
                    if (!cookie.isNullOrBlank()) c.setRequestProperty("Cookie", cookie)
                } catch (e: Exception) {
                }
            }
            val code = c.responseCode
            if (code >= 400) {
                try {
                    c.errorStream?.close()
                } catch (e: Exception) {
                }
                c.disconnect()
                conn = null
                return null
            }
            val stream = c.inputStream
            val mime = c.contentType?.split(';')?.firstOrNull()?.trim()?.lowercase()
                ?: mimeFromExtension(urlStr)
            val encoding =
                if (mime.startsWith("text/") || mime.contains("mpegurl")) "UTF-8" else null
            val headers = mutableMapOf<String, String>()
            for ((k, values) in c.headerFields) {
                if (k == null) continue
                val lk = k.lowercase()
                if (lk == "transfer-encoding" || lk == "connection") continue
                headers[k] = values.joinToString(", ")
            }
            android.webkit.WebResourceResponse(
                mime, encoding, code, c.responseMessage ?: "", headers, stream
            )
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "media passthrough failed for $urlStr", e)
            try {
                conn?.disconnect()
            } catch (e2: Exception) {
            }
            null
        }
    }

    private fun mimeFromExtension(urlStr: String): String {
        val path = urlStr.substringBefore('?').lowercase()
        return when {
            path.endsWith(".m3u8") -> "application/vnd.apple.mpegurl"
            path.endsWith(".mpd") -> "application/dash+xml"
            path.endsWith(".ts") -> "video/mp2t"
            path.endsWith(".mp4") || path.endsWith(".m4v") -> "video/mp4"
            path.endsWith(".webm") -> "video/webm"
            path.endsWith(".mp3") -> "audio/mpeg"
            path.endsWith(".aac") -> "audio/aac"
            path.endsWith(".m4a") -> "audio/mp4"
            path.endsWith(".ogg") -> "audio/ogg"
            else -> "application/octet-stream"
        }
    }

    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    @Volatile private var fullscreenTabId: String? = null

    private val wgTunnel = object : Tunnel {
        override fun getName(): String = "roost"
        override fun onStateChange(newState: Tunnel.State) {
            wgConnected = newState == Tunnel.State.UP
            notifyListeners("tunnelStatus", tunnelStatus(wgConnected, "wireguard",
                if (wgConnected) "Tunnel WireGuard actif" else "Tunnel WireGuard arrêté"))
        }
    }

    private fun isTelevision(): Boolean {
        try {
            val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
            if (uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) return true
        } catch (e: Exception) {
        }
        return try {
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
        } catch (e: Exception) {
            false
        }
    }

    private fun hardenWebView(wv: WebView) {
        try {
            wv.setBackgroundColor(Color.parseColor("#0b0e17"))
        } catch (e: Exception) {
        }
        if (isTelevision()) {
            try {
                wv.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
            } catch (e: Exception) {
            }
        }
    }

    private fun showFullscreen(view: View, callback: WebChromeClient.CustomViewCallback?) {
        hideFullscreen()
        fullscreenView = view
        fullscreenCallback = callback
        try {
            val frame = activity.window.decorView as? ViewGroup
            frame?.addView(
                view,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            view.bringToFront()
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "showFullscreen failed", e)
        }
        isNativeFullscreen = true
    }

    private fun hideFullscreen(notifyId: String? = null) {
        val wasFullscreen = fullscreenView != null || isNativeFullscreen
        try {
            fullscreenView?.let { (it.parent as? ViewGroup)?.removeView(it) }
        } catch (e: Exception) {
        }
        fullscreenView = null
        try {
            fullscreenCallback?.onCustomViewHidden()
        } catch (e: Exception) {
        }
        fullscreenCallback = null
        fullscreenTabId = null
        isNativeFullscreen = false
        restoreSystemBars()
        if (wasFullscreen && notifyId != null) {
            val o = JSObject(); o.put("id", notifyId)
            notifySafe("fullscreenExit", o)
        }
    }

    private fun hideFullscreenIfOwner(id: String) {
        if (fullscreenTabId == id) hideFullscreen(id)
    }

    private fun restoreSystemBars() {
        try {
            val decor = activity?.window?.decorView ?: return
            @Suppress("DEPRECATION")
            decor.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "restoreSystemBars failed", e)
        }
    }

    override fun load() {
        super.load()
        try {
            val bridgeWebView = bridge.webView
            applyBaseSettings(bridgeWebView.settings, forBridgeUi = true)
            hardenWebView(bridgeWebView)
            val client = object : BridgeWebViewClient(bridge) {
                override fun onReceivedSslError(
                    view: WebView?,
                    handler: SslErrorHandler?,
                    error: SslError?
                ) {
                    if (ignoreCertErrors) handler?.proceed() else super.onReceivedSslError(view, handler, error)
                }
            }
            bridge.setWebViewClient(client)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "configure bridge webview failed", e)
        }
        applyKeepAwakeFlag()
    }

    private fun pauseTabMedia(wv: WebView) {
        try {
            wv.evaluateJavascript(
                "(function(){try{document.querySelectorAll('video,audio').forEach(function(m){m.pause()})}catch(e){}})()",
                null
            )
        } catch (e: Exception) {
        }
    }

    override fun handleOnPause() {
        super.handleOnPause()
        for (tab in tabs.values) {
            pauseTabMedia(tab.webView)
            try {
                tab.webView.onPause()
            } catch (e: Exception) {
            }
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        for (tab in tabs.values) {
            try {
                tab.webView.onResume()
            } catch (e: Exception) {
            }
        }
    }


    @PluginMethod
    fun configureWebView(call: PluginCall) {
        mixedContent = call.getBoolean("mixedContent", true) ?: true
        ignoreCertErrors = call.getBoolean("ignoreCertificateErrors", false) ?: false
        autoplayEnabled = call.getBoolean("autoplay", true) ?: true
        keepAwakeEnabled = call.getBoolean("keepAwake", false) ?: false
        customUserAgent = call.getString("userAgent")?.takeIf { it.isNotBlank() }
        blockAdsEnabled = call.getBoolean("blockAds", false) ?: false
        if (blockAdsEnabled) {
            // Précharge la liste EasyList en arrière-plan (54k domaines).
            try {
                Thread { adHostsSet() }.start()
            } catch (e: Exception) {
            }
        }

        activity.runOnUiThread {
            try {
                applyBaseSettings(bridge.webView.settings, forBridgeUi = true)
            } catch (e: Exception) {
                android.util.Log.w("RoostNative", "apply settings to bridge webview", e)
            }
            for (tab in tabs.values) {
                applyBaseSettings(tab.webView.settings)
            }
            applyKeepAwakeFlag()
        }
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun setKeepAwake(call: PluginCall) {
        keepAwakeEnabled = call.getBoolean("on", false) ?: false
        applyKeepAwakeFlag()
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    private fun applyKeepAwakeFlag() {
        val act = activity ?: return
        act.runOnUiThread {
            if (keepAwakeEnabled) {
                act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun applyBaseSettings(s: WebSettings, forBridgeUi: Boolean = false) {
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.allowFileAccess = true
        s.allowContentAccess = true
        if (forBridgeUi) {
            s.loadWithOverviewMode = false
            s.useWideViewPort = false
        } else {
            s.loadWithOverviewMode = true
            s.useWideViewPort = true
        }
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.cacheMode = WebSettings.LOAD_DEFAULT
        s.textZoom = 100
        s.mediaPlaybackRequiresUserGesture = !autoplayEnabled
        // Contenu mixte HTTP/HTTPS : autorisé si le réglage utilisateur est
        // actif (défaut), sinon mode compatibilité du système.
        @Suppress("DEPRECATION")
        s.mixedContentMode =
            if (mixedContent) WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            else WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        customUserAgent?.let { s.userAgentString = it }
        try {
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(bridge.webView, true)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "cookies", e)
        }
    }


    @PluginMethod
    fun setProxy(call: PluginCall) {
        proxyMode = call.getString("mode", "off") ?: "off"
        proxyHost = call.getString("host", "") ?: ""
        proxyPort = call.getInt("port", 0) ?: 0
        proxyTls = call.getBoolean("tls", false) ?: false

        activity.runOnUiThread {
            val ok = applyProxyToWebView(bridge.webView)
            for (tab in tabs.values) applyProxyToWebView(tab.webView)
            val status = when {
                proxyMode == "off" -> tunnelStatus(false, "off", "Tunnel désactivé")
                !ok -> tunnelStatus(false, proxyMode,
                    "Proxy non appliqué : WebView trop ancienne ou mode non pris en charge (Android 12+ recommandé).")
                proxyMode == "relay" -> tunnelStatus(true, "relay",
                    "Relais ROOST $proxyHost:$proxyPort (proxy local)")
                else -> tunnelStatus(true, proxyMode,
                    "Proxy $proxyMode $proxyHost:$proxyPort")
            }
            notifyListeners("tunnelStatus", status)
            call.resolve(status)
        }
    }

    private fun proxyRule(): String? {
        if (proxyHost.isBlank() || proxyPort <= 0) return null
        return when (proxyMode) {
            "http" -> "http://$proxyHost:$proxyPort"
            "socks5" -> "socks5://$proxyHost:$proxyPort"
            "relay" -> "${if (proxyTls) "https" else "http"}://$proxyHost:$proxyPort"
            else -> null
        }
    }

    private fun invokeProxyMethod(name: String, webView: WebView, config: ProxyConfig?): Boolean {
        val executor = Executor { r -> r.run() }
        val candidateClasses = listOf(
            WebViewCompat::class.java,
            try { Class.forName("androidx.webkit.ProxyController") } catch (e: Exception) { null }
        ).filterNotNull()
        for (cls in candidateClasses) {
            val targets = mutableListOf<Pair<Any?, java.lang.reflect.Method>>()
            for (m in cls.methods.filter { it.name == name }) {
                if (java.lang.reflect.Modifier.isStatic(m.modifiers)) {
                    targets.add(null to m)
                } else {
                    try {
                        val getInstance = cls.methods.firstOrNull {
                            it.name == "getInstance" && it.parameterCount == 0
                        }
                        val instance = getInstance?.invoke(null)
                        if (instance != null) targets.add(instance to m)
                    } catch (e: Exception) {
                    }
                }
            }
            for ((receiver, method) in targets) {
                try {
                    val args = method.parameterTypes.map { param ->
                        when {
                            WebView::class.java.isAssignableFrom(param) -> webView
                            config != null && param == ProxyConfig::class.java -> config
                            param == Executor::class.java -> executor
                            param.isInterface -> JavaProxy.newProxyInstance(
                                param.classLoader, arrayOf(param)
                            ) { _, _, _ -> null }
                            else -> null
                        }
                    }.toTypedArray()
                    method.invoke(receiver, *args)
                    return true
                } catch (e: Exception) {
                    android.util.Log.w("RoostNative", "proxy $name via ${cls.simpleName} failed", e)
                }
            }
        }
        return false
    }

    private fun invokeProxyOverride(webView: WebView, config: ProxyConfig): Boolean =
        invokeProxyMethod("setProxyOverride", webView, config)

    private fun clearProxyOverride(webView: WebView): Boolean =
        invokeProxyMethod("clearProxyOverride", webView, null)

    private fun applyProxyToWebView(webView: WebView): Boolean {
        return try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
                return false
            }
            val rule = proxyRule()
            if (rule == null) {
                if (clearProxyOverride(webView)) {
                    return true
                }
                return invokeProxyOverride(webView, ProxyConfig.Builder().build())
            }
            val config = ProxyConfig.Builder().addProxyRule(rule).build()
            invokeProxyOverride(webView, config)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "proxy override failed", e)
            false
        }
    }


    @PluginMethod
    fun startWireGuard(call: PluginCall) {
        val configText = call.getString("config", "") ?: ""
        if (configText.isBlank()) {
            call.resolve(tunnelStatus(false, "wireguard", "WireGuard : configuration .conf manquante"))
            return
        }
        pendingWgConfigText = configText
        val prepareIntent = try {
            android.net.VpnService.prepare(context)
        } catch (e: Exception) {
            null
        }
        if (prepareIntent != null) {
            startActivityForResult(call, prepareIntent, "vpnPermissionResult")
        } else {
            doStartWireGuard(call, configText)
        }
    }

    @ActivityCallback
    fun vpnPermissionResult(call: PluginCall, result: ActivityResult) {
        val configText = pendingWgConfigText
        if (result.resultCode == Activity.RESULT_OK && configText != null) {
            doStartWireGuard(call, configText)
        } else {
            pendingWgConfigText = null
            call.resolve(tunnelStatus(false, "wireguard", "WireGuard : autorisation VPN refusée"))
        }
    }

    private fun doStartWireGuard(call: PluginCall, configText: String) {
        try {
            val config = Config.parse(BufferedReader(StringReader(configText)))
            val backend = wgBackend ?: GoBackend(context).also { wgBackend = it }
            backend.setState(wgTunnel, Tunnel.State.UP, config)
            wgConnected = true
            pendingWgConfigText = null
            val status = tunnelStatus(true, "wireguard", "Tunnel WireGuard actif")
            notifyListeners("tunnelStatus", status)
            call.resolve(status)
        } catch (e: Exception) {
            android.util.Log.e("RoostNative", "WireGuard start failed", e)
            pendingWgConfigText = null
            call.resolve(tunnelStatus(false, "wireguard",
                "WireGuard : ${e.message ?: "erreur inconnue"}"))
        }
    }

    @PluginMethod
    fun stopWireGuard(call: PluginCall) {
        try {
            wgBackend?.setState(wgTunnel, Tunnel.State.DOWN, null)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "WireGuard stop", e)
        }
        wgConnected = false
        val status = tunnelStatus(false, "wireguard", "Tunnel WireGuard arrêté")
        notifyListeners("tunnelStatus", status)
        call.resolve(status)
    }

    @PluginMethod
    fun getTunnelStatus(call: PluginCall) {
        val status = when {
            wgConnected -> tunnelStatus(true, "wireguard", "Tunnel WireGuard actif")
            proxyMode != "off" -> tunnelStatus(true, proxyMode, "Proxy $proxyMode $proxyHost:$proxyPort")
            else -> tunnelStatus(false, "off", "Tunnel désactivé")
        }
        call.resolve(status)
    }

    private fun tunnelStatus(connected: Boolean, mode: String, detail: String): JSObject {
        val o = JSObject()
        o.put("connected", connected)
        o.put("mode", mode)
        o.put("detail", detail)
        return o
    }


    // Shim window.Notification : les WebViews Android ne gèrent pas les
    // notifications des sites (ex. cloche programme des sites IPTV).
    // On remplace l'API par un relais vers les notifications système.
    private val notifyShimScript =
        "(function(){try{if(window.__roostNotifyShim)return;window.__roostNotifyShim=true;" +
            "var bridge=window.__RoostNotify;if(!bridge||!bridge.post)return;" +
            "function RN(title,options){var o=options||{};this.title=title||'';this.body=o.body||'';" +
            "try{bridge.post(this.title,this.body,o.icon||'',location.href);}catch(e){}" +
            "var s=this;setTimeout(function(){try{if(s.onshow)s.onshow();}catch(e){}},0);}" +
            "RN.permission='granted';" +
            "RN.requestPermission=function(cb){if(typeof cb==='function'){try{cb('granted');}catch(e){}}" +
            "return Promise.resolve('granted');};" +
            "RN.maxActions=0;window.Notification=RN;" +
            // Les sites IPTV passent souvent par le Service Worker :
            // on intercepte aussi showNotification() des registrations.
            "try{if(window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype&&!ServiceWorkerRegistration.prototype.__roostPatched){" +
            "ServiceWorkerRegistration.prototype.__roostPatched=true;" +
            "ServiceWorkerRegistration.prototype.showNotification=function(title,options){var o=options||{};" +
            "try{bridge.post(title||'',o.body||'',o.icon||'',location.href);}catch(e){}return Promise.resolve();};}catch(e){}" +
            "}catch(e){}})();"

    inner class NotifyBridge(private val tabId: String) {
        @android.webkit.JavascriptInterface
        fun post(title: String?, body: String?, icon: String?, pageUrl: String?) {
            val t = (title ?: "").trim().take(200)
            if (t.isEmpty()) return
            val now = System.currentTimeMillis()
            val last = lastSiteNotifyByTab[tabId] ?: 0L
            if (now - last < 1500L) return
            lastSiteNotifyByTab[tabId] = now
            val b = (body ?: "").trim().take(300)
            val p = (pageUrl ?: "").trim().take(2000)
            try {
                if (appVisible) {
                    // App au premier plan : bloc flottant dans le shell web,
                    // pas de notification système en double.
                    val o = JSObject()
                    o.put("title", t)
                    o.put("body", b)
                    o.put("pageUrl", p)
                    o.put("tabId", tabId)
                    notifySafe("siteNotification", o)
                } else {
                    activity?.runOnUiThread {
                        AlarmSupport.showNotification(
                            context,
                            ("site:" + tabId + t + b).hashCode(),
                            t,
                            b,
                            null,
                            p.ifBlank { null }
                        )
                    }
                }
            } catch (e: Exception) {
                android.util.Log.w("RoostNative", "site notify failed", e)
            }
        }
    }

    private fun tabChromeClient(id: String): WebChromeClient {
        return object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                notifyTab(id)
            }

            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                notifyTab(id, loading = newProgress in 1..99)
            }

            override fun onShowCustomView(customView: View?, callback: WebChromeClient.CustomViewCallback?) {
                super.onShowCustomView(customView, callback)
                if (customView != null) showFullscreen(customView, callback)
                fullscreenTabId = id
                val o = JSObject(); o.put("id", id)
                notifySafe("fullscreenEnter", o)
            }

            override fun onHideCustomView() {
                super.onHideCustomView()
                hideFullscreen(id)
            }

            override fun onReceivedIcon(view: WebView?, icon: android.graphics.Bitmap?) {
                super.onReceivedIcon(view, icon)
                if (icon != null) {
                    try {
                        val stream = ByteArrayOutputStream()
                        icon.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, stream)
                        val dataUrl = "data:image/png;base64," +
                            Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
                        tabs[id]?.faviconDataUrl = dataUrl
                        notifyTab(id)
                    } catch (e: Exception) {
                        android.util.Log.w("RoostNative", "favicon capture failed", e)
                    }
                }
            }
        }
    }

    private fun installChromeTapListener(wv: WebView, id: String) {
        try {
            var pinchBlocked = false
            wv.setOnTouchListener { _, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        pinchBlocked = false
                        // Pas de pull-to-refresh : le rechargement se fait
                        // uniquement via le bouton dédié de la barre d'outils.
                        val now = System.currentTimeMillis()
                        val last = lastChromeTapByTab[id] ?: 0L
                        if (now - last > 800) {
                            lastChromeTapByTab[id] = now
                            val o = JSObject(); o.put("id", id)
                            notifySafe("chromeTap", o)
                        }
                        false
                    }
                    MotionEvent.ACTION_POINTER_DOWN -> {
                        pinchBlocked = true
                        true
                    }
                    MotionEvent.ACTION_MOVE -> pinchBlocked
                    MotionEvent.ACTION_POINTER_UP -> pinchBlocked
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        val wasBlocked = pinchBlocked
                        pinchBlocked = false
                        wasBlocked
                    }
                    else -> pinchBlocked
                }
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "chrome tap listener failed", e)
        }
    }

    private fun buildTabView(id: String, url: String, isPrivate: Boolean): TabView {
        val webView = WebView(activity)
        applyBaseSettings(webView.settings)
        hardenWebView(webView)
        if (isPrivate) {
            webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
        }
        try {
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        } catch (e: Exception) {
        }
        webView.webViewClient = tabClient(id)
        webView.webChromeClient = tabChromeClient(id)
        installChromeTapListener(webView, id)
        webView.setDownloadListener(downloadListener(id))
        try {
            webView.addJavascriptInterface(NotifyBridge(id), "__RoostNotify")
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "notify bridge failed", e)
        }
        webView.visibility = View.GONE
        val frame = activity.window.decorView as? ViewGroup
        frame?.addView(webView)
        val tabView = TabView(id, webView, isPrivate = isPrivate)
        tabs[id] = tabView
        applyProxyToWebView(webView)
        webView.loadUrl(url)
        return tabView
    }

    @PluginMethod
    fun createTab(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        val url = call.getString("url", "about:blank") ?: "about:blank"
        val x = (call.getDouble("x") ?: 0.0).toFloat()
        val y = (call.getDouble("y") ?: 0.0).toFloat()
        val w = (call.getDouble("width") ?: 0.0).toFloat()
        val h = (call.getDouble("height") ?: 0.0).toFloat()
        val isPrivate = call.getBoolean("private") ?: false

        activity.runOnUiThread {
            try {
            val tabView = buildTabView(id, url, isPrivate)
            setBounds(tabView.webView, x, y, w, h)
            val ret = JSObject(); ret.put("ok", true)
            call.resolve(ret)
            } catch (e: Exception) {
                android.util.Log.e("RoostNative", "createTab failed", e)
                val ret = JSObject()
                ret.put("ok", false)
                ret.put("error", e.message ?: "erreur inconnue")
                call.resolve(ret)
            }
        }
    }

    @PluginMethod
    fun showTab(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        val x = (call.getDouble("x") ?: 0.0).toFloat()
        val y = (call.getDouble("y") ?: 0.0).toFloat()
        val w = (call.getDouble("width") ?: 0.0).toFloat()
        val h = (call.getDouble("height") ?: 0.0).toFloat()
        activity.runOnUiThread {
            try {
            lastShownTabId = id
            // Plein écran vidéo actif sur CET onglet : ne surtout pas
            // remettre la vue de page devant la vue plein écran
            // (sinon écran noir, le contenu continue derrière).
            if (fullscreenView != null && fullscreenTabId == id) {
                tabs[id]?.let { setBounds(it.webView, x, y, w, h) }
                val ret2 = JSObject(); ret2.put("ok", true)
                call.resolve(ret2)
                return@runOnUiThread
            }
            if (fullscreenTabId != null && fullscreenTabId != id) {
                hideFullscreen(id)
            }
            if (!tabs.containsKey(id)) {
                buildTabView(id, lastUrlByTab[id] ?: "about:blank", false)
            }
            for ((tabId, tab) in tabs) {
                if (tabId == id) {
                    tab.webView.visibility = View.VISIBLE
                } else {
                    pauseTabMedia(tab.webView)
                    tab.webView.visibility = View.GONE
                }
            }
            tabs[id]?.let { tab ->
                setBounds(tab.webView, x, y, w, h)
                tab.webView.bringToFront()
                tab.webView.requestFocus()
            }
            val ret = JSObject(); ret.put("ok", true)
            call.resolve(ret)
            } catch (e: Exception) {
                android.util.Log.e("RoostNative", "showTab failed", e)
                val ret = JSObject()
                ret.put("ok", false)
                ret.put("error", e.message ?: "erreur inconnue")
                call.resolve(ret)
            }
        }
    }

    @PluginMethod
    fun hideTabs(call: PluginCall) {
        activity.runOnUiThread {
            fullscreenTabId?.let { hideFullscreen(it) }
            for (tab in tabs.values) {
                pauseTabMedia(tab.webView)
                tab.webView.visibility = View.GONE
            }
        }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun closeTab(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread {
            hideFullscreen(id)
            val tab = tabs.remove(id)
            tab?.let {
                if (it.isPrivate) {
                    try {
                        it.webView.clearCache(true)
                        it.webView.clearHistory()
                    } catch (e: Exception) {
                    }
                }
                (it.webView.parent as? ViewGroup)?.removeView(it.webView)
                it.webView.stopLoading()
                it.webView.destroy()
            }
        }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun navigateTab(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        val url = call.getString("url", "") ?: ""
        activity.runOnUiThread {
            try {
                hideFullscreenIfOwner(id)
                val existing = tabs[id]
                if (existing == null) {
                    buildTabView(id, url, false)
                } else {
                    existing.webView.loadUrl(url)
                }
            } catch (e: Exception) {
                android.util.Log.e("RoostNative", "navigateTab failed", e)
            }
        }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun tabBack(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread {
            hideFullscreenIfOwner(id)
            tabs[id]?.webView?.goBack()
        }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun tabForward(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread { tabs[id]?.webView?.goForward() }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun tabReload(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread { tabs[id]?.webView?.reload() }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    private fun setBounds(webView: WebView, xCss: Float, yCss: Float, wCss: Float, hCss: Float) {
        val density = webView.resources.displayMetrics.density
        var bridgeLeftPx = 0
        var bridgeTopPx = 0
        try {
            val decor = activity.window.decorView
            val bLoc = IntArray(2)
            bridge.webView.getLocationOnScreen(bLoc)
            val dLoc = IntArray(2)
            decor.getLocationOnScreen(dLoc)
            bridgeLeftPx = bLoc[0] - dLoc[0]
            bridgeTopPx = bLoc[1] - dLoc[1]
        } catch (e: Exception) {
        }
        val leftPx = bridgeLeftPx + (xCss * density).toInt()
        val topPx = bridgeTopPx + (yCss * density).toInt()
        var widthPx = (wCss * density).toInt()
        var heightPx = (hCss * density).toInt()
        if (wCss.isNaN() || hCss.isNaN() || wCss <= 0f || hCss <= 0f) {
            widthPx = 1
            heightPx = 1
        }
        val params = FrameLayout.LayoutParams(widthPx.coerceAtLeast(1), heightPx.coerceAtLeast(1))
        params.leftMargin = leftPx
        params.topMargin = topPx
        webView.layoutParams = params
    }

    private fun notifyTab(id: String, loading: Boolean? = null) {
        val tab = tabs[id] ?: return
        val wv = tab.webView
        wv.url?.let {
            if (it.isNotBlank() && it != "about:blank") lastUrlByTab[id] = it
        }
        val o = JSObject()
        o.put("id", id)
        val rawUrl = wv.url ?: ""
        o.put("url", if (rawUrl == "about:blank") (lastUrlByTab[id] ?: "") else rawUrl)
        o.put("title", wv.title ?: wv.url ?: "")
        o.put("loading", loading ?: wv.progress in 1..99)
        o.put("canGoBack", wv.canGoBack())
        o.put("canGoForward", wv.canGoForward())
        o.put("progress", wv.progress)
        o.put("private", tab.isPrivate)
        tab.faviconDataUrl?.let { o.put("favicon", it) }
        notifyListeners("tabUpdated", o)
    }

    private fun detectStream(url: String, pageUrl: String) {
        val clean = url.split('?')[0].split('#')[0].lowercase()
        val kind = when {
            clean.endsWith(".m3u8") -> "hls"
            clean.endsWith(".mpd") -> "dash"
            clean.endsWith(".mp3") || clean.endsWith(".m4a") ||
                clean.endsWith(".aac") || clean.endsWith(".flac") ||
                clean.endsWith(".opus") -> "audio"
            clean.endsWith(".mp4") || clean.endsWith(".webm") ||
                clean.endsWith(".mkv") || clean.endsWith(".mov") ||
                clean.endsWith(".m4v") || clean.endsWith(".ts") -> "video"
            else -> null
        } ?: return
        val now = System.currentTimeMillis()
        val last = seenStreams[url] ?: 0L
        if (now - last < 5000) return
        seenStreams[url] = now
        val o = JSObject()
        o.put("id", "stream-$now")
        o.put("url", url)
        o.put("pageUrl", pageUrl)
        o.put("kind", kind)
        o.put("detectedAt", now.toDouble())
        notifySafe("streamDetected", o)
    }

    private fun tabClient(id: String): WebViewClient {
        return object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrBlank() && url != "about:blank") lastUrlByTab[id] = url
                try {
                    view?.evaluateJavascript(notifyShimScript, null)
                } catch (e: Exception) {
                    android.util.Log.w("RoostNative", "notify shim inject failed", e)
                }
                notifyTab(id, loading = true)
            }
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                try {
                    view?.evaluateJavascript(notifyShimScript, null)
                } catch (e: Exception) {
                    android.util.Log.w("RoostNative", "notify shim inject failed", e)
                }
                notifyTab(id, loading = false)
            }
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                try {
                    view?.evaluateJavascript(notifyShimScript, null)
                } catch (e: Exception) {
                    android.util.Log.w("RoostNative", "notify shim inject failed", e)
                }
                notifyTab(id, loading = view?.progress in 1..99)
            }
            override fun onReceivedError(
                view: WebView?,
                request: android.webkit.WebResourceRequest?,
                error: android.webkit.WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    notifyTab(id, loading = false)
                    val o = JSObject()
                    o.put("id", id)
                    o.put("url", request.url?.toString() ?: view?.url ?: "")
                    o.put("description", error?.description?.toString() ?: "")
                    notifySafe("mainFrameError", o)
                }
            }
            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                if (ignoreCertErrors) handler?.proceed()
                else super.onReceivedSslError(view, handler, error)
            }
            override fun shouldInterceptRequest(
                view: WebView?,
                request: android.webkit.WebResourceRequest?
            ): android.webkit.WebResourceResponse? {
                try {
                    val req = request
                    val url = req?.url?.toString()
                    val host = req?.url?.host
                    val mainFrame = req?.isForMainFrame == true
                    val media = req != null && isMediaRequest(req)
                    val playlist = isPlaylistPath(req?.url?.path)
                    // Mémorise les hôtes de confiance AVANT de décider :
                    // domaine de la page ouverte + hôtes ayant servi un flux.
                    if (mainFrame || media) rememberTrustedHost(host)
                    try {
                        lastUrlByTab[id]?.let { android.net.Uri.parse(it).host }
                            ?.let { rememberTrustedHost(it) }
                    } catch (e: Exception) {
                    }
                    // Bloqueur pub : jamais sur la navigation principale, jamais
                    // sur l'infrastructure du site ouvert, jamais sur les
                    // playlists. Les motifs réseaux pub bloquent même les
                    // médias ; EasyList ne bloque que le non-média.
                    if (blockAdsEnabled && url != null && !mainFrame && !playlist &&
                        !isTrustedHost(host) &&
                        (adHostPatterns.any { url.contains(it) } || (!media && isAdHost(host)))
                    ) {
                        return WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))
                    }
                    if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                        detectStream(url, lastUrlByTab[id] ?: url)
                        // Flux média : téléchargé par ROOST et servi au lecteur
                        // du site (débloque les flux http des pages https, mHub…).
                        if (mixedContent && req != null && !mainFrame) {
                            interceptMedia(req)?.let { return it }
                        }
                    }
                } catch (e: Exception) {
                    android.util.Log.w("RoostNative", "shouldInterceptRequest failed", e)
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: android.webkit.RenderProcessGoneDetail?
            ): Boolean {
                android.util.Log.w("RoostNative", "RenderProcessGone tab=$id, recréation")
                try {
                    val tab = tabs[id]
                    val url = tab?.webView?.url?.takeIf { it != "about:blank" }
                        ?: lastUrlByTab[id] ?: "about:blank"
                    val oldParams = tab?.webView?.layoutParams
                    tab?.webView?.let {
                        (it.parent as? ViewGroup)?.removeView(it)
                        it.destroy()
                    }
                    val fresh = WebView(activity)
                    applyBaseSettings(fresh.settings)
                    hardenWebView(fresh)
                    fresh.webViewClient = tabClient(id)
                    fresh.webChromeClient = tabChromeClient(id)
                    installChromeTapListener(fresh, id)
                    fresh.setDownloadListener(downloadListener(id))
                    if (oldParams != null) {
                        fresh.layoutParams = oldParams
                    } else {
                        setBounds(fresh, 0f, 0f, 1f, 1f)
                    }
                    fresh.visibility = View.VISIBLE
                    val frame = activity.window.decorView as? ViewGroup
                    frame?.addView(fresh)
                    if (tab != null) {
                        tabs[id] = TabView(id, fresh, tab.faviconDataUrl, tab.isPrivate)
                        fresh.loadUrl(url)
                    }
                    applyProxyToWebView(fresh)
                } catch (e: Exception) {
                    android.util.Log.e("RoostNative", "RenderProcessGone recovery failed", e)
                }
                return true
            }
        }
    }

    private fun downloadListener(id: String): DownloadListener {
        return DownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            enqueueDownload(url, mimetype)
            val o = JSObject()
            o.put("id", "dl-$id-${System.currentTimeMillis()}")
            o.put("filename", guessFilename(url, contentDisposition))
            o.put("url", url)
            o.put("state", "progressing")
            o.put("received", 0.0)
            o.put("total", 0.0)
            o.put("startedAt", System.currentTimeMillis().toDouble())
            o.put("mime", mimetype ?: "")
            notifyListeners("downloadUpdated", o)
        }
    }

    private fun guessFilename(url: String, contentDisposition: String?): String {
        contentDisposition?.let {
            val match = Regex("filename=\"?([^\";]+)\"?").find(it)
            if (match != null) return match.groupValues[1]
        }
        val name = Uri.parse(url).lastPathSegment ?: "fichier"
        return if (name.isBlank()) "fichier" else name
    }

    private fun enqueueDownload(url: String, mimetype: String?) {
        try {
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val req = DownloadManager.Request(Uri.parse(url))
            req.setMimeType(mimetype)
            req.setTitle(guessFilename(url, null))
            req.setDescription("Téléchargé via ROOST")
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, guessFilename(url, null))
            dm.enqueue(req)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "enqueueDownload failed", e)
        }
    }

    /* ---------------- Retour système / navigation ---------------- */

    @PluginMethod
    fun registerOnBackPressed(call: PluginCall) {
        try {
            if (!backCallbackRegistered) {
                backCallbackRegistered = true
                activity.onBackPressedDispatcher.addCallback(
                    activity,
                    object : OnBackPressedCallback(true) {
                        override fun handleOnBackPressed() {
                            val act = activity ?: return
                            act.runOnUiThread {
                                try {
                                    val webView = bridge.webView
                                    if (webView == null) {
                                        backFallback(act)
                                        return@runOnUiThread
                                    }
                                    // Filet de sécurité : si le JS du shell ne
                                    // répond pas sous 400 ms (WebView occupée,
                                    // rechargement OTA…), repli natif plutôt
                                    // qu'une pression retour perdue.
                                    val answered =
                                        java.util.concurrent.atomic.AtomicBoolean(false)
                                    val timeoutHandler =
                                        android.os.Handler(android.os.Looper.getMainLooper())
                                    val timeoutRunnable = Runnable {
                                        if (answered.compareAndSet(false, true)) {
                                            backFallback(act)
                                        }
                                    }
                                    timeoutHandler.postDelayed(timeoutRunnable, 400)
                                    webView.evaluateJavascript(
                                        "window.__roostOnBack ? window.__roostOnBack() : 'missing'"
                                    ) { result ->
                                        if (!answered.compareAndSet(false, true)) {
                                            return@evaluateJavascript
                                        }
                                        timeoutHandler.removeCallbacks(timeoutRunnable)
                                        when (result) {
                                            "\"handled\"" -> Unit
                                            "\"quit\"" -> {
                                                // Double vérification : ne jamais quitter
                                                // l'app si la WebView visible affiche une
                                                // vraie page (l'état JS peut être périmé).
                                                val wv = visibleTabWebView()
                                                val u = wv?.url ?: ""
                                                if (
                                                    wv != null &&
                                                    (u.startsWith("http://") || u.startsWith("https://"))
                                                ) {
                                                    emitBackAtRoot(wv, u)
                                                } else {
                                                    act.finishAffinity()
                                                }
                                            }
                                            else -> backFallback(act)
                                        }
                                    }
                                } catch (e: Exception) {
                                    android.util.Log.w("RoostNative", "back bridge failed", e)
                                    backFallback(act)
                                }
                            }
                        }
                    }
                )
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "registerOnBackPressed failed", e)
        }
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    // WebView de l'onglet réellement visible (dernier montré, sinon le
    // premier attaché à la hiérarchie).
    private fun visibleTabWebView(): WebView? {
        lastShownTabId?.let { tabs[it]?.webView }?.let { return it }
        return tabs.values.firstOrNull { it.webView.parent != null }?.webView
    }

    private fun emitBackAtRoot(wv: WebView, url: String) {
        val id = tabs.entries.firstOrNull { it.value.webView === wv }?.value?.id
            ?: lastShownTabId ?: ""
        val o = JSObject()
        o.put("id", id)
        o.put("url", url)
        notifySafe("backAtRoot", o)
    }

    // Repli retour si le JS du shell est absent ou en erreur :
    // historique natif de l'onglet visible ; si la page est à la racine
    // de son historique, on laisse le shell gérer (retour accueil) au
    // lieu de quitter l'app. Fermeture uniquement depuis une page
    // interne/vierge.
    private fun backFallback(act: android.app.Activity) {
        try {
            val wv = visibleTabWebView()
            if (wv != null && wv.canGoBack()) {
                wv.goBack()
                return
            }
            val u = wv?.url ?: ""
            if (wv != null && (u.startsWith("http://") || u.startsWith("https://"))) {
                emitBackAtRoot(wv, u)
                return
            }
            act.finishAffinity()
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "backFallback failed", e)
            try { act.finishAffinity() } catch (ignored: Exception) { }
        }
    }

    @PluginMethod
    fun exitApp(call: PluginCall) {
        try {
            activity?.finishAffinity()
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "exitApp failed", e)
        }
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    /* ---------------- Pull-to-refresh ---------------- */

    // Conservé pour compatibilité avec les bundles web précédents :
    // le pull-to-refresh natif est supprimé (rechargement via bouton).
    @PluginMethod
    fun setPullToRefreshEnabled(call: PluginCall) {
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    /* ---------------- Alertes programme ---------------- */

    @PluginMethod
    fun setAlarms(call: PluginCall) {
        try {
            val ctx = context
            val arr = call.getArray("alarms")
            val newList = mutableListOf<org.json.JSONObject>()
            val newIds = HashSet<String>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    newList.add(item)
                    item.optString("id").takeIf { it.isNotBlank() }?.let { newIds.add(it) }
                }
            }
            // Annuler les alarmes retirées depuis le shell
            for (old in AlarmSupport.readList(ctx)) {
                val oldId = old.optString("id")
                if (oldId.isNotBlank() && oldId !in newIds) {
                    AlarmSupport.cancel(ctx, oldId)
                }
            }
            AlarmSupport.writeList(ctx, newList)
            val now = System.currentTimeMillis()
            for (alarm in newList) {
                val startAt = alarm.optLong("startAt", 0L)
                if (startAt > now) {
                    AlarmSupport.schedule(
                        ctx,
                        alarm.optString("id"),
                        startAt,
                        alarm.optString("title"),
                        alarm.optString("channelLabel"),
                        alarm.optString("streamUrl")
                    )
                }
            }
            // Permission notifications (Android 13+)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = androidx.core.content.ContextCompat.checkSelfPermission(
                    ctx,
                    android.Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    try {
                        ActivityCompat.requestPermissions(
                            activity,
                            arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
                            4101
                        )
                    } catch (e: Exception) {
                        android.util.Log.w("RoostAlarms", "request permission failed", e)
                    }
                }
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "setAlarms failed", e)
        }
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun getFiredAlarmIds(call: PluginCall) {
        val ret = JSObject()
        try {
            val arr = org.json.JSONArray()
            AlarmSupport.firedIds(context).forEach { arr.put(it) }
            ret.put("ids", arr)
        } catch (e: Exception) {
            ret.put("ids", org.json.JSONArray())
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun cancelAlarm(call: PluginCall) {
        val id = call.getString("id")
        if (!id.isNullOrBlank()) {
            AlarmSupport.cancel(context, id)
            val remaining = AlarmSupport.readList(context)
                .filter { it.optString("id") != id }
            AlarmSupport.writeList(context, remaining)
        }
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun notifyAlarm(call: PluginCall) {
        val title = call.getString("title", "Alerte programme") ?: "Alerte programme"
        val channel = call.getString("channelLabel", "") ?: ""
        val streamUrl = call.getString("streamUrl")
        AlarmSupport.showNotification(
            context,
            (title + streamUrl.orEmpty()).hashCode(),
            title,
            channel,
            streamUrl
        )
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun getPendingOpenUrl(call: PluginCall) {
        val ret = JSObject()
        val url = MainActivity.pendingOpenUrl
        MainActivity.pendingOpenUrl = null
        if (url.isNullOrBlank()) ret.put("url", JSObject.NULL) else ret.put("url", url)
        call.resolve(ret)
    }

    @PluginMethod
    fun getPendingOpenPageUrl(call: PluginCall) {
        val ret = JSObject()
        val url = MainActivity.pendingOpenPageUrl
        MainActivity.pendingOpenPageUrl = null
        if (url.isNullOrBlank()) ret.put("url", JSObject.NULL) else ret.put("url", url)
        call.resolve(ret)
    }

    @PluginMethod
    fun openExternalUrl(call: PluginCall) {
        val url = call.getString("url")
        var ok = false
        if (!url.isNullOrBlank()) {
            try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
                ok = true
            } catch (e: Exception) {
                android.util.Log.w("RoostNative", "openExternalUrl failed", e)
            }
        }
        val ret = JSObject()
        ret.put("ok", ok)
        call.resolve(ret)
    }
}
