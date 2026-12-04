package com.poshero.display

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogicTest {
    private val sha = "a".repeat(64)

    @Test fun parseCounterUrl_acceptsIpAndFullUrl() {
        assertEquals("http://192.168.1.20:8080/display", Logic.parseCounterUrl("192.168.1.20"))
        assertEquals("http://192.168.1.20:8095/display", Logic.parseCounterUrl(" 192.168.1.20:8095 "))
        assertEquals("http://10.0.0.5:8095/display", Logic.parseCounterUrl("http://10.0.0.5:8095/display"))
        assertEquals("http://pos-pc:8080/display", Logic.parseCounterUrl("http://pos-pc:8080/display"))
    }

    @Test fun parseCounterUrl_rejectsOtherText() {
        assertNull(Logic.parseCounterUrl("https://x.com/"))
        assertNull(Logic.parseCounterUrl("hello world"))
        assertNull(Logic.parseCounterUrl("http://10.0.0.5:8080/admin"))
        assertNull(Logic.parseCounterUrl(""))
        assertNull(Logic.parseCounterUrl("192.168.1.20:99999"))
    }

    @Test fun baseOf() {
        assertEquals("http://10.0.0.5:8095", Logic.baseOf("http://10.0.0.5:8095/display"))
    }

    @Test fun shouldUpdate() {
        val json = """{"versionCode":4,"versionName":"1.0.3","sha256":"$sha","size":123}"""
        val r = Logic.shouldUpdate(3, json)!!
        assertEquals(4, r.code); assertEquals("1.0.3", r.name); assertEquals(sha, r.sha256)
        assertNull(Logic.shouldUpdate(4, json))
        assertNull(Logic.shouldUpdate(5, json))
        assertNull(Logic.shouldUpdate(3, "{oops"))
        assertNull(Logic.shouldUpdate(3, """{"versionCode":4,"versionName":"x","sha256":"zz"}"""))
    }

    @Test fun sha256Hex() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", Logic.sha256Hex("abc".toByteArray()))
    }

    @Test fun pinOk() {
        assertTrue(Logic.pinOk("1234", "1234"))
        assertFalse(Logic.pinOk("1234", "1235"))
        assertFalse(Logic.pinOk(null, "1234"))
        assertFalse(Logic.pinOk("", ""))
        assertFalse(Logic.pinOk("12a4", "12a4"))
    }
}
