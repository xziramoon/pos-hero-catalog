package com.poshero.display

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/**
 * จอลูกค้า: เปิดหน้า http://<เคาน์เตอร์>:8080/display เต็มจอ กันจอดับ เล่นเสียงคลิปได้เอง
 * เป็นแอปหน้าจอหลัก (HOME) — ปุ่มย้อนกลับไม่ทำอะไร, เมนูพนักงาน = กดค้างมุมซ้ายบน 5 วิ + PIN
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var offline: LinearLayout
    private lateinit var offlineUrl: TextView
    private val ui = Handler(Looper.getMainLooper())
    private var url: String? = null
    private var loadFailed = false
    private var baseUa = ""
    private val retry = Runnable { web.reload() }
    private lateinit var speaker: Speaker
    lateinit var updater: Updater
        private set

    // เครื่องหลัก = เครื่องเดียวที่มีเสียงคลิปโฆษณา (หน้าเว็บอ่านจาก UA) เครื่องอื่นเล่นคลิปตรงกันแต่เงียบ
    private fun isMaster() = prefs(this).getBoolean("master", true)
    private fun uaFor(master: Boolean) = baseUa + " PosHeroDisplay/" + BuildConfig.VERSION_NAME + (if (master) " PosHeroMaster" else "")

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        speaker = Speaker(this)
        web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#a0142a"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false // คลิปโฆษณาที่ตั้ง sound:true ดังเองได้
            baseUa = settings.userAgentString
            settings.userAgentString = uaFor(isMaster())
            webViewClient = Client()
            addJavascriptInterface(speaker, "PosHeroTts")
            addJavascriptInterface(MenuBridge(), "PosHeroMenu")
        }

        offlineUrl = TextView(this).apply { setTextColor(Color.parseColor("#f8d9de")); textSize = 16f; gravity = Gravity.CENTER }
        offline = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#a0142a"))
            visibility = View.GONE
            addView(TextView(context).apply {
                text = "กำลังเชื่อมต่อเครื่องเคาน์เตอร์…"
                setTextColor(Color.WHITE); textSize = 34f; gravity = Gravity.CENTER
            })
            addView(TextView(context).apply {
                text = "ตรวจว่าเปิดโปรแกรม POS Hero และต่อ Wi-Fi ร้านอยู่"
                setTextColor(Color.parseColor("#f3cf6b")); textSize = 20f; gravity = Gravity.CENTER
                setPadding(0, 24, 0, 12)
            })
            addView(offlineUrl)
        }

        // มุมลับ: กดค้าง 5 วิ → ใส่ PIN → เมนูพนักงาน
        val corner = View(this)
        val openMenu = Runnable { askPin() }
        corner.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> ui.postDelayed(openMenu, 5000)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> ui.removeCallbacks(openMenu)
            }
            true
        }
        val px = (96 * resources.displayMetrics.density).toInt()

        setContentView(FrameLayout(this).apply {
            addView(web, ViewGroup.LayoutParams(-1, -1))
            addView(offline, ViewGroup.LayoutParams(-1, -1))
            addView(corner, FrameLayout.LayoutParams(px, px, Gravity.TOP or Gravity.START))
        })

        updater = Updater(this, web)
    }

    override fun onResume() {
        super.onResume()
        hideBars()
        val saved = prefs(this).getString("url", null)
        if (saved == null) { startActivity(Intent(this, SetupActivity::class.java)); return }
        if (saved != url) { url = saved; offlineUrl.text = saved; web.loadUrl(saved) }
        updater.start(Logic.baseOf(saved))
    }

    override fun onDestroy() { speaker.shutdown(); super.onDestroy() }

    override fun onPause() { super.onPause(); updater.stop() }

    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus) hideBars() }

    @Deprecated("ปุ่มย้อนกลับไม่ทำอะไร (จอลูกค้า)")
    override fun onBackPressed() { /* ห้ามลูกค้ากดออก */ }

    private fun hideBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
        }
    }

    private fun showOffline() {
        offline.visibility = View.VISIBLE
        ui.removeCallbacks(retry)
        ui.postDelayed(retry, 5000)
    }

    // หน้าเว็บเรียกมาเมื่อกดค้างที่รูปมาสคอต → ขอ PIN เปิดเมนูพนักงาน
    private inner class MenuBridge {
        @android.webkit.JavascriptInterface
        fun open() { ui.post { askPin() } }
    }

    private inner class Client : WebViewClient() {
        override fun onPageStarted(view: WebView, u: String?, favicon: android.graphics.Bitmap?) { loadFailed = false }
        override fun onPageFinished(view: WebView, u: String?) {
            view.evaluateJavascript(Speaker.SPEECH_SHIM, null)
            view.evaluateJavascript(MENU_SHIM, null)
            if (!loadFailed) { offline.visibility = View.GONE; ui.removeCallbacks(retry) }
        }
        override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
            if (req.isForMainFrame) { loadFailed = true; showOffline() }
        }
        override fun onReceivedHttpError(view: WebView, req: WebResourceRequest, res: WebResourceResponse) {
            if (req.isForMainFrame) { loadFailed = true; showOffline() }
        }
        // อยู่เฉพาะเครื่องเคาน์เตอร์ ห้ามพาออกไปเว็บอื่น
        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            val home = url?.let { Uri.parse(it) } ?: return true
            return !(req.url.host == home.host && req.url.port == home.port)
        }
    }

    // ---------- เมนูพนักงาน ----------
    private fun askPin() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "PIN 4 หลัก"; textSize = 24f
        }
        AlertDialog.Builder(this)
            .setTitle("เมนูพนักงาน")
            .setView(input)
            .setPositiveButton("ตกลง") { _, _ ->
                if (Logic.pinOk(prefs(this).getString("pin", null), input.text.toString())) showMenu()
                else Toast.makeText(this, "PIN ไม่ถูกต้อง", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("ยกเลิก", null)
            .show()
    }

    private fun showMenu() {
        val items = arrayOf(
            "เปลี่ยนเครื่องเคาน์เตอร์ / ตั้งค่า",
            "โหลดหน้าจอใหม่",
            "เช็กอัปเดตแอปเดี๋ยวนี้ (ตอนนี้ v${BuildConfig.VERSION_NAME})",
            "ทดสอบเสียง (พูด \"เงินเข้าแล้วค่ะ\")",
            "ตั้งค่า Android",
            "เลือกแอปหน้าจอหลัก",
            "เสียงโฆษณาเครื่องนี้: " + (if (isMaster()) "เปิด (เครื่องหลัก)" else "ปิด") + " — แตะเพื่อสลับ",
        )
        AlertDialog.Builder(this).setTitle("เมนูพนักงาน").setItems(items) { _, i ->
            when (i) {
                0 -> startActivity(Intent(this, SetupActivity::class.java).putExtra("edit", true))
                1 -> { url?.let { web.loadUrl(it) } }
                2 -> updater.checkNow(force = true)
                3 -> speaker.say("เงินเข้าแล้วค่ะ")
                4 -> startActivity(Intent(Settings.ACTION_SETTINGS))
                5 -> startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
                6 -> {
                    val m = !isMaster()
                    prefs(this).edit().putBoolean("master", m).apply()
                    web.settings.userAgentString = uaFor(m)
                    web.reload()
                    Toast.makeText(this, if (m) "เครื่องนี้เป็นเครื่องหลัก (มีเสียงโฆษณา)" else "ปิดเสียงโฆษณาเครื่องนี้", Toast.LENGTH_LONG).show()
                }
            }
        }.setNegativeButton("ปิด", null).show()
    }

    companion object {
        // กดค้างที่รูปมาสคอต 2 วินาที = เปิดช่องใส่ PIN (ฝังในหน้าเดิมของเคาน์เตอร์ ไม่ต้องอัปเดตเคาน์เตอร์)
        const val MENU_SHIM = "(function(){try{if(!window.PosHeroMenu||window.__phMenu)return;window.__phMenu=1;var t=null,SEL='.mascot,.rv,video.mascot,[class*=mascot],[class*=risu]';" +
            "function stop(){if(t){clearTimeout(t);t=null}}" +
            "document.addEventListener('pointerdown',function(e){var n=e.target&&e.target.closest?e.target.closest(SEL):null;if(!n)return;stop();t=setTimeout(function(){t=null;PosHeroMenu.open()},2000)},true);" +
            "['pointerup','pointercancel','scroll'].forEach(function(k){document.addEventListener(k,stop,true)})}catch(e){}})();"
        fun prefs(c: Context) = c.getSharedPreferences("display", Context.MODE_PRIVATE)
    }
}
