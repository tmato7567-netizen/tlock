package app.tlock.saver;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;

@CapacitorPlugin(name = "TlockSaver")
public class TlockSaverPlugin extends Plugin {

    private String pendingSource;
    private String pendingName;

    private static String mimeOf(String name, String given) {
        if (given != null && !given.isEmpty() && !"application/octet-stream".equals(given)) return given;
        int dot = name.lastIndexOf('.');
        if (dot >= 0) {
            String ext = name.substring(dot + 1).toLowerCase();
            String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (m != null) return m;
        }
        return "application/octet-stream";
    }

    private static void copy(File src, OutputStream out) throws Exception {
        try (InputStream in = new FileInputStream(src); OutputStream o = out) {
            byte[] buf = new byte[128 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
            o.flush();
        }
    }

    private File sourceFile(String path) {
        if (path != null && path.startsWith("file://")) path = Uri.parse(path).getPath();
        return new File(path);
    }

    /** Option 2: system SAF picker, user chooses folder + filename. Never overwrites silently. */
    @PluginMethod
    public void saveAs(PluginCall call) {
        String name = call.getString("fileName", "file.tlock");
        pendingSource = call.getString("sourcePath");
        pendingName = name;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeOf(name, call.getString("mimeType")));
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, "saveAsResult");
    }

    @ActivityCallback
    private void saveAsResult(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null
                || result.getData().getData() == null) {
            call.reject("cancelled");
            return;
        }
        Uri uri = result.getData().getData();
        try {
            ContentResolver cr = getContext().getContentResolver();
            OutputStream out = cr.openOutputStream(uri, "wt");
            if (out == null) throw new Exception("cannot open destination");
            copy(sourceFile(pendingSource), out);
            String display = pendingName;
            try (Cursor c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) display = c.getString(0);
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("name", display);
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("save failed: " + e.getMessage());
        }
    }

    /** Option 1: public Downloads folder via MediaStore, unique name, never overwrites. */
    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        String name = call.getString("fileName", "file.tlock");
        File src = sourceFile(call.getString("sourcePath"));
        try {
            String savedName;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver cr = getContext().getContentResolver();
                savedName = uniqueDownloadsName(cr, name);
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, savedName);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeOf(savedName, call.getString("mimeType")));
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("MediaStore insert failed");
                OutputStream out = cr.openOutputStream(uri);
                if (out == null) throw new Exception("cannot open destination");
                copy(src, out);
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                File dest = uniqueFile(dir, name);
                copy(src, new FileOutputStream(dest));
                savedName = dest.getName();
            }
            JSObject ret = new JSObject();
            ret.put("name", savedName);
            ret.put("path", "Download/" + savedName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("save failed: " + e.getMessage());
        }
    }

    private String uniqueDownloadsName(ContentResolver cr, String name) {
        String base = name, ext = "";
        int dot = name.lastIndexOf('.');
        if (dot > 0) { base = name.substring(0, dot); ext = name.substring(dot); }
        String candidate = name;
        for (int i = 1; i < 1000; i++) {
            try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    new String[]{MediaStore.Downloads._ID},
                    MediaStore.Downloads.DISPLAY_NAME + "=?",
                    new String[]{candidate}, null)) {
                if (c == null || c.getCount() == 0) return candidate;
            } catch (Exception e) {
                return candidate;
            }
            candidate = base + " (" + i + ")" + ext;
        }
        return candidate;
    }

    private File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists()) return f;
        String base = name, ext = "";
        int dot = name.lastIndexOf('.');
        if (dot > 0) { base = name.substring(0, dot); ext = name.substring(dot); }
        for (int i = 1; i < 1000; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return f;
    }

    // ---- Opening a .tlock file from a file manager (VIEW intent) ----
    private Uri pendingUri;
    private String pendingOpenName;
    private long pendingOpenSize = -1L;
    private InputStream cachedStream;
    private long cachedPos = 0L;

    private static boolean endsWithTlock(String s) {
        return s != null && s.toLowerCase().endsWith(".tlock");
    }

    private void closeCachedStream() {
        if (cachedStream != null) {
            try { cachedStream.close(); } catch (Exception ignored) {}
            cachedStream = null;
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (uri == null) return;
        String displayName = null;
        long size = -1L;
        try (Cursor c = getContext().getContentResolver().query(uri,
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int si = c.getColumnIndex(OpenableColumns.SIZE);
                if (ni >= 0 && !c.isNull(ni)) displayName = c.getString(ni);
                if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
            }
        } catch (Exception ignored) {}
        if (!endsWithTlock(displayName) && !endsWithTlock(uri.getPath())) return;
        pendingUri = uri;
        pendingOpenName = displayName;
        pendingOpenSize = size;
        closeCachedStream();
        cachedPos = 0L;
        notifyListeners("tlockOpenFile", new JSObject(), true);
    }

    @PluginMethod
    public void getPendingFile(PluginCall call) {
        JSObject ret = new JSObject();
        if (pendingUri == null) {
            ret.put("has", false);
            call.resolve(ret);
            return;
        }
        ret.put("has", true);
        ret.put("name", pendingOpenName != null ? pendingOpenName : "file.tlock");
        ret.put("size", pendingOpenSize);
        call.resolve(ret);
    }

    @PluginMethod
    public void readPendingChunk(PluginCall call) {
        Double offsetD = call.getDouble("offset", 0d);
        long offset = offsetD == null ? 0L : Math.max(0L, offsetD.longValue());
        Double lengthD = call.getDouble("length", 0d);
        int length = lengthD == null ? 0 : lengthD.intValue();
        length = Math.max(0, Math.min(length, 4 * 1024 * 1024));
        if (pendingUri == null) {
            call.reject("no pending file");
            return;
        }
        try {
            if (cachedStream == null || offset != cachedPos) {
                closeCachedStream();
                cachedStream = getContext().getContentResolver().openInputStream(pendingUri);
                cachedPos = 0L;
                if (cachedStream == null) {
                    call.reject("cannot open file");
                    return;
                }
                long toSkip = offset;
                while (toSkip > 0) {
                    long skipped = cachedStream.skip(toSkip);
                    if (skipped > 0) {
                        toSkip -= skipped;
                        cachedPos += skipped;
                    } else {
                        if (cachedStream.read() < 0) break;
                        toSkip--;
                        cachedPos++;
                    }
                }
            }
            byte[] buffer = new byte[length];
            int total = 0;
            while (total < length) {
                int n = cachedStream.read(buffer, total, length - total);
                if (n < 0) break;
                total += n;
            }
            cachedPos += total;
            JSObject ret = new JSObject();
            ret.put("data", total > 0
                    ? Base64.encodeToString(
                            total == length ? buffer : Arrays.copyOf(buffer, total),
                            Base64.NO_WRAP)
                    : "");
            ret.put("bytes", total);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("read failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void clearPendingFile(PluginCall call) {
        pendingUri = null;
        pendingOpenName = null;
        pendingOpenSize = -1L;
        closeCachedStream();
        cachedPos = 0L;
        call.resolve();
    }
}
