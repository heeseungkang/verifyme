package kr.verifyme.rcssender.network

/** 두 소스(dotname / webhook)에서 오는 발송 작업을 통합한 내부 모델 */
data class InternalSmsJob(
    val jobId: String,              // dotname: UUID, webhook: api job_id
    val to: String,                 // 수신 전화번호
    val message: String,            // 발송 메시지
    val source: JobSource,
    val apiJobId: String? = null,   // webhook 결과 보고용
    val dotnameJobId: String? = null, // dotname 완료 신호용 id
    val priority: String = "normal",
)

enum class JobSource { DOTNAME, WEBHOOK }
