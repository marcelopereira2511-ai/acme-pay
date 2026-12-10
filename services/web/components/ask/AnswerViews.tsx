import type { ReportAnswer, SupportAnswer } from "../../lib/api/types";
import { cellText } from "../../lib/ask-rules";
import table from "../ui/table.module.css";
import styles from "./ask.module.css";

/** Which model and prompt wrote an answer: said, because a person decides how far to trust it. */
function Source({ model, promptVersion }: { model: string; promptVersion: string }) {
  return (
    <p className={styles.source}>
      Written by an AI model ({model}, prompt {promptVersion}). It can be wrong: check what matters
      before you act on it.
    </p>
  );
}

/** The support assistant's answer, as text, with a note when it handed the question to a person. */
export function SupportAnswerView({ answer }: { answer: SupportAnswer }) {
  return (
    <>
      <p className={styles.text}>{answer.answer}</p>
      {answer.handed_off && (
        <p className={styles.text}>
          The assistant could not settle this and handed it to a person: it needs someone on the
          team.
        </p>
      )}
      <Source model={answer.model} promptVersion={answer.prompt_version} />
    </>
  );
}

/**
 * What a question to the data came to: the query that was run (so a person can check it), and its rows
 * as text; or why the assistant ran nothing. A cell is shown as text and cut short, never as markup.
 */
export function ReportAnswerView({ answer }: { answer: ReportAnswer }) {
  if (answer.declined || answer.sql === null) {
    return (
      <>
        <p className={styles.text}>
          The assistant did not run a query{answer.reason ? `: ${answer.reason}` : "."}
        </p>
        <Source model={answer.model} promptVersion={answer.prompt_version} />
      </>
    );
  }
  return (
    <>
      <p className={styles.source}>The query that was run, read-only, on this merchant's data:</p>
      <pre className={styles.sql}>{answer.sql}</pre>
      {answer.rows.length === 0 ? (
        <p className={styles.text}>The query returned no rows.</p>
      ) : (
        <div className={`${table.scroll} ${styles.tableWrap}`}>
          <table className={table.table} aria-label="Result of the query">
            <thead>
              <tr>
                {answer.columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {answer.rows.map((row, rowIndex) => (
                // A result has no ids: its rows are read in order and never reordered.
                // biome-ignore lint/suspicious/noArrayIndexKey: a static list of rows, in order
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a column is its position
                    <td key={cellIndex}>{cellText(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {answer.truncated === true && (
        <p className={styles.text}>Only the first rows are shown: the query returned more.</p>
      )}
      <Source model={answer.model} promptVersion={answer.prompt_version} />
    </>
  );
}
