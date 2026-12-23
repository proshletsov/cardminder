package com.cardminder.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

public class PollScheduler {
    public static final String CHANNEL_ID = "cardminder";
    public static final String ACTION_POLL = "com.cardminder.app.POLL";
    private static final long INTERVAL_MS = 15L * 60L * 1000L;

    public static void ensureChannel(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.notify_channel_name),
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(R.string.notify_channel_desc));
        nm.createNotificationChannel(channel);
    }

    private static PendingIntent pendingIntent(Context context) {
        Intent intent = new Intent(context, NotificationPollReceiver.class).setAction(ACTION_POLL);
        return PendingIntent.getBroadcast(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    public static void scheduleInitial(Context context) {
        trigger(context, System.currentTimeMillis() + 30_000L);
    }

    public static void scheduleNext(Context context) {
        trigger(context, System.currentTimeMillis() + INTERVAL_MS);
    }

    public static void cancelPoll(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = pendingIntent(context);
        if (am != null) am.cancel(pi);
        pi.cancel();
    }

    private static void trigger(Context context, long at) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pendingIntent(context));
    }

    /** Восстанавливает нужный режим планирования после запуска приложения/перезагрузки. */
    public static void restoreForMode(Context context) {
        Context app = context.getApplicationContext();
        ensureChannel(app);
        SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        String mode = prefs.getString("app_mode", "");
        if ("server".equals(mode)) {
            LocalNotificationScheduler.cancelAll(app);
            scheduleInitial(app);
        } else if ("local".equals(mode)) {
            cancelPoll(app);
            LocalNotificationScheduler.rescheduleFromPrefs(app);
        }
    }
}
