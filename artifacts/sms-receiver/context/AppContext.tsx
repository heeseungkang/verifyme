import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEYS = {
  WEBHOOK_URL: "@sms_receiver/webhook_url",
  WEBHOOK_SECRET: "@sms_receiver/webhook_secret",
  DEVICE_ID: "@sms_receiver/device_id",
  LOGS: "@sms_receiver/logs",
};

export interface SmsLog {
  id: string;
  from: string;
  body: string;
  receivedAt: string;
  status: "pending" | "sent" | "matched" | "unmatched" | "error";
  error?: string;
}

interface AppSettings {
  webhookUrl: string;
  webhookSecret: string;
  deviceId: string;
}

interface AppContextValue {
  settings: AppSettings;
  updateSettings: (s: Partial<AppSettings>) => Promise<void>;
  logs: SmsLog[];
  addLog: (log: SmsLog) => void;
  updateLog: (id: string, update: Partial<SmsLog>) => void;
  clearLogs: () => void;
  isConfigured: boolean;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>({
    webhookUrl: "",
    webhookSecret: "",
    deviceId: "",
  });
  const [logs, setLogs] = useState<SmsLog[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void (async () => {
      const [url, secret, deviceId, storedLogs] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEYS.WEBHOOK_URL),
        AsyncStorage.getItem(STORAGE_KEYS.WEBHOOK_SECRET),
        AsyncStorage.getItem(STORAGE_KEYS.DEVICE_ID),
        AsyncStorage.getItem(STORAGE_KEYS.LOGS),
      ]);
      setSettings({
        webhookUrl: url ?? "",
        webhookSecret: secret ?? "",
        deviceId: deviceId ?? "",
      });
      if (storedLogs) {
        try {
          setLogs(JSON.parse(storedLogs) as SmsLog[]);
        } catch {}
      }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    void AsyncStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(logs.slice(0, 50)));
  }, [logs, loaded]);

  const updateSettings = async (partial: Partial<AppSettings>) => {
    const next = { ...settings, ...partial };
    setSettings(next);
    await Promise.all([
      AsyncStorage.setItem(STORAGE_KEYS.WEBHOOK_URL, next.webhookUrl),
      AsyncStorage.setItem(STORAGE_KEYS.WEBHOOK_SECRET, next.webhookSecret),
      AsyncStorage.setItem(STORAGE_KEYS.DEVICE_ID, next.deviceId),
    ]);
  };

  const addLog = (log: SmsLog) => {
    setLogs((prev) => [log, ...prev].slice(0, 50));
  };

  const updateLog = (id: string, update: Partial<SmsLog>) => {
    setLogs((prev) => prev.map((l) => (l.id === id ? { ...l, ...update } : l)));
  };

  const clearLogs = () => setLogs([]);

  return (
    <AppContext.Provider
      value={{
        settings,
        updateSettings,
        logs,
        addLog,
        updateLog,
        clearLogs,
        isConfigured: !!settings.webhookUrl && !!settings.webhookSecret,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
