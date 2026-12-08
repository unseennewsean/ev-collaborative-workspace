-- ========================================================
-- File 6: wallet lock-down + top_up / start_charging / stop_charging
-- Run after 05_wallet_cost_trigger.sql. Safe to re-run.
--
-- Why functions? Under RLS a driver may only READ sessions, bills and wallet rows.
-- Money and sessions change only through the functions below. They run with
-- the owner's rights (SECURITY DEFINER), and the server works out the energy
-- and the price, so the browser can never choose its own price or balance.
--
-- The functions only INSERT a wallet_transaction row. The wallet triggers
-- (file 5) then change the balance by themselves.
-- ========================================================

-- 1. A driver may edit only name and phone on their own profile.
--    Without this, the "update own profile" policy would also let them
--    change wallet_balance straight from the browser.
REVOKE UPDATE ON public.ev_user FROM anon, authenticated;
GRANT  UPDATE (name, phone) ON public.ev_user TO authenticated;

-- 2. top_up: add money to my wallet (simulated payment, no real gateway)
CREATE OR REPLACE FUNCTION public.top_up(p_amount numeric, p_method text DEFAULT 'PROMPTPAY')
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid := auth.uid(); v_balance numeric;
BEGIN
    IF v_user IS NULL THEN RAISE EXCEPTION 'Please sign in first'; END IF;
    IF p_amount IS NULL OR p_amount < 20 OR p_amount > 10000 THEN
        RAISE EXCEPTION 'Top-up must be between 20 and 10,000 THB';
    END IF;
    IF p_method NOT IN ('PROMPTPAY', 'CREDIT_CARD', 'BANK_TRANSFER') THEN
        RAISE EXCEPTION 'Unknown payment method';
    END IF;

    -- the trigger adds p_amount to the balance
    INSERT INTO wallet_transaction (user_id, transaction_type, amount, payment_method, status)
    VALUES (v_user, 'TOPUP', p_amount, p_method, 'Completed');

    SELECT wallet_balance INTO v_balance FROM ev_user WHERE user_id = v_user;
    RETURN v_balance;
END $$;

-- 3. start_charging: open a session on a free charger that fits my car
CREATE OR REPLACE FUNCTION public.start_charging(p_vehicle uuid, p_charger uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid := auth.uid(); v_sid uuid;
BEGIN
    IF v_user IS NULL THEN RAISE EXCEPTION 'Please sign in first'; END IF;
    IF EXISTS (SELECT 1 FROM charging_session WHERE user_id = v_user AND status = 'Active') THEN
        RAISE EXCEPTION 'You already have an active charging session';
    END IF;
    IF (SELECT wallet_balance FROM ev_user WHERE user_id = v_user) < 50 THEN
        RAISE EXCEPTION 'Wallet balance is below 50 THB, please top up first';
    END IF;

    -- take the charger only if it is free AND its plug matches my car
    UPDATE charger_point SET status = 'Charging'
     WHERE charger_id = p_charger AND status = 'Available'
       AND plug_type_code = (SELECT plug_type_code FROM user_vehicle
                              WHERE vehicle_id = p_vehicle AND user_id = v_user);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Charger is not available or the plug does not match your car';
    END IF;

    INSERT INTO charging_session (user_id, vehicle_id, charger_id, status, energy_kwh, total_amount)
    VALUES (v_user, p_vehicle, p_charger, 'Active', 0, 0)
    RETURNING session_id INTO v_sid;
    RETURN v_sid;
END $$;

-- 4. stop_charging: close the session, write the bill, charge the wallet, free the charger
CREATE OR REPLACE FUNCTION public.stop_charging(p_session uuid, p_minutes numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    c_vat constant numeric := 0.07;   -- the price per kWh already includes 7% VAT
    v_user uuid := auth.uid();
    s record;
    v_kwh numeric; v_total numeric; v_subtotal numeric; v_vat numeric; v_bal numeric;
BEGIN
    IF v_user IS NULL THEN RAISE EXCEPTION 'Please sign in first'; END IF;

    SELECT cs.charger_id, uv.battery_kwh, cp.max_power_kw, cp.price_per_kwh INTO s
      FROM charging_session cs
      JOIN user_vehicle uv  ON uv.vehicle_id = cs.vehicle_id
      JOIN charger_point cp ON cp.charger_id = cs.charger_id
     WHERE cs.session_id = p_session AND cs.user_id = v_user AND cs.status = 'Active';
    IF NOT FOUND THEN RAISE EXCEPTION 'No active session found'; END IF;

    -- STEP 1. energy = power x 80% efficiency x time, never more than 90% of the battery
    v_kwh := ROUND(LEAST(s.battery_kwh * 0.9,
                         s.max_power_kw * 0.8 * GREATEST(p_minutes, 0) / 60.0)::numeric, 2);

    -- STEP 2. money: if the wallet cannot pay everything, bill only what it covers
    SELECT wallet_balance INTO v_bal FROM ev_user WHERE user_id = v_user FOR UPDATE;
    v_total := ROUND(v_kwh * s.price_per_kwh, 2);
    IF v_total > v_bal THEN
        v_kwh   := FLOOR(v_bal / s.price_per_kwh * 100) / 100;
        v_total := ROUND(v_kwh * s.price_per_kwh, 2);
    END IF;

    -- STEP 3. split the total into price before VAT and VAT
    v_subtotal := ROUND(v_total / (1 + c_vat), 2);
    v_vat      := v_total - v_subtotal;

    UPDATE charging_session
       SET status = CASE WHEN v_kwh > 0 THEN 'Completed' ELSE 'Failed' END,
           end_time = NOW(), energy_kwh = v_kwh, total_amount = v_total
     WHERE session_id = p_session;

    IF v_total > 0 THEN
        -- STEP 4. the bill (table session_cost)
        INSERT INTO session_cost (session_id, user_id, energy_kwh, price_per_kwh,
                                  vat_rate, subtotal_amount, vat_amount, total_amount)
        VALUES (p_session, v_user, v_kwh, s.price_per_kwh, c_vat, v_subtotal, v_vat, v_total);

        -- STEP 5. the payment (table wallet_transaction); the trigger takes it from the balance
        INSERT INTO wallet_transaction (user_id, session_id, transaction_type, amount, payment_method, status)
        VALUES (v_user, p_session, 'PAYMENT', -v_total, 'WALLET', 'Completed');
    END IF;

    UPDATE charger_point SET status = 'Available' WHERE charger_id = s.charger_id;

    RETURN jsonb_build_object(
        'energy_kwh', v_kwh, 'price_per_kwh', s.price_per_kwh,
        'subtotal', v_subtotal, 'vat', v_vat, 'vat_rate', c_vat,
        'total_amount', v_total, 'minutes', ROUND(p_minutes, 1),
        'balance', v_bal - v_total);
END $$;

-- 5. Only logged-in users may call the functions
REVOKE ALL ON FUNCTION public.top_up(numeric, text),
                       public.start_charging(uuid, uuid),
                       public.stop_charging(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.top_up(numeric, text),
                          public.start_charging(uuid, uuid),
                          public.stop_charging(uuid, numeric) TO authenticated;
