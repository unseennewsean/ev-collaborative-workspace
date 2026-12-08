-- ========================================================
-- AIE313 Mini Project: EV Charging (User-Side System)
-- File 1/4: Schema, constraints, RLS, signup trigger
-- Based on Activity W5-1; run in the Supabase SQL Editor.
-- ========================================================

-- Drop in reverse dependency order
DROP TABLE IF EXISTS public.wallet_transaction CASCADE;
DROP TABLE IF EXISTS public.charging_session CASCADE;
DROP TABLE IF EXISTS public.reservation CASCADE;
DROP TABLE IF EXISTS public.charger_point CASCADE;
DROP TABLE IF EXISTS public.charging_station CASCADE;
DROP TABLE IF EXISTS public.user_vehicle CASCADE;
DROP TABLE IF EXISTS public.plug_type_lkp CASCADE;
DROP TABLE IF EXISTS public.ev_user CASCADE;

-- 1. plug_type_lkp: connector master lookup
CREATE TABLE public.plug_type_lkp (
    plug_type_code TEXT PRIMARY KEY,
    display_name   TEXT NOT NULL,
    current_type   TEXT NOT NULL CHECK (current_type IN ('AC', 'DC')),
    description    TEXT
);

INSERT INTO public.plug_type_lkp (plug_type_code, display_name, current_type, description) VALUES
('TYPE2',   'Type 2 (Mennekes)',          'AC', 'Standard European AC connector'),
('CCS2',    'Combined Charging System 2', 'DC', 'Standard European DC fast charging'),
('CHADEMO', 'CHAdeMO',                    'DC', 'Japanese DC fast charging standard'),
('GBT',     'GB/T',                       'DC', 'Chinese national standard');

