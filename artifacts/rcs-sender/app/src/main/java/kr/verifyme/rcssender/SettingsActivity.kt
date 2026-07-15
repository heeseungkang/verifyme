package kr.verifyme.rcssender

import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import kr.verifyme.rcssender.util.DeviceAuth

class SettingsActivity : AppCompatActivity() {

    private lateinit var etDotnameId: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = getString(R.string.settings_title)

        etDotnameId = findViewById(R.id.etDotnameId)
        etDotnameId.setText(DeviceAuth.getDotnameId(this))

        findViewById<Button>(R.id.btnSaveSettings).setOnClickListener {
            val id = etDotnameId.text.toString().trim()
            if (id.isEmpty()) {
                Toast.makeText(this, "Dotname ID를 입력하세요", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            DeviceAuth.setDotnameId(this, id)
            Toast.makeText(this, "저장 완료: dotname=$id", Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }
}
