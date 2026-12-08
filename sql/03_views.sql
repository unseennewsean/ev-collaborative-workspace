-- ========================================================
-- AIE313 Mini Project: EV Charging (User-Side System)
-- File 3/4: Views (run after 02_seed_data.sql)
--
-- Security note:
--  * Per-user views use security_invoker, so Row Level Security applies
--    and each driver only sees their own rows.
--  * Station-level views hold aggregates only (no personal data), so
--    they run as the owner and are readable by logged-in users.
-- ========================================================

-- V1. Station utilization: chargers, completed sessions, energy, revenue, average duration
CREATE OR REPLACE VIEW public.v_station_utilization AS
SELECT st.station_id,
       st.station_name,
       st.district,
       COUNT(DISTINCT cp.charger_id)                                      AS charger_count,
       COUNT(cs.session_id) FILTER (WHERE cs.status = 'Completed')        AS completed_sessions,
       COALESCE(SUM(cs.energy_kwh), 0)                                    AS total_kwh,
       COALESCE(SUM(cs.total_amount), 0)                                  AS revenue_thb,
       ROUND(AVG(EXTRACT(EPOCH FROM (cs.end_time - cs.start_time)) / 60)
             FILTER (WHERE cs.status = 'Completed'), 1)                   AS avg_session_min
FROM public.charging_station st
JOIN public.charger_point cp         ON cp.station_id = st.station_id
LEFT JOIN public.charging_session cs ON cs.charger_id = cp.charger_id
GROUP BY st.station_id, st.station_name, st.district;

-- V2. Charger availability: what a driver sees when looking for a plug
CREATE OR REPLACE VIEW public.v_charger_availability AS
SELECT cp.charger_id,
       st.station_name,
       st.district,
       st.operating_hours,
       pl.display_name AS plug_type,
       pl.current_type,
       cp.max_power_kw,
       cp.price_per_kwh,
       cp.status,
       (cp.status = 'Available') AS is_bookable
FROM public.charger_point cp
JOIN public.charging_station st ON st.station_id = cp.station_id
JOIN public.plug_type_lkp pl    ON pl.plug_type_code = cp.plug_type_code;

-- V3. Monthly revenue: sessions, energy, revenue and active drivers per month
CREATE OR REPLACE VIEW public.v_monthly_revenue AS
SELECT DATE_TRUNC('month', start_time)::date AS month,
       COUNT(*)                              AS sessions,
       COUNT(DISTINCT user_id)               AS active_drivers,
       SUM(energy_kwh)                       AS total_kwh,
       SUM(total_amount)                     AS revenue_thb,
       ROUND(AVG(total_amount), 2)           AS avg_ticket_thb
FROM public.charging_session
WHERE status = 'Completed'
GROUP BY DATE_TRUNC('month', start_time);

-- V4. Reservation summary per station, with no-show rate
CREATE OR REPLACE VIEW public.v_reservation_summary AS
SELECT st.station_id,
       st.station_name,
       COUNT(*)                                                       AS total_reservations,
       SUM(CASE WHEN r.status = 'Completed' THEN 1 ELSE 0 END)        AS completed,
       SUM(CASE WHEN r.status = 'Cancelled' THEN 1 ELSE 0 END)        AS cancelled,
       SUM(CASE WHEN r.status = 'No-Show'   THEN 1 ELSE 0 END)        AS no_show,
       SUM(CASE WHEN r.status IN ('Pending', 'Confirmed') THEN 1 ELSE 0 END) AS upcoming,
       ROUND(100.0 * SUM(CASE WHEN r.status = 'No-Show' THEN 1 ELSE 0 END) / COUNT(*), 1) AS no_show_rate_pct
FROM public.reservation r
JOIN public.charger_point cp    ON cp.charger_id = r.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
GROUP BY st.station_id, st.station_name;

-- V5. Driver spending (per user; RLS applies)
CREATE OR REPLACE VIEW public.v_user_spending
WITH (security_invoker = true) AS
SELECT eu.user_id,
       eu.name,
       eu.wallet_balance,
       COALESCE(s.sessions, 0)  AS completed_sessions,
       COALESCE(s.kwh, 0)       AS total_kwh,
       COALESCE(s.spent, 0)     AS total_spent_thb,
       s.last_session
FROM public.ev_user eu
LEFT JOIN (
    SELECT user_id,
           COUNT(*)          AS sessions,
           SUM(energy_kwh)   AS kwh,
           SUM(total_amount) AS spent,
           MAX(start_time)   AS last_session
    FROM public.charging_session
    WHERE status = 'Completed'
    GROUP BY user_id
) s ON s.user_id = eu.user_id;

-- V6. Wallet audit: stored balance vs ledger total (per user; RLS applies)
CREATE OR REPLACE VIEW public.v_wallet_audit
WITH (security_invoker = true) AS
SELECT eu.user_id,
       eu.name,
       eu.wallet_balance,
       COALESCE(SUM(CASE WHEN wt.transaction_type = 'TOPUP'   THEN wt.amount END), 0) AS topups,
       COALESCE(SUM(CASE WHEN wt.transaction_type = 'PAYMENT' THEN wt.amount END), 0) AS payments,
       COALESCE(SUM(CASE WHEN wt.transaction_type = 'REFUND'  THEN wt.amount END), 0) AS refunds,
       COALESCE(SUM(CASE WHEN wt.transaction_type = 'FEE'     THEN wt.amount END), 0) AS fees,
       COALESCE(SUM(wt.amount), 0)                                                    AS ledger_total,
       eu.wallet_balance - COALESCE(SUM(wt.amount), 0)                                AS difference
FROM public.ev_user eu
LEFT JOIN public.wallet_transaction wt
       ON wt.user_id = eu.user_id AND wt.status = 'Completed'
GROUP BY eu.user_id, eu.name, eu.wallet_balance;

-- Supabase gives the anonymous (not logged in) role access to new objects by default.
-- Remove it so only logged-in users can read the views.
REVOKE ALL ON public.v_station_utilization, public.v_charger_availability,
              public.v_monthly_revenue, public.v_reservation_summary,
              public.v_user_spending, public.v_wallet_audit
FROM anon;

GRANT SELECT ON public.v_station_utilization, public.v_charger_availability,
                public.v_monthly_revenue, public.v_reservation_summary,
                public.v_user_spending, public.v_wallet_audit
TO authenticated;
