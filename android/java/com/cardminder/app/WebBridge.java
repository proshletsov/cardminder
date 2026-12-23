package com.cardminder.app;

import android.app.KeyguardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class WebBridge {
    private static final String VAULT_KEY_ALIAS = "cardminder_vault_wrap";
    private static final String PREF_WRAPPED_KEY = "vault_wrapped_key";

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
    public boolean vaultKeySave(String rawKeyBase64) {
        try {
            byte[] raw = Base64.decode(rawKeyBase64, Base64.DEFAULT);
            if (raw == null || raw.length != 32) return false;
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(VAULT_KEY_ALIAS)) {
                KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                        VAULT_KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .setUserAuthenticationRequired(false)
                        .build();
                kg.init(spec);
                kg.generateKey();
            }
            SecretKey key = (SecretKey) ks.getKey(VAULT_KEY_ALIAS, null);
            if (key == null) return false;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(raw);
            byte[] combined = new byte[1 + iv.length + ct.length];
            combined[0] = (byte) iv.length;
            System.arraycopy(iv, 0, combined, 1, iv.length);
            System.arraycopy(ct, 0, combined, 1 + iv.length, ct.length);
            String encoded = Base64.encodeToString(combined, Base64.NO_WRAP);
            activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putString(PREF_WRAPPED_KEY, encoded)
                    .apply();
            return true;
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public String vaultKeyLoad() {
        try {
            String encoded = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_WRAPPED_KEY, "");
            if (encoded == null || encoded.isEmpty()) return "";
            byte[] combined = Base64.decode(encoded, Base64.DEFAULT);
            if (combined.length < 2) return "";
            int ivLen = combined[0] & 0xff;
            if (ivLen < 12 || ivLen > 16 || combined.length <= 1 + ivLen) return "";
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(VAULT_KEY_ALIAS)) return "";
            SecretKey key = (SecretKey) ks.getKey(VAULT_KEY_ALIAS, null);
            if (key == null) return "";
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, combined, 1, ivLen));
            byte[] raw = cipher.doFinal(combined, 1 + ivLen, combined.length - 1 - ivLen);
            if (raw.length != 32) return "";
            return Base64.encodeToString(raw, Base64.NO_WRAP);
        } catch (Exception err) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean vaultKeyAuthRequired() {
        try {
            KeyguardManager km = (KeyguardManager) activity.getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isDeviceSecure();
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public void vaultKeyRequestAuth(String requestId) {
        activity.startVaultKeyAuth(requestId == null ? "" : requestId);
    }

    @JavascriptInterface
    public boolean vaultKeyAvailable() {
        try {
            String encoded = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_WRAPPED_KEY, "");
            return encoded != null && !encoded.isEmpty();
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean vaultKeyClear() {
        try {
            activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .remove(PREF_WRAPPED_KEY)
                    .apply();
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(VAULT_KEY_ALIAS)) ks.deleteEntry(VAULT_KEY_ALIAS);
            return true;
        } catch (Exception err) {
            return false;
        }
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
