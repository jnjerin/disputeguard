"use client";
/**
 * PURPOSE
 * Runs the hybrid triage evaluation in the browser (Gemini Nano only exists in Chrome, so this
 * cannot be a Node script). For each labelled case it runs the product's own router twice:
 * Force local (Nano, ONLY_ON_DEVICE) and Force cloud (Gemini, ONLY_IN_CLOUD), then derives Auto
 * from those with the same gate code (see evals/hybrid/score.ts), shows the metrics and offers the
 * full results as JSON.
 *
 * Cost and limits: one cloud call per case (16 per full run) on the Firebase AI Logic free tier.
 * Cloud calls are spaced out to stay under the free tier's per-minute limit.
 */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Cloud, Cpu, Download, Loader2, Play, Square } from "lucide-react";
import { CLOUD_MODEL } from "@/ai/firebase/client";
import { BRIEF_PROMPT_VERSION } from "@/ai/hybrid/prompts";
import { CASE_BRIEF_VERSION } from "@/ai/hybrid/brief";
import { firebaseTriagePort, LOCAL_MODEL_LABEL, localAvailability } from "@/ai/hybrid/firebase-port";
import { triageInputFromDispute } from "@/ai/hybrid/prompts";
import { DEFAULT_POLICY, preflight } from "@/ai/hybrid/quality-gate";
import { runTriage } from "@/ai/hybrid/router";
import { demoDisputeRecord } from "@/demo/fixtures";
import { HYBRID_EVAL_CASES, HYBRID_EVAL_VERSION } from "../../evals/hybrid/cases";
import { accuracy, deriveAuto, FIELDS, pathResult, summarize, type CaseResult, type PathSummary } from "../../evals/hybrid/score";

const CLOUD_SPACING_MS = 4500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const secs = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);
const acc = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);

