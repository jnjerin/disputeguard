/**
 * PURPOSE
 * The hybrid evaluation page: explains what is measured and hosts the in-browser runner.
 * Public (no login), like /demo: the cases are synthetic and the runner only reads.
 */
import type { Metadata } from "next";
import { HYBRID_EVAL_CASES, HYBRID_EVAL_VERSION } from "../../evals/hybrid/cases";
import { EvalRunner } from "./eval-runner";

export const metadata: Metadata = { title: "Hybrid evaluation · DisputeGuard" };

export default function EvalsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Hybrid evaluation: on device vs cloud</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          {HYBRID_EVAL_CASES.length} labelled, synthetic disputes ({HYBRID_EVAL_VERSION}). Each one is triaged by Gemini Nano in this browser and by cloud Gemini through
          Firebase AI Logic, using the same prompt, masking and deterministic quality gate as the product. Auto mode&apos;s routing is then derived from those two runs. Field
          accuracy checks five things against the labels: category, requested resolution, amounts, tracking numbers and that buyer claims were extracted.
        </p>
      </div>

      <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <summary className="cursor-pointer font-medium text-slate-800">The cases and their labels</summary>
        <table className="mt-3 w-full text-left text-xs">
          <thead className="text-slate-500">
            <tr><th className="p-1.5">Case</th><th className="p-1.5">Expected route</th><th className="p-1.5">Why</th></tr>
          </thead>
          <tbody>
            {HYBRID_EVAL_CASES.map((c) => (
              <tr key={c.id} className="border-t border-slate-100 align-top">
                <td className="p-1.5"><span className="font-mono">{c.id}</span> {c.title}</td>
                <td className="p-1.5">{c.expected.route}</td>
                <td className="p-1.5 text-slate-600">{c.expected.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <EvalRunner />
    </div>
  );
}
