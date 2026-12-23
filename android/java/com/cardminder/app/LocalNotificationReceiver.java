package com.cardminder.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Показывает локальное уведомление, запланированное через AlarmManager. */
public class LocalNotificationReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int id = intent.getIntExtra("id", 0);
        if (id == 0) id = (int) (System.currentTimeMillis() & 0x7fffffff);
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        LocalNotificationScheduler.showNotification(context, id, title, body);
    }
}
