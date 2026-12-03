# Test de charge : envoi de messages vocaux par 200 utilisateurs simultanés

Date : 2026-12-03. Cible : environnement **local** uniquement (`http://localhost:3002`), comptes de test générés,
aucune donnée réelle.

Code mesuré, section par section :

- **Sections 1 à 6 (« avant »)** : branche `assist-file-attente`, commit `b794f2e` plus les modifications locales non
  commitées de la file d'attente de l'assistance. Ce n'est **pas** `master` (`dcbe5a3`). Le code des vocaux y est le
  même que sur `master` : aucune limite des conversions.
- **Section 7 (« après »)** : correctif de la branche `vocaux-limite-conversions` avant son commit. Il est identique
  au commit `4c18680`, à une valeur près : la file par défaut comptait 60 places (20 par conversion), contre 45
  (15 par conversion) dans `4c18680`.

## Verdict

**FAIL pour 200 utilisateurs envoyant un vocal en même temps**, sur une machine équivalente au serveur minimal
documenté (4 cœurs ; `docs/deploiement-ecole-local.md` : « 4 cœurs, 8 Go de RAM minimum »).

| Seuil | Attendu | Pire valeur mesurée à 200 utilisateurs |
|---|---|---|
| Taux d'erreurs | < 1 % | 2 % (pic) à 33 % (montée en charge) |
| Latence p95 de l'envoi | < 3 s | 46 s (pic) à 61 s (endurance) |
| Messages perdus | 0 | **0** (aucun perdu, dupliqué ni corrompu, sur 4 940 envois contrôlés) |

L'intégrité tient : chaque envoi confirmé au client est bien en base, sur disque, lisible par le destinataire, sans
doublon. C'est la **capacité de traitement** qui manque : le serveur soutient environ **2,5 vocaux/s** avec une p95
sous 3 s (≈ 150 vocaux par minute). Au-delà, la conversion audio (ffmpeg) sature les 4 cœurs, puis le pool de
connexions de la base s'épuise et des envois échouent en erreur 500.

Pour situer : 200 personnes qui envoient chacune un vocal toutes les 5 minutes représentent 0,7 vocal/s, donc bien en
dessous de la capacité. Une rafale de 200 envois **à la même seconde** est absorbée (98 % de réussite), mais en
46 s au lieu de 3.

## 1. Environnement testé

| Élément | Valeur |
|---|---|
| Machine | Intel N95 (4 cœurs / 4 threads, basse consommation), 11,7 Go de RAM, SSD 256 Go |
| Système | Windows 11 Pro 10.0.22631 (la production tourne sous Ubuntu Server 24.04, Docker) |
| API | NestJS compilée (`node dist/main.js`), une seule instance, Node 24.21.0, port 3002, `NODE_ENV` de développement (`backend/.env`) |
| Code | branche `assist-file-attente`, commit `b794f2e` + modifications locales non commitées |
| Base | PostgreSQL 17 embarqué (`npm run -w backend db:dev`), `localhost:5433` ; pool Prisma par défaut = 2 × 4 cœurs + 1 = **9 connexions** |
| Conversion | ffmpeg / ffprobe 9.0.2, sans limite de parallélisme dans l'API |
| Générateur | k6 v2.4.0 **sur la même machine** (≤ 8 % de CPU mesuré : impact faible mais non nul) |
| Réglages applicatifs | `voiceMaxBytes` 5 Mo, `voiceMaxSeconds` 180 s, 30 envois/min/utilisateur, sessions inactives 60 min |

**Parcours d'un utilisateur virtuel (VU)** : `POST /api/auth/login` (cookie `sid`, une fois par VU) →
`POST /api/files` (multipart, `kind=VOICE`) → `POST /api/requests` (nouvelle demande avec `voiceFileId`, catégorie de
test à destinataire unique, routage automatique). Sur 10 % des envois, le destinataire relit la demande
(`GET /api/requests/:id`) et télécharge le vocal converti (`GET /api/files/:id`) : contrôle du MP4 (`ftyp`) et de sa
taille.

**Audio** : 6 fichiers synthétiques (voyelle modulée + bruit rose), 5 s, 15 s et 60 s, en WebM/Opus 32 kbit/s
(Chrome, Firefox, Android) et MP4/AAC 64 kbit/s (Safari, iOS), de 20 Ko à 495 Ko, tirés au hasard à chaque envoi.

