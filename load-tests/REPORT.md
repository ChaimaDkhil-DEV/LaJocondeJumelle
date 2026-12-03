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
- **Section 8 (comparaison de référence)** : campagne rejouée à l'identique sur `master` `dcbe5a3` (« avant ») et
  sur `4c18680` (« après »), avec les mêmes scripts, audio, comptes et machine, et des nouvelles tentatives du client.
  Les chiffres avant/après à retenir sont ceux-là.
- **Section 9 (après durcissement)** : branche après `ba45ee4`, `9df0147` et `1f81c0c` (annulation, plafond de
  transcription, nouveaux défauts de file). Trois configurations de file comparées sur le même build.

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

## 8. Résultats après correctif : campagne rejouée, `dcbe5a3` contre `4c18680`

Les sections 1 à 7 ne permettent pas une comparaison stricte : le code « avant » n'était pas `master`, et la
section 7 a été mesurée sans nouvelles tentatives, avec une file de 60 places. Cette section rejoue **la même
campagne, avec les mêmes scripts, fichiers audio, 200 comptes et la même machine**, sur deux versions compilées
de l'API :

- **avant** : `master` `dcbe5a3`, extrait par `git archive`, sans limite des conversions ;
- **après** : `4c18680`, avec les réglages par défaut : 3 conversions simultanées, 45 places de file, attente de 20 s.

Chaque API est lancée avec un `FILES_DIR` absolu, que `verify.ts` et `cleanup.ts` relisent : le faux « 63 corrompus »
de la section 7 ne peut plus se produire. La base est nettoyée entre deux runs. Les campagnes ont été lancées par
`campaign.sh`, puis la tâche 3 par `checks/run-checks.sh`.

### 8.1 Méthode

**Nouvelles tentatives du client (`RETRY=1`, appliqué aux deux versions).** Le navigateur ne renvoie rien de
lui-même. Après un échec passager (statut 0 ou ≥ 500), la demande reste dans la boîte d'envoi jusqu'à ce que
l'utilisateur clique « Réessayer » (`frontend/src/features/outbox/useOutbox.ts`). Le modèle k6 reproduit ce
comportement :

- le vocal est téléversé de nouveau, et la demande recréée avec le **même `clientId`** ;
- l'attente avant chaque nouvelle tentative vaut au moins `Retry-After` (5 s sans en-tête), plus un délai humain
  tiré au hasard entre 0 et 20 s ;
- au plus **3 nouvelles tentatives**, après quoi le message est compté « abandonné ». La vraie boîte d'envoi
  n'abandonne jamais : le taux de délivrance mesuré dépend donc de ce plafond, choisi arbitrairement ;
- un utilisateur virtuel qui réessaie ne commence pas de nouveau message.

**Vocal délivré.** Un vocal compte comme délivré si sa demande est en base, si le fichier est intact sur le
disque (taille, MP4 valide, durée), et si le destinataire le relit par l'API : demande, puis téléchargement du
vocal. Cette relecture porte sur 100 % des demandes, après chaque run.

**Débit.** Il est calculé sur la fenêtre d'injection : 440 s pour la montée en charge, 600 s pour l'endurance,
120 s pour les débits fixes. La durée totale du run, qui inclut la vidange et un délai de grâce de 240 s laissé
aux nouvelles tentatives, n'est pas utilisée.

**Ce qui n'est pas observable directement.**

- *Attente en file* : estimée par différence. On retire de la latence d'un upload accepté celle du même fichier
  sans charge (run `baseline` à 0,5 vocal/s), en moyenne pondérée sur les fichiers.
- *Requêtes en attente d'une connexion du pool Prisma* : invisibles depuis PostgreSQL. L'indicateur retenu est le
  nombre d'erreurs `Unable to start a transaction` (attente expirée) et `Transaction already closed` (transaction
  expirée) dans le journal de l'API.
- *Conversions simultanées* : relevé toutes les 2 s, qui peut manquer des pics brefs. Une place de conversion
  exécute successivement ffprobe, ffmpeg, puis ffprobe ; le bon contrôle est donc la somme ffmpeg + ffprobe d'un
  même relevé.

### 8.2 Tableau avant/après par scénario

