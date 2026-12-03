#!/usr/bin/env bash
# Campagne complète sur une version compilée de l'API : la lance sur :3002, rejoue les scénarios (nettoyage des
# données de test entre deux runs), puis l'arrête. Mêmes scripts, audio et comptes pour toutes les versions.
#
# Usage (racine du dépôt) :
#   bash load-tests/campaign.sh <LABEL> <DOSSIER_BACKEND_COMPILÉ> <FILES_DIR absolu> [scénario ...]
# Scénarios : smoke1 smoke5 baseline ramp spike endurance cap2.5 cap3 (défaut : tous, dans cet ordre), et cap5.
# Variables : RETRY (défaut 1, nouvelles tentatives du client), API_ENV (réglages de l'API, ex. VOICE_CONVERSION_QUEUE=15).
# Runs : load-tests/results/<LABEL>-<scénario>* ; journal de l'API : load-tests/results/api-<LABEL>.log
set -uo pipefail
cd "$(dirname "$0")/.."
LABEL="${1:?LABEL requis}"
BACKEND="${2:?dossier backend requis (contenant dist/main.js)}"
export FILES_DIR="${3:?FILES_DIR absolu requis}"
shift 3
SCENARIOS=("$@")
[ ${#SCENARIOS[@]} -eq 0 ] && SCENARIOS=(smoke1 smoke5 baseline ramp spike endurance cap2.5 cap3)
RETRY="${RETRY:-1}"
ROOT="$(pwd)"
export API_LOG="$ROOT/load-tests/results/api-$LABEL.log"
mkdir -p "$FILES_DIR" load-tests/results

# Lancement de l'API (une instance pour toute la campagne, comme pour la mesure d'origine).
(cd "$BACKEND" && env PORT=3002 FILES_DIR="$FILES_DIR" ${API_ENV:-} node dist/main.js >> "$API_LOG" 2>&1 &)
for _ in $(seq 1 90); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3002/api/health)" = "200" ] && break
  sleep 1
done
API_PID=$(powershell.exe -NoProfile -Command "(Get-NetTCPConnection -State Listen -LocalPort 3002).OwningProcess" | tr -d '\r' | head -1)
[ -z "$API_PID" ] && { echo "API non démarrée (voir $API_LOG)"; exit 1; }
export API_PID
echo "[$LABEL] API pid $API_PID, FILES_DIR=$FILES_DIR, RETRY=$RETRY, API_ENV=${API_ENV:-}"

for s in "${SCENARIOS[@]}"; do
  npx tsx load-tests/cleanup.ts --keep-users | tail -1
  sleep 15 # retour au calme entre deux runs
  case "$s" in
    baseline) SCEN=capacity; ARGS="-e RATE=1 -e TIMEUNIT=2s" ;; # 0,5 vocal/s : latences sans charge (estimation de l'attente)
    cap2.5) SCEN=capacity; ARGS="-e RATE=5 -e TIMEUNIT=2s" ;;
    cap3) SCEN=capacity; ARGS="-e RATE=3" ;;
    # Surcharge en boucle ouverte : même charge offerte pour toutes les versions (600 messages en 2 min).
    cap5) SCEN=capacity; ARGS="-e RATE=5 -e CAP_MAXVUS=800" ;;
    *) SCEN="$s"; ARGS="" ;;
  esac
  K6_ARGS="-e RETRY=$RETRY $ARGS" bash load-tests/run.sh "$SCEN" "$LABEL-$s" > "load-tests/results/$LABEL-$s-run.out" 2>&1
  echo "[$LABEL] $s : $(grep -o '"deliveredRate": [0-9.]*\|k6 exit=[0-9]*' "load-tests/results/$LABEL-$s-run.out" | tr '\n' ' ')"
done
npx tsx load-tests/cleanup.ts --keep-users | tail -1

taskkill //PID "$API_PID" //F > /dev/null 2>&1
echo "[$LABEL] terminé"
