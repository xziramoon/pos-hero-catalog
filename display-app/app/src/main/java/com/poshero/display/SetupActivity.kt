package com.poshero.display

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.integration.android.IntentIntegrator

/** ตั้งค่าครั้งแรก/เปลี่ยนเคาน์เตอร์: สแกน QR จากหน้า "ลิงก์จอลูกค้า" ของ POS Hero หรือพิมพ์ IP + ตั้ง PIN พนักงาน */
class SetupActivity : Activity() {
    private lateinit var addr: EditText
    private lateinit var pin: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val p = MainActivity.prefs(this)
        val editing = p.getString("pin", null) != null
        val dp = resources.displayMetrics.density
        fun pad(v: Int) = (v * dp).toInt()

        addr = EditText(this).apply {
            hint = "เช่น 192.168.1.20 หรือ 192.168.1.20:8080"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(p.getString("url", "") ?: ""); textSize = 22f
        }
        pin = EditText(this).apply {
            hint = if (editing) "PIN ใหม่ 4 หลัก (เว้นว่าง = ใช้ PIN เดิม)" else "ตั้ง PIN พนักงาน 4 หลัก"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            textSize = 22f
        }
        fun label(t: String, size: Float = 18f, color: Int = Color.DKGRAY) = TextView(this).apply {
            text = t; textSize = size; setTextColor(color); setPadding(0, pad(14), 0, pad(4))
        }

        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad(40), pad(28), pad(40), pad(28))
            addView(label("ตั้งค่าจอลูกค้า", 30f, Color.parseColor("#a0142a")))
            addView(label("1) เครื่องเคาน์เตอร์: เปิดถาดระบบ POS Hero → \"ลิงก์จอลูกค้า\" แล้วสแกน QR หรือพิมพ์ IP เอง"))
            addView(Button(this@SetupActivity).apply {
                text = "สแกน QR จากเครื่องเคาน์เตอร์"; textSize = 20f
                setOnClickListener {
                    IntentIntegrator(this@SetupActivity).setPrompt("ส่องกล้องไปที่ QR บนจอเครื่องเคาน์เตอร์")
                        .setBeepEnabled(false).setOrientationLocked(true).initiateScan()
                }
            })
            addView(addr)
            addView(label("2) PIN สำหรับเปิดเมนูพนักงาน (กดค้างมุมซ้ายบนของจอ 5 วินาที)"))
            addView(pin)
            addView(Button(this@SetupActivity).apply {
                text = "บันทึกและเปิดจอลูกค้า"; textSize = 22f
                setOnClickListener { save(editing) }
            })
            addView(label("3) ให้เปิดเครื่องแล้วเข้าจอลูกค้าเอง: เลือก \"จอลูกค้า\" เป็นแอปหน้าจอหลัก"))
            addView(Button(this@SetupActivity).apply {
                text = "ตั้งเป็นหน้าจอหลัก"; textSize = 18f
                setOnClickListener { startActivity(Intent(Settings.ACTION_HOME_SETTINGS)) }
            })
            gravity = Gravity.START
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor("#fff8ec")); addView(col) })
    }

    private fun save(editing: Boolean) {
        val u = Logic.parseCounterUrl(addr.text.toString())
        if (u == null) { toast("ที่อยู่เครื่องเคาน์เตอร์ไม่ถูกต้อง"); return }
        val typed = pin.text.toString()
        val p = MainActivity.prefs(this)
        val newPin = when {
            typed.isEmpty() && editing -> p.getString("pin", null)
            typed.length == 4 && typed.all { it.isDigit() } -> typed
            else -> { toast("PIN ต้องเป็นตัวเลข 4 หลัก"); return }
        }
        p.edit().putString("url", u).putString("pin", newPin).apply()
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
        finish()
    }

    @Deprecated("ใช้ onActivityResult ตาม zxing IntentIntegrator")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val r = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (r == null) { super.onActivityResult(requestCode, resultCode, data); return }
        val text = r.contents ?: return
        val u = Logic.parseCounterUrl(text)
        if (u == null) toast("QR นี้ไม่ใช่ลิงก์จอลูกค้า") else { addr.setText(u); pin.requestFocus() }
    }

    @Deprecated("ตอนตั้งค่าครั้งแรกยังไม่มีจอลูกค้าให้กลับไป")
    override fun onBackPressed() {
        if (MainActivity.prefs(this).getString("url", null) != null) super.onBackPressed()
    }

    private fun toast(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()
}
