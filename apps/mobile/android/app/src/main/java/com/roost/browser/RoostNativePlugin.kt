package com.roost.browser

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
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
import android.webkit.WebViewClient
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.widget.FrameLayout
import androidx.activity.result.ActivityResult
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

/**
 * Plugin natif ROOST pour Android / Android TV.
 *
 * - Chaque onglet est une vraie WebView ajoutée par-dessus l'interface
 *   Capacitor, avec contenu mixte toujours autorisé.
 * - Proxy WebView (HTTP / SOCKS5 / relais ROOST en proxy classique).
 * - Tunnel VPN WireGuard système via VpnService (bibliothèque officielle).
 * - Écran allumé (FLAG_KEEP_SCREEN_ON) pour la lecture 24/7.
 */
@CapacitorPlugin(name = "RoostNative")
class RoostNativePlugin : Plugin() {

    private data class TabView(val id: String, val webView: WebView, var faviconDataUrl: String? = null, val isPrivate: Boolean = false)

    private val tabs = ConcurrentHashMap<String, TabView>()
    private val seenStreams = ConcurrentHashMap<String, Long>()
    // Dernier URL principal par onglet, mis à jour sur le thread UI uniquement.
    // shouldInterceptRequest (thread d'arrière-plan) ne doit JAMAIS toucher
    // aux WebView ni à des maps non protégées : c'était la cause du crash.
    private val lastUrlByTab = ConcurrentHashMap<String, String>()
    private val lastChromeTapByTab = ConcurrentHashMap<String, Long>()

    private val diagLog = java.util.Collections.synchronizedList(mutableListOf<String>())

    private fun diag(tag: String, msg: String) {
        try {
            val line = "${System.currentTimeMillis()} [$tag] $msg"
            diagLog.add(line)
            while (diagLog.size > 150) diagLog.removeAt(0)
            android.util.Log.i("RoostNative", "[$tag] $msg")
        } catch (e: Exception) {
            // ignore
        }
    }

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

    @PluginMethod
    fun getDiagnosticLog(call: PluginCall) {
        val ret = JSObject()
        val snapshot = synchronized(diagLog) { diagLog.toList() }
        ret.put("log", snapshot.joinToString("\n"))
        call.resolve(ret)
    }

    /** Vrai pendant un plein écran vidéo natif (protège le pull-to-refresh). */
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

    private val wgTunnel = object : Tunnel {
        override fun getName(): String = "roost"
        override fun onStateChange(newState: Tunnel.State) {
            wgConnected = newState == Tunnel.State.UP
            notifyListeners("tunnelStatus", tunnelStatus(wgConnected, "wireguard",
                if (wgConnected) "Tunnel WireGuard actif" else "Tunnel WireGuard arrêté"))
        }
    }

    override fun load() {
        super.load()
        diag("load", "plugin chargé")
        // WebView principale (interface) : contenu mixte + certificats selon réglages.
        try {
            val bridgeWebView = bridge.webView
            applyBaseSettings(bridgeWebView.settings, forBridgeUi = true)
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
            // Ne jamais empêcher le démarrage de l'application.
            android.util.Log.w("RoostNative", "configure bridge webview failed", e)
        }
        applyKeepAwakeFlag()
    }

    /**
     * Pas de lecture en arrière-plan : quand l'app passe en arrière-plan ou
     * qu'un onglet est masqué, ses médias sont mis en pause explicitement.
     */
    private fun pauseTabMedia(wv: WebView) {
        try {
            wv.evaluateJavascript(
                "(function(){try{document.querySelectorAll('video,audio').forEach(function(m){m.pause()})}catch(e){}})()",
                null
            )
        } catch (e: Exception) {
            // ignore
        }
    }

