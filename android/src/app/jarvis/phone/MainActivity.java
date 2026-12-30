package app.jarvis.phone;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A connection screen, then the Jarvis page from the user's own PC. */
public final class MainActivity extends Activity {
    private static final int FILES = 1, MICROPHONE = 2;
    // A file from the page passes through memory twice, so keep it moderate.
    private static final int LARGEST_FILE = 32 * 1024 * 1024;
    private static final String CHANGE = "app.jarvis.phone.CHANGE", ORIGIN = "origin";

    // The page builds most downloads itself, as blobs that only it can read.
    // Hand those over when their link is used.
    private static final String DOWNLOADS = "(()=>{if(window.__jarvisSave)return;window.__jarvisSave=true;"
        + "const blobs=new Map(),make=URL.createObjectURL.bind(URL),click=HTMLElement.prototype.click;"
        + "URL.createObjectURL=o=>{const u=make(o);if(o instanceof Blob){blobs.set(u,o);if(blobs.size>8)blobs.delete(blobs.keys().next().value)}return u};"
        + "const save=a=>{const b=a.hasAttribute('download')&&blobs.get(a.href);if(!b)return false;const name=a.download||'jarvis-file';"
        + "if(b.size>" + LARGEST_FILE + "){JarvisPhone.tooLarge();return true}const r=new FileReader();"
        + "r.onload=()=>JarvisPhone.save(name,String(r.result).split(',')[1]||'');r.readAsDataURL(b);return true};"
        + "HTMLAnchorElement.prototype.click=function(){if(!save(this))click.call(this)};"
        + "document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[download]');if(a&&save(a))e.preventDefault()},true)})()";

