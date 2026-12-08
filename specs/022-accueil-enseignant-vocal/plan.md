# Teacher voice home (022) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A teacher sends a voice request to a team (Administration, Surveillance, Femme de ménage) in one tap; every member is notified (push included); the first member who replies by voice takes it, atomically.

**Architecture:** New routing mode `BROADCAST` on categories, flagged per request in `rulesSnapshot.broadcast`; a pure state-machine action `TAKE` for members; one conditional `UPDATE` + reply message in a transaction for the takeover; new notification types with their own push category; new mobile screens behind the `teacherVoiceHomeEnabled` setting, rendered inside existing routes.

**Tech Stack:** NestJS 11 + Prisma 6 + PostgreSQL, Jest 30 (unit, integration on embedded PostgreSQL), React 19 + MUI + React Query, Vitest + Testing Library, Playwright.

**Spec:** `specs/022-accueil-enseignant-vocal/spec.md` (decisions D1–D7). Mock-ups: `docs/maquette/`.

## Global Constraints

- Work only in the worktree `C:\Users\user\Documents\LaJocondeJumelle-accueil-vocal`, branch `022-accueil-enseignant-vocal`.
- Tests first for every change (constitution principle I). Before each commit: `npm run lint` and `npm run audit:check`; backend tests when backend files changed. After a run, rerun only failing tests.
- Prisma: `npm exec -w backend -- prisma migrate dev --name voice_broadcast` on the local DB (5433) only; write `migration.sql` in one go; never edit an applied migration; refuse any reset.
- Colours: background `#E8F0F8`, text `#14213D`, Administration `#0A12B8`, Surveillance `#A8420C`, Femme de ménage `#862A91`, takeover green `#17653D` (light `#DCEEE2`). Font Inter (already installed). Icon buttons 44 px.
- Voice cap for this flow: `min(120, voiceMaxSeconds)` seconds, checked server-side with the existing +2 s tolerance.
- Setting key `teacherVoiceHomeEnabled`, default `false`; affects `EMPLOYEE` + `isTeacher` only.
  > Superseded by R19 (2026-12-08): default `true`.
- Copy (French, exact): « Bonjour », « De qui avez-vous besoin ? », « Touchez un bouton pour envoyer un message vocal », « Message vocal pour », « Enregistrement… », « Envoyer », « Annuler », « Réessayer », « Ma demande », « En attente », « Prise en charge », « {agent} s'occupe de votre demande. », « Réponse de {agent} », « Retour à l'accueil », « Nouvelle demande », « En répondant, vous prenez cette demande en charge. », « Répondre en vocal », « Déjà prise en charge », « Prise en charge par {agent} à {heure} », « Aucune action de votre part. », « Demandes vocales », « Pas encore disponible », « Recevoir les demandes sur ce téléphone », « Plus tard ». Every new string through `t()` with an English entry in `frontend/src/i18n/en/`.
- Existing categories (`DIRECT`, `VIA_ADMIN`, `PEER`, `COVERAGE`) must behave exactly as before; existing tests must stay green unchanged (except the route matrix, which gains rows).

## Review Focus

1. A member removed from the category, or deactivated, between the notification and the reply → `404`, no takeover (Task 5 test `refuses a former member`).
2. The teacher cancels while a member is recording → reply gets `409 STATE_CHANGED`, not « Déjà prise en charge » (Task 5 test `cancelled request is not taken`).
3. An admin switches a category from `BROADCAST` to `DIRECT` while requests are pending → those requests stay broadcast (snapshot) and can still be taken (Task 4 test `snapshot keeps broadcast after category change`).
4. A teacher who is also a member of the category → not notified of their own request, cannot take it (Task 4 and Task 5 tests `requester is never a member of their own request`).
5. Recording interrupted by a phone call / app sent to background (iOS stops `MediaRecorder`) → nothing is sent, the screen offers « Réessayer » (Task 10 test `interrupted recording sends nothing`).

---

## PR 1 — Server: broadcast, takeover, rights

### Task 1: Migration `0034_voice_broadcast` and schema

**Files:**
- Modify: `backend/prisma/schema.prisma` (enums `RoutingMode`, `NotificationType`; new enum `HomeButton`; `Category.homeButton`; `NotificationPreference.voiceRequests`)
- Create: `backend/prisma/migrations/0034_voice_broadcast/migration.sql`, `down.sql`
- Test: `backend/test/integration/migration-0034.spec.ts` (pattern: `test/utils/migration-db.ts`)

