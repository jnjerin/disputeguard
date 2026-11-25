"use client";
/**
 * PURPOSE
 * Browser side of the Firebase AI Logic proof of concept (/poc/firebase).
 *
 * WHAT IT TESTS (each result row records mode, inferenceSource, measured latency, output, error)
 * A. ONLY_ON_DEVICE   : Gemini Nano through Firebase AI Logic. Must never use the cloud.
 * B. ONLY_IN_CLOUD    : cloud Gemini through Firebase AI Logic.
 * C. PREFER_ON_DEVICE : the SDK's own availability fallback; we record which source answered.
 * D. Structured extraction: a short dispute message, JSON-constrained on both sources, then zod.
 * E. Malformed output: hand-written bad JSON run through the same zod schema, to prove that
 *    invalid output is rejected instead of being treated as a case brief.
 *
 * Latency is measured here with performance.now() around generateContent; inferenceSource comes
 * from the SDK response (`response.inferenceSource`). Nothing is invented or cached.
 */
import { useState } from "react";
import { getGenerativeModel, InferenceMode, type HybridParams } from "firebase/ai";
import { z } from "zod";
import { CLOUD_MODEL, getFirebaseAI } from "@/ai/firebase/client";

type Mode = (typeof InferenceMode)[keyof typeof InferenceMode];

type Row = {
  at: string;
  test: string;
  mode: Mode | "zod-only";
  ok: boolean;
  source: string | null;
  ms: number | null;
  output: string;
  error: string | null;
};

/** Minimal POC extraction contract. The product schema (CaseBriefV1) will be richer. */
const Extraction = z.object({
  category: z.enum(["item_not_received", "not_as_described", "unauthorized", "billing_or_duplicate", "other"]),
  purchaseDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")]),
  deliveryDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")]),
  amount: z.union([z.literal(""), z.string().regex(/^\d+(\.\d{1,2})?$/, "amount must be a plain number")]),
  currency: z.union([z.literal(""), z.string().regex(/^[A-Z]{3}$/, "currency must be an ISO code")]),
  claims: z.array(z.string().min(1)),
  requestedResolution: z.enum(["refund", "replacement", "partial_refund", "other", "unknown"]),
});

/** The same contract as JSON Schema: Chrome's responseConstraint and Gemini's responseJsonSchema. */
const EXTRACTION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["category", "purchaseDate", "deliveryDate", "amount", "currency", "claims", "requestedResolution"],
  properties: {
    category: { type: "string", enum: ["item_not_received", "not_as_described", "unauthorized", "billing_or_duplicate", "other"] },
    purchaseDate: { type: "string", description: "YYYY-MM-DD, or empty if not stated" },
    deliveryDate: { type: "string", description: "YYYY-MM-DD, or empty if not stated" },
    amount: { type: "string", description: "number like 899.00, or empty if not stated" },
    currency: { type: "string", description: "ISO code like USD, or empty if not stated" },
    claims: { type: "array", items: { type: "string" } },
    requestedResolution: { type: "string", enum: ["refund", "replacement", "partial_refund", "other", "unknown"] },
  },
};

const SAMPLES = {
  complete:
    "I ordered the laptop on October 12, 2026 and paid $899.00 USD. It arrived on October 18 but the screen was cracked. " +
    "I contacted the seller twice and they haven't responded. I want a refund.",
  incomplete: "This is ridiculous, the thing I bought doesn't work and nobody answers. Sort it out.",
};

const extractionPrompt = (message: string) =>
  "Extract facts from this customer's payment dispute message. Use only what the message states; " +
  "use an empty string for anything not stated, and never guess dates or amounts. Dates as YYYY-MM-DD.\n\n" +
  `Message:\n"""${message}"""`;

