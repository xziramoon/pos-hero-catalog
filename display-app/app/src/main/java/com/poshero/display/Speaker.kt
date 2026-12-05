package com.poshero.display

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.util.Log
import android.webkit.JavascriptInterface
import java.util.Locale

/**
 * พูดด้วยเสียงไทยของ Android (Google TTS) เพราะ WebView ไม่มี speechSynthesis ใช้งานได้
 * หน้า display.html เรียก speechSynthesis.speak(...) → ถูกแทนด้วย JS ที่ส่งมาที่นี่ (ดู SPEECH_SHIM)
 */
class Speaker(context: Context) {
    private var ready = false
    private var pending: String? = null
    private lateinit var tts: TextToSpeech

    init {
        tts = TextToSpeech(context.applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
            val r = tts.setLanguage(Locale("th", "TH"))
            ready = r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED
            Log.i(TAG, "TTS init ok, thai=$ready (code $r)")
            tts.setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            tts.setSpeechRate(0.95f); tts.setPitch(1.1f)
            pending?.let { pending = null; if (ready) say(it) }
        } else Log.w(TAG, "TTS init failed: $status")
        }
    }

    fun say(text: String) {
        if (!ready) { pending = text; return }
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "poshero")
    }

    @JavascriptInterface fun speak(text: String?) { if (!text.isNullOrBlank()) say(text) }
    @JavascriptInterface fun cancel() { if (ready) tts.stop() }

    fun shutdown() { tts.shutdown() }

    companion object {
        const val TAG = "PosHeroTts"
        // แทน speechSynthesis ของ WebView (ใช้ไม่ได้) ด้วยตัวที่เรียก Android TTS
        const val SPEECH_SHIM = "(function(){try{if(!window.PosHeroTts)return;" +
            "window.SpeechSynthesisUtterance=function(t){this.text=t;this.lang='';this.rate=1;this.pitch=1;this.volume=1;this.voice=null};" +
            "window.speechSynthesis={onvoiceschanged:null,getVoices:function(){return[]},cancel:function(){PosHeroTts.cancel()}," +
            "speak:function(u){PosHeroTts.speak(String(u&&u.text||''))}}}catch(e){}})();"
    }
}
