package com.bawthub.app

import android.net.Uri
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.browser.auth.AuthTabIntent
import androidx.browser.customtabs.CustomTabsClient
import android.content.Intent
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.concurrent.thread

/** Whether an answer means "not signed in": refused, or sent to a sign-in proxy's page (a redirect). */
internal fun isSignedOut(status: Int): Boolean = status == 401 || status == 403 || status in 300..399

/**
 * Sign-in through the system browser (RFC 8252). Identity providers such as
 * Google refuse to sign in inside a WebView, so when the web app gets sent to a
 * sign-in page, the app opens the server's handoff page in Chrome's Auth Tab.
 * After the person confirms there, the server redirects to
 * https://<server>/api/shell/handoff/done?code=…; Chrome hands that redirect
 * only to the app the server's Digital Asset Links name (this one), as an
 * activity result. The app then posts the code with its PKCE verifier from
 * native code and stores the returned session cookies in the WebView. See
 * frontend/server/routes/shellHandoff.ts.
 *
 * Chrome looks for the Digital Asset Links on port 443 only, so on a server with
 * another port the redirect is an app-only LINK_SCHEME link instead, which the
 * Auth Tab returns to the app that opened it.
 */
class SignIn(
    private val activity: ComponentActivity,
    private val server: () -> Uri,
    private val reload: () -> Unit,
    /** Shows the bundled page, which says the [problem] and offers to sign in again. */
    private val showProblem: () -> Unit,
) {
    companion object {
        private const val TAG = "BawtHubSignIn"
        const val DONE_PATH = "/api/shell/handoff/done"
        private const val LINK_SCHEME = "bawthub-app"
        private const val UNFINISHED = "Sign-in didn't finish. Try again."

        private fun b64(bytes: ByteArray): String =
            Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

        /**
         * True when [url] leaves the server for a sign-in page that would send the
         * user back to it (the return address appears in the URL, as `rd=`,
         * `redirect_uri=` and the like carry it). Such pages can't work in a WebView.
         */
        fun isSignInRedirect(url: Uri, server: Uri): Boolean {
            if (url.scheme != "https" || url.host == null || url.host == server.host) return false
            val origin = "${server.scheme}://${server.host}"
            val text = url.toString()
            return text.contains(origin) || text.contains(Uri.encode(origin))
        }
    }

    private var verifier: String? = null
    private var startedAt = 0L

    /** Why the last sign-in ended without one, until one succeeds. Set on the main thread, read on the plugin's. */
    @Volatile
    var problem: String? = null
        private set

    /** Without a session the web view is empty, so a sign-in that ends early must leave a way back. */
    private fun offerAgain(message: String) {
        problem = message
        showProblem()
    }

    // Must be registered before the activity starts.
    private val launcher: ActivityResultLauncher<Intent> =
        AuthTabIntent.registerActivityResultLauncher(activity) { result -> onResult(result) }

    fun start() {
        // A redirect loop (several sign-in pages in a row) opens one tab, not many.
        // A tab that has come back (no verifier) doesn't hold up the next try.
        if (verifier != null && System.currentTimeMillis() - startedAt < 3_000) return
        val browser = authTabBrowser()
        if (browser == null) {
            Log.w(TAG, "no Auth Tab browser among ${customTabBrowsers()}")
            return offerAgain("Signing in needs Chrome 137 or newer. Update Chrome, then tap Sign in.")
        }
        val v = b64(ByteArray(32).also { SecureRandom().nextBytes(it) })
        val challenge = b64(MessageDigest.getInstance("SHA-256").digest(v.toByteArray(Charsets.US_ASCII)))
        verifier = v
        startedAt = System.currentTimeMillis()
        val base = server()
        val otherPort = base.port > 0 && base.port != 443
        val start = base.buildUpon().path("/api/shell/handoff/start").clearQuery()
            .appendQueryParameter("challenge", if (otherPort) "$challenge.android" else challenge).build()
        val tab = AuthTabIntent.Builder().build()
        // Pin the browser that supports Auth Tab, even when the default browser doesn't.
        tab.intent.setPackage(browser)
        if (otherPort) tab.launch(launcher, start, LINK_SCHEME)
        else tab.launch(launcher, start, base.host!!, DONE_PATH)
    }

    /** Installed browsers that offer Custom Tabs (needs the <queries> entry on Android 11+). */
    private fun customTabBrowsers(): List<String> {
        val service = Intent("android.support.customtabs.action.CustomTabsService")
        return activity.packageManager.queryIntentServices(service, 0)
            .mapNotNull { it.serviceInfo?.packageName }
            .distinct()
    }

    /**
     * A browser that supports Auth Tab: Chrome first (stable, then beta/dev/canary),
     * then the default browser, then any other. Samsung Internet as the default
     * offers Custom Tabs but not Auth Tab, so it must not end the search.
     */
    private fun authTabBrowser(): String? {
        val installed = customTabBrowsers()
        val default = CustomTabsClient.getPackageName(activity, null)
        val chrome = listOf("com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary")
        val order = (chrome.filter { it in installed } + listOfNotNull(default) + installed).distinct()
        return order.firstOrNull { CustomTabsClient.isAuthTabSupported(activity, it) }
    }

    private fun onResult(result: AuthTabIntent.AuthResult) {
        val v = verifier
        verifier = null
        val code = result.resultUri?.getQueryParameter("code")
        if (result.resultCode == AuthTabIntent.RESULT_CANCELED) return offerAgain("Sign in to use BawtHub.")
        val late = System.currentTimeMillis() - startedAt > 5 * 60_000
        if (result.resultCode != AuthTabIntent.RESULT_OK || v == null || code == null || late) {
            Log.w(TAG, "no usable answer: result ${result.resultCode}, started here ${v != null}, code ${code != null}, late $late")
            return offerAgain(UNFINISHED)
        }
        val base = server()
        val origin = "${base.scheme}://${base.host}${if (base.port > 0) ":${base.port}" else ""}"
        thread(name = "bawthub-signin") {
            val ok = try {
                claim(origin, code, v)
            } catch (e: Exception) {
                Log.w(TAG, "claim failed", e)
                false
            }
            activity.runOnUiThread {
                if (!ok) return@runOnUiThread offerAgain(UNFINISHED)
                problem = null
                reload()
            }
        }
    }

    /** Posts the code and verifier; copies the returned session cookies into the WebView. */
    private fun claim(origin: String, code: String, verifier: String): Boolean {
        val conn = URL("$origin/api/shell/handoff/claim").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.instanceFollowRedirects = false
            conn.doOutput = true
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            conn.setRequestProperty("Origin", origin)
            val body = "code=${URLEncoder.encode(code, "UTF-8")}&verifier=${URLEncoder.encode(verifier, "UTF-8")}"
            conn.outputStream.use { it.write(body.toByteArray()) }
            if (conn.responseCode != 200) return false
            val cookies = conn.headerFields.entries
                .filter { it.key.equals("Set-Cookie", ignoreCase = true) }
                .flatMap { it.value }
            if (cookies.isEmpty()) return false
            val jar = CookieManager.getInstance()
            cookies.forEach { jar.setCookie(origin, it) }
            jar.flush()
            return true
        } finally {
            conn.disconnect()
        }
    }
}