| Scénario | Version | 2xx | 503 | 500 | Coupures | Délivrés | Abandonnés | Acceptés p50 / p95 / p99 | Délivrance p95 | Attente en file p50 / p95 (est.) | Vocaux/s | CPU moy. / max | Conversions max (ffmpeg + ffprobe) | Pool : attente / tx expirée |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Fumée 1 | avant | 100 % | 0 | 0 | 0 | 3/3 | 0 | 0,54 / 1,02 / 1,06 s | 1,0 s | — | — | 10 / 17 % | 0 | 0 / 0 |
| | après | 100 % | 0 | 0 | 0 | 3/3 | 0 | 0,39 / 0,43 / 0,44 s | 0,4 s | — | — | 11 / 40 % | 0 | 0 / 0 |
| Fumée 5 | avant | 100 % | 0 | 0 | 0 | 15/15 | 0 | 1,20 / 1,47 / 1,55 s | 1,5 s | — | — | 32 / 100 % | 3 | 0 / 0 |
| | après | 100 % | 0 | 0 | 0 | 15/15 | 0 | 0,70 / 1,73 / 1,87 s | 1,7 s | — | — | 14 / 68 % | 3 | 0 / 0 |
| Montée 0 → 200 | avant | 67,9 % | 0 | **22,4 %** | **9,7 %** | **99,6 %** (1 263/1 268) | 6 | 39,0 / 51,9 / 59,4 s | 122 s | 24,6 / 34,7 s | 2,87 | 92 / 100 % | **71** | **247 / 172** |
| | après | 34,6 % | **65,3 %** | **0** | 0,1 % | 79,7 % (**1 509**/1 893) | **358** (+27 coupés) | **14,6 / 17,1 / 18,6 s** | **75 s** | 13,9 / 16,3 s | **3,43** | 93 / 100 % | **3** | **0 / 0** |
| Pic 200 | avant | 100 % | 0 | 0 | 0 | 100 % (200) | 0 | 45,6 / 46,4 / 46,5 s | 46,5 s | 36,2 / 36,8 s | 200 en 46,6 s | 26 / 100 % | **89** | 0 / 0 |
| | après | 51,2 % | 48,8 % | 0 | 0 | 100 % (200) | 0 | **7,4 / 15,6 / 16,1 s** | 53,0 s | 7,3 / 14,7 s | 200 en 57,3 s | 40 / 100 % | **3** | 0 / 0 |
| Endurance 10 min | avant | 91,9 % | 0 | **6,4 %** | 1,7 % | **100 %** (2 151/2 151) | 0 | 45,9 / 62,0 / 69,9 s | 70 s | 35,4 / 50,3 s | 3,58 | 91 / 100 % | **142** | **96 / 58** |
| | après | 35,8 % | **64,2 %** | **0** | 0,0 % | 83,4 % (2 103/2 522) | **419** | **14,2 / 16,7 / 17,6 s** | 78 s | 13,6 / 16,0 s | 3,50 | 92 / 100 % | **3** | **0 / 0** |
| Débit fixe 2,5/s | avant | 100 % | 0 | 0 | 0 | 100 % (301) | 0 | 0,71 / 1,78 / 2,02 s | 1,8 s | 0,2 / 0,6 s | 2,51 | 54 / 100 % | 4 | 0 / 0 |
| | après | 100 % | 0 | 0 | 0 | 100 % (301) | 0 | 0,67 / 1,78 / 2,29 s | 1,8 s | 0,2 / 0,8 s | 2,51 | 56 / 100 % | 3 | 0 / 0 |
| Débit fixe 3/s (3 runs) | avant | 100 % | 0 | 0 | 0 | 100 % | 0 | p95 : 3,06 ; 2,53 ; 6,66 s (méd. **3,06 s**) | — | — | ≈ 3,0 | 75 / 100 % | 11 | 0 / 0 |
| | après | 100 % | 0 | 0 | 0 | 100 % | 0 | p95 : 11,9 ; 3,58 ; 4,97 s (méd. **4,97 s**) | — | — | ≈ 3,0 | 90 / 100 % | 3 | 0 / 0 |
| Surcharge 5/s (boucle ouverte, 600 offerts) | avant | 77,8 % | 0 | **17,9 %** | 4,3 % | 473 lancés, 473 délivrés ; **127 jamais lancés** | 0 | 48,3 / 74,1 / 83,7 s | 135 s | 37,9 / 57,6 s | 3,94 | 88 / 100 % | **85** | **84 / 24** |
| | après | 45,9 % | 53,9 % | **0** | 0,2 % | **540**/601 (89,9 %) | 61 | **13,2 / 18,6 / 20,8 s** | **70 s** | 12,6 / 17,4 s | **4,50** | 89 / 100 % | **3** | **0 / 0** |

Aucun 429 sur les envois ; les 429 à la connexion sont traités en 8.6. Aucun vocal perdu, en double ou corrompu,
dans aucun run des deux versions. Cela représente 16 471 messages relus intégralement par le destinataire, sur
31 runs.

**Lecture.**

- **Robustesse : le correctif tient sa promesse.**
  - Plus aucune erreur 500, contre 22 % pendant la montée en charge.
  - Presque plus de coupures réseau.
  - Plus de manque de connexions dans le pool : 0 au lieu de 154 à 419 erreurs selon le run.
  - 3 conversions au plus, au lieu de 142 processus.
  - La latence des envois acceptés est bornée : p95 de 17 s au lieu de 52 à 74 s.
- **Débit : inchangé ou meilleur.** À charge offerte égale (5/s), le correctif délivre **540 vocaux contre 473**,
  avec un délai de délivrance p95 de 70 s au lieu de 135 s. En endurance, le débit est identique aux erreurs près
  (3,50 contre 3,58 vocaux/s).