**Interfaces:**
- Produces: `RoutingMode.BROADCAST`; `NotificationType.VOICE_REQUEST_NEW | VOICE_REQUEST_TAKEN`; `enum HomeButton { ADMINISTRATION SURVEILLANCE CLEANING }`; `Category.homeButton HomeButton? @unique`; `NotificationPreference.voiceRequests Boolean @default(true)`.

- [ ] **Step 1: Write the failing test** — `migration 0034 up then down`: applies migrations up to 0034, asserts `homeButton` column exists and is unique (second category with `'SURVEILLANCE'` fails with `23505`), `voiceRequests` defaults to `true`; runs `down.sql` after deleting new-type notifications and resetting `BROADCAST` categories, asserts the column is gone and `'BROADCAST'` is no longer an enum label.
- [ ] **Step 2: Run** `npm run -w backend test:integration -- migration-0034` → FAIL (no migration).
- [ ] **Step 3: Edit `schema.prisma`, then** `npm exec -w backend -- prisma migrate dev --name voice_broadcast --create-only`; rename the folder to `0034_voice_broadcast`, check the SQL (no use of new enum values), add `down.sql`: header comment listing the prerequisites (delete `Notification` rows of the two new types; `UPDATE "Category" SET "routingMode"='DIRECT' WHERE "routingMode"='BROADCAST'`), then drop index/column/type, and recreate `RoutingMode` / `NotificationType` without the new values (`ALTER TYPE … RENAME TO …_old`, `CREATE TYPE`, `ALTER COLUMN … TYPE … USING …::text::…`, `DROP TYPE …_old`). Then `npm exec -w backend -- prisma migrate dev` and `prisma migrate status` → « Database schema is up to date! ».
- [ ] **Step 4: Run** the test → PASS; `npm run -w backend build` → compiles (exhaustive `Record<NotificationType, …>` tables will fail to compile: add `VOICE_REQUEST_NEW: NONE, VOICE_REQUEST_TAKEN: NONE` in `push-category.ts` for now — Task 8 changes them; same for `ROUTING_LABELS` / `ROUTING_HINTS` and `NOTIFICATION_LABELS` in the frontend with provisional labels « À tous les membres », « Nouvelle demande vocale », « Demande prise en charge »).
- [ ] **Step 5: Commit** `feat(022): migration 0034 — diffusion à une catégorie, bouton d'accueil, préférence`.

### Task 2: State machine — broadcast submission and `TAKE`

**Files:**
- Modify: `backend/src/requests/domain/request-state-machine.ts`, `backend/src/requests/request-policy.loader.ts` (`rulesSnapshot()`)
- Test: `backend/test/unit/request-state-machine-broadcast.spec.ts`

**Interfaces:**
- Produces: `RulesSnapshot.broadcast?: boolean` (absent = false); `Actor` gains `'MEMBER'`; `ALL_ACTIONS` gains `'TAKE'`; transitions `T1-B` (`DRAFT --SUBMIT--> SENT`, actor `REQUESTER`, `when: rules.broadcast`, guards `[requiresContent]`, no assignee) and `T19` (`SENT --TAKE--> ACCEPTED`, actor `MEMBER`, `assigns: true`, guard `ctx.assigneeId` required). `T1` gains `when: circuit === 'A_DIRECT' && !rules.broadcast`. `RequestPolicyLoader.rulesSnapshot(category, priority)` sets `broadcast: true` only when `category.routingMode === 'BROADCAST'`.
  > Superseded by R18 (2026-12-08): `TAKE` closes the request (`SENT → ACCEPTED` then system `CLOSE`, `to: 'CLOSED'`).