**Contrôle d'intégrité** (`verify.ts`, après chaque run) : envois confirmés par k6 ↔ demandes en base, doublons
(`clientId`, vocal rattaché deux fois), fichier présent sur disque, taille identique à la base, MP4 valide, durée
conforme à la source.

## 2. Résultats par scénario

Latences de l'**envoi complet** (upload + création de la demande), mesurées côté client.

| Scénario | Charge | Envois OK / KO | Erreurs | p50 | p95 | p99 | Vocaux/s | CPU moy. | ffmpeg simultanés max | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|
| Fumée 1 | 1 VU × 3 envois | 3 / 0 | 0 % | 0,49 s | 1,02 s | 1,07 s | — | — | — | PASS |
| Fumée 5 | 5 VU × 3 envois | 15 / 0 | 0 % | 1,04 s | 1,90 s | 1,93 s | — | 22 % | 13 | PASS |
| Montée en charge | 0 → 200 VU en 2 min, palier 5 min, pause 3–6 s | 1 247 / 612 | 32,9 % | 43,2 s | 59,4 s | 67,1 s | 2,72 | 94 % | 72 | **FAIL** |
| Pic, connexions simultanées | 200 VU se connectent puis envoient à la même seconde | 100 / 100 | 50 % | 23,3 s | 28,9 s | 29,1 s | — | — | 69 | **FAIL** |
| Pic, connexions étalées | connexions sur 60 s, 200 envois synchronisés (barrière) | 196 / 4 | 2,0 % | 45,7 s | 46,2 s | 46,3 s | ≈ 4,3 en rafale | — | 67 | **FAIL** |
| Endurance | 200 VU, 10 min, un envoi toutes les 5–15 s | 1 914 / 654 | 25,5 % | 46,1 s | 61,5 s | 69,0 s | 3,04 | 94 % | 94 | **FAIL** |
| Capacité 1/s | débit fixe 1 vocal/s, 2 min | 120 / 0 | 0 % | 0,54 s | 1,29 s | 1,34 s | 1,00 | 28 % | 1 | PASS |
| Capacité 2/s | 2 vocaux/s, 2 min | 241 / 0 | 0 % | 0,56 s | 1,44 s | 1,62 s | 2,00 | 36 % | 2 | PASS |
| Capacité 2,5/s | 2,5 vocaux/s, 2 min | 301 / 0 | 0 % | 1,00 s | 2,39 s | 3,33 s | 2,48 | 71 % | 7 | PASS (limite) |
| Capacité 3/s | 3 vocaux/s, 2 min | 361 / 0 | 0 % | 2,88 s | 8,66 s | 10,9 s | 2,98 | 89 % | 23 | FAIL (p95) |
| Capacité 5/s | 5 vocaux/s, 2 min | 426 / 29 (+ 145 non lancés) | 6,4 % | 34,5 s | 68,0 s | 72,2 s | 3,07 | 90 % | 92 | FAIL |

Les deux tests de fumée ont d'abord révélé deux défauts **du script de test** (corrigés avant les runs mesurés) :
le cookie jar de k6 vidé à chaque itération (`noCookiesReset`), et la session du destinataire mêlée à celle du VU.

### Détail des étapes à 200 utilisateurs

| Scénario | Upload p50 / p95 | Création de la demande p50 / p95 | Connexion p50 / p95 / max | Requêtes HTTP en échec | Débit HTTP |
|---|---|---|---|---|---|
| Montée en charge | 27,9 s / 42,5 s | 12,4 s / 23,3 s | 5,3 s / 16,7 s / 20,7 s | 15,7 % | 8,5 req/s, 0,64 Mo/s |
| Pic, connexions étalées | 43,1 s / 43,7 s | 2,5 s / 19,2 s | 0,14 s / 0,28 s / 0,42 s | 0,6 % | 4,6 req/s, 0,21 Mo/s |
| Endurance | 32,3 s / 53,0 s | 9,8 s / 20,4 s | 2,0 s / 9,5 s / 13,4 s | 12,1 % | 8,6 req/s, 0,61 Mo/s |

### Ressources serveur à 200 utilisateurs

