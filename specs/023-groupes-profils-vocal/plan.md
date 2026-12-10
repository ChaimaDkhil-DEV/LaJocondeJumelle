# Groups and profiles page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Send a voice message to a category, a group or one person from a groups/profiles page, and keep the discussion open after the reply.

**Architecture:** `EmployeeGroup.homeButton` links a group to a home category. A targeted message freezes its audience in `Request.rulesSnapshot.audience`, read by the existing access policy. One React page serves the three categories.

**Tech Stack:** NestJS 11, Prisma 6 / PostgreSQL, React, MUI, TanStack Query, Jest, Vitest, Playwright. No new dependency.

**Spec:** `specs/023-groupes-profils-vocal/spec.md`

## Global Constraints

- Failing test first (constitution I). French UI texts through `t()`, with their English translation.
- Migration `0036` with `down.sql`, written in one go; never edit an applied migration.
- Parents never appear, never get the page. No horizontal scroll from 320 px, targets ≥ 44 px, text contrast ≥ 4.5:1.
- Colours `#0A12BC`, `#A8420C`, `#86288F`. Full lint and audit before any commit.

## Review Focus

1. A member outside the audience opens the link of a targeted message: 404, no audio (Task 3).
2. A group emptied between opening the page and sending: clear refusal, never sent to everyone (Tasks 3, 6).
3. A message kept in the outbox is resent later: same target (Task 6).
4. Changing the recipient while recording: the recording is discarded, never sent to the new person (Task 6).
5. Renaming a group while someone edits its members: members kept (Task 2).

### Task 1: Discussion stays open; super administrator listens (D7, D8)

**Files:** `backend/src/requests/domain/request-state-machine.ts`, `domain/access-policy.ts`, `broadcast-takeover.service.ts`, `dashboard/dashboard.service.ts`; tests `request-state-machine-broadcast`, `access-policy-broadcast`, `broadcast-closure`, `broadcast-takeover`, `broadcast-visibility`, `admin-dashboard`.

**Produces:** `TAKE` → `to: 'ACCEPTED'`, one step; `CLOSE` from `ACCEPTED`/`IN_PROGRESS` by `REQUESTER` or `ASSIGNEE` when `rules.broadcast`; `broadcastView(superAdmin) === 'FULL'` outside drafts.

- [x] Tests: steps of TAKE; CLOSE actors; no START on broadcast; super admin FULL, `canWriteInThread` false; no deadline after takeover; both sides post after takeover; daily completed counts a closed voice request
- [x] Run, see them fail; implement; run, see them pass

### Task 2: Groups linked to a category (D1, D4)

**Files:** `schema.prisma`, `migrations/0036_group_home_button/{migration,down}.sql`, `coverage/coverage.dto.ts`, `coverage/coverage-admin.service.ts`, `categories/category-defaults.ts`, `cli/teacher-voice-categories.ts`, `prisma/seed-demo.ts`, `prisma/demo/school-data.ts`.

**Produces:** `EmployeeGroup.homeButton: HomeButton | null`; `GroupDto { name; memberIds; active?; homeButton? }`, `UpdateGroupDto` with `memberIds?`; `HOME_GROUPS: Record<'ADMINISTRATION'|'SURVEILLANCE'|'CLEANING', readonly string[]>`; `ensureHomeGroups(prisma): Promise<{ created: string[]; taken: string[] }>`.

- [x] Tests: create with `homeButton`; rename without `memberIds` keeps members; `TEACHING` and system groups refused; 403 for teacher, supervisor, admin; command twice, name already taken; migration down
- [x] Run, fail; implement; run, pass

### Task 3: Directory and targeted sending (D2, D3)

**Files:** `categories/categories.{controller,service}.ts`, `requests/requests.{dto,service}.ts`, `requests/request-policy.loader.ts`, `requests/request-transitions.service.ts`, `requests/broadcast-takeover.service.ts`, `domain/{access-policy,visibility,request-state-machine}.ts`; new test `backend/test/integration/voice-groups.spec.ts`, `route-permission-matrix.spec.ts`.

**Produces:** `RulesSnapshot.audience?: string[]`; `broadcastMemberIds(categoryId, requesterId, audience?, client?)`; `GET /api/categories/home-buttons/:button/directory`; `CreateRequestDto.groupId?`.

- [x] Tests: the integration list of the spec, for a group and for one person
- [x] Run, fail; implement; run, pass

### Task 4: Home for all staff (D5)

**Files:** `backend/src/common/voice-home.ts`, `categories/categories.service.ts`, `frontend/src/features/home/access.ts`, `frontend/src/app/AppLayout.tsx`; tests `voice-home-audience` (unit, integration), frontend navigation tests.

- [x] Tests: every non-parent role gets three buttons, Administration members four; super admin opens an empty category; menu entry « Demandes vocales »
- [x] Run, fail; implement; run, pass

### Task 5: Administration screens (D4)

**Files:** `frontend/src/features/coverage/{adminApi.ts,GroupsAdminPage.tsx}`, `frontend/src/features/admin/UserFormDialog.tsx`, tests beside the existing ones.

- [x] Tests: « Catégorie de l’accueil » saved; account form warns and adds the missing category
- [x] Run, fail; implement; run, pass

### Task 6: The page (D6)

**Files:** create `frontend/src/features/voice-home/{VoiceCategoryPage,VoiceMessageBar,GroupNameDialog}.tsx`; modify `voice-home/api.ts`, `useSendVoiceRequest.ts`, `VoiceRecordScreen.tsx`, `requests/api.ts`, `design/tokens.ts`, `app/routes.tsx`, `i18n/en/*`; test `frontend/tests/voice-home/voice-category-page.test.tsx`.

**Consumes:** the directory (Task 3) and group routes (Task 2).

- [x] Tests: filter, select, deselect, reset, two-tap sending with the right target, failure then retry, outbox target, buttons for the super admin only, axe
- [x] Run, fail; implement; run, pass

### Task 7: Discussion and list screens (D7, D8)

**Files:** `frontend/src/features/voice-home/{BroadcastRequestView,VoiceRequestsPage}.tsx` and their tests.

- [x] Tests: the sender can answer after the takeover; « Écouter » for the super admin
- [x] Run, fail; implement; run, pass

### Task 8: End-to-end, documentation, full checks

**Files:** `e2e/voice-home.spec.ts`, new `e2e/voice-groups.spec.ts`, `docs/ARCHITECTURE.md`, `specs/022-*/spec.md` (superseded notes), `specs/023-*/contracts/rest-api.md`.

- [x] Teacher, supervisor and super administrator on the three categories in mobile emulation, with screenshots
- [x] Lint, type checks, backend, frontend, audit; one independent review of the branch
