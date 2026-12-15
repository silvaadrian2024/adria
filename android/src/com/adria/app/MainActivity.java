package com.adria.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private WebView webView;
    private static final String DEFAULT_URL = "https://silva.tailf0deff.ts.net:8443/";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences("adria", MODE_PRIVATE);
        String url = prefs.getString("url", "");
        if (url.isEmpty()) {
            showSetup(prefs);
        } else {
            showWeb(url);
        }
    }

    private void showSetup(final SharedPreferences prefs) {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0d0d0d"));
        root.setPadding(56, 140, 56, 56);
        root.setGravity(Gravity.CENTER_HORIZONTAL);

        TextView title = new TextView(this);
        title.setText("Adria");
        title.setTextColor(Color.parseColor("#f4f4f5"));
        title.setTextSize(32);
        title.setGravity(Gravity.CENTER);

        TextView sub = new TextView(this);
        sub.setText("Escribe la direccion de tu Adria (PC con Tailscale encendido)");
        sub.setTextColor(Color.parseColor("#96969b"));
        sub.setTextSize(14);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, 14, 0, 30);

        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(DEFAULT_URL);
        input.setTextColor(Color.parseColor("#f4f4f5"));
        input.setHintTextColor(Color.parseColor("#6b6b70"));

        Button open = new Button(this);
        open.setText("Abrir Adria");
        open.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String value = input.getText().toString().trim();
                if (value.isEmpty()) return;
                if (!value.startsWith("http://") && !value.startsWith("https://")) {
                    value = "https://" + value;
                }
                prefs.edit().putString("url", value).apply();
                showWeb(value);
            }
        });

        root.addView(title);
        root.addView(sub);
        root.addView(input, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(open, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(root);
    }

    private void showWeb(String url) {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#1a1a1a"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient());
        setContentView(webView);
        webView.loadUrl(url);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