- **Délivrance sous surcharge soutenue : le prix à payer.** Avec 45 places et 20 s d'attente, le serveur refuse
  vite. Les utilisateurs virtuels épuisent alors leurs 3 nouvelles tentatives : 419 messages abandonnés en
  endurance (83,4 % délivrés), 358 pendant la montée en charge. L'ancienne version acceptait tout, lentement :
  46 s en médiane, avec des 500 rattrapés par les nouvelles tentatives. Dans l'application réelle, ces messages
  restent dans la boîte d'envoi et partent si l'utilisateur clique de nouveau.
- **Point de bascule à 3/s.** Le bruit d'un run à l'autre (p95 de 2,5 à 12 s pour une même version) est du même
  ordre que l'écart entre les versions, donc aucune régression n'est établie. La variante à 4 conversions
  simultanées, réglée par l'environnement, ne fait pas mieux (p95 5,65 et 5,75 s). « Cœurs − 1 » n'est donc pas en
  cause. Le suspect restant est `-threads 1`, qu'on ne peut tester qu'en modifiant le code (voir 8.6).

### 8.3 Verdict

**FAIL pour 200 utilisateurs simultanés, sur les deux versions.** Le seuil p95 < 3 s est hors de portée sur
4 cœurs, quelle que soit la stratégie : le CPU reste à environ 92 % pendant la montée en charge et l'endurance.

**Capacité mesurée sous 3 s : environ 2,5 vocaux/s pour les deux versions**, soit environ 150 par minute. À 3/s,
la p95 dépasse 3 s dans 1 run sur 3 avant correctif et dans 3 runs sur 3 après, avec la réserve de bruit ci-dessus.

Le correctif rend le serveur **robuste** : plus d'erreur serveur, plus d'effondrement de la base, latence bornée.
Il ne le rend pas plus **puissant**.

### 8.4 Vérifications ciblées (tâche 3)

Chaque vérification tourne sur une API dédiée (port 3003), avec des réglages qui la rendent déterministe. Les
critères ont été fixés dans chaque script avant l'exécution. Sorties : `results/check-*.out`.

| # | Vérification | Résultat | Preuve |
|---|---|---|---|
| 3.1 | Un vocal en file ne détient pas de connexion du pool | **PASS** | 1 conversion à la fois et 29 vocaux en file (60 s chacun). Pendant ce temps : 20 lectures simultanées, p95 de 49 ms, aucun échec ; 5 connexions en 0,50 s, contre 0,50 s pour le témoin. PostgreSQL : 0 session active, 0 « idle in transaction ». Les 30 vocaux ont été acceptés en 31 s. |
| 3.2 A | Fermeture pendant une conversion lancée : ffmpeg tué, rien de conservé | **FAIL** | ffmpeg continue **2,3 s** après la fermeture, soit la durée entière de la conversion (2,55 s pour la référence). Les fichiers temporaires sont bien supprimés, mais **une ligne `File` et son fichier sont conservés** pour un client parti. Ils resteront orphelins jusqu'à la purge de 24 h. |
| 3.2 B | Fermeture pendant l'attente en file | **PASS** | La place de file est rendue : l'envoi suivant est mis en file puis accepté (201), au lieu d'un 503. Aucune ligne `File` créée, aucun fichier temporaire restant. |
| 3.3 | Gigue du `Retry-After` côté navigateur | **Sans objet aujourd'hui** | Le navigateur ne renvoie jamais seul et ne lit pas `Retry-After` : les clients ne reviennent donc pas tous au bout de 10 s. Le vrai manque est inverse, puisque tout renvoi dépend d'un clic. Pour un futur renvoi automatique, sur une rafale de 150 clients : 10 s fixes donnent 316 tentatives dont 166 refusées ; une gigue de 10 à 20 s donne **282 tentatives dont 132 refusées (−20 %)**. Le temps pour tout délivrer est le même, environ 46 s. |
| 3.4 | Les transcriptions retardent-elles les envois ? | **Oui : un plafond séparé est justifié** | Envois à 1,5/s seuls : p95 de **1,1 s**, aucun 503. Avec des transcriptions de 175 s à 0,5/s en parallèle : p95 de **21,3 s** et **7 % de 503** sur les envois. Les transcriptions occupent environ 40 % des places de conversion. Fournisseur `demo` : seule la conversion compte ; l'appel à Whisper ne prend pas de place. |
| 3.5 | Un `VOICE_BUSY` consomme-t-il le quota d'assistance ? | **Oui (état actuel)** | Quota de 2. Deux transcriptions refusées en 503 `VOICE_BUSY` (`Retry-After: 10`), puis la troisième, une fois la place libre : **429 `ASSIST_RATE_LIMITED`**. Dans le code, `consume()` est appelé avant `prepareVoice()`, sans remboursement. La correction est prévue à la fusion avec `assist-file-attente`. |

### 8.5 Taille de la file (tâche 4)

La consigne parlait de « 15 places » et de « 45 places ». Le défaut de `4c18680` vaut **15 places par
conversion, soit 45 places au total** avec 3 conversions. Ont été comparés : une file de 15 places au total
(`VOICE_CONVERSION_QUEUE=15`), le défaut de 45 places, et une configuration exploratoire de 150 places avec 60 s
d'attente. Les 60 places de la section 7 ont été mesurées sans nouvelles tentatives : elles ne sont pas
comparables.

