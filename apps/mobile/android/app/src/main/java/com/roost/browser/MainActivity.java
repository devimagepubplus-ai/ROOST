package com.roost.browser;

import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** Flux demandé par une notification d'alerte (consommé par le shell.web). */
    public static volatile String pendingOpenUrl = null;

    /** Page de site demandée par une notification de site (consommée par le shell.web). */
    public static volatile String pendingOpenPageUrl = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        long deadline = SystemClock.uptimeMillis() + 4000L;
        splashScreen.setKeepOnScreenCondition(() -> SystemClock.uptimeMillis() < deadline);
        registerPlugin(RoostNativePlugin.class);
        super.onCreate(savedInstanceState);
        captureOpenUrl(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        captureOpenUrl(intent);
    }

    private void captureOpenUrl(Intent intent) {
        if (intent == null) return;
        String url = intent.getStringExtra("url");
        if (url != null && url.trim().length() > 0) {
            pendingOpenUrl = url;
        }
        String pageUrl = intent.getStringExtra("pageUrl");
        if (pageUrl != null && pageUrl.trim().length() > 0) {
            pendingOpenPageUrl = pageUrl;
        }
    }
}
