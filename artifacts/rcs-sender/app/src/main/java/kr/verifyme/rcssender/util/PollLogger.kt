package kr.verifyme.rcssender.util

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 폴링/발송 이벤트를 메모리에 보관하는 싱글턴 로그 버퍼.
 * MainActivity 가 2초마다 읽어 화면에 표시한다.
 */
object PollLogger {

    private const val MAX_LINES = 200

    private val lines = ArrayDeque<String>()
    private val sdf = SimpleDateFormat("HH:mm:ss", Locale.KOREA)

    @Synchronized
    fun log(msg: String) {
        val ts = sdf.format(Date())
        lines.addLast("[$ts] $msg")
        while (lines.size > MAX_LINES) lines.removeFirst()
    }

    /** 최신 항목이 맨 위에 오도록 역순으로 반환 */
    @Synchronized
    fun getLog(): String = lines.asReversed().joinToString("\n")

    @Synchronized
    fun clear() = lines.clear()
}