    override fun handleOnPause() {
        super.handleOnPause()
        for (tab in tabs.values) {
            pauseTabMedia(tab.webView)
            try {
                tab.webView.onPause()
            } catch (e: Exception) {
                // ignore
            }
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        for (tab in tabs.values) {
            try {
                tab.webView.onResume()
            } catch (e: Exception) {
                // ignore
            }
        }
    }

    /* ---------------- Réglages généraux ---------------- */

    @PluginMethod
    fun configureWebView(call: PluginCall) {
        mixedContent = call.getBoolean("mixedContent", true) ?: true
        ignoreCertErrors = call.getBoolean("ignoreCertificateErrors", false) ?: false
        autoplayEnabled = call.getBoolean("autoplay", true) ?: true
        keepAwakeEnabled = call.getBoolean("keepAwake", false) ?: false
        customUserAgent = call.getString("userAgent")?.takeIf { it.isNotBlank() }
        diag("configure", "mixed=$mixedContent certs=$ignoreCertErrors autoplay=$autoplayEnabled keepAwake=$keepAwakeEnabled")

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
            // Interface de l'app : viewport de l'appareil (meta viewport),
            // surtout pas de dézoom "overview" qui écrase l'UI sur mobile.
            s.loadWithOverviewMode = false
            s.useWideViewPort = false
        } else {
            // Pages web des onglets : disposition large type navigateur.
            s.loadWithOverviewMode = true
            s.useWideViewPort = true
        }
        // Zoom pincement/double-tap désactivé, comme chez VYPN : il gêne
        // les interactions tactiles des sites (lecteurs, listes, boutons).
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.cacheMode = WebSettings.LOAD_DEFAULT
        s.textZoom = 100
        s.mediaPlaybackRequiresUserGesture = !autoplayEnabled
        @Suppress("DEPRECATION")
        s.mixedContentMode = if (mixedContent) {
            WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        } else {
            WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        customUserAgent?.let { s.userAgentString = it }
        try {
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(bridge.webView, true)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "cookies", e)
        }
    }

    /* ---------------- Proxy WebView ---------------- */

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

    /**
     * Cherche et invoque une méthode proxy (setProxyOverride / clearProxyOverride)
     * selon la version d'androidx.webkit : statique sur WebViewCompat, ou via
     * ProxyController.getInstance(). Les arguments sont construits selon les
     * types déclarés de la méthode trouvée.
     */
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
                        // ignore : on essaiera la classe suivante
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

    /* ---------------- WireGuard (VPN) ---------------- */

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
            // L'utilisateur doit autoriser la connexion VPN (boîte système).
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

