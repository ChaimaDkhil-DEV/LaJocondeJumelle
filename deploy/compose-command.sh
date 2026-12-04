# Commande Docker Compose de la production, commune à deploy.sh et backup/restore.sh (à charger avec « source »,
# depuis la racine du dépôt) : définit le tableau COMPOSE.
#
# COMPOSE_OVERRIDE_FILE (deploy/.env, ou le shell, qui l'emporte) : fichier(s) compose complémentaire(s) facultatif(s),
# séparés par des virgules, par exemple deploy/docker-compose.school.yml ou
# deploy/docker-compose.school.yml,deploy/docker-compose.gpu.yml. Sans eux, Compose recréerait Caddy sans le profil du
# serveur d'école (certificat DNS-01, tunnel des parents), ou Whisper sans la carte graphique : ils doivent
# accompagner toute commande qui démarre des conteneurs.

source deploy/env-file.sh

# Docker Compose préfère une variable exportée par le shell à celle de deploy/.env : le signaler (sans les valeurs).
overridden=''
while read -r name; do
  if exported="$(printenv "${name}")" && [ "${exported}" != "$(env_value "${name}")" ]; then
    overridden="${overridden} ${name}"
  fi
done < <(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*[=:].*/\2/p' deploy/.env | sort -u)
if [ -n "${overridden}" ]; then
  echo "ATTENTION : le shell remplace des valeurs de deploy/.env :${overridden}" >&2
fi

COMPOSE_OVERRIDE_FILE="${COMPOSE_OVERRIDE_FILE:-$(env_value COMPOSE_OVERRIDE_FILE)}"

COMPOSE=(docker compose -f deploy/docker-compose.yml)
IFS=',' read -r -a override_files <<< "${COMPOSE_OVERRIDE_FILE}"
for override_file in "${override_files[@]}"; do
  # Espaces autour de chaque nom retirés ; un élément vide (virgule finale) est ignoré.
  override_file="${override_file#"${override_file%%[![:space:]]*}"}"
  override_file="${override_file%"${override_file##*[![:space:]]}"}"
  [ -n "${override_file}" ] || continue
  [ -f "${override_file}" ] || { echo "COMPOSE_OVERRIDE_FILE introuvable : ${override_file}" >&2; exit 1; }
  COMPOSE+=(-f "${override_file}")
done
COMPOSE+=(--env-file deploy/.env)