export function EvalRunner() {
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [results, setResults] = useState<CaseResult[]>([]);
  const [meta, setMeta] = useState<Record<string, unknown> | null>(null);
  const [skipLocal, setSkipLocal] = useState(false);
  const stop = useRef(false);

  const summary = useMemo(() => (results.length ? summarize(results) : null), [results]);

  async function run() {
    setRunning(true);
    setResults([]);
    stop.current = false;
    const availability = skipLocal ? "skipped" : await localAvailability().catch(() => "unsupported");
    const localAvailable = availability === "available";
    const started = new Date().toISOString();
    setMeta({
      datasetVersion: HYBRID_EVAL_VERSION,
      promptVersion: BRIEF_PROMPT_VERSION,
      schemaVersion: CASE_BRIEF_VERSION,
      policyVersion: DEFAULT_POLICY.version,
      cloudModel: CLOUD_MODEL,
      localModel: LOCAL_MODEL_LABEL,
      localAvailability: availability,
      userAgent: navigator.userAgent,
      startedAt: started,
    });
    let lastCloud = 0;
    try {
      for (const [i, c] of HYBRID_EVAL_CASES.entries()) {
        if (stop.current) break;
        const { input } = triageInputFromDispute(demoDisputeRecord(c.dispute, Date.parse(c.dispute.createTime)));
        setStatus(`Case ${i + 1}/${HYBRID_EVAL_CASES.length} (${c.id}): Gemini Nano on device…`);
        const local = localAvailable ? await runTriage(input, "FORCE_LOCAL", firebaseTriagePort) : null;
        if (stop.current) break;
        const wait = lastCloud + CLOUD_SPACING_MS - Date.now();
        if (wait > 0) await sleep(wait);
        setStatus(`Case ${i + 1}/${HYBRID_EVAL_CASES.length} (${c.id}): cloud Gemini…`);
        const cloud = await runTriage(input, "FORCE_CLOUD", firebaseTriagePort);
        lastCloud = Date.now();
        const lp = pathResult(local, c.expected);
        const cp = pathResult(cloud, c.expected);
        const row: CaseResult = { id: c.id, title: c.title, route: c.expected.route, local: lp, cloud: cp, auto: deriveAuto(lp, cp, preflight(input), localAvailable, c.expected) };
        setResults((prev) => [...prev, row]);
      }
      setStatus(stop.current ? "Stopped." : "Done.");
    } catch (e) {
      setStatus(`Run failed: ${(e as Error).message}`);
    } finally {
      setRunning(false);
    }
  }

  function download() {
    const blob = new Blob([JSON.stringify({ meta: { ...meta, finishedAt: new Date().toISOString(), cases: results.length }, summary, results }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `hybrid-eval-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const btn = "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium shadow-sm disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={run} disabled={running} className={`${btn} bg-slate-900 text-white hover:bg-slate-700`}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />} Run evaluation ({HYBRID_EVAL_CASES.length} cases)
        </button>
        {running && (
          <button type="button" onClick={() => (stop.current = true)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>
            <Square className="h-4 w-4" aria-hidden /> Stop after this case
          </button>
        )}
        <label className="inline-flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={skipLocal} onChange={(e) => setSkipLocal(e.target.checked)} disabled={running} /> Cloud only (no on-device model here)
        </label>
        {results.length > 0 && !running && (
          <button type="button" onClick={download} className={`${btn} border border-slate-300 bg-white text-slate-700`}>
            <Download className="h-4 w-4" aria-hidden /> Download results (JSON)
          </button>
        )}
      </div>
      <p className="text-xs text-slate-500">
        Each case runs twice: on device (about 15–30 s each on a typical laptop) and in the cloud (one Firebase AI Logic call, spaced {CLOUD_SPACING_MS / 1000} s apart for the free tier). A full run takes several minutes; keep this tab open.
      </p>
      {status && <p role="status" aria-live="polite" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{status}</p>}

      {summary && (
        <div className="grid gap-4 md:grid-cols-3">
          <PathCard title="On device (Force local)" icon={<Cpu className="h-4 w-4" aria-hidden />} s={summary.local} />
          <PathCard title="Cloud (Force cloud)" icon={<Cloud className="h-4 w-4" aria-hidden />} s={summary.cloud} />
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            <div className="mb-2 font-semibold text-slate-800">Auto (hybrid)</div>
            <Stat label="Handled on device" value={`${summary.auto.handledLocally}/${summary.auto.n}`} sub={`${summary.auto.cloudCallsAvoided} cloud calls avoided`} />
            <Stat label="Escalated to cloud" value={`${summary.auto.escalated}/${summary.auto.n}`} sub={`${summary.auto.failSafe} fail-safe`} />
            <Stat label="End-to-end field accuracy" value={acc(summary.auto.meanAccuracy)} sub={`median ${secs(summary.auto.medianMs)}`} />
            <Stat label="Route matched label" value={`${summary.auto.routeMatches}/${summary.auto.routeLabelled}`} sub="design intent per case" />
            <Stat
              label="Gate separation"
              value={`${acc(summary.gate.acceptedLocalAccuracy)} vs ${acc(summary.gate.rejectedLocalAccuracy)}`}
              sub={`accuracy of local briefs it accepted (${summary.gate.acceptedLocalCount}) vs rejected (${summary.gate.rejectedLocalCount})`}
            />
            {Object.keys(summary.auto.reasons).length > 0 && (
              <p className="mt-2 text-xs text-slate-500">Escalation reasons: {Object.entries(summary.auto.reasons).map(([k, v]) => `${k} ×${v}`).join(", ")}</p>
            )}
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="p-2">Case</th>
                <th className="p-2">Label</th>
                <th className="p-2">Local: gate · accuracy · time</th>
                <th className="p-2">Cloud: gate · accuracy · time</th>
                <th className="p-2">Auto route (reasons)</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="p-2"><div className="font-mono">{r.id}</div><div className="text-slate-500">{r.title}</div></td>
                  <td className="p-2">{r.route}</td>
                  <td className="p-2">{cell(r.local)}</td>
                  <td className="p-2">{cell(r.cloud)}</td>
                  <td className="p-2">
                    <span className={r.auto.route === "local" ? "text-emerald-700" : "text-sky-700"}>{r.auto.route}</span>
                    {r.auto.routeAsLabelled === false && <span className="ml-1 text-amber-700">(≠ label)</span>}
                    {r.auto.reasons.length > 0 && <div className="text-slate-500">{r.auto.reasons.join(", ")}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function cell(p: CaseResult["local"]) {
  if (!p.ran) return <span className="text-slate-400">{p.error ? `not run: ${p.error.slice(0, 80)}` : "not run"}</span>;
  return (
    <div>
      <span className={p.accepted ? "text-emerald-700" : "text-amber-700"}>{p.accepted ? "accepted" : "rejected"}</span> · {p.score ? acc(accuracy(p.score)) : "unusable"} · {secs(p.ms)}
      {p.score && <div className="text-slate-400">{FIELDS.filter((f) => !p.score![f]).map((f) => `✗ ${f}`).join(" ")}</div>}
      {p.issues.length > 0 && <div className="text-slate-500">{p.issues.join(", ")}</div>}
    </div>
  );
}

function PathCard({ title, icon, s }: { title: string; icon: ReactNode; s: PathSummary }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
      <div className="mb-2 flex items-center gap-1.5 font-semibold text-slate-800">{icon}{title}</div>
      <Stat label="Ran" value={`${s.ran}/${s.n}`} />
      <Stat label="Valid schema" value={pct(s.schemaValid, s.ran)} sub={`${s.schemaValid}/${s.ran}`} />
      <Stat label="Passed the quality gate" value={pct(s.accepted, s.ran)} sub={`${s.accepted}/${s.ran}`} />
      <Stat label="Field accuracy" value={acc(s.meanAccuracy)} sub={FIELDS.map((f) => `${f} ${s.perField[f]}`).join(" · ")} />
      <Stat label="Median latency" value={secs(s.medianMs)} />
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-t border-slate-100 py-1.5 first-of-type:border-0">
      <span className="text-slate-500">{label}</span>
      <span className="text-right">
        <span className="font-semibold text-slate-900">{value}</span>
        {sub && <span className="block text-[11px] text-slate-400">{sub}</span>}
      </span>
    </div>
  );
}
