package com.roost.browser;

import android.os.Bundle;
import android.os.SystemClock;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        long deadline = SystemClock.uptimeMillis() + 4000L;
        splashScreen.setKeepOnScreenCondition(() -> SystemClock.uptimeMillis() < deadline);
        registerPlugin(RoostNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
