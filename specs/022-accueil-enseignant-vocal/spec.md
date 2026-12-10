# Feature Specification: Teacher voice home — one-tap voice requests to a team, first reply takes it (Accueil vocal de l'enseignant)

**Feature Branch**: `022-accueil-enseignant-vocal`

**Created**: 2026-12-08

**Status**: Approved (design) — implementation not started

**Input**: User description (summary): simplify the teacher interface on phones. Home: JG logo + « La Joconde
Jumelle », two 44 px icons (existing attendance QR scan, notifications), « Bonjour » card with the teacher's
name, « De qui avez-vous besoin ? », three large stacked buttons — Administration `#0A12B8`, Surveillance
`#A8420C`, Femme de ménage `#862A91` — and « Touchez un bouton pour envoyer un message vocal ». Background
`#E8F0F8`, text `#14213D`, Inter. A tap opens a voice recorder in the category colour (max 120 s). The request
goes to every member of the category; a member may listen without taking it; the first member who sends a voice
reply takes it (server-side atomic); the others see « Déjà prise en charge » / « Prise en charge par [nom] à
[heure] » in real time. Push notifications app closed / screen locked (PWA + Web Push). Mock-ups:
`docs/maquette/` (6 screens + `logo-jg.png`).

> **Partly superseded by [023](../023-groupes-profils-vocal/spec.md)** (user decisions of 2026-12-10): a reply no longer
> closes the request (replaces R18), the super administrator listens to every voice message (replaces « no audio » in
> D5), all staff get the voice home (widens R20), and the first three buttons open a groups and profiles page.

## Context

- Today a work request always targets **one** person chosen at submission (`requiresAllowedAssignee`,
  `request-state-machine.ts` T1). No way to broadcast to a category nor for a member to take it.
- Existing pieces reused: robust recorder (`useVoiceRecorder`), server transcoding to AAC/M4A with Range
  (`files/voice-processing.ts`), `VoicePlayer`, IndexedDB outbox (`OutboxPanel`), Web Push 014 (`push/`,
  `public/sw.js`), Socket.IO realtime, typed `Setting` table, design tokens (`design/tokens.ts`), Inter
  (`@fontsource/inter`), the atomic conditional-update pattern of 018 (`request-ownership.service.ts`).
- Constraints from the user: reuse what exists; delete no feature nor data; nothing changes for other roles
  except what is described; existing categories keep their behaviour; supervisor-only accounts keep their home
  (#188) — **superseded by R20** (2026-12-09: supervisors and members of the Administration category get the voice
  home too); the new home sits behind a `Setting`, **on by default** since R19 (2026-12-08; it was off by default).

## Decisions (approved 2026-12-08)

### D1 — Broadcast categories: new routing mode `BROADCAST`

`RoutingMode` gains `BROADCAST` (« À tous les membres »), circuit `A_DIRECT`. Members = the category's existing
recipients (`CategoryRecipient`). Existing categories keep `DIRECT` / `VIA_ADMIN` / `PEER` and are unaffected.

*Approaches considered*: (A, chosen) a routing-mode value — one place decides routing, invalid combinations are
impossible; (B) a separate `broadcast` boolean beside the routing mode — fewer enum changes but nonsensical
combinations (VIA_ADMIN + broadcast) to forbid one by one.

- Submission of a `BROADCAST` request goes `DRAFT → SENT` with **no assignee** (new transition, no
  `requiresAllowedAssignee`), title generated server-side (« Message vocal — <catégorie> »), priority `NORMAL`,
  voice required, duration ≤ `min(120, voiceMaxSeconds)` measured server-side on the stored file.
- A category with no active member refuses the submission (`422 NO_CATEGORY_MEMBERS`, « Aucun agent dans cette
  catégorie »); the admin form warns.

### D2 — Atomic takeover by the first voice reply

`POST /api/requests/:id/reply-and-take` `{ voiceFileId, clientId }` (voice uploaded beforehand via `POST
/api/files`). In one transaction:

1. `UPDATE "Request" SET status='CLOSED', "assigneeId"=$me, "assignedAt"=now, "acceptedAt"=now, "closedAt"=now,
   version=version+1, deadline fields cleared … WHERE id=$id AND kind='WORK' AND status='SENT' AND "assigneeId" IS NULL`
   (category is `BROADCAST`, caller is an active member and not the requester — checked before). State machine: `TAKE`
   (`SENT → ACCEPTED`, actor member) then an immediate system `CLOSE` (`ACCEPTED → CLOSED`), both in this one write
   (R18, decided by the user on 2026-12-08; it replaces the earlier « category closure rule » and R17);