- [ ] **Step 1: Write failing tests:**
  - `broadcast submit goes to SENT without assignee` → `applyAction({status:'DRAFT', rules:{…, broadcast:true}, hasVoice:true, …}, 'SUBMIT', {actors:['REQUESTER'], now})` → `ok`, `to === 'SENT'`, `assigneeId === undefined`.
  - `non-broadcast submit still requires a recipient` → same without `broadcast` → `{ ok:false, code:'RECIPIENT_NOT_ALLOWED' }`.
  - `member takes a SENT broadcast request` → `applyAction(sent, 'TAKE', {actors:['MEMBER'], now, assigneeId:'m1'})` → `to === 'ACCEPTED'`, `assigneeId === 'm1'`.
    > Superseded by R18 (2026-12-08): `TAKE` closes the request (`SENT → ACCEPTED` then system `CLOSE`, `to: 'CLOSED'`).
  - `TAKE refused for REQUESTER and on ACCEPTED` → `FORBIDDEN` / `INVALID_TRANSITION`.
  - `availableActions` for `MEMBER` on a SENT broadcast request is `['TAKE']`.
- [ ] **Step 2: Run** `npm run -w backend test -- request-state-machine-broadcast` → FAIL.
- [ ] **Step 3: Implement** the transitions above.
- [ ] **Step 4: Run** the new test and `request-state-machine` existing specs → PASS.
- [ ] **Step 5: Commit** `feat(022): machine à états — envoi diffusé et prise en charge par un membre`.

### Task 3: Access policy (D5), visibility, audio access

**Files:**
- Modify: `backend/src/requests/domain/access-policy.ts`, `backend/src/requests/domain/visibility.ts`, `backend/src/requests/work-file-access.ts`, `backend/src/requests/requests.mapper.ts` (`toRequestDetail`), `backend/src/messages/messages.service.ts` (thread read check)
- Test: `backend/test/unit/access-policy-broadcast.spec.ts`, `backend/test/integration/broadcast-visibility.spec.ts`

**Interfaces:**
- Produces (pure, `access-policy.ts`):
  - `isBroadcastMember(user, req, category): boolean` — active, `req.rules.broadcast`, `category.recipientIds.has(user.id)`, `user.id !== req.requesterId`.
  - `broadcastView(user, req, category): 'FULL' | 'SUMMARY' | null` — `FULL` for requester, assignee, or member while `status==='SENT' && assigneeId===null`; `SUMMARY` for other members and `SUPER_ADMIN`; `null` otherwise (and for non-broadcast requests).
  - `canReadRequestAudio(user, req, category): boolean` — non-broadcast: unchanged (`canReadRequest`); broadcast: `broadcastView(...) === 'FULL'`.
  - `actorsFor` adds `'MEMBER'` when `isBroadcastMember` and `status==='SENT' && assigneeId===null`.
  - `isObserver` returns `false` for broadcast requests unless `user.role === 'SUPER_ADMIN'`.
  - `canReadRequest` true for broadcast when `broadcastView !== null`.
- `visibleRequestsWhere(user)` adds `{ category: { routingMode: 'BROADCAST', recipients: { some: { userId: user.id } } }, requesterId: { not: user.id } }` for every role, and the existing ADMIN `routingMode in ['DIRECT','PEER']` clause stays as is (BROADCAST not added).
- `WorkFileAccess.canRead` uses `canReadRequestAudio`. `toRequestDetail` returns `messages: []`, `voiceFile: null` and `broadcastView: 'SUMMARY'` when the view is `SUMMARY`; messages list endpoint returns `404` for `SUMMARY`.

- [ ] **Step 1: Write failing unit tests** — table over profiles × {SENT unassigned, ACCEPTED}: requester (FULL/FULL), member A (FULL/FULL when assignee, else FULL/SUMMARY), non-member employee (null/null), ADMIN non-member (null/null), ADMIN member (FULL/SUMMARY), SUPER_ADMIN (SUMMARY/SUMMARY), inactive member (null/null). Plus `canReadRequestAudio` mirrors FULL. Plus `isObserver` unchanged for a DIRECT request and ADMIN (regression).
- [ ] **Step 2: Write failing integration test** `broadcast-visibility.spec.ts` — seed a BROADCAST category with members `surveillant`, `surveillant2`; `enseignante` sends; then `GET /api/files/:voiceId` → 200 for enseignante, surveillant, surveillant2; 404 for `autre`, `admin` (non-member), `superadmin`; after `surveillant` takes (direct DB update is acceptable here; Task 5 covers the route) → surveillant2 gets 404 on the file and `GET /api/requests/:id` returns `broadcastView: 'SUMMARY'` with no messages; `GET /api/requests` list includes it for members, not for `autre`.
- [ ] **Step 3: Run both** → FAIL.
- [ ] **Step 4: Implement** the interfaces above.
- [ ] **Step 5: Run** both + `npm run -w backend test` (all unit) → PASS; existing `idor`/visibility integration specs → PASS.
- [ ] **Step 6: Commit** `feat(022): droits — membres de la catégorie, audio réservé (D5)`.

