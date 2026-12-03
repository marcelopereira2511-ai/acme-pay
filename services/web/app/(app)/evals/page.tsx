import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import table from "../../../components/ui/table.module.css";
import { getEvalRuns } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import type { EvalRun } from "../../../lib/api/types";
import { formatDateTime } from "../../../lib/format";
import { AGENT_LABEL, EvalReport, overallRate } from "./eval-report";

export const metadata = { title: "Agent evals — Acme Pay" };

// The order the agents are shown in: the labels' own, which list every agent there is.
const AGENT_ORDER = Object.keys(AGENT_LABEL) as Array<EvalRun["agent"]>;

/** Each agent's runs, newest first; an agent with no run is left out. */
function byAgent(runs: EvalRun[]): Array<{ agent: EvalRun["agent"]; runs: EvalRun[] }> {
  const newestFirst = [...runs].sort((a, b) => Date.parse(b.ran_at) - Date.parse(a.ran_at));
  return AGENT_ORDER.map((agent) => ({
    agent,
    runs: newestFirst.filter((run) => run.agent === agent),
  })).filter((group) => group.runs.length > 0);
}

function EarlierRuns({ agent, runs }: { agent: EvalRun["agent"]; runs: EvalRun[] }) {
  const label = AGENT_LABEL[agent];
  return (
    <Card title={`${label}: earlier runs`} flush>
      <div className={table.scroll}>
        <table className={table.table} aria-label={`${label}: earlier evaluation runs`}>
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
            {runs.map((run) => {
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
  );
}

export default async function EvalsPage() {
  const { merchant } = await requireActive();
  const groups = byAgent(await getEvalRuns(merchant.merchant_id));

  return (
    <>
      <PageHeader
        title="Agent evals"
        description="How the support and Text2SQL agents score against their test sets, by model, prompt and test-set version."
      />

      {groups.length === 0 ? (
        <Card>
          <EmptyState
            title="No evaluation runs yet"
            description="The agents are scored by running their test sets against the model, which happens in the cloud. Until a run is recorded there is nothing to show: this screen will then give the pass rate per category, with the model, prompt and test-set versions and the number of cases."
          />
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
          {groups.map(({ agent, runs }) => {
            const [latest, ...earlier] = runs;
            return latest === undefined ? null : (
              <section key={agent} aria-label={AGENT_LABEL[agent]}>
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
                  <EvalReport run={latest} />
                  {earlier.length > 0 && <EarlierRuns agent={agent} runs={earlier} />}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