2. if 1 row: create the VOICE `Message` (same `clientId`), events, notification to the teacher; commit → `201`;
3. if 0 rows: roll back; if the winner is the caller **and** a message with this `clientId` exists → `200` with
   that result (idempotent retry); else `409 REQUEST_ALREADY_TAKEN` with `{ takenBy: { displayName }, takenAt }`.

Not keyed on a client-sent `version` (an unrelated bump would reject the first responder). The loser's file
stays provisional and is removed by the orphan-files job (24 h). Under PostgreSQL READ COMMITTED the second
concurrent `UPDATE` waits for the first commit, re-evaluates the `WHERE` and matches 0 rows.

After takeover the request is closed (R18, decided by the user on 2026-12-08, replaces the earlier closure rule): the
category's `closureMode` / `autoCloseAfterMinutes` are ignored for `BROADCAST`, `doneAt` stays empty (nothing was
« Terminée »), nobody has an action left and the thread is read-only for the teacher and the taker. With no answer, the
teacher can cancel (existing `SENT → CANCELLED`); the existing takeover
deadline / super-admin « sans employé affecté » alert and dashboard counter apply (intended).

« Agent non disponible » needs nothing: every member is notified; one who does not answer does nothing.

### D3 — Linking home buttons to categories

`Category.homeButton` (`HomeButton` enum: `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING`), nullable, **unique**,
editable in the existing admin « Catégories » form only for `BROADCAST` categories (« Bouton de l'accueil
enseignant »). Members chosen with the existing recipients picker. A command `npm run -w backend
categories:accueil-vocal` creates the three categories if missing (no members, idempotent); the demo seed
includes them.

*Approaches considered*: (A, chosen) admin screen + stable link column; (B) SQL data migration — name
collisions in production, business data in a migration, members not choosable in SQL.

A button whose category is unset or inactive is shown disabled with « Pas encore disponible ».

### D4 — Feature flag

`Setting` key `teacherVoiceHomeEnabled` (boolean, default `true` since R19, decided by the user on 2026-12-08; it was
`false`), editable in « Réglages », exposed by
`GET /api/settings/client`. Applies to `EMPLOYEE` accounts with `isTeacher` only. When on, the teacher home
hides (does not delete) the two « Nouvelle demande » buttons and « Suivi de mes demandes »; `OutboxPanel` stays
visible; the scan moves to the header icon with its current logic.

### D5 — Who can read what (server-side)

| Who | Before takeover | After takeover |
|---|---|---|
| Teacher (requester) | all | all |
| Member who took it | all (as member) | all |
| Other members | read + listen + reply | summary only (teacher, category, time, « Prise en charge par … à … »), **no audio**, no thread |
| Super admin | request metadata, **no audio** | same |
| Admin not member, other users | nothing | nothing |

The ADMIN read-only consultation of `DIRECT`/`PEER` categories does **not** extend to `BROADCAST`. Audio
(`GET /api/files/:id`) gets its own check instead of following `canReadRequest`.

### D6 — Notifications

- New `NotificationType`s: `VOICE_REQUEST_NEW` (each member) and `VOICE_REQUEST_TAKEN` (teacher). `REQUEST_NEW`
  is not reused (its push rule would change existing categories).
- New push category `voiceRequests` (« Demandes vocales »), sent **whatever the priority**, with a
  `NotificationPreference.voiceRequests` column (default `true`) and a toggle in Profil › Notifications.
