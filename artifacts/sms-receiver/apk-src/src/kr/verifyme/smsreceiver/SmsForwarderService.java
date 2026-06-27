package kr.verifyme.smsreceiver;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

/**
 * 포그라운드 서비스 — 앱이 백그라운드에서 종료되어도 프로세스를 살려두어
 * SmsBroadcastReceiver 가 SMS 브로드캐스트를 놓치지 않게 한다.
 */
public class SmsForwarderService extends Service {
    private static final String CHANNEL_ID = "sms_forwarder";
    private static final int NOTIF_ID = 1;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Intent mainIntent = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(
            this, 0, mainIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notif = new Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("SMS 수신기 실행 중")
            .setContentText("SMS를 수신해 webhook으로 전달합니다.")
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();

        startForeground(NOTIF_ID, notif);
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        NotificationChannel ch = new NotificationChannel(
            CHANNEL_ID, "SMS 수신기", NotificationManager.IMPORTANCE_LOW
        );
        ch.setDescription("SMS 수신 및 webhook 전달 서비스");
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }
}
