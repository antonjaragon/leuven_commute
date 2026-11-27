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
}