### Task 4: Creating a broadcast request

**Files:**
- Modify: `backend/src/requests/requests.service.ts` (`create`), `backend/src/requests/requests.dto.ts` (`title` optional when the category is broadcast), `backend/src/requests/request-transitions.service.ts` (`recordTransition` notifications), `backend/src/requests/domain/transition-notifications.ts`, `backend/src/common/errors.ts`
- Test: `backend/test/integration/broadcast-create.spec.ts`, `backend/test/unit/transition-notifications.spec.ts` (add cases)

**Interfaces:**
- Consumes: Task 2 (`rules.broadcast`, `T1-B`), Task 3 (`isBroadcastMember`).
- Produces:
  - `transitionNotifications(result, before, after, managers, members: readonly string[] = [])` — for `SUBMIT` with `after.broadcast === true`: `[{ users: members, type: 'VOICE_REQUEST_NEW' }]`; for `TAKE`: `[{ users: [after.requesterId], type: 'VOICE_REQUEST_TAKEN' }]`. `after` gains optional `broadcast?: boolean`.
  - Error codes in `errors.ts`: `NO_CATEGORY_MEMBERS` (422, « Aucun agent dans cette catégorie. »), `REQUEST_ALREADY_TAKEN` (409, « Déjà prise en charge. », details `{ takenBy: { id, displayName }, takenAt }`).
  - `RequestsService.create` for a broadcast category: `recipientId` must be absent (`RECIPIENT_NOT_ALLOWED`), `asDraft` refused, voice required, voice `durationSeconds <= min(120, voiceMaxSeconds) + 2` else `fieldError('voiceFileId', 'Message vocal trop long (2 minutes au plus).')`, active members other than the requester ≥ 1 else `NO_CATEGORY_MEMBERS`, `title` defaults to `Message vocal — ${category.name}` (truncated to 120), `priority` forced to `NORMAL`. Realtime: `emitRequestUpdated(memberIds, …)`.
- [ ] **Step 1: Write failing tests:**
  - `notifies every active member except the requester` → 2 `VOICE_REQUEST_NEW` rows (surveillant, surveillant2); none for enseignante even when she is also a member (Review Focus 4).
  - `request is SENT with no assignee and broadcast snapshot`.
  - `rejects a 130 s voice` (fixture file 130 s via the existing voice test helpers, with `voiceMaxSeconds` = 180) → 422 on `voiceFileId`.
  - `rejects a category with no other active member` → 422 `NO_CATEGORY_MEMBERS`.
  - `same clientId twice returns the same request` (existing idempotency, broadcast path).
  - `snapshot keeps broadcast after category change` (Review Focus 3): send, then `PATCH` the category to `DIRECT`, then the request still lists `TAKE` in `allowedActions` for a member.
  - `existing DIRECT category unchanged` → creating without `recipientId` in « Photocopies » still behaves as before (single recipient auto-chosen).
  - Unit: `transitionNotifications` broadcast SUBMIT/TAKE cases.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** new tests + `requests-*.spec.ts` integration → PASS.
- [ ] **Step 5: Commit** `feat(022): envoi d'une demande vocale à tous les membres`.

### Task 5: `POST /api/requests/:id/reply-and-take` (atomic)