| | File 15, 20 s | **File 45, 20 s (défaut)** | File 150, 60 s (exploratoire) | dcbe5a3 (sans limite) |
|---|---|---|---|---|
| Pic : délivrés | 99,5 % (1 abandonné) | 100 % | 100 % | 100 % |
| Pic : 503 sur les tentatives | 59,6 % | 48,8 % | 19,0 % | 0 |
| Pic : acceptés p95 | 6,2 s | 15,6 s | 34,2 s | 46,4 s |
| Pic : tout délivré en | 76 s | 57 s | 64 s | 47 s |
| Endurance : délivrés | 71,6 % (702 abandonnés) | 83,4 % (419 abandonnés) | **99,8 %** (3 abandonnés) | 100 % |
| Endurance : 503 sur les tentatives | 73,7 % | 64,2 % | 23,6 % | 0 (mais 6,4 % de 500) |
| Endurance : acceptés p95 | 8,4 s | 16,7 s | 54,8 s | 62,0 s |
| Endurance : vocaux/s | 2,96 | 3,50 | 3,19 | 3,58 |
| Erreurs 500 / manque de connexions au pool | 0 / 0 | 0 / 0 | 0 / 0 | 150 / 154 |

**45 vaut mieux que 15** : il délivre plus, avec un meilleur débit, au prix d'une latence de 17 s au lieu de 8 s.

**45 places avec 20 s d'attente n'est pas pour autant le meilleur choix** si l'objectif est que les vocaux
arrivent. Les messages vers l'école ne sont pas du temps réel, et la boîte d'envoi n'a pas de renvoi automatique.
Avec 150 places et 60 s d'attente :

- presque tous les vocaux arrivent (99,8 % en endurance) ;
- on garde tous les acquis du correctif : 0 erreur 500, 3 conversions, base saine ;
- les envois acceptés restent plus rapides qu'avant (p95 de 55 s contre 62 s).

Recommandation : passer les défauts à une **attente de 60 s** et à une **file d'environ 50 places par
conversion**, dimensionnée pour se vider dans le délai : 3 conversions à environ 3 vocaux/s donnent 150 places.
C'est un changement de code : à décider (voir 8.6).

### 8.6 Problèmes restants, par priorité

1. **Conversion poursuivie après le départ du client (3.2 A), P1.** Une ligne `File` et un fichier sont créés pour
   un client parti. Proposition, non appliquée :
   - passer le signal de fermeture à `execFile` (option `signal`) pour tuer ffmpeg et ffprobe ;
   - vérifier le signal avant `storage.store()`.

   Il faudra un test d'intégration qui ferme la connexion pendant la conversion.
2. **Défauts de la file (8.5), P1.** Passer à 60 s et environ 50 places par conversion. Il suffit de modifier
   `DEFAULT_VOICE_WAIT_MS` et `VOICE_QUEUE_PER_SLOT` dans `config.ts`, et le test de config.
3. **Plafond séparé ou priorité pour les transcriptions (3.4), P2.** Par exemple, au plus 1 des 3 places pour les
   transcriptions. L'envoi d'un vocal porte la donnée de l'utilisateur, la transcription n'est qu'une aide.
4. **Refus d'un envoi avant sa réception quand la file est pleine, P2.** Pendant l'endurance, environ **612 Mo**
   de vocaux ont été reçus pour être refusés en 503 (444 Mo pendant la montée en charge). Le corps de la requête
   est entièrement écrit sur le disque par Multer avant le contrôle. Une garde placée avant Multer pourrait
   répondre 503 dès que la file est pleine.
5. **Fichiers temporaires laissés sur le disque, P2.** Confirmé : 2 nouveaux fichiers de 11 429 octets (le fixture
   `sample.webm`) sont apparus dans `%TEMP%\ljj-uploads` aux heures exactes de mes deux lancements des tests
   d'intégration (09:21 et 09:44). Il s'agit du cas `kind=VIDEO` de `files-voice.spec.ts`, refusé par la
   validation du DTO après l'écriture du fichier par Multer. La campagne de charge n'en a laissé **aucun**.
6. **429 à partir de 100 connexions simultanées par IP, P3.** Comportement inchangé : 139 à 147 refus au
   démarrage de chaque endurance, puis réussite au nouvel essai. À traiter si plus de 100 personnes d'une école
   (même NAT) se connectent dans la même minute.
7. **Coupures réseau inexpliquées, P3.** Elles **ont presque disparu** : 1 à 3 par run contre 26 à 180 avant. Le
   CPU reste pourtant saturé, à environ 92 % pendant la montée en charge et l'endurance ; ce qui a disparu, c'est
   la sur-souscription (142 processus au lieu de 3). La cause des quelques coupures restantes n'est pas établie.
8. **`-threads 1` au point de bascule, P3, à mesurer.** Une comparaison A/B nécessite une modification du code.
   Le gain attendu est faible, et le bruit de mesure à 3/s est élevé : il faudra au moins 3 runs par variante.
