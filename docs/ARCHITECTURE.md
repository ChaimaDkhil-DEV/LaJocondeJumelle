# Architecture — La Joconde Jumelle

> Analysis established on 2026-10-15 from the code of the `002-refonte-ui-destinataires` branch
> (latest commit `595c3fc`). The three changes that were then uncommitted (port 3000 → 3002) were
> committed in `1e6d4ee`.
>
> **Follow-up of the fixes**: the findings were handled by feature 003
> (`specs/003-corrections-audit-technique/`). Each finding that was handled carries the mention "Fixed"
> with its commit; §12 summarizes the state of all the findings (A01 to A35 of specification
> 003, and N1 to N3 noted while it was being carried out). The rest of the document describes the state of commit
> `595c3fc`.
>
> Each statement is marked:
> - **[VERIFIED]**: read in the code or the configuration, or observed by running a command;
> - **[INFERRED]**: assumption or interpretation, not proven by the code.
>
> Paths are relative to the repository root.

---

## 1. Overview

### Type of application

- **[VERIFIED]** The application is a **modular monolith** in two parts:
  - a **React SPA** (frontend);
  - a **single NestJS API**, which serves both REST under `/api` and Socket.IO under `/socket.io`.

  The whole runs in **a single API process**. Sources: `backend/src/app.setup.ts` (`configureApp`, `setGlobalPrefix('api')`) and `backend/src/realtime/realtime.gateway.ts` (`@WebSocketGateway({ path: '/socket.io' })`).
- **[VERIFIED]** It is an npm *workspaces* repository that contains `backend` and `frontend` (`package.json`, `workspaces` field).
- **[VERIFIED]** In production, Caddy serves the SPA as static files and relays `/api/*` and `/socket.io/*` to the API, **on the same domain** (`deploy/Caddyfile`).
- **[VERIFIED]** The application covers two business domains that share the `Request` table (`kind` field):
  - `WORK`: work requests (phase 1);
  - `COVERAGE`: class coverage, that is, duty or substitution (phase 2).

  Sources: `backend/prisma/schema.prisma` (`enum RequestKind`, `model Request.kind`).
- **[VERIFIED]** There are no microservices, no serverless, no message queue, no external cache (Redis is absent from the dependencies). The absence of Redis is accepted in `specs/001-demandes-travail-vocales/plan.md` ("Complexity Tracking").

### Stack

Exact versions read from `package-lock.json`; Node verified with `node -v` on the workstation.

| Layer | Technology | Version | Source |
|---|---|---|---|
| Language | TypeScript (strict) | 5.9.3 | `package.json`, `backend/tsconfig.json` |
| Runtime | Node.js | ≥ 24 required (24.21.0 on the workstation) | `package.json` (`engines`), `.nvmrc` |
| API framework | NestJS (Express) | 11.2.7 | `backend/package.json` |
| Real time | Socket.IO (server and client) | 4.8.4 | `backend/package.json`, `frontend/package.json` |
| ORM | Prisma | 6.19.3 | `backend/package.json`, `backend/prisma/schema.prisma` |
| Database | PostgreSQL 17 | image `postgres:17` in prod; `embedded-postgres` 17.10.0-beta.17 in dev | `deploy/docker-compose.yml`, `backend/scripts/dev-db.ts` |
| Validation | class-validator / class-transformer | 0.15 / 0.5 | `backend/src/common/validation.pipe.ts` |
| Passwords | argon2 (Argon2id) | 0.45.1 | `backend/src/auth/auth.service.ts` |
| Photos | sharp | 0.35.5 | `backend/src/files/photo-processing.ts` |
| Voice messages | ffmpeg / ffprobe (system binaries) | not pinned | `backend/src/files/voice-processing.ts`, `deploy/api.Dockerfile` |
| File upload | Multer | 2.x | `backend/src/files/files.controller.ts` |
| Scheduled tasks | @nestjs/schedule (`@Interval`) | 6.x | `backend/src/scheduler/*.job.ts` |
| Rate limiting | @nestjs/throttler | 6.x | `backend/src/auth/login-throttler.guard.ts` |
| UI | React | 19.3.0 | `frontend/package.json` |
| Frontend build | Vite | 8.3.4 | `frontend/vite.config.ts` |
| Frontend routing | React Router | 7.18.4 | `frontend/src/app/routes.tsx` |
| Server state (frontend) | TanStack Query | 5.104.2 | `frontend/src/app/providers.tsx` |
| Components | MUI (Material UI) + Emotion | 9.5.0 | `frontend/src/app/theme.tsx` |
| Icons | lucide-react | 1.x | `frontend/src/app/providers.tsx` (`LucideProvider`) |
| Local storage (frontend) | idb-keyval (IndexedDB) | 6.x | `frontend/src/features/outbox/outbox.ts` |
| Tests | Jest 30.5.2 + Supertest; Vitest 5.0.4 + Testing Library; Playwright 1.64.0 + axe | — | `package.json` at the three levels |
| Deployment | Docker Compose, Caddy 2 | — | `deploy/` |

---

## 2. Role of each folder and module

### Root

| Folder | Role | Source |
|---|---|---|
| `backend/` | NestJS API, Prisma schema and migrations, operations scripts | [VERIFIED] |
| `frontend/` | React SPA | [VERIFIED] |
| `e2e/` | Playwright end-to-end tests: 12 `*.spec.ts` files, browser profiles, axe checks | [VERIFIED] `e2e/playwright.config.ts` |
| `deploy/` | Dockerfiles, docker-compose (prod and dev), Caddyfile, backup and restore scripts | [VERIFIED] |
| `specs/001-demandes-travail-vocales/` | Specification, plan, research, data model, contracts and tasks of **phase 1** | [VERIFIED] |
| `docs/` | Manual validation (iPhone, usability) and procedure for migration 0002 | [VERIFIED] |
| `.specify/`, `.claude/skills/` | "spec-kit" tooling (templates, constitution, assistant commands); not application code | [VERIFIED] |

- **[VERIFIED]** There is **no `specs/002-…` folder**: phase 2 (class coverage) has no versioned specification. It is documented only by `docs/coverage-migration.md` and by the code comments.

### Backend modules (`backend/src/`)

The "Depends on" and "Used by" columns were established from the actual `import '../<module>/…'` statements (`grep` command on `backend/src`). **[VERIFIED]**

| Module | Role | Depends on | Used by |
|---|---|---|---|
| `config/` | Reads and validates the environment variables at startup (`loadConfig`); loads `backend/.env` outside production (`loadEnvFile`); provides `APP_CONFIG` (global module) | — | auth, coverage, files, realtime, scheduler |
| `common/` | Prisma (`PrismaService`), error catalog (`AppException`, `ERROR_CATALOG`), error filter, validation pipe, JSON logger, cursor pagination, `SuperAdminGuard`, `X-Server-Time` header | audit, auth | almost all |
| `audit/` | Append-only audit log (`AuditService.log`, `sanitizeAuditDetails`); `/api/admin/audit` consultation (super administrator) | common | auth, categories, common, coverage, files, messages, realtime, requests, settings, users |
| `auth/` | Login, logout, password change (`AuthController`, `AuthService`); server sessions (`SessionService`); global guards `OriginGuard` (CSRF) and `SessionGuard`; login attempt limiting | audit, common, config, realtime, requests (`access-policy`), settings | almost all (`AuthenticatedUser` types, `@CurrentUser`, `@Public` decorators) |
| `settings/` | Global settings in the database with default values (`SETTING_DEFAULTS`), permissions by role, administration | audit, auth, common, users | auth, cli, coverage, files, messages, requests |
| `users/` | Account administration (`/api/admin/users`) | audit, auth, common, realtime | categories, settings |
| `categories/` | Categories visible to the user and their administration (workflow, recipients, category admins, deadlines by priority) | audit, auth, common, requests, users | — |
| `requests/` | Work requests. Contains two **pure** modules: `domain/request-state-machine.ts` and `domain/access-policy.ts`, as well as `domain/deadlines.ts` and `domain/visibility.ts`. Added to these are the services `RequestsService` (creation, reading, priority, drafts) and `RequestTransitionsService` (status actions) | audit, auth, common, files, notifications, realtime, settings | auth, categories, coverage, files, messages, scheduler |
| `messages/` | Discussion thread of a request (text, voice, attachments) | audit, auth, common, notifications, realtime, requests, settings | — |
| `files/` | Upload, checking (magic bytes, ffprobe, sharp), private storage on disk (`FileStorageService`) and authenticated reading (`GET /api/files/:id`) | audit, auth, common, config, coverage, requests, settings | requests, scheduler |
| `notifications/` | Writes the notifications in the transaction (`notifyInTx`) then publishes them after commit (`flushAfterCommit` → `SocketNotificationPublisher`); read API | auth, common, realtime | coverage, messages, requests, scheduler |
| `realtime/` | `RealtimeService` (emission to the `user:{id}` and `session:{id}` rooms); `RealtimeGateway` (authentication at the handshake) | audit, auth, config | auth, coverage, messages, notifications, requests, scheduler, users |
| `scheduler/` | Periodic tasks: automatic closing, delays, revalidation of WebSocket sessions, orphan files | common, config, files, notifications, realtime, requests | coverage (`JOB_INTERVAL_MS` constant) |
| `coverage/` | Phase 2: class coverage, with its own state machine (`domain/coverage-state-machine.ts`), its access policy (`domain/coverage-policy.ts`), the signed QR token (`domain/qr-token.ts`), employee availability, groups, classes, and its own deadlines task (`coverage-deadlines.job.ts`) | audit, auth, common, config, notifications, realtime, requests, scheduler, settings | files |
| `health/` | `GET /api/health`, public, used by the Docker `HEALTHCHECK` | auth (`@Public`) | Docker |
| `cli/` | `bootstrap.ts`: creation of the first super administrator in production | settings | operations |

> **Updated (feature 003)**: `SuperAdminGuard` is now in `audit/`;
> `request-info` and the cross-cutting rules (`authorization.ts`) are in `common/`; `files/` no longer
> depends on `requests/` or `coverage/` (access registry); the coverage deadlines job
> is in `scheduler/`. The columns above describe the state of commit `595c3fc`.
>
> **Updated (feature 004)**: `coverage/` becomes the **supervisor assignments**
> module (section 13); `scheduler/` adds `coverage-reminders.job.ts` (due dates,
> unfilled) and `coverage-anonymization.job.ts`; the computation of system-key groups is in
> `common/group-flags.ts` (used by `auth/` and `coverage/`).

Scripts and data outside `src/`:

| Folder | Role |
|---|---|
| `backend/prisma/` | `schema.prisma`, migrations `0001_init` to `0009_supervision_data` (with `down.sql`; `0008`/`0009`: feature 004), `seed.ts` (demo data), `seed-volume.ts` (test volume) |
| `backend/scripts/` | Embedded dev database (`dev-db.ts`), e2e server, fixture generation, and three one-off maintenance scripts: `repair-employee-recipients.ts`, `check-users.ts`, `reset-superadmin-password.ts` (deleted: `bootstrap.js --reset-password` subcommand, commit `5ed613d`) |
| `backend/test/` | 15 unit test files, 24 integration test files (real PostgreSQL database), audio, image and PDF fixtures |

### Frontend modules (`frontend/src/`)

| Folder | Role | Depends on | Used by |
|---|---|---|---|
| `api/` | `client.ts` (`apiFetch`, `ApiError`, `serverNow`), shared types **written by hand** (`types.ts`), settings, uploads | — | all features |
| `app/` | Assembly point: providers (`QueryClient`, theme, toasts), routes, `AppLayout` (mounts `SocketProvider`), MUI theme | api, components, design, features | `main.tsx` |
| `components/` | Generic components: badges, empty, error and loading states, dialogs, countdowns | design | features |
| `design/` | Design tokens (`tokens.ts`) | — | app, components |
| `features/auth` | Login, password change, `RequireAuth`, `useCurrentUser` | api | app, other features |
| `features/requests` | List, creation, detail, actions, filters and history of work requests | api, thread, voice, outbox | app |
| `features/thread` | Discussion thread and attachments | api, voice, outbox | requests |
| `features/voice` | Recording and playback of voice messages (MediaRecorder) | api | requests, thread |
| `features/outbox` | Local outbox (IndexedDB) of failed uploads | idb-keyval | requests, thread |
| `features/notifications` | `SocketProvider` (Socket.IO → TanStack Query cache invalidation), notification center | api, requests, thread | app |
| `features/coverage` | Phase 2 screens: duties, creation, attendance (QR and photo), dashboard, administration of classes and groups | api | app |
| `features/admin` | Administration: accounts, categories, settings, audit log | api | app |