**Files:**
- Create: `backend/src/requests/broadcast-takeover.service.ts`
- Modify: `backend/src/requests/requests.controller.ts`, `backend/src/requests/requests.dto.ts` (`ReplyAndTakeDto { voiceFileId: uuid; clientId: uuid }`), `backend/src/requests/requests.module.ts`
- Test: `backend/test/integration/broadcast-takeover.spec.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: `BroadcastTakeoverService.replyAndTake(user: AuthenticatedUser, requestId: string, dto: ReplyAndTakeDto, ctx: RequestContext): Promise<{ created: boolean; detail: RequestDetail }>`. Route returns `201` (`created`) or `200` (idempotent retry). Errors: `404` (not readable / not a member), `409 REQUEST_ALREADY_TAKEN`, `409 STATE_CHANGED` (status no longer `SENT` for another reason, e.g. cancelled), `422` voice too long / not own provisional voice.
- Algorithm (fixed by D2): inside `prisma.$transaction`: `tx.request.updateMany({ where: { id, kind:'WORK', status:'SENT', assigneeId:null }, data: { status:'ACCEPTED', assigneeId:user.id, assignedAt:now, acceptedAt:now, version:{ increment:1 }, …deadline } })`; `count === 0` → throw a private sentinel to roll back; else create the VOICE `Message` (`clientId` = dto.clientId, attach file), `recordTransition(...)` with the `TAKE` result (events + `VOICE_REQUEST_TAKEN`), then after commit `flushAfterCommit`, `emitRequestUpdated([requester, ...members])`, `emitToUsers(..., 'message:new', …)` to requester and taker. On the sentinel: reload; if `assigneeId === user.id` and a message `(authorId=user.id, clientId)` exists → `{ created:false }`; if `status === 'SENT'` impossible here; if `assigneeId` set → `REQUEST_ALREADY_TAKEN` with taker + `acceptedAt`; else `STATE_CHANGED`.
  > Superseded by R18 (2026-12-08): `TAKE` closes the request (`SENT → ACCEPTED` then system `CLOSE`, `to: 'CLOSED'`).
- [ ] **Step 1: Write failing tests:**
  - `two members reply at the same time` — loop 20×: fresh request; `Promise.all([agentA.post(...), agentB.post(...)])` → status codes sorted `[201, 409]`; exactly 1 `Message` of kind VOICE on the request besides none before; `assigneeId` = winner; 409 body `code === 'REQUEST_ALREADY_TAKEN'` and `details.takenBy.displayName` = winner's name.
  - `winner retry is idempotent` → same `clientId` again → 200, still 1 message.
  - `teacher gets VOICE_REQUEST_TAKEN`; members get `request:updated` (spy on `RealtimeService.emitRequestUpdated`).
  - `cancelled request is not taken` (Review Focus 2) → 409 `STATE_CHANGED`.
  - `refuses a former member` (Review Focus 1) → remove from recipients, then reply → 404; deactivated member → 401/404.
  - `requester is never a member of their own request` → enseignante also recipient → 404.
  - `non-broadcast request` → 404 (route does not apply to DIRECT).
- [ ] **Step 2: Run** `npm run -w backend test:integration -- broadcast-takeover` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS (all 20 iterations).
- [ ] **Step 5: Commit** `feat(022): prise en charge atomique par la première réponse vocale`.

### Task 6: Admin — categories, home buttons, setting, command, demo seed, route matrix

**Files:**
- Modify: `backend/src/categories/admin-categories.service.ts` + DTO (`homeButton`, BROADCAST rules), `backend/src/categories/categories.controller.ts` + `categories.service.ts` (`GET /api/categories/home-buttons`), `backend/src/settings/settings.service.ts` (`teacherVoiceHomeEnabled: false`, rule `{ kind: 'boolean' }`), `backend/src/settings/admin-settings.service.ts` (client exposure), `backend/package.json` (script `categories:accueil-vocal`), `backend/prisma/demo/school-data.ts`, `backend/test/integration/route-permission-matrix.spec.ts`, `backend/test/utils/routes.ts`
- Create: `backend/src/cli/teacher-voice-categories.ts`
- Test: `backend/test/integration/admin-categories-broadcast.spec.ts`, `backend/test/integration/teacher-voice-categories-cli.spec.ts`, `backend/test/unit/settings*.spec.ts` (add key)

**Interfaces:**
- Produces:
  - `GET /api/categories/home-buttons` (any authenticated user) → `Array<{ button: HomeButton; categoryId: string | null; available: boolean }>` in the order ADMINISTRATION, SURVEILLANCE, CLEANING; `available` = category exists, active, `BROADCAST`, ≥ 1 active member other than the caller.
  - Admin category rules: `homeButton` allowed only with `routingMode === 'BROADCAST'` (else `VALIDATION_ERROR` on `homeButton`); `BROADCAST` forces `circuit: 'A_DIRECT'`, `assignmentMode: 'MANUAL'`, `closureMode !== 'MANAGER'`; duplicate `homeButton` → `VALIDATION_ERROR` « Ce bouton est déjà relié à la catégorie {nom}. ».
  - `/api/settings/client` gains `teacherVoiceHomeEnabled: boolean`.
  - `ensureTeacherVoiceCategories(prisma): Promise<{ created: string[] }>` — creates « Administration », « Surveillance », « Femme de ménage » (BROADCAST, `creatorRoles: ['EMPLOYEE']`, `closureMode: 'AUTO'`, `autoCloseAfterMinutes: 1440`, matching `homeButton`) when no category holds that button; never touches existing rows; if the name is taken by another category, uses « {nom} (accueil vocal) ».
- [ ] **Step 1: Write failing tests** for each interface (including: running the command twice creates nothing the second time; a DIRECT category with `homeButton` is refused; default setting is `false` and exposed).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** + route matrix → PASS.
- [ ] **Step 5: Commit** `feat(022): administration — boutons d'accueil, réglage, commande de création`.
- [ ] **Step 6: PR 1** — lint, audit, all backend tests; open the PR « 022 (1/3) serveur ».

