-- ========================================================
-- AIE313 Mini Project: EV Charging (User-Side System)
-- File 2/4: Seed data (run after 01_schema.sql)
-- Deterministic and safe to re-run (run 01_schema.sql first to reset the tables).
-- Sizes: 40 users, 50 vehicles, 12 stations, 48 chargers,
--        60 reservations, 150 sessions, ~260 wallet transactions
-- Seeded users cannot log in (no password); register a real
-- account through the web app to test login.
-- ========================================================

-- 1. auth.users (needed because ev_user references it).
--    The signup trigger creates a placeholder ev_user row for each;
--    step 2 overwrites it with the real seed values.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
SELECT md5('ev_user:' || n)::uuid,
       '00000000-0000-0000-0000-000000000000',
       'authenticated', 'authenticated',
       'driver' || n || '@example.com',
       '',
       NOW(), NOW() - make_interval(days => 120 + n), NOW(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{}'::jsonb
FROM generate_series(1, 40) AS n
ON CONFLICT (id) DO NOTHING;

-- 2. ev_user
INSERT INTO public.ev_user (user_id, name, phone, email, wallet_balance, created_at)
SELECT md5('ev_user:' || n)::uuid,
       (ARRAY['Somchai','Anong','Niran','Pimchanok','Kittipong','Suda','Thanawat','Naree','Arthit','Malee',
              'Chaiwat','Siriporn','Wichai','Orawan','Prasert','Duangjai','Sakda','Ratree','Boonmee','Jintana'])[1 + n % 20]
       || ' ' ||
       (ARRAY['Srisuk','Charoen','Wongsa','Phuket','Rattana','Boonyarit','Saetang','Thongdee','Kaewmanee',
              'Suwan','Jaidee','Prasert','Intharat','Methee','Sukjai'])[1 + (n * 3) % 15],
       '08' || lpad(((n::bigint * 7919317) % 100000000)::text, 8, '0'),
       'driver' || n || '@example.com',
       0.00,
       NOW() - make_interval(days => 120 + n)
FROM generate_series(1, 40) AS n
ON CONFLICT (user_id) DO UPDATE
SET name = EXCLUDED.name, phone = EXCLUDED.phone,
    email = EXCLUDED.email, created_at = EXCLUDED.created_at;

-- 3. user_vehicle: 50 vehicles (users 1-10 own two)
INSERT INTO public.user_vehicle (vehicle_id, user_id, vin, brand, model, battery_kwh, plug_type_code, created_at)
SELECT md5('vehicle:' || n)::uuid,
       md5('ev_user:' || CASE WHEN n <= 40 THEN n ELSE n - 40 END)::uuid,
       'VIN' || lpad(n::text, 6, '0') || 'EV' || lpad((n * 7919 % 10000)::text, 4, '0'),
       m.brand, m.model, m.battery_kwh, m.plug,
       NOW() - make_interval(days => 110)
FROM generate_series(1, 50) AS n
JOIN (VALUES
    (0, 'BYD',    'Atto 3',     60.5, 'CCS2'),
    (1, 'MG',     'MG4',        64.0, 'CCS2'),
    (2, 'Tesla',  'Model 3',    57.5, 'CCS2'),
    (3, 'Nissan', 'Leaf',       40.0, 'CHADEMO'),
    (4, 'ORA',    'Good Cat',   47.8, 'GBT'),
    (5, 'Hyundai','Ioniq 5',    72.6, 'CCS2'),
    (6, 'Neta',   'V',          38.5, 'GBT'),
    (7, 'Volvo',  'XC40 Recharge', 78.0, 'CCS2'),
    (8, 'MG',     'ZS EV',      51.1, 'TYPE2'),
    (9, 'BYD',    'Dolphin',    44.9, 'CCS2')
) AS m(k, brand, model, battery_kwh, plug) ON m.k = n % 10;

-- 4. charging_station: 12 stations around Bangkok
INSERT INTO public.charging_station (station_id, station_name, location_lat_long, district, operating_hours, address, created_at)
SELECT md5('station:' || s.n)::uuid, s.name, s.latlong, s.district, s.hours, s.addr,
       NOW() - make_interval(days => 200)
FROM (VALUES
    (1,  'Rangsit University Hub',      '13.9680,100.5870', 'Pathum Thani',  '24 hours',    'Phahonyothin Rd, Lak Hok, Pathum Thani'),
    (2,  'Chatuchak EV Point',          '13.8030,100.5500', 'Chatuchak',     '06:00-22:00', 'Kamphaeng Phet 2 Rd, Chatuchak, Bangkok'),
    (3,  'Ladprao Plaza Charge',        '13.8160,100.5610', 'Lat Phrao',     '08:00-23:00', 'Lat Phrao Rd, Chatuchak, Bangkok'),
    (4,  'Sukhumvit 24 Fast Charge',    '13.7240,100.5690', 'Khlong Toei',   '24 hours',    'Sukhumvit Soi 24, Khlong Toei, Bangkok'),
    (5,  'Silom Business Charge',       '13.7280,100.5340', 'Bang Rak',      '07:00-21:00', 'Silom Rd, Bang Rak, Bangkok'),
    (6,  'Bang Na Mega Charge',         '13.6680,100.6350', 'Bang Na',       '10:00-22:00', 'Bang Na-Trat Rd, Bang Na, Bangkok'),
    (7,  'Ratchada Night Hub',          '13.7790,100.5740', 'Din Daeng',     '24 hours',    'Ratchadaphisek Rd, Din Daeng, Bangkok'),
    (8,  'Thonburi Riverside Charge',   '13.7220,100.4900', 'Thon Buri',     '06:00-20:00', 'Charoen Nakhon Rd, Khlong San, Bangkok'),
    (9,  'Don Mueang Airport Charge',   '13.9130,100.6070', 'Don Mueang',    '24 hours',    'Vibhavadi Rangsit Rd, Don Mueang, Bangkok'),
    (10, 'Nonthaburi Civic Charge',     '13.8620,100.5140', 'Nonthaburi',    '07:00-22:00', 'Tiwanon Rd, Mueang, Nonthaburi'),
    (11, 'Bearing Transit Charge',      '13.6610,100.6040', 'Samut Prakan',  '08:00-20:00', 'Sukhumvit Rd, Mueang, Samut Prakan'),
    (12, 'Suvarnabhumi Hub',            '13.6900,100.7500', 'Bang Phli',     '24 hours',    'Bang Na-Trat Km.15, Bang Phli, Samut Prakan')
) AS s(n, name, latlong, district, hours, addr);

-- 5. charger_point: 4 chargers per station (48 total)
INSERT INTO public.charger_point (charger_id, station_id, plug_type_code, max_power_kw, price_per_kwh, status, created_at)
SELECT md5('charger:' || s.n || ':' || c.k)::uuid,
       md5('station:' || s.n)::uuid,
       CASE c.k
            WHEN 1 THEN 'TYPE2'
            WHEN 2 THEN 'CCS2'
            WHEN 3 THEN 'CCS2'
            ELSE (ARRAY['CHADEMO','GBT','CCS2'])[1 + s.n % 3]
       END,
       CASE c.k WHEN 1 THEN 22 WHEN 2 THEN 60 WHEN 3 THEN 120 ELSE 50 END,
       CASE c.k WHEN 1 THEN 6.50 WHEN 2 THEN 8.50 WHEN 3 THEN 10.00 ELSE 8.00 END + (s.n % 3) * 0.50,
       CASE WHEN (s.n * 4 + c.k) % 11 = 0 THEN 'Faulted'
            WHEN (s.n * 4 + c.k) % 7  = 0 THEN 'Offline'
            WHEN (s.n * 4 + c.k) % 5  = 0 THEN 'Charging'
            WHEN (s.n * 4 + c.k) % 9  = 0 THEN 'Reserved'
            ELSE 'Available' END,
       NOW() - make_interval(days => 190)
FROM generate_series(1, 12) AS s(n)
CROSS JOIN generate_series(1, 4) AS c(k);

-- 6. reservation: 60 rows, mix of statuses (last two statuses are in the future)
INSERT INTO public.reservation (reservation_id, user_id, charger_id, reserved_time, duration_min, status, created_at)
SELECT md5('reservation:' || n)::uuid,
       md5('ev_user:' || (1 + (n * 7) % 40))::uuid,
       ch.charger_id,
       CASE WHEN n % 10 IN (8, 9)
            THEN NOW() + make_interval(hours => 2 + n)
            ELSE NOW() - make_interval(days => 1 + (n * 3) % 80, hours => 8 + (n * 5) % 12) END,
       (ARRAY[30, 45, 60, 90, 120])[1 + n % 5],
       CASE n % 10 WHEN 0 THEN 'Completed' WHEN 1 THEN 'Completed' WHEN 2 THEN 'Completed'
                   WHEN 3 THEN 'Completed' WHEN 4 THEN 'Completed'
                   WHEN 5 THEN 'Cancelled' WHEN 6 THEN 'Cancelled'
                   WHEN 7 THEN 'No-Show'
                   WHEN 8 THEN 'Confirmed' ELSE 'Pending' END,
       NOW() - make_interval(days => 90)
FROM generate_series(1, 60) AS n
JOIN (SELECT charger_id, ROW_NUMBER() OVER (ORDER BY charger_id) AS rn FROM public.charger_point) ch
  ON ch.rn = ((n * 5) % 48) + 1;

-- 7. charging_session: 150 sessions, each on a charger matching the vehicle's plug type
INSERT INTO public.charging_session
       (session_id, user_id, vehicle_id, charger_id, start_time, end_time, energy_kwh, total_amount, status, created_at)
WITH v AS (
    SELECT vehicle_id, user_id, plug_type_code, battery_kwh,
           ROW_NUMBER() OVER (ORDER BY vin) AS rn,
           COUNT(*) OVER () AS cnt
    FROM public.user_vehicle
),
cp AS (
    SELECT charger_id, plug_type_code, max_power_kw, price_per_kwh,
           ROW_NUMBER() OVER (PARTITION BY plug_type_code ORDER BY charger_id) AS rn,
           COUNT(*)     OVER (PARTITION BY plug_type_code)                       AS cnt
    FROM public.charger_point
),
base AS (
    SELECT n, v.vehicle_id, v.user_id, cp.charger_id, cp.max_power_kw, cp.price_per_kwh,
           (n % 25 = 0) AS failed,
           -- energy taken = 15% to 74% of the car's battery
           ROUND((v.battery_kwh * (0.15 + (abs(hashtext('energy' || n)) % 60) / 100.0))::numeric, 2) AS kwh,
           -- start times are generated in Bangkok local time (06:00 to 20:59)
           (date_trunc('day', NOW() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')
                                    - make_interval(days => 1 + (n * 5) % 90)
                                    + make_interval(hours => 6 + (n * 3) % 15,
                                                    mins  => (n * 7) % 60) AS st
    FROM generate_series(1, 150) AS n
    JOIN v  ON v.rn  = ((n * 7) % v.cnt) + 1
    JOIN cp ON cp.plug_type_code = v.plug_type_code
           AND cp.rn = (n % cp.cnt) + 1
)
SELECT md5('session:' || n)::uuid, user_id, vehicle_id, charger_id,
       st,
       st + make_interval(mins => CASE WHEN failed THEN 3
                                       ELSE GREATEST(15, CEIL(kwh / (max_power_kw * 0.8) * 60))::int END),
       CASE WHEN failed THEN 0 ELSE kwh END,
       CASE WHEN failed THEN 0 ELSE ROUND(kwh * price_per_kwh, 2) END,
       CASE WHEN failed THEN 'Failed' ELSE 'Completed' END,
       st
FROM base;

-- 8. wallet_transaction
-- 8a. Top-ups (2 per user, a third for even-numbered users)
INSERT INTO public.wallet_transaction (transaction_id, user_id, transaction_type, amount, payment_method, status, created_at)
SELECT md5('topup:' || u || ':' || t.k)::uuid,
       md5('ev_user:' || u)::uuid,
       'TOPUP',
       CASE t.k WHEN 1 THEN 2000 + 500 * (u % 3)
                WHEN 2 THEN 1000 + 500 * (u % 4)
                ELSE 1500 END,
       (ARRAY['PROMPTPAY','CREDIT_CARD','BANK_TRANSFER'])[1 + (u + t.k) % 3],
       'Completed',
       NOW() - make_interval(days => 100 + t.k * 5 + u % 7)
FROM generate_series(1, 40) AS u
CROSS JOIN generate_series(1, 3) AS t(k)
WHERE t.k < 3 OR u % 2 = 0;

-- 8b. Payments for every completed session (negative, paid from the wallet)
INSERT INTO public.wallet_transaction (transaction_id, user_id, session_id, transaction_type, amount, payment_method, status, created_at)
SELECT md5('payment:' || session_id)::uuid, user_id, session_id, 'PAYMENT',
       -total_amount, 'WALLET', 'Completed', end_time
FROM public.charging_session
WHERE status = 'Completed';

-- 8c. Goodwill refunds (10%) on some completed sessions
INSERT INTO public.wallet_transaction (transaction_id, user_id, session_id, transaction_type, amount, payment_method, status, created_at)
SELECT md5('refund:' || session_id)::uuid, user_id, session_id, 'REFUND',
       ROUND(total_amount * 0.10, 2), 'WALLET', 'Completed', end_time + INTERVAL '1 day'
FROM (SELECT cs.*, ROW_NUMBER() OVER (ORDER BY session_id) AS rn
      FROM public.charging_session cs WHERE status = 'Completed') s
WHERE rn % 15 = 0;

-- 8d. No-show fees (50 THB) for no-show reservations
INSERT INTO public.wallet_transaction (transaction_id, user_id, transaction_type, amount, payment_method, status, created_at)
SELECT md5('fee:' || reservation_id)::uuid, user_id, 'FEE', -50.00, 'WALLET', 'Completed',
       reserved_time + make_interval(mins => duration_min)
FROM public.reservation
WHERE status = 'No-Show';

-- 9. Wallet balance = sum of completed transactions
UPDATE public.ev_user u
SET wallet_balance = COALESCE((SELECT SUM(amount)
                               FROM public.wallet_transaction w
                               WHERE w.user_id = u.user_id AND w.status = 'Completed'), 0);
