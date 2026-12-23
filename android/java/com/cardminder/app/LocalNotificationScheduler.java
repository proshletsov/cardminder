package com.cardminder.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Локальные уведомления без сервера: расписание на 90 дней из JS-бэкенда. */
public class LocalNotificationScheduler {
    public static final String ACTION_LOCAL = "com.cardminder.app.LOCAL_NOTIFY";
    private static final String KEY_SCHEDULE = "local_schedule_json";
    private static final String KEY_NEXT_ID = "local_notify_next_id";

    private static List<Integer> parseIds(String json) {
        List<Integer> ids = new ArrayList<>();
        if (json == null || json.trim().isEmpty()) return ids;
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                int id = item.optInt("id", 0);
                if (id != 0) ids.add(id);
            }
        } catch (Exception err) {
            /* повреждённое расписание игнорируем */
        }
        return ids;
    }

    private static PendingIntent pendingIntent(Context context, int id) {
        Intent intent = new Intent(context, LocalNotificationReceiver.class).setAction(ACTION_LOCAL);
        return PendingIntent.getBroadcast(
                context,
                id,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static void cancelIds(Context context, List<Integer> ids) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int id : ids) {
            PendingIntent pi = pendingIntent(context, id);
            am.cancel(pi);
            pi.cancel();
        }
    }

    private static JSONArray parseArray(String json) {
        try {
            if (json != null && !json.trim().isEmpty()) return new JSONArray(json);
        } catch (Exception err) {
            /* ignore */
        }
        return new JSONArray();
    }

    private static void scheduleArray(Context context, JSONArray arr) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject item = arr.optJSONObject(i);
            if (item == null) continue;
            long at = item.optLong("at", 0L);
            int id = item.optInt("id", 0);
            if (id == 0 || at <= now + 1000L) continue;
            Intent intent = new Intent(context, LocalNotificationReceiver.class).setAction(ACTION_LOCAL);
            intent.putExtra("id", id);
            intent.putExtra("title", item.optString("title", "CardMinder"));
            intent.putExtra("body", item.optString("body", ""));
            PendingIntent pi = PendingIntent.getBroadcast(
                    context,
                    id,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    public static synchronized void replaceSchedule(Context context, String json) {
        Context app = context.getApplicationContext();
        SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        String old = prefs.getString(KEY_SCHEDULE, "[]");
        cancelIds(app, parseIds(old));
        JSONArray arr = parseArray(json);
        prefs.edit().putString(KEY_SCHEDULE, arr.toString()).apply();
        scheduleArray(app, arr);
    }

    public static synchronized void rescheduleFromPrefs(Context context) {
        Context app = context.getApplicationContext();
        SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        String json = prefs.getString(KEY_SCHEDULE, "[]");
        JSONArray arr = parseArray(json);
        cancelIds(app, parseIds(json));
        scheduleArray(app, arr);
    }

    public static synchronized void cancelAll(Context context) {
        Context app = context.getApplicationContext();
        SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        String json = prefs.getString(KEY_SCHEDULE, "[]");
        cancelIds(app, parseIds(json));
        prefs.edit().remove(KEY_SCHEDULE).apply();
    }

    public static void showNotification(Context context, int id, String title, String body) {
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        PollScheduler.ensureChannel(context);
        String safeTitle = title == null || title.trim().isEmpty() ? "CardMinder" : title.trim();
        String safeBody = body == null ? "" : body.trim();
        String shortText = safeBody.length() > 160 ? safeBody.substring(0, 160) + "…" : safeBody;

        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                context,
                id,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = new Notification.Builder(context, PollScheduler.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(safeTitle)
                .setContentText(shortText)
                .setStyle(new Notification.BigTextStyle().bigText(safeBody))
                .setAutoCancel(true)
                .setContentIntent(contentIntent)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setShowWhen(true);

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.notify(id, builder.build());
    }

    public static void showNow(Context context, String text) {
        Context app = context.getApplicationContext();
        SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        int id = prefs.getInt(KEY_NEXT_ID, 900000) + 1;
        if (id > 999999) id = 900001;
        prefs.edit().putInt(KEY_NEXT_ID, id).apply();
        showNotification(app, id, "CardMinder", text);
    }
}