    /* ---------------- Onglets WebView ---------------- */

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
                isNativeFullscreen = true
                val o = JSObject(); o.put("id", id)
                notifySafe("fullscreenEnter", o)
            }

            override fun onHideCustomView() {
                super.onHideCustomView()
                isNativeFullscreen = false
                val o = JSObject(); o.put("id", id)
                notifySafe("fullscreenExit", o)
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

    /**
     * Pendant une lecture, un toucher sur la page réveille la barre de navigation.
     * Le zoom est impossible : dès que le deuxième doigt se pose (pincement),
     * tous les événements de ce geste sont consommés avant d'atteindre la page
     * (ni le moteur WebView, ni le lecteur du site ne reçoivent le pincement).
     * Les touchers à un doigt restent libres (tap, scroll, double-tap du lecteur).
     */
    private fun installChromeTapListener(wv: WebView, id: String) {
        try {
            var pinchBlocked = false
            var pulling = false
            var downRawX = 0f
            var downRawY = 0f
            val density = wv.resources.displayMetrics.density
            val slopPx = 24f * density
            val triggerPx = 110f * density
            fun resetPull(animateBack: Boolean) {
                pulling = false
                if (animateBack) {
                    wv.animate().translationY(0f).setDuration(180).start()
                } else {
                    wv.translationY = 0f
                }
            }
            wv.setOnTouchListener { _, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        pinchBlocked = false
                        downRawX = event.rawX
                        downRawY = event.rawY
                        resetPull(false)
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
                        // Deuxième doigt : pincement — on annule tout tirage en cours.
                        pinchBlocked = true
                        resetPull(true)
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (pinchBlocked) {
                            true
                        } else {
                            // Pull-to-refresh : tirer vers le bas depuis le haut
                            // de la page recharge la page (comme dans Chrome).
                            val dy = event.rawY - downRawY
                            val dx = event.rawX - downRawX
                            if (!pulling) {
                                val canScrollUp = wv.canScrollVertically(-1)
                                if (!isNativeFullscreen && !canScrollUp &&
                                    dy > slopPx && dy > kotlin.math.abs(dx) * 1.4f
                                ) {
                                    pulling = true
                                }
                            }
                            if (pulling) {
                                val dist = (dy - slopPx).coerceAtLeast(0f)
                                wv.translationY = dist * 0.45f
                                true
                            } else {
                                false
                            }
                        }
                    }
                    MotionEvent.ACTION_POINTER_UP -> pinchBlocked
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        val wasBlocked = pinchBlocked
                        pinchBlocked = false
                        if (pulling) {
                            val refresh = event.actionMasked == MotionEvent.ACTION_UP &&
                                (event.rawY - downRawY) > triggerPx
                            resetPull(true)
                            if (refresh) {
                                diag("pullRefresh", "rechargement onglet $id")
                                wv.reload()
                            }
                            true
                        } else {
                            wasBlocked
                        }
                    }
                    else -> pinchBlocked
                }
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "chrome tap listener failed", e)
        }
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
            diag("createTab", "id=$id url=$url prive=$isPrivate")
            val webView = WebView(activity)
            applyBaseSettings(webView.settings)
            if (isPrivate) {
                // Navigation privée : aucun cache conservé pour cette vue.
                webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
            }
            try {
                CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
            } catch (e: Exception) {
                // ignore
            }
            webView.webViewClient = tabClient(id)
            webView.webChromeClient = tabChromeClient(id)
            installChromeTapListener(webView, id)
            webView.setDownloadListener(downloadListener(id))
            setBounds(webView, x, y, w, h)
            webView.visibility = View.GONE
            val frame = activity.window.decorView as? ViewGroup
            frame?.addView(webView)
            tabs[id] = TabView(id, webView, isPrivate = isPrivate)
            applyProxyToWebView(webView)
            webView.loadUrl(url)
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
            diag("showTab", "id=$id")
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
            val tab = tabs.remove(id)
            tab?.let {
                if (it.isPrivate) {
                    // Navigation privée : ne rien laisser derrière soi.
                    try {
                        it.webView.clearCache(true)
                        it.webView.clearHistory()
                    } catch (e: Exception) {
                        // ignore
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
                tabs[id]?.webView?.loadUrl(url)
            } catch (e: Exception) {
                android.util.Log.e("RoostNative", "navigateTab failed", e)
                diag("navigate", "echec: ${e.message}")
            }
        }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun tabBack(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread { tabs[id]?.webView?.goBack() }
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

    @PluginMethod
    fun tabStop(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("id manquant"); return }
        activity.runOnUiThread { tabs[id]?.webView?.stopLoading() }
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun downloadUrl(call: PluginCall) {
        val url = call.getString("url", "") ?: ""
        if (url.isNotBlank()) enqueueDownload(url, null)
        val ret = JSObject(); ret.put("ok", true)
        call.resolve(ret)
    }

    /**
     * Mise à jour automatique : télécharge la nouvelle version de l'APK en
     * arrière-plan, puis ouvre automatiquement l'installeur système dès le
     * téléchargement terminé. Aucune demande dans l'app : Android impose
     * seulement (une fois) l'autorisation « sources inconnues » et la
     * confirmation finale de l'installeur système.
     */
    @PluginMethod
    fun downloadAndInstall(call: PluginCall) {
        val url = call.getString("url", "") ?: ""
        if (url.isBlank()) {
            val ret = JSObject(); ret.put("ok", false); ret.put("error", "url manquante")
            call.resolve(ret)
            return
        }
        activity.runOnUiThread {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !activity.packageManager.canRequestPackageInstalls()
                ) {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.packageName)
                    )
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    activity.startActivity(intent)
                    diag("autoUpdate", "autorisation sources inconnues requise")
                    val ret = JSObject()
                    ret.put("ok", false)
                    ret.put("error", "permission_installation_requise")
                    call.resolve(ret)
                    return@runOnUiThread
                }
                val dm = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                val req = DownloadManager.Request(Uri.parse(url))
                req.setTitle("ROOST Browser — mise à jour")
                req.setMimeType("application/vnd.android.package-archive")
                req.setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    "roost-update.apk"
                )
                req.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                )
                val downloadId = dm.enqueue(req)
                diag("autoUpdate", "téléchargement démarré id=$downloadId")
                scheduleInstallPoll(downloadId)
                val ret = JSObject()
                ret.put("ok", true)
                ret.put("downloadId", downloadId)
                call.resolve(ret)
            } catch (e: Exception) {
                android.util.Log.e("RoostNative", "downloadAndInstall failed", e)
                val ret = JSObject()
                ret.put("ok", false)
                ret.put("error", e.message ?: "erreur")
                call.resolve(ret)
            }
        }
    }

    private fun scheduleInstallPoll(downloadId: Long) {
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        val check = object : Runnable {
            override fun run() {
                try {
                    val dm = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                    val query = DownloadManager.Query()
                    query.setFilterById(downloadId)
                    val cursor = dm.query(query)
                    var status = -1
                    if (cursor != null) {
                        if (cursor.moveToFirst()) {
                            status = cursor.getInt(
                                cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)
                            )
                        }
                        cursor.close()
                    }
                    when (status) {
                        DownloadManager.STATUS_SUCCESSFUL -> {
                            launchApkInstaller()
                            return
                        }
                        DownloadManager.STATUS_FAILED -> {
                            diag("autoUpdate", "téléchargement échoué")
                            return
                        }
                    }
                } catch (e: Exception) {
                    diag("autoUpdate", "suivi téléchargement: ${e.message}")
                    return
                }
                handler.postDelayed(this, 2000)
            }
        }
        handler.postDelayed(check, 2000)
    }

    private fun launchApkInstaller() {
        try {
            val file = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "roost-update.apk"
            )
            val uri = FileProvider.getUriForFile(
                activity,
                activity.packageName + ".fileprovider",
                file
            )
            val intent = Intent(Intent.ACTION_VIEW)
            intent.setDataAndType(uri, "application/vnd.android.package-archive")
            intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK
            )
            activity.startActivity(intent)
            diag("autoUpdate", "installeur système ouvert automatiquement")
        } catch (e: Exception) {
            android.util.Log.e("RoostNative", "launchApkInstaller failed", e)
            diag("autoUpdate", "installeur: ${e.message}")
        }
    }

    private fun setBounds(webView: WebView, xCss: Float, yCss: Float, wCss: Float, hCss: Float) {
        val density = webView.resources.displayMetrics.density
        val params = FrameLayout.LayoutParams(
            (wCss * density).toInt().coerceAtLeast(1),
            (hCss * density).toInt().coerceAtLeast(1)
        )
        // Les coordonnées JS sont relatives à la WebView de l'interface.
        // On prend son vrai décalage dans la fenêtre (pas une estimation de
        // barre de statut) pour que la vue native soit exactement alignée :
        // ni espace vide en trop, ni recouvrement.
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
            // repli : aucun décalage
        }
        params.leftMargin = bridgeLeftPx + (xCss * density).toInt()
        params.topMargin = bridgeTopPx + (yCss * density).toInt()
        webView.layoutParams = params
    }

    private fun notifyTab(id: String, loading: Boolean? = null) {
        val tab = tabs[id] ?: return
        val wv = tab.webView
        wv.url?.let { if (it.isNotBlank()) lastUrlByTab[id] = it }
        val o = JSObject()
        o.put("id", id)
        o.put("url", wv.url ?: "")
        o.put("title", wv.title ?: wv.url ?: "")
        o.put("loading", loading ?: wv.progress in 1..99)
        o.put("canGoBack", wv.canGoBack())
        o.put("canGoForward", wv.canGoForward())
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
                if (!url.isNullOrBlank()) lastUrlByTab[id] = url
                notifyTab(id, loading = true)
            }
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                notifyTab(id, loading = false)
            }
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                notifyTab(id, loading = view?.progress in 1..99)
            }
            override fun onReceivedError(
                view: WebView?,
                request: android.webkit.WebResourceRequest?,
                error: android.webkit.WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    diag("pageError", "url=${request?.url} err=${error?.description}")
                    notifyTab(id, loading = false)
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
                // ATTENTION : thread d'arrière-plan du WebView. Ne jamais toucher
                // à la WebView (exception "called on wrong thread" = crash de
                // l'app) ni à des collections non protégées.
                try {
                    val url = request?.url?.toString()
                    if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                        detectStream(url, lastUrlByTab[id] ?: url)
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
                // Un renderer qui meurt (page lourde ou hôte agressif) ne doit pas
                // tuer l'application : on recrée la WebView de l'onglet sur place.
                android.util.Log.w("RoostNative", "RenderProcessGone tab=$id, recréation")
                diag("renderer", "gone tab=$id, recréation de la vue")
                try {
                    val tab = tabs[id]
                    val url = tab?.webView?.url ?: "about:blank"
                    val oldParams = tab?.webView?.layoutParams
                    tab?.webView?.let {
                        (it.parent as? ViewGroup)?.removeView(it)
                        it.destroy()
                    }
                    val fresh = WebView(activity)
                    applyBaseSettings(fresh.settings)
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
                        tabs[id] = TabView(id, fresh, tab.faviconDataUrl)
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
            req.setDescription("Téléchargé via ROOST Browser")
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, guessFilename(url, null))
            dm.enqueue(req)
        } catch (e: Exception) {
            android.util.Log.w("RoostNative", "enqueueDownload failed", e)
        }
    }
}