| Scénario | CPU machine moy. / max | CPU API (node) max | CPU PostgreSQL max | Mémoire API max | ffmpeg / ffprobe max | Fichiers temp. d'upload max | Connexions PG max (actives) | Attente de verrou max |
|---|---|---|---|---|---|---|---|---|
| Montée en charge | 94 % / 100 % | 50 % | 5 % | 459 Mo | 72 / 45 | 248 | 10 (9) | 0 |
| Pic, connexions étalées | — / 100 % | 37 % | 9 % | 296 Mo | 67 / 33 | 355 | 10 (9) | 0 |
| Endurance | 94 % / 100 % | 82 % | 11 % | 475 Mo | 94 / 63 | 395 | 11 (8) | 0 |

Espace disque : environ 500 Mo de vocaux convertis pour l'endurance (≈ 2 250 fichiers, moyenne ≈ 220 Ko ; espace libre passé de 113,9 à 113,4 Go), supprimés après chaque run.

### Messages perdus, dupliqués, corrompus

| Scénario | Confirmés (201) | En base | Perdus | En trop* | Doublons | Corrompus | Relus par le destinataire | Vocaux provisoires** |
|---|---|---|---|---|---|---|---|---|
| Montée en charge | 1 247 | 1 251 | 0 | 4 | 0 | 0 | 124 / 124 | 349 |
| Pic, connexions étalées | 196 | 196 | 0 | 0 | 0 | 0 | 14 / 14 | 4 |
| Endurance | 1 914 | 1 919 | 0 | 5 | 0 | 0 | 189 / 189 | 332 |
| Tous les autres runs | 1 567 | 1 567 | 0 | 0 | 0 | 0 | 176 / 176 | 26 (5/s) |