/** Malformed outputs a model could plausibly return. Each MUST be rejected. */
const MALFORMED: { name: string; text: string }[] = [
  { name: "truncated JSON", text: '{"category":"not_as_described","purchaseDate":"2026-10-12"' },
  { name: "invented category", text: JSON.stringify({ category: "fraud", purchaseDate: "", deliveryDate: "", amount: "", currency: "", claims: [], requestedResolution: "refund" }) },
  { name: "free-text date", text: JSON.stringify({ category: "other", purchaseDate: "Oct 12", deliveryDate: "", amount: "", currency: "", claims: [], requestedResolution: "refund" }) },
  { name: "missing field", text: JSON.stringify({ category: "other", purchaseDate: "", deliveryDate: "", amount: "", currency: "", claims: [] }) },
  { name: "amount with symbol", text: JSON.stringify({ category: "other", purchaseDate: "", deliveryDate: "", amount: "$899", currency: "USD", claims: ["x"], requestedResolution: "refund" }) },
];

/** Chrome's built-in Prompt API global, read only to report availability. */
type LanguageModelGlobal = { availability: (opts?: unknown) => Promise<string> };

function errText(e: unknown): string {
  const err = e as { code?: string; message?: string };
  return `${err.code ? `[${err.code}] ` : ""}${err.message ?? String(e)}`.slice(0, 600);
}

function validate(text: string): { ok: boolean; detail: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, detail: `not JSON: ${(e as Error).message}` };
  }
  const r = Extraction.safeParse(json);
  return r.success ? { ok: true, detail: "schema valid" } : { ok: false, detail: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
}

