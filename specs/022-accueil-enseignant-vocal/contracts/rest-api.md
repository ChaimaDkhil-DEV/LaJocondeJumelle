# API contract — 022 Teacher voice home

> Changed by the [contract of 023](../../023-groupes-profils-vocal/contracts/rest-api.md): target of a message, status after
> `reply-and-take`, super administrator's view, audience of the buttons.

Base `/api`. Session cookie authentication as everywhere; modifying requests carry the application `Origin`. Errors
use the existing envelope (`{ error: { code, message, details? } }`). Every route checks rights on the server; a
request the caller may not read is a `404 NOT_FOUND` (with the usual `ACCESS_DENIED` audit entry). Every route
below is covered by the route permission matrix.

A **broadcast request** is a work request whose category has `routingMode = 'BROADCAST'`; the flag is copied into
`rulesSnapshot.broadcast` at creation, so a later change of the category does not change requests in progress.

New error codes (in bold) and existing ones used here:

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | field errors in `details.fields` (e.g. `voiceFileId`) |
| **`NO_CATEGORY_MEMBERS`** | 422 | the category has no active member other than the requester |
| **`REQUEST_ALREADY_TAKEN`** | 409 | another member took the request first; `details: { takenBy: { id, displayName }, takenAt }` |
| `STATE_CHANGED` | 409 | the request is no longer `SENT` for another reason (e.g. the teacher cancelled it) |
| `NOT_FOUND` | 404 | unknown id, no right, former or deactivated member, non-broadcast request |

## `POST /api/requests` — sending to a broadcast category

Same route and body as for any request (`{ clientId, categoryId, voiceFileId, … }`), with these rules when the
category is `BROADCAST`:

- `voiceFileId` is **required** (a voice file uploaded beforehand by the caller, still provisional); missing →
  `400 VALIDATION_ERROR` on `voiceFileId` (« Enregistrez un message vocal. »).
- The voice is capped at `min(120, voiceMaxSeconds)` seconds, plus the 2 s tolerance of the upload; longer, or of
  unknown duration → `400 VALIDATION_ERROR` on `voiceFileId` (« Message vocal trop long (2 minutes au plus). »).
- `recipientId` must be absent (`422 RECIPIENT_NOT_ALLOWED`); `asDraft` is refused (`400`, field `asDraft`).
- **R20**: if the category has a `homeButton`, that button must be one of the caller's buttons
  (`MeResponse.voiceHomeButtons`, below), otherwise `403 FORBIDDEN` (the code of the « cannot create in this category »
  check), nothing written. A teacher outside the Administration category cannot send to « Enseignement »; a member of
  the Administration category has the four buttons (« Administration » reaches the other members, never the sender). A broadcast
  category without a `homeButton` keeps the previous rule (`canCreateInCategory` only). A resend of an already created
  `clientId` still returns `200` with the existing request (checked first).
- `title` is optional and defaults to `Message vocal — <category>` (120 characters at most); `priority` is forced
  to `NORMAL` and can never be changed afterwards (`CHANGE_PRIORITY` is never in `allowedActions`;
  `PATCH /api/requests/:id/priority` → `403 FORBIDDEN`). A `description` is ignored (stored `null`).
- No active member other than the requester → `422 NO_CATEGORY_MEMBERS`. A requester who is also a member is never
  notified of, nor allowed to take, their own request.
- `201` with the `RequestDetail`, status `SENT`, no assignee. Resending the same `clientId` returns `200` with the
  existing request (unchanged). Every member receives a `VOICE_REQUEST_NEW` notification and a realtime
  `request:updated`.
- Broadcast categories are not listed by `GET /api/categories` (the classic « Nouvelle demande » form) and are never
  sent to nor proposed by the assistant (`/api/assist/*`): they are reached only through
  `GET /api/categories/home-buttons`.

## `POST /api/requests/:id/reply-and-take`

A member answers by voice; if they are the first, the request is theirs. Body `{ voiceFileId: uuid, clientId: uuid }`
(voice uploaded beforehand through `POST /api/files`; `clientId` makes a resend idempotent). Same duration cap as
above (`400` on `voiceFileId`).

