#!/usr/bin/env bash

export DISPLAY=:99

while true; do
  # Xvfb 프로세스가 실제로 살아있는지 확인 (소켓 파일이 아닌 프로세스 기반)
  if ! pgrep -f "Xvfb :99" > /dev/null 2>&1; then
    echo "Xvfb :99 not running, starting..."
    pkill -x x11vnc 2>/dev/null || true
    rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true
    sleep 1
    Xvfb :99 -screen 0 1280x720x24 -ac &
    sleep 2
    echo "Xvfb :99 started (pid: $(pgrep -f 'Xvfb :99' || echo 'unknown'))"
  fi

  # 기존 x11vnc 정리
  pkill -x x11vnc 2>/dev/null || true
  sleep 1

  echo "Starting x11vnc on :99 -> port 5900"
  x11vnc -display :99 -nopw -rfbport 5900 -forever -shared -quiet \
    -noxrecord -noxfixes -noxdamage 2>&1 || true

  echo "x11vnc exited, retry in 3s..."
  sleep 3
done
