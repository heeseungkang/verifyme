package kr.verifyme.rcssender

import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import kr.verifyme.rcssender.util.DeviceAuth

class SettingsActivity : AppCompatActivity() {

    private lateinit var etDotnameId: EditText
    private lateinit var etServerUrl: EditText
    private lateinit var etDeviceId: EditText
    private lateinit var etSecret: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = getString(R.string.settings_title)

        etDotnameId = findViewById(R.id.etDotnameId)
        etServerUrl = findViewById(R.id.etServerUrl)
        etDeviceId  = findViewById(R.id.etDeviceId)
        etSecret    = findViewById(R.id.etSecret)

        etDotnameId.setText(DeviceAuth.getDotnameId(this))
        etServerUrl.setText(DeviceAuth.getServerUrl(this))
        etDeviceId.setText(DeviceAuth.getDeviceId(this))
        etSecret.setText(DeviceAuth.getSecret(this))

        findViewById<Button>(R.id.btnSaveSettings).setOnClickListener {
            val dotnameId = etDotnameId.text.toString().trim()
            val serverUrl = etServerUrl.text.toString().trim()
            val deviceId  = etDeviceId.text.toString().trim()
            val secret    = etSecret.text.toString().trim()

            val dotnameOk  = dotnameId.isNotBlank()
            val webhookOk  = deviceId.isNotBlank() && secret.isNotBlank()

            if (!dotnameOk && !webhookOk) {
                Toast.makeText(
                    this,
                    "Dotname ID 또는 기기 ID+시크릿 중 하나 이상을 입력하세요",
                    Toast.LENGTH_LONG
                ).show()
                return@setOnClickListener
            }

            DeviceAuth.setDotnameId(this, dotnameId)
            DeviceAuth.setServerUrl(this, serverUrl.ifBlank { "https://api.verify.me.kr" })
            DeviceAuth.setDeviceId(this, deviceId)
            DeviceAuth.setSecret(this, secret)

            val sources = buildList {
                if (dotnameOk) add("dotname=$dotnameId")
                if (webhookOk) add("webhook 기기=$deviceId")
            }.joinToString(", ")
            Toast.makeText(this, "저장 완료: $sources", Toast.LENGTH_LONG).show()
            finish()
        }
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }
}
