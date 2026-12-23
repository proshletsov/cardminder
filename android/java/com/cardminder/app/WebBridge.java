package com.cardminder.app;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class WebBridge {
    private final MainActivity activity;

    public WebBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void setSystemBars(String colorHex, boolean light) {
        activity.applySystemBars(colorHex, light);
    }

    /** Текущая конфигурация: mode = "" (не выбран), "local" или "server". */
    @JavascriptInterface
    public String getConfig() {
        SharedPreferences prefs = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        try {
            JSONObject obj = new JSONObject();
            obj.put("mode", prefs.getString("app_mode", ""));
            obj.put("baseUrl", prefs.getString("base_url", ""));
            obj.put("token", prefs.getString("token", ""));
            return obj.toString();
        } catch (Exception err) {
            return "{\"mode\":\"\",\"baseUrl\":\"\",\"token\":\"\"}";
        }
    }

    @JavascriptInterface
    public void saveConfig(String mode, String baseUrl, String token) {
        boolean server = "server".equals(mode);
        SharedPreferences prefs = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor editor = prefs.edit().putString("app_mode", server ? "server" : "local");
        if (server) {
            editor.putString("base_url", baseUrl == null ? "" : baseUrl.trim());
            editor.putString("token", token == null ? "" : token.trim());
            editor.remove("last_id");
        }
        editor.apply();
        if (server) {
            LocalNotificationScheduler.cancelAll(activity);
            PollScheduler.scheduleInitial(activity);
        } else {
            PollScheduler.cancelPoll(activity);
            LocalNotificationScheduler.rescheduleFromPrefs(activity);
        }
    }

    @JavascriptInterface
    public String kvLoad() {
        return LocalStore.load(activity);
    }

    @JavascriptInterface
    public boolean kvSave(String json) {
        return LocalStore.save(activity, json);
    }

    @JavascriptInterface
    public void scheduleLocalNotifications(String json) {
        LocalNotificationScheduler.replaceSchedule(activity, json);
    }

    @JavascriptInterface
    public void notifyNow(String text) {
        LocalNotificationScheduler.showNow(activity, text);
    }

    @JavascriptInterface
    public String saveFile(String filename, String mime, String content) {
        try {
            String safe = filename == null || filename.trim().isEmpty()
                    ? "cardminder.txt"
                    : filename.replaceAll("[^A-Za-z0-9._-]", "_");
            String type = mime == null || mime.trim().isEmpty()
                    ? "application/octet-stream"
                    : mime.trim();

            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            values.put(MediaStore.Downloads.MIME_TYPE, type);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/CardMinder");

            Uri uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                return "Не удалось создать файл в Загрузках";
            }
            try (OutputStream os = activity.getContentResolver().openOutputStream(uri)) {
                if (os == null) {
                    return "Не удалось открыть файл для записи";
                }
                os.write((content == null ? "" : content).getBytes(StandardCharsets.UTF_8));
                os.flush();
            }

            final String message = "Сохранено в Загрузки/CardMinder/" + safe;
            toast(message);
            if (type.equals("text/calendar")) {
                new Handler(Looper.getMainLooper()).post(() -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(uri, "text/calendar");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(Intent.createChooser(intent, "Открыть .ics в календаре"));
                    } catch (Exception err) {
                        toast("Файл сохранён, откройте его в календаре из Загрузок");
                    }
                });
            }
            return message;
        } catch (Exception err) {
            return "Ошибка сохранения: " + err.getMessage();
        }
    }

    private void toast(final String message) {
        new Handler(Looper.getMainLooper()).post(
                () -> Toast.makeText(activity, message, Toast.LENGTH_LONG).show());
    }
}