export function PocClient() {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [availability, setAvailability] = useState<string>("not checked");
  const [progress, setProgress] = useState<number | null>(null);

  const add = (r: Omit<Row, "at">) => setRows((prev) => [{ at: new Date().toISOString(), ...r }, ...prev]);

  const params = (mode: Mode, structured: boolean): HybridParams => ({
    mode,
    onDeviceParams: structured ? { promptOptions: { responseConstraint: EXTRACTION_JSON_SCHEMA } } : undefined,
    inCloudParams: {
      model: CLOUD_MODEL,
      ...(structured ? { generationConfig: { responseMimeType: "application/json", responseJsonSchema: EXTRACTION_JSON_SCHEMA } } : {}),
    },
  });

  /** One real call through Firebase AI Logic, timed, with the SDK-reported source. */
  async function call(test: string, mode: Mode, prompt: string, structured: boolean) {
    setBusy(test);
    const started = performance.now();
    try {
      const model = getGenerativeModel(getFirebaseAI(), params(mode, structured));
      const result = await model.generateContent(prompt);
      const ms = Math.round(performance.now() - started);
      const text = result.response.text();
      const source = result.response.inferenceSource ?? null;
      if (structured) {
        const v = validate(text);
        add({ test, mode, ok: v.ok, source, ms, output: text, error: v.ok ? null : `zod: ${v.detail}` });
      } else {
        add({ test, mode, ok: true, source, ms, output: text, error: null });
      }
    } catch (e) {
      add({ test, mode, ok: false, source: null, ms: Math.round(performance.now() - started), output: "", error: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function checkAvailability() {
    const lm = (globalThis as { LanguageModel?: LanguageModelGlobal }).LanguageModel;
    if (!lm) return setAvailability("LanguageModel API not present in this browser (Chrome desktop 139+ needed)");
    try {
      setAvailability(await lm.availability());
    } catch (e) {
      setAvailability(`error: ${errText(e)}`);
    }
  }

  /** Must run from a click: Chrome only starts the on-device model download after a user gesture. */
  async function prepareLocalModel() {
    setBusy("prepare");
    try {
      const model = getGenerativeModel(getFirebaseAI(), params(InferenceMode.ONLY_ON_DEVICE, false));
      await model.initializeDeviceModel((p) => setProgress(p));
      setAvailability("initializeDeviceModel resolved");
    } catch (e) {
      setAvailability(`initializeDeviceModel failed: ${errText(e)}`);
    } finally {
      setBusy(null);
    }
  }

  function runMalformed() {
    for (const m of MALFORMED) {
      const v = validate(m.text);
      // Passing = the validator REJECTED the bad output.
      add({ test: `E. malformed: ${m.name}`, mode: "zod-only", ok: !v.ok, source: null, ms: null, output: m.text, error: v.ok ? "accepted malformed output (BUG)" : `rejected as expected: ${v.detail}` });
    }
  }

  const ping = "Reply with exactly one word: ready";
  const buttons: { label: string; run: () => unknown }[] = [
    { label: "A. ONLY_ON_DEVICE ping", run: () => call("A. ping", InferenceMode.ONLY_ON_DEVICE, ping, false) },
    { label: "B. ONLY_IN_CLOUD ping", run: () => call("B. ping", InferenceMode.ONLY_IN_CLOUD, ping, false) },
    { label: "C. PREFER_ON_DEVICE ping", run: () => call("C. ping", InferenceMode.PREFER_ON_DEVICE, ping, false) },
    { label: "D1. Extract (complete) on device", run: () => call("D1. extract complete", InferenceMode.ONLY_ON_DEVICE, extractionPrompt(SAMPLES.complete), true) },
    { label: "D2. Extract (complete) in cloud", run: () => call("D2. extract complete", InferenceMode.ONLY_IN_CLOUD, extractionPrompt(SAMPLES.complete), true) },
    { label: "D3. Extract (incomplete) on device", run: () => call("D3. extract incomplete", InferenceMode.ONLY_ON_DEVICE, extractionPrompt(SAMPLES.incomplete), true) },
    { label: "D4. Extract (incomplete) in cloud", run: () => call("D4. extract incomplete", InferenceMode.ONLY_IN_CLOUD, extractionPrompt(SAMPLES.incomplete), true) },
    { label: "E. Malformed output → zod", run: runMalformed },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Firebase AI Logic: proof of concept</h1>
        <p className="mt-1 text-sm text-slate-600">
          Live calls through Firebase AI Logic. Local = Gemini Nano in Chrome; cloud = {CLOUD_MODEL} (Gemini Developer API).
          Sample text is synthetic.
        </p>
      </div>

      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm">
        <div><span className="font-medium">On-device availability:</span> <span className="font-mono">{availability}</span>{progress !== null && <span className="ml-2 text-slate-500">download {Math.round(progress * 100)}%</span>}</div>
        <div className="flex flex-wrap gap-2">
          <button className="rounded-lg border border-slate-300 px-3 py-1.5 hover:bg-slate-50" onClick={checkAvailability}>Check LanguageModel.availability()</button>
          <button className="rounded-lg border border-slate-300 px-3 py-1.5 hover:bg-slate-50 disabled:opacity-50" disabled={!!busy} onClick={prepareLocalModel}>Prepare local model</button>
        </div>
      </section>

      <section className="flex flex-wrap gap-2">
        {buttons.map((b) => (
          <button key={b.label} disabled={!!busy} onClick={b.run} className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
            {busy && b.label.startsWith(busy.slice(0, 2)) ? "Running…" : b.label}
          </button>
        ))}
      </section>

      <section className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="px-3 py-2">Test</th><th className="px-3 py-2">Mode</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">Source (SDK)</th><th className="px-3 py-2 text-right">ms</th><th className="px-3 py-2">Output / error</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-slate-100 align-top">
                <td className="px-3 py-2 whitespace-nowrap">{r.test}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.mode}</td>
                <td className={`px-3 py-2 font-medium ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.ok ? "PASS" : "FAIL"}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.source ?? "-"}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.ms ?? "-"}</td>
                <td className="px-3 py-2"><pre className="max-w-xl whitespace-pre-wrap break-words text-xs">{r.error ? `${r.error}\n` : ""}{r.output}</pre></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {rows.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600">Raw results (JSON, for the evaluation log)</summary>
          <textarea readOnly className="mt-2 h-64 w-full rounded-lg border border-slate-200 p-2 font-mono text-xs" value={JSON.stringify(rows, null, 2)} />
        </details>
      )}
    </div>
  );
}
