#!/usr/bin/env bash
# Vérifications ciblées du correctif (tâche 3), chacune sur une API dédiée (port 3003) aux réglages qui la rendent
# déterministe. Prérequis : base locale :5433, comptes de test (seed.ts), API compilée dans <DOSSIER_BACKEND>.
# Usage (racine du dépôt) : bash load-tests/checks/run-checks.sh <DOSSIER_BACKEND> <FILES_DIR absolu> [vérification ...]
# Vérifications : pool annulation quota transcription gigue (défaut : toutes). Résultats : load-tests/results/check-*.
set -uo pipefail
cd "$(dirname "$0")/../.."
BACKEND="${1:?dossier backend requis}"
export FILES_DIR="${2:?FILES_DIR absolu requis}"
shift 2
CHECKS=("$@")
[ ${#CHECKS[@]} -eq 0 ] && CHECKS=(pool annulation quota transcription gigue)
R=load-tests/results
ROOT="$(pwd)"
K6="${K6:-$LOCALAPPDATA/k6/k6.exe}"
export CHECK_API=http://localhost:3003/api
mkdir -p "$R" "$FILES_DIR"

# Vocal long pour les conversions qu'on veut interrompre ou faire durer.
[ -f load-tests/audio/voice-175s.webm ] || ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "sine=f=170:d=175:sample_rate=48000,tremolo=f=4:d=0.8" -f lavfi -i "anoisesrc=c=pink:a=0.04:d=175:r=48000" \
  -filter_complex amix=inputs=2:normalize=0 -ac 1 -c:a libopus -b:a 32k load-tests/audio/voice-175s.webm

API_PID=""
start_api() { # $1 : nom, puis variables de l'API
  local name=$1; shift
  (cd "$BACKEND" && env PORT=3003 FILES_DIR="$FILES_DIR" "$@" node dist/main.js >> "$ROOT/$R/check-$name-api.log" 2>&1 &)
  for _ in $(seq 1 90); do [ "$(curl -s -o /dev/null -w '%{http_code}' $CHECK_API/health)" = "200" ] && break; sleep 1; done
  API_PID=$(powershell.exe -NoProfile -Command "(Get-NetTCPConnection -State Listen -LocalPort 3003).OwningProcess" | tr -d '\r' | head -1)
}
stop_api() { [ -n "$API_PID" ] && taskkill //PID "$API_PID" //F > /dev/null 2>&1; API_PID=""; sleep 2; }
between() { npx tsx load-tests/cleanup.ts --keep-users | tail -1; sleep 5; }

for c in "${CHECKS[@]}"; do
  between
  case "$c" in
    pool)
      start_api pool VOICE_CONVERSION_CONCURRENCY=1 VOICE_CONVERSION_QUEUE=40 VOICE_CONVERSION_WAIT_MS=60000
      npx tsx load-tests/checks/db-pool-while-queued.ts > "$R/check-pool.out" 2>&1 ;;
    annulation)
      start_api annulation VOICE_CONVERSION_CONCURRENCY=1 VOICE_CONVERSION_QUEUE=1 VOICE_CONVERSION_WAIT_MS=60000
      npx tsx load-tests/checks/cancellation.ts > "$R/check-annulation.out" 2>&1 ;;
    quota)
      start_api quota VOICE_CONVERSION_CONCURRENCY=1 VOICE_CONVERSION_QUEUE=0 ASSIST_TRANSCRIPTION_PROVIDER=demo ASSIST_RATE_LIMIT=2
      npx tsx load-tests/checks/assist-quota.ts > "$R/check-quota.out" 2>&1 ;;
    transcription)
      # Réglages par défaut (3 conversions, 45 en file) ; envois à 1,5/s pendant 2 min, sans puis avec
      # transcriptions de vocaux de 175 s à 0,5/s. Fournisseur demo : seule la conversion compte (Whisper ne prend
      # pas de place de conversion).
      start_api transcription ASSIST_TRANSCRIPTION_PROVIDER=demo ASSIST_RATE_LIMIT=1000
      "$K6" run -q -e BASE_URL=http://localhost:3003 -e SCENARIO=capacity -e RATE=3 -e TIMEUNIT=2s -e RUN_ID=check-transcription-temoin load-tests/voice.js > "$R/check-transcription-temoin.out" 2>&1
      between
      "$K6" run -q -e BASE_URL=http://localhost:3003 -e TRANSCRIBE_RATE=1 -e TRANSCRIBE_TIMEUNIT=2s -e RUN_ID=check-transcription-charge load-tests/transcribe.js > "$R/check-transcription-charge.out" 2>&1 &
      TPID=$!
      "$K6" run -q -e BASE_URL=http://localhost:3003 -e SCENARIO=capacity -e RATE=3 -e TIMEUNIT=2s -e RUN_ID=check-transcription-envois load-tests/voice.js > "$R/check-transcription-envois.out" 2>&1
      wait "$TPID" ;;
    gigue)
      # 150 clients refusés en même temps : retour à Retry-After exact (10 s) ou avec gigue (10 à 20 s).
      start_api gigue
      for mode in fixe:0 gigue:10; do
        name=${mode%%:*}; human=${mode##*:}
        "$K6" run -q -e BASE_URL=http://localhost:3003 -e SCENARIO=spike -e SPIKE_VUS=150 -e SPIKE_DELAY_S=60 -e SPIKE_TAIL_S=420 \
          -e RETRY=1 -e RETRY_MAX=10 -e RETRY_HUMAN_S="$human" -e RUN_ID="check-gigue-$name" load-tests/voice.js > "$R/check-gigue-$name.out" 2>&1
        BASE_URL=http://localhost:3003 npx tsx load-tests/verify.ts "check-gigue-$name" > /dev/null 2>&1
        between
      done ;;
  esac
  stop_api
  echo "[check] $c terminé"
done
between
