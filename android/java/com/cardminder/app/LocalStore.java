package com.cardminder.app;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Файловое KV-хранилище локального режима: filesDir/cardminder-local-kv.json. */
public class LocalStore {
    private static final String FILE_NAME = "cardminder-local-kv.json";

    public static synchronized String load(Context context) {
        File file = new File(context.getFilesDir(), FILE_NAME);
        if (!file.exists()) return "{}";
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            String text = new String(out.toByteArray(), StandardCharsets.UTF_8).trim();
            return text.isEmpty() ? "{}" : text;
        } catch (IOException err) {
            return "{}";
        }
    }

    public static synchronized boolean save(Context context, String json) {
        File dir = context.getFilesDir();
        File file = new File(dir, FILE_NAME);
        File tmp = new File(dir, FILE_NAME + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write((json == null ? "{}" : json).getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } catch (IOException err) {
            return false;
        }
        if (tmp.renameTo(file)) return true;
        if (file.exists() && file.delete() && tmp.renameTo(file)) return true;
        return false;
    }
}
