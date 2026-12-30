package app.jarvis.phone;

import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/** The few requests the app makes itself. The Jarvis page does everything else. */
final class Client {
    /** A problem to show: a text from the app, or one sent by Jarvis. */
    static final class Problem extends Exception {
        final int text;
        final String detail;
        Problem(int text) { this.text = text; this.detail = null; }
        Problem(String detail) { this.text = 0; this.detail = detail; }
    }

    private static final int LIMIT = 64 * 1024;

    private Client() {}

    /** Checks that Jarvis answers and whether this phone is already paired. */
    static boolean paired(String origin, String cookie) throws Problem {
        HttpURLConnection c = null;
        try {
            c = open(origin, "/api/web/session", cookie);
            int status = c.getResponseCode();
            JSONObject body = json(c, status);
            // Tailscale answers in place of Jarvis while Jarvis is closed.
            if (status >= 502 && status <= 504) throw new Problem(R.string.no_answer);
            if (status == 403) throw new Problem(R.string.remote_off);
            if (status != 200 || body == null || !body.has("paired") || !body.has("remoteAccess")) throw new Problem(R.string.not_jarvis);
            return body.optBoolean("paired");
        } catch (IOException e) {
            throw explain(e);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Trades a one-time code for the session cookie, returned as Jarvis sent it. */
    static String pair(String origin, String code, String device) throws Problem {
        HttpURLConnection c = null;
        try {
            byte[] body = new JSONObject().put("code", code).put("deviceName", device).toString().getBytes(StandardCharsets.UTF_8);
            c = open(origin, "/api/web/pair", null);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = c.getOutputStream()) { out.write(body); }
            int status = c.getResponseCode();
            JSONObject answer = json(c, status);
            if (status == 200) {
                for (Map.Entry<String, List<String>> header : c.getHeaderFields().entrySet()) {
                    if (!"set-cookie".equalsIgnoreCase(header.getKey())) continue;
                    for (String value : header.getValue()) if (value.startsWith("jarvis_session=")) {
                        // On an https address the key must never travel over plain http.
                        return origin.startsWith("https:") && !value.toLowerCase(Locale.ROOT).contains("; secure") ? value + "; Secure" : value;
                    }
                }
            }
            String detail = answer == null ? "" : answer.optString("error");
            if (detail.isEmpty()) throw new Problem(R.string.not_jarvis);
            throw new Problem(detail.substring(0, Math.min(300, detail.length())));
        } catch (JSONException e) {
            throw new Problem(R.string.not_jarvis);
        } catch (IOException e) {
            throw explain(e);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static HttpURLConnection open(String origin, String path, String cookie) throws IOException {
        HttpURLConnection c;
        try {
            c = (HttpURLConnection) new URI(origin + path).toURL().openConnection();
        } catch (URISyntaxException e) {
            throw new IOException(e);
        }
        // A redirect could carry the cookie to another address.
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(12000);
        c.setReadTimeout(20000);
        if (cookie != null) c.setRequestProperty("Cookie", cookie);
        return c;
    }

    private static JSONObject json(HttpURLConnection c, int status) throws IOException {
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) return null;
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int n; (n = stream.read(part)) > 0; ) {
                if (out.size() + n > LIMIT) return null;
                out.write(part, 0, n);
            }
            return new JSONObject(out.toString("UTF-8"));
        } catch (JSONException e) {
            return null;
        }
    }

    static Problem explain(IOException e) {
        // Off unless someone turns it on with: adb shell setprop log.tag.Jarvis DEBUG
        if (Log.isLoggable("Jarvis", Log.DEBUG)) Log.d("Jarvis", "Connection problem", e);
        if (e instanceof UnknownHostException) return new Problem(R.string.not_found);
        if (e instanceof SSLException && !(e.getCause() instanceof SocketTimeoutException)) return new Problem(R.string.not_secure);
        return new Problem(R.string.no_answer);
    }
}
