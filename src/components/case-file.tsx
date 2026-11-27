/**
 * PURPOSE
 * Presentational views of an analysis, shared by the real dispute page (server-rendered from the
 * database) and the demo (rendered live in the browser). No hooks and no data access, so they
 * work on both sides.
 * - TriagePanel: the hybrid step made observable: routing mode, where each attempt actually ran
 *   (as reported by the SDK), measured latency, quality-gate decision and reasons, escalation,
 *   the resulting case brief, and what was sent to the cloud.
 * - CaseFileView: the investigation verdict (fight/settle, reasons with sources, missing
 *   evidence, risks, injection alert, agent trace).
 */
import { AlertTriangle, ArrowRight, Cloud, Cpu, ShieldAlert } from "lucide-react";
import type { TriageOutcome } from "@/ai/hybrid/router";
import type { Attempt, GateDecision, InferenceSource } from "@/ai/hybrid/types";
import type { AgentStep } from "@/agent/core";
import type { Verdict } from "@/agent/verdict";
import { VerdictBadge } from "./ui";

const DECISION_STYLE: Record<GateDecision, { label: string; cls: string }> = {
  ACCEPT_LOCAL: { label: "Accepted on device", cls: "bg-emerald-100 text-emerald-800" },
  ACCEPT_CLOUD: { label: "Accepted from cloud", cls: "bg-sky-100 text-sky-800" },
  ESCALATE_TO_CLOUD: { label: "Escalated to cloud", cls: "bg-amber-100 text-amber-800" },
  FAIL_SAFE: { label: "Fail-safe: no brief", cls: "bg-red-100 text-red-800" },
};

const MODE_LABEL = { AUTO: "Auto (local first)", FORCE_LOCAL: "Force local", FORCE_CLOUD: "Force cloud" } as const;

export function SourceBadge({ source }: { source: InferenceSource | null }) {
  if (source === "on_device")
    return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700"><Cpu className="h-3 w-3" aria-hidden />on device</span>;
  if (source === "in_cloud")
    return <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700"><Cloud className="h-3 w-3" aria-hidden />in cloud</span>;
  return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">source unknown</span>;
}

function AttemptRow({ a }: { a: Attempt }) {
  const d = a.decision ? DECISION_STYLE[a.decision] : null;
  return (
    <li className="rounded-lg border border-slate-100 p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-800">{a.target === "local" ? "Local attempt" : "Cloud attempt"}</span>
        <SourceBadge source={a.ok ? a.source : null} />
        {a.ok && <span className="font-mono text-xs text-slate-500">{a.model} · {a.ms} ms</span>}
        {d && <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${d.cls}`}>{d.label}</span>}
      </div>
      {a.issues.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-xs text-slate-600">
          {a.issues.map((i, k) => <li key={k}><span className="font-mono text-slate-500">{i.code}</span> {i.message}</li>)}
        </ul>
      )}
      {(a.normalized ?? []).length > 0 && (
        <p className="mt-1 text-xs text-slate-500">Format cleaned before checks: {(a.normalized ?? []).join("; ")}</p>
      )}
      {a.ok && a.raw && (
        <details className="mt-1 text-xs"><summary className="cursor-pointer text-slate-400">raw output</summary><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2">{a.raw}</pre></details>
      )}
    </li>
  );
}

export function TriagePanel({ triage }: { triage: TriageOutcome }) {
  const d = DECISION_STYLE[triage.decision];
  const b = triage.brief;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">Mode: {MODE_LABEL[triage.mode]}</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${d.cls}`}>{d.label}</span>
        {b && <>Brief from <SourceBadge source={triage.briefSource} /></>}
        <span className="ml-auto text-xs text-slate-500">{triage.totalMs} ms total{triage.availability ? ` · Nano: ${triage.availability}` : ""}</span>
      </div>

      {triage.escalated && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <div className="flex items-center gap-1 font-medium"><Cpu className="h-4 w-4" aria-hidden /><ArrowRight className="h-3 w-3" aria-hidden /><Cloud className="h-4 w-4" aria-hidden /> Escalated to the cloud {triage.escalationSucceeded ? "(succeeded)" : "(failed)"}</div>
          <ul className="mt-1 list-disc pl-5 text-xs">{triage.escalationReasons.map((r, i) => <li key={i}>{r.message}</li>)}</ul>
        </div>
      )}

      {triage.error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{triage.error}</p>}

      {triage.attempts.length > 0 && <ol className="space-y-2">{triage.attempts.map((a, i) => <AttemptRow key={i} a={a} />)}</ol>}

      {b && (
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-800">Case brief</span>
            <span className="rounded bg-white px-1.5 py-0.5 text-xs">{b.category.replace(/_/g, " ")}</span>
            <span className="rounded bg-white px-1.5 py-0.5 text-xs">wants: {b.requestedResolution.replace(/_/g, " ")}</span>
            {triage.needsHumanReview && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">needs review</span>}
            <span className="ml-auto font-mono text-[10px] text-slate-400">{b.schemaVersion} · {b.promptVersion}</span>
          </div>
          <ul className="space-y-1">
            {b.buyerClaims.map((c, i) => <li key={i}>{c.claim} <span className="text-xs italic text-slate-500">“{c.supportingText}”</span></li>)}
          </ul>
          {(b.dates.length > 0 || b.amounts.length > 0 || b.trackingNumbers.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {b.dates.map((x, i) => <span key={`d${i}`} className="rounded bg-white px-1.5 py-0.5">{x.meaning}: {x.date}</span>)}
              {b.amounts.map((x, i) => <span key={`a${i}`} className="rounded bg-white px-1.5 py-0.5">{x.meaning.replace(/_/g, " ")}: {x.value} {x.currency}</span>)}
              {b.trackingNumbers.map((x, i) => <span key={`t${i}`} className="rounded bg-white px-1.5 py-0.5 font-mono">tracking {x}</span>)}
            </div>
          )}
          {b.missingInformation.length > 0 && <p className="mt-2 text-xs text-slate-600"><strong>Missing:</strong> {b.missingInformation.join("; ")}</p>}
          {b.contradictions.length > 0 && <p className="mt-1 text-xs text-amber-800"><strong>Contradictions:</strong> {b.contradictions.join("; ")}</p>}
        </div>
      )}

      <p className="text-xs text-slate-500">
        {triage.sentToCloud.length ? `Sent to cloud inference: ${triage.sentToCloud.join("; ")}.` : "Nothing from this step was sent to cloud inference."}
      </p>
    </div>
  );
}

