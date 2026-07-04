import { Layout } from "@/components/layout/layout";

export default function Privacy() {
  return (
    <Layout>
      <div className="container mx-auto max-w-screen-md px-4 py-16">
        <h1 className="text-3xl font-bold text-foreground mb-2">개인정보 처리방침</h1>
        <p className="text-sm text-muted-foreground mb-10">시행일: 2026년 7월 4일</p>

        <div className="space-y-8 text-sm leading-relaxed text-foreground/90">
          <p>
            ㈜닷네임코리아(이하 "회사")는 Verifyme.kr(이하 "서비스")를 운영하면서 이용자의 개인정보를
            중요시하며, 「개인정보 보호법」 등 관련 법령을 준수하고 있습니다. 회사는 본 개인정보
            처리방침을 통해 이용자가 제공하는 개인정보가 어떠한 용도와 방식으로 이용되고 있으며,
            개인정보 보호를 위해 어떠한 조치가 취해지고 있는지 알려드립니다.
          </p>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">1. 수집하는 개인정보의 항목 및 수집 방법</h2>
            <p>회사는 서비스 제공을 위해 아래와 같은 개인정보를 수집합니다.</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>회원가입 시(이메일/비밀번호): 이름, 회사명, 이메일 주소, 비밀번호</li>
              <li>
                소셜 로그인(네이버, 카카오) 이용 시: 각 서비스로부터 제공받는 식별자, 닉네임, 이메일,
                프로필 이미지 및 이용자가 동의한 경우 성별·생년월일·휴대폰번호
              </li>
              <li>본인인증(간편인증/통신사 인증 등) 서비스 이용 시: 이름, 휴대폰번호, 생년월일, 성별, 통신사 정보</li>
              <li>서비스 이용 과정에서 자동으로 생성되는 정보: 접속 IP, 접속 로그, 이용 기록</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">2. 개인정보의 수집 및 이용 목적</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>회원 가입 의사 확인, 회원제 서비스 제공에 따른 본인 식별·인증</li>
              <li>본인인증 API 서비스 제공(이름·휴대폰번호·생년월일·성별 등의 일치 여부 검증)</li>
              <li>서비스 부정이용 방지 및 계정 보안 유지</li>
              <li>고객 문의 응대 및 공지사항 전달</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">3. 개인정보의 보유 및 이용 기간</h2>
            <p>
              회사는 원칙적으로 개인정보 수집 및 이용 목적이 달성된 후에는 해당 정보를 지체 없이
              파기합니다. 다만 관계 법령의 규정에 따라 보존할 필요가 있는 경우 회사는 관계 법령에서
              정한 일정한 기간 동안 회원정보를 보관합니다.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">4. 개인정보의 제3자 제공</h2>
            <p>
              회사는 이용자의 개인정보를 원칙적으로 외부에 제공하지 않습니다. 다만 이용자가 사전에
              동의한 경우, 또는 법령의 규정에 의거하거나 수사 목적으로 법령에 정해진 절차와 방법에
              따라 수사기관의 요구가 있는 경우는 예외로 합니다.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">5. 소셜 로그인 연동에 관한 사항</h2>
            <p>
              서비스는 네이버, 카카오 계정을 통한 로그인/회원가입 및 간편인증 기능을 제공합니다. 이
              과정에서 각 제공업체의 정책 및 이용자의 동의 범위에 따라 닉네임, 이메일, 프로필 이미지,
              성별, 생년월일, 휴대폰번호 등의 정보를 제공받을 수 있으며, 수집된 정보는 위 2항의 목적
              범위 내에서만 이용됩니다.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">6. 이용자의 권리와 행사 방법</h2>
            <p>
              이용자는 언제든지 등록되어 있는 자신의 개인정보를 조회하거나 수정할 수 있으며 가입해지를
              요청할 수 있습니다. 개인정보 조회, 수정, 가입해지 등을 원하실 경우 아래 문의처를 통해
              요청하실 수 있습니다.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">7. 개인정보 보호책임자 및 문의처</h2>
            <p>
              회사는 개인정보 처리에 관한 업무를 총괄해서 책임지고, 개인정보 처리와 관련한 이용자의
              불만처리 및 피해구제 등을 위하여 아래와 같이 개인정보 보호책임자를 지정하고 있습니다.
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>회사명: ㈜닷네임코리아</li>
              <li>대표: 강희승</li>
              <li>주소: 서울 강남구 도곡로 112, 2층</li>
              <li>사업자등록번호: 214-86-57203 · 통신판매업신고 강남-10168호</li>
              <li>연락처: 060-300-2254</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground">8. 개인정보 처리방침의 변경</h2>
            <p>
              이 개인정보 처리방침은 법령, 정책 또는 보안 기술의 변경에 따라 내용이 추가, 삭제 및
              수정될 수 있으며, 변경 시 서비스 내 공지사항을 통해 고지합니다.
            </p>
          </section>
        </div>
      </div>
    </Layout>
  );
}
