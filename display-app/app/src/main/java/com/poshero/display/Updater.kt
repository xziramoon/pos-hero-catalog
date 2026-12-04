package com.poshero.display

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import android.widget.Toast
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * อัปเดตตัวเองจากเครื่องเคาน์เตอร์: GET <base>/app/version.json → ถ้าใหม่กว่า รอจอว่าง (window.posDisplayIdle)
 * → โหลด <base>/app/display.apk → ตรวจ sha256 → ติดตั้งผ่าน PackageInstaller (Android 12+ ไม่ต้องกดยืนยัน)
 */
class Updater(private val act: Activity, private val web: WebView) {
    private val ui = Handler(Looper.getMainLooper())
    private var base: String? = null
    private var busy = false
    private val periodic = object : Runnable {
        override fun run() { checkNow(force = false); ui.postDelayed(this, SIX_HOURS) }
    }

    fun start(base: String) {
        this.base = base
        ui.removeCallbacks(periodic)
        ui.postDelayed(periodic, FIRST_CHECK)
    }

    fun stop() { ui.removeCallbacks(periodic) }

    fun checkNow(force: Boolean) {
        val b = base ?: return
        if (busy) { if (force) toast("กำลังอัปเดตอยู่"); return }
        busy = true
        Thread {
            val remote = try { Logic.shouldUpdate(BuildConfig.VERSION_CODE, get("$b/app/version.json").toString(Charsets.UTF_8)) }
                catch (e: Exception) { Log.w(TAG, "check failed", e); if (force) toast("เช็กอัปเดตไม่ได้: ${e.message}"); busy = false; return@Thread }
            if (remote == null) { if (force) toast("เป็นเวอร์ชันล่าสุดแล้ว (v${BuildConfig.VERSION_NAME})"); busy = false; return@Thread }
            if (force) toast("พบเวอร์ชัน ${remote.name} กำลังอัปเดต…")
            ui.post { whenIdle(b, remote, System.currentTimeMillis() + MAX_WAIT, force) }
        }.start()
    }

    /** รอจนจอว่าง (ไม่มีบิล/QR ค้าง) ก่อนติดตั้ง — พนักงานสั่งเองจากเมนู = ไม่ต้องรอ */
    private fun whenIdle(b: String, r: Logic.Remote, deadline: Long, force: Boolean) {
        if (force) { install(b, r, force); return }
        web.evaluateJavascript("(window.posDisplayIdle ? window.posDisplayIdle() : true)") { v ->
            when {
                v == "true" -> install(b, r, force)
                System.currentTimeMillis() > deadline -> busy = false // รอบหน้าค่อยลองใหม่
                else -> ui.postDelayed({ whenIdle(b, r, deadline, force) }, 30_000)
            }
        }
    }

    private fun install(b: String, r: Logic.Remote, force: Boolean) {
        Thread {
            try {
                val bytes = get("$b/app/display.apk")
                if (Logic.sha256Hex(bytes) != r.sha256) throw IllegalStateException("ไฟล์แอปไม่ครบ/ไม่ตรง (sha256)")
                val pi = act.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(act.packageName)
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val id = pi.createSession(params)
                pi.openSession(id).use { s ->
                    s.openWrite("display.apk", 0, bytes.size.toLong()).use { it.write(bytes); s.fsync(it) }
                    val cb = PendingIntent.getBroadcast(act, id, Intent(act, InstallResultReceiver::class.java),
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
                    s.commit(cb.intentSender)
                }
                Log.i(TAG, "install committed v${r.name}")
            } catch (e: Exception) {
                Log.w(TAG, "install failed", e)
                if (force) toast("อัปเดตไม่สำเร็จ: ${e.message}")
            } finally { busy = false }
        }.start()
    }

    private fun get(u: String): ByteArray {
        val c = URL(u).openConnection() as HttpURLConnection
        c.connectTimeout = 5000; c.readTimeout = 30_000; c.useCaches = false
        try {
            if (c.responseCode != 200) throw IllegalStateException("HTTP ${c.responseCode}")
            return c.inputStream.use { it.readBytes() }
        } finally { c.disconnect() }
    }

    private fun toast(t: String) = ui.post { Toast.makeText(act, t, Toast.LENGTH_LONG).show() }

    companion object {
        const val TAG = "PosHeroDisplay"
        const val FIRST_CHECK = 60_000L
        const val SIX_HOURS = 6 * 60 * 60 * 1000L
        const val MAX_WAIT = 2 * 60 * 60 * 1000L
    }
}

/** ผลติดตั้ง: ถ้า Android ยังขอให้ยืนยัน (ครั้งแรกหลังลงผ่าน ADB / Android < 12) → เปิดหน้ายืนยัน */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        when (val st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -999)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                c.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Log.i(Updater.TAG, "update installed")
            else -> Log.w(Updater.TAG, "update status $st: ${i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
        }
    }
}
