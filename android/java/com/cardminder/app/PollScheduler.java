package com.cardminder.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;

/** Канал локальных уведомлений CardMinder (без сетевого сервера). */
public class PollScheduler {
    public static final String CHANNEL_ID = "cardminder";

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

    /** Восстанавливает локальное расписание после запуска/перезагрузки. */
    public static void restoreLocal(Context context) {
        Context app = context.getApplicationContext();
        ensureChannel(app);
        LocalNotificationScheduler.rescheduleFromPrefs(app);
    }
}