9. **Instrumentation, P3.** Exposer le temps d'attente en file (`waitedMs`) et l'état de la file dans les journaux
   ou une route de diagnostic, plus les métriques du pool Prisma. Les deux ne sont aujourd'hui qu'estimés.

### 8.7 Limites de la mesure

- **k6 tourne sur la même machine** que l'API, PostgreSQL et ffmpeg : 4 cœurs partagés, avec 4 à 8 % de CPU pour
  k6. Les résultats sont donc pessimistes. Une seule machine était disponible, k6 n'a pas pu tourner ailleurs.
- **Windows 11 au lieu d'Ubuntu en Docker** : le lancement de processus est plus coûteux sous Windows.
- **Bruit d'un run à l'autre au point de bascule** : la p95 à 3/s varie de 2,5 à 12 s pour une même version. Les
  écarts de moins d'un facteur 2 dans cette zone ne sont pas significatifs avec 3 runs.
- **Modèle de nouvelles tentatives** : le taux de délivrance dépend du plafond de 3 nouvelles tentatives. La vraie
  boîte d'envoi n'abandonne jamais, et un utilisateur peut cliquer plus tard. Les scénarios en boucle fermée
  (montée en charge, endurance) n'offrent pas la même charge aux deux versions : un refus rapide libère plus tôt
  l'utilisateur virtuel. Seul le run à 5/s en boucle ouverte compare à charge égale.
- **Estimations** : l'attente en file et l'attente d'une connexion au pool sont estimées (voir 8.1). Le relevé
  des processus, toutes les 2 s, peut manquer des pics brefs.

### 8.8 Nettoyage et relance

- La base a été copiée avant la campagne (`app_backup_20261203_1035`). Après le nettoyage complet, ses tables
  sont **identiques au relevé initial** (`db-counts.ts --compare`) : 63 utilisateurs, 12 catégories,
  150 demandes, 45 messages, 19 fichiers, 1 071 notifications, 1 118 événements, 1 060 lignes d'audit,
  58 sessions.
- Les 4 lignes d'audit anonymes produites pendant la campagne (blocage des rafales de connexion, IP locale) ont
  été supprimées. Elles ont été identifiées par leur id, et le trigger d'ajout seul a été réactivé dans la même
  transaction.
- Dossiers de vocaux de test supprimés ; API et base arrêtées.

Relancer :

```bash
bash load-tests/campaign.sh <label> <dossier backend compilé> <FILES_DIR absolu> [scénarios]
bash load-tests/checks/run-checks.sh <dossier backend compilé> <FILES_DIR absolu> [pool annulation quota transcription gigue]
BASELINE=<label>-baseline npx tsx load-tests/summarize.ts --compare <runs...>
```

## 9. Résultats après durcissement

Code mesuré : la branche après les trois changements validés.

- **`ba45ee4`** : annulation quand le client part.
- **`9df0147`** : plafond séparé pour la transcription.
- **`1f81c0c`** : file de 50 places par conversion et 60 s d'attente par défaut.

Les trois configurations tournent sur **le même build**. Elles ne diffèrent que par l'environnement, dont chaque
valeur est fixée explicitement : 3 conversions simultanées dans tous les cas.

- **A, ancien défaut de file sur le code durci** : 45 places, 20 s, sans plafond de transcription
  (`VOICE_TRANSCRIPTION_CONCURRENCY=3`).
- **B** : 150 places, 60 s, sans plafond de transcription.
- **C, nouveau défaut** : 150 places, 60 s, transcriptions plafonnées à 1 place, file de transcription de 10.

Le reste ne change pas par rapport à la section 8 : scripts, fichiers audio, 200 comptes, machine, nouvelles
tentatives du client (3 au plus, simulées comme un clic sur « Réessayer »), relecture de 100 % des vocaux par le
destinataire et nettoyage entre deux runs.

### 9.1 Tableau comparatif

