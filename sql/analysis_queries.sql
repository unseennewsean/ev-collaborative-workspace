-- ========================================================
-- AIE313 Mini Project: EV Charging (User-Side System)
-- analysis_queries.sql: 16 queries, 4 per group
-- Run after 01_schema.sql, 02_seed_data.sql and 03_views.sql.
-- Each query has its business question as a comment.
-- ========================================================


-- ########################################################
-- GROUP 1: SELECT with JOIN
-- ########################################################

-- Q1. [INNER JOIN, 5 tables]
-- Business question: Who charged recently, on which vehicle, and at which station?
SELECT cs.start_time::date        AS day,
       eu.name                    AS driver,
       uv.brand || ' ' || uv.model AS vehicle,
       st.station_name,
       cp.max_power_kw,
       cs.energy_kwh,
       cs.total_amount
FROM public.charging_session cs
JOIN public.ev_user eu          ON eu.user_id    = cs.user_id
JOIN public.user_vehicle uv     ON uv.vehicle_id = cs.vehicle_id
JOIN public.charger_point cp    ON cp.charger_id = cs.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
WHERE cs.status = 'Completed'
ORDER BY cs.start_time DESC
LIMIT 20;

-- Q2. [INNER JOIN, 3 tables]
-- Business question: Which DC fast chargers (50 kW or more) are free right now, cheapest first?
SELECT st.station_name,
       st.district,
       pl.display_name AS plug_type,
       cp.max_power_kw,
       cp.price_per_kwh
FROM public.charger_point cp
JOIN public.charging_station st ON st.station_id = cp.station_id
JOIN public.plug_type_lkp pl    ON pl.plug_type_code = cp.plug_type_code
WHERE pl.current_type = 'DC'
  AND cp.max_power_kw >= 50
  AND cp.status = 'Available'
ORDER BY cp.price_per_kwh, cp.max_power_kw DESC;

-- Q3. [INNER JOIN, 4 tables]
-- Business question: Which reservations are coming up, and who needs a reminder?
SELECT r.reserved_time,
       r.duration_min,
       r.status,
       eu.name  AS driver,
       eu.phone,
       st.station_name,
       pl.display_name AS plug_type
FROM public.reservation r
JOIN public.ev_user eu          ON eu.user_id    = r.user_id
JOIN public.charger_point cp    ON cp.charger_id = r.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
JOIN public.plug_type_lkp pl    ON pl.plug_type_code = cp.plug_type_code
WHERE r.status IN ('Pending', 'Confirmed')
ORDER BY r.reserved_time;

-- Q4. [INNER JOIN, 5 tables]
-- Business question: Which sessions were refunded, how much, and where did they happen?
SELECT eu.name AS driver,
       st.station_name,
       cs.total_amount AS session_amount,
       wt.amount       AS refund_amount,
       wt.created_at   AS refunded_at
FROM public.wallet_transaction wt
JOIN public.charging_session cs ON cs.session_id = wt.session_id
JOIN public.ev_user eu          ON eu.user_id    = wt.user_id
JOIN public.charger_point cp    ON cp.charger_id = cs.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
WHERE wt.transaction_type = 'REFUND'
ORDER BY wt.created_at DESC;


-- ########################################################
-- GROUP 2: Aggregate functions
-- ########################################################

-- Q5. [COUNT(*), COUNT(DISTINCT), SUM, AVG, MIN, MAX]
-- Business question: What are the headline numbers for completed charging sessions?
SELECT COUNT(*)                   AS sessions,
       COUNT(DISTINCT user_id)    AS distinct_drivers,
       COUNT(DISTINCT charger_id) AS distinct_chargers,
       SUM(energy_kwh)            AS total_kwh,
       SUM(total_amount)          AS total_revenue_thb,
       ROUND(AVG(total_amount), 2) AS avg_ticket_thb,
       MIN(total_amount)          AS smallest_ticket_thb,
       MAX(total_amount)          AS largest_ticket_thb
FROM public.charging_session
WHERE status = 'Completed';