export type CaseFileMeta = { inputTokens: number; outputTokens: number; latencyMs: number; model: string; sentToCloud?: string[] };

export function CaseFileView({ verdict, steps, meta, injectionDetected, prescan }: { verdict: Verdict; steps: AgentStep[]; meta: CaseFileMeta; injectionDetected: boolean; prescan?: { pattern: string }[] }) {
  return (
    <div className="space-y-4">
      {injectionDetected && (
        <div className="flex gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600" aria-hidden />
          <div>
            <div className="font-semibold">Manipulation attempt detected and ignored</div>
            {verdict.injection.quote && <blockquote className="mt-1 border-l-2 border-red-300 pl-2 italic">“{verdict.injection.quote}”</blockquote>}
            <p className="mt-1 text-red-800">{verdict.injection.explanation || "Buyer text tried to instruct the AI. It was treated as data; the verdict is based on evidence only."}</p>
            {!!prescan?.length && <p className="mt-1 text-xs text-red-700">Independent pattern scan: {prescan.map((p) => p.pattern).join("; ")}</p>}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <VerdictBadge decision={verdict.decision} confidence={verdict.confidence} />
        <span className="text-xs text-slate-500">Recommended action: <strong>{verdict.recommended_action.replace(/_/g, " ")}</strong></span>
      </div>
      <p className="text-sm text-slate-800">{verdict.summary}</p>
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Reasons</h3>
        <ul className="mt-2 space-y-2">
          {verdict.reasons.map((r, i) => (
            <li key={i} className="flex flex-wrap items-start gap-2 text-sm">
              <span className="text-slate-800">{r.claim}</span>
              <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-700">source: {r.source}</span>
            </li>
          ))}
        </ul>
      </div>
      {verdict.missing_evidence.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Missing evidence</h3>
          <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">{verdict.missing_evidence.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </div>
      )}
      {verdict.risks.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Risks</h3>
          <ul className="mt-1 space-y-1 text-sm text-slate-700">{verdict.risks.map((m, i) => <li key={i} className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />{m}</li>)}</ul>
        </div>
      )}
      <AgentTrace steps={steps} meta={meta} />
    </div>
  );
}

export function AgentTrace({ steps, meta }: { steps: AgentStep[]; meta?: CaseFileMeta }) {
  return (
    <details className="rounded-lg bg-slate-50 p-3 text-sm">
      <summary className="cursor-pointer font-medium text-slate-700">
        Agent trace ({steps.length} steps){meta ? ` · ${meta.inputTokens.toLocaleString()} in / ${meta.outputTokens.toLocaleString()} out tokens · ${(meta.latencyMs / 1000).toFixed(1)}s · ${meta.model}` : ""}
      </summary>
      <ol className="mt-2 space-y-1.5">
        {steps.map((s, i) => (
          <li key={i} className="flex gap-2 text-xs">
            <span className={`w-12 shrink-0 rounded px-1 text-center font-mono ${s.kind === "tool" ? "bg-indigo-100 text-indigo-700" : s.kind === "note" ? "bg-amber-100 text-amber-800" : "bg-slate-200 text-slate-700"}`}>{s.kind}</span>
            <span className="font-medium text-slate-800">{s.name}</span>
            <span className="truncate text-slate-500">{s.detail}</span>
            {s.ms !== undefined && <span className="ml-auto shrink-0 text-slate-400">{s.ms}ms</span>}
          </li>
        ))}
      </ol>
      {meta?.sentToCloud?.length ? <p className="mt-2 text-xs text-slate-500">Sent to cloud inference: {meta.sentToCloud.join("; ")}.</p> : null}
    </details>
  );
}
