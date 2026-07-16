package kr.verifyme.rcssender

import android.content.Intent
import android.os.Bundle
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.DividerItemDecoration
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.launch
import kr.verifyme.rcssender.data.AppDatabase
import kr.verifyme.rcssender.data.SendJobEntity
import kr.verifyme.rcssender.service.RcsPollingService
import java.util.Calendar

class HistoryActivity : AppCompatActivity() {

    private lateinit var rvHistory    : RecyclerView
    private lateinit var tvTodaySuccess: TextView
    private lateinit var tvTodayFailed : TextView
    private lateinit var tvTodayTotal  : TextView
    private lateinit var adapter       : HistoryAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_history)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = "발송 이력"

        rvHistory     = findViewById(R.id.rvHistory)
        tvTodaySuccess = findViewById(R.id.tvTodaySuccess)
        tvTodayFailed  = findViewById(R.id.tvTodayFailed)
        tvTodayTotal   = findViewById(R.id.tvTodayTotal)

        adapter = HistoryAdapter(onRetry = ::retryJob)
        rvHistory.layoutManager = LinearLayoutManager(this)
        rvHistory.adapter = adapter
        rvHistory.addItemDecoration(DividerItemDecoration(this, DividerItemDecoration.VERTICAL))

        val db = AppDatabase.getInstance(this)
        lifecycleScope.launch {
            db.sendJobDao().observeAll().collect { jobs ->
                adapter.submitList(jobs)
                updateStats(db)
            }
        }
    }

    private suspend fun updateStats(db: AppDatabase) {
        val since = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.time
        val success = db.sendJobDao().countSentSince(since)
        val failed  = db.sendJobDao().countFailedSince(since)
        val total   = success + failed
        runOnUiThread {
            tvTodaySuccess.text = success.toString()
            tvTodayFailed.text  = failed.toString()
            tvTodayTotal.text   = total.toString()
        }
    }

    private fun retryJob(job: SendJobEntity) {
        if (!RcsPollingService.isRunning()) {
            Toast.makeText(this, "서비스가 중지됨 — 먼저 서비스를 시작하세요", Toast.LENGTH_LONG).show()
            return
        }
        val intent = Intent(this, RcsPollingService::class.java).apply {
            action = RcsPollingService.ACTION_RETRY
            putExtra("job_id", job.jobId)
        }
        startForegroundService(intent)
        Toast.makeText(this, "재발송 대기열 추가: ${job.recipient.takeLast(4)}", Toast.LENGTH_SHORT).show()
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }
}