- Payload stays `v: 1`, with optional fields for these types: category name, teacher name, duration in
  seconds. `sw.js` composes « Nouvelle demande : Surveillance » / « [Nom] a envoyé un message vocal (0:07).
  Touchez pour écouter. » and « Demande prise en charge » / « [Nom de l'agent] s'occupe de votre demande. ».
  Click opens `/demandes/:id?notification=<id>`.
- Push window unchanged (default Mon–Fri 07:30–18:30, school time zone): outside it nothing is pushed nor
  deferred; bell and realtime still work.
- Realtime: `request:updated` emitted to **every member** on creation and takeover (today creation reaches
  super admins only).
- Session expiry does not remove push subscriptions (by design, 014); voluntary logout, password change,
  deactivation, 404/410 and 90 days unused do. After a tap on an expired session, login returns to the request
  (`RequireAuth` keeps path + query).
- Invitation: a card « Recevoir les demandes sur ce téléphone » for members of a `BROADCAST` category and for
  teachers on the new home, reusing `usePushDevice` and the iOS 16.4+ « Sur l'écran d'accueil » help; hidden once
  active; « Plus tard » hides it 7 days on this device.

### D7 — Screens (mock-ups 1–6)

1. Teacher home (flag on): header = existing menu button (drawer: profile, logout) left of the JG logo +
   « La Joconde Jumelle », then QR and bell icons (44 px); « Bonjour » card; three buttons; hint text.
2. Recording: full screen in the category colour; mic, waveform (static if `prefers-reduced-motion`), timer,
   « Envoyer », « Annuler »; mic refused → explanation and steps (iPhone / Android); send failure → « Réessayer »
   with the audio kept in memory, and network/5xx failures go to the existing outbox (same `clientId`); auto-stop
   at the cap.
3. « Ma demande » (teacher): status card (« En attente » / « Prise en charge » + agent name), own voice, reply.
   No teacher reply button in v1. « Retour à l'accueil ».
5. « Nouvelle demande » (member): teacher, category · time, player, « En répondant, vous prenez cette demande en
   charge. », « Répondre en vocal » (recorder in green); on 409 → « Déjà prise en charge par … à … ».
6. « Demandes vocales » (members): list; taken items show « Prise en charge par [nom] à [heure] » and « Aucune
   action de votre part. », updated in real time. Nav entry only for members of a `BROADCAST` category.

Screens 3, 5 and 6-detail render inside `/demandes/:id` when the category is `BROADCAST` (push links unchanged).

## R20 — The same voice home for everyone, and the « Enseignement » button (decided 2026-12-09)

User decision: « Tous les utilisateurs doivent avoir la même interface d'accueil ; les surveillants ont Administration,
Femme de ménage, Surveillance ; l'administration a un autre bouton « Enseignement », même concept, comme la maquette. »
« Enseignement » goes to **all teachers; the first teacher who replies by voice takes it** — exactly the existing
broadcast mechanism (D1, D2, R18).

- **Audiences**, computed by the server (`backend/src/common/voice-home.ts`), in the display order ADMINISTRATION,
  SURVEILLANCE, CLEANING, TEACHING:
  - `EMPLOYEE` in the Teachers group (`isTeacher`) or the Supervisors group (`isSupervisor`): ADMINISTRATION,
    SURVEILLANCE, CLEANING;
  - active recipient of the active, work, `BROADCAST` category whose `homeButton = ADMINISTRATION`, **any role** (an
    `ADMIN` such as the head of school life, an employee, a super administrator): the four buttons
    (clarified by the user on 2026-12-09: « l'admin doit avoir aussi Surveillance, Femme de ménage » and « les membres
    administrateurs peuvent échanger entre eux »: « Administration » reaches the other members, never the sender);
  - both: the union. Everyone else (cleaning staff, direction or super administrator outside the Administration
    category, parents): no button, no voice home, their home unchanged.
- **Voice home shown** when `teacherVoiceHomeEnabled` is on and the account's list (`MeResponse.voiceHomeButtons`) is not
  empty. Supervisors therefore move from the #188 big-button home to the voice home (the #188 home stays when the
  setting is off). An `ADMIN` member of the Administration category gets the voice home instead of « Mes demandes »:
  « Accueil » heads the menu, « Mes demandes », « Espace de travail » and « Administrateur » stay in it. A super
  administrator member gets the voice home on `/` and the dashboard moves to `/tableau-de-bord` (same menu entry
  « Tableau de bord »). The header QR icon (attendance scan) is shown to teachers and supervisors only.
- **New button TEACHING** « Enseignement »: `HomeButton.TEACHING` (migration `0035_voice_teaching_button`, with
  `down.sql`), colour `#0B6B5E` (white text ≥ 4.5:1), lucide icon `GraduationCap`, same button component and size,
  record route `/vocal/enseignement` (the three others keep `/vocal/administration`, `/vocal/surveillance`,
  `/vocal/cleaning`), admin form label « Enseignement ».
- **Server-side rights**: `GET /api/categories/home-buttons` returns only the caller's buttons (same `available` rule);
  `POST /api/requests` in a broadcast category that has a `homeButton` outside the caller's buttons is refused with
  `403 FORBIDDEN` (the code of the « cannot create in this category » check). Broadcast categories without a button and
  every non-broadcast flow: unchanged.
- **Command and demo**: `categories:accueil-vocal` creates four categories; when it **creates** « Enseignement » its
  members are the active users of the active Teachers group (an existing row is never modified, members included).
  The demo seed does the same. `creatorRoles: ['EMPLOYEE']` suffices: `ADMIN` creates with `REQUEST_CREATE`, the super
  administrator always may.
