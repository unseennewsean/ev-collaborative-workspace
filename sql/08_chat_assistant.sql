-- ========================================================
-- File 8: AI chat assistant support. Run after 01-07. Safe to re-run.
--
--  * chat_readonly_query(p_sql)  runs ONE read-only SELECT written by the LLM
--                                (Text-to-SQL, method B) and returns the rows as JSON
--  * chat_logs policies          users can also delete their own chat history
--
-- Layers of protection for LLM-written SQL:
--   1. the Edge Function only allows SELECT/WITH over a whitelist of views/tables
--   2. this function checks again (single statement, no write/DDL keywords, no system schemas)
--   3. STABLE + SECURITY INVOKER: PostgreSQL itself rejects any INSERT/UPDATE/DELETE
--      inside, and Row Level Security applies to the signed-in user
--   4. statement_timeout 5s and at most 200 rows
-- ========================================================

-- chat_logs comes from 04_merge_integration.sql; create it here too in case 04 was skipped
CREATE TABLE IF NOT EXISTS public.chat_logs (
    log_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    question     TEXT NOT NULL,
    answer       TEXT,
    method       TEXT NOT NULL DEFAULT 'TOOL' CHECK (method IN ('TOOL', 'TEXT2SQL', 'MCP')),
    tool_or_sql  TEXT,
    result_rows  JSONB,
    llm_model    TEXT,
    status       TEXT NOT NULL DEFAULT 'Success' CHECK (status IN ('Success', 'Error', 'Rejected')),
    error_msg    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_logs_user ON public.chat_logs(user_id, created_at);
ALTER TABLE public.chat_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own chat logs"   ON public.chat_logs;
DROP POLICY IF EXISTS "Users insert own chat logs" ON public.chat_logs;
DROP POLICY IF EXISTS "Users delete own chat logs" ON public.chat_logs;
CREATE POLICY "Users read own chat logs"   ON public.chat_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own chat logs" ON public.chat_logs FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own chat logs" ON public.chat_logs FOR DELETE USING (auth.uid() = user_id);
GRANT SELECT, INSERT, DELETE ON public.chat_logs TO authenticated;

-- Read-only query runner for the assistant
CREATE OR REPLACE FUNCTION public.chat_readonly_query(p_sql text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
SET statement_timeout = '5s'
AS $$
DECLARE
    v_sql  text := regexp_replace(btrim(coalesce(p_sql, '')), ';+\s*$', '');
    v_scan text;
    v_rows jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Please sign in first';
    END IF;

    -- blank out string literals and comments before checking keywords
    v_scan := regexp_replace(v_sql, '''([^'']|'''')*''', '''''', 'g');
    v_scan := regexp_replace(v_scan, '--[^\n]*', ' ', 'g');
    v_scan := regexp_replace(v_scan, '/\*.*?\*/', ' ', 'g');

    IF v_scan !~* '^\s*(select|with)\M' THEN
        RAISE EXCEPTION 'Only SELECT queries are allowed';
    END IF;
    IF position(';' IN v_scan) > 0 THEN
        RAISE EXCEPTION 'Only one statement is allowed';
    END IF;
    IF v_scan ~* '\m(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|do|execute|prepare|vacuum|analyze|refresh|lock|listen|notify|set|reset|comment|security|into)\M' THEN
        RAISE EXCEPTION 'Query contains a statement that is not allowed';
    END IF;
    IF v_scan ~* '\m(auth|storage|vault|extensions|pg_catalog|information_schema|realtime|supabase_functions)\s*\.'
       OR v_scan ~* '\m(pg_[a-z_]+|lo_[a-z_]+|dblink[a-z_]*|current_setting|set_config)\s*\(' THEN
        RAISE EXCEPTION 'Query touches system objects';
    END IF;

    EXECUTE format(
        'SELECT coalesce(jsonb_agg(to_jsonb(q)), ''[]''::jsonb) FROM (SELECT * FROM (%s) AS user_query LIMIT 200) AS q',
        v_sql
    ) INTO v_rows;
    RETURN v_rows;
END $$;

REVOKE ALL ON FUNCTION public.chat_readonly_query(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_readonly_query(text) TO authenticated;

-- Quick check (run while signed in through the app, or replace auth.uid() check when testing in the editor):
-- SELECT public.chat_readonly_query('SELECT station_name, revenue_thb FROM v_station_utilization ORDER BY revenue_thb DESC LIMIT 3');
