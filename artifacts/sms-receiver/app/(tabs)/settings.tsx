import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Alert,
  ActivityIndicator,
  Platform,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import { setFullConfig, isAvailable as isSmsNativeAvailable } from "../../modules/SmsReceiver";

const _API_BASE = (process.env.EXPO_PUBLIC_API_BASE_URL || "https://api.verify.me.kr").replace(/\/$/, "");
const DEFAULT_WEBHOOK_URL = `${_API_BASE}/api/v1/sms/webhook`;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.mutedForeground, fontFamily: "Inter_500Medium" }]}>
        {title}
      </Text>
      <View style={[styles.sectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {children}
      </View>
    </View>
  );
}

function SettingRow({
  label,
  hint,
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  keyboardType,
  testID,
}: {
  label: string;
  hint?: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  keyboardType?: "default" | "url" | "email-address";
  testID?: string;
}) {
  const colors = useColors();
  const [showSecret, setShowSecret] = useState(false);

  return (
    <View style={styles.settingRow}>
      <Text style={[styles.settingLabel, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>
        {label}
      </Text>
      {hint && (
        <Text style={[styles.settingHint, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
          {hint}
        </Text>
      )}
      <View style={styles.inputWrapper}>
        <TextInput
          style={[
            styles.input,
            {
              backgroundColor: colors.background,
              borderColor: colors.border,
              color: colors.foreground,
              fontFamily: "Inter_400Regular",
              paddingRight: secureTextEntry ? 44 : 12,
            },
          ]}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.mutedForeground}
          secureTextEntry={secureTextEntry && !showSecret}
          keyboardType={keyboardType ?? "default"}
          autoCapitalize="none"
          autoCorrect={false}
          testID={testID}
        />
        {secureTextEntry && (
          <TouchableOpacity
            style={styles.eyeBtn}
            onPress={() => setShowSecret((v) => !v)}
          >
            <Feather name={showSecret ? "eye-off" : "eye"} size={18} color={colors.mutedForeground} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

export default function SettingsScreen() {
  const colors = useColors();
  const { settings, updateSettings, isConfigured } = useApp();
  const [webhookUrl, setWebhookUrl] = useState(settings.webhookUrl || DEFAULT_WEBHOOK_URL);
  const [webhookSecret, setWebhookSecret] = useState(settings.webhookSecret);
  const [deviceId, setDeviceId] = useState(settings.deviceId);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const handleSave = async () => {
    if (!webhookUrl.trim()) {
      Alert.alert("입력 오류", "웹훅 URL을 입력하세요.");
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSaving(true);
    try {
      const url = webhookUrl.trim();
      const secret = webhookSecret.trim();
      const did = deviceId.trim();
      await updateSettings({ webhookUrl: url, webhookSecret: secret, deviceId: did });
      // 네이티브 SharedPreferences에도 저장 (BroadcastReceiver가 앱 종료 시에도 참조)
      // setFullConfig는 동시에 하트비트 WorkManager 작업도 예약한다.
      if (isSmsNativeAvailable()) {
        setFullConfig(url, secret, did);
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert("저장 완료", "설정이 저장되었습니다.");
    } catch {
      Alert.alert("오류", "저장에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    const url = webhookUrl.trim();
    if (!url) {
      Alert.alert("입력 오류", "먼저 웹훅 URL을 입력하세요.");
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setTesting(true);
    try {
      const payloadObj = {
        from: "01000000000",
        body: "연결 테스트",
        receivedAt: new Date().toISOString(),
      };
      const payloadStr = JSON.stringify(payloadObj);

      // 실제 HMAC-SHA256 서명 계산 (서버 검증과 동일한 방식)
      let signature = "sha256=unsigned";
      const secret = webhookSecret.trim();
      if (secret && typeof window !== "undefined" && window.crypto?.subtle) {
        const keyBuf = new TextEncoder().encode(secret);
        const msgBuf = new TextEncoder().encode(payloadStr);
        const cryptoKey = await window.crypto.subtle.importKey(
          "raw", keyBuf, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
        );
        const sigBuf = await window.crypto.subtle.sign("HMAC", cryptoKey, msgBuf);
        const hex = Array.from(new Uint8Array(sigBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        signature = `sha256=${hex}`;
      }

      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Signature": signature },
        body: payloadStr,
      });
      if (resp.ok) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert("연결 성공", `서버가 응답했습니다. (HTTP ${resp.status})`);
      } else {
        Alert.alert("연결 실패", `서버 응답: HTTP ${resp.status}`);
      }
    } catch (e: unknown) {
      Alert.alert("연결 오류", e instanceof Error ? e.message : "알 수 없는 오류");
    } finally {
      setTesting(false);
    }
  };

  const topPad = Platform.OS === "web" ? 67 : 0;
  const bottomPad = Platform.OS === "web" ? 34 + 84 : 84;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={{ paddingTop: topPad + 16, paddingBottom: bottomPad + 16, paddingHorizontal: 16 }}
      keyboardShouldPersistTaps="handled"
    >
      {/* Status Banner */}
      <View style={[
        styles.statusBanner,
        { backgroundColor: isConfigured ? "#22c55e20" : colors.card, borderColor: isConfigured ? "#22c55e" : colors.border },
      ]}>
        <Feather name={isConfigured ? "check-circle" : "alert-circle"} size={18} color={isConfigured ? "#22c55e" : colors.mutedForeground} />
        <Text style={[styles.statusText, { color: isConfigured ? "#22c55e" : colors.mutedForeground, fontFamily: "Inter_500Medium" }]}>
          {isConfigured ? "설정 완료 — 웹훅 준비됨" : "설정이 필요합니다"}
        </Text>
      </View>

      {/* Webhook Settings */}
      <Section title="웹훅 설정">
        <SettingRow
          label="웹훅 URL"
          hint="서버의 /api/v1/sms/webhook 엔드포인트 주소"
          value={webhookUrl}
          onChangeText={setWebhookUrl}
          placeholder={DEFAULT_WEBHOOK_URL}
          keyboardType="url"
          testID="webhook-url-input"
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <SettingRow
          label="기기 UUID"
          hint="관리자 콘솔에서 발급한 기기 UUID (하트비트 전송 및 빠른 인증에 사용)"
          value={deviceId}
          onChangeText={setDeviceId}
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          testID="device-id-input"
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <SettingRow
          label="기기 시크릿 키"
          hint="관리자 콘솔에서 기기 등록 시 발급한 secret (한 번만 표시됨)"
          value={webhookSecret}
          onChangeText={setWebhookSecret}
          placeholder="your-device-secret"
          secureTextEntry
          testID="webhook-secret-input"
        />
      </Section>

      {/* Action Buttons */}
      <View style={styles.actions}>
        <TouchableOpacity
          onPress={() => void handleTest()}
          style={[styles.btn, styles.outlineBtn, { borderColor: colors.primary }]}
          disabled={testing}
          activeOpacity={0.8}
          testID="test-btn"
        >
          {testing ? (
            <ActivityIndicator color={colors.primary} size="small" />
          ) : (
            <>
              <Feather name="wifi" size={16} color={colors.primary} />
              <Text style={[styles.btnText, { color: colors.primary, fontFamily: "Inter_600SemiBold" }]}>
                연결 테스트
              </Text>
            </>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => void handleSave()}
          style={[styles.btn, styles.filledBtn, { backgroundColor: saving ? colors.mutedForeground : colors.primary }]}
          disabled={saving}
          activeOpacity={0.8}
          testID="save-btn"
        >
          {saving ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <>
              <Feather name="save" size={16} color="#fff" />
              <Text style={[styles.btnText, { color: "#fff", fontFamily: "Inter_600SemiBold" }]}>
                저장
              </Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      {/* Info */}
      <Section title="사용 방법">
        <View style={styles.infoBlock}>
          {[
            { icon: "1" as const, text: "서버에서 SMS 인증 요청을 생성합니다." },
            { icon: "2" as const, text: "사용자가 01038239113 으로 OTP를 문자 발송합니다." },
            { icon: "3" as const, text: "이 앱이 수신 SMS를 감지해 서버 웹훅으로 자동 전달합니다." },
            { icon: "4" as const, text: "서버가 OTP를 매칭해 인증 세션을 완료 처리합니다." },
          ].map(({ icon, text }, i) => (
            <View key={i} style={styles.infoRow}>
              <View style={[styles.stepBadge, { backgroundColor: colors.primary }]}>
                <Text style={[styles.stepNum, { fontFamily: "Inter_700Bold" }]}>{icon}</Text>
              </View>
              <Text style={[styles.infoText, { color: colors.foreground, fontFamily: "Inter_400Regular" }]}>
                {text}
              </Text>
            </View>
          ))}
          <View style={[styles.noteBanner, { backgroundColor: colors.secondary, borderColor: colors.border }]}>
            <Feather name="info" size={14} color={colors.mutedForeground} />
            <Text style={[styles.noteText, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
              자동 SMS 감지는 실제 Android 기기에 APK를 직접 설치해야 동작합니다.
              Expo Go에서는 수동 전달 모드를 사용하세요.
            </Text>
          </View>
        </View>
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 20,
  },
  statusText: { fontSize: 14 },
  section: { marginBottom: 24 },
  sectionTitle: { fontSize: 12, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8, marginLeft: 4 },
  sectionCard: { borderRadius: 14, borderWidth: 1, overflow: "hidden" },
  settingRow: { padding: 14, gap: 4 },
  settingLabel: { fontSize: 15 },
  settingHint: { fontSize: 12, lineHeight: 18 },
  inputWrapper: { position: "relative", marginTop: 6 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  eyeBtn: {
    position: "absolute",
    right: 12,
    top: 10,
  },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  actions: { flexDirection: "row", gap: 12, marginBottom: 24 },
  btn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
  },
  outlineBtn: { borderWidth: 1.5 },
  filledBtn: {},
  btnText: { fontSize: 15 },
  infoBlock: { padding: 14, gap: 12 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  stepBadge: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", marginTop: 1 },
  stepNum: { color: "#fff", fontSize: 12 },
  infoText: { flex: 1, fontSize: 14, lineHeight: 20 },
  noteBanner: {
    flexDirection: "row",
    gap: 8,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 4,
  },
  noteText: { flex: 1, fontSize: 12, lineHeight: 18 },
});
