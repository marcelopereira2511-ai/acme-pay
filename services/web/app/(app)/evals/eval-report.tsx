import { Card } from "../../../components/ui/Card";
import type { EvalRun } from "../../../lib/api/types";
import { formatDateTime, passRate } from "../../../lib/format";
import styles from "./eval-report.module.css";

const GOOD = 95;
const FAIR = 85;

function tone(percent: number): "positive" | "pending" | "danger" {
  if (percent >= GOOD) {
    return "positive";
  }
  return percent >= FAIR ? "pending" : "danger";
}

/** The overall pass rate of a run, or null if it ran no cases. */
export function overallRate(run: EvalRun): number | null {
  const n = run.categories.reduce((sum, category) => sum + category.n, 0);
  const passed = run.categories.reduce((sum, category) => sum + category.passed, 0);
  return passRate(passed, n);
}

// Keyed by the agent type: an agent added to it without a label does not compile.
export const AGENT_LABEL: Record<EvalRun["agent"], string> = {
  support: "Support agent",
  text2sql: "Text2SQL agent",
};

/**
 * One evaluation run: the versions it pins (model, prompt, test set) and the
 * pass rate per category. The rate is shown as a bar (magnitude) and as a
 * number, so identity never rests on colour alone. Rates round down, so a
 * category with any failure never reads as 100%.
 */
export function EvalReport({ run }: { run: EvalRun }) {
  const totalN = run.categories.reduce((sum, category) => sum + category.n, 0);
  const totalPassed = run.categories.reduce((sum, category) => sum + category.passed, 0);
  const overall = overallRate(run);

  return (
    <Card>
      <div className={styles.meta}>
        <div className={styles.headline}>
          <span className={styles.overall}>
            {overall === null ? "—" : `${Math.floor(overall)}%`}
          </span>
          <span className={styles.overallLabel}>
            overall · {totalPassed}/{totalN} cases
          </span>
        </div>
        <dl className={styles.versions}>
          <div>
            <dt>Agent</dt>
            <dd>{AGENT_LABEL[run.agent] ?? run.agent}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd className="mono">{run.model}</dd>
          </div>
          <div>
            <dt>Prompt</dt>
            <dd className="mono">{run.prompt_version}</dd>
          </div>
          <div>
            <dt>Test set</dt>
            <dd className="mono">{run.test_set_version}</dd>
          </div>
          <div>
            <dt>Ran</dt>
            <dd>{formatDateTime(run.ran_at)}</dd>
          </div>
        </dl>
      </div>

      <ul className={styles.bars}>
        {run.categories.map((category) => {
          const percent = passRate(category.passed, category.n);
          return (
            <li key={category.name} className={styles.row}>
              <span className={styles.name}>{category.name}</span>
              <span className={styles.track}>
                {percent !== null && (
                  <span
                    className={styles.fill}
                    data-tone={tone(percent)}
                    style={{ width: `${percent}%` }}
                  />
                )}
              </span>
              <span className={styles.value}>
                <span className="tnum">{percent === null ? "—" : `${Math.floor(percent)}%`}</span>
                <span className={styles.count}>
                  {category.passed}/{category.n}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
