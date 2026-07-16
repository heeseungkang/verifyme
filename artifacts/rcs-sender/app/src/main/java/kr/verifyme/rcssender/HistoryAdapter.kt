package kr.verifyme.rcssender

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import kr.verifyme.rcssender.data.SendJobEntity
import java.text.SimpleDateFormat
import java.util.Locale

class HistoryAdapter(
    private val onRetry: (SendJobEntity) -> Unit,
) : ListAdapter<SendJobEntity, HistoryAdapter.VH>(DIFF) {

    companion object {
        private val DIFF = object : DiffUtil.ItemCallback<SendJobEntity>() {
            override fun areItemsTheSame(a: SendJobEntity, b: SendJobEntity) = a.jobId == b.jobId
            override fun areContentsTheSame(a: SendJobEntity, b: SendJobEntity) = a == b
        }
        private val SDF = SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA)
    }

    inner class VH(view: View) : RecyclerView.ViewHolder(view) {
        val tvStatusIcon  : TextView = view.findViewById(R.id.tvStatusIcon)
        val tvRecipient   : TextView = view.findViewById(R.id.tvRecipient)
        val tvSendType    : TextView = view.findViewById(R.id.tvSendType)
        val tvTime        : TextView = view.findViewById(R.id.tvTime)
        val tvMessage     : TextView = view.findViewById(R.id.tvMessage)
        val tvStatusDetail: TextView = view.findViewById(R.id.tvStatusDetail)
        val btnRetry      : Button   = view.findViewById(R.id.btnRetry)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val view = LayoutInflater.from(parent.context)
            .inflate(R.layout.item_history, parent, false)
        return VH(view)
    }

    override fun onBindViewHolder(vh: VH, position: Int) {
        val job = getItem(position)

        val (icon, color) = when (job.localStatus) {
            "submitted", "confirmed" -> "✅" to 0xFF1B5E20.toInt()
            "failed"                 -> "❌" to 0xFFB71C1C.toInt()
            "sending"                -> "⏳" to 0xFFE65100.toInt()
            "queued"                 -> "📥" to 0xFF37474F.toInt()
            else                     -> "⏸" to 0xFF616161.toInt()
        }

        vh.tvStatusIcon.text = icon
        vh.tvRecipient.text  = job.recipient
        vh.tvRecipient.setTextColor(color)
        vh.tvTime.text       = SDF.format(job.createdAt)
        vh.tvMessage.text    = job.message

        val typeText = job.sendType?.uppercase()
        if (!typeText.isNullOrBlank()) {
            vh.tvSendType.text       = typeText
            vh.tvSendType.visibility = View.VISIBLE
            vh.tvSendType.setBackgroundColor(
                if (typeText == "RCS") 0xFF0288D1.toInt() else 0xFF757575.toInt()
            )
        } else {
            vh.tvSendType.visibility = View.GONE
        }

        val detail = buildString {
            when (job.localStatus) {
                "submitted", "confirmed" -> {
                    job.sentAt?.let { append("발송: ${SDF.format(it)}") }
                }
                "failed" -> {
                    append("실패: ${job.errorMessage ?: "원인 불명"}")
                }
                "sending" -> append("발송 진행 중...")
                "queued"  -> append("대기 중")
            }
        }
        vh.tvStatusDetail.text = detail

        val isFailed = job.localStatus == "failed"
        vh.btnRetry.visibility = if (isFailed) View.VISIBLE else View.GONE
        if (isFailed) {
            vh.btnRetry.setOnClickListener { onRetry(job) }
        }
    }
}
