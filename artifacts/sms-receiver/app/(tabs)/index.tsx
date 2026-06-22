import React, { useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  FlatList,
  Alert,
  ActivityIndicator,
  Platform,
  PermissionsAndroid,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useApp, type SmsLog } from "@/context/AppContext";
import { useWebhook } from "@/hooks/useWebhook";
import { useColors } from "@/hooks/useColors";
import {
  isAvailable as isSmsNativeAvailable,
  addSmsListener,
  type SmsMessage,
} from "../../modules/SmsReceiver";

function LogItem({ log }: { log: SmsLog }) {
  const colors = useColors();
  const statusConfig = {
    pending:   { icon: "clock"         as const, color: colors.mutedForeground, label: "전송 중" },
    sent:      { icon: "send"          as const, color: colors.primary,          label: "전송됨" },
    matched:   { icon: "check-circle"  as const, color: "#22c55e",              label: "인증 완료" },
    unmatched: { icon: "x-circle"      as const, color: colors.destructive,     label: "미매칭" },
    error:     { icon: "alert-circle"  as const, color: colors.destructive,     label: "오류" },
  };
  const cfg = statusConfig[log.status];
  const ts = new Date(log.receivedAt).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <View style={[styles.logCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.logHeader}>
        <View style={styles.logFrom}>
          <Feather name="smartphone" size={14} color={colors.mutedForeground} />
          <Text style={[styles.logFromText, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>
            {log.from}
          </Text>
        </View>
        <View style={styles.logStatus}>
          <Feather name={cfg.icon} size={14} color={cfg.color} />
          <Text style={[styles.logStatusText, { color: cfg.color, fontFamily: "Inter_500Medium" }]}>
            {cfg.label}
          </Text>
        </View>
      </View>
      <Text style={[styles.logBody, { color: colors.foreground, fontFamily: "Inter_400Regular" }]}>
        {log.body}
      </Text>
      <Text style={[styles.logTs, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
        {ts}
      </Text>
      {log.error && (
        <Text style={[styles.logError, { color: colors.destructive, fontFamily: "Inter_400Regular" }]}>
          {log.error}
        </Text>
      )}
    </View>
  );
}

async function requestSmsPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  try {
    const granted = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
      PermissionsAndroid.PERMISSIONS.READ_SMS,
    ]);
    return (
      granted[PermissionsAndroid.PERMISSIONS.RECEIVE_SMS] === PermissionsAndroid.RESULTS.GRANTED &&
      granted[PermissionsAndroid.PERMISSIONS.READ_SMS] === PermissionsAndroid.RESULTS.GRANTED
    );
  } catch {
    return false;
  }
}

export default function MonitorScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { logs, addLog, updateLog, clearLogs, isConfigured } = useApp();
  const { sendToWebhook } = useWebhook();

  const [from, setFrom] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [autoMode, setAutoMode] = useState(false);
  const [nativeAvailable] = useState(() => isSmsNativeAvailable());

  // 자동 SMS 수신 (네이티브 APK 빌드 시 동작)
  const handleAutoSms = useCallback(
    async (msg: SmsMessage) => {
      if (!isConfigured) return;
      const logId = Date.now().toString() + Math.random().toString(36).slice(2, 7);
      const log: SmsLog = {
        id: logId,
        from: msg.from,
        body: msg.body,
        receivedAt: msg.receivedAt,
        status: "pending",
      };
      addLog(log);
      try {
        await sendToWebhook(log, { from: msg.from, body: msg.body, receivedAt: msg.receivedAt });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch (e: unknown) {
        const errMsg = e instanceof Error ? e.message : "전송 오류";
        updateLog(logId, { status: "error", error: errMsg });
      }
    },
    [isConfigured, addLog, sendToWebhook, updateLog],
  );

  // 포그라운드 UI 업데이트용 리스너 등록 (APK 빌드에서만 동작)
  // 백그라운드 SMS 포워딩은 SmsBroadcastReceiver가 직접 HTTP POST로 처리 (JS 브릿지 불필요)
  useEffect(() => {
    if (!nativeAvailable) return;

    let subscription: { remove: () => void } | null = null;

    (async () => {
      const granted = await requestSmsPermission();
      if (!granted) {
        Alert.alert(
          "권한 필요",
          "SMS 자동 감지를 위해 SMS 수신 권한이 필요합니다.\n설정에서 권한을 허용해 주세요.",
        );
        return;
      }

      // addSmsListener: 앱이 포그라운드일 때 UI 로그 업데이트용
      // 실제 웹훅 전달은 SmsBroadcastReceiver(Kotlin)가 앱 상태에 관계없이 처리
      try {
        subscription = addSmsListener(handleAutoSms);
        setAutoMode(true);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : "SMS 리스너 등록 실패";
        console.warn("[SmsReceiver] addSmsListener error:", msg);
      }
    })();

    return () => {
      subscription?.remove();
      setAutoMode(false);
    };
  }, [nativeAvailable, handleAutoSms]);

  const handleForward = async () => {
    if (!from.trim() || !body.trim()) {
      Alert.alert("입력 오류", "발신번호와 SMS 내용을 모두 입력하세요.");
      return;
    }
    if (!isConfigured) {
      Alert.alert("설정 필요", "설정 탭에서 웹훅 URL과 시크릿 키를 먼저 설정하세요.");
      return;
    }

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const logId = Date.now().toString() + Math.random().toString(36).slice(2, 7);
    const receivedAt = new Date().toISOString();
    const log: SmsLog = { id: logId, from: from.trim(), body: body.trim(), receivedAt, status: "pending" };
    addLog(log);
    setSending(true);
    setExpanded(false);

    try {
      await sendToWebhook(log, { from: from.trim(), body: body.trim(), receivedAt });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setFrom("");
      setBody("");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "알 수 없는 오류";
      updateLog(logId, { status: "error", error: msg });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert("전송 오류", msg);
    } finally {
      setSending(false);
    }
  };

  const topPad = Platform.OS === "web" ? 67 : 0;
  const bottomPad = Platform.OS === "web" ? 34 + 84 : 84;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* 자동 감지 상태 배너 */}
      {nativeAvailable && (
        <View
          style={[
            styles.autoBanner,
            {
              backgroundColor: autoMode ? "#22c55e18" : colors.card,
              borderBottomColor: autoMode ? "#22c55e40" : colors.border,
            },
          ]}
        >
          <Feather
            name={autoMode ? "wifi" : "wifi-off"}
            size={15}
            color={autoMode ? "#22c55e" : colors.mutedForeground}
          />
          <Text
            style={[
              styles.autoBannerText,
              { color: autoMode ? "#22c55e" : colors.mutedForeground, fontFamily: "Inter_500Medium" },
            ]}
          >
            {autoMode ? "SMS 자동 감지 활성 — 수신 즉시 웹훅 전달" : "SMS 권한 없음 — 수동 모드"}
          </Text>
        </View>
      )}

      {/* 수동 전달 패널 */}
      <View style={[styles.forwardPanel, { backgroundColor: colors.card, borderBottomColor: colors.border }]}>
        <TouchableOpacity
          onPress={() => setExpanded((v) => !v)}
          style={styles.forwardToggle}
          activeOpacity={0.7}
        >
          <View style={styles.forwardToggleLeft}>
            <View style={[styles.iconBadge, { backgroundColor: colors.primary + "20" }]}>
              <Feather name="send" size={18} color={colors.primary} />
            </View>
            <Text style={[styles.forwardTitle, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>
              SMS 수동 전달
            </Text>
          </View>
          <Feather name={expanded ? "chevron-up" : "chevron-down"} size={20} color={colors.mutedForeground} />
        </TouchableOpacity>

        {expanded && (
          <View style={styles.forwardForm}>
            <Text style={[styles.label, { color: colors.mutedForeground, fontFamily: "Inter_500Medium" }]}>
              발신번호
            </Text>
            <TextInput
              style={[styles.input, { backgroundColor: colors.background, borderColor: colors.border, color: colors.foreground, fontFamily: "Inter_400Regular" }]}
              value={from}
              onChangeText={setFrom}
              placeholder="01012345678"
              placeholderTextColor={colors.mutedForeground}
              keyboardType="phone-pad"
              testID="from-input"
            />
            <Text style={[styles.label, { color: colors.mutedForeground, fontFamily: "Inter_500Medium" }]}>
              SMS 내용
            </Text>
            <TextInput
              style={[styles.input, styles.bodyInput, { backgroundColor: colors.background, borderColor: colors.border, color: colors.foreground, fontFamily: "Inter_400Regular" }]}
              value={body}
              onChangeText={setBody}
              placeholder="인증번호 6자리 예) 382940"
              placeholderTextColor={colors.mutedForeground}
              multiline
              testID="body-input"
            />
            <TouchableOpacity
              onPress={() => void handleForward()}
              style={[styles.sendBtn, { backgroundColor: sending ? colors.mutedForeground : colors.primary }]}
              disabled={sending}
              activeOpacity={0.8}
              testID="send-btn"
            >
              {sending ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <>
                  <Feather name="zap" size={16} color="#fff" />
                  <Text style={[styles.sendBtnText, { fontFamily: "Inter_600SemiBold" }]}>웹훅 전달</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* 로그 목록 */}
      <FlatList
        data={logs}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <LogItem log={item} />}
        contentContainerStyle={[
          styles.logList,
          { paddingTop: topPad + 8, paddingBottom: bottomPad + 8 },
        ]}
        scrollEnabled={!!logs.length}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Feather name="inbox" size={48} color={colors.mutedForeground} />
            <Text style={[styles.emptyTitle, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>
              수신된 SMS 없음
            </Text>
            <Text style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
              {nativeAvailable
                ? autoMode
                  ? "SMS 수신을 기다리는 중입니다."
                  : "SMS 권한을 허용하면 자동으로 감지됩니다."
                : "위 패널에서 SMS를 수동으로 전달하거나\n실제 기기에서 APK를 설치하세요."}
            </Text>
          </View>
        }
        ListHeaderComponent={
          logs.length > 0 ? (
            <View style={styles.logsHeader}>
              <Text style={[styles.logsHeaderText, { color: colors.mutedForeground, fontFamily: "Inter_500Medium" }]}>
                최근 {logs.length}건
              </Text>
              <TouchableOpacity onPress={clearLogs}>
                <Text style={[styles.clearText, { color: colors.destructive, fontFamily: "Inter_500Medium" }]}>
                  전체 삭제
                </Text>
              </TouchableOpacity>
            </View>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  autoBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  autoBannerText: { fontSize: 13 },
  forwardPanel: {
    borderBottomWidth: 1,
  },
  forwardToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  forwardToggleLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  iconBadge: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  forwardTitle: { fontSize: 16 },
  forwardForm: { paddingHorizontal: 16, paddingBottom: 16, gap: 6 },
  label: { fontSize: 13, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  bodyInput: { minHeight: 72, textAlignVertical: "top" },
  sendBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 8,
  },
  sendBtnText: { color: "#fff", fontSize: 15 },
  logList: { paddingHorizontal: 16, gap: 10 },
  logsHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  logsHeaderText: { fontSize: 13 },
  clearText: { fontSize: 13 },
  logCard: {
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    gap: 6,
  },
  logHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  logFrom: { flexDirection: "row", alignItems: "center", gap: 6 },
  logFromText: { fontSize: 14 },
  logStatus: { flexDirection: "row", alignItems: "center", gap: 4 },
  logStatusText: { fontSize: 12 },
  logBody: { fontSize: 15 },
  logTs: { fontSize: 12 },
  logError: { fontSize: 12 },
  empty: { alignItems: "center", justifyContent: "center", paddingTop: 80, gap: 12, paddingHorizontal: 32 },
  emptyTitle: { fontSize: 18 },
  emptyText: { fontSize: 14, textAlign: "center", lineHeight: 22 },
});