Decided by one conditional write (`UPDATE … WHERE status = 'SENT' AND assigneeId IS NULL`), in a transaction with the
reply message and the history events; not keyed on `version`. The same write closes the request (decision R18, below).

| Status | Body | When |
|---|---|---|
| `201` | `RequestDetail` (status `CLOSED`, caller as assignee, `allowedActions: []`, `canWriteInThread: false`) | the caller took it |
| `200` | `RequestDetail` | the caller already took it and resends the same `clientId` (idempotent: still one message) |
| `409 REQUEST_ALREADY_TAKEN` | `details: { takenBy: { id, displayName }, takenAt }` | another member was first; the loser's file stays provisional (removed by the orphan-files job) |
| `409 STATE_CHANGED` | — | the request left `SENT` without being taken (cancelled…) |
| `404` | — | not readable by the caller, not an active member of the category, the requester themselves, or not a broadcast request |

On success the requester receives `VOICE_REQUEST_TAKEN`; the requester and every member receive `request:updated`;
the requester and the taker receive `message:new`.

## The takeover closes the request (decision R18, replaces R17)

A broadcast request has the simplest lifecycle: `SENT` → `CLOSED` at the takeover.

- The conditional write above sets, in one statement: status `CLOSED`, `assigneeId` (the caller), `assignedAt`,
  `acceptedAt` and `closedAt` (all = the takeover instant), `autoCloseAt: null`, no deadline (`currentStage`,
  `currentDueAt`, `warnAt`, `overdueStage` cleared), `version + 1`. `doneAt` stays `null`: nothing was « Terminée ».
- History: `STATUS_CHANGED` `SENT → ACCEPTED` (the taker) then `ACCEPTED → CLOSED` (system), and `ASSIGNED`. The only
  notification is `VOICE_REQUEST_TAKEN` to the teacher (no `CLOSED` notification).
- `takenAt` (list item and `409 REQUEST_ALREADY_TAKEN`) is still `acceptedAt`.
- Afterwards nobody has an action (`allowedActions: []`) and the thread is read-only (`canWriteInThread: false`), for
  the teacher and the taker alike. « Ma demande » shows « Prise en charge » / « {agent} s'occupe de votre demande. »; the
  other members' summary and « Demandes vocales » show « Prise en charge par … à … ».
- For a `BROADCAST` category, `closureMode` and `autoCloseAfterMinutes` are ignored: they are still validated by the
  admin form (no `MANAGER`), but never applied. The auto-close job only closes `DONE` requests, as before 022.
- No administrator is a `MANAGER` actor on a broadcast request, even if its category later moves to `VIA_ADMIN`.
- Every transition of a broadcast request (takeover, cancellation…) sends `request:updated` to the teacher, the taker
  and every member.

## Reads

### `GET /api/requests?broadcast=true|false`

New filter: `true` keeps only broadcast requests, `false` drops them. Combined with the usual visibility, it never
widens it. Absent: unchanged.

### List item `RequestSummary.takenAt`

Broadcast requests only (key absent for the others): ISO 8601 instant of the takeover (`acceptedAt`, else
`assignedAt`); `null` while untaken. Part of the summary every member may see.

### `GET /api/requests/:id` — `RequestDetail.broadcastView`

Broadcast requests only (key absent for the others): `'FULL'` or `'SUMMARY'`.

| Who | Before takeover | After takeover |
|---|---|---|
| Requester | `FULL` | `FULL` |
| Member who took it | — | `FULL` |
| Other active member | `FULL` (read, listen, reply) | `SUMMARY` |
| Super administrator who is not a member of the category | `SUMMARY` | `SUMMARY` |
| Administrator not a member, other accounts, inactive member | `404` | `404` |

A super administrator who is an active member of the category is a member like any other: `FULL` before the takeover,
then `FULL` if they took it, `SUMMARY` otherwise.

`SUMMARY` carries requester, category, times, status and assignee only: `description` is `null`, `voice` is `null`,
no thread, no attachment, `unreadCount` 0. The voice file itself (`GET /api/files/:id`) has its own check (same rule
as `FULL`): `404` for anyone else, super administrator included.

### `GET /api/categories/home-buttons`

