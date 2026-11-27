#!/usr/bin/env python3
"""Idempotently add Android notification channel/permissions to the native runner."""
from pathlib import Path
import re
root = Path(__file__).resolve().parents[1]
manifest = root / 'android/app/src/main/AndroidManifest.xml'
if not manifest.exists():
    raise SystemExit('Run python3 tool/setup.py first (or use your existing native project).')
s = manifest.read_text()
for permission in ['INTERNET', 'POST_NOTIFICATIONS']:
    if f'android.permission.{permission}' not in s:
        pos = s.index('>', s.index('<manifest')) + 1
        s = s[:pos] + f'\n    <uses-permission android:name="android.permission.{permission}"/>' + s[pos:]
if 'com.google.firebase.messaging.default_notification_channel_id' not in s:
    s = s.replace('</application>', '''    <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="journey_alerts"/>
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_train_notification"/>
    </application>''')
manifest.write_text(s)
drawable = root / 'android/app/src/main/res/drawable/ic_train_notification.xml'
drawable.parent.mkdir(parents=True, exist_ok=True)
drawable.write_text('''<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24"><path android:fillColor="#FFFFFFFF" android:pathData="M12,2C8,2 4,2.5 4,6v9c0,1.93 1.57,3.5 3.5,3.5L6,20v1h2l2,-2h4l2,2h2v-1l-1.5,-1.5C18.43,18.5 20,16.93 20,15V6c0,-3.5 -4,-4 -8,-4zM7.5,16A1.5,1.5 0,1 1,7.5 13a1.5,1.5 0,0 1,0 3zM16.5,16a1.5,1.5 0,1 1,0 -3a1.5,1.5 0,0 1,0 3zM18,11H6V6h12z"/></vector>''')
activities = list((root / 'android/app/src/main').rglob('MainActivity.kt'))
if len(activities) != 1:
    raise SystemExit('Expected one Kotlin MainActivity.kt. Add the notification channel manually; see PUSH_SETUP.md.')
p = activities[0]; s = p.read_text()
if 'journey_alerts' not in s:
    if 'fun onCreate(' in s:
        raise SystemExit('Existing onCreate found. Add the channel inside it manually; see PUSH_SETUP.md.')
    code = '''
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            val channel = android.app.NotificationChannel("journey_alerts", "Journey alerts", android.app.NotificationManager.IMPORTANCE_HIGH)
            channel.description = "Delays, platform changes and better train connections"
            channel.enableVibration(true)
            getSystemService(android.app.NotificationManager::class.java).createNotificationChannel(channel)
        }
    }
'''
    if s.rstrip().endswith('{}'):
        s = s.rstrip()[:-2] + '{' + code + '}\n'
    elif s.rstrip().endswith('}'):
        pos = s.rfind('}'); s = s[:pos] + code + s[pos:]
    else:
        s = s.rstrip() + ' {' + code + '}\n'
    p.write_text(s)
print('Android push channel configured. Run flutterfire configure next; see PUSH_SETUP.md.')
