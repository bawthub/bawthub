package com.bawthub.app

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class ManifestQueriesTest {
    /** Android hides other apps unless `<queries>` names what they do; Capacitor then opens the gallery instead. */
    @Test
    fun theCameraAppIsVisible() {
        val manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/AndroidManifest.xml"))
        val queries = manifest.getElementsByTagName("queries").item(0) as Element
        val actions = queries.getElementsByTagName("action")
        val names = (0 until actions.length).map { (actions.item(it) as Element).getAttribute("android:name") }
        assertTrue(names.toString(), "android.media.action.IMAGE_CAPTURE" in names)
    }
}