Any authenticated account. Since R20, **only the caller's buttons** (`MeResponse.voiceHomeButtons`), in the order
`ADMINISTRATION`, `SURVEILLANCE`, `CLEANING`, `TEACHING`; an empty array for an account without a voice home (before R20:
always the three first entries, whoever the caller):

```ts
Array<{ button: 'ADMINISTRATION' | 'SURVEILLANCE' | 'CLEANING' | 'TEACHING'; categoryId: string | null; available: boolean }>
```

`available` is true when the linked category exists, is active, is `BROADCAST`, the caller may create requests in it,
and it has at least one active member other than the caller. Otherwise the button is shown disabled
(« Pas encore disponible »). `categoryId` is `null` when no category holds the button.

### `GET /api/auth/me` — `MeResponse.voiceRequestMember`

`boolean`: the account is an active recipient of an active work category in broadcast mode. Drives the
« Demandes vocales » menu entry and the push invitation card.

### `GET /api/auth/me` (and `POST /api/auth/login`) — `MeResponse.voiceHomeButtons` (R20)

`Array<'ADMINISTRATION' | 'SURVEILLANCE' | 'CLEANING' | 'TEACHING'>`, in display order, computed by the server:

| Account | Buttons |
|---|---|
| `EMPLOYEE` in the Teachers or Supervisors group | `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING` |
| Active recipient of the active broadcast work category whose `homeButton` is `ADMINISTRATION` (any role but `PARENT`) | `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING`, `TEACHING` |
| Both | the four |
| Anyone else (cleaning staff, administrator or super administrator outside that category, parent) | `[]` |

The interface shows the voice home when this list is not empty and `teacherVoiceHomeEnabled` is on; it draws exactly
these buttons (disabled until `home-buttons` answers). The same list gates `home-buttons` and the creation rule above.
`isTeacher` / `isSupervisor` keep their meaning (menus, scan).

## Administration (super administrator)

- `POST` / `PATCH /api/admin/categories`: `routingMode: 'BROADCAST'` forces `circuit: 'A_DIRECT'` and
  `assignmentMode: 'MANUAL'`; `closureMode: 'MANAGER'`, a B circuit, an automatic assignee and a final validation are
  refused (`400 VALIDATION_ERROR` on the field). The other closure modes are accepted but have no effect: the takeover
  closes a broadcast request (R18). New optional field `homeButton: 'ADMINISTRATION' | 'SURVEILLANCE' |
  'CLEANING' | 'TEACHING' | null` (`TEACHING`, « Enseignement », since R20), allowed only with `BROADCAST` (field `homeButton`), unique across categories
  (« Ce bouton est déjà relié à la catégorie {nom}. »). `homeButton` is returned by `GET /api/admin/categories`.
  `PUT /api/admin/categories/:id/recipients` chooses the members as for any category.
- Setting `teacherVoiceHomeEnabled` (boolean, default `true` since R19 of 2026-12-08): `PUT /api/admin/settings { teacherVoiceHomeEnabled }`,
  read by `GET /api/admin/settings` and, for every account, `GET /api/settings/client`. Since R20 it affects every
  account with a non-empty `voiceHomeButtons` (before: accounts of the Teachers group with the `EMPLOYEE` role).
- Command (no route): `npm run -w backend categories:accueil-vocal` — in production
  `node dist/cli/teacher-voice-categories.js` — creates the missing categories « Administration », « Surveillance »,
  « Femme de ménage » (broadcast, no member, linked to their button) and, since R20, « Enseignement » (`TEACHING`), whose
  members at creation are the active users of the active Teachers group. Idempotent; never changes an existing row (nor
  its members: teachers added later are added by hand in « Catégories »).

## Notifications

- New `NotificationType`s `VOICE_REQUEST_NEW` (each member) and `VOICE_REQUEST_TAKEN` (the requester).
- New notification preference `voiceRequests` (boolean, default `true`) in `GET` / `PATCH /api/notifications/preferences`
  (profile › Notifications), the fifth push category. Sent whatever the priority, inside the usual push window.
- Push payload: see `specs/014-notifications-push-preferences/contracts/push-payload.md` (022 exception).