- **[VERIFIED]** The count of imports between `features/` folders was obtained with `grep`.
- **[INFERRED]** The exact direction of each arrow was not checked file by file.

---

## 3. Overall architecture diagram

**[VERIFIED]** Sources: `deploy/docker-compose.yml`, `deploy/Caddyfile`, `backend/src/app.module.ts`, `frontend/vite.config.ts`.

```mermaid
graph TD
  subgraph Browser
    SPA["React SPA<br/>frontend/src"]
    IDB[("IndexedDB<br/>outbox")]
    SPA --- IDB
  end

  subgraph "VPS (Docker Compose)"
    CADDY["Caddy 2<br/>HTTPS Let's Encrypt, CSP, HSTS<br/>serves /srv (SPA)"]
    subgraph "NestJS API (1 process)"
      GUARDS["Global guards<br/>OriginGuard → SessionGuard"]
      CTRL["REST controllers /api/*"]
      GW["RealtimeGateway<br/>/socket.io"]
      SVC["Services<br/>requests, coverage, messages,<br/>files, users, categories, settings"]
      DOMAIN["Pure domain<br/>state machines, access-policy,<br/>deadlines, qr-token"]
      JOBS["@Interval jobs<br/>auto-close, overdue, orphan-files,<br/>session-revalidation, coverage-deadlines"]
      AUDIT["AuditService"]
      NOTIF["NotificationsService<br/>+ SocketNotificationPublisher"]
      RT["RealtimeService<br/>user:{id} rooms"]
    end
    DB[("PostgreSQL 17<br/>pgdata volume")]
    FILES[("files volume<br/>/data/files (private)")]
    BACKUP["backup service<br/>pg_dump + tar, daily"]
    FFMPEG["ffmpeg / ffprobe<br/>(binaries in the API image)"]
  end

  OFFSITE[("Off-VPS folder<br/>BACKUP_OFFSITE_DIR (optional)")]
  LE["Let's Encrypt (ACME)"]

  SPA -- "HTTPS /api/* (sid cookie)" --> CADDY
  SPA -- "WSS /socket.io" --> CADDY
  CADDY -- "reverse_proxy api:3000" --> GUARDS
  GUARDS --> CTRL
  CADDY --> GW
  CTRL --> SVC
  SVC --> DOMAIN
  SVC --> AUDIT
  SVC --> NOTIF
  NOTIF --> RT
  GW --> RT
  RT -- "events (identifiers only)" --> SPA
  JOBS --> SVC
  SVC -- Prisma --> DB
  AUDIT -- Prisma --> DB
  SVC -- "files" --> FILES
  SVC -- "execFile" --> FFMPEG
  BACKUP --> DB
  BACKUP -- "read-only" --> FILES
  BACKUP -.-> OFFSITE
  CADDY -.-> LE
```

Points verified in the code:

- **[VERIFIED]** The API and the database **publish no port** (`expose` only, `deploy/docker-compose.yml`). Only Caddy listens on 80 and 443.
- **[VERIFIED]** The Socket.IO events carry only identifiers and metadata. The client reads the data again through REST (comment in `RealtimeService`; `SocketProvider` calls `invalidateQueries`).
- **[VERIFIED]** No third-party API is called by the application. The only external services are Let's Encrypt, via Caddy, and the optional remote backup folder.

---

## 4. Journey of a request, end to end

### 4.1 Login (`POST /api/auth/login`)

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant LP as LoginPage.tsx<br/>(useLogin, useCurrentUser.ts)
  participant AF as apiFetch<br/>api/client.ts
  participant C as Caddy<br/>deploy/Caddyfile
  participant OG as OriginGuard<br/>auth/origin.guard.ts
  participant SG as SessionGuard<br/>auth/session.guard.ts
  participant TG as LoginThrottlerGuard<br/>auth/login-throttler.guard.ts
  participant VP as ValidationPipe<br/>common/validation.pipe.ts
  participant AC as AuthController.login<br/>auth/auth.controller.ts
  participant AS as AuthService.login<br/>auth/auth.service.ts
  participant SS as SessionService.create<br/>auth/session.service.ts
  participant AU as AuditService.log<br/>audit/audit.service.ts
  participant DB as PostgreSQL

  U->>LP: username + password
  LP->>AF: POST /api/auth/login {username, password}
  AF->>C: fetch (credentials: same-origin)
  C->>OG: reverse_proxy
  OG->>OG: Origin header = APP_ORIGIN?
  OG->>SG: OK
  SG->>SG: @Public() route → lets through
  SG->>TG: 
  TG->>TG: ≤ N attempts / min per (IP, username)
  TG->>VP: 
  VP->>VP: LoginDto (whitelist, lengths)
  VP->>AC: valid dto
  AC->>AS: login(username, password, ip)
  AS->>DB: user.findUnique(normalized username)
  AS->>AS: argon2.verify (dummy hash if account unknown)
  alt failure
    AS->>AU: LOGIN_FAILURE (reason)
    AU->>DB: INSERT AuditLog
    AS-->>AC: AppException INVALID_CREDENTIALS (401)
  else success
    AS->>SS: create(userId, ip)
    SS->>SS: 256-bit token; id = HMAC-SHA256(token)
    SS->>DB: INSERT Session (expiresAt = sessionMaxHours)
    AS->>AU: LOGIN_SUCCESS
    AU->>DB: INSERT AuditLog
    AS->>DB: rolePermission.findMany (role permissions)
    AC-->>AF: 200 {user} + Set-Cookie sid (HttpOnly, SameSite=Strict, Secure*)
  end
  AF-->>LP: Me
  LP->>LP: navigate('/mot-de-passe' if mustChangePassword, otherwise requested page)
```

- **[VERIFIED]** The order of the global guards (Origin, then Session) is set in `auth/auth.module.ts` (`APP_GUARD`, with the comment "Ordre des gardes globales", i.e. order of the global guards).
- **[INFERRED]** Route guards, such as `LoginThrottlerGuard`, run after the global guards. This is standard NestJS behavior; I did not trace it at runtime.
- **[VERIFIED]** `Secure` is forced in production; in dev, it depends on `COOKIE_SECURE` (`config/config.ts`, `cookieSecure`).

### 4.2 Database write: action on a request (`POST /api/requests/:id/actions`)

Example: the assigned employee moves the request to "Terminée" (Completed) (`COMPLETE`).

```mermaid
sequenceDiagram
  autonumber
  participant UI as RequestActions.tsx<br/>(features/requests/api.ts)
  participant G as OriginGuard + SessionGuard
  participant VP as ValidationPipe<br/>RequestActionDto (requests.dto.ts)
  participant RC as RequestsController.act<br/>requests/requests.controller.ts
  participant TS as RequestTransitionsService.perform<br/>requests/request-transitions.service.ts
  participant PL as RequestPolicyLoader<br/>requests/request-policy.loader.ts
  participant AP as access-policy.ts<br/>canReadRequest, actorsFor
  participant SM as request-state-machine.ts<br/>applyAction
  participant DL as deadlines.ts<br/>nextDeadlineState
  participant NS as NotificationsService
  participant RT as RealtimeService
  participant DB as PostgreSQL

  UI->>G: POST {action:'COMPLETE', version, proofFileIds}
  G->>G: Origin OK, valid session → req.auth
  G->>VP: 
  VP->>RC: dto
  RC->>TS: perform(user, id, dto, ctx)
  TS->>DB: request.findUnique(id)
  TS->>PL: category(categoryId) + members
  TS->>AP: canReadRequest? (otherwise audit ACCESS_DENIED + 404)
  TS->>TS: dto.version == request.version? (otherwise 409 STATE_CHANGED)
  TS->>AP: actorsFor → ['ASSIGNEE', …]
  TS->>DB: valid proof photos (validProofCount)
  TS->>SM: applyAction(request, 'COMPLETE', ctx)
  SM-->>TS: {ok, steps, to, autoCloseAt} or {ok:false, code}
  TS->>DL: nextDeadlineState(...)
  rect rgb(235,235,235)
  note over TS,DB: prisma.$transaction (commit)
  TS->>DB: UPDATE Request WHERE id, status=from, version=v (version+1)
  TS->>DB: if 0 rows → STATE_CHANGED (cancel)
  TS->>DB: UPDATE File (isCompletionProof)
  TS->>DB: INSERT RequestEvent (STATUS_CHANGED…)
  TS->>NS: notifyInTx → INSERT Notification
  end
  TS->>NS: flushAfterCommit → SocketNotificationPublisher
  NS->>RT: notification:new (user:{id} rooms)
  TS->>RT: request:updated (requester, assignee, category admins)
  RC->>RC: requests.detail(...) (re-read + allowedActions)
  RC-->>UI: 200 RequestDetail
```

- **[VERIFIED]** All these steps appear in `RequestTransitionsService.perform` and `commit` (`requests/request-transitions.service.ts`) and in `RequestsController.act`.
- **[VERIFIED]** Notifications are emitted only **after** the transaction (`notifications.service.ts`, comment of `flushAfterCommit`).

### 4.3 Error case: version conflict and single error format

```mermaid
sequenceDiagram
  autonumber
  participant UI as apiFetch (api/client.ts)
  participant TS as RequestTransitionsService.perform
  participant EX as AppException<br/>common/errors.ts
  participant F as HttpExceptionFilter<br/>common/http-exception.filter.ts
  participant QC as QueryClient<br/>app/providers.tsx

  UI->>TS: POST /actions {version: 3}
  TS->>TS: request.version = 4
  TS->>EX: throw AppException('STATE_CHANGED')
  EX->>F: status 409 + French message from the catalog
  F-->>UI: 409 {"error":{"code":"STATE_CHANGED","message":"La demande a été modifiée entre-temps…"}}
  UI->>UI: toApiError → ApiError(409, code, message)
  UI->>QC: mutation in error (no retry: 4xx)
  note over UI,QC: A 401 error instead triggers the invalidation of /auth/me<br/>(onUnauthenticated), which redirects to /connexion
