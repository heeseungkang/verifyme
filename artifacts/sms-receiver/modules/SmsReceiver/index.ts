import { NativeModule, requireNativeModule, EventEmitter } from "expo-modules-core";

export interface SmsMessage {
  from: string;
  body: string;
  receivedAt: string;
}

declare class SmsReceiverModule extends NativeModule {
  startListening(): void;
  stopListening(): void;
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

export function startListening(): void {
  module?.startListening();
}

export function stopListening(): void {
  module?.stopListening();
}
