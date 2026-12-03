-- Up Migration

-- The agents' evaluation runs (phase 8, ADR 0024): what the dashboard's evals screen
-- shows. Not a merchant's data: every member may read every run. Only the evals'
-- own role may add one, and nobody may change or delete one, so a published score
-- stays what was measured. A run of the scripted model, which is not a model, is
-- refused: it measures the harness, not an agent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acme_evals') THEN
    CREATE ROLE acme_evals NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

CREATE TABLE agent_eval_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent            text NOT NULL CHECK (agent IN ('support', 'text2sql')),
  model            text NOT NULL
    CHECK (char_length(model) BETWEEN 1 AND 100 AND lower(model) NOT LIKE '%scripted%'),
  prompt_version   text NOT NULL CHECK (char_length(prompt_version) BETWEEN 1 AND 100),
  test_set_version text NOT NULL CHECK (char_length(test_set_version) BETWEEN 1 AND 100),
  ran_at           timestamptz NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  -- [{"name": text, "n": int, "passed": int}, ...]; the shape is checked again by the API.
  categories       jsonb NOT NULL
    CHECK (jsonb_typeof(categories) = 'array' AND jsonb_array_length(categories) BETWEEN 1 AND 50)
    -- Every category has an n and a passed, whole numbers, passed no more than n.
    CHECK (NOT jsonb_path_exists(categories,
      '$[*] ? (!(exists(@.n)) || !(exists(@.passed)) || @.passed < 0 || @.passed > @.n || @.n < 1)'))
);

-- The screen orders by when a run was recorded, which the writer cannot choose.
CREATE INDEX agent_eval_runs_recorded_at_idx ON agent_eval_runs (recorded_at DESC);

ALTER TABLE agent_eval_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_eval_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY agent_eval_runs_read ON agent_eval_runs FOR SELECT TO acme_app USING (true);
CREATE POLICY agent_eval_runs_add ON agent_eval_runs FOR INSERT TO acme_evals WITH CHECK (true);

GRANT SELECT ON agent_eval_runs TO acme_app;
GRANT INSERT (agent, model, prompt_version, test_set_version, ran_at, categories)
  ON agent_eval_runs TO acme_evals;

-- Down Migration

DROP TABLE agent_eval_runs;
-- The role is left in place: it may own nothing, but dropping a role can fail on
-- grants elsewhere, and the up migration creates it only if missing.
