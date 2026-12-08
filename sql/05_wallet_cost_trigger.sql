-- ========================================================
-- File 5: cost table + wallet triggers + 2 new views
-- Run after 01-04, and BEFORE 06_charging_rpc.sql. Safe to re-run.
--
--  * session_cost         the bill of one charging session (how the price is calculated)
--  * wallet triggers      every wallet_transaction row updates the balance by itself
--  * v_wallet_statement   the wallet history with the balance after each line
--  * v_session_cost_detail the bills with station and car names
--
-- IMPORTANT: the balance is now changed ONLY by the trigger. Always use the new
-- 06_charging_rpc.sql. The old 06 changed the balance by hand and would count twice.
-- ========================================================

-- --------------------------------------------------------
-- 1. Table: session_cost  (one row per completed charging session)
--    Price per kWh already includes 7% VAT, so:
--      total    = energy_kwh x price_per_kwh        (what the driver pays)
--      subtotal = total / 1.07                       (price before VAT)
--      vat      = total - subtotal
-- --------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_cost (
    session_id      UUID PRIMARY KEY REFERENCES public.charging_session(session_id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    energy_kwh      DECIMAL(8, 2)  NOT NULL CHECK (energy_kwh >= 0),
    price_per_kwh   DECIMAL(6, 2)  NOT NULL CHECK (price_per_kwh >= 0),
    vat_rate        DECIMAL(4, 3)  NOT NULL DEFAULT 0.07,
    subtotal_amount DECIMAL(10, 2) NOT NULL CHECK (subtotal_amount >= 0),
    vat_amount      DECIMAL(10, 2) NOT NULL CHECK (vat_amount >= 0),
    total_amount    DECIMAL(10, 2) NOT NULL CHECK (total_amount >= 0),
    created_at      TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    CHECK (subtotal_amount + vat_amount = total_amount)
);

CREATE INDEX IF NOT EXISTS idx_session_cost_user ON public.session_cost(user_id);

-- A driver can read only their own bills. Nobody writes here from the browser:
-- the bill is created by stop_charging() in 06_charging_rpc.sql.
ALTER TABLE public.session_cost ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own session costs" ON public.session_cost;
CREATE POLICY "Users read own session costs" ON public.session_cost
    FOR SELECT USING (auth.uid() = user_id);

-- --------------------------------------------------------
-- 2. Wallet triggers (on wallet_transaction)
--    Positive amount = money in (TOPUP, REFUND). Negative = money out (PAYMENT, FEE).
-- --------------------------------------------------------

-- 2a. BEFORE a new row is saved: refuse a payment the wallet cannot cover
CREATE OR REPLACE FUNCTION public.wallet_check_balance()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_balance numeric;
BEGIN
    IF NEW.status = 'Completed' AND NEW.amount < 0 THEN
        SELECT wallet_balance INTO v_balance
          FROM ev_user WHERE user_id = NEW.user_id FOR UPDATE;   -- lock the wallet row
        IF v_balance + NEW.amount < 0 THEN
            RAISE EXCEPTION 'Not enough wallet balance (have %, need %)', v_balance, -NEW.amount;
        END IF;
    END IF;
    RETURN NEW;
END $$;

-- 2b. AFTER a new row is saved: add its amount to the balance
CREATE OR REPLACE FUNCTION public.wallet_apply_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.status = 'Completed' THEN
        UPDATE ev_user
           SET wallet_balance = wallet_balance + NEW.amount
         WHERE user_id = NEW.user_id;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_wallet_check_balance ON public.wallet_transaction;
CREATE TRIGGER trg_wallet_check_balance
    BEFORE INSERT ON public.wallet_transaction
    FOR EACH ROW EXECUTE FUNCTION public.wallet_check_balance();

DROP TRIGGER IF EXISTS trg_wallet_apply_transaction ON public.wallet_transaction;
CREATE TRIGGER trg_wallet_apply_transaction
    AFTER INSERT ON public.wallet_transaction
    FOR EACH ROW EXECUTE FUNCTION public.wallet_apply_transaction();

-- --------------------------------------------------------
-- 3. Bills for the sessions that already exist in the seed data
--    (the seed price was kWh x the charger's price, so the totals match)
-- --------------------------------------------------------
INSERT INTO public.session_cost
       (session_id, user_id, energy_kwh, price_per_kwh, subtotal_amount, vat_amount, total_amount, created_at)
SELECT cs.session_id, cs.user_id, cs.energy_kwh, cp.price_per_kwh,
       ROUND(cs.total_amount / 1.07, 2),
       cs.total_amount - ROUND(cs.total_amount / 1.07, 2),
       cs.total_amount,
       COALESCE(cs.end_time, cs.start_time)
  FROM public.charging_session cs
  JOIN public.charger_point cp ON cp.charger_id = cs.charger_id
 WHERE cs.status = 'Completed' AND cs.total_amount > 0
ON CONFLICT (session_id) DO NOTHING;

-- --------------------------------------------------------
-- 4. Views (security_invoker: Row Level Security applies, each driver sees only their rows)
-- --------------------------------------------------------

-- V7. Wallet statement: every transaction with the balance after it
CREATE OR REPLACE VIEW public.v_wallet_statement
WITH (security_invoker = true) AS
SELECT wt.transaction_id,
       wt.user_id,
       wt.created_at,
       wt.transaction_type,
       wt.amount,
       wt.payment_method,
       wt.status,
       wt.session_id,
       st.station_name,
       SUM(CASE WHEN wt.status = 'Completed' THEN wt.amount ELSE 0 END)
           OVER (PARTITION BY wt.user_id ORDER BY wt.created_at, wt.transaction_id) AS balance_after
FROM public.wallet_transaction wt
LEFT JOIN public.charging_session cs  ON cs.session_id = wt.session_id
LEFT JOIN public.charger_point cp     ON cp.charger_id = cs.charger_id
LEFT JOIN public.charging_station st  ON st.station_id = cp.station_id;

-- V8. Session bills with station and car names
CREATE OR REPLACE VIEW public.v_session_cost_detail
WITH (security_invoker = true) AS
SELECT sc.session_id,
       sc.user_id,
       cs.start_time,
       st.station_name,
       uv.brand || ' ' || uv.model AS vehicle,
       sc.energy_kwh,
       sc.price_per_kwh,
       sc.subtotal_amount,
       sc.vat_rate,
       sc.vat_amount,
       sc.total_amount
FROM public.session_cost sc
JOIN public.charging_session cs ON cs.session_id = sc.session_id
JOIN public.charger_point cp    ON cp.charger_id = cs.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
JOIN public.user_vehicle uv     ON uv.vehicle_id = cs.vehicle_id;

REVOKE ALL ON public.v_wallet_statement, public.v_session_cost_detail FROM anon;
GRANT SELECT ON public.v_wallet_statement, public.v_session_cost_detail TO authenticated;
