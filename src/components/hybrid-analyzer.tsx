"use client";
/**
 * PURPOSE
 * The analysis workflow in the browser, in two explicit steps:
 *  1. Triage (hybrid): mask the buyer text, then run the router (Gemini Nano on device first in
 *     Auto, with deterministic quality checks and explicit cloud escalation). The routing mode
 *     is chosen here and remembered in localStorage.
 *  2. Investigate (cloud): the evidence agent on cloud Gemini via Firebase AI Logic, fed with the
 *     brief. This step always uses the cloud (tool calling and PDFs are not available on device),
 *     so it is a separate button that says exactly what will be sent.
 *
 * Used by the real dispute page (`save` = a server action that validates and stores the run) and
 * by the demo (`onResult` keeps the result in the browser; nothing is stored).
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Cloud, Cpu, Download, Loader2, ScanSearch } from "lucide-react";
import { firebaseTriagePort, localAvailability, prepareLocalModel } from "@/ai/hybrid/firebase-port";
import { trimForStorage } from "@/ai/hybrid/outcome-schema";
import { triageInputFromDispute } from "@/ai/hybrid/prompts";
import { runTriage, type TriageOutcome } from "@/ai/hybrid/router";
import { ROUTING_MODES, type LocalAvailability, type RoutingMode, type TriagePort } from "@/ai/hybrid/types";
import { describeAiError } from "@/ai/firebase/errors";
import { remoteAgentContext } from "@/agent/browser-context";
import { runAgent, type AgentResult, type AgentStep, type EvidenceMeta } from "@/agent/core";
import { firebaseAgentPort } from "@/agent/firebase-agent-port";
import { AgentTrace, CaseFileView, TriagePanel } from "./case-file";

export type AnalysisResult = { triage: TriageOutcome | null; agent: AgentResult };
export type SavePayload = { triage: TriageOutcome | null; agent: Omit<AgentResult, "prescan" | "injectionDetected"> };

const MODE_KEY = "disputeguard.routingMode";
const MODE_HELP: Record<RoutingMode, string> = {
  AUTO: "Gemini Nano on this device first; the cloud only if Nano is unavailable or its brief fails the quality checks.",
  FORCE_LOCAL: "On-device only. Never contacts the cloud for triage; fails with an explanation instead.",
  FORCE_CLOUD: "Cloud Gemini only (Firebase AI Logic), for comparison or unsupported browsers.",
};
const MODE_LABEL: Record<RoutingMode, string> = { AUTO: "Auto", FORCE_LOCAL: "Force local", FORCE_CLOUD: "Force cloud" };

const errText = (e: unknown) => describeAiError(e).slice(0, 500);

/**
 * What the user sees while a model call runs. Measured on a "Low" performance-class laptop
 * (Nov 27): Nano extraction 16–23 s, first call ~55 s while the model loads; cloud ~1.5 s.
 */
const STAGE_TEXT = {
  local: "Gemini Nano is reading the case on this device; the buyer text does not leave the browser. This takes 15–30 s on typical laptops, up to a minute on the first run while the model loads.",
  cloud: "Cloud Gemini is writing the case brief from the masked text…",
  investigate: "Cloud Gemini is investigating the evidence…",
} as const;

