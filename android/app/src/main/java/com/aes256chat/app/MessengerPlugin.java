package com.aes256chat.app;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Hands an (already encrypted) envelope straight to a messenger app, and looks at the clipboard
 * without triggering Android's "pasted from clipboard" notice more often than needed.
 *
 * Both allowlists below mirror src/lib/transport/channels.ts. They are repeated here on purpose:
 * whatever the web layer asks for, this plugin only ever starts one of these apps with one of
 * these link shapes. It never opens a browser and never targets an arbitrary package.
 * (Packages are matched by name, not by signing certificate.)
 */
@CapacitorPlugin(name = "Messenger")
public class MessengerPlugin extends Plugin {
    private static final Set<String> PACKAGES = new HashSet<>(
        Arrays.asList(
            "org.telegram.messenger",
            "org.telegram.messenger.web",
            "org.thunderdog.challegram",
            "com.whatsapp",
            "com.whatsapp.w4b",
            "org.thoughtcrime.securesms",
            "ch.threema.app",
            "ch.threema.app.libre",
            "ch.threema.app.hms",
            "ch.threema.app.work"
        )
    );
    // Exactly the three direct-chat links nativeChatLink() builds: fixed host, a well-formed
    // handle, and nothing but the percent-encoded envelope as the only parameter.
    private static final String TEXT = "[A-Za-z0-9%._~!*'()-]+";
    private static final Pattern[] LINKS = {
        Pattern.compile("^tg://resolve\\?domain=[A-Za-z][A-Za-z0-9_]{3,31}&text=" + TEXT + "$"),
        Pattern.compile("^https://wa\\.me/[1-9][0-9]{6,14}\\?text=" + TEXT + "$"),
        Pattern.compile("^https://threema\\.id/[A-Z0-9*][A-Z0-9]{7}\\?text=" + TEXT + "$")
    };
    private static final int MAX_URL = 16_000;
    /** Intent extras travel through Binder (about 1 MB per transaction, UTF-16): stay well below. */
    private static final int MAX_TEXT = 100_000;
    private static final int MAX_CLIP = 200_000;
    /** The only thing the clipboard watcher is interested in: a message envelope (shield emoji + "MSG:"). */
    private static final String MESSAGE_MARKER = "🛡️MSG:";
    private static final String EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE";

    /**
     * open({ text, packages, url? }) → { how: "link" | "send" | "none" }
     * Tries the direct-chat link inside each package first, then the package's share activity.
     * "none" means no listed app took it; the web layer then falls back to the share sheet.
     */
    @PluginMethod
    public void open(PluginCall call) {
        String text = call.getString("text");
        String url = call.getString("url");
        List<String> packages = allowedPackages(call.getArray("packages"));
        if (text == null || text.isEmpty() || text.length() > MAX_TEXT || packages.isEmpty()) {
            resolve(call, "none");
            return;
        }
        if (url != null && allowedLink(url)) {
            Uri uri = Uri.parse(url);
            for (String pkg : packages) {
                Intent view = new Intent(Intent.ACTION_VIEW, uri);
                view.setPackage(pkg);
                if (start(view)) {
                    resolve(call, "link");
                    return;
                }
            }
        }
        for (String pkg : packages) {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_TEXT, text);
            send.setPackage(pkg);
            if (start(send)) {
                resolve(call, "send");
                return;
            }
        }
        resolve(call, "none");
    }

    /**
     * clipboardStamp() → { stamp }: when the current text clip was set, 0 if there is none.
     * Reads metadata only, so Android shows no clipboard notice for it.
     */
    @PluginMethod
    public void clipboardStamp(PluginCall call) {
        long stamp = 0;
        try {
            ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip()) {
                ClipDescription d = cm.getPrimaryClipDescription();
                if (d != null && (d.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) || d.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML))) {
                    // Before API 26 there is no timestamp (and no clipboard notice either): report "new" every time.
                    stamp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? d.getTimestamp() : System.currentTimeMillis();
                    if (stamp <= 0) stamp = 1;
                }
            }
        } catch (Exception ignored) {
            // not focused, or the clipboard service refused: treat as empty
        }
        JSObject r = new JSObject();
        r.put("stamp", stamp);
        call.resolve(r);
    }

    /**
     * clipboardText() → { text }: the current clip if (and only if) it contains a message
     * envelope, else null. The web layer never gets to see other clipboard content, clips the
     * source app marked as sensitive (password managers) are not read at all, and content URIs
     * are never resolved.
     */
    @PluginMethod
    public void clipboardText(PluginCall call) {
        String text = null;
        try {
            ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            ClipDescription d = cm == null ? null : cm.getPrimaryClipDescription();
            PersistableBundle extras = d == null ? null : d.getExtras();
            boolean sensitive = extras != null && extras.getBoolean(EXTRA_IS_SENSITIVE, false);
            ClipData clip = cm == null || sensitive ? null : cm.getPrimaryClip();
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence t = clip.getItemAt(0).getText();
                if (t != null && t.length() <= MAX_CLIP) {
                    String s = t.toString();
                    if (s.contains(MESSAGE_MARKER)) text = s;
                }
            }
        } catch (Exception ignored) {
            // same as above
        }
        JSObject r = new JSObject();
        r.put("text", text == null ? JSObject.NULL : text);
        call.resolve(r);
    }

    private void resolve(PluginCall call, String how) {
        JSObject r = new JSObject();
        r.put("how", how);
        call.resolve(r);
    }

    private boolean start(Intent intent) {
        try {
            getActivity().startActivity(intent);
            return true;
        } catch (Exception e) {
            // Not installed, does not accept this intent, or the system refused it (e.g. payload
            // too large). Capacitor would turn an uncaught exception here into an app crash.
            return false;
        }
    }

    private static boolean allowedLink(String url) {
        if (url.length() > MAX_URL) return false;
        for (Pattern p : LINKS) if (p.matcher(url).matches()) return true;
        return false;
    }

    private static List<String> allowedPackages(JSArray requested) {
        List<String> out = new ArrayList<>();
        if (requested == null) return out;
        for (int i = 0; i < requested.length(); i++) {
            String pkg = requested.optString(i, null);
            if (pkg != null && PACKAGES.contains(pkg) && !out.contains(pkg)) out.add(pkg);
        }
        return out;
    }
}
