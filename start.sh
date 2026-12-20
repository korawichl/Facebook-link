#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Error: ffmpeg is not installed. Run: sudo apt-get update && sudo apt-get install -y ffmpeg" >&2
  exit 1
fi

if ! python3 -c "import yt_dlp" >/dev/null 2>&1; then
  echo "Error: yt-dlp is not installed. Run: pip install -r requirements.txt" >&2
  exit 1
fi

PORT="${PORT:-8000}"
HOST="${HOST:-0.0.0.0}"

echo "Starting Video Downloader & Compressor on http://localhost:${PORT}"
exec uvicorn app:app --host "${HOST}" --port "${PORT}"