## PR 2 — Push notifications

### Task 7: Push category `voiceRequests`, payload, preference

**Files:**
- Modify: `backend/src/push/domain/push-category.ts`, `backend/src/push/domain/push-payload.ts`, `backend/src/push/push-dispatcher.service.ts` (select category name, requester name, voice duration), `backend/src/notifications/notification-preferences.{dto,service}.ts`, `frontend/public/sw.js`, `frontend/src/features/push/NotificationsSection.tsx`, `frontend/src/features/notifications/api.ts` (`NOTIFICATION_LABELS`), `frontend/src/i18n/en/*`
- Test: `backend/test/unit/push-category.spec.ts`, `backend/test/unit/push-payload.spec.ts`, `backend/test/integration/push-dispatch.spec.ts` (add cases), `frontend/tests/push/sw.test.ts`, `frontend/tests/push/notifications-section.test.tsx`

**Interfaces:**
- Produces: `PushCategory` gains `'voiceRequests'`; `RULES.VOICE_REQUEST_NEW = RULES.VOICE_REQUEST_TAKEN = { WORK: 'voiceRequests', COVERAGE: null }`. Payload (still `v: 1`) gains optional `category?: string`, `who?: string`, `seconds?: number` for these two types only. Preference API accepts/returns `voiceRequests: boolean`.
- `sw.js` texts (fr): `VOICE_REQUEST_NEW` → title `Nouvelle demande : ${category}`, body `${who} a envoyé un message vocal (${m}:${ss}). Touchez pour écouter.`; `VOICE_REQUEST_TAKEN` → title `Demande prise en charge`, body `${who} s'occupe de votre demande.` (en: « New request: … », « … sent a voice message (0:07). Tap to listen. », « Request taken », « … is handling your request. »). Unknown/missing optional fields → title only, body = `place`.
- [ ] **Step 1: Write failing tests:** NORMAL-priority broadcast → one push per member subscription inside the window, none outside (use `useMiddayTimezone` / clock helpers); preference `voiceRequests:false` → none; existing `REQUEST_NEW` for DIRECT still never pushes (regression); logout deletes the session subscription and the next broadcast sends nothing to that device; `sw.test.ts` text cases above.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(022): notifications push des demandes vocales`; **PR 2** « 022 (2/3) notifications ».

## PR 3 — Screens

### Task 8: Tokens, logo, voice home behind the flag

**Files:**
- Modify: `frontend/src/design/tokens.ts` (`voiceHome` block: `background`, `text`, `buttons: Record<HomeButton, string>`, `taken`, `takenLight`), `frontend/src/features/home/TeacherHomePage.tsx`, `frontend/src/features/home/access.ts`, `frontend/src/api/settings.ts` (`teacherVoiceHomeEnabled`, default `false`), `frontend/src/app/AppLayout.tsx` (compact header variant on `/` when the voice home is shown: menu button, logo-jg + « La Joconde Jumelle », QR icon, `NotificationCenter`; logout moves into the drawer for this variant)
- Create: `frontend/public/logo-jg.png` (from `docs/maquette/logo-jg.png`), `frontend/src/features/voice-home/VoiceHome.tsx`, `frontend/src/features/voice-home/api.ts` (`useHomeButtons()`)
- Test: `frontend/tests/voice-home/voice-home.test.tsx`, `frontend/tests/home/teacher-home.test.tsx` (flag off regression)

**Interfaces:**
- Produces: `hasVoiceHome(me: MeResponse, settings: ClientSettings): boolean` = `me.role === 'EMPLOYEE' && me.isTeacher && settings.teacherVoiceHomeEnabled`; `VoiceHome` props `{ me: MeResponse }`; `useHomeButtons(): UseQueryResult<HomeButtonState[]>`; button tap → `navigate('/vocal/:button')` (Task 9).
- [ ] **Step 1: Write failing tests:** flag off → `TeacherHomePage` unchanged (two request buttons + tracking visible); flag on + teacher → « Bonjour » + displayName, heading « De qui avez-vous besoin ? », three buttons in order with accessible names, hint text, `OutboxPanel` still rendered, request buttons and tracking absent from the DOM; supervisor-only → unchanged home; unavailable button → `disabled` + « Pas encore disponible »; contrast check of white on each colour ≥ 4.5 (helper computing WCAG ratio from tokens).
- [ ] **Step 2: Run** `npm run -w frontend test -- voice-home` → FAIL. **Step 3: Implement** (layout per mock-up 1; buttons fill the width, equal height, 24 px radius). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(022): accueil vocal enseignant derrière le réglage`.