-- 2. ev_user: driver profile extending auth.users (shared user table)
CREATE TABLE public.ev_user (
    user_id        UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    phone          TEXT NOT NULL,
    email          TEXT NOT NULL UNIQUE,
    wallet_balance DECIMAL(10, 2) NOT NULL DEFAULT 0.00 CHECK (wallet_balance >= 0),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. user_vehicle: registered EVs
CREATE TABLE public.user_vehicle (
    vehicle_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID NOT NULL REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    vin            TEXT NOT NULL UNIQUE,
    brand          TEXT NOT NULL,
    model          TEXT NOT NULL,
    battery_kwh    DECIMAL(5, 1) NOT NULL CHECK (battery_kwh > 0),
    plug_type_code TEXT NOT NULL REFERENCES public.plug_type_lkp(plug_type_code),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. charging_station: shared with the hardware side (merge later)
CREATE TABLE public.charging_station (
    station_id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    station_name      TEXT NOT NULL,
    location_lat_long TEXT NOT NULL,
    district          TEXT NOT NULL,
    operating_hours   TEXT NOT NULL,
    address           TEXT NOT NULL,
    operator_id       UUID,  -- will reference the operator profile table after the merge
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. charger_point: driver-facing charger (hardware details live in charger_unit later)
CREATE TABLE public.charger_point (
    charger_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    station_id     UUID NOT NULL REFERENCES public.charging_station(station_id) ON DELETE CASCADE,
    plug_type_code TEXT NOT NULL REFERENCES public.plug_type_lkp(plug_type_code),
    max_power_kw   DECIMAL(5, 2) NOT NULL CHECK (max_power_kw > 0),
    price_per_kwh  DECIMAL(6, 2) NOT NULL CHECK (price_per_kwh >= 0),
    status         TEXT NOT NULL DEFAULT 'Available'
                   CHECK (status IN ('Available', 'Reserved', 'Charging', 'Faulted', 'Offline')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. reservation
CREATE TABLE public.reservation (
    reservation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID NOT NULL REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    charger_id     UUID NOT NULL REFERENCES public.charger_point(charger_id) ON DELETE CASCADE,
    reserved_time  TIMESTAMPTZ NOT NULL,
    duration_min   INT NOT NULL DEFAULT 60 CHECK (duration_min > 0),
    status         TEXT NOT NULL DEFAULT 'Pending'
                   CHECK (status IN ('Pending', 'Confirmed', 'Completed', 'Cancelled', 'No-Show')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. charging_session
CREATE TABLE public.charging_session (
    session_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    vehicle_id   UUID NOT NULL REFERENCES public.user_vehicle(vehicle_id) ON DELETE RESTRICT,
    charger_id   UUID NOT NULL REFERENCES public.charger_point(charger_id) ON DELETE CASCADE,
    start_time   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    end_time     TIMESTAMPTZ,
    energy_kwh   DECIMAL(8, 2) NOT NULL DEFAULT 0.00 CHECK (energy_kwh >= 0),
    total_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00 CHECK (total_amount >= 0),
    status       TEXT NOT NULL DEFAULT 'Completed'
                 CHECK (status IN ('Active', 'Completed', 'Failed')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_time IS NULL OR end_time >= start_time)
);

-- 8. wallet_transaction: positive = money in, negative = money out
CREATE TABLE public.wallet_transaction (
    transaction_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          UUID NOT NULL REFERENCES public.ev_user(user_id) ON DELETE CASCADE,
    session_id       UUID REFERENCES public.charging_session(session_id) ON DELETE SET NULL,
    transaction_type TEXT NOT NULL CHECK (transaction_type IN ('TOPUP', 'PAYMENT', 'REFUND', 'FEE')),
    amount           DECIMAL(10, 2) NOT NULL,
    payment_method   TEXT NOT NULL
                     CHECK (payment_method IN ('PROMPTPAY', 'CREDIT_CARD', 'BANK_TRANSFER', 'WALLET')),
    status           TEXT NOT NULL DEFAULT 'Completed'
                     CHECK (status IN ('Pending', 'Completed', 'Failed')),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (transaction_type IN ('TOPUP', 'REFUND') AND amount > 0) OR
        (transaction_type IN ('PAYMENT', 'FEE')  AND amount < 0)
    )
);

-- Indexes (foreign keys and common filters)
CREATE INDEX idx_wallet_tx_user      ON public.wallet_transaction(user_id, created_at);
CREATE INDEX idx_session_user        ON public.charging_session(user_id, start_time);
CREATE INDEX idx_session_charger     ON public.charging_session(charger_id);
CREATE INDEX idx_reservation_user    ON public.reservation(user_id);
CREATE INDEX idx_reservation_charger ON public.reservation(charger_id, reserved_time);
CREATE INDEX idx_charger_station     ON public.charger_point(station_id);
CREATE INDEX idx_vehicle_user        ON public.user_vehicle(user_id);

-- ========================================================
-- Signup trigger: creates the ev_user row when someone registers
-- (name and phone come from the signup form's user metadata)
-- ========================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.ev_user (user_id, name, phone, email)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data ->> 'name', 'New driver'),
        COALESCE(NEW.raw_user_meta_data ->> 'phone', ''),
        NEW.email
    )
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ========================================================
-- Row Level Security
-- ========================================================
ALTER TABLE public.plug_type_lkp       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ev_user             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_vehicle        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.charging_station    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.charger_point       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.charging_session    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transaction  ENABLE ROW LEVEL SECURITY;

-- Reference data: anyone can read
CREATE POLICY "Public read plug types" ON public.plug_type_lkp    FOR SELECT USING (true);
CREATE POLICY "Public read stations"   ON public.charging_station FOR SELECT USING (true);
CREATE POLICY "Public read chargers"   ON public.charger_point    FOR SELECT USING (true);

-- Profile: each user manages their own row
CREATE POLICY "Users read own profile"   ON public.ev_user FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users update own profile" ON public.ev_user FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Vehicles: full CRUD on own rows
CREATE POLICY "Users read own vehicles"   ON public.user_vehicle FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own vehicles" ON public.user_vehicle FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own vehicles" ON public.user_vehicle FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own vehicles" ON public.user_vehicle FOR DELETE USING (auth.uid() = user_id);

-- Reservations: full CRUD on own rows
CREATE POLICY "Users read own reservations"   ON public.reservation FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own reservations" ON public.reservation FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own reservations" ON public.reservation FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own reservations" ON public.reservation FOR DELETE USING (auth.uid() = user_id);

-- Sessions and wallet: read-only for the owner (written by the charger/billing side)
CREATE POLICY "Users read own sessions"            ON public.charging_session   FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users view own wallet transactions" ON public.wallet_transaction FOR SELECT USING (auth.uid() = user_id);
