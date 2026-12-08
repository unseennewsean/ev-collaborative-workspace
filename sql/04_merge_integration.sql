-- ========================================================
-- AIE313 Mini Project: EV Charging
-- File 4: Merge-ready additions (run AFTER 01-03, safe to re-run)
-- Part A: chat_logs (bonus table, also needed by the chat feature)
-- Part B: merge hooks (uncomment once friends' tables exist)
-- ========================================================

-- ---------- Part A: chat_logs ----------
CREATE TABLE IF NOT EXISTS public.chat_logs (
    log_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    question     TEXT NOT NULL,
    answer       TEXT,
    method       TEXT NOT NULL DEFAULT 'TOOL'
                 CHECK (method IN ('TOOL', 'TEXT2SQL', 'MCP')),
    tool_or_sql  TEXT,          -- evidence: tool/view name or generated SQL
    result_rows  JSONB,         -- evidence: raw result table
    llm_model    TEXT,          -- e.g. the model name you report in the paper
    status       TEXT NOT NULL DEFAULT 'Success'
                 CHECK (status IN ('Success', 'Error', 'Rejected')),
    error_msg    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_logs_user ON public.chat_logs(user_id, created_at);

ALTER TABLE public.chat_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own chat logs"   ON public.chat_logs;
DROP POLICY IF EXISTS "Users insert own chat logs" ON public.chat_logs;
CREATE POLICY "Users read own chat logs"   ON public.chat_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own chat logs" ON public.chat_logs FOR INSERT WITH CHECK (auth.uid() = user_id);

-- ---------- Part B: merge hooks (EDIT NAMES TO MATCH YOUR FRIENDS) ----------

-- B1. Role on the shared user table, so operators/admins from other members
--     do not look like drivers. (Agree on role names with the group.)
-- ALTER TABLE public.ev_user
--     ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'driver'
--     CHECK (role IN ('driver', 'operator', 'admin'));

-- B2. Station owner: operator_id was left open for the hardware/operator side.
-- ALTER TABLE public.charging_station
--     ADD CONSTRAINT fk_station_operator
--     FOREIGN KEY (operator_id) REFERENCES public.<operator_table>(<operator_pk>);

-- B3. Hardware side: link their unit table to your driver-facing charger.
-- ALTER TABLE public.<charger_unit>
--     ADD CONSTRAINT fk_unit_charger
--     FOREIGN KEY (charger_id) REFERENCES public.charger_point(charger_id);

-- B4. Table count check (project requires >= 10 tables, >= 6 views)
SELECT (SELECT COUNT(*) FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
       (SELECT COUNT(*) FROM information_schema.views
        WHERE table_schema = 'public')                                AS views;
