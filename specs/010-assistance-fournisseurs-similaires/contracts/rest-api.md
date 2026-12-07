# REST API: real providers and similar requests (010)

## POST /api/assist/suggestions (extended)

Access, limit, errors and body unchanged (spec 009). `200` response: added field `similar`
(always present, possibly empty).

```json
{
  "suggestion": { "...": "unchanged" },
  "sources": [],
  "noGuideline": false,
  "token": "…",
  "similar": [
    {
      "id": "…",
      "reference": "D-2026-000042",
      "title": "Photocopieuse du 1er étage en panne",
      "categoryName": "Photocopies",
      "priority": "HIGH",
      "status": "IN_PROGRESS"
    }
  ]
}
```

`similar`: at most 3, only work requests visible to the user, excluding
drafts. No additional field (neither description nor people).

## Outgoing requests (real connectors, disabled by default)

### Whisper (the school's server)

`POST {ASSIST_WHISPER_URL}/v1/audio/transcriptions`, `multipart/form-data`:
`file` (audio/mp4), `model`, `language=fr`, `response_format=verbose_json` (was `json`
before the QA audit of 2026-12-04, M5), `vad_filter=true` (audit m6: silence and noise alone are removed
before decoding, instead of relying on a server default), and `prompt` when there is a vocabulary
(audit m5, below). Header `Authorization: Bearer {ASSIST_WHISPER_API_KEY}` if the key
is defined. Expected response: `{ "text": "…", "segments": [{ "text", "avg_logprob", "compression_ratio",
"start", "end" }, …] }`. Any other case: `ASSIST_UNAVAILABLE`.
- With readable segments, the transcription is the text of the segments, minus subtitle credits that
  Whisper invents on noise (« Sous-titres réalisés par la communauté d'Amara.org », « Sous-titrage
  ST' 501 », « Sous-titrage Société Radio-Canada »). It is **uncertain** when such a credit was
  removed, when the duration-weighted mean `avg_logprob` is below −0.4 (−0.5 before the vocabulary,
  which raises the scores), or when a segment has a `compression_ratio` above 2.4.
- `prompt` (audit m5): « Vocabulaire : a, b, c. », at most 600 characters, cut between two items,
  without duplicates. Items, in this order: the school's words (`rez-de-chaussée`, `CDI`, `salle des
  professeurs`), the display names of the recipients the user may choose in their creatable
  categories (same rules as the form), then the names of those categories. Sent to the school's
  Whisper server only, never logged.
- Without segments, or with incomplete segments: `text` alone, never uncertain.

### Claude (Anthropic Messages API, via the official SDK)

Beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`, model `ASSIST_CLAUDE_MODEL`,
`output_config.format` of type `json_schema`:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["title", "categoryId", "priority", "reason", "missing", "sourceIds"],
  "properties": {
    "title": { "type": ["string", "null"] },
    "categoryId": { "enum": ["<ids of the allowed categories>", null] },
    "priority": { "enum": ["NORMAL", "MEDIUM", "HIGH", "URGENT", null] },
    "reason": { "type": ["string", "null"] },
    "missing": { "type": "array", "items": { "type": "string" } },
    "sourceIds": { "type": "array", "items": { "type": "string" } }
  }
}
```

Content sent: request text (between `<demande>`), allowed categories (id, name),
allowed guidelines found (id, title, text), similar requests (title, category,
priority). The `null` values are removed before `sanitizeSuggestion`.
