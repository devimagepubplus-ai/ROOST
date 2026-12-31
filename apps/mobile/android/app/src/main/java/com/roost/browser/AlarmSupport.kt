package com.roost.browser

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject

/** Alarmes programme : planification système + notifications. */
object AlarmSupport {

    const val PREFS = "roost_alarms"
    const val KEY_LIST = "list"
    const val KEY_FIRED = "fired"
    const val CHANNEL_ID = "roost_alerts"
    const val EXTRA_ID = "alarm_id"
    const val EXTRA_TITLE = "alarm_title"
    const val EXTRA_CHANNEL = "alarm_channel"
    const val EXTRA_STREAM = "alarm_stream"

    fun prefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun readList(ctx: Context): List<JSONObject> {
        val raw = prefs(ctx).getString(KEY_LIST, null) ?: return emptyList()
        val out = mutableListOf<JSONObject>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { out.add(it) }
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "readList", e)
        }
        return out
    }

    fun writeList(ctx: Context, list: List<JSONObject>) {
        val arr = JSONArray()
        list.forEach { arr.put(it) }
        prefs(ctx).edit().putString(KEY_LIST, arr.toString()).apply()
    }

    fun firedIds(ctx: Context): MutableSet<String> =
        prefs(ctx).getStringSet(KEY_FIRED, mutableSetOf())?.toMutableSet() ?: mutableSetOf()

    fun markFired(ctx: Context, id: String) {
        val fired = firedIds(ctx)
        fired.add(id)
        prefs(ctx).edit().putStringSet(KEY_FIRED, fired).apply()
    }

    private fun pendingIntent(
        ctx: Context,
        id: String,
        title: String,
        channelLabel: String,
        streamUrl: String
    ): PendingIntent {
        val intent = Intent(ctx, AlarmReceiver::class.java).apply {
            putExtra(EXTRA_ID, id)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_CHANNEL, channelLabel)
            putExtra(EXTRA_STREAM, streamUrl)
        }
        return PendingIntent.getBroadcast(
            ctx,
            id.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun schedule(
        ctx: Context,
        id: String,
        startAt: Long,
        title: String,
        channelLabel: String,
        streamUrl: String
    ) {
        try {
            val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pi = pendingIntent(ctx, id, title, channelLabel, streamUrl)
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, startAt, pi)
            } catch (e: SecurityException) {
                android.util.Log.w("RoostAlarms", "exact alarm denied, inexact fallback", e)
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, startAt, pi)
            }
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "schedule failed", e)
        }
    }

    fun cancel(ctx: Context, id: String) {
        try {
            val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val intent = Intent(ctx, AlarmReceiver::class.java)
            val pi = PendingIntent.getBroadcast(
                ctx,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            am.cancel(pi)
            pi.cancel()
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "cancel failed", e)
        }
        try {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(id.hashCode())
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "cancel notif failed", e)
        }
    }

    fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Alertes programme",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Rappel au début d'un programme"
            }
            nm.createNotificationChannel(channel)
        }
    }

    fun showNotification(
        ctx: Context,
        notifId: Int,
        title: String,
        channelLabel: String,
        streamUrl: String?,
        pageUrl: String? = null
    ) {
        try {
            ensureChannel(ctx)
            val openIntent = Intent(ctx, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
                if (!streamUrl.isNullOrBlank()) putExtra("url", streamUrl)
                if (!pageUrl.isNullOrBlank()) putExtra("pageUrl", pageUrl)
            }
            val contentIntent = PendingIntent.getActivity(
                ctx,
                notifId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val iconRes = try {
                ctx.packageManager.getApplicationInfo(ctx.packageName, 0).icon
            } catch (e: Exception) {
                android.R.drawable.ic_dialog_info
            }
            val body = if (channelLabel.isNotBlank()) {
                "$channelLabel commence maintenant"
            } else {
                "Le programme commence maintenant"
            }
            val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(if (iconRes != 0) iconRes else android.R.drawable.ic_dialog_info)
                .setContentTitle(title.ifBlank { "Alerte programme" })
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .build()
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(notifId, notification)
        } catch (e: Exception) {
            android.util.Log.w("RoostAlarms", "notify failed", e)
        }
    }
}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(AlarmSupport.EXTRA_ID) ?: return
        val title = intent.getStringExtra(AlarmSupport.EXTRA_TITLE) ?: "Alerte programme"
        val channel = intent.getStringExtra(AlarmSupport.EXTRA_CHANNEL) ?: ""
        val streamUrl = intent.getStringExtra(AlarmSupport.EXTRA_STREAM)
        AlarmSupport.markFired(context, id)
        AlarmSupport.showNotification(context, id.hashCode(), title, channel, streamUrl)
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val now = System.currentTimeMillis()
        for (alarm in AlarmSupport.readList(context)) {
            val id = alarm.optString("id")
            if (id.isBlank()) continue
            val startAt = alarm.optLong("startAt", 0L)
            val title = alarm.optString("title")
            val channel = alarm.optString("channelLabel")
            val streamUrl = alarm.optString("streamUrl")
            when {
                startAt > now -> AlarmSupport.schedule(context, id, startAt, title, channel, streamUrl)
                now - startAt < 60L * 60L * 1000L -> {
                    AlarmSupport.markFired(context, id)
                    AlarmSupport.showNotification(context, id.hashCode(), title, channel, streamUrl)
                }
                else -> AlarmSupport.markFired(context, id)
            }
        }
    }
}
