package app.jarvis.phone;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Decides which addresses the app may connect to. Has no Android code, so it can be tested on a PC. */
final class Address {
    /** The address cannot be used. unprotected means that it would send the access key in the clear. */
    static final class Invalid extends Exception {
        final boolean unprotected;
        Invalid(boolean unprotected) { this.unprotected = unprotected; }
    }

    private static final int JARVIS_PORT = 3214;
    private static final Pattern IPV4 = Pattern.compile("(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})");
    private static final Pattern NAME = Pattern.compile("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*");

    private Address() {}

    /** Turns what someone typed into an origin such as https://my-pc.example.ts.net. */
    static String origin(String typed) throws Invalid {
        String text = typed == null ? "" : typed.trim();
        if (text.isEmpty() || text.length() > 300) throw new Invalid(false);
        boolean bare = !text.contains("://");
        // A bare Tailscale number has no certificate, so it uses Jarvis's own port.
        if (bare) text = (isTailscaleNumber(text.split("[:/]", 2)[0]) ? "http://" : "https://") + text;
        URI uri;
        try {
            uri = new URI(text);
        } catch (URISyntaxException e) {
            throw new Invalid(false);
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        if (!(scheme.equals("https") || scheme.equals("http")) || uri.getRawUserInfo() != null || port == 0 || port > 65535) throw new Invalid(false);
        boolean v6 = host.startsWith("[");
        if (!v6 && !NAME.matcher(host).matches()) throw new Invalid(false);
        if (scheme.equals("http") && !isTailscale(host)) throw new Invalid(true);
        if (bare && scheme.equals("http") && port == -1) port = JARVIS_PORT;
        boolean standard = port == -1 || port == (scheme.equals("https") ? 443 : 80);
        return scheme + "://" + host + (standard ? "" : ":" + port);
    }

    /** Whether a link belongs to the connected Jarvis. Everything else opens in the browser. */
    static boolean sameOrigin(String origin, String url) {
        if (origin == null || url == null) return false;
        try {
            URI uri = new URI(url.split("[?#]", 2)[0]);
            if (uri.getScheme() == null || uri.getHost() == null || uri.getRawUserInfo() != null) return false;
            String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
            int port = uri.getPort(), usual = scheme.equals("https") ? 443 : 80;
            String found = scheme + "://" + uri.getHost().toLowerCase(Locale.ROOT) + (port == -1 || port == usual ? "" : ":" + port);
            return found.equals(origin);
        } catch (URISyntaxException e) {
            return false;
        }
    }

    static boolean isTailscale(String host) {
        return host.endsWith(".ts.net") || isTailscaleNumber(host) || host.startsWith("[fd7a:115c:a1e0:");
    }

    /** Tailscale gives devices numbers from 100.64.0.0 to 100.127.255.255. */
    private static boolean isTailscaleNumber(String host) {
        Matcher m = IPV4.matcher(host);
        if (!m.matches()) return false;
        for (int i = 1; i <= 4; i++) if (Integer.parseInt(m.group(i)) > 255) return false;
        int second = Integer.parseInt(m.group(2));
        return Integer.parseInt(m.group(1)) == 100 && second >= 64 && second <= 127;
    }
}