- **Wording**: the sender may now be a supervisor or an administrator. The member and requester screens and the push
  texts already use the sender's name (« [Nom] a envoyé un message vocal »), never « l'enseignant(e) »: unchanged. The
  admin helper texts that said « accueil des enseignants » / « les enseignants ne pourront pas envoyer » are neutral now.

## Data model — migration `0034_voice_broadcast`

- `ALTER TYPE "RoutingMode" ADD VALUE 'BROADCAST'`;
- `ALTER TYPE "NotificationType" ADD VALUE 'VOICE_REQUEST_NEW'`, `'VOICE_REQUEST_TAKEN'`;
- `CREATE TYPE "HomeButton"`; `Category."homeButton"` nullable + unique index;
- `NotificationPreference."voiceRequests" BOOLEAN NOT NULL DEFAULT true`.

New enum values are not used inside the migration. `down.sql` recreates the two altered enums without the new
values after the operator has deleted notifications of the new types and moved `BROADCAST` categories to another
mode (stated at the top of the file). No `Setting` row is needed (default in code).

## Requirements

- **FR-001** With the flag off, every screen and API behaves as before 022.
- **FR-002** With the flag on, `isTeacher` employees see the voice home; supervisor-only accounts and other roles
  see their current home. *Revised by R20*: every account with a non-empty `voiceHomeButtons` (teachers, supervisors,
  members of the Administration category) sees the voice home; the others keep their home.
- **FR-003** A `BROADCAST` request reaches every active member (bell, realtime, push within the window).
- **FR-004** Exactly one member can take a request; concurrent replies yield one `201` and `409`s.
- **FR-005** Audio access follows D5 on the server.
- **FR-006** Voice longer than `min(120, voiceMaxSeconds)` is refused by the server.
- **FR-007** A failed send is never lost (retry button, outbox).
- **FR-008** After a voluntary logout, the device receives no more push.
- **FR-009** Existing categories (`DIRECT`, `VIA_ADMIN`, `PEER`, `COVERAGE`) behave exactly as before.

## Verification

- Backend unit: state machine (new transitions), access policy (D5 matrix), push category / payload.
- Backend integration (embedded PostgreSQL): two members replying concurrently (parallel HTTP calls, repeated
  20×) → one `201`, one `409`, one reply message, assignee = winner; idempotent retry of the winner; file access
  per profile; notifications per member; push of new types inside / outside the window; logout stops push;
  route-permission matrix; regression of existing routing modes.
- Frontend (Vitest): flag on/off; recorder states (denied, failure + retry, cap); « Déjà prise en charge »;
  realtime update; push invitation card.
- E2E (Playwright): teacher → member flow at 360×760 and 390×844 (Pixel 7, iPhone projects, fake recorder on
  WebKit), axe checks.
- Not testable here: real phones (Android/iPhone playback and microphone), real push delivery (VAPID keys are
  empty in E2E), lock screen, iOS home-screen install.

## Risks

1. Phones with an old `sw.js` ignore the new types until the app is opened once — deploy before enabling the flag.
2. Shared dev database (5433): 0034 will look like drift from checkouts on older branches; never run `migrate dev`
   there before updating them.
3. iPhone push on the production public IP address (Let's Encrypt IP certificate) unverified; the LAN address
   (`tls internal`) cannot work for iPhone push.
4. Teacher name visible on members' lock screens (as in the mock-up).

## Deployment configuration

VAPID keys (`PUSH_VAPID_*`), valid HTTPS, backup then `prisma migrate deploy` (service `migrate`, applies `0034` and,
since R20, `0035_voice_teaching_button`), on the school server merge master into the production branch then
`deploy/deploy.sh --no-pull`; run `node dist/cli/teacher-voice-categories.js`, which creates the **four** categories
(« Enseignement » pre-filled with the active teachers; the three others without members), then choose the members of
Administration, Surveillance and Femme de ménage (their closure rule has no effect: a voice request is closed at
takeover, R18). Since R20, supervisors and the members of the Administration category also get the voice home on
deployment (setting on): fill the Administration category before, or turn the setting off first. Rolling back R20:
`0035/down.sql` (unlink the « Enseignement » category first, see the file header), before `0034/down.sql`.
`teacherVoiceHomeEnabled` is on by default (R19): from the deployment on, teachers get the voice home, and a button
stays « Pas encore disponible » until its category exists and has members. Create the categories and their members
right after the migration; to postpone the switch, turn the setting off in « Réglages » first.
