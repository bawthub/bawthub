package com.bawthub.app

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class ManifestQueriesTest {
    private val manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder()
        .parse(File("src/main/AndroidManifest.xml"))

    /** The suspected reason Google Play Protect blocked the app as harmful (TASK-4703). */
    @Test
    fun theAppNeverAsksToInstallApps() {
        val permissions = manifest.getElementsByTagName("uses-permission")
        val names = (0 until permissions.length).map { (permissions.item(it) as Element).getAttribute("android:name") }
        assertTrue(names.toString(), names.none { "INSTALL_PACKAGES" in it || "UPDATE_PACKAGES" in it })
    }

    /** Android hides other apps unless `<queries>` names what they do; Capacitor then opens the gallery instead. */
    @Test
    fun theCameraAppIsVisible() {
        val queries = manifest.getElementsByTagName("queries").item(0) as Element
        val actions = queries.getElementsByTagName("action")
        val names = (0 until actions.length).map { (actions.item(it) as Element).getAttribute("android:name") }
        assertTrue(names.toString(), "android.media.action.IMAGE_CAPTURE" in names)
    }
}
