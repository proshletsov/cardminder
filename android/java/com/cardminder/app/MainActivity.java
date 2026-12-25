package com.cardminder.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;

public class MainActivity extends Activity {
    public static final String PREFS = "cardminder";
    private static final int REQ_NOTIFICATIONS = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;
    private static final int REQ_VAULT_AUTH = 1003;
    private static final int REQ_CAMERA = 1004;
    private static final String APP_ORIGIN = "https://appassets.androidplatform.net";
    private static final String ASSET_PREFIX = "/assets/www/";
    private static final String START_URL = APP_ORIGIN + ASSET_PREFIX + "index.html";

    private WebView webView;
    private WebBridge webBridge;
    private ValueCallback<Uri[]> fileChooserCallback;
    private String pendingVaultAuthId = null;
    private PermissionRequest pendingWebPermission = null;
    private boolean vaultKeyAccessGranted = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        PollScheduler.restoreLocal(this);

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0f1115"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setTextZoom(100);
        WebView.setWebContentsDebuggingEnabled(false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (uri == null) return true;
                    String origin = uri.getScheme() + "://" + uri.getHost();
                    return !APP_ORIGIN.equals(origin);
                } catch (Exception err) {
                    return true;
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (uri == null) return notFound();
                    String origin = uri.getScheme() + "://" + uri.getHost();
                    if (!APP_ORIGIN.equals(origin)) return null;
                    String rawPath = uri.getEncodedPath();
                    if (rawPath == null
                            || rawPath.contains("..")
                            || rawPath.toLowerCase().contains("%2e")
                            || rawPath.toLowerCase().contains("%2f")
                            || rawPath.toLowerCase().contains("%5c")) {
                        return notFound();
                    }
                    String path = uri.getPath();
                    if (path == null || !path.startsWith(ASSET_PREFIX)) return notFound();
                    String rel = path.substring(ASSET_PREFIX.length());
                    if (rel.isEmpty() || rel.endsWith("/")) rel += "index.html";
                    if (rel.contains("..")) return notFound();
                    InputStream in = MainActivity.this.getAssets().open("www/" + rel);
                    String mime = guessMime(rel);
                    String encoding = mime.startsWith("text/")
                            || mime.contains("javascript")
                            || mime.contains("json")
                            ? "utf-8"
                            : null;
                    return new WebResourceResponse(mime, encoding, in);
                } catch (Exception err) {
                    return notFound();
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                }
                fileChooserCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(Intent.createChooser(intent, "Выберите файл"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception err) {
                    fileChooserCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    try {
                        Uri origin = request.getOrigin();
                        if (origin == null
                                || !"https".equals(origin.getScheme())
                                || !"appassets.androidplatform.net".equals(origin.getHost())) {
                            request.deny();
                            return;
                        }
                        boolean wantsVideo = false;
                        for (String res : request.getResources()) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                                wantsVideo = true;
                                break;
                            }
                        }
                        if (!wantsVideo) {
                            request.deny();
                            return;
                        }
                        if (checkSelfPermission(android.Manifest.permission.CAMERA)
                                == PackageManager.PERMISSION_GRANTED) {
                            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                            return;
                        }
                        if (pendingWebPermission != null) {
                            pendingWebPermission.deny();
                        }
                        pendingWebPermission = request;
                        requestPermissions(new String[]{android.Manifest.permission.CAMERA}, REQ_CAMERA);
                    } catch (Exception err) {
                        try {
                            request.deny();
                        } catch (Exception ignore) {
                            // ignore
                        }
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebPermission == request) pendingWebPermission = null;
            }
        });
        webBridge = new WebBridge(this);
        webView.addJavascriptInterface(webBridge, "CardMinderAndroid");
        setContentView(webView);
        webView.loadUrl(START_URL);
    }

    /** Запускает системное подтверждение личности (PIN/графический ключ/биометрия) перед быстрым входом. */
    public synchronized void grantVaultKeyAccess() {
        vaultKeyAccessGranted = true;
    }

    public synchronized boolean consumeVaultKeyAccess() {
        boolean granted = vaultKeyAccessGranted;
        vaultKeyAccessGranted = false;
        return granted;
    }

    public boolean isDeviceSecure() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isDeviceSecure();
        } catch (Exception err) {
            return false;
        }
    }

    public void startVaultKeyAuth(final String requestId) {
        final String id = requestId == null ? "" : requestId;
        runOnUiThread(() -> {
            try {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km == null || !km.isDeviceSecure()) {
                    deliverVaultKeyAuth(id, "");
                    return;
                }
                Intent intent = km.createConfirmDeviceCredentialIntent(
                        "CardMinder", "Подтвердите личность для быстрого входа");
                if (intent == null) {
                    deliverVaultKeyAuth(id, "");
                    return;
                }
                pendingVaultAuthId = id;
                startActivityForResult(intent, REQ_VAULT_AUTH);
            } catch (Exception err) {
                deliverVaultKeyAuth(id, "");
            }
        });
    }

    private void deliverVaultKeyAuth(final String requestId, final String keyBase64) {
        if (webView == null) return;
        runOnUiThread(() -> {
            try {
                String js = "window.CardMinderDeviceUnlockCallback && window.CardMinderDeviceUnlockCallback("
                        + JSONObject.quote(requestId == null ? "" : requestId)
                        + ","
                        + JSONObject.quote(keyBase64 == null ? "" : keyBase64)
                        + ")";
                webView.evaluateJavascript(js, null);
            } catch (Exception err) {
                // ignore
            }
        });
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                404,
                "Not Found",
                null,
                new ByteArrayInputStream(new byte[0]));
    }

    private static String guessMime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_CAMERA) return;
        PermissionRequest req = pendingWebPermission;
        pendingWebPermission = null;
        if (req == null) return;
        try {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else {
                req.deny();
            }
        } catch (Exception err) {
            // разрешение уже отозвано WebView
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_VAULT_AUTH) {
            String id = pendingVaultAuthId == null ? "" : pendingVaultAuthId;
            pendingVaultAuthId = null;
            String key = "";
            if (resultCode == RESULT_OK && webBridge != null) {
                grantVaultKeyAccess();
                try {
                    key = webBridge.vaultKeyLoad();
                } catch (Exception err) {
                    key = "";
                }
            }
            deliverVaultKeyAuth(id, key);
            return;
        }
        if (requestCode == REQ_FILE_CHOOSER) {
            if (fileChooserCallback != null) {
                Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                fileChooserCallback.onReceiveValue(results);
                fileChooserCallback = null;
            }
        }
    }

    public void applySystemBars(final String colorHex, final boolean light) {
        runOnUiThread(() -> {
            try {
                int color = Color.parseColor(colorHex);
                Window window = getWindow();
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
                View decor = window.getDecorView();
                int flags = decor.getSystemUiVisibility();
                if (light) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) {
                        flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) {
                        flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                }
                decor.setSystemUiVisibility(flags);
                if (webView != null) webView.setBackgroundColor(color);
            } catch (Exception err) {
                // некорректный цвет — игнорируем
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return window.CardMinderHandleBack?String(window.CardMinderHandleBack()):'false';}catch(e){return 'false';}})()",
                value -> {
                    if (!"\"true\"".equals(value)) {
                        finish();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("CardMinderAndroid");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