export function HybridAnalyzer(props: {
  caseId: string;
  dispute: Record<string, unknown>;
  evidence: EvidenceMeta[];
  save?: (payload: SavePayload) => Promise<{ ok: boolean; message: string } | null>;
  onResult?: (r: AnalysisResult) => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<RoutingMode>("AUTO");
  const [availability, setAvailability] = useState<LocalAvailability | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState<null | "triage" | "investigate" | "prepare">(null);
  const [triage, setTriage] = useState<TriageOutcome | null>(null);
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [agent, setAgent] = useState<AgentResult | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // The model call in progress and when it started, for the live "… 12 s" status line.
  const [stage, setStage] = useState<{ key: keyof typeof STAGE_TEXT; since: number } | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!stage) return;
    const t = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(t);
  }, [stage]);

  /** The Firebase port, wrapped only to report which call is running (no behaviour change). */
  const trackedPort: TriagePort = {
    localAvailability: firebaseTriagePort.localAvailability,
    generate: (target, prompt, schema) => {
      setStage({ key: target, since: performance.now() });
      return firebaseTriagePort.generate(target, prompt, schema);
    },
  };

  useEffect(() => {
    const saved = localStorage.getItem(MODE_KEY) as RoutingMode | null;
    if (saved && ROUTING_MODES.includes(saved)) setMode(saved);
    localAvailability().then(setAvailability, () => setAvailability("unsupported"));
  }, []);

  const chooseMode = (m: RoutingMode) => {
    setMode(m);
    localStorage.setItem(MODE_KEY, m);
  };

  async function prepare() {
    setBusy("prepare");
    setMessage(null);
    try {
      await prepareLocalModel((p) => setProgress(p));
      setAvailability(await localAvailability());
    } catch (e) {
      setMessage({ ok: false, text: `Could not prepare the on-device model: ${errText(e)}` });
    } finally {
      setBusy(null);
    }
  }

  async function doTriage() {
    setBusy("triage");
    setMessage(null);
    setAgent(null);
    setSteps([]);
    try {
      const { input } = triageInputFromDispute(props.dispute);
      setTriage(await runTriage(input, mode, trackedPort));
      setAvailability(await localAvailability().catch(() => "unsupported" as const));
    } catch (e) {
      setMessage({ ok: false, text: `Triage failed: ${errText(e)}` });
    } finally {
      setBusy(null);
      setStage(null);
    }
  }

  async function doInvestigate() {
    setBusy("investigate");
    setMessage(null);
    setSteps([]);
    setStage({ key: "investigate", since: performance.now() });
    try {
      const ctx = remoteAgentContext({ id: props.caseId, dispute: props.dispute, evidence: props.evidence }, triage?.brief ?? null);
      const result = await runAgent(ctx, firebaseAgentPort, (s) => setSteps((prev) => [...prev, s]));
      props.onResult?.({ triage, agent: result });
      if (props.save) {
        const { prescan: _p, injectionDetected: _i, ...rest } = result;
        const saved = await props.save({ triage: triage ? trimForStorage(triage) : null, agent: rest });
        if (saved?.ok) {
          // The stored run (re-checked by the server) is now rendered by the page.
          setTriage(null);
          setSteps([]);
          router.refresh();
        }
        setMessage(saved ? { ok: saved.ok, text: saved.message } : null);
      } else {
        setAgent(result);
      }
    } catch (e) {
      setMessage({ ok: false, text: `Investigation failed: ${errText(e)} The case is unchanged; you can retry or decide manually.` });
    } finally {
      setBusy(null);
      setStage(null);
    }
  }

  const spinner = <Loader2 className="h-4 w-4 animate-spin" aria-hidden />;
  const btn = "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium shadow-sm disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="space-y-4">
      {/* Routing mode */}
      <div className="rounded-lg border border-slate-200 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Triage routing</span>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5" role="radiogroup" aria-label="Routing mode">
            {ROUTING_MODES.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => chooseMode(m)} className={`rounded-md px-2.5 py-1 text-xs ${mode === m ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <span className="ml-auto inline-flex items-center gap-1 text-xs text-slate-500">
            <Cpu className="h-3.5 w-3.5" aria-hidden /> Gemini Nano: {availability ?? "checking…"}
            {progress !== null && progress < 1 && ` (${Math.round(progress * 100)}%)`}
          </span>
          {(availability === "downloadable" || availability === "downloading") && (
            <button type="button" onClick={prepare} disabled={!!busy} className={`${btn} border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700`}>
              {busy === "prepare" ? spinner : <Download className="h-3.5 w-3.5" aria-hidden />} Prepare on-device model
            </button>
          )}
        </div>
        <p className="mt-1.5 text-xs text-slate-500">{MODE_HELP[mode]}</p>
        {availability === "unsupported" && mode !== "FORCE_CLOUD" && (
          <p className="mt-1 text-xs text-amber-700">This browser has no on-device model (needs Chrome desktop 139+ with the built-in Prompt API). Auto will use the cloud.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={doTriage} disabled={!!busy} className={`${btn} bg-slate-900 text-white hover:bg-slate-700`}>
          {busy === "triage" ? spinner : <ScanSearch className="h-4 w-4" aria-hidden />} 1. Triage case
        </button>
        <button type="button" onClick={doInvestigate} disabled={!!busy} className={`${btn} bg-brand-600 text-white hover:bg-brand-700`}>
          {busy === "investigate" ? spinner : <Bot className="h-4 w-4" aria-hidden />} 2. Investigate evidence <Cloud className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
      <p className="text-xs text-slate-500">
        Step 2 runs in the cloud (Gemini via Firebase AI Logic) and sends: the {triage?.brief ? "validated case brief, the " : ""}PayPal dispute and payment records with emails, phone numbers, card numbers and PayPal ids masked, and only the evidence files the agent chooses to open.
        {!triage && " Run step 1 first so the investigation starts from a brief."}
      </p>

      {stage && (
        <p role="status" aria-live="polite" className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          {stage.key === "local" ? <Cpu className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <Cloud className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
          <span>
            {STAGE_TEXT[stage.key]} <span className="font-mono text-xs text-slate-500">{Math.max(0, Math.round((now - stage.since) / 1000))} s</span>
          </span>
        </p>
      )}

      {message && <p role="status" className={`rounded-lg p-3 text-sm ${message.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</p>}

      {triage && <TriagePanel triage={triage} />}

      {busy === "investigate" && <AgentTrace steps={steps} />}

      {agent && (
        <CaseFileView
          verdict={agent.verdict}
          steps={agent.steps}
          meta={{ inputTokens: agent.inputTokens, outputTokens: agent.outputTokens, latencyMs: agent.latencyMs, model: agent.model, sentToCloud: agent.sentToCloud }}
          injectionDetected={agent.injectionDetected}
          prescan={agent.prescan}
        />
      )}
    </div>
  );
}
