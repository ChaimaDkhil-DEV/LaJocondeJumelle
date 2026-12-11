# Feature Specification: Groups and profiles page of the voice home (Groupes et profils de l'accueil vocal)

**Feature Branch**: `023-groupes-profils-vocal`

**Created**: 2026-12-10

**Status**: Approved by the user on 2026-12-10, with U7 and U8 added

**Input**: User description (summary): a tap on Administration, Surveillance or Femme de ménage opens a page of that
category: groups on the left, profiles on the right, and a bar at the bottom that records and sends a voice message
to the whole category, one group or one person. Only the super administrator creates and renames groups, enforced by
the server. Three mock-ups (Administration, Surveillance, Femme de ménage) supplied in the conversation.

## Intent

Today a voice message from the home (022) always reaches the whole category. The sender must be able to see who is in
the category and address only the right group or person.

## Decisions by the user (2026-12-10)

- **U1** Membership is chosen when the super administrator creates the employee's account: category **and** group.
  ~~No member picker is added to the new page.~~ Revised by U9.
- **U2** The voice home is for all staff, never for parents. The buttons depend on the role as decided on 2026-12-09
  (022, R20).
- **U3** ~~« Enseignement » stays as it is, with its current recording screen.~~ Revised on 2026-12-11: « Enseignement »
  has the same groups and profiles page as the three other categories, with no default group. Who sees the button is
  unchanged (R20: recipients of the Administration category).
- **U4** Only the super administrator sees « + Groupe » and « Nom »; the server enforces it; changes apply to everyone.
- **U5** The connected user is never listed as a recipient.
- **U6** After sending, « Message envoyé ✓ »; changing the recipient resets the button.
- **U7** A reply no longer closes the discussion: it shows who replied, that is, who took charge. Replaces 022 R18.
- **U8** The super administrator sees all statistics and listens to all voice messages. Replaces « super admin: no audio »
  in 022 D5.
