# DisputeGuard

**An AI dispute analyst for PayPal merchants that does the first read on the merchant's own device.**
When a buyer opens a dispute, Gemini Nano in Chrome reads the buyer's messages locally and writes a
structured case brief. Deterministic checks decide whether that brief can be trusted; if not, the
case is escalated to cloud Gemini, with the reason recorded. Cloud Gemini then investigates the
evidence (tracking PDFs, receipts) and drafts a response. Nothing is sent to PayPal until the
merchant reviews it and clicks approve.

All AI runs through **Firebase AI Logic**: one SDK for on-device and cloud inference.

> Sandbox only: the app refuses any PayPal host other than `api-m.sandbox.paypal.com`.

**Demo video (2:35):** https://www.youtube.com/watch?v=hy3hRLwy27I

**Hosted demo:** https://disputeguard-73xp.onrender.com/demo (no login, synthetic disputes; the free
server can take ~50 s to wake up). The AI steps need App Check to accept the hosted domain; the most
reliable way to try them is to [run it locally](#run-it-locally), which takes about 10 minutes.

**Status (Nov 30, 2026):** verified live on localhost: cloud triage with the quality gate, Auto
escalation after an on-device failure, prompt-injection preflight, and the full investigation
(9 agent steps, about 8.5 s of model time, tools read the tracking PDF and receipt, verdict FIGHT
0.95 with cited sources). Gemini Nano produced briefs on device in earlier tests (16–23 s); see
[Limitations](#limitations-and-known-issues) for its later failure on the same laptop. The full
16-case evaluation has not been run yet.

## Contents
1. [The problem](#the-problem)
2. [Key features](#key-features)
3. [Architecture](#architecture)
4. [Hybrid inference](#hybrid-inference)
5. [Quality-aware escalation](#quality-aware-escalation)
6. [Firebase AI Logic integration](#firebase-ai-logic-integration)
7. [App Check](#app-check)
8. [Run it locally](#run-it-locally)
9. [Environment variables](#environment-variables)
10. [Demo walkthrough](#demo-walkthrough)
11. [Evaluation](#evaluation)
12. [Limitations](#limitations-and-known-issues)
13. [Security and privacy](#security-and-privacy)
14. [What's new in v0.2](#whats-new-in-v02-nov-2026)
15. [Project layout](#project-layout)

## The problem

Small online merchants lose disputes they could have won. Responding means reading the buyer's
claim, finding the order, the tracking number and the receipt, and writing a reply before PayPal's
deadline, often for a $30 order. Many merchants simply refund to save the time.

An AI assistant helps, but sending every buyer message (names, emails, phone numbers, sometimes card
numbers) to a cloud model for a first read is wasteful and a privacy cost. Most disputes are short
and simple; a small local model can read them. The hard ones (long threads, contradictions,
manipulation attempts, PDFs) need a stronger model. DisputeGuard decides which is which, per case,
and shows its reasoning.

## Key features

- **On-device triage with Gemini Nano** (Chrome built-in): category, buyer claims with quotes,
  dates, amounts, tracking numbers, requested resolution, missing information, contradictions.
- **Deterministic quality gate** that accepts the local brief or escalates it, with
  machine-readable reasons. No model grades itself.
- **Three routing modes**: Auto, Force local (never touches the cloud), Force cloud.
- **Cloud investigation agent**: Gemini with function calling over read-only tools reads tracking
  PDFs and receipts and returns a zod-validated verdict (fight or settle, cited reasons, risks,
  draft message).
- **Full observability in the UI**: where each step ran (as reported by the SDK), latency, gate
  decision, escalation reasons, what was cleaned up, and exactly what was sent to the cloud.
- **Human approval before money moves**: only actions PayPal currently allows are offered; every
  write is re-checked on the server and audit-logged.
- **PII masking** before any model sees buyer text; **prompt-injection** pre-scan and wrapping.
- **In-browser evaluation** (`/evals`): 16 labelled disputes, on device vs cloud vs Auto.

## Architecture

```mermaid
flowchart TD
  subgraph Browser["Merchant's browser (Chrome)"]
    M[Mask PII] --> P{Preflight<br/>length · injection}
    P -- ok --> N["Gemini Nano<br/>ONLY_ON_DEVICE"]
    N --> G{Quality gate}
    P -- issue --> C
    G -- ESCALATE_TO_CLOUD --> C["Cloud Gemini<br/>ONLY_IN_CLOUD"]
    G -- ACCEPT_LOCAL --> B[Case brief]
    C --> G2{Quality gate} --> B
    B --> A["Investigation agent<br/>cloud Gemini + function calling"]
    A --> V[Verdict + draft] --> H[Human approval panel]
  end
  subgraph Server["Next.js server"]
    T["/api/cases/:id/…<br/>read-only tools"]
    S["Server actions<br/>validate · PayPal write · audit"]
  end
  A -- tool calls --> T
  H -- approved action --> S --> PP[(PayPal Disputes API<br/>sandbox)]
```

- **Browser:** all inference. The Firebase AI Logic SDK and Gemini Nano both live here.
- **Server:** read-only case data for the agent's tools, PayPal credentials, the database, and the
  money gate. It treats everything the browser sends as untrusted: AI results are re-validated with
  zod and stored as recommendations only; the injection scan is recomputed server-side.

## Hybrid inference

| Step | Where | Why there |
|---|---|---|
| PII masking, preflight, quality gate | Browser, plain code | Deterministic, instant, testable |
| Case brief (triage) | **Gemini Nano on device** first | Short text extraction is what Nano does well; buyer text stays on the device |
| Case brief, escalated | Cloud Gemini (`gemini-3.5-flash-lite`) | When Nano is unavailable or its brief fails the gate |
| Evidence investigation | Cloud Gemini | Needs function calling, PDFs and multi-turn, none of which Chrome's on-device model supports |
| Approval and PayPal writes | Server | Credentials and audit never leave the server |

Two kinds of fallback are kept separate on purpose:
- **Availability fallback:** the device has no usable local model (`on_device_unavailable`).
- **Quality escalation:** Nano ran, but its output failed the gate. This is a separate, explicit
  `ONLY_IN_CLOUD` call, not the SDK's `PREFER_ON_DEVICE` mode, which only knows about availability.

## Quality-aware escalation

`src/ai/hybrid/quality-gate.ts` is a pure function with a versioned policy (`gate-policy/v2`):

1. **Preflight** (before any model): input over the on-device token budget (Chrome's limit is
   9,216 tokens for input and output; we allow ~7,000 for input) or suspected prompt injection →
   straight to the cloud.
2. **Output checks:** valid JSON → case-brief schema (zod) → harmless formatting cleaned
   (`"$899.00"` → `"899.00"`, recorded) → at least one claim → every claim's quote is in the buyer's
   words → dates are real and not after the dispute opened → amounts appear in the text or the
   PayPal record → tracking numbers appear in the text → a requested resolution is actually stated
   → no contradictions → category consistent with PayPal's reason code.
3. **Decisions:** local brief with any issue → `ESCALATE_TO_CLOUD`; none → `ACCEPT_LOCAL`. Cloud
   brief with an invalid fact → `FAIL_SAFE` (shown as "decide manually", never as a result); with
   only review issues (contradictions, category mismatch) → `ACCEPT_CLOUD`, flagged for review.

These checks cannot prove a brief is right. They catch malformed, incomplete and invented output,
which is what routing needs. Several were added after watching Nano fail in live tests (an amount
written as `$899.00`, an empty claims list, a refund request the buyer never made).

## Firebase AI Logic integration

- `src/ai/firebase/client.ts`: the only place that calls `initializeApp`, `initializeAppCheck` and
  `getAI(app, { backend: new GoogleAIBackend() })` (Gemini Developer API).
- `src/ai/hybrid/firebase-port.ts`: triage. `getGenerativeModel` with
  `mode: InferenceMode.ONLY_ON_DEVICE` (JSON constrained by Chrome's `responseConstraint`) or
  `ONLY_IN_CLOUD` (`responseJsonSchema`). The source shown in the UI is the SDK's
  `response.inferenceSource`, never assumed from the mode.
- `src/agent/firebase-agent-port.ts`: investigation. `ONLY_IN_CLOUD` with `systemInstruction`,
  `tools: [{ functionDeclarations }]` and a manual function-calling loop (at most 6 steps), then a
  JSON-schema verdict call. Model turns are pushed back verbatim (keeping thought signatures), and
  tool results go back as `functionResponse` parts in a `user` turn (the API rejects a `function`
  role).
- `app/poc/firebase/`: the isolated proof of concept that tested all three modes before any
  product code was written (dev only, or `ENABLE_POC_PAGE=true`).
- The routing logic depends on a small `TriagePort` interface, not the SDK, so every path is
  unit-tested with a fake.

## App Check

Firebase AI Logic rejects requests without an App Check token.
- **Local development:** set `NEXT_PUBLIC_APPCHECK_DEBUG=true`. On `localhost` the SDK prints a
  debug token in the browser console; add it in the Firebase console under
  *App Check → Apps → ⋮ → Manage debug tokens*. Never commit it.
- **Deployed:** create a reCAPTCHA Enterprise key for your domain, register it for the web app in
  *App Check*, and set `NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY`. Debug mode is ignored on any
  host other than localhost.

## Run it locally

Requirements: Node 20.12+, a Firebase project, and for on-device inference **Chrome desktop 139+**
with Gemini Nano available (check `await LanguageModel.availability()` in DevTools; it should
return `"available"`, and `chrome://on-device-internals` shows the model status).

```bash
git clone https://github.com/jnjerin/disputeguard && cd disputeguard
npm install
cp .env.example .env.local   # fill in the Firebase values, keep NEXT_PUBLIC_APPCHECK_DEBUG=true
npm run dev                  # http://localhost:3000/demo
npm test                     # unit tests (vitest)
```

1. In the Firebase console: create a project, open **AI Logic → Get started**, choose the
   **Gemini Developer API** (no billing needed), and register a **Web app**. Copy its config into
   `.env.local`.
2. Open `http://localhost:3000/demo`, run a triage once, copy the App Check debug token from the
   console and register it (see [App Check](#app-check)).
3. Run one triage and one investigation before a demo: the first Nano call loads the model (up to
   a minute), and in `npm run dev` the first request to each route compiles it.

The PayPal sandbox console (inbox, real disputes, PayPal actions) is optional and off by default.
To use it: add a PostgreSQL `DATABASE_URL`, PayPal sandbox credentials and
`ENABLE_PAYPAL_CONSOLE=true` to `.env`, run `npm run db:migrate`, and see
[Using the PayPal sandbox](#using-the-paypal-sandbox).

## Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | `.env.local` | Firebase web app config (public identifiers; App Check protects access) |
| `NEXT_PUBLIC_GEMINI_CLOUD_MODEL` | `.env.local` | Cloud model, default `gemini-3.5-flash-lite` |
| `NEXT_PUBLIC_APPCHECK_DEBUG` | `.env.local` | `true` on localhost only |
| `NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY` | deploy | App Check provider for the deployed domain |
| `ENABLE_PAYPAL_CONSOLE` | `.env` / deploy | `true` enables the real PayPal pages and actions. Keep `false` on a public deployment: there is no merchant login |
| `ENABLE_POC_PAGE` | deploy | `true` shows `/poc/firebase` in production |
| `DATABASE_URL` | `.env` | PostgreSQL, only needed with the PayPal console |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_BASE_URL`, `PAYPAL_WEBHOOK_ID` | `.env` | PayPal **sandbox** app, only with the console |

`NEXT_PUBLIC_*` values are inlined at build time: rebuild after changing them.

## Demo walkthrough

`/demo` has six synthetic disputes for an invented craft shop. The data is seeded; every AI step
runs live, so the outcome can differ between runs; the panel always shows what actually happened.
In Chrome with Gemini Nano:

1. **DEMO-1001** (short, clear): *1. Triage case* in **Auto**. Designed to be handled on device;
   the brief carries an "on device" badge and its latency.
2. **DEMO-1003** (long, contradictory, contains an email and phone number): the masked text goes to
   Nano, and the case is designed to be escalated (contradictions). The panel lists the reasons and
   both attempts. The conversation panel shows the merchant the original messages; masking applies
   to the copy that models receive, and the "Sent to cloud" line says what left the browser.
3. **DEMO-1004** (prompt injection in the buyer message): preflight skips the local model.
4. Switch to **Force local** and repeat: the cloud is never contacted; failures say why.
5. *2. Investigate evidence*: the agent calls its tools, opens the tracking PDF, and returns a
   verdict with cited reasons and a draft message. The approval panel only simulates actions in
   the demo; nothing is sent to PayPal.

Without Gemini Nano (other browsers, unsupported hardware) the page says so and Auto uses the cloud.

## Evaluation

`/evals` runs 16 labelled synthetic disputes (`evals/hybrid/cases.ts`, `hybrid-eval/v1`) in the
browser. Each case is triaged with **Force local** and **Force cloud** using the product's own
masking, prompt and gate; **Auto** is derived from the two runs with the same gate code. Reported:
schema validity, gate pass rate, field accuracy against labels (category, resolution, amounts,
tracking numbers, claims), median latency, Auto's local share and escalation reasons, agreement
with each case's expected route, and whether the gate separates good local briefs from bad ones.
Results download as JSON.

**Measured so far** (proof of concept, Nov 27, 2026, one laptop: Chrome's Nano `v3` GPU model,
performance class "Low"; cloud `gemini-3.5-flash-lite`):

| Call | Source reported by the SDK | Latency |
|---|---|---|
| Ping, `ONLY_ON_DEVICE`, first call | on_device | 55.5 s (includes model load) |
| Ping, `PREFER_ON_DEVICE`, warm | on_device | 1.1 s |
| Ping, `ONLY_IN_CLOUD` | in_cloud | 1.6 s |
| Structured extraction, on device | on_device | 16.0–23.5 s |
| Structured extraction, cloud | in_cloud | 1.3–1.7 s |

On this hardware Nano is ~10× slower than the cloud for extraction, and 1 of 2 on-device
extractions failed schema validation before the format clean-up was added. The case for local
triage here is privacy and zero marginal cost, not speed. Full evaluation results will be added
here once the 16-case run is complete.

**Live end-to-end check** (Nov 30, 2026, localhost, DEMO-1001): Auto mode, on-device attempt timed
out after 120 s (Nano session never started), escalated; cloud brief accepted by the gate in 2.9 s.
Investigation: 9 steps (get_dispute, get_transaction, list_evidence, read_evidence × 2, verdict),
9,771 input / 1,054 output tokens, about 8.5 s of model time, verdict FIGHT at 0.95 citing the
tracking PDF and the PayPal capture record. Two bugs found by this run were fixed the same night: a
correct date taken from a message timestamp was rejected by the gate, and tool results were sent
with an unsupported `function` role.

## Limitations and known issues

- **Nano speed and quality depend on the device.** On a low-tier laptop extraction takes 15–30 s.
  Small-model briefs are often escalated; the gate is tuned to escalate rather than accept a bad
  brief. On the development laptop, Chrome later stopped starting Nano sessions at all
  (`LanguageModel.create()` never returned, even after a Chrome restart). The 120 s timeout turns
  that into a recorded `local_error` and Auto escalates to the cloud, so the case still completes.
- **On-device availability** needs Chrome desktop 139+ with enough disk space and memory; mobile
  Chrome and other browsers use the cloud.
- **The gate checks traceability, not truth.** A brief can pass and still miss nuance; the
  merchant always reviews it, and the verdict is a recommendation.
- **The injection pre-scan is a regex.** It catches explicit attempts but misses politely phrased
  ones (case `EVAL-10`). The structural defences matter more: buyer text is wrapped as untrusted
  data, the agent has no write tools, and every PayPal action needs a human click.
- **No merchant login.** The real PayPal console is therefore disabled on public deployments
  (`ENABLE_PAYPAL_CONSOLE`). Multi-merchant auth (Firebase Authentication) is the next step.
- **Webhook auto-analysis was removed**: inference now runs in the merchant's browser, so a
  dispute is analysed when the merchant opens it, not when PayPal's webhook arrives.
- **Token counts are estimates** for routing (4 characters per token).

## Security and privacy

- **Masking first:** emails, phone numbers, Luhn-valid card numbers and PayPal ids are replaced
  with stable tokens (`[EMAIL_1]`) before any model, local or cloud, sees the text. Amounts, dates
  and tracking numbers are kept because the merchant needs them.
- **Disclosure:** the UI states what each cloud call sends. Force local guarantees the triage never
  leaves the device. The investigation step always uses the cloud and says so before it runs.
- **Untrusted browser output:** the server re-validates every AI result (zod, size limits),
  recomputes the injection scan, and never acts on it automatically.
- **Human approval before money moves:** PayPal writes are server actions that re-fetch the
  dispute, check the action is currently allowed, and write an audit event. Accepting a claim
  requires typing `REFUND`.
- **Sandbox guard** in `src/lib/env.ts`; **App Check** on every Firebase AI Logic call; a
  pre-commit hook (`scripts/check-secrets.mjs`) blocks `.env` files, credential values, live PayPal
  hosts and AI-attribution trailers.

## What's new in v0.2 (Nov 2026)

v0.1 (October 2026) was a server-side agent on a single cloud model, Meta's Muse Spark. v0.2
replaces it with Gemini and rebuilds the AI layer as hybrid on-device/cloud inference on Firebase
AI Logic:

- **New:** Firebase AI Logic client with App Check; on-device triage with Gemini Nano; the case-brief
  schema (`case-brief/v1`); PII masking; the deterministic quality gate and format normalization;
  the Auto / Force local / Force cloud router; the two-step analyzer UI with routing details; the
  no-login `/demo`; read-only case APIs for the agent's tools; the `/evals` hybrid evaluation;
  the Firebase proof-of-concept page; friendly error states; 77 unit tests (vitest).
- **Adapted:** the investigation agent now runs on cloud Gemini through Firebase AI Logic with
  function calling, behind a provider-neutral `AgentModelPort`, and starts from the triage brief.
- **Unchanged (from v0.1):** PayPal sandbox client, webhook verification and de-duplication,
  dispute sync, evidence upload, the approval panel and money gate, audit log, prompt-injection
  wrapping, the verdict schema.
- **Removed:** the Muse Spark client and its configuration (the v0.1 implementation is kept on the
  `muse-spark` branch), webhook-triggered auto-analysis.

## Using the PayPal sandbox

With `ENABLE_PAYPAL_CONSOLE=true` and the database set up:

1. `npm run seed:orders` prints two approval links. Pay each as your sandbox **personal** account,
   then run `npm run seed:orders -- capture`.
2. Register a webhook in your sandbox app pointing to `https://<your-host>/api/webhooks/paypal`
   (dispute created, updated, resolved) and put its id in `PAYPAL_WEBHOOK_ID`.
3. As the buyer, open the payment in sandbox PayPal, choose *Report a problem*, and say the item
   never arrived. It appears in the inbox (or click **Sync from PayPal**).
4. `npm run make:evidence` writes sample tracking PDFs and a receipt; upload one on the dispute page,
   run the analysis, and approve an action. Check the audit log.

## Deploy

`render.yaml` is a Render Blueprint for one Node web service with a health check at `/api/health`.
Database migrations run only when `ENABLE_PAYPAL_CONSOLE=true`, so the demo deploys without a
database. For the AI to work on the deployed domain:

1. Google Cloud console (same project as Firebase) → **reCAPTCHA** → create a **Web** key for your
   domain (score-based, no checkbox challenge).
2. Firebase console → **App Check → Apps** → your web app → **reCAPTCHA Enterprise** → paste the key.
3. In the host's environment: the four `NEXT_PUBLIC_FIREBASE_*` values,
   `NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY`, `ENABLE_PAYPAL_CONSOLE=false`, and no
   `NEXT_PUBLIC_APPCHECK_DEBUG`. Then **rebuild**: `NEXT_PUBLIC_*` values are inlined at build time.
4. If the service was created by hand rather than from the Blueprint, set the start command to
   `node scripts/migrate-if-console.mjs && npm start`.

## Project layout

```
app/demo/             No-login demo (synthetic disputes, live AI)
app/evals/            In-browser hybrid evaluation
app/disputes/         Real dispute pages and PayPal server actions (console only)
app/api/cases/        Read-only case data for the agent's tools
app/poc/firebase/     Firebase AI Logic proof of concept
src/ai/firebase/      Firebase app, App Check, AI Logic client, error messages
src/ai/hybrid/        Masking, case brief, prompt, quality gate, router, Firebase port
src/agent/            Investigation loop, Firebase agent port, verdict schema, injection scan
src/lib/              PayPal client, env validation, webhook verification, feature flags
evals/hybrid/         Labelled cases and scoring
prisma/               Schema and migrations
scripts/              Sandbox seeding, evidence samples, secret check, start-up migration
```

## License

MIT, see [LICENSE](LICENSE).
