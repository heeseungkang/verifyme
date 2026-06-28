import { NativeModule, requireNativeModule, EventEmitter } from "expo-modules-core";

export interface SmsMessage {
  from: string;
  body: string;
  receivedAt: string;
}

declare class SmsReceiverModule extends NativeModule {
  setWebhookConfig(url: string, secret: string): void;
  setFullConfig(url: string, secret: string, deviceId: string): void;
  clearWebhookConfig(): void;
}

let module: SmsReceiverModule | null = null;
try {
  module = requireNativeModule("SmsReceiverModule");
} catch {
  module = null;
}

export const SmsReceiver = module;

export function isAvailable(): boolean {
  return module !== null;
}

export function addSmsListener(callback: (message: SmsMessage) => void): { remove: () => void } {
  if (!module) {
    return { remove: () => {} };
  }
  const emitter = new EventEmitter(module);
  const subscription = emitter.addListener<SmsMessage>("onSmsReceived", callback);
  return { remove: () => subscription.remove() };
}

/**
 * 웹훅 설정을 SharedPreferences에 저장한다.
 * BroadcastReceiver가 앱이 종료된 상태에서도 이 값을 읽어 HTTP POST를 수행한다.
 */
export function setWebhookConfig(url: string, secret: string): void {
  module?.setWebhookConfig(url, secret);
}

/**
 * 웹훅 URL, 시크릿, 기기 UUID를 함께 저장하고 하트비트 스케줄러를 시작한다.
 * 설정 저장 시 이 함수를 사용하면 서버가 기기 생존 여부를 추적할 수 있게 된다.
 */
export function setFullConfig(url: string, secret: string, deviceId: string): void {
  module?.setFullConfig(url, secret, deviceId);
}

export function clearWebhookConfig(): void {
  module?.clearWebhookConfig();
}