-- Q6. [Aggregate + JOIN]
-- Business question: Does AC or DC charging bring in more energy and revenue?
SELECT pl.current_type,
       COUNT(*)                     AS sessions,
       SUM(cs.energy_kwh)           AS total_kwh,
       SUM(cs.total_amount)         AS revenue_thb,
       ROUND(AVG(cs.energy_kwh), 2) AS avg_kwh_per_session
FROM public.charging_session cs
JOIN public.charger_point cp ON cp.charger_id = cs.charger_id
JOIN public.plug_type_lkp pl ON pl.plug_type_code = cp.plug_type_code
WHERE cs.status = 'Completed'
GROUP BY pl.current_type;

-- Q7. [Aggregate + CASE WHEN]
-- Business question: How are all reservations split by outcome? (one row)
SELECT COUNT(*)                                                        AS total,
       SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END)           AS completed,
       SUM(CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END)           AS cancelled,
       SUM(CASE WHEN status = 'No-Show'   THEN 1 ELSE 0 END)           AS no_show,
       SUM(CASE WHEN status IN ('Pending','Confirmed') THEN 1 ELSE 0 END) AS upcoming,
       ROUND(100.0 * SUM(CASE WHEN status = 'No-Show' THEN 1 ELSE 0 END) / COUNT(*), 1) AS no_show_pct
FROM public.reservation;

-- Q8. [Aggregate + CASE WHEN]
-- Business question: How much money came in and went out of wallets, by type? (one row)
SELECT SUM(CASE WHEN transaction_type = 'TOPUP'   THEN amount ELSE 0 END) AS topups_thb,
       SUM(CASE WHEN transaction_type = 'PAYMENT' THEN amount ELSE 0 END) AS payments_thb,
       SUM(CASE WHEN transaction_type = 'REFUND'  THEN amount ELSE 0 END) AS refunds_thb,
       SUM(CASE WHEN transaction_type = 'FEE'     THEN amount ELSE 0 END) AS fees_thb,
       SUM(amount)                                                         AS net_wallet_thb,
       COUNT(*)                                                            AS transactions
FROM public.wallet_transaction
WHERE status = 'Completed';


-- ########################################################
-- GROUP 3: Grouping functions
-- ########################################################

-- Q9. [GROUP BY more than one column]
-- Business question: Which district and plug type combinations earn the most?
SELECT st.district,
       cp.plug_type_code,
       COUNT(*)             AS sessions,
       SUM(cs.energy_kwh)   AS total_kwh,
       SUM(cs.total_amount) AS revenue_thb
FROM public.charging_session cs
JOIN public.charger_point cp    ON cp.charger_id = cs.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
WHERE cs.status = 'Completed'
GROUP BY st.district, cp.plug_type_code
ORDER BY revenue_thb DESC;

-- Q10. [GROUP BY + HAVING]
-- Business question: Who are the loyal high spenders (3+ sessions and over 1,500 THB)?
SELECT eu.name,
       COUNT(*)             AS sessions,
       SUM(cs.total_amount) AS total_spent_thb
FROM public.charging_session cs
JOIN public.ev_user eu ON eu.user_id = cs.user_id
WHERE cs.status = 'Completed'
GROUP BY eu.user_id, eu.name
HAVING COUNT(*) >= 3 AND SUM(cs.total_amount) > 1500
ORDER BY total_spent_thb DESC;

-- Q11. [Window functions with ORDER BY: SUM, MAX, LAG]
-- Business question: How does revenue grow month by month, and what is the best month so far?
SELECT month,
       revenue_thb,
       SUM(revenue_thb) OVER (ORDER BY month)                     AS running_revenue_thb,
       MAX(revenue_thb) OVER (ORDER BY month)                     AS best_month_so_far_thb,
       revenue_thb - LAG(revenue_thb) OVER (ORDER BY month)       AS change_vs_prev_month
FROM public.v_monthly_revenue
ORDER BY month;

-- Q12. [GROUP BY ROLLUP]
-- Business question: What is revenue per station, per district, and overall?
SELECT COALESCE(district, 'ALL DISTRICTS')        AS district,
       COALESCE(station_name, 'ALL STATIONS')     AS station_name,
       SUM(completed_sessions)                    AS sessions,
       SUM(revenue_thb)                           AS revenue_thb
FROM public.v_station_utilization
GROUP BY ROLLUP (district, station_name)
ORDER BY district, station_name;


