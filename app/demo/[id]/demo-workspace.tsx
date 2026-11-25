"use client";
/**
 * PURPOSE
 * The interactive part of a demo case: the hybrid analyzer (live inference), and the same
 * approval panel the real console uses, wired to SIMULATED actions. A demo approval is recorded
 * only in this browser tab's audit list; nothing is stored and nothing is sent to PayPal.
 * The human-in-the-loop rule is the same as in production: the AI drafts, the merchant decides.
 */
import { useState } from "react";
import { Sparkles } from "lucide-react";
import type { EvidenceMeta } from "@/agent/core";
import { HybridAnalyzer, type AnalysisResult } from "@/components/hybrid-analyzer";
import type { ActionState } from "../../disputes/[id]/actions";
import { ApprovalPanel } from "../../disputes/[id]/forms";

type Logged = { action: string; at: string };

export function DemoWorkspace(props: { caseId: string; dispute: Record<string, unknown>; evidence: EvidenceMeta[]; allowed: string[]; children: React.ReactNode }) {
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [runs, setRuns] = useState(0);
  const [log, setLog] = useState<Logged[]>([]);

  /** A stand-in for a PayPal write: validates like the real one, records locally, sends nothing. */
  const simulate =
    (action: string, check?: (form: FormData) => string | null) =>
    async (_prev: ActionState, form: FormData): Promise<ActionState> => {
      const problem = check?.(form) ?? null;
      if (problem) return { ok: false, message: problem };
      setLog((l) => [{ action, at: new Date().toLocaleTimeString() }, ...l]);
      return { ok: true, message: `Demo: "${action}" approved. Nothing was sent to PayPal (synthetic case).` };
    };

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="space-y-5 lg:col-span-3">
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <h2 className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 font-semibold"><Sparkles className="h-4 w-4 text-brand-600" aria-hidden />AI case file</h2>
          <div className="p-4">
            <HybridAnalyzer
              caseId={props.caseId}
              dispute={props.dispute}
              evidence={props.evidence}
              onResult={(r) => {
                setResult(r);
                setRuns((n) => n + 1);
              }}
            />
          </div>
        </section>
        {props.children}
      </div>

      <div className="space-y-5 lg:col-span-2">
        <ApprovalPanel
          key={runs}
          draft={result?.agent.verdict.draft_message ?? ""}
          evidence={props.evidence.map((e) => ({ id: e.id, filename: e.filename }))}
          allowed={props.allowed}
          recommended={result?.agent.verdict.recommended_action ?? null}
          sendMessage={simulate("send-message", (f) => (String(f.get("message") ?? "").trim() ? null : "Message is empty"))}
          provideEvidence={simulate("provide-evidence")}
          acceptClaim={simulate("accept-claim", (f) => (String(f.get("confirm") ?? "").trim().toUpperCase() === "REFUND" ? null : "Type REFUND to confirm. This would refund the buyer."))}
        />
        <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm">
          <h2 className="font-semibold">Audit trail (this tab only)</h2>
          {log.length === 0 && <p className="mt-1 text-slate-500">No approvals yet. In the real console every approved PayPal action is stored with who, what and PayPal&apos;s answer.</p>}
          <ul className="mt-2 space-y-1">
            {log.map((l, i) => (
              <li key={i}><span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs">simulated</span>{l.action} · {l.at}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
