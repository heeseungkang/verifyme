const { withAndroidManifest } = require("@expo/config-plugins");

/**
 * Expo config plugin: Android SMS BroadcastReceiver 자동 등록
 * 
 * AndroidManifest.xml에 SmsBroadcastReceiver를 추가합니다.
 * expo prebuild 실행 시 적용됩니다.
 */
function withSmsReceiver(config) {
  return withAndroidManifest(config, (config) => {
    const androidManifest = config.modResults;
    const app = androidManifest.manifest.application?.[0];
    if (!app) return config;

    const receiverEntry = {
      $: {
        "android:name": "expo.modules.smsreceiver.SmsBroadcastReceiver",
        "android:enabled": "true",
        "android:exported": "true",
      },
      "intent-filter": [
        {
          $: { "android:priority": "1000" },
          action: [
            { $: { "android:name": "android.provider.Telephony.SMS_RECEIVED" } },
          ],
        },
      ],
    };

    if (!app.receiver) {
      app.receiver = [];
    }

    const alreadyAdded = app.receiver.some(
      (r) => r.$?.["android:name"] === "expo.modules.smsreceiver.SmsBroadcastReceiver"
    );

    if (!alreadyAdded) {
      app.receiver.push(receiverEntry);
    }

    return config;
  });
}

module.exports = withSmsReceiver;