-- ########################################################
-- GROUP 4: Statistical and mathematical functions
-- ########################################################

-- Q13. [STDDEV, VARIANCE]
-- Business question: How much does the energy per session vary for AC and DC charging?
SELECT pl.current_type,
       COUNT(*)                          AS sessions,
       ROUND(AVG(cs.energy_kwh), 2)      AS mean_kwh,
       ROUND(STDDEV_SAMP(cs.energy_kwh), 2) AS stddev_kwh,
       ROUND(VAR_SAMP(cs.energy_kwh), 2) AS variance_kwh
FROM public.charging_session cs
JOIN public.charger_point cp ON cp.charger_id = cs.charger_id
JOIN public.plug_type_lkp pl ON pl.plug_type_code = cp.plug_type_code
WHERE cs.status = 'Completed'
GROUP BY pl.current_type;

-- Q14. [MODE, PERCENTILE_CONT]
-- Business question: What is the busiest hour of the day, and what is a typical (median) session size?
SELECT MODE() WITHIN GROUP (ORDER BY EXTRACT(HOUR FROM start_time AT TIME ZONE 'Asia/Bangkok')) AS busiest_hour_bkk,
       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY energy_kwh) AS median_kwh,
       PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY energy_kwh) AS p90_kwh
FROM public.charging_session
WHERE status = 'Completed';

-- Q15. [CORR, REGR_SLOPE]
-- Business question: Do cars with bigger batteries take more energy per session?
SELECT ROUND(CORR(uv.battery_kwh, cs.energy_kwh)::numeric, 3)        AS correlation,
       ROUND(REGR_SLOPE(cs.energy_kwh, uv.battery_kwh)::numeric, 3)  AS kwh_per_extra_battery_kwh,
       COUNT(*)                                                      AS sessions
FROM public.charging_session cs
JOIN public.user_vehicle uv ON uv.vehicle_id = cs.vehicle_id
WHERE cs.status = 'Completed';

-- Q16. [AVG, STDDEV, ABS, ROUND: z-score outliers]
-- Business question: Which sessions are unusually large (over 1.5 standard deviations above the mean)?
WITH stats AS (
    SELECT AVG(energy_kwh) AS mean_kwh, STDDEV_SAMP(energy_kwh) AS sd_kwh
    FROM public.charging_session
    WHERE status = 'Completed'
)
SELECT eu.name AS driver,
       st.station_name,
       cs.energy_kwh,
       ROUND((cs.energy_kwh - s.mean_kwh) / s.sd_kwh, 2) AS z_score
FROM public.charging_session cs
CROSS JOIN stats s
JOIN public.ev_user eu          ON eu.user_id    = cs.user_id
JOIN public.charger_point cp    ON cp.charger_id = cs.charger_id
JOIN public.charging_station st ON st.station_id = cp.station_id
WHERE cs.status = 'Completed'
  AND (cs.energy_kwh - s.mean_kwh) / s.sd_kwh > 1.5
ORDER BY z_score DESC;


-- ########################################################
-- EXTRA: cost table (session_cost) and wallet trigger
-- Run after 05_wallet_cost_trigger.sql
-- ########################################################

-- Q17. [JOIN + GROUP BY + SUM] Cost table
-- Business question: How much of our revenue is VAT, and how much is income before VAT, each month?
SELECT DATE_TRUNC('month', cs.start_time)::date AS month,
       COUNT(*)                  AS bills,
       SUM(sc.energy_kwh)        AS total_kwh,
       SUM(sc.subtotal_amount)   AS before_vat_thb,
       SUM(sc.vat_amount)        AS vat_thb,
       SUM(sc.total_amount)      AS total_thb
FROM public.session_cost sc
JOIN public.charging_session cs ON cs.session_id = sc.session_id
GROUP BY DATE_TRUNC('month', cs.start_time)
ORDER BY month;

-- Q18. [Trigger check] Wallet transaction
-- Business question: Did the wallet trigger keep every balance equal to its transaction history?
-- (Expect 0 rows: no driver has a difference.)
SELECT user_id, name, wallet_balance, ledger_total, difference
FROM public.v_wallet_audit
WHERE difference <> 0;
