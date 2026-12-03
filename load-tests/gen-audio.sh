#!/usr/bin/env bash
# Génère les vocaux de test (aucune voix réelle) : signal « parole » synthétique (voyelle modulée + bruit rose),
# aux formats envoyés par les navigateurs : WebM/Opus (Chrome, Firefox, Android) et MP4/AAC (Safari, iOS).
# Usage : bash load-tests/gen-audio.sh
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p audio
FFMPEG="${FFMPEG:-ffmpeg}"
for d in 5 15 60; do
  src="sine=f=170:d=${d}:sample_rate=48000,tremolo=f=4:d=0.8,vibrato=f=5:d=0.3"
  noise="anoisesrc=c=pink:a=0.04:d=${d}:r=48000"
  "$FFMPEG" -hide_banner -loglevel error -y -f lavfi -i "$src" -f lavfi -i "$noise" \
    -filter_complex amix=inputs=2:normalize=0 -ac 1 -c:a libopus -b:a 32k "audio/voice-${d}s.webm"
  "$FFMPEG" -hide_banner -loglevel error -y -f lavfi -i "$src" -f lavfi -i "$noise" \
    -filter_complex amix=inputs=2:normalize=0 -ac 1 -c:a aac -b:a 64k -movflags +faststart "audio/voice-${d}s.mp4"
done
ls -l audio