### Task 9: Recording screen and sending

**Files:**
- Create: `frontend/src/features/voice-home/VoiceRecordScreen.tsx` (route `/vocal/:button`), `frontend/src/features/voice-home/useSendVoiceRequest.ts`
- Modify: `frontend/src/app/routes.tsx`
- Test: `frontend/tests/voice-home/voice-record-screen.test.tsx` (uses `tests/mocks/media-recorder.ts`)

**Interfaces:**
- Consumes: `useVoiceRecorder` (robust version), `uploadFile('VOICE', …)`, `createRequest` / outbox (`RequestOutboxEntry` with `payload: NewRequestInput` and the same `clientId`), `useClientSettings().voiceMaxSeconds`.
- Produces: `useSendVoiceRequest(): { send(blob: Blob, categoryId: string): Promise<{ requestId: string }>, state: 'idle' | 'sending' | 'failed', retry(): Promise<void> }`; on success `navigate('/demandes/:id')`; max duration passed to the recorder = `Math.min(120, voiceMaxSeconds)`.
- [ ] **Step 1: Write failing tests:** start recording on mount; timer text « Enregistrement… 0:07 »; auto-stop at 120 s with fake timers; mic `NotAllowedError` → explanation with iPhone and Android steps, no send button; upload 500 → « Réessayer » visible, retry succeeds with the same `clientId`; network error → entry saved in the outbox; « Annuler » → back to `/` and no upload; `interrupted recording sends nothing` (Review Focus 5); waveform has no animation under `prefers-reduced-motion`.
- [ ] **Step 2–4:** run → FAIL, implement (mock-up 2, background = button colour), run → PASS.
- [ ] **Step 5: Commit** `feat(022): écran d'enregistrement vocal`.

### Task 10: « Ma demande », « Nouvelle demande », taken view (inside `/demandes/:id`)

**Files:**
- Create: `frontend/src/features/voice-home/BroadcastRequestView.tsx`, `frontend/src/features/voice-home/ReplyAndTakeButton.tsx`
- Modify: `frontend/src/features/requests/RequestDetailPage.tsx` (render `BroadcastRequestView` when `detail.broadcastView` is set), `frontend/src/features/requests/types.ts` (`broadcastView?: 'FULL' | 'SUMMARY'`, `allowedActions` includes `'TAKE'`), `frontend/src/features/requests/api.ts` (`replyAndTake(id, { voiceFileId, clientId })`)
- Test: `frontend/tests/voice-home/broadcast-request-view.test.tsx`