\* **En trop** : la demande a été validée côté serveur, mais la connexion a été coupée avant la réponse (statut 0
côté client). Le client affiche un échec. S'il réessaie avec le même `clientId` (outbox, research R10), l'API répond
200 avec la demande existante : pas de doublon.
\** **Vocaux provisoires** : le vocal a été téléversé, mais la création de la demande a échoué (500). Ce n'est pas une
perte de données confirmée (le client a reçu l'erreur), et la tâche `orphan-files.job.ts` les supprime après 24 h.
Point à vérifier : R10 prévoit de garder l'envoi dans l'outbox sur **échec réseau** ; il faut confirmer que c'est
aussi le cas sur une **erreur 500**, sinon l'utilisateur doit réenregistrer.

## 3. Goulots d'étranglement (avec preuves)

### G1. Conversion ffmpeg sans limite de parallélisme : CPU saturé (cause première)

- Chaque vocal lance 3 processus (`ffprobe`, `ffmpeg`, `ffprobe`) dans `backend/src/files/voice-processing.ts`, sans
  file ni plafond : jusqu'à **94 ffmpeg et 63 ffprobe simultanés** sur 4 cœurs (endurance).
- CPU machine à **94 % en moyenne** pendant la montée en charge et l'endurance ; le processus node lui-même ne dépasse
  pas 50–82 %, PostgreSQL 11 % : le CPU part dans les conversions.
- Débit plafonné à **≈ 3 vocaux/s** quelle que soit la charge (2,72 en montée en charge, 3,04 en endurance,
  2,98 à 3/s, 3,07 à 5/s) ; à 3/s, la p95 passe déjà à 8,7 s alors qu'aucune erreur n'apparaît.
- Seul, un upload de 60 s prend environ 1,05 s ; sous charge, l'upload passe à **p50 28–43 s**.

### G2. Pool Prisma (9 connexions) et transactions interactives : erreurs 500 (conséquence)

- Journal de l'API pendant les runs : **723 erreurs**, dont **443** `Unable to start a transaction in the given time`
  (attente maximale de 2 s pour obtenir une connexion du pool) et **275** `Transaction already closed … timeout 5000 ms`
  (transaction expirée ; durée médiane 5,6 s, maximale **13,9 s**). Les 5 autres sont des variantes du même problème
  (transaction introuvable, `rolePermission.findMany` de la garde de session faute de connexion).
- Relevé PostgreSQL : les 9 connexions du pool sont **« idle in transaction »**, sans aucune attente de verrou, et la
  requête active la plus longue dure moins de 4 s. La base n'est pas lente : les transactions attendent le processus
  Node, privé de CPU par les ffmpeg, entre deux requêtes (création de la demande, événement, notifications).
- Effet : `POST /api/requests` échoue en 500 alors que le vocal est déjà stocké, d'où les vocaux provisoires.

### G3. Rafale de connexions depuis une même adresse IP : 429

- Pic, connexions simultanées : **100 connexions sur 200 refusées** (429 `RATE_LIMITED`) ; même effet au démarrage de
  l'endurance (167 refus, puis réussite au nouvel essai).
- Cause : `LoginAttemptLimiter` (`backend/src/auth/login-attempt-limiter.ts`) réserve une place par IP **avant**
  argon2 et en autorise 100 au plus, libérées seulement à la réussite. argon2 (64 Mo, 3 passes) tourne sur les
  4 threads de libuv, donc les vérifications s'enchaînent lentement : connexion p95 **9,2 s** pour 200 connexions
  simultanées.
- En production, toute une école derrière le même NAT a la même IP. Plus de 100 connexions dans la même minute
  donneraient des refus temporaires. C'est peu probable en pratique, les sessions durant 60 min d'inactivité.

### G4. Connexions TCP réinitialisées sous saturation (cause non établie)

- 255 uploads (montée en charge) et 140 (endurance) en échec avec le statut 0 (`connection reset by peer`), le plus
  souvent en moins de 10 s, uniquement quand la machine est saturée.
- Une hypothèse de course sur le keep-alive (`keepAliveTimeout` de Node = 5 s) a été **réfutée** : 0 échec sur
  368 envois à faible charge avec une pause calée sur 5 s. Le `headersTimeout` de 60 s ne correspond pas non plus aux
  durées observées. À réexaminer une fois G1 corrigé : ces coupures disparaîtront probablement avec la saturation.

### Observation annexe (antérieure au test)

`%TEMP%\ljj-uploads` contenait déjà 3 fichiers de 11 Ko datés du 27/11 et du 02/12, jamais supprimés. Le test n'en a
pas ajouté. Un chemin d'erreur laisse sans doute le fichier temporaire de Multer en place (par exemple, une validation
du DTO qui échoue après l'écriture du fichier). Impact faible, à corriger à l'occasion.

## 4. Recommandations priorisées

1. **P1 : borner les conversions ffmpeg** (corrige G1, et G2 par ricochet). Un sémaphore dans `processVoice`, par
   exemple au nombre de cœurs moins un, avec une file bornée. Au-delà, répondre 503 avec `Retry-After`, que le client
   traite comme un échec réseau (outbox). Ajouter `-threads 1` à ffmpeg. Le débit ne changera guère (≈ 3/s, limité
   par le CPU), mais la latence devient prévisible et la base n'est plus affamée : plus d'erreur 500.
2. **P1 : relancer ce test après P1** (`bash load-tests/run.sh endurance`), pour vérifier que les erreurs
   disparaissent et que les 503 restent sous contrôle.
3. **P2 : alléger la conversion.** Un MP4/AAC venant de Safari peut être remuxé (`-c:a copy`) plutôt que réencodé.
   Pour aller plus loin : convertir en tâche de fond, l'upload répondant après les contrôles rapides (signature,
   durée) ; c'est un changement plus profond, l'interface devant gérer un vocal « en cours de traitement ».
4. **P2 : régler Prisma explicitement** : `connection_limit` (par exemple 20, PostgreSQL en accepte 100) et
   `pool_timeout` dans `DATABASE_URL`, et des options `maxWait` / `timeout` adaptées sur la transaction de création.
   Sans P1, cela ne fait que déplacer le problème : à faire après.
5. **P2 : vérifier l'outbox sur erreur 500** (voir « vocaux provisoires ») : un échec serveur ne doit pas obliger à
   réenregistrer.
6. **P3 : rafales de connexions (G3)** : séparer le plafond de tentatives *en cours* (plus large) du plafond d'*échecs*
   par IP. Une fois P1 en place, envisager `UV_THREADPOOL_SIZE` (mémoire : 64 Mo par vérification argon2 simultanée).