- **U9** (2026-12-10, after the merge of #196) When the super administrator creates a group from the category page, they
  also assign its people there. The account form still works.

## Approaches

**Groups.** (A, chosen) Reuse `EmployeeGroup`, the « Groupes » field of the account form, and link a group to a home
category. The form, the CSV import, the « Groupes » page, the super-admin guard and the audit already exist (U1).
(B) A separate group model per category: a second « group » field to fill for each employee. Rejected: contradicts U1.
Rights are safe with A: `isTeacher` / `isSupervisor` come only from `systemKey`, which these groups do not have.

**Audience of a message.** (A, chosen) Freeze the recipients' ids in the request's existing `rulesSnapshot`. Every
access check already reads that snapshot. (B) A `RequestRecipient` table: an extra join to load in each access check,
and a missed one would open the audio. (C) Recompute from the group: someone added later could hear old messages.

## Design

### D1 — Data (migration `0036_group_home_button`, with `down.sql`)

`EmployeeGroup.homeButton HomeButton?` (nullable, indexed, **not** unique). Null: the group does not appear on the
page, as for Enseignants, Surveillants and every existing group. System groups are refused by the server. `TEACHING` is
accepted since U3 was revised.
Group names stay unique across the school.

Default groups, created by `categories:accueil-vocal` and by the demo seed, never by the migration:

| Category | Groups |
|---|---|
| Administration | Direction, Secrétariat, Comptabilité, Vie scolaire |
| Surveillance | Cour et entrée, Premier étage, Deuxième étage, Salles d’examen |
| Femme de ménage | Salles de classe, Sanitaires, Bureaux, Espaces extérieurs |
| Enseignement | none: the super administrator creates them (decision of 2026-12-11) |

The command creates a category's defaults only if no group is linked to it, so a renamed group is not recreated. If a
name is already used, the existing group is left untouched and reported; the super administrator links it
on the « Groupes » page (D4).

### D2 — Who is listed

- Profiles of a category: its active recipients (`CategoryRecipient`), without the caller and without parents.
- Members of a group: its members who are **also** recipients of the category. Being in a group never adds someone to
  a category, because Administration membership gives the « Enseignement » button.
- An employee may belong to several groups (existing model) and then appears in each. Without a group: only in « Tous ».
- The text under the name is the « Fonction » (`jobTitle`), nothing if empty. Photo or initials: `UserAvatar`.

`GET /api/categories/home-buttons/:button/directory` →
`{ categoryId, groups: [{ id, name, memberIds }], profiles: [{ id, displayName, jobTitle }] }`. Only for a button the
caller has, `TEACHING` included; otherwise 404.

### D3 — Sending to a group or a person

`POST /api/requests` accepts, for the four categories linked to a button, at most one of `groupId` and the existing `recipientId`.
Neither: the whole category, as today.

- The server computes the audience (D2 rules). Group of another category, inactive group, person outside the category,
  or oneself: refused. Empty audience: `422 NO_CATEGORY_MEMBERS`.
- `rulesSnapshot.audience: string[]` is written only for a targeted message. Absent: whole category.
- A targeted message is visible, audible, notified and takeable only by people in `audience` who are still active
  recipients of the category. Another member gets 404, and it is not in their lists, counters or realtime events.
- Places to restrict: `isBroadcastMember`, `broadcastMemberIds` (creation, transitions, takeover), and the SQL
  equivalent `visibleRequestsWhere`.
- The first voice reply takes charge, including when the message was sent to one person (022 D2). What follows: D7.
- The super administrator reads every message, targeted or not: D8.
- Generated title: « Message vocal — Administration · Direction » or « … · Samir Ben Salah ».
- The outbox keeps the target, so a later resend never widens the audience.

### D4 — Managing groups (super administrator)

- « + Groupe » asks for a name and, optionally, the people (U9), and creates a group linked to the category. « Nom »
  renames the selected group and is disabled on « Tous ».
- « Choisir les personnes », shown for a selected group, edits the people of an existing group. Builder's call: the default
  groups are created empty and need the same thing.
- People are chosen among all active staff, those of the category first. Builder's call: someone outside the category is
  added to it in the same transaction (`addToCategory`), otherwise they would not appear in the group; the window says so
  before saving, since they then receive the messages sent to « Tous » and, for Administration, get « Enseignement ».
  Removing someone from a group never removes them from the category.
- Existing routes `POST` / `PATCH /api/admin/coverage/groups` (`SuperAdminGuard`, audit `GROUP_CHANGED`), extended:
  optional `homeButton`; `memberIds` optional on `PATCH` so that a rename cannot overwrite members.
- « Groupes » page: new field « Catégorie de l’accueil » to link an existing group.
- Account form: when a chosen group belongs to a category that is not chosen, a message says so and offers to add it.

### D5 — Who has the home (revises 022 R20)

- Every active account except parents: Administration, Surveillance, Femme de ménage.
- Recipients of the Administration category: also « Enseignement ».
- Super administrator: the dashboard moves to its existing menu entry `/tableau-de-bord`.
- The setting `teacherVoiceHomeEnabled` still switches everyone back to the previous homes.
- A button stays « Pas encore disponible » while its category has nobody else, except for the super administrator, who
  can open the page of any linked, active category to prepare its groups.

### D6 — Page

One component, `/vocal/administration`, `/vocal/surveillance`, `/vocal/cleaning` and, since U3 was revised,
`/vocal/enseignement`; it replaces the full-screen recorder, which is removed.

- Header in the category colour, back arrow, title. Left: « Tous » then groups, with counts; selected = solid, others =
  light tint with an outline. Right: two-column grid. Each column scrolls vertically on its own.
- A tap on a profile selects it as the only recipient; a second tap returns to the selected group or « Tous ». Choosing
  a group clears the selected person.
- Bar: « Envoyer à : Tous les groupes | Groupe X | Nom », then « Message vocal ». First tap records (red,
  « Enregistrement… touchez pour envoyer » and the elapsed time); second tap sends; then « Message envoyé ✓ ».
- Changing the recipient while recording discards the recording. The choice is locked while sending. Each message has
  its own `clientId`.
- At the limit (120 s or the school's lower setting) or after an interruption, recording stops and nothing is sent
  until the user taps. Microphone help, « Réessayer » and the outbox are kept from 022.
- Empty group: « Aucune personne dans ce groupe », button disabled.
- Colours from the request: `#0A12BC`, `#A8420C`, `#86288F` (two tokens change slightly, on the home too).
- From 320 px without horizontal scrolling: the clipped profiles and horizontal scrollbar of the mock-ups are not
  reproduced. Targets ≥ 44 px, text contrast ≥ 4.5:1, selection exposed to screen readers, keyboard use.
- French and English texts.

### D7 — The discussion stays open after the reply (U7, every broadcast category, « Enseignement » included)

- `TAKE` goes `SENT → ACCEPTED` and stops there. Everyone who may see the request reads « Prise en charge par … à … ».
- The sender and the person who took charge go on exchanging in the request's existing thread. Other members keep the
  summary without audio or thread, as in 022.
- Nothing closes it automatically and no completion deadline runs, so an open discussion never becomes « en retard ».
- The sender or the person who took charge **may** end it with « Clôturer » (`ACCEPTED` or `IN_PROGRESS → CLOSED`). This
  is the builder's call (with a confirmation, since nothing reopens it): without it, discussions would stay « en cours » for ever in the statistics. « Commencer » is not
  offered on a voice request.
- Requests already closed by R18 stay closed.

### D8 — Super administrator (U8)

- Full view of every sent broadcast request: voice, thread, files. Read-only: they reply only if they are a recipient.
- « Demandes vocales » is in their menu and lists all of them, with « Écouter » when they cannot reply.
- Parents' and class-cover voice messages: already accessible to the administration, unchanged. Unsent drafts and
  recordings stay private to their author.
- Statistics: the dashboard already counts voice requests. The daily « completed » curve also counts a closed voice
  request, which never passes through « Terminée ».
- `ADMIN` accounts that are not recipients still see nothing.
- Purpose (constitution IV): supervision of the service by the school's management. Retention is unchanged.

## Out of scope

Deleting groups from the page, choosing several people, text messages, changes to parents.

## Verification (tests first)

- **Backend unit**: audience of the home per role; access policy for a targeted message (sender, targeted, other member,
  taker, super administrator, person removed from the category); takeover keeps the request open; closing by sender or taker.
- **Backend integration**: directory without the caller; targeted person hears and takes; another member gets 404 on
  the request, audio, thread and takeover, and nothing in lists; refused targets; teacher, supervisor and admin get 403
  when creating or renaming a group; rename keeps members; command run twice; route-permission matrix; whole-category
  messages unchanged; exchanges after the takeover; super administrator listens to a targeted message but cannot write;
  dashboard counts; `down.sql`.
- **Frontend**: filtering, selection, recorder states, reset, failure and outbox with target, super-admin-only buttons.
- **E2E, mobile emulation** (390 × 844 and 320 px): teacher, supervisor and super administrator on the three categories,
  an Administration member on « Enseignement », with a simulated microphone, plus axe checks.
- **Not testable here**: real phones, real microphones, real push delivery.

## Deployment

Backup, migration `0036`, then `node dist/cli/teacher-voice-categories.js` to create the default groups. Then assign the
existing employees to the groups, from their account or the « Groupes » page: until then they appear only in « Tous ».
Before deploying, look for voice requests taken before R18 (2026-12-08) that still have a deadline; they would be reported
late: `SELECT "id", "reference" FROM "Request" WHERE "rulesSnapshot" @> '{"broadcast": true}' AND "status" IN ('ACCEPTED',
'IN_PROGRESS') AND "currentDueAt" IS NOT NULL;`

All staff get the voice home on deployment, unless the setting is switched off first.