| Scénario | Config. | 2xx | 503 | 500 | Coupures | 429 connexion | Délivrés | Abandonnés | Acceptés p50 / p95 / p99 | Attente en file p50 / p95 (est.) | Délivrance p95 | Vocaux/s | CPU moy. / max | Conversions max (ffmpeg + ffprobe) | Connexions PG max (actives) | Pool : attente / tx expirée | Perdus / doublons / corrompus |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Pic 200 | A | 51,2 % | 48,8 % | 0 | 0 | 0 | 100 % | 0 | 6,5 / 15,0 / 15,5 s | 5,8 / 13,9 s | 52,1 s | 200 en 59,6 s | 42 / 100 % | 4 | 7 (2) | 0 / 0 | 0 / 0 / 0 |
| | B | 81,0 % | 19,0 % | 0 | 0 | 0 | 100 % | 0 | 17,6 / 27,0 / 29,6 s | 13,9 / 23,4 s | 45,5 s | 200 en 49,9 s | 39 / 100 % | 3 | 8 (1) | 0 / 0 | 0 / 0 / 0 |
| | **C** | 81,0 % | 19,0 % | 0 | 0 | 0 | **100 %** | 0 | 21,8 / 36,0 / 39,1 s | 19,7 / 29,8 s | 59,3 s | 200 en 63,4 s | 46 / 100 % | 3 | 10 (1) | 0 / 0 | 0 / 0 / 0 |
| Endurance 10 min | A | 38,5 % | 61,5 % | 0 | 0 | 132 | **86,3 %** (2 282/2 645) | **363** | 13,0 / 16,5 / 17,7 s | 12,4 / 15,8 s | 75,2 s | 3,80 | 87 / 100 % | 3 | 10 (1) | 0 / 0 | 0 / 0 / 0 |
| | B | 85,8 % | 14,2 % | 0 | 0 | 133 | **100 %** (2 378/2 378) | 0 | 39,5 / 43,5 / 46,8 s | 38,9 / 42,8 s | 65,0 s | 3,96 | 87 / 100 % | 3 | 10 (2) | 0 / 0 | 0 / 0 / 0 |
| | **C** | 77,4 % | 22,5 % | 0 | 0,1 % (2) | 163 | **99,8 %** (1 953/1 957) | 4 | 49,4 / 54,3 / 59,6 s | 48,8 / 53,3 s | 81,3 s | 3,25 | 88 / 100 % | 3 | 10 (1) | 0 / 0 | 0 / 0 / 0 |

Le maximum de ffmpeg seul reste de 3 partout, soit cœurs − 1. Le « 4 » de A sur le pic est un artefact de relevé :
`monitor.ps1` compte ffmpeg puis ffprobe par deux appels successifs, et une place qui passe de l'un à l'autre entre
les deux appels est comptée deux fois.

Sur le pic et l'endurance, **B et C exécutent le même code** : sans transcription, le plafond n'intervient pas.
Leurs écarts, par exemple 3,96 contre 3,25 vocaux/s en endurance, relèvent donc de la variabilité d'un run à
l'autre sous saturation. C'est la même variabilité qu'en section 8.7 ; un état dégradé passager de la machine a
d'ailleurs été observé juste après (voir 9.6).

**Autres scénarios, configuration C :**

- **Fumée** : 3 sur 3 (p95 1,16 s), puis 15 sur 15 (p95 1,80 s).
- **Envois accompagnés de transcriptions** (envois à 1,5/s, transcriptions de 175 s à 0,5/s, harnais de la
  section 8.4, sans nouvelles tentatives) :

| | Ancien défaut, sans plafond (8.4) | B, sans plafond | **C, plafond 1** |
|---|---|---|---|
| Envois : p50 / p95 / p99 | — / 21,3 s / — | 3,7 / 8,1 / 9,1 s | **0,9 / 2,3 / 2,8 s** |
| Envois refusés (503) | 7 % (13/180) | 0 | **0** (181/181) |
| Transcriptions acceptées / refusées 503 | 55 / 5 | 60 / 0 | 38 / **22** |
| Transcriptions p50 / p95 | 20,0 / 24,4 s | 9,1 / 24,5 s | 16,0 / 50,2 s |
| CPU moyen ; conversions simultanées max | — | 96 % ; 3 | 82 % ; 3 |

