-- ========================================================
-- File 7: Partner (station operator) access + realtime
-- Run after 01-06. Safe to re-run.
--
--  * ev_user.role            driver | operator | admin
--  * is_partner()            true when the signed-in user is an operator/admin
--  * Partner policies        add/edit stations and chargers, read and update bookings,
--                            read the name/phone of drivers who booked
--  * reservation guard       drivers may only create Pending bookings and cancel them;
--                            partners may only change the status of other people's bookings
--  * supabase_realtime       publish the tables both workspaces listen to
--
-- After running, give your account partner rights:
--   UPDATE public.ev_user SET role = 'operator' WHERE email = 'you@example.com';
-- ========================================================

-- 1. Role on the shared user table (drivers cannot change it: 06 only grants UPDATE on name, phone)
ALTER TABLE public.ev_user ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'driver';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ev_user_role_check') THEN
        ALTER TABLE public.ev_user
            ADD CONSTRAINT ev_user_role_check CHECK (role IN ('driver', 'operator', 'admin'));
    END IF;
END $$;

-- 2. Helper used by the policies. SECURITY DEFINER so it can read ev_user
--    without being blocked by (or looping through) ev_user's own RLS.
CREATE OR REPLACE FUNCTION public.is_partner()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM ev_user
         WHERE user_id = auth.uid() AND role IN ('operator', 'admin')
    );
$$;

REVOKE ALL ON FUNCTION public.is_partner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_partner() TO authenticated;

-- 3. Stations and chargers: partners can add and edit (no delete: sessions and bills point at them)
GRANT SELECT, INSERT, UPDATE ON public.charging_station TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.charger_point    TO authenticated;

DROP POLICY IF EXISTS "Partners insert stations" ON public.charging_station;
DROP POLICY IF EXISTS "Partners update stations" ON public.charging_station;
DROP POLICY IF EXISTS "Partners insert chargers" ON public.charger_point;
DROP POLICY IF EXISTS "Partners update chargers" ON public.charger_point;

CREATE POLICY "Partners insert stations" ON public.charging_station
    FOR INSERT TO authenticated WITH CHECK (public.is_partner());
CREATE POLICY "Partners update stations" ON public.charging_station
    FOR UPDATE TO authenticated USING (public.is_partner()) WITH CHECK (public.is_partner());
CREATE POLICY "Partners insert chargers" ON public.charger_point
    FOR INSERT TO authenticated WITH CHECK (public.is_partner());
CREATE POLICY "Partners update chargers" ON public.charger_point
    FOR UPDATE TO authenticated USING (public.is_partner()) WITH CHECK (public.is_partner());

-- 4. Bookings: partners see every booking and can change its status
DROP POLICY IF EXISTS "Partners read reservations"   ON public.reservation;
DROP POLICY IF EXISTS "Partners update reservations" ON public.reservation;

CREATE POLICY "Partners read reservations" ON public.reservation
    FOR SELECT TO authenticated USING (public.is_partner());
CREATE POLICY "Partners update reservations" ON public.reservation
    FOR UPDATE TO authenticated USING (public.is_partner()) WITH CHECK (public.is_partner());

-- 5. Partners can read the contact details of drivers (for the booking queue)
DROP POLICY IF EXISTS "Partners read driver profiles" ON public.ev_user;
CREATE POLICY "Partners read driver profiles" ON public.ev_user
    FOR SELECT TO authenticated USING (public.is_partner());

-- 6. Reservation guard
--    Driver on own booking : new bookings are always Pending; may only move to Pending/Cancelled.
--    Partner on others'    : may change the status only (not the time, charger or owner).
CREATE OR REPLACE FUNCTION public.reservation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_partner boolean := public.is_partner();
BEGIN
    -- Server-side jobs (no signed-in user) are not restricted
    IF v_uid IS NULL THEN RETURN NEW; END IF;

    IF TG_OP = 'INSERT' THEN
        IF NOT v_partner THEN NEW.status := 'Pending'; END IF;
        RETURN NEW;
    END IF;

    IF v_uid = OLD.user_id AND NOT v_partner THEN
        IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('Pending', 'Cancelled') THEN
            RAISE EXCEPTION 'This reservation can only be changed by the station';
        END IF;
        IF OLD.status IN ('Completed', 'Cancelled', 'No-Show') AND NEW.status IS DISTINCT FROM OLD.status THEN
            RAISE EXCEPTION 'This reservation can only be changed by the station';
        END IF;
    ELSIF v_uid <> OLD.user_id THEN
        IF NEW.user_id       IS DISTINCT FROM OLD.user_id
        OR NEW.charger_id    IS DISTINCT FROM OLD.charger_id
        OR NEW.reserved_time IS DISTINCT FROM OLD.reserved_time
        OR NEW.duration_min  IS DISTINCT FROM OLD.duration_min THEN
            RAISE EXCEPTION 'Only the booking status can be changed by the station';
        END IF;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_reservation_guard ON public.reservation;
CREATE TRIGGER trg_reservation_guard
    BEFORE INSERT OR UPDATE ON public.reservation
    FOR EACH ROW EXECUTE FUNCTION public.reservation_guard();

-- 7. Realtime: publish the tables the two workspaces subscribe to
DO $$
DECLARE t text;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH t IN ARRAY ARRAY['ev_user', 'user_vehicle', 'reservation', 'charging_session',
                                 'wallet_transaction', 'charger_point', 'charging_station']
        LOOP
            IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
            END IF;
        END LOOP;
    END IF;
END $$;

-- 8. Check
SELECT email, role FROM public.ev_user ORDER BY role DESC, email LIMIT 20;
