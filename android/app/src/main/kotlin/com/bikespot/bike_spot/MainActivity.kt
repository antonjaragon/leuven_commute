package com.bikespot.bike_spot

import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            val channel = android.app.NotificationChannel("journey_alerts", "Journey alerts", android.app.NotificationManager.IMPORTANCE_HIGH)
            channel.description = "Delays, platform changes and better train connections"
            channel.enableVibration(true)
            getSystemService(android.app.NotificationManager::class.java).createNotificationChannel(channel)
        }
    }
    override fun configureFlutterEngine(
        flutterEngine: io.flutter.embedding.engine.FlutterEngine
    ) {
        super.configureFlutterEngine(flutterEngine)

        io.flutter.plugin.common.MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger, "leuven/sncb"
        ).setMethodCallHandler { call, result ->
            if (call.method != "open") {
                result.notImplemented()
            } else {
                try {
                    val intent = packageManager.getLaunchIntentForPackage(
                        "be.sncbnmbs.b2cmobapp"
                    )
                    if (intent == null) {
                        result.error("missing", "Install the SNCB/NMBS app first.", null)
                    } else {
                        startActivity(intent)
                        result.success(null)
                    }
                } catch (_: Exception) {
                    result.error("launch", "Could not open SNCB/NMBS.", null)
                }
            }
        }
    }
}