7. **Non recommandé pour cette charge** : stockage objet et mise à l'échelle horizontale. Le stockage disque n'est pas
   le goulot (aucune attente d'E/S notable, ≈ 500 Mo pour 10 min de saturation), et plusieurs instances de l'API obligeraient à
   déplacer les limiteurs en mémoire (connexions, envois, assistance) dans un magasin partagé. Pour plus de capacité,
   la voie simple est davantage de cœurs (le débit suit le CPU) ou un service de conversion séparé.
8. **Limitation de débit** : la limite actuelle (30 envois/min/utilisateur) n'a jamais été atteinte et reste
   adaptée. Ce qui manque est un plafond **global** de conversions (point 1).

## 5. Relancer les tests

Prérequis, depuis la racine du dépôt :

```bash
npm run -w backend db:dev                         # base locale :5433 (laisser tourner)
npm run -w backend build
(cd backend && PORT=3002 node dist/main.js)       # API compilée (le shell définit PORT=3000 : le forcer)
```

k6 : binaire officiel v2.4.0 dans `%LOCALAPPDATA%\k6\k6.exe` (téléchargé depuis les releases GitHub de grafana/k6,
somme SHA-256 vérifiée ; `winget` bloque sur l'élévation UAC). Autre emplacement : variable `K6`.

```bash
npx tsx load-tests/backup-db.ts                   # filet : copie de la base dans app_backup_AAAAMMJJ_HHMM
bash load-tests/gen-audio.sh                      # vocaux synthétiques dans load-tests/audio/
npx tsx load-tests/seed.ts 200                    # 200 comptes + destinataire + catégorie ; identifiants dans .secrets/

API_PID=<pid de node sur :3002> bash load-tests/run.sh smoke1
API_PID=<pid> bash load-tests/run.sh smoke5
API_PID=<pid> bash load-tests/run.sh ramp
API_PID=<pid> bash load-tests/run.sh spike                              # connexions étalées
API_PID=<pid> K6_ARGS="-e SPIKE_STAGGER=0" bash load-tests/run.sh spike  # connexions simultanées
API_PID=<pid> bash load-tests/run.sh endurance
API_PID=<pid> K6_ARGS="-e RATE=5 -e TIMEUNIT=2s" bash load-tests/run.sh capacity capacity-2.5ps
API_PID=<pid> bash load-tests/run.sh breakpoint   # 200 → 500 VU (créer d'abord 500 comptes : seed.ts 500)

npx tsx load-tests/summarize.ts <RUN_ID> ...      # tableaux Markdown
npx tsx load-tests/cleanup.ts --keep-users        # entre deux runs : supprime les données, garde les comptes
```

PID de l'API : `(Get-NetTCPConnection -State Listen -LocalPort 3002).OwningProcess` (PowerShell).
Résultats par run dans `load-tests/results/` : `<run>.json` (résumé k6 complet), `-k6.log`, `-sys.csv` (CPU,
mémoire, ffmpeg, disque, toutes les 2 s), `-db.csv` (connexions PostgreSQL), `-verify.json` (intégrité).
Le script refuse toute cible autre que `localhost` ou un hôte contenant « staging » (sinon `ALLOW_TARGET`), et les
scripts de base refusent toute base autre que `localhost:5433` et `NODE_ENV=production`.

Le test limite (`breakpoint`, 300 à 500 VU) n'a pas été lancé : le seuil casse déjà à 200 VU et vers 3 vocaux/s.
Monter plus haut n'aurait produit que davantage d'erreurs du même type. Les runs « capacité » mesurent le point de
rupture plus finement.

## 6. Nettoyage

`npx tsx load-tests/cleanup.ts [--dry-run] [--keep-users]` supprime, sur la base locale seulement : les demandes de la
catégorie de test et des comptes `loadtest-*`, leurs messages, notifications, historique (`RequestEvent`), vocaux (base
et disque), sessions, lignes d'audit (acteur, cible ou identifiant tenté), puis la catégorie et les comptes.
`RequestEvent` et `AuditLog` sont en ajout seul : leurs triggers sont désactivés **dans la transaction** de nettoyage
seulement, et réactivés avant la validation (le script vérifie et affiche leur état). Validé à chaque run de cette
campagne.

Restent après nettoyage : 4 lignes d'audit anonymes (3 refus 401 « session absente » et 1 blocage de connexion par IP,
sans identifiant exploitable), produites pendant la mise au point du script ; le journal étant en ajout seul par
principe, elles sont laissées. La copie de sécurité `app_backup_20261203_0153` reste sur le serveur local : à
supprimer quand elle n'est plus utile.

## 7. Après correctif : conversions limitées (branche `vocaux-limite-conversions`)

Correctif P1 appliqué : `ConversionLimiter` (`backend/src/files/conversion-limiter.ts`) dans
`FilesService.prepareVoice`, partagé par l'envoi de vocaux et la transcription. Par défaut, 3 conversions
simultanées sur cette machine (cœurs − 1), 60 en attente (20 par place), attente maximale de 20 s ; au-delà,
`503 VOICE_BUSY` avec `Retry-After: 10`, que le navigateur range dans sa boîte d'envoi. ffmpeg tourne avec
`-threads 1`. Mêmes machine, base, scripts et comptes que les sections 1 à 6.

**Critère de réussite, fixé avant la mesure.** Sur 4 cœurs, le débit reste limité par le CPU : 200 envois à la même
seconde ne peuvent pas tous passer en 3 s. Le correctif est réussi s'il n'y a plus aucune erreur 500, si la latence
des envois acceptés est bornée, si les transactions ne s'accumulent plus dans la base et si l'excédent repart en 503.

| Mesure | Avant (sections 2 et 3) | Après correctif |
|---|---|---|
| Erreurs 500 sur `POST /api/requests` | 353 (montée en charge), 332 (endurance) | **0** (pic et endurance) |
| Excédent | 500, coupures TCP, vocaux provisoires orphelins | **503 VOICE_BUSY** immédiat (94 %), aucun vocal orphelin |
| ffmpeg / ffprobe simultanés max | 94 / 63 | **3 / 3** |
| Création de la demande p95 (endurance) | 20,4 s | **86 ms** |
| Connexions PostgreSQL actives max (endurance) | 8 (pool de 9 épuisé, « idle in transaction ») | **1** |
| Plus longue requête active (endurance) | 3,9 s | **0,13 s** |
| Coupures TCP (statut 0) sur l'upload (endurance) | 140 | **4** |
| Pic : envois acceptés, p50 / p95 | 196 sur 200 en 45,7 s / 46,2 s | 63 sur 200 en **7,0 s / 11,4 s** (137 en 503) |
| Endurance : envois acceptés, p50 / p95 | 46,1 s / 61,5 s | **20,2 s / 22,0 s** (bornés par l'attente maximale) |
| Débit (endurance) | 3,04 vocaux/s | 2,58 vocaux/s |
| Perdus / doublons / corrompus | 0 / 0 / 0 | **0 / 0 / 0** (1 632 envois contrôlés ; 155 relus par le destinataire) |

Fumée à 5 utilisateurs après correctif : 15/15, p95 2,0 s (PASS).

**Verdict après correctif : critère atteint.** Les seuils du test (< 1 % d'erreurs, p95 < 3 s) restent hors de portée
pour 200 envois simultanés sur 4 cœurs ; c'est une limite de capacité, pas de robustesse. Le serveur ne s'effondre
plus : il traite ce qu'il peut, vite, et refuse proprement le reste.

**Ce qu'on observe encore, et les réglages possibles**

- En surcharge soutenue (endurance : environ 15 vocaux/s demandés pour 2,6 traités), la file reste pleine : les
  envois acceptés attendent presque 20 s. 3 % des refus arrivent après ces 20 s d'attente (115 sur 3 837 journalisés).
  Une file plus courte (`VOICE_CONVERSION_QUEUE`, par exemple 40) réduirait l'attente au prix de plus de refus
  immédiats.
- Le débit baisse un peu (2,58 contre 3,04 vocaux/s) : un envoi refusé a quand même été reçu en entier (Multer l'écrit
  sur disque avant le contrôle). Suivi possible : refuser avant la lecture du corps quand la file est pleine.
- Les rafales de connexions (G3, 158 refus 429 au démarrage de l'endurance) sont inchangées : hors du périmètre de ce
  correctif.
- Débit brut : pour aller au-delà, il faut plus de cœurs ou alléger la conversion (recommandation 3).

Runs : `load-tests/results/smoke5-v2*`, `spike-v2*`, `endurance-v2*`. Pour l'intégrité, `verify.ts` a été relancé
avec `FILES_DIR` pointant sur le dossier de fichiers du worktree (l'API du worktree y écrit ses vocaux).
