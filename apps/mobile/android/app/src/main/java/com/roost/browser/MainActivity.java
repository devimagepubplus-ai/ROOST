package com.roost.browser;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Enregistrer le plugin natif ROOST avant l'initialisation du pont.
        registerPlugin(RoostNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
