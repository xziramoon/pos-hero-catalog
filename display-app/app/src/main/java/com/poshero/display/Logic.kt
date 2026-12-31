package com.poshero.display

import java.security.MessageDigest

/** ตรรกะล้วน (ไม่แตะ Android API) — เทสต์ด้วย JUnit บนเครื่อง build ได้ */
object Logic {
    data class Remote(val code: Int, val name: String, val sha256: String)

    private val HOST = Regex("""^[A-Za-z0-9.\-]+$""")

    /** ข้อความจาก QR/ช่องพิมพ์ → ลิงก์จอลูกค้า `http://host:port/display` หรือ null ถ้าไม่ใช่ */
    fun parseCounterUrl(text: String): String? {
        val t = text.trim()
        if (t.isEmpty()) return null
        val hostPort = if (t.startsWith("http://")) {
            val rest = t.removePrefix("http://")
            if (!rest.endsWith("/display")) return null
            rest.removeSuffix("/display")
        } else {
            if (t.contains('/') || t.contains(' ')) return null
            t
        }
        val parts = hostPort.split(':')
        if (parts.size > 2) return null
        val host = parts[0]
        if (!HOST.matches(host)) return null
        val port = if (parts.size == 2) parts[1].toIntOrNull() ?: return null else 8080
        if (port !in 1..65535) return null
        return "http://$host:$port/display"
    }

    fun baseOf(displayUrl: String): String = displayUrl.removeSuffix("/display")

    /** version.json จากเคาน์เตอร์ → Remote เมื่อมีเวอร์ชันใหม่กว่าที่ติดตั้งอยู่และข้อมูลครบ */
    fun shouldUpdate(installedCode: Int, json: String): Remote? {
        val code = Regex(""""versionCode"\s*:\s*(\d+)""").find(json)?.groupValues?.get(1)?.toIntOrNull() ?: return null
        val name = Regex(""""versionName"\s*:\s*"([^"]*)"""").find(json)?.groupValues?.get(1) ?: return null
        val sha = Regex(""""sha256"\s*:\s*"([0-9a-fA-F]{64})"""").find(json)?.groupValues?.get(1)?.lowercase() ?: return null
        return if (code > installedCode) Remote(code, name, sha) else null
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** PIN = ตัวเลข 4 หลักที่ตั้งไว้แล้วและตรงกัน */
    fun pinOk(saved: String?, typed: String): Boolean =
        saved != null && saved.length == 4 && saved.all { it.isDigit() } && saved == typed

    // ---------- สแกนบัตรพนักงานในแอป ----------

    /** ตอบจาก /scan-url ของเคาน์เตอร์ → ลิงก์หน้าสแกน (https เท่านั้น) หรือ null ถ้ายังไม่ได้ตั้งค่า */
    fun parseScanUrl(json: String): String? {
        val u = Regex(""""url"\s*:\s*"([^"]*)"""").find(json)?.groupValues?.get(1) ?: return null
        if (!u.startsWith("https://") || u.length > 300 || u.any { it.isWhitespace() || it == '\\' }) return null
        val host = u.removePrefix("https://").substringBefore('/').substringBefore('?')
        return if (host.isNotEmpty() && HOST.matches(host)) u else null
    }

    /** ลิงก์ที่พนักงานพิมพ์เอง (สำรองเมื่อเคาน์เตอร์ยังไม่ส่งลิงก์มา) → ลิงก์ https ที่ใช้ได้ หรือ null */
    fun cleanScanUrl(text: String): String? = parseScanUrl("{\"url\":\"" + text.trim().replace("\"", "") + "\"}")

    /** เคาะ 3 ทีติดกันภายใน 1.5 วินาที (เวลาส่งเข้ามาเอง เทสต์ได้) */
    class TapCounter(private val windowMs: Long = 1500, private val needed: Int = 3) {
        private val times = ArrayDeque<Long>()
        fun tap(now: Long): Boolean {
            while (times.isNotEmpty() && now - times.first() > windowMs) times.removeFirst()
            times.addLast(now)
            if (times.size >= needed) { times.clear(); return true }
            return false
        }
    }

    /** เปิดหน้าสแกนได้เฉพาะตอนจอว่าง และไม่มีบิลในช่วง cooldown ล่าสุด (ลูกค้าคนถัดไปอาจเข้ามา) */
    fun scanAllowed(idle: Boolean, lastBusyAt: Long, now: Long, cooldownMs: Long = 20_000): Boolean =
        idle && (lastBusyAt == 0L || now - lastBusyAt > cooldownMs)
}
