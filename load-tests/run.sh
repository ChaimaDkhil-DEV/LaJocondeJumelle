#!/usr/bin/env bash
# Lance un scénario avec relevés système et base, puis le contrôle d'intégrité.
# Usage (racine du dépôt) : API_PID=<pid node de l'API> bash load-tests/run.sh <SCENARIO> [RUN_ID]
# Résultats : load-tests/results/<RUN_ID>.json (k6), -k6.log, -sys.csv, -db.csv, -verify.json
set -uo pipefail
cd "$(dirname "$0")/.."
SCEN="${1:?SCENARIO requis : smoke1|smoke5|probe|ramp|spike|endurance|capacity|breakpoint}"
RUN="${2:-${SCEN}-$(date +%Y%m%d-%H%M%S)}"
K6="${K6:-$LOCALAPPDATA/k6/k6.exe}"
API_PID="${API_PID:?API_PID requis : pid du processus node de l API (Get-NetTCPConnection -LocalPort 3002)}"
R=load-tests/results
mkdir -p "$R"
STOP="$R/$RUN.stop"
rm -f "$STOP"

pwsh -NoProfile -File load-tests/monitor.ps1 -ApiPid "$API_PID" -Out "$R/$RUN-sys.csv" -StopFile "$STOP" &
node --import tsx load-tests/monitor-db.ts "$R/$RUN-db.csv" "$STOP" &
sleep 4 # ligne de base avant la charge

"$K6" run -q -e SCENARIO="$SCEN" -e RUN_ID="$RUN" ${K6_ARGS:-} load-tests/voice.js 2>&1 | tee "$R/$RUN-k6.log"
K6_STATUS=${PIPESTATUS[0]}

sleep 6 # retour au calme
touch "$STOP"
wait
rm -f "$STOP"
npx tsx load-tests/verify.ts "$RUN"
echo "k6 exit=$K6_STATUS (99 = seuils franchis)"
