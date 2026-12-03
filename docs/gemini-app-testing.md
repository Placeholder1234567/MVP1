# Synthetic Gemini testing in the actual Guad app

This opt-in transport connects the root SvelteKit app's existing Lomi draft,
section revision, follow-up routing and supervisor summary procedures to the
Gemini Developer API. It does not create a separate test UI. The existing
authorization, rate limits, grounded goal references, proposal review, Use,
note saving and signature steps remain in place.

## Local setup

Use a synthetic demo database only. In the repository root `.env`, retain the
existing local database, PowerSync and Auth emulator settings and add:

```dotenv
LOMI_PROVIDER=gemini
GEMINI_API_KEY=your-local-key
LOMI_GEMINI_MODEL=gemini-3.5-flash-lite
GOOGLE_CLOUD_PROJECT=demo-guad
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
```

The model above is the one used in the owner's initial experiment; access and
free-tier eligibility must be checked for the actual key's project. The app
cannot inspect billing or impose a dollar cap. Do not enable billing for this
experiment. Never commit `.env`, paste the key into chat or use real care data.

If the existing root app is already working, restart its dev server with:

```sh
node --env-file=.env node_modules/vite/bin/vite.js --host 127.0.0.1
```

This explicitly loads the server-only settings. Open the localhost URL printed
by Vite, sign in with one of the synthetic demo accounts shown on the login
screen, and open Lomi for a demo person. This is the root app, not `mvp/`.

For a fresh local root app, Node 24.12+, Docker and the Auth emulator's Java
runtime are prerequisites. Follow `CLAUDE.md` to install dependencies, start
the local Postgres/PowerSync/Mailpit services, apply migrations and seed the
synthetic agency with the Auth emulator running. These are local operator
steps; this change does not provision or deploy a cloud environment.

## Walk through the caregiver workflow

1. In Lomi, choose a synthetic person and shift note. Type: "Did not eat lunch.
   Drank 120 mL at 14:05. Evening staff reported a fall. I did not witness it."
2. Generate the draft. Compare every section with the observations: lunch must
   remain uneaten, 120 mL and 14:05 must be unchanged, and the fall must remain
   second-hand. Check that no cause, injury or follow-up was invented.
3. Request a section revision: "Correction: the drink was 150 mL, not 120 mL."
   Check Now/Proposed; apply or discard explicitly. Verify that unrelated facts
   remain intact and undo restores the previous accepted text.
4. Add a follow-up through Lomi's existing chat, review its proposed section
   changes, and check that manually edited text and goal scores stay intact.
5. Resolve or explicitly keep vague-word flags. Use the draft in the note,
   review it there, then separately save/sign. Inspect the supervisor review
   using the synthetic supervisor account. A generated draft is not a signed
   or approved record.
6. Test the remaining fictional cases from `tests/fixtures/lomi-observations.ts`.
   Preserve errors and omissions; do not mark a case passed just for returning
   JSON. Repeat important cases before drawing reliability conclusions.

## Limits and regression evidence

The owner's first standalone ten-case run returned top-level fields in five
responses and a nested `sections` object in five. All ten requests finished;
that is not ten passing evaluations. The untrusted-instruction case omitted
both observations, and the non-ASCII case inferred participation from "Staff
recorded café time". Simple exact-phrase hints also flagged acceptable changes
in capitalization or subject wording. Manual meaning review remains necessary.

The Gemini transport now sends an explicit JSON schema for each operation and
rejects incomplete provider output. Runtime validation still rejects unexpected
shapes. An all-empty generated draft falls back to the original local sorting
instead of replacing observations with empty sections. Structured output does
not establish factuality, correct categorization or clinical suitability.

Gemini mode requires an explicit provider, a demo-* project and a loopback Auth
emulator; it stays disabled for GUAD_E2E browser tests. A key by itself does not
enable it. Provider failures return the existing labeled fallback, without
automatic retries or exposing raw provider errors. Vertex remains the default.

This does not connect Gemini audio or configure Chirp: voice still requires the
existing STT_RECOGNIZER. Test typed drafting/edit/review first. Phone viewport
and physical-device voice/storage testing remain separate acceptance work.
No live Gemini call, browser execution or database execution by Codex is claimed.

## Dependency gate encountered during validation

The first PR347 core CI job stopped at the unchanged production audit before
lint/types/unit execution. The December 3 snapshot reported nine production
records (seven moderate, two critical), superseding the older November snapshot.
The critical records were cross-spawn 7.0.6 and websocket-driver 0.7.5.

The follow-up lock-only update selects cross-spawn 7.1.2, websocket-driver 0.8.3
and its websocket-extensions dependency 0.3.0. Every existing parent range
admits these versions; package.json and all other lock nodes are unchanged.
No forced resolution, parent downgrade, audit threshold or CI budget changed.
This is remediation of the reported package versions, not evidence of an
exploitable Guad path or a waiver of the remaining findings.

The follow-up local audit reports seven moderate production records with no
high/critical records. The full audit reports 32 records (29 moderate, three
high, no critical); the high records are @sveltejs/kit, tar and ws. They remain
unresolved and are not waived by the passing production-audit threshold.