```

(The message "La demande a été modifiée entre-temps…" means "The request was modified in the meantime…".)

- **[VERIFIED]** `HttpExceptionFilter` turns every exception into `{ error: { code, message, details? } }`. An unknown error is logged, then masked as `INTERNAL_ERROR` (500).
- **[VERIFIED]** The frontend does not retry 4xx errors (`shouldRetry` in `app/providers.tsx`).
- **[INFERRED]** The exact display of the conflict on screen ("la demande a été rechargée", i.e. the request was reloaded) depends on each component; I did not follow it in `RequestActions.tsx`.

Another error case verified in the code: a modifying request without a correct `Origin` header goes through `OriginGuard.canActivate`, which writes `ACCESS_DENIED / ORIGIN_MISMATCH` to the audit log and returns 403 `FORBIDDEN`. **[VERIFIED]**

---

## 5. Data model

**[VERIFIED]** Source: `backend/prisma/schema.prisma`. For readability, the diagram shows only the main fields.

```mermaid
erDiagram
  User ||--o{ Session : "has"
  User ||--o{ CategoryRecipient : "recipient of"
  User ||--o{ CategoryManager : "admin of"
  User ||--o{ Request : "requester (requesterId)"
  User ||--o{ Request : "assignee (assigneeId)"
  User ||--o{ Message : "author"
  User ||--o{ File : "uploader"
  User ||--o{ Notification : "receives"
  User ||--o{ AuditLog : "actor"
  User ||--o{ RequestEvent : "actor"
  User ||--o{ EmployeeGroupMember : "member"
  User ||--o{ CoveragePresence : "confirms"
  Category ||--o{ CategoryRecipient : ""
  Category ||--o{ CategoryManager : ""
  Category ||--o{ DeadlineRule : "deadlines by priority"
  Category ||--o{ Request : "classifies"
  Category }o--o| User : "autoAssignee"
  Request ||--o{ Message : "thread"
  Request ||--o{ File : "files"
  Request |o--o| File : "voiceFile"
  Request ||--o{ RequestEvent : "history (append-only)"
  Request ||--o{ Notification : ""
  Request ||--o| CoverageDetail : "if kind=COVERAGE"
  Message ||--o{ File : "attachments"
  Message |o--o| File : "voiceFile"
  SchoolClass ||--o{ CoverageDetail : ""
  EmployeeGroup ||--o{ EmployeeGroupMember : ""
  Request ||--o{ CoveragePresence : ""
  CoveragePresence |o--o| File : "attendance photo"

  User { uuid id PK; string username UK; Role role; string passwordHash; bool mustChangePassword; bool active; Availability availability }
  Session { string id PK "HMAC of the token"; uuid userId FK; datetime lastSeenAt; datetime expiresAt }
  RolePermission { Role role PK; Permission permission PK }
  Category { uuid id PK; string name UK; RequestKind kind; Circuit circuit; ClosureMode closureMode; bool finalValidation; AssignmentMode assignmentMode; bool photoRequired; ProofMode proofMode }
  DeadlineRule { uuid id PK; uuid categoryId FK; Priority priority; int validationMinutes; int takeoverMinutes; int completionMinutes; int arrivalMinutes }
  Setting { string key PK; json value }
  Request { uuid id PK; RequestKind kind; int number UK; string reference UK; uuid clientId; RequestStatus status; int version; json rulesSnapshot; Priority priority; DeadlineStage currentStage; datetime currentDueAt; datetime autoCloseAt }
  Message { uuid id PK; uuid requestId FK; MessageKind kind; string text; uuid clientId }
  File { uuid id PK; FileKind kind; string mimeType; string storagePath; bool isCompletionProof }
  RequestEvent { uuid id PK; uuid requestId FK; RequestEventType type; json fromValue; json toValue }
  AuditLog { uuid id PK; AuditAction action; uuid actorId; json details; string ip }
  Notification { uuid id PK; uuid userId FK; NotificationType type; uuid requestId FK; datetime readAt }
  SchoolClass { uuid id PK; string name UK; int qrVersion }
  EmployeeGroup { uuid id PK; string name UK }
  EmployeeGroupMember { uuid groupId PK; uuid userId PK }
  CoverageDetail { uuid requestId PK; uuid classId FK; datetime startAt; datetime plannedEndAt; uuid reliefForId }
  CoveragePresence { uuid id PK; uuid requestId FK; PresenceMethod method; uuid fileId }
```

Key points:

- **[VERIFIED]** `Request.rulesSnapshot` (JSON) copies the category rules when the request is created (`RequestPolicyLoader.rulesSnapshot`). A later change to the category therefore does not affect requests in progress.
- **[VERIFIED]** `Request.version` is used for optimistic locking (`updateMany … where version`).
- **[VERIFIED]** The pair `(requesterId, clientId)` is unique, as is `(authorId, clientId)` on `Message`. This makes resubmissions from the outbox idempotent (`RequestsService.create`, handling of the `P2002` error).
- **[VERIFIED]** `AuditLog` and `RequestEvent` are protected by **PostgreSQL triggers** that refuse `UPDATE`, `DELETE` and `TRUNCATE` (`backend/prisma/migrations/0001_init/migration.sql`, `forbid_modification` function).
- **[VERIFIED]** `RequestStatus` is a single enum that mixes the phase 1 and phase 2 statuses (`BROADCAST`, `ON_DUTY`, etc.). It is the code (`isCoverageStatus`, `kind`) that separates them, not the database.

### Migrations

- **[VERIFIED]** Migrations are managed by Prisma Migrate, in `backend/prisma/migrations/`:
  - `0001_init`: initial schema and append-only triggers;
  - `0002_coverage`: phase 2, additive migration, accompanied by a manual `down.sql`;
  - `0003_request_event_seq` (feature 003, finding N3): `RequestEvent.seq` column, write order of the history events.
- **[VERIFIED]** In dev: `npm run -w backend prisma:migrate` (`prisma migrate dev`).
- **[VERIFIED]** In prod: `prisma migrate deploy` is run **at every start**, by the one-shot `migrate` service (`deploy/migrate-entrypoint.sh`, since the security audit of 2026-11-18, R02; previously `deploy/api-entrypoint.sh`).
  → **Fixed** (`4575b84`): a pending migration is applied only if a recent backup exists; `deploy/deploy.sh` produces it.
- **[VERIFIED]** The backup and rollback procedure for phase 2 is described in `docs/coverage-migration.md`.

---

## 6. Technical choices and justifications

**Origin of the choices.** `specs/001-demandes-travail-vocales/research.md` (line 5) states: "La pile technique a été imposée par le client." (the technical stack was imposed by the client). **[VERIFIED]** (the text is present in the repository).

I cannot verify **which specific items** were in your initial request: the original message is not versioned, and the spec cites only the functional description. The "Origin" column below therefore reproduces what the repository documents say. **To be confirmed by you.**

| Choice | Why (according to the repository) | Alternatives rejected (according to `research.md`) | Trade-off | Origin |
|---|---|---|---|---|
| React SPA + NestJS API **on the same domain** | Simple session cookies, no CORS, `<audio src="/api/files/…">` authenticated by cookie (R1) | Next.js (SSR pointless without SEO); two domains (CORS, cross-domain cookies) | + simplicity, security; − the API and the SPA must be behind the same proxy | "imposed stack" (R1, R12) [VERIFIED in the text] |
| PostgreSQL 17 + Prisma | Relational data, append-only triggers, transactions (R6, R5) | Not detailed for the database | + generated typing, versioned migrations; − complex queries less natural in Prisma (the lists use `visibleRequestsWhere`) [INFERRED] | "imposed stack" [VERIFIED in the text] |
| Server sessions in the database + `HttpOnly`, `SameSite=Strict` cookie; Argon2id | Immediate revocation, same authentication for REST and WebSocket, nothing sensitive in the browser (R7) | JWT in local storage (theft by XSS, hard to revoke); school SSO (not requested) | + revocable, simple; − one database read per request (`SessionService.validate`), mitigated by a `lastSeenAt` refreshed at most once a minute [VERIFIED] | Decided in the plan (R7) [VERIFIED]; explicit request: **unknown** |
| Authorization by pure functions (`access-policy.ts`) | A single policy tested by a table of cases, applied to REST, files and sockets (R8) | CASL (superfluous for 3 roles) | + testable without a database; − a **separate** policy had to be written for phase 2 (`coverage-policy.ts`) | Decided in the plan; the plan's "imposed constraint no. 4" requires the state machine and rights to be tested first [VERIFIED] |
| Home-grown state machine (`request-state-machine.ts`) + optimistic locking | Single source of truth, testable; handles two simultaneous actions (R5) | XState (unnecessary for ~20 transitions); `SELECT … FOR UPDATE` (longer lock) | + readable, tested; − a second, separate machine for phase 2 (`coverage-state-machine.ts`) | Decided in the plan [VERIFIED] |
| Socket.IO, with events containing **identifiers only** | No second access-control path; notifications are persisted, so nothing is lost offline (R9) | Broadcasting the full data; SSE ("imposed stack: Socket.IO") | + safe; − one REST round trip after each event | Socket.IO: "imposed stack" [VERIFIED in the text] |
| TanStack Query as the only server-state manager on the frontend; no Redux or Zustand | Cache, invalidation by real-time event | Not documented | + little state code; − local state is scattered across `useState` calls and two contexts (`ToastContext`, `RealtimeContext`) [VERIFIED] | Listed in the plan; explicit request: **unknown** |
| MUI + Emotion | Accessible components | Not documented | − requires `style-src 'unsafe-inline'` in the CSP (comment in `deploy/Caddyfile`) [VERIFIED] | Listed in the plan; explicit request: **unknown** |
| ffmpeg: conversion of all voice messages to AAC/MP4 | Safari records in MP4/AAC, Chrome and Firefox in WebM or Ogg; cross playback is not guaranteed (plan, "Complexity Tracking") | Keeping the original format | + playback everywhere; − dependency on a system binary, synchronous conversion in the API process [INFERRED: not measured] | Decided in the plan [VERIFIED] |
| sharp | Removal of EXIF/GPS metadata (GDPR) | Keeping photos as they are | + privacy; − native dependency | Decided in the plan [VERIFIED] |
| `@Interval` jobs in the API process, without Redis or a message queue | A single process is enough at the scale of one school (plan) | Redis ("to be reassessed if several instances") | + simple; − **running several API instances is forbidden** without rework (throttler, Socket.IO and jobs are in memory) | Decided in the plan [VERIFIED] |
| embedded-postgres in dev | The workstation had neither Docker nor PostgreSQL (plan, added on 2026-10-12) | Requiring Docker Desktop | + starts without Docker; − beta version (`17.10.0-beta.17`) [VERIFIED] | Decided during implementation [VERIFIED] |
| Docker Compose + Caddy on a single VPS | Imposed stack, a single machine, simple restore (R12) | Kubernetes, object storage, managed database | + low cost and operations; − no high availability | "imposed stack" [VERIFIED in the text] |

---

## 7. Patterns and conventions

### Patterns applied

| Pattern | Where | Status |
|---|---|---|
| **Layered architecture**: controller → service → pure domain → Prisma | `requests/` (controller → `RequestsService` / `RequestTransitionsService` → `domain/*` → `PrismaService`); same structure in `coverage/` | [VERIFIED] |
| **Pure domain, with no dependency on the database** ("functional core, imperative shell") | `requests/domain/*.ts`, `coverage/domain/*.ts`: import only Prisma types | [VERIFIED] |
| **Dependency injection** (NestJS container) | All services; `APP_CONFIG` and `NOTIFICATION_PUBLISHER` tokens | [VERIFIED] |
| **Strategy / port-adapter** for notification publishing | `NotificationPublisher` interface, `SocketNotificationPublisher` implementation (`notifications.module.ts`) | [VERIFIED] |
| **Write, then publish after commit** (close to the "outbox" pattern) | `notifyInTx` then `flushAfterCommit` | [VERIFIED] |
| **Optimistic locking** | `updateMany({ where: { id, status, version } })` in `RequestTransitionsService.commit` and `RequestsService.changePriority` | [VERIFIED] |
| **Idempotence by `clientId`** | `RequestsService.create`, Prisma unique constraints | [VERIFIED] |
| **Secure by default** (closed by default) | global `SessionGuard` + `@Public()` decorator | [VERIFIED] |
| **Centralized error catalog** | `common/errors.ts` (`ERROR_CATALOG`) + `HttpExceptionFilter` | [VERIFIED] |
| **Organization by feature** ("feature folders") on the frontend | `frontend/src/features/*` (each with its own `api.ts` of TanStack Query hooks) | [VERIFIED] |
| **No Repository pattern**: services call Prisma directly | all `*.service.ts` | [VERIFIED] |
| DTO → response mappers | `requests.mapper.ts`, `messages.mapper.ts`, `coverage.mapper.ts` | [VERIFIED] |

### Inconsistencies found

1. **[VERIFIED]** **Automatic assignment outside the snapshot.** `assignmentMode` is copied into `rulesSnapshot` (`request-policy.loader.ts`), but `RequestTransitionsService.assigneeContext` reads `category.assignmentMode` and `category.autoAssigneeId`, that is, the **current** category, on an `APPROVE`. This contradicts the snapshot principle (FR-022).
   **[INFERRED]** If the administrator changes the assignment mode between submission and approval, the new rule applies.
   → **[VERIFIED] Confirmed**, then **fixed** (`3b291ee`): the test `auto-assignment-snapshot.spec.ts`, written before the fix (`0f2e97d`), assigned the request to the newly designated person. The mode and the person are now frozen at submission (decision D1), with two exceptions: earlier request (EXC-1) and unavailable person (EXC-2).
2. **[VERIFIED]** **`RequestPolicyLoader` declared in 5 modules** (`requests`, `categories`, `messages`, `files`, `coverage`) instead of being exported once. NestJS therefore creates one instance per module. The service is stateless, so the impact is **[INFERRED]** low; it is mostly a duplicated declaration.
   → **Fixed** (`55a170e`): `RequestPolicyModule` declares it once.
3. **[VERIFIED]** **Phase 2 deadlines job stored outside `scheduler/`** (`coverage/coverage-deadlines.job.ts`), although it imports `JOB_INTERVAL_MS` from `scheduler/auto-close.job.ts`.
   → **Fixed** (`5e23677`): `scheduler/coverage-deadlines.job.ts`, `JOB_INTERVAL_MS` in `scheduler/job-interval.ts`.
4. **[VERIFIED]** **Outdated comment** in `notifications/notifications.service.ts`: "Implémentation sans effet en Phase 2 ; remplacée par Socket.IO en US4" (implementation with no effect in Phase 2; replaced by Socket.IO in US4). `NoopNotificationPublisher` is exported but used nowhere, neither in `src` nor in `test` (`grep`).
   → **Fixed** (`6549908`): class and comment removed.
5. **[VERIFIED]** **Frontend types written by hand.** `frontend/src/api/types.ts` announces their replacement by generated types (`api:types` → `src/api/schema.d.ts`), but `schema.d.ts` does not exist and is imported nowhere. The enums (`RequestStatus`, etc.) are therefore duplicated between the backend and the frontend.
   → **Fixed**: announcement removed (`6549908`); the enumerations remain hand-written, but `frontend/tests/api/enums-sync.test.ts` (`0e9e213`) compares them with the Prisma schema and fails if they differ.
6. **[VERIFIED]** **Unused dependency**: `@mui/icons-material` is declared in `frontend/package.json`, but no file in `frontend/src` imports it. The icons come from `lucide-react` (49 files).
   → **Fixed** (`6549908`): dependency uninstalled.
7. **[VERIFIED]** **Non-uniform style**: `backend/scripts/check-users.ts` and `reset-superadmin-password.ts` use double quotes, whereas `.prettierrc` requires `singleQuote: true`.
   → **Fixed**: `check-users.ts` formatted (`6549908`); `reset-superadmin-password.ts` deleted (`5ed613d`).
8. **[VERIFIED]** **Inconsistent port**, see §9: 3002 in `main.ts`, `config.ts`, `vite.config.ts` and `start.bat`; 3000 in `backend/.env.example`, the README, `deploy/Caddyfile.dev`, `api.Dockerfile`, `docker-compose.yml` and the `config.spec.ts` test.
   → **Fixed** (`1ae6219`, `c5c6198`): 3002 everywhere in development, verified by `dev-port-consistency.spec.ts`; production explicitly sets 3000 (`api.Dockerfile`).
9. **[VERIFIED]** **Root `dev` script.** `npm run dev` runs `npm run -w backend start` (`node dist/main.js`), therefore **the already compiled build**: no reload, and `build` must have been run beforehand. The README, for its part, recommends `start:dev`.
   → **Fixed** (`c5c6198`): `dev:backend` runs `start:dev`.

---

## 8. Cross-cutting concerns

### Configuration and environment variables

- **[VERIFIED]** The variables are validated at startup by `loadConfig` (`backend/src/config/config.ts`):
  - required: `DATABASE_URL`, `SESSION_SECRET` (≥ 32 characters), `FILES_DIR`, `APP_ORIGIN` (valid URL);
  - optional: `PORT`, `FFMPEG_PATH`, `FFPROBE_PATH`, `COOKIE_SECURE`, `LOGIN_RATE_LIMIT` (ignored in production), `JOBS_ENABLED`, `NODE_ENV`.

  The API refuses to start if a required variable is invalid (`ConfigError`).
- **[VERIFIED]** `TRUST_PROXY` is read **directly** in `app.setup.ts` (`process.env.TRUST_PROXY`), without going through `loadConfig`. `PORT` is also read again directly in `main.ts`.
  → **Fixed** (`5ed613d`): `TRUST_PROXY` is validated by `loadConfig`; `app.setup.ts` and `main.ts` read `APP_CONFIG`.
- **[VERIFIED]** `backend/.env` is loaded only outside production (`loadEnvFile`) and does not overwrite variables that are already defined. `.env` is ignored by git (`.gitignore`, verified with `git check-ignore`).
- **[VERIFIED]** The **business** settings (voice message size, deadlines, session duration…) are in the database (`Setting`). The default values are in `SETTING_DEFAULTS` and the bounds in `SETTING_RULES` (`settings/settings.service.ts`).
- **[VERIFIED]** In production, the variables come from `deploy/.env` via `docker-compose.yml`, which uses the `${VAR:?…}` syntax to block startup if a secret is missing.

### Authentication and authorization

- **[VERIFIED]** **Authentication**:
  - username and password, Argon2id;
  - constant-time comparison against a dummy hash if the account is unknown (`DUMMY_HASH_PROMISE`, `auth.service.ts`);
  - server session: only the HMAC of the token is stored;
  - expiry after inactivity (`sessionIdleMinutes`, 60 by default) and a maximum duration (`sessionMaxHours`, 12);
  - temporary password that must be changed (`mustChangePassword`, checked in `SessionGuard`);
  - at least 12 characters for a new password (`ChangePasswordDto`).
- **[VERIFIED]** **CSRF**: `OriginGuard` on all methods other than GET, HEAD and OPTIONS, in addition to `SameSite=Strict`.
- **[VERIFIED]** **Rate limiting**: 5 attempts per minute per (IP, username) pair, only on `/auth/login` (`LoginThrottlerGuard`). In-memory storage, the `@nestjs/throttler` default.
- **[VERIFIED]** **WebSocket**: same checks (Origin, cookie, `mustChangePassword`) in `RealtimeGateway.authenticate`. Expired sessions are closed every 60 s (`SessionRevalidationJob` → `RealtimeService.revalidateSessions`).
- **[VERIFIED]** **Authorization**, on three levels:
  1. the global role: `/admin/*` is reserved for the super administrator by `SuperAdminGuard`, except the
     reference data (floors, levels, classes and their QR codes, students) and the read-only employee list
     (`/admin/employees`), open to active admins too by `AdministrationGuard` (feature 011,
     `canUseAdministrationSpace`; route list in `test/utils/admin-route-access.ts`, checked by
     `test/integration/admin-routes-access.spec.ts`);
  2. the permissions configurable per role (`RolePermission`, defaults in `settings/default-permissions.ts`);
  3. the relationship with the request: `actorsFor` → `REQUESTER`, `ASSIGNEE` or `MANAGER`.

  A resource that is not visible gives a 404 with an `ACCESS_DENIED` audit entry.
  `test/integration/idor-matrix.spec.ts` (security audit G.2) checks it resource by resource: request, draft,
  teacher and parent conversations, transfer proposal, attachment, voice message, notification, push device and
  timetable session. For each one, the owner reads it, a third party of the same role gets a logged 404 and
  changes nothing, another role gets 403 or 404, and an unknown or malformed id never gives a 500.

  `test/integration/route-permission-matrix.spec.ts` (security audit G.1) classifies every HTTP route: public,
  server to server (n8n), or the profiles that pass the access check (super administrator, admin, teacher,
  supervisor, other employee, parent). A new route without a classification fails the test. It checks 401 without
  a session, 403 for a parent outside the `@ParentAllowed()` routes, 403 or 404 for every other profile not
  allowed, and never 401 or 403 for an allowed one.

### Error handling and logs

- **[VERIFIED]** Errors have a single format `{ error: { code, message, details } }` (`HttpExceptionFilter`). The messages are in French, in `ERROR_CATALOG`. Validation errors return the list of fields (`createValidationPipe`, `flatten`).
- **[VERIFIED]** Logs are output as JSON, one line per entry, on stdout and stderr (`AppLogger`, `common/app-logger.ts`). Secrets are masked by patterns (argon2, cookie, token, password…). **No HTTP request is logged** (class comment; no log middleware in `configureApp`). Since `5ed613d`, logs and audit share the same list of sensitive keys (`common/sensitive-keys.ts`).
- **[VERIFIED]** The audit log filters the `details` fields by whitelist and removes sensitive keys (`sanitizeAuditDetails`).
- **[VERIFIED]** On the frontend, `ApiError` carries the status and the code. A 401 error invalidates `/auth/me`, which redirects to the login (`createQueryClient`).
- **[INFERRED]** There is neither an error tracking tool (Sentry or equivalent) nor metrics: no dependency of this kind appears in the `package.json` files.

### External integrations

- **[VERIFIED]** **No third-party API** is called by the application code (no outgoing HTTP client in `backend/src`). No email, no push notifications (plan constraint).
- **[VERIFIED]** The external runtime dependencies are:
  - the `ffmpeg` and `ffprobe` binaries, called by `execFile` (`files/voice-processing.ts`);
  - Let's Encrypt, via Caddy (`deploy/Caddyfile`);
  - the npm registry and Docker Hub, at build time.

---

## 9. Deployment and execution

### Locally

**[VERIFIED]** Commands read from the README, the `package.json` files and `start.bat`:

```bash
npm install
cp backend/.env.example backend/.env      # fill in SESSION_SECRET
npm run -w backend db:dev                 # embedded PostgreSQL, port 5433 (dedicated terminal)
npm run -w backend prisma:migrate
npm run -w backend prisma:seed   # refused unless DATABASE_URL is on this machine and NODE_ENV is not production
npm run -w backend start:dev              # API with reload
npm run -w frontend dev                   # Vite on :5173, /api and /socket.io proxy
```

- **[VERIFIED]** `start.bat` (committed since in `1e6d4ee`) automates these steps on Windows:
  1. it starts the embedded database if port 5433 is free;
  2. it refuses to continue if port 3002 is already in use;
  3. it runs `npm run dev`, which requires an **already compiled** backend (see §7, item 9). → **Fixed** (`c5c6198`): `npm run dev` now runs the API with reload.
- **[VERIFIED]** **API port in development**: the uncommitted changes move the default value from 3000 to **3002** in `main.ts`, `config.ts`, `vite.config.ts` and `frontend/package.json`. But:
  - `backend/.env.example` still contains `PORT=3000`, which puts the API back on 3000 for anyone who copies the example, whereas Vite looks for 3002;
  - `deploy/Caddyfile.dev` relays to `host.docker.internal:3000`.

  → **Fixed** (`c5c6198`): `PORT=3002` in `backend/.env.example`, `Caddyfile.dev` to 3002, README updated.
- **[VERIFIED]** **The test `backend/test/unit/config.spec.ts` fails** (expected 3000, received 3002). Result as run: 348 tests pass out of 349. → **Fixed** (`1ae6219`).

### Build

- **[VERIFIED]** Backend: `npm run -w backend build` (`nest build` → `backend/dist`).
- **[VERIFIED]** Frontend: `npm run -w frontend build` (`tsc -b && vite build` → `frontend/dist`).
- **[VERIFIED]** Full check: `npm run verify` (lint, unit and integration tests, `npm audit --audit-level=high`). E2E: `npm run test:e2e`.

### Deployment (VPS)

**[VERIFIED]** Sources: `deploy/docker-compose.yml`, `api.Dockerfile`, `web.Dockerfile`, `migrate-entrypoint.sh`, `deploy.sh`.

```bash
cp deploy/.env.example deploy/.env
deploy/deploy.sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec api node dist/cli/bootstrap.js admin "Direction"
```

`deploy/deploy.sh` updates the code (`git pull --ff-only`), backs up the database and files, then rebuilds and restarts the containers. `deploy/deploy.sh --no-pull` deploys the code already on the server, such as a specific commit. The backup step dates from `4575b84`.

- **[VERIFIED]** Four services:
  - `caddy`: image built with the SPA;
  - `api`: Node 24 + ffmpeg, non-root `node` user, `HEALTHCHECK` on `/api/health`; connects with the runtime role
    `APP_DB_USER` (rows only) and refuses to start in production with a superuser or table owner (R02);
  - `migrate`: same image, one-shot, owner account: migrations, then the runtime role and its grants
    (`docs/roles-base-de-donnees.md`); the API starts only after it succeeds;
  - `db`: `postgres:17`;
  - `backup`: daily loop, `pg_dump` + `tar`, 14-day rotation, copy off the VPS only if `BACKUP_OFFSITE_DIR` is set.
    Since the security audit of 2026-11-18 (R03), every archive is encrypted with age for `BACKUP_AGE_RECIPIENT`
    (image `deploy/backup.Dockerfile`), no backup is written without that key, and the private key stays off the
    server (`docs/sauvegardes-chiffrees.md`).
- **[VERIFIED]** Swagger (`/api/docs`) is exposed only outside production (`configureApp`).
- **[VERIFIED]** There was **no CI/CD** in the repository (no `.github/` folder or equivalent in the tree).
  → **Fixed** (`b9ed428`): `.github/workflows/ci.yml` reruns lint, types, unit, integration and interface tests and `npm audit` on every push and pull request (decision D3). Because the repository is private on the free plan, merging is not technically blocked: a manual check is mandatory before merging (`docs/procedure-fusion.md`, decision D10, `7c2af4f`).
- **[INFERRED]** Deployments are therefore manual, and they stay that way: `deploy/deploy.sh` is run by hand on the server.

---

## 10. Architecture weaknesses

### Coupling and circular dependencies

- **[VERIFIED]** There are **import cycles between folders** (found with `grep`):
  - `requests ↔ files`: `requests.module` imports `FilesModule`, and `files.service` imports `requests/domain/access-policy` and `RequestPolicyLoader`;
  - `auth ↔ requests`: `session.service` imports `permissionsFor` from `requests/domain/access-policy`;
  - `common ↔ audit`, `common ↔ auth`: `SuperAdminGuard`, placed in `common/`, depends on `AuditService` and `auth/request-info`.

  A NestJS module cycle had to be worked around explicitly: `RealtimeGatewayModule` exists "pour éviter une dépendance circulaire avec AuthModule" (to avoid a circular dependency with AuthModule) (comment in `realtime/realtime-gateway.module.ts`).

  → **Fixed** for the domains cited (`e533726`, `e05ae30`, `688100e`, `5d573a1`, `5e23677`). Layer order enforced: `config → common → audit → auth → files → requests → coverage → scheduler`; a folder depends only on the folders placed before it. The test `backend/test/unit/architecture-layers.spec.ts` (`0e9e213`) verifies it and names each offending import; it was red on 11 imports at the start, it is green. The separation of `RealtimeGatewayModule` is kept as an intended split (comment reworded, `6549908`).
  **[VERIFIED]** Remaining cycle, out of scope (measured on 2026-10-16): `auth`, `realtime`, `settings` and `users` still form one component (`auth → realtime`, `auth → settings`, `realtime → auth`, `settings → auth`, `settings → users`, `users → auth`, `users → realtime`). These folders are not part of the verified order.
- **[VERIFIED]** The `files` module depends on the `coverage` domain (`canReadPresenceProof`, `CoverageAccessLoader`). File storage therefore knows the access policy of **each** business domain.
  **[INFERRED]** Any new resource type with files will force a change to `files.service.ts`.
  → **[VERIFIED]** Confirmed by reading (one branch per `kind` in `findReadable`), then **fixed** (`5d573a1`): each domain registers its access decision (`WorkFileAccess`, `CoverageFileAccess`); an unregistered type is refused. Decisions unchanged (files and coverage suites green, expectations unchanged).
- **[VERIFIED]** Six modules are `@Global()`: Config, Prisma, Audit, Settings, Notifications, Realtime.
  **[INFERRED]** This is convenient, but the real dependencies no longer appear in the modules' `imports`; the table in §2 had to be rebuilt from file imports.

### Misplaced or concentrated responsibilities

- **[VERIFIED]** Some services are large:
  - `coverage/coverage-actions.service.ts`: 750 lines;
  - `coverage/coverage.service.ts`: 557 lines;
  - `requests/requests.service.ts`: 491 lines, with 8 injected dependencies.

  **[INFERRED]** These are the areas that are most costly to modify and to review.
- **[VERIFIED]** `access-policy.ts`, a request domain module, also carries cross-cutting rules: `permissionsFor`, used by authentication, `canManageAdministration` and `canReadAudit`. → **Fixed** (`e533726`): `common/authorization.ts`.
- **[VERIFIED]** `TRUST_PROXY` and `PORT` are read outside `loadConfig` (see §8). → **Fixed** (`5ed613d`).

### Duplicated code

- **[VERIFIED]** There are two state machines, two access policies, two deadline computations and two deadline jobs, one set for each `kind` (`requests/domain/*` and `coverage/domain/*`). Sharing the `Request` table did not allow this logic to be shared.
  **[INFERRED]** A cross-cutting rule (for example "an admin can always cancel") will have to be written twice.
- **[VERIFIED]** The `originOf` function is duplicated in `auth/origin.guard.ts` and `realtime/realtime.gateway.ts`. → **Fixed** (`5ed613d`): single rule `common/origin.ts`.
- **[VERIFIED]** The lists of sensitive keys are duplicated, with differences: `app-logger.ts` contains `authorization`, absent from `audit.service.ts`, and `audit.service.ts` contains `^message$`, absent from the logger. → **Fixed** (`5ed613d`): single list, union of the two.
- **[VERIFIED]** The frontend types duplicate the backend ones by hand (see §7, item 5).

### Operations and scalability

- **[VERIFIED]** The in-memory state (throttler, Socket.IO adapter, `running` flag of the jobs) **imposes a single instance** of the API. This is accepted in the plan.
- **[VERIFIED]** **No automatic purge** of personal data: `grep` finds neither "retention" nor "purge" in `backend/src`. The README confirms it ("La suppression automatique à l'échéance n'est pas réalisée dans ce lot", i.e. automatic deletion at the due date is not carried out in this phase).
- **[VERIFIED]** Migrations are applied automatically at every start (`api-entrypoint.sh`, now the `migrate` service and `migrate-entrypoint.sh`).
  **[INFERRED]** A faulty migration would prevent the API from starting, with no intermediate validation step. `docs/coverage-migration.md` asks for a manual backup beforehand, but nothing enforces it technically.
  → **Fixed** (`4575b84`): backup enforced before any migration (entrypoint and `deploy/deploy.sh`, tested by `api-entrypoint.spec.ts`, now `migrate-entrypoint.spec.ts`). The real behavior of a faulty migration remains **[INFERRED]**: to be exercised on pre-production (task T055).
- **[VERIFIED]** The script `backend/scripts/reset-superadmin-password.ts` changes the super administrator's password **with no audit entry and without revoking their sessions**, whereas `cli/bootstrap.ts` writes to `auditLog`. It therefore bypasses the traceability principle. → **Fixed** (`5ed613d`, decision D2): `bootstrap.js --reset-password`, `PASSWORD_RESET` audit entry and sessions closed; script deleted.
- **[VERIFIED]** `embedded-postgres` is a beta version (`17.10.0-beta.17`), but only for development and tests.

### Testability

- **[VERIFIED]** This is a strength: the pure domain is tested without a database. The repository has 15 backend unit test files, 24 integration test files on a real PostgreSQL, 17 frontend files and 12 E2E scenarios.
- **[VERIFIED]** Results as run on 2026-10-15:
  - backend unit: **348 passed / 1 failed** (`config.spec.ts`, port);
  - frontend: **120 / 120** passed.
- **[INFERRED]** The integration and E2E tests were **not** run for this document (see §11).
  → **[VERIFIED]** (feature 003, `docs/validation/verification-003.md`): lint, types, unit tests (398), integration tests (264, including `search-performance.spec.ts`) and interface tests (127) pass, locally and in the CI. The end-to-end tests have still **not** been run (task T058).
- **[INFERRED]** Services that call Prisma directly, without a repository, can only be tested with a real database. This is the choice made here (integration tests), but it makes these tests slower.

---

## 11. What I must verify myself

Points that I could not verify, or that require a decision:

1. **Origin of the technical choices.** The repository says "stack imposed by the client", without a precise list. Confirm which elements (NestJS, Prisma, MUI, TanStack Query, Caddy…) came from your request and which were proposed in the plan.
2. **Port 3000 or 3002.** Decide the value, then align `backend/.env.example`, the README, `deploy/Caddyfile.dev` and `test/unit/config.spec.ts`, or cancel the uncommitted changes. As things stand, a test fails. → **Settled**: 3002 chosen and aligned (`1ae6219`, `c5c6198`).
3. **Integration and E2E tests.** I did not run them (they require the embedded database and the Playwright browsers). To run: `npm run -w backend test:integration` and `npm run test:e2e`. → Integration **run** (264 / 264); end-to-end **still to run** (T058).
4. **Lint.** `npm run lint` was not run. → **Run**: no problems. The type check (`typecheck`) was run on the backend and the frontend: no errors. [VERIFIED]
5. **Phase 2 without a specification.** There is no `specs/002-…`. The class coverage rules (statuses, 2 and 5 min deadlines, QR and photo proof) are documented only in the code and `docs/coverage-migration.md`. They must be validated by the school.
6. **Automatic assignment in workflow B.** It reads the current category rather than the snapshot (§7, item 1). Is this intended? → **Decided** (D1): frozen at submission; to be confirmed by the school.
7. **Script `reset-superadmin-password.ts`.** Not audited, and sessions not revoked. Should it be kept, fixed or deleted? → **Decided** (D2): replaced by a traced subcommand.
8. **Backup restore.** `deploy/backup/restore.sh` exists, but I did not verify that it works. The README requires testing it before production. → **Still open**: restore to be exercised on a blank server (T056).
9. **Performance.** The plan's goals (notification < 5 s, search < 2 s on 10,000 requests) are covered by tests (`search-performance.spec.ts`, `sc001-create-timing.spec.ts`), but I did not run them. → Search **verified** (`search-performance.spec.ts`, integration suite, locally and in CI); creation timing **still to run** (end to end, T058).
10. **Business decisions still provisional** (README, "To decide before going live"): retention periods, permissions per role, deadlines, recipients per category, read receipt.
11. **Manual validations** not done according to the README: test on a real iPhone (`docs/validation/iphone-manuel.md`) and usability test with 5 employees.
12. **Security in real conditions.** The CSP, HSTS and the 26 MB limit are configured in `deploy/Caddyfile`, but I did not verify their behavior on a real deployment. → **Still open** (T057, pre-production).

---

## 12. Follow-up of the fixes (feature 003)

Identifiers from the register of `specs/003-corrections-audit-technique/spec.md`. Detail of the
runs: `docs/validation/verification-003.md`. State as of 2026-10-16.

| Finding | Status | Commit(s) |
|---|---|---|
| A01 Inconsistent port, failing test | Fixed | `1ae6219`, `485eb3c`, `c5c6198` |
| A02 Launcher without reload | Fixed | `c5c6198` |
| A03 Assignment read from the current category | Fixed (decision D1) | `0f2e97d`, `3b291ee` |
| A04 Mode change applied to submitted requests | [VERIFIED] confirmed by test, fixed | `0f2e97d`, `3b291ee` |
| A05 Reset without audit or session closing | Fixed (decision D2) | `679a34c`, `5ed613d` |
| A06 Diverging lists of sensitive keys | Fixed | `5ed613d` |
| A07 `TRUST_PROXY` and `PORT` outside validation | Fixed | `5ed613d` |
| A08 Origin check written twice | Fixed | `5ed613d` |
| A09 Cycles between domains | Fixed for the domains cited; `auth`/`realtime`/`settings`/`users` cycle out of scope | `0e9e213`, `e533726`, `e05ae30`, `688100e`, `5d573a1`, `5e23677` |
| A10 File storage dependent on domains | Fixed | `5d573a1` |
| A11 New file type → modify `files.service.ts` | [VERIFIED] confirmed, fixed | `5d573a1` |
| A12 Cross-cutting rules in the request domain | Fixed | `e533726` |
| A13 Rules loader declared 5 times | Fixed | `55a170e` |
| A14 Low impact of A13 | Not applicable (A13 fixed) | — |
| A15 Deadlines job outside `scheduler/` | Fixed | `5e23677` |
| A16 Unused publisher | Fixed | `6549908` |
| A17 Hand-written types, duplicated enumerations | Fixed (automatic check) | `0e9e213`, `6549908` |
| A18 Unused icons dependency | Fixed | `6549908` |
| A19 Scripts outside the formatting convention | Fixed | `5ed613d`, `6549908` |
| A20 Integration, end-to-end and lint not run | [VERIFIED] lint, integration and end-to-end green (T058, 2026-10-22: 143 passed, 0 failed, `docs/validation/verification-003.md`) | — |
| A21 No CI | Fixed (D3); merge checked by hand (D10) | `b9ed428`, `7c2af4f` |
| A22 Migrations without enforced backup | Fixed | `7f0b81f`, `4575b84` |
| A23 Faulty migration blocking | Covered by the procedure; remains **[INFERRED]** until exercised on pre-production (T055) | `4575b84` |
| A24 Restore never verified | **Open** (T056, blank server) | — |
| A25 CSP, HSTS, size limit not verified | **Open** (T057, pre-production) | — |
| A26 Performance not measured | [VERIFIED] search (integration and CI); timed creation (T058, SC-001: 15.9 s iPhone 13, 14.0 s Pixel 7, limit 60 s) | — |
| A27, A32 | School decisions (D4 retention periods, D5 phase 2 specification); out of scope | — |
| A28 to A31, A33 to A35 | Out of scope of feature 003 | — |
| N1 Approval blocked after switching to manual mode | [VERIFIED] confirmed by test, fixed | `0f2e97d`, `3b291ee` |
| N2 Cycles broader than the audit (11 folders) | [VERIFIED]; reduced to 4 folders out of scope | see A09 |
| N3 Random order of events with the same timestamp (found by the CI) | Fixed | `36d400b`, `6aac605` |

## 13. Supervisor assignments (feature 004)

Specification, plan and contracts: `specs/004-retards-affectation-surveillants/`. Verifications:
`docs/validation/verification-004.md`.

### Principle

The broadcasting of duties ("À prendre" (To take), "Je prends" (I take it)) is replaced by **assignment by
the admin**. Three assignment sources (`CoverageDetail.source`):

| Source | Created by | Starts as | Route |
|---|---|---|---|
| `TEACHER_REQUEST` | teacher (Teachers group), for today or tomorrow | `PENDING` | `POST /coverage/teacher-requests` |
| `SUPERVISOR_REPORT` | supervisor (Supervisors group): empty class | `ON_DUTY` in their name | `POST /coverage/empty-class` |
| `ADMIN_DIRECT` | admin or super administrator | `ACCEPTED` | `POST /coverage` |

The roles do not change nature: `MANAGER` is renamed `ADMIN` (migration 0009);
teachers and supervisors are `EMPLOYEE`s identified by **system-key groups**
(`EmployeeGroup.systemKey`: `TEACHERS`, `SUPERVISORS`), never by their name (R7).

### Pure domain (`backend/src/coverage/domain/`)

| File | Role |
|---|---|
| `coverage-state-machine.ts` | Transitions, actors (`ADMIN`, `ASSIGNEE`, `SUPPORT`, `REQUESTER_TEACHER`, `SUPERVISOR`, `SYSTEM`), creations; no more broadcasting or voluntary acceptance |
| `coverage-status.ts` | **Derived main status** (`PENDING`, `ASSIGNED`, `IN_PROGRESS`, `DONE`, `CANCELLED`, `UNFILLED`) and sub-state (en route, late, handover requested, closed) computed from `Request.status`, the single source of truth (R1) |
| `coverage-policy.ts` | Views (`ADMIN`, `SUPERVISOR`, `TEACHER`: the reason is never shown to the supervisor), module capabilities, eligibility for assignment |
| `coverage-reminders.ts` | Due dates (`CoverageReminder`): acceptance deadline and escalation, morning reminder, closing reminders, reinforcement reminders (R2) |
| `coverage-duplicates.ts` | Outcome of an empty class report: creation, linking, already assigned, reinforcement, linking proposal |
| `coverage-stats.ts` | On-demand statistics (cancelled and undecided duplicates counted separately) |
| `common/school-time.ts` | Local dates and times of the school (`SCHOOL_TIMEZONE`) |

### Services

| Service | Role |
|---|---|
| `CoverageService` | Teacher requests, direct assignment, lists, detail, availability, supervisors that can be proposed |
| `CoverageActionsService` | Application of the transitions in a transaction: conditional update (status + version), append-only history, due dates, reinforcements, cascading handover, notifications published after commit |
| `CoverageDeclarationsService` | Empty classes (advisory lock per class), reinforcements, linking proposals and admin decisions |
| `CoverageStatsService` | `GET /coverage/stats` (admins, no export) |
| `CoverageAnonymizationService` | Anonymization after `coverageRetentionMonths` (FR-023a): history, audit and notifications never modified |

### Jobs (`backend/src/scheduler/`)

| Job | Frequency | Role |
|---|---|---|
| `coverage-reminders.job.ts` | `JOB_INTERVAL_MS` | Due dates reached (`FOR UPDATE SKIP LOCKED`, condition rechecked before each send); switch to "non pourvue" (unfilled) of requests never assigned |
| `coverage-deadlines.job.ts` | `JOB_INTERVAL_MS` | Arrival deadline (attendance not confirmed in time) |
| `coverage-anonymization.job.ts` | every hour | Anonymization in batches of 200, idempotent (`anonymizedAt`) |

Each job takes a transactional advisory lock: only one run at a time, even
with several instances.

### Access

Matrix tested route by route in `test/integration/supervision-permissions.spec.ts`:
out of scope, `404` and a logged `ACCESS_DENIED` refusal; the module's administration
(`/admin/coverage/dashboard`, `/admin/coverage/export.csv`, `/admin/coverage/groups`) remains behind
`SuperAdminGuard` (`403`); since feature 011, `/admin/coverage/classes*` and `/admin/floors` are behind
`AdministrationGuard` (admin and super administrator, `403` for the others).

### Frontend (`frontend/src/features/coverage/`)

The "Surveillance" menu (named "Gardes" before feature 012; addresses unchanged, `/gardes`) is visible to admins, the super administrator and members of the
Teachers or Supervisors groups (`canSeeCoverage`, from `GET /auth/me`). Screens: admin queue
("En attente" (Pending) first, "En cours" (In progress), "Doublons" (Duplicates), "Équipe" (Team), "Terminées" (Completed)),
`TeacherRequestPage`, `EmptyClassPage`, `CreateCoveragePage`, `CoverageStatsPage`, detail with a
readable history; urgent alert with an optional sound signal (`useUrgentSound`).

## 14. Assistance for creating requests (feature 009)

Specification, plan and tasks: `specs/009-assistance-ia-demandes/`.

### Principle

The assistance **proposes**, the requester **decides**: title, category and priority proposed from
guidelines written by the super administrator; no field is filled in without a click. All
existing rules (creation rights, workflows, state machine, notifications) apply
on submission as before. No external call in this phase: providers `disabled` (default) and
`demo` (local, deterministic, refused in production).

### Module `backend/src/assist/` (layer placed after `requests`, before `coverage`)

| Element | Role |
|---|---|
| `providers/assist-providers.ts` | `SuggestionProvider` and `TranscriptionProvider` interfaces, injection tokens, factory according to `config.assist` (`disabled` → `null`); a real provider will be added here |
| `domain/demo-suggest.ts` | Demo suggestions (pure function) |
| `domain/sanitize-suggestion.ts` | Field-by-field check of the provider's response: only authorized categories and guidelines, the project's priorities, bounded lengths |
| `guidelines.service.ts` | Guidelines (audited CRUD `GUIDELINE_CHANGED`, without the text) and PostgreSQL full-text search in French (`to_tsvector('french', …)`), filtered by authorized categories, 5 results |
| `assist.service.ts` | `suggest` and `transcribe`: access control first (`ACCESS_DENIED` logged), call limit, `ASSIST_TIMEOUT_MS` deadline enforced even if the provider ignores it, signed token; application log without the text |
| `assist-rate-limiter.ts` | In-memory sliding window per user (5 min), shared by the two routes |
| `assist.controller.ts`, `admin-guidelines.controller.ts` | `POST /api/assist/suggestions`, `POST /api/assist/transcriptions`, `/api/admin/guidelines` (`SuperAdminGuard`) |

`common/assist-token.ts`: HMAC-SHA256 token (key derived from `SESSION_SECRET`) carrying the
proposed values; read by `RequestsService.create`, which writes `ASSIST_SUGGESTED` (proposed and
kept, sources) in the creation transaction. No suggestion is kept before submission.
The transcription reuses `FilesService.prepareVoice` (same checks as a voice message) and
stores neither a file nor a `File` row.

### Environment variables

`ASSIST_SUGGESTION_PROVIDER`, `ASSIST_TRANSCRIPTION_PROVIDER` (`disabled` | `demo`),
`ASSIST_TIMEOUT_MS` (1,000 to 20,000, default 15,000), `ASSIST_RATE_LIMIT` (default 10 per
5 minutes), `ASSIST_DEMO_TRANSCRIPT` (demo text). See `backend/.env.example`.
`GET /api/settings/client` exposes `assistSuggestions` and `assistTranscription`.

### Frontend

`features/assist/AssistPanel.tsx` under the fields of "Nouvelle demande" (New request) (transcription "à
vérifier" (to be checked), editable, distinct from the description); "Consignes" (Guidelines) tab
(`features/admin/GuidelinesAdminPage.tsx`); "Propositions automatiques" (Automatic suggestions) entry of the history
(`HistoryTimeline.tsx`). The token follows the request in the offline outbox.

### Migration

`0011_request_assist` (`Guideline` table, values `ASSIST_SUGGESTED` and `GUIDELINE_CHANGED`),
with `down.sql`.

### Additions from feature 010 (real connectors, similar requests)

Specification: `specs/010-assistance-fournisseurs-similaires/`.

- **Similar requests**: `assist/similar-requests.service.ts`. Full-text search in French
  on title and description (`kind = WORK`, excluding drafts, 20 candidates), then the filter
  `visibleRequestsWhere(user)` — the request list rule —, 3 results. Response of
  `POST /api/assist/suggestions`: `similar` field (reference, title, category, priority, status);
  passed to the provider reduced to title, category and priority. No migration or index.
- **Whisper connector** (`ASSIST_TRANSCRIPTION_PROVIDER=whisper`):
  `assist/providers/whisper-transcription.ts`, native `fetch` to
  `{ASSIST_WHISPER_URL}/v1/audio/transcriptions` (the school's server, OpenAI-compatible
  interface), `language=fr`, optional key; `https` required in production.
- **Claude connector** (`ASSIST_SUGGESTION_PROVIDER=claude`):
  `assist/providers/claude-suggestion.ts`, official SDK `@anthropic-ai/sdk`, model
  `ASSIST_CLAUDE_MODEL` (default `claude-opus-5-5`), structured output by JSON schema (categories and
  priorities as `enum`), text delimited by `<demande>`, server fallback `fallbacks: "default"` on
  refusal, no client retry; the response always goes through `sanitizeSuggestion`.
- **Disabled by default**: an incomplete real connector prevents the API from starting
  (`ConfigError`). Enabling them sends data outside the application and requires the school's
  decision (processing agreement, retention). The tests call no external
  service (`fetch` and SDK mocked).

### Additions of 29/10/2026 (branch `011-assistance-regles-whisper-local`): without subscription

- **Rule-based suggestions**: `ASSIST_SUGGESTION_PROVIDER=rules` plugs in the `demoSuggest` engine
  (guidelines "Priorité : …", words of the category names, first sentence as title) and the similar
  requests, **allowed in production**, with no external service or fees. `demo` remains
  refused in production (the `demo` transcription returns a fixed text).
- **Dedicated transcription deadline**: `ASSIST_TRANSCRIPTION_TIMEOUT_MS` (1,000 to 300,000 ms, default
  120,000 ms); `ASSIST_TIMEOUT_MS` (20 s at most) now concerns only the suggestions. Ceiling below
  Node's `requestTimeout` (300 s); neither the browser's HTTP client nor Caddy imposes a deadline.
- **Local Whisper over HTTPS**: `whisper` service (`speaches` 0.8.3-cpu image pinned by digest,
  `whisper` profile disabled by default, **no published port**, `whisper_models` volume); Caddy
  relays it on `https://caddy:8444`, an internal port never published, certificate from its internal authority.
  The API recognizes this authority through `ASSIST_WHISPER_CA_FILE` (default `/caddy-ca/root.crt`):
  Caddy's start script (`deploy/caddy-entrypoint.sh`) publishes the authority's root certificate, and
  only that file, to the `caddy_ca` volume, mounted read-only by the API. The API never mounts
  `caddy_data`, which holds the private keys (security audit of 2026-11-18, R01). The file is
  re-read on every call by the connector (native Node `http`/`https` transport, TLS
  verification never disabled), because Caddy starts after the API.
- **Variables** passed to the API by `deploy/docker-compose.yml` (empty values = API
  defaults); documented in `deploy/.env.example` and `backend/.env.example`.
- **Optional live test**: `backend/test/integration/assist-whisper-live.spec.ts`, skipped without
  `ASSIST_WHISPER_TEST_URL`.

---

## 15. Multi-administrator handling of work requests (feature 018)

Specification: `specs/018-multi-admin-transferts/` (spec, plan, research, data model, API contract, tasks).

### Principle

A work request of a « via l'administration » category has at most one **responsible administrator**
(`Request.adminOwnerId`, `adminOwnedAt`) — the administrator who handles it, distinct from the assigned
employee (`assigneeId`) who does the work. `adminOwnerId` null means the request is free. No role, permission
or status was added: the rules rest on the `ADMIN` role, on `CategoryManager` and on who is responsible.

| Notion | Rule | Where |
|---|---|---|
| Eligible administrator | active, role `ADMIN`, administrator of the request's category | `requests/domain/ownership.ts` |
| File commune | free requests waiting for validation, in the administrator's categories | `transfers/workspace.service.ts` |
| Who acts for the administration | the responsible administrator once the request is taken; any eligible administrator while it is free; the super administrator as before | `requests/domain/access-policy.ts` (`actorsFor`) |
| Who reads | unchanged, plus explicitly the administrators of the category (`isCategoryReader`) | same file |
| Acting is taking | an administration action on a free request makes its author responsible, in the same write | `requests/request-transitions.service.ts` |

### Module `transfers/` (after `requests/` in the layer order)

- `workspace.service.ts` — file commune, « mes demandes », counts, « prendre en charge », ownership history.
- `transfers.service.ts` — proposals (delegation, takeover request), answers, cancellation, expiry.
- `supervision.service.ts` — super administrator: all requests with their responsible administrator,
  administrators' load, all proposals, reattribution and release.
- Controllers: `admin-requests.controller.ts` and `admin-transfers.controller.ts` (`AdministrationGuard`),
  `super-admin.controller.ts` (`SuperAdminGuard`, prefix `/super-admin`).
- `requests/request-ownership.service.ts` holds the transaction helpers the existing transitions need
  (claim, history row, cancellation of a pending proposal): `requests/` cannot import `transfers/`.

### Concurrency

Every change is a conditional `updateMany` inside one Prisma transaction, the project's existing pattern:

- **Prendre en charge**: `where { status: PENDING_ADMIN_VALIDATION, adminOwnerId: null, version }`. Of two
  simultaneous calls one updates a row, the other gets `409 REQUEST_ALREADY_CLAIMED`. The version is
  incremented, so a colleague acting on a request they believed free gets the existing `409 STATE_CHANGED`.
- **Answer to a proposal**: first `RequestTransfer where { status: PENDING, recipientId }`, then
  `Request where { adminOwnerId: currentOwnerId, status not finished }`; if the second finds nothing the
  transaction is rolled back and the proposal is cancelled with its cause.
- **One pending proposal per request**: partial unique index `RequestTransfer_one_pending`, in addition to
  the service check.

### Data (migration `0029_request_admin_owner_transfers`, additive, with `down.sql`)

- `Request.adminOwnerId`, `adminOwnedAt` (CHECK: both null or both set).
- `RequestAssignment` — ownership history, append-only by trigger (`CLAIMED`, `TRANSFERRED`, `REASSIGNED`,
  `RELEASED`).
- `RequestTransfer` — proposals (`PENDING`, `ACCEPTED`, `REJECTED`, `CANCELLED` with a cause, `EXPIRED`); CHECKs
  « never to oneself » and « type consistent with the responsible administrator ».
- Seven `NotificationType` values (bell only, never push). Setting `transferResponseMinutes` (default 120).

### Notifications, real time, audit

- Notifications are written in the transaction and published after commit, as elsewhere. Once a request is
  taken, the notifications that went to all the category's administrators go to the responsible one only.
- Events (identifiers only): `request:updated` (existing) on claim, transfer accepted and reattribution;
  `transfer:updated` (new) to the author, the recipient, the responsible administrator and the super
  administrators' room.
- Audit: existing action `REQUEST_MANAGED` with `details.action` ∈ `CLAIM`, `TRANSFER_PROPOSED`,
  `TRANSFER_ACCEPTED`, `TRANSFER_REJECTED`, `TRANSFER_CANCELLED`, `TRANSFER_EXPIRED`, `OWNER_REASSIGNED`,
  `OWNER_RELEASED`. The text of a reason stays in the history and the proposal, never in the audit log.
- Job `scheduler/transfer-expiry.job.ts`: expires overdue proposals and cancels those that can no longer
  succeed (request finished, responsible administrator changed, participant no longer eligible).

### Interface

- `features/admin-workspace/` — « Espace de travail » of an administrator (`/espace`): dashboard, file
  commune, mes demandes, en cours, terminées, collaboration, mon historique.
- `features/admin/SupervisionPage.tsx` — « Supervision » section of the « Administrateur » space (super
  administrator).
- `features/requests/RequestDetailPage.tsx` — who has taken the request, « Prendre en charge », « Proposer
  une délégation », « Demander la reprise », pending proposal with its actions.
- The interface says « prise en charge par » and « à votre charge », not « responsable »: that word was the
  former name of the `ADMIN` role and `role-admin-rename.spec.ts` forbids it in API error messages.

## 16. Teachers present in the school (feature 019)

Builds on the teacher attendance by QR code (`backend/src/attendance`, table `TeacherAttendance`, one row per
teacher, class and day). Answers one question for the administration: who is in the school right now.

### Rule

- A teacher is **present** when they have at least one attendance row today that is not `ABSENT`, and no
  open departure. A teacher is **departed** when they have an open departure. Pure rule:
  `attendance/domain/presence.ts` (`presenceOf`).
- This list does not use the timetable (feature 020 computes session statuses separately, section 17). A
  teacher who has not scanned is not listed here, and is not thereby absent. A
  teacher who leaves without scanning stays listed as present until the end of the day, or until the
  administration records the departure. Both limits are stated on the screen.

### Data (migration `0030_teacher_departure`)

- Table `TeacherDeparture`: teacher, school-local day, `departedAt`, method (`QR` or `MANUAL`, existing
  enum `AttendanceMethod`), class whose QR was scanned (null for a manual entry), author, comment, and
  `returnedAt` / `returnedById`, which close the departure.
- Partial unique index `TeacherDeparture_one_open` (`teacherId`, `localDate`) where `returnedAt IS NULL`: one
  open departure per teacher and day; simultaneous scans create one row. Not expressible in
  `schema.prisma`. Rows cannot be deleted (triggers reusing `forbid_deletion()` from 0014): a departure is
  closed by a return, never removed. No enum value added.

### Routes (`/api/attendance`)

| Route | Who | Effect |
|---|---|---|
| `POST resolve` (existing) | Teacher | Now also returns `presence: { state, firstArrivalAt, departedAt }` |
| `POST depart` `{ token }` | Teacher | Second scan: records the departure at server time. 201, or 200 if already departed. 409 `ATTENDANCE_NOT_PRESENT` without an arrival today |
| `POST return` `{ token }` | Teacher | Closes the open departure. Nothing changes without one |
| `POST arrive` (existing) | Teacher | An arrival in another class after a departure closes it, in the same transaction |
| `GET present` | Admin, super administrator | `{ date, present[], departed[] }`, one line per teacher: first arrival time, last class, and the open departure |
| `POST departures` `{ teacherId, departedTime?, comment? }` | Admin, super administrator | Departure of a teacher who left without scanning; today only; audited |
| `POST departures/:id/return` | Admin, super administrator | Closes a departure; 409 `DEPARTURE_ALREADY_CLOSED` if already closed; audited |

Access checks shared by arrival and presence live in `attendance-gate.service.ts`. Other profiles get 404,
logged, as in the rest of the module.

### Real time and audit

- Event `attendance:updated` `{ teacherId, date }` (new), sent after commit to active Admin and super
  administrator accounts and to the teacher concerned, on arrival, departure, return, manual entry and
  correction. It carries no attendance data: the screens re-read by REST (`['attendance']` query keys),
  where rights are checked again. A repeated scan that changes nothing emits nothing.
- Audit: existing actions, with `details.action`: `ATTENDANCE_MANUAL` / `DEPARTURE` for a departure entered
  by the administration, `ATTENDANCE_CORRECTED` / `RETURN` for a departure it closes. Scans by the teacher
  are not audited, like arrivals: the row itself is the record.

### Screens

- `features/attendance/PresentTeachersTab.tsx`: tab « Enseignants présents » of « Surveillance » for the
  administration (`?onglet=presents`), with the count, the list of teachers who left today, and the two
  manual actions.
- `features/attendance/ArrivalPage.tsx`: the page opened by the class QR code offers the arrival, the
  departure or the return according to `presence.state`.

## 17. Teacher timetables (feature 020)

Builds on the QR attendance (lot 3) and on the presence in the school (019), without a second attendance record:
scanning is unchanged. Design documents: `specs/020-emplois-du-temps/`.

### Data (migration `0031_timetable`)

- `TimetableSeries`: a weekly pattern (teacher, class, ISO weekday, local `HH:MM` start and end, optional subject
  and room, period). It only produces sessions; its weekday never changes.
- `TeachingSession`: one dated session (teacher, class, school-local day, `startAt`/`endAt`, optional subject and
  room, `SCHEDULED` or `CANCELLED` with a mandatory reason, `detached` when edited apart from its series). Every
  reader reads this table. The grade level is the class's level, never copied.
- SQL-only, not expressible in `schema.prisma` (`prisma migrate diff` reports no drift):
  `TeachingSession_teacher_no_overlap` and `TeachingSession_class_no_overlap`, exclusion constraints
  (`btree_gist`, `tstzrange(startAt, endAt, '[)')`, only on `SCHEDULED` rows), so two administrators saving at
  the same time cannot create overlapping sessions; touching sessions are allowed. Plus `TeachingSession_range`,
  `TeachingSession_cancel_reason`, and no-delete/no-truncate triggers (`forbid_deletion()` from 0014) on both
  tables. New audit action `TIMETABLE_CHANGED`; two settings `attendanceLateThresholdMinutes` (5) and
  `attendanceToleranceMinutes` (10), threshold ≤ tolerance.

### Session status (computed, never stored)

Pure rule `attendance/domain/session-status.ts`, called by `ExpectedTeachersService` on every read, from the facts
of the day: arrivals (`TeacherAttendance`), departures and returns (`TeacherDeparture`), announced latenesses and
absences and their substitute (`CoverageDetail`, source `TEACHER_REQUEST`), empty-class declarations
(`EMPTY_CLASS`). Order: cancelled → excused (announced absence, or an `ABSENT` entry of the day) → before the
start "À venir" → a person's qualification (`ON_TIME`/`LATE` in the session's class) → presence at the start
("Présent", or "En retard" if the class was declared empty before the teacher arrived in it) → arrival during the
session ("Présent" up to the threshold, else "En retard" with minutes) → no arrival: announced lateness, class
declared empty, "Attendu" until the tolerance ends, then "Non arrivé". "Non arrivé" never writes an absence. A
named substitute gives two lines: the titular "Absence justifiée", the substitute evaluated.

### Routes

| Route | Who | Effect |
|---|---|---|
| `GET/POST /api/timetable/sessions`, `PATCH /sessions/:id`, `POST /sessions/:id/cancel` | Admin, super admin | List (≤ 31 days), create, edit a future session (detaches it), cancel (reason, ≤ 7 days back) |
| `GET/POST /api/timetable/series`, `PATCH /series/:id`, `POST /series/:id/cancel` | Admin, super admin | Weekly series (all or nothing, every conflict listed in `409 TIMETABLE_CONFLICT`), change from a date, cancel a range |
| `GET /api/timetable/mine?from&to` | Teacher | Own sessions and sessions as named substitute (≤ 14 days); no teacher parameter accepted |
| `GET /api/attendance/expected?date&teacherId&classId&status` | Admin, super admin | Lines and counts (counts ignore the status filter) |
| `POST /api/attendance/resolve`, `arrive` (existing) | Teacher | Also return `session: { current, next }` of the day, for information |

Denials: `ACCESS_DENIED` in the audit log and 404, through `AttendanceGate` (exported by `AttendanceModule`, used
by `TimetableModule`). Writes emit `timetable:updated` (no data) to active admins and the teachers concerned.

### Screens

- `/admin/emplois-du-temps` (`features/timetable/TimetableAdminPage.tsx`): by teacher or by class, week by week;
  series and session form, conflicts listed with focus, cancel dialog.
- `/emploi-du-temps` (`MyTimetablePage.tsx`): day and week views, link from the teacher home page.
- « Surveillance » → « Enseignants attendus » (`?onglet=attendus`, `ExpectedTeachersTab.tsx`): four indicators,
  filters in the address, refetched on `attendance:updated`, `timetable:updated` and every minute.
- Demo data: `db:seed:demo -- --timetable` gives a timetable to part of the teachers only (`prisma/demo/timetable.ts`).

## 18. Teacher voice home (feature 022)

A teacher on a phone records a voice message for a team (Administration, Surveillance, Femme de ménage); every
member of that team is notified; the first member who replies by voice takes the request; the others see who took
it. Since R20 (2026-12-09) supervisors get the same home, and the members of the Administration category get an
« Enseignement » button that reaches every teacher the same way. Design documents: `specs/022-accueil-enseignant-vocal/`
(contract: `contracts/rest-api.md`). Section 19 (feature 023) extends it to all staff and to groups and persons.

### Routing mode `BROADCAST`

- New value of `Category.routingMode` (next to `DIRECT`, `VIA_ADMIN`, `PEER`). A broadcast category is always circuit A,
  manual assignment, never closed by an administrator (`closureMode` is not `MANAGER`), no final validation. Its
  `closureMode` and `autoCloseAfterMinutes` are otherwise ignored: only « Clôturer » ends a request (below). Its
  recipients (`CategoryRecipient`) are the members.
- The flag is copied into `Request.rulesSnapshot.broadcast` at creation: a later change of the category does not change
  requests in progress. Everything below reads the snapshot, never the live category.
- Submission (`RequestsService.create`): voice required (cap `min(120, voiceMaxSeconds)` s), optional target (section 19), title and
  priority set by the server (`NORMAL`, never changeable afterwards: no `CHANGE_PRIORITY`), any `description` dropped,
  `422 NO_CATEGORY_MEMBERS` if nobody else is a member. The request is `SENT` with no assignee; each active member
  except the requester gets `VOICE_REQUEST_NEW`. Broadcast categories are never offered by the classic « Nouvelle
  demande » form (`GET /api/categories`) nor by the assistant: they cannot be submitted with a recipient.
- Rights (`requests/domain/access-policy.ts`): `isBroadcastMember` (active, current recipient, not the requester) and
  `broadcastView` give `FULL` (content, voice, thread) or `SUMMARY` (requester, category, times, taker; no audio, no
  thread). While nobody has taken the request every member is `FULL`; once taken, only the taker is. A super administrator is
  always `FULL`, read-only (023). Audio
  (`GET /api/files/:id`) has its own check mirroring `FULL`. The read-only consultation of administrators on `DIRECT`
  and `PEER` categories does not extend to broadcast ones, and no administrator is ever a `MANAGER` actor on a broadcast
  request, even if its category later moves to `VIA_ADMIN`.

### Atomic takeover

`BroadcastTakeoverService.replyAndTake` (`POST /api/requests/:id/reply-and-take`): inside one transaction, a single
conditional `UPDATE … WHERE status = 'SENT' AND assigneeId IS NULL` decides the taker (state-machine action `TAKE`:
`SENT → ACCEPTED`); the voice reply
message and the history events are written in the same transaction. Under
PostgreSQL READ COMMITTED the second concurrent writer waits for the first commit, re-reads the row and matches 0 rows:
it gets `409 REQUEST_ALREADY_TAKEN` (taker and time in `details`), or `409 STATE_CHANGED` if the request was cancelled
instead. A resend of the winner's `clientId` is idempotent (`200`). No `version` condition, so an unrelated change
(priority…) never rejects the first responder. After commit: `VOICE_REQUEST_TAKEN` to the teacher, `request:updated` to
the teacher and all members, `message:new` to the teacher and the taker. The loser's uploaded file stays provisional and
is removed by the orphan-files job. Every other transition of a broadcast request (cancellation…) also sends
`request:updated` to all members.

### The discussion stays open after the takeover (023, D7, replaces R18)

- `applyAction(…, 'TAKE')` returns one step, `SENT → ACCEPTED` (actor `MEMBER`). No deadline runs afterwards
  (`NO_DEADLINE`), so an open discussion is never late. `START` is not offered on a broadcast request.
- The requester and the taker go on writing in the thread. Either may `CLOSE` (transitions `T20-*`, from `ACCEPTED` or
  `IN_PROGRESS`); nothing closes the request automatically. `closureMode` / `autoCloseAfterMinutes` are ignored and
  `AutoCloseJob` still only closes `DONE` requests.
- A broadcast request never passes through `DONE`: the daily « completed » series of the dashboard also counts its
  `CLOSED` event.
- Notifications at the takeover: `VOICE_REQUEST_TAKEN` to the requester. Later messages use `MESSAGE_NEW`, which is shown
  in the application but not pushed to a locked phone (existing rule).
- Requests taken under R18 stay `CLOSED`; the screens show « Prise en charge » for both.

### Notifications and push

- New `NotificationType`s `VOICE_REQUEST_NEW` and `VOICE_REQUEST_TAKEN`; fifth push category `voiceRequests`
  (`push/domain/push-category.ts`), on by default per account (`NotificationPreference.voiceRequests`), sent whatever the
  priority, inside the usual push window. `REQUEST_NEW` is not reused: its rule would change the existing categories.
- Their payload (`push/domain/push-payload.ts`, still `v: 1`) adds the category name, a person's name (`who`) and the
  duration (`seconds`). This is a deliberate exception to the 014 rule « never a person's name » (D6); it is recorded in
  `specs/014-notifications-push-preferences/contracts/push-payload.md` and `docs/notifications-push.md`. `sw.js` composes the
  text and falls back to the type label if a field is missing.

### Home buttons, setting and command

- `Category.homeButton` (`HomeButton`: `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING`, `TEACHING` since R20), nullable and
  unique, editable only for broadcast categories (admin « Catégories » form).
- **Audience (R20)**: `backend/src/common/voice-home.ts` is the single place that decides an account's buttons
  (`voiceHomeAudience`, pure; `voiceHomeButtonsOf`, reads the Administration membership): every active
  account but `PARENT` → `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING` (023); active recipient of the active broadcast
  category holding `ADMINISTRATION`, any role but `PARENT` → also `TEACHING`. It feeds three places:
  `MeResponse.voiceHomeButtons` (`auth.controller.ts`), `GET /api/categories/home-buttons` (only the caller's buttons,
  with `available`: category active, broadcast, at least one other active member, caller allowed to create), and
  `RequestsService.create` (a broadcast category with a `homeButton` outside the caller's buttons → `403 FORBIDDEN`;
  without a button: unchanged).
- Setting `teacherVoiceHomeEnabled` (default `true` since R19, « Réglages »; the e2e stack sets it to `false`), exposed by
  `GET /api/settings/client`; since R20 it affects every account with buttons (before: `EMPLOYEE` teachers only).
  `MeResponse.voiceRequestMember` tells whether the account is a member of an active broadcast category (« Demandes
  vocales » menu entry, push invitation card).
- Command `npm run -w backend categories:accueil-vocal` (`backend/src/cli/teacher-voice-categories.ts`; production:
  `node dist/cli/teacher-voice-categories.js`) creates the four categories if no category holds the button. Idempotent,
  never modifies an existing row; « Enseignement » is created with the active teachers as members, the other members are
  chosen in the admin screen. The demo seed creates the same four, with plausible members.
- Data: migrations `0034_voice_broadcast` and `0035_voice_teaching_button` (additive, each with `down.sql`; prerequisites
  in the file headers; roll back 0035 before 0034).

### Screens (`frontend/src/features/voice-home/`)

- `/`: `VoiceHome` (greeting, the account's buttons from `Me.voiceHomeButtons`) replaces the account's home when the
  setting is on and the list is not empty (`features/home/access.ts`, `hasVoiceHome`): all staff
  (teachers and supervisors get their #188 home back when the setting is off; an `ADMIN` keeps « Mes demandes »,
  « Espace de travail » and « Administrateur » in the menu; a super administrator finds the dashboard at
  `/tableau-de-bord`). The header QR icon is for teachers and supervisors only. `/vocal/:button`
  (`VoiceButtonScreen`): the groups page (section 19), or for `enseignement` (`TEACHING`)
  `VoiceRecordScreen`, full screen in the category colour, recording starts on mount, « Envoyer » / « Annuler »; a failed
  send keeps the audio and offers « Réessayer », network failures go to the existing outbox (same `clientId`).
- `/demandes/:id` renders `BroadcastRequestView` for broadcast requests: « Ma demande » (requester), « Nouvelle demande »
  with « Répondre en vocal » (member, `ReplyAndTakeButton`), « Prise en charge par … à … » (other members). Push links
  are unchanged. `/demandes/vocales`: `VoiceRequestsPage`, members and super administrator.
- End-to-end test: `e2e/voice-home.spec.ts` at 360×760 and 390×844 on the Pixel 7 and iPhone 13 profiles (WebKit uses
  `e2e/support/fake-media-recorder.ts`); it prepares and then restores the categories and the setting through the API.
  Not covered by automated tests: real phone microphone and playback, real push delivery (VAPID keys are empty in E2E),
  lock-screen display, iOS home-screen install.

## 19. Groups and profiles of the voice home (feature 023)

A tap on Administration, Surveillance, Femme de ménage or Enseignement (since 2026-12-11) opens a page with the
category's groups and people; the voice
message goes to the whole category, one group or one person. Design and contract: `specs/023-groupes-profils-vocal/`.

- **Groups**: `EmployeeGroup.homeButton` (migration `0036_group_home_button`, nullable, not unique) links the groups of
  the account form to a category. These groups give no rights: `isTeacher` / `isSupervisor` only come from `systemKey`,
  and system groups cannot be linked. Being in a group is not enough to be in the category: only members who are also recipients
  of the category are listed (`GET /api/categories/home-buttons/:button/directory`), never the caller.
- **Target**: `RequestsService.broadcastTarget` turns `groupId` or `recipientId` into the list of people, frozen in
  `Request.rulesSnapshot.audience`. Absent key: whole category. The audience only narrows membership, in three places
  that must stay equivalent: `isBroadcastMember` (`domain/access-policy.ts`), `addressedTo` (`domain/visibility.ts`, SQL)
  and `RequestPolicyLoader.broadcastMemberIds` (notifications, realtime).
- **Rollback**: `0036` `down.sql` refuses while a request has an `audience`, because older code would ignore it and open
  the message to the whole category.
- **People of a group**: chosen in the account form, on « Groupes », or on the category page (`GroupDialog`), which sends
  `addToCategory`: the people also become recipients of the category, in the same transaction (audit `CATEGORY_CHANGED`).
- **Super administrator**: the only role that creates or changes groups (`SuperAdminGuard`, audit `GROUP_CHANGED`), and
  reads every sent voice request without being able to reply, unless a recipient.
- **Default groups**: four per category, none for « Enseignement », created by `categories:accueil-vocal` and the demo
  seed (`categories/category-defaults.ts`, `HOME_GROUPS`) only if the category has none.
- **Screens**: `VoiceCategoryPage` (one component for the four categories; the 022 full-screen recorder is removed), `VoiceMessageBar` (first tap records, second
  tap sends; one instance per recipient, so changing recipient discards the recording), `GroupDialog`. If the chosen
  person or group disappears, the page never falls back to a wider audience. The outbox keeps the target.
- **End-to-end test**: `e2e/voice-groups.spec.ts`, teacher, supervisor and super administrator at 390 and 320 px, and
  an Administration member on « Enseignement ».
