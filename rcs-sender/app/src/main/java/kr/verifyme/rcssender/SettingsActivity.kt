package kr.verifyme.rcssender

import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import kr.verifyme.rcssender.util.DeviceAuth

class SettingsActivity : AppCompatActivity() {
    private lateinit var etUrl: EditText
    private lateinit var etDeviceId: EditText
    private lateinit var etSecret: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = getString(R.string.settings_title)

        etUrl      = findViewById(R.id.etServerUrl)
        etDeviceId = findViewById(R.id.etDeviceId)
        etSecret   = findViewById(R.id.etDeviceSecret)

        val prefs = DeviceAuth.getPrefs(this)
        etUrl.setText(prefs.getString("server_url", "https://api.verify.me.kr"))
        etDeviceId.setText(prefs.getString("device_id", ""))
        etSecret.setText(prefs.getString("device_secret", ""))

        findViewById<Button>(R.id.btnSaveSettings).setOnClickListener {
            val url    = etUrl.text.toString().trimEnd('/')
            val id     = etDeviceId.text.toString().trim()
            val secret = etSecret.text.toString().trim()
            if (url.isEmpty() || id.isEmpty() || secret.isEmpty()) {
                Toast.makeText(this, "서버 URL, Device ID, Secret을 모두 입력하세요", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            prefs.edit()
                .putString("server_url", url)
                .putString("device_id", id)
                .putString("device_secret", secret)
                .apply()
            Toast.makeText(this, "설정 저장 완료", Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }
}
