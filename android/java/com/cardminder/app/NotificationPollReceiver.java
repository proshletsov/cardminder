package com.cardminder.app;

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

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class NotificationPollReceiver extends android.content.BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final Context app = context.getApplicationContext();
        SharedPreferences modePrefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        if (!"server".equals(modePrefs.getString("app_mode", ""))) return;
        final PendingResult pending = goAsync();
        // Следующий опрос ставим до сетевого запроса, чтобы обрыв сети/таймаут не остановил цепочку.
        PollScheduler.scheduleNext(app);
        new Thread(() -> {
            try {
                PollScheduler.ensureChannel(app);
                poll(app);
            } catch (Exception err) {
                // сеть недоступна или сервер не ответил — повторим на следующем тике
            } finally {
                pending.finish();
            }
        }).start();
    }

    private void poll(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        String base = prefs.getString("base_url", "");
        String token = prefs.getString("token", "");
        if (base == null || base.trim().isEmpty() || token == null || token.trim().isEmpty()) return;

        long lastId = prefs.getLong("last_id", -1L);
        HttpURLConnection conn = null;
        try {
            String cleanBase = base.trim().replaceAll("/+$", "");
            URL url = new URL(cleanBase + "/api/getOutbox?since_id=" + (lastId < 0 ? 0 : lastId));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Authorization", "Bearer " + token.trim());
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            int code = conn.getResponseCode();
            if (code != 200) return;

            String body = readAll(conn.getInputStream());
            JSONObject json = new JSONObject(body);
            JSONArray arr = json.optJSONArray("notifications");
            long serverLast = json.optLong("last_id", lastId < 0 ? 0L : lastId);

            // Первый запуск после установки: запоминаем текущую позицию без показа старых уведомлений.
            if (lastId < 0) {
                prefs.edit().putLong("last_id", serverLast).apply();
                return;
            }

            if (arr != null) {
                for (int i = arr.length() - 1; i >= 0; i--) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    int id = item.optInt("message_id", 0);
                    String plain = item.optString("plain", item.optString("text", ""));
                    if (plain == null) plain = "";
                    plain = plain.trim();
                    if (plain.isEmpty()) continue;
                    showNotification(context, id, plain);
                }
            }
            long next = Math.max(lastId, serverLast);
            prefs.edit().putLong("last_id", next).apply();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readAll(InputStream stream) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line).append('\n');
            }
        }
        return sb.toString();
    }

    private void showNotification(Context context, int id, String plain) {
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                context,
                id,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String shortText = plain.length() > 160 ? plain.substring(0, 160) + "…" : plain;
        Notification.Builder builder = new Notification.Builder(context, PollScheduler.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("CardMinder")
                .setContentText(shortText)
                .setStyle(new Notification.BigTextStyle().bigText(plain))
                .setAutoCancel(true)
                .setContentIntent(contentIntent)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setShowWhen(true);

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        int notifyId = id != 0 ? id : (int) (System.currentTimeMillis() & 0x7fffffff);
        nm.notify(notifyId, builder.build());
    }
}