**Interfaces:**
- Produces: `BroadcastRequestView` props `{ detail: RequestDetail; me: MeResponse }` choosing: requester → « Ma demande » (status card « En attente » / « Prise en charge » + « {agent} s'occupe de votre demande. », own voice, replies, « Annuler la demande » only while `allowedActions` contains `'CANCEL'` (existing action, confirmation dialog), « Retour à l'accueil »); member with `'TAKE'` → « Nouvelle demande » (player, « En répondant, vous prenez cette demande en charge. », « Répondre en vocal » opening the recorder in green `#17653D`); `SUMMARY` → « Prise en charge par {agent} à {HH:MM} » + « Aucune action de votre part. ». Players = `VoicePlayer` with `durationSeconds`.
- [ ] **Step 1: Write failing tests:** each of the three views from fixtures; « Annuler la demande » present while SENT, absent once taken; reply 409 `REQUEST_ALREADY_TAKEN` → « Déjà prise en charge par Karim à 10:03 » and the reply button disappears; a `request:updated` socket event refetches and switches the view to SUMMARY.
- [ ] **Step 2–4:** FAIL → implement (mock-ups 3, 5, 6) → PASS.
- [ ] **Step 5: Commit** `feat(022): écrans « Ma demande » et « Nouvelle demande »`.

### Task 11: « Demandes vocales » list, nav entry, push invitation card

**Files:**
- Create: `frontend/src/features/voice-home/VoiceRequestsPage.tsx` (route `/demandes/vocales`), `frontend/src/features/push/PushInviteCard.tsx`
- Modify: `frontend/src/app/routes.tsx`, `frontend/src/app/AppLayout.tsx` (`navItemsFor`: entry when `me.voiceRequestMember`), `backend/src/auth/auth.types.ts` + session mapping (`MeResponse.voiceRequestMember: boolean` = active recipient of ≥ 1 active BROADCAST category), `frontend/src/features/requests/api.ts` (list filter `broadcast=true`), `backend/src/requests/requests.dto.ts` (`ListRequestsQuery.broadcast`)
- Test: `frontend/tests/voice-home/voice-requests-page.test.tsx`, `frontend/tests/push/push-invite-card.test.tsx`, `backend/test/integration/broadcast-list.spec.ts`

**Interfaces:**
- Produces: `PushInviteCard` props `{}` — renders only when `usePushDevice().state ∈ {'inactive','reactivate','ios-install','denied'}` and not snoozed (`localStorage['ljj.pushInvite.snoozedUntil']` > now); « Plus tard » snoozes 7 days; `ios-install` shows the existing iOS steps. Shown on `VoiceHome` and `VoiceRequestsPage`.
- [ ] **Step 1: Write failing tests:** list shows SENT ones first, taken ones with « Prise en charge par … »; nav entry absent for non-members; invite card hidden when `active`, hidden for 7 days after « Plus tard », shows iOS steps for `ios-install`; backend `broadcast=true` filter returns only broadcast requests visible to the caller.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(022): liste des demandes vocales et invitation aux notifications`.

### Task 12: End-to-end at 360 and 390 px, docs

**Files:**
- Create: `e2e/voice-home.spec.ts`
- Modify: `e2e/playwright.config.ts` only if a 390×844 project is missing (add `mobile-390`), `docs/ARCHITECTURE.md`, `specs/022-accueil-enseignant-vocal/contracts/rest-api.md` (new routes, errors), `specs/022-accueil-enseignant-vocal/tasks.md` (tick)

- [x] **Step 1: Write the E2E spec:** as super admin, run setup through the API (create BROADCAST « Surveillance » with members surveillant + surveillant2, enable the setting); as enseignante (context A, viewport 360×760 then 390×844): home screenshot assertions (three buttons visible without horizontal scroll: `document.documentElement.scrollWidth <= innerWidth`), record 3 s with the fake recorder, send, lands on « Ma demande » « En attente »; as surveillant (context B) open `/demandes/:id`, reply; context A shows « Prise en charge » within 5 s (realtime); as surveillant2 (context C) the page shows « Prise en charge par … »; axe: no serious/critical violations on the four screens.
- [x] **Step 2: Run** `npm run test:e2e -- voice-home --project="Pixel 7" --project="iPhone 13"` → PASS (WebKit uses `e2e/support/fake-media-recorder.ts`).
- [x] **Step 3: Update docs**, full local CI (`npm run verify`), commit `test(022): parcours vocal de bout en bout à 360 et 390 px`, **PR 3** « 022 (3/3) écrans ».

## Not covered by automated tests (to report at the end)

Real Android / iPhone microphone and playback, real push delivery (VAPID empty in E2E), lock screen display, iOS home-screen install, push over the production IP certificate.
