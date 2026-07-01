#!/bin/bash
# VNC 터미널에서 실행 — 전화번호 입력 디버그
# 실행: bash artifacts/api-server/run-debug.sh

cd /home/runner/workspace/artifacts/api-server

export DISPLAY=:0
export FINAUTH_PHONE=01044309113

echo "=== 전화번호 입력 디버그 시작 ==="
echo "DISPLAY=$DISPLAY"
echo ""

npx tsx src/debug-phone-input.ts
