#!/bin/sh
set -eu

CONFIG=/config/go2rtc.yaml
{
  printf '%s\n' \
    'api:' \
    '  listen: "0.0.0.0:1984"' \
    '  origin: "*"' \
    'rtsp:' \
    '  listen: "127.0.0.1:8554"' \
    'webrtc:' \
    '  listen: "127.0.0.1:8555"'
  if [ -n "${NAVBOT_CAMERA_URL:-}" ]; then
    printf 'streams:\n  camera: "%s"\n' "$NAVBOT_CAMERA_URL"
  else
    printf 'streams: {}\n'
  fi
} > "$CONFIG"

exec go2rtc -config "$CONFIG"