    private final ExecutorService work = Executors.newCachedThreadPool();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SharedPreferences settings;
    private FrameLayout root;
    private View panel, column;
    private EditText address, code;
    private TextView message;
    private Button connect;
    private WebView web;
    private String origin;
    private boolean opening, pageFailed, checkingSession;
    private int attempt;
    private ValueCallback<Uri[]> chosen;
    private PermissionRequest voice;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        settings = getSharedPreferences("connection", MODE_PRIVATE);
        drawBehindBars();
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
        panel = buildPanel();
        root.addView(panel);
        // After the system restarts the app, a used "Change PC" does not count again.
        begin(state == null && CHANGE.equals(getIntent().getAction()));
    }

    /** From Android 15 on this is always the case. */
    @SuppressWarnings("deprecation")
    private void drawBehindBars() { if (Build.VERSION.SDK_INT < 35) getWindow().setDecorFitsSystemWindows(false); }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (CHANGE.equals(intent.getAction())) begin(true);
    }

    private void begin(boolean change) {
        String saved = settings.getString(ORIGIN, null);
        if (saved != null) address.setText(saved);
        if (saved != null && !change) { check(saved, null); return; }
        // Drop anything still on its way, so that it cannot cover this screen.
        attempt++;
        if (opening) { opening = false; closePage(); }
        showPanel(0, null);
    }

    // ------------------------------------------------------------- connection

    private View buildPanel() {
        int gap = dp(16);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(dp(24), dp(48), dp(24), dp(24));
        TextView title = label(R.string.title, 24, Color.WHITE);
        title.setAccessibilityHeading(true);
        column.addView(title);
        column.addView(label(R.string.intro, 16, 0xffb8b8b8), spaced(gap / 2));
        address = field(column, R.string.address, R.string.address_hint, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        code = field(column, R.string.code, R.string.code_hint, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        address.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        code.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        code.setOnEditorActionListener((view, action, event) -> { if (action == EditorInfo.IME_ACTION_GO) submit(); return action == EditorInfo.IME_ACTION_GO; });
        message = label(0, 16, 0xffffc266);
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        column.addView(message, spaced(gap));
        connect = new Button(this);
        connect.setText(R.string.connect);
        connect.setMinHeight(dp(48));
        connect.setOnClickListener(view -> submit());
        column.addView(connect, spaced(gap));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.BLACK);
        FrameLayout centre = new FrameLayout(this);
        centre.addView(column, new FrameLayout.LayoutParams(columnWidth(), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));
        this.column = column;
        scroll.addView(centre);
        return scroll;
    }

    /** Fills a phone and stays readable on a tablet or in landscape. */
    private int columnWidth() {
        int wide = dp(520), screen = getResources().getDisplayMetrics().widthPixels;
        return screen <= wide ? ViewGroup.LayoutParams.MATCH_PARENT : wide;
    }

    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        ViewGroup.LayoutParams size = column.getLayoutParams();
        size.width = columnWidth();
        column.setLayoutParams(size);
    }

    private EditText field(LinearLayout column, int name, int hint, int type) {
        TextView label = label(name, 14, Color.WHITE);
        column.addView(label, spaced(dp(20)));
        EditText input = new EditText(this);
        input.setId(View.generateViewId());
        input.setInputType(type);
        input.setSingleLine(true);
        input.setHint(hint);
        input.setTextColor(Color.WHITE);
        input.setHintTextColor(0xff8a8a8a);
        input.setMinHeight(dp(48));
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        label.setLabelFor(input.getId());
        column.addView(input, spaced(0));
        return input;
    }

    private TextView label(int text, int size, int color) {
        TextView view = new TextView(this);
        if (text != 0) view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private LinearLayout.LayoutParams spaced(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = top;
        return params;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void showPanel(int text, String detail) {
        busy(false);
        if (web != null) web.setVisibility(View.GONE);
        panel.setVisibility(View.VISIBLE);
        message.setText(detail != null ? detail : text != 0 ? getString(text) : "");
        message.setVisibility(message.length() == 0 ? View.GONE : View.VISIBLE);
    }

    private void showPage() {
        busy(false);
        root.getWindowInsetsController().hide(WindowInsets.Type.ime());
        panel.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.requestFocus();
    }

    private void busy(boolean on) {
        connect.setEnabled(!on);
        connect.setText(on ? R.string.connecting : R.string.connect);
        address.setEnabled(!on);
        code.setEnabled(!on);
    }

    private void submit() {
        if (!connect.isEnabled()) return;
        try {
            String target = Address.origin(address.getText().toString());
            address.setText(target);
            String entered = code.getText().toString().trim();
            check(target, entered.isEmpty() ? null : entered);
        } catch (Address.Invalid e) {
            showPanel(e.unprotected ? R.string.not_private : R.string.bad_address, null);
        }
    }

    /** Finds out who answers before anything is opened, so problems get a clear text. */
    private void check(String target, String pairingCode) {
        int mine = ++attempt;
        showPanel(0, null);
        busy(true);
        CookieManager cookies = CookieManager.getInstance();
        String cookie = cookies.getCookie(target);
        work.execute(() -> {
            String fresh = null;
            Client.Problem problem = null;
            boolean paired = false;
            try {
                paired = Client.paired(target, cookie);
                if (!paired && pairingCode != null) {
                    fresh = Client.pair(target, pairingCode, "Android · " + Build.MODEL);
                    paired = true;
                }
            } catch (Client.Problem e) {
                problem = e;
            }
            Client.Problem failed = problem;
            String received = fresh;
            boolean ready = paired;
            ui.post(() -> {
                if (mine != attempt || isDestroyed()) return;
                if (failed != null) { showPanel(failed.text, failed.detail); return; }
                settings.edit().putString(ORIGIN, target).apply();
                if (!ready) { showPanel(R.string.need_code, null); code.requestFocus(); return; }
                code.setText("");
                if (received == null) { open(target); return; }
                cookies.setCookie(target, received, done -> { cookies.flush(); if (mine == attempt && !isDestroyed()) open(target); });
            });
        });
    }

    // ------------------------------------------------------------- Jarvis page

    private void open(String target) {
        closePage();
        origin = target;
        opening = true;
        pageFailed = false;
        web = new WebView(this);
        web.setVisibility(View.INVISIBLE);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ServiceWorkerWebSettings worker = ServiceWorkerController.getInstance().getServiceWorkerWebSettings();
        worker.setAllowFileAccess(false);
        worker.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(new Page(), "JarvisPhone");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Prompts());
        web.setDownloadListener((url, agent, disposition, type, length) -> download(url, disposition));
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(origin + "/");
    }

    private void closePage() {
        answerFiles(null);
        denyVoice();
        if (web == null) return;
        root.removeView(web);
        web.destroy();
        web = null;
    }

    private final class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (Address.sameOrigin(origin, url)) return false;
            // Only real web links leave the app. Links to other apps do nothing.
            if (request.isForMainFrame() && (url.startsWith("https://") || url.startsWith("http://"))) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException e) {
                    toast(getString(R.string.no_app));
                }
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) { view.evaluateJavascript(DOWNLOADS, null); }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != web || pageFailed) return;
            view.evaluateJavascript(DOWNLOADS, null);
            if (!opening) return;
            opening = false;
            showPage();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (view == web && request.isForMainFrame()) fail(R.string.page_failed);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (view != web) return;
            if (request.isForMainFrame()) fail(R.string.page_failed);
            else if (response.getStatusCode() == 401 && Address.sameOrigin(origin, request.getUrl().toString())) checkSession();
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (view == web) fail(R.string.not_secure);
        }

        private void fail(int text) {
            opening = false;
            pageFailed = true;
            showPanel(text, null);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == web) { closePage(); showPanel(R.string.page_failed, null); }
            return true;
        }
    }

    /** Jarvis refused something. Ask for a new code only when this phone is no longer paired. */
    private void checkSession() {
        if (checkingSession) return;
        checkingSession = true;
        int mine = attempt;
        String from = origin, cookie = CookieManager.getInstance().getCookie(from);
        work.execute(() -> {
            boolean paired = true;
            try {
                paired = Client.paired(from, cookie);
            } catch (Client.Problem e) {
                // The page itself shows that the PC cannot be reached.
            }
            boolean ended = !paired;
            ui.post(() -> {
                checkingSession = false;
                if (!ended || mine != attempt || isDestroyed()) return;
                closePage();
                showPanel(R.string.need_code, null);
            });
        });
    }

    private final class Prompts extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            answerFiles(null);
            chosen = callback;
            // Jarvis checks the types itself. A list of endings would hide files here.
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(pick, FILES);
            } catch (ActivityNotFoundException e) {
                answerFiles(null);
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean microphone = request.getResources().length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0]);
            if (!microphone || !Address.sameOrigin(origin, request.getOrigin().toString())) { request.deny(); return; }
            denyVoice();
            voice = request;
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) allowVoice();
            else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) { if (voice == request) voice = null; }
    }

    private void allowVoice() {
        if (voice == null) return;
        voice.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        voice = null;
    }

    private void denyVoice() {
        if (voice == null) return;
        voice.deny();
        voice = null;
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (request != MICROPHONE) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) allowVoice();
        else { denyVoice(); toast(getString(R.string.mic_off)); }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != FILES) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null && many.getItemCount() > 0) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) files = new Uri[]{data.getData()};
        }
        answerFiles(files);
    }

    private void answerFiles(Uri[] files) {
        if (chosen == null) return;
        // Never hand over the app's own files, only what the picker offers.
        if (files != null) for (Uri file : files) if (file == null || !ContentResolver.SCHEME_CONTENT.equals(file.getScheme())) { files = null; break; }
        chosen.onReceiveValue(files);
        chosen = null;
    }

    // ------------------------------------------------------------- downloads

    /** The page can only save a file or say that one is too large. */
    private final class Page {
        @JavascriptInterface
        public void save(String name, String base64) {
            if (base64 == null || base64.length() > LARGEST_FILE / 3 * 4 + 8) { tooLarge(); return; }
            try {
                store(name, new ByteArrayInputStream(Base64.decode(base64, Base64.DEFAULT)));
            } catch (IllegalArgumentException | IOException e) {
                toast(getString(R.string.save_failed));
            }
        }

        @JavascriptInterface
        public void tooLarge() { toast(getString(R.string.too_large)); }
    }

    /** The name that Jarvis sent. Android's own helper would turn notes.txt into notes.bin. */
    static String fileName(String url, String disposition) {
        String sent = disposition == null ? "" : disposition;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("filename\\*=UTF-8''([^;\\s]+)", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(sent);
        if (m.find()) return Uri.decode(m.group(1));
        m = java.util.regex.Pattern.compile("filename=\"([^\"]+)\"|filename=([^;\\s]+)", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(sent);
        if (m.find()) return m.group(1) != null ? m.group(1) : m.group(2);
        return Uri.parse(url).getLastPathSegment();
    }

    private void download(String url, String disposition) {
        if (!Address.sameOrigin(origin, url)) return;
        String from = origin, path = url.substring(url.indexOf('/', url.indexOf("://") + 3)), cookie = CookieManager.getInstance().getCookie(origin);
        work.execute(() -> {
            HttpURLConnection c = null;
            try {
                c = Client.open(from, path, cookie);
                if (c.getResponseCode() != 200) throw new IOException("Status");
                try (InputStream in = c.getInputStream()) { store(fileName(url, disposition), in); }
            } catch (IOException e) {
                toast(getString(R.string.save_failed));
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    private void store(String name, InputStream in) throws IOException {
        String clean = String.valueOf(name).replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^\\.+", "").trim();
        if (clean.isEmpty()) clean = "jarvis-file";
        if (clean.length() > 120) clean = clean.substring(clean.length() - 120);
        // Android adds another ending when name and type do not fit together.
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(clean.substring(clean.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        ContentResolver resolver = getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, clean);
        values.put(MediaStore.Downloads.MIME_TYPE, type == null ? "application/octet-stream" : type);
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (file == null) throw new IOException("No file");
        try (OutputStream out = resolver.openOutputStream(file)) {
            if (out == null) throw new IOException("No file");
            byte[] part = new byte[65536];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
        } catch (IOException e) {
            resolver.delete(file, null, null);
            throw e;
        }
        values.clear();
        values.put(MediaStore.Downloads.IS_PENDING, 0);
        resolver.update(file, values, null, null);
        toast(getString(R.string.saved, clean));
    }

    private void toast(String text) { ui.post(() -> Toast.makeText(getApplicationContext(), text, Toast.LENGTH_LONG).show()); }

    // ------------------------------------------------------------- lifecycle

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        boolean page = web != null && !opening && !pageFailed;
        if (page && web.getVisibility() != View.VISIBLE && connect.isEnabled()) showPage();
        else if (page && web.getVisibility() == View.VISIBLE) {
            WebView current = web;
            current.evaluateJavascript("(()=>{const picker=document.querySelector('#model-dialog[open]');"
                    + "if(picker){picker.close();return true}"
                    + "if(document.querySelector('dialog[open],:popover-open'))return false;"
                    + "const panel=document.querySelector('#app[data-phone]')?.dataset.drawer;"
                    + "if(!panel)return false;document.getElementById('phone-close-'+panel).click();return true})()", result -> {
                if (web != current || isFinishing() || isDestroyed() || "true".equals(result)) return;
                if (current.canGoBack()) current.goBack();
                else moveTaskToBack(true);
            });
        }
        else moveTaskToBack(true);
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        attempt++;
        closePage();
        work.shutdownNow();
        super.onDestroy();
    }
}
