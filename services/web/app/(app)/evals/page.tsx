import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import table from "../../../components/ui/table.module.css";
import { getEvalRuns } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { formatDateTime } from "../../../lib/format";
import { EvalReport, overallRate } from "./eval-report";

export const metadata = { title: "Agent evals — Acme Pay" };

export default async function EvalsPage() {
  const { merchant } = await requireActive();
  const runs = await getEvalRuns(merchant.merchant_id);
  // Newest first, whatever order the API returned.
  const sorted = [...runs].sort((a, b) => Date.parse(b.ran_at) - Date.parse(a.ran_at));
  const latest = sorted[0];
  // Only the same agent's older runs, so the comparison is like-for-like.
  const earlier =
    latest === undefined
      ? []
      : sorted.filter((run) => run.agent === latest.agent && run.id !== latest.id);

  return (
    <>
      <PageHeader
        title="Agent evals"
        description="How the support and Text2SQL agents score against their test sets, by model, prompt and test-set version."
      />

      {latest === undefined ? (
        <Card>
          <EmptyState
            title="No evaluation runs yet"
            description="The agents and their evaluations arrive in a later phase. This screen shows the pass rate per category, with the model, prompt and test-set versions and the number of cases."
          />
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
          <EvalReport run={latest} />

          {earlier.length > 0 && (
            <Card title="Earlier runs" flush>
              <div className={table.scroll}>
                <table className={table.table} aria-label="Earlier evaluation runs">
                  <thead>
                    <tr>
                      <th>Ran</th>
                      <th>Model</th>
                      <th>Prompt</th>
                      <th>Test set</th>
                      <th className={table.numeric}>Overall</th>
                    </tr>
                  </thead>
                  <tbody>
                    {earlier.map((run) => {
                      const overall = overallRate(run);
                      return (
                        <tr key={run.id}>
                          <td className={table.nowrap}>{formatDateTime(run.ran_at)}</td>
                          <td className="mono">{run.model}</td>
                          <td className="mono">{run.prompt_version}</td>
                          <td className="mono">{run.test_set_version}</td>
                          <td className={`${table.numeric} tnum`}>
                            {overall === null ? "—" : `${Math.floor(overall)}%`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
