# API contract — 023 Groups and profiles of the voice home

Changes to the contract of [022](../../022-accueil-enseignant-vocal/contracts/rest-api.md). Everything not listed here
is unchanged.

## `GET /api/categories/home-buttons` and `MeResponse.voiceHomeButtons`

Every active account except parents gets `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING`; active recipients of the
Administration category also get `TEACHING`. For a `SUPER_ADMIN`, `available` is true for the first three even when the
category has no other member, as long as it is linked, active and broadcast.

## `GET /api/categories/home-buttons/:button/directory` (new)

`200 { categoryId, groups: [{ id, name, memberIds }], profiles: [{ id, displayName, jobTitle }] }`

- `profiles`: active recipients of the category, without the caller and without parents.
- `groups`: active groups linked to the button; `memberIds` only contains ids present in `profiles`.
- `404 NOT_FOUND`: unknown button, button the caller does not have, or no linked category. `TEACHING` is served like
  the others since 2026-12-11 (U3 revised).

## `POST /api/requests` — target of a voice message

For a category linked to one of the four buttons, the body accepts at most one of `groupId` and `recipientId`. Neither:
the whole category.

| Status | When |
|---|---|
| `400 VALIDATION_ERROR` on `groupId` | both fields, or a group that is unknown, inactive or of another category |
| `422 RECIPIENT_NOT_ALLOWED` | the person is not an active recipient of the category, or is the caller |
| `422 NO_CATEGORY_MEMBERS` | nobody to reach in the group or the category |

The recipients are frozen in `rulesSnapshot.audience` (absent: whole category). Anyone else in the category gets `404` on
the request, its audio, its thread and `reply-and-take`, and does not see it in any list. `assigneeId` stays null until
somebody replies. Title: `Message vocal — <category> · <group or person>`.

## `POST /api/requests/:id/reply-and-take`

The request becomes `ACCEPTED`, not `CLOSED`. The requester and the taker go on writing in
`/api/requests/:id/messages`. `CLOSE` is in `allowedActions` of both; nothing closes the request automatically and no
deadline runs after the takeover. `assigneeUnavailable: true` is added to the detail when the taker's account has been
deactivated: the sender is told to close and send again.

## Notifications

A super administrator who is a recipient gets `VOICE_REQUEST_NEW` like any member.

## Super administrator

`broadcastView` is `FULL` for every sent broadcast request (audio, thread, files), read-only unless they are a recipient:
`canWriteInThread` is false and `TAKE` is absent. Drafts of other people stay invisible.

## `POST` and `PATCH /api/admin/coverage/groups` (super administrator only, `403` otherwise)

- `homeButton`: `ADMINISTRATION`, `SURVEILLANCE`, `CLEANING` or null. Refused (`400`) on the Enseignants and Surveillants
  groups.
- `memberIds` is optional on `PATCH`: without it, the members do not change.
- `addToCategory` (optional boolean): `memberIds` also become recipients of the category linked to the group's
  `homeButton`, in the same transaction; nobody is ever removed from it. Audit: `CATEGORY_CHANGED` in addition to
  `GROUP_CHANGED`. `400` if the group has no linked category or if a parent account is added.
