# Serveur servi par son adresse IP (sans nom de domaine)

Variante du déploiement de production (`docs/mise-en-production.md`) pour un serveur joignable par son adresse IP
publique, sans nom de domaine, avec un accès local par son adresse privée sur le réseau de l'établissement. Les
autres règles (sauvegardes chiffrées, migration après sauvegarde, rôles de la base) sont inchangées.

## 1. Configuration (`deploy/.env`)

| Variable        | Valeur                                  | Rôle                                                          |
| --------------- | --------------------------------------- | ------------------------------------------------------------- |
| `DOMAIN`        | adresse IP publique, ex. `203.0.113.10` | site principal ; certificat Let's Encrypt d'adresse IP        |
| `CADDY_PROFILE` | `ip`                                    | profil Caddy `deploy/profiles/ip/`                            |
| `LAN_ADDRESS`   | adresse privée, ex. `192.168.1.10`      | site local `https://LAN_ADDRESS` (obligatoire avec ce profil) |

Le profil `ip` :

- obtient le certificat d'adresse IP avec le profil ACME `shortlived` de Let's Encrypt (validité de quelques jours,
  renouvelée automatiquement) : les ports 80 et 443 doivent être joignables depuis Internet ;
- présente ce certificat aux clients qui n'envoient pas de nom (`default_sni`), ce que font les navigateurs pour une
  adresse IP ;
- sert le site local avec un certificat de l'autorité interne de Caddy : avertissement du navigateur à la première
  visite, sauf si ce certificat racine est installé sur les postes. Mêmes routes et mêmes en-têtes de sécurité que
  le site principal (bloc `application` du `Caddyfile`).

`deploy/deploy.sh` refuse de démarrer si `CADDY_PROFILE=ip` et que `LAN_ADDRESS` n'est pas une adresse IPv4.

## 2. Ollama sur le même serveur

Ollama tourne hors du compose de l'application. L'API le joint par le relais HTTPS interne de Caddy (port 8445,
jamais publié), comme Whisper (port 8444) :

```text
ASSIST_SUGGESTION_PROVIDER=ollama
ASSIST_OLLAMA_URL=https://caddy:8445
ASSIST_OLLAMA_CA_FILE=/caddy-ca/root.crt
OLLAMA_UPSTREAM=ljj-ollama:11434   # conteneur Ollama, joignable depuis Caddy (réseau Docker ljj_default)
```

Sans Ollama joignable, le relais répond 502 et l'assistant se replie sur les règles.

## 3. Whisper sur carte graphique NVIDIA

Prérequis sur l'hôte : pilote NVIDIA et NVIDIA Container Toolkit. Puis :

```text
COMPOSE_PROFILES=whisper
COMPOSE_OVERRIDE_FILE=deploy/docker-compose.gpu.yml
WHISPER_MODELS_VOLUME=hf-hub-cache   # volume Docker existant des modèles (docker volume create hf-hub-cache)
```

`COMPOSE_OVERRIDE_FILE` accepte plusieurs fichiers séparés par des virgules (par exemple
`deploy/docker-compose.school.yml,deploy/docker-compose.gpu.yml`). L'image CUDA est épinglée par son empreinte dans
`deploy/docker-compose.gpu.yml`.

## 4. Passer un serveur configuré à la main sur cette configuration

Un serveur dont la configuration a été modifiée à la main (relais Ollama, certificat d'adresse IP, Whisper sur GPU)
retrouve le même fonctionnement avec le code de `master` et les variables ci-dessus :

1. Mettre la branche locale du serveur de côté (elle reste disponible pour revenir en arrière) :
   `git status --short` doit être vide, puis `git switch master` et `git pull --ff-only`.
2. Ajouter à `deploy/.env` : `CADDY_PROFILE=ip`, `LAN_ADDRESS=…`, `OLLAMA_UPSTREAM=…` (si différent de
   `ljj-ollama:11434`), `COMPOSE_OVERRIDE_FILE=deploy/docker-compose.gpu.yml` et, si besoin, `WHISPER_MODELS_VOLUME`.
3. Vérifier la configuration :

   ```bash
   docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.gpu.yml --env-file deploy/.env config --quiet
   ```

4. Déployer : `deploy/deploy.sh --no-pull`.
5. Contrôler : `https://DOMAIN` et `https://LAN_ADDRESS` répondent, une proposition de l'assistant arrive (Ollama),
   un vocal est transcrit (Whisper sur GPU : `docker compose … logs whisper`).

Retour arrière : `git switch <branche locale du serveur>` puis `deploy/deploy.sh --no-pull`.
