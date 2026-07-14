package kr.verifyme.rcssender

import android.os.Bundle
import android.widget.ListView
import android.widget.ArrayAdapter
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import kr.verifyme.rcssender.data.AppDatabase
import java.text.SimpleDateFormat
import java.util.Locale

class HistoryActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_history)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = getString(R.string.history_title)

        val listView = findViewById<ListView>(R.id.lvHistory)
        val sdf = SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA)

        val db = AppDatabase.getInstance(this)
        lifecycleScope.launch {
            db.sendJobDao().observeAll().collect { jobs ->
                val items = jobs.map { job ->
                    val icon = when (job.localStatus) {
                        "sent", "confirmed", "submitted" -> "✅"
                        "failed" -> "❌"
                        "sending" -> "⏳"
                        else -> "⏸"
                    }
                    val type = job.sendType?.let { " [$it]" } ?: ""
                    val time = sdf.format(job.createdAt)
                    "$icon [$time]$type ${maskPhone(job.recipient)}\n   ${job.message.take(60)}"
                }
                val adapter = ArrayAdapter(this@HistoryActivity, android.R.layout.simple_list_item_1, items)
                runOnUiThread { listView.adapter = adapter }
            }
        }
    }

    private fun maskPhone(phone: String) =
        if (phone.length >= 8) phone.take(4) + "****" + phone.takeLast(4) else "****"

    override fun onSupportNavigateUp(): Boolean { finish(); return true }
}