- **Départs du client en pleine conversion** (3 vocaux/s pendant 1 min, abandon de l'upload au bout de 2 s) :
  180 messages, 116 délivrés et 64 abandonnés par le client, en file ou pendant la conversion. Après un temps de
  calme, `checks/orphans.ts` donne **0 orphelin** : 0 ligne `File` sans fichier, 0 fichier sans ligne, 0 fichier
  temporaire restant, 0 ffmpeg/ffprobe vivant. 3 vocaux provisoires sont cohérents (ligne et fichier présents) : le
  client est parti après le point de décision ; ils sont purgés après 24 h comme tout vocal non rattaché.

### 9.2 Verdict

**FAIL pour 200 utilisateurs simultanés** : la p95 des envois acceptés vaut 36 s sur le pic et 54 s en endurance
avec le nouveau défaut. Ce seuil est hors de portée sur 4 cœurs, comme en section 8.

**Ce qui a changé, c'est la délivrance.** Avec le nouveau défaut, 100 % des vocaux arrivent sur le pic et 99,8 % en
endurance, contre 86,3 % avec l'ancien défaut de file. Il n'y a toujours aucune erreur 500, aucun manque de
connexion au pool, aucun vocal perdu, en double ou corrompu, et jamais plus de 3 conversions.

**Capacité mesurée sous 3 s : environ 2,5 vocaux/s, inchangée.** Mesure A/B alternée à 2,5 vocaux/s, sur la même
machine et dans le même état :

| Run | p50 | p95 | p99 | CPU moy. |
|---|---|---|---|---|
| `4c18680` (1) | 0,62 s | 1,62 s | 2,00 s | 52 % |
| durci (1) | 0,64 s | 1,59 s | 1,91 s | 50 % |
| `4c18680` (2) | 0,69 s | 1,80 s | 2,10 s | 59 % |
| durci (2) | 0,69 s | 1,73 s | 1,95 s | 53 % |

Le durcissement ne coûte rien sous la capacité. Au-delà, 3/s reste au-dessus de 3 s, comme mesuré en section 8.2.

### 9.3 Résultat de chaque changement

| Changement | Résultat | Preuve |
|---|---|---|
| **1. File de 50 places par conversion, 60 s** | **PASS** | Endurance : **99,8 %** délivrés avec le nouveau défaut (C) et 100 % avec B, contre **86,3 %** avec l'ancien (A, 363 abandonnés). Les 503 tombent de 61,5 % à 22,5 % des tentatives. Prix : envois acceptés plus lents (p95 de 54 s au lieu de 16,5 s), toujours sous les 60 s d'attente. Variables documentées dans `docs/deploiement-ecole-local.md`. Aucun délai ≤ 60 s dans le dépôt (9.4). |
| Message affiché pendant l'attente | **À améliorer** (constat, non modifié) | Demande et message du personnel : bouton d'envoi qui tourne, sans texte. Chat des parents : bouton **grisé, sans indicateur ni texte** pendant jusqu'à 60 s. Transcription : « Transcription du message vocal… » (`aria-live`), correct. Risque : avec le changement 2, fermer l'onglet annule l'envoi, et ce n'est pas une erreur que la boîte d'envoi rattrape. Proposition en 9.5. |
| **2. Annulation au départ du client** | **PASS** | 7 tests automatisés : signal transmis et annulation (unitaires) ; départ pendant la conversion, pour l'envoi et pour la transcription ; départ pendant l'attente en file ; course avant le stockage (rien d'enregistré) ; course après le stockage (ligne et fichier) ; échec de la base après stockage (fichier supprimé). Après chaque cas : 0 processus, 0 fichier temporaire, 0 orphelin. Vérification 3.2 A : ffmpeg arrêté **105 ms** après la fermeture, contre 2 333 ms avant, et **0 ligne `File`** au lieu d'une. 3.2 B : PASS. Départs en masse : 0 orphelin. |
| **3. Plafond séparé pour la transcription** | **PASS** | Test automatisé : 10 transcriptions de 185 s en parallèle de 12 envois, au plus 1 transcription convertie à la fois, aucun envoi refusé, p95 des envois < 3 s. Stable sur 3 lancements. Campagne : envois p95 de **2,3 s** et 0 503, contre 8,1 s sans plafond (B) et 21,3 s avec 7 % de 503 sous l'ancien défaut (8.4). Prix : sous cette charge de transcriptions, qui dépasse ce qu'une place peut convertir (environ 0,4 transcription de 175 s par seconde), 22 transcriptions sur 60 sont refusées en 503 et la p95 passe à 50 s. |

Règle retenue pour le changement 3 : **un plafond dur pour la transcription**, et non une réserve pour les envois.
Le portillon des transcriptions (`TRANSCRIPTION_LIMITER`) laisse passer au plus `VOICE_TRANSCRIPTION_CONCURRENCY`
conversions de transcription, puis le limiteur commun s'applique. Les envois gardent donc au moins
`concurrence − plafond` places. La file du portillon est courte (10) parce que l'utilisateur attend le texte ;
l'attente cumulée peut atteindre 2 × 60 s. Avec une seule place de conversion (serveur à 2 cœurs), aucune réserve
n'est possible.

Défaut trouvé et corrigé pendant le développement du changement 2. Sous Windows, ffmpeg arrêté par le signal
garde son fichier de sortie ouvert un instant, et la suppression échouait (`EBUSY`), ce qui laissait un `.m4a`
partiel de 44 octets. La suppression réessaie désormais (`rm` avec `maxRetries`). Les 2 fichiers laissés par les
lancements d'avant la correction ont été supprimés.

### 9.4 Délais qui couperaient une requête avant 60 s

| Élément | Délai | Coupe avant 60 s ? |
|---|---|---|
| Node : `requestTimeout` | 300 s, pour recevoir la requête | Non |
| Node : `headersTimeout` | 60 s, pour recevoir les en-têtes seulement | Non (les en-têtes arrivent tout de suite) |
| Node : `server.timeout`, Express, Nest | Aucun délai de réponse | Non |
| Caddy, production (`deploy/Caddyfile`) et développement (`Caddyfile.dev`) | `reverse_proxy` sans délai | Non |
| Proxy Vite (`frontend/vite.config.ts`) | Aucun `timeout` ni `proxyTimeout` | Non |
| Navigateur : `fetch` (`frontend/src/api/client.ts`) | Aucun signal ni délai | Non |
| Service worker (`frontend/public/sw.js`) | Aucun gestionnaire `fetch` | Non |
| ffmpeg / ffprobe (`TOOL_TIMEOUT_MS`) | 60 s par outil, compté une fois la place obtenue | Non (ne couvre pas l'attente en file) |
| Transcription (`ASSIST_TRANSCRIPTION_TIMEOUT_MS`) | Compté après la conversion | Non |
| **Cloudflare** (profil école, parents via le tunnel), hors du dépôt | Environ **100 s** sans réponse : erreur 524 (documentation Cloudflare ; modifiable seulement en offre Enterprise) | Non, mais marge limitée : 60 s d'attente + conversion + envoi du fichier |

**Aucun délai inférieur ou égal à 60 s n'a été trouvé : rien à changer dans le dépôt.** À surveiller :

- ne pas porter `VOICE_CONVERSION_WAIT_MS` au-delà de 80 s ;
- une transcription peut attendre jusqu'à 2 × 60 s, ce qui dépasse les 100 s de Cloudflare. Le personnel y
  accède par le réseau de l'école, donc sans Cloudflare. S'il devait passer par le tunnel, il faudrait une
  échéance commune pour les deux attentes (9.5).

### 9.5 Points restants, par priorité

Hors périmètre de cette PR, comme convenu.

1. **Remboursement du quota d'assistance, P1, à la fusion avec `assist-file-attente`.** Un `VOICE_BUSY` consomme
   toujours le quota (8.4, 3.5). Il faut rembourser dans `refundOnTechnicalFailure`.
2. **Message pendant une attente longue, P1, nouveau.** Proposition :
   - au bout de 5 s d'envoi, un texte annoncé (`aria-live`) : « Beaucoup de messages arrivent : l'envoi peut
     prendre jusqu'à une minute. Gardez cette page ouverte. » ;
   - un indicateur sur le bouton d'envoi du chat des parents ;
   - éventuellement, mettre le vocal dans la boîte d'envoi *avant* l'envoi, pour qu'un onglet fermé ne le perde pas.
3. **Refus d'un envoi avant sa réception, P2.** Avec le nouveau défaut, les 503 sont 9 fois moins nombreux en
   endurance (568 contre 3 646), donc le volume reçu pour rien baisse d'autant. Ce volume existe encore, et il est
   réentendu à chaque nouvelle tentative.
4. **Fichiers temporaires laissés sur le disque, P2.** Toujours le cas `kind=VIDEO` de `files-voice.spec.ts` :
   chaque lancement des tests d'intégration laisse un fichier de 11 429 octets ; 2 de plus aujourd'hui, supprimés.
   La campagne n'en a laissé aucun, départs compris.
5. **429 à partir de 100 connexions simultanées par IP, P3.** Inchangé : 132 à 163 refus au démarrage de chaque
   endurance, puis réussite au nouvel essai.
6. **Coupures réseau, P3.** Elles restent rares : 0 en A et B, 2 en C sur 2 523 tentatives. Le CPU reste à environ
   87 % en endurance ; la cause n'est pas établie.
7. **Attente cumulée d'une transcription, P3.** Une échéance commune aux deux files garderait la transcription sous
   60 s d'attente au total, utile si elle passe un jour par Cloudflare.

### 9.6 Limites de la mesure

- **k6 tourne sur la même machine** que l'API, PostgreSQL et ffmpeg : 4 cœurs partagés. Les résultats sont donc
  **pessimistes**. Une seule machine était disponible, k6 n'a pas pu tourner ailleurs.
- **État de la machine.** Juste après la campagne, deux runs à 2,5/s ont donné une p95 de 3,2 et 5,0 s, avec 78 à
  84 % de CPU pour la même charge, contre 50 à 59 % d'habitude. L'A/B alterné qui a suivi est revenu à la normale
  pour les deux versions (9.2). Ces deux runs, et le run à 3/s fait dans le même état, ont été écartés. Ce genre de
  dérive, probablement thermique sur un processeur basse consommation, explique aussi une partie des écarts entre
  B et C.
- **Windows 11 au lieu d'Ubuntu en Docker** : le lancement des processus y est plus coûteux.
- **Modèle de nouvelles tentatives et boucle fermée** : mêmes réserves qu'en section 8.7. Le taux de délivrance
  dépend du plafond de 3 nouvelles tentatives, et le pic et l'endurance n'offrent pas la même charge à toutes les
  configurations.
- **Estimations** : l'attente en file est estimée par différence avec le run `h-c-baseline`. L'attente d'une
  connexion au pool est déduite du journal de l'API. Le relevé des processus, toutes les 2 s, peut manquer des pics
  brefs.

### 9.7 Nettoyage

- Comptes, demandes, vocaux et fichiers de test supprimés. API et base arrêtées.
- La base a été copiée avant la campagne (`app_backup_20261203_1421`). Elle est identique au relevé initial, **sauf
  3 lignes `AuditLog` anonymes** : refus de rafale de connexion, IP locale, une par endurance. Leur suppression
  (journal en ajout seul) a été refusée par le système de permissions ; elle est laissée à votre décision.
- Copies de sécurité de la base à supprimer quand elles ne servent plus : `app_backup_20261203_0153`,
  `app_backup_20261203_0949`, `app_backup_20261203_1035`, `app_backup_20261203_1421`.
- Fichiers temporaires : les 6 laissés aujourd'hui par mes lancements de tests ont été supprimés. Les 3 plus
  anciens (27/11 et 02/12) ne viennent pas de ce travail.
