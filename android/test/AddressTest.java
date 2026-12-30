package app.jarvis.phone;

/** Runs on a PC with plain Java: every line is an address and what it must become. */
public final class AddressTest {
    private static int failed;

    private static void check(String name, Object actual, Object expected) {
        if (expected.equals(actual)) return;
        failed++;
        System.out.println("FAILED " + name + ": expected " + expected + ", got " + actual);
    }

    private static String origin(String typed) {
        try {
            return Address.origin(typed);
        } catch (Address.Invalid e) {
            return e.unprotected ? "unprotected" : "invalid";
        }
    }

    public static void main(String[] args) {
        String[][] cases = {
            {"my-pc.example.ts.net", "https://my-pc.example.ts.net"}, {"  My-PC.Example.ts.net/ ", "https://my-pc.example.ts.net"},
            {"https://my-pc.example.ts.net/?new=1", "https://my-pc.example.ts.net"}, {"https://jarvis.example.com:8443/x", "https://jarvis.example.com:8443"},
            {"https://jarvis.example.com:443", "https://jarvis.example.com"}, {"100.64.0.1", "http://100.64.0.1:3214"}, {"100.127.255.255:9000", "http://100.127.255.255:9000"},
            {"http://100.100.1.2:3214", "http://100.100.1.2:3214"}, {"http://my-pc.example.ts.net:3214", "http://my-pc.example.ts.net:3214"},
            {"http://[fd7a:115c:a1e0::1]:3214", "http://[fd7a:115c:a1e0::1]:3214"}, {"http://192.168.1.5:3214", "unprotected"}, {"http://example.com", "unprotected"},
            {"http://100.63.0.1", "unprotected"}, {"http://100.128.0.1", "unprotected"}, {"http://100.64.0.1.example.com", "unprotected"}, {"http://evil-ts.net", "unprotected"},
            {"http://my-pc.ts.net.example.com", "unprotected"}, {"192.168.1.5", "https://192.168.1.5"}, {"", "invalid"}, {null, "invalid"}, {"ftp://my-pc.ts.net", "invalid"},
            {"javascript://my-pc.ts.net/%0aalert(1)", "invalid"}, {"file:///sdcard/x", "invalid"}, {"https://user:pass@my-pc.ts.net", "invalid"}, {"http://100.64.0.1@example.com", "invalid"},
            {"my pc", "invalid"}, {"https://", "invalid"}, {"https://-bad-.example.com", "invalid"}, {"https://my-pc.ts.net:99999", "invalid"}
        };
        for (String[] c : cases) check(String.valueOf(c[0]), origin(c[0]), c[1]);
        String home = "https://my-pc.ts.net";
        for (String url : new String[]{"https://my-pc.ts.net/", "https://MY-PC.ts.net/api/workspace/a%20b.txt?version=1", "https://my-pc.ts.net:443/#x|y"}) check("same " + url, Address.sameOrigin(home, url), true);
        for (String url : new String[]{"http://my-pc.ts.net/", "https://my-pc.ts.net:444/", "https://my-pc.ts.net.example.com/", "https://my-pc.ts.net@example.com/", "https://example.com/?https://my-pc.ts.net", "intent://my-pc.ts.net/#Intent;end", "blob:https://my-pc.ts.net/1", "about:blank", null})
            check("other " + url, Address.sameOrigin(home, url), false);
        if (failed > 0) System.exit(1);
        System.out.println("Address rules OK");
    }
}
