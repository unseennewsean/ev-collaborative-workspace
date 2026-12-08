# EV Charging Collaborative Workspace

Vite + Vanilla JavaScript + Supabase. Both workspaces share one Supabase client and one authenticated session.

## Run locally

```bash
npm install
npm run dev
```

The included `.env.local` contains the Supabase URL and publishable key supplied for this project. Keep `.env.local` out of source control. The key is a browser publishable key; never put a `service_role` or secret key in frontend code.

## Files

- `index.html` – app entry point
- `src/supabaseClient.js` – shared Supabase client, `mutateRows` (detects writes blocked by RLS) and Thai error messages
- `src/main.js` – auth, workspace switcher, colour theme per workspace, `confirmDialog`, debounced realtime refresher
- `src/myWeb.js` – EV User app (emerald theme): overview from `v_user_spending`, vehicles, bookings filtered by the car's plug type, wallet, charging, profile
- `src/friendWeb.js` – Partner console (indigo/slate theme): dashboard, stations and chargers (add station, add charger, change status, edit price, search and filter), booking queue (confirm / complete / no-show / cancel), revenue
- `src/style.css` – shared design system, scoped by `body[data-workspace="user" | "partner"]`

## SQL deployment

Run in order in the Supabase SQL Editor:

1. `01_schema.sql`
2. `02_seed_data.sql`
3. `03_views.sql`
4. `04_merge_integration.sql`
5. `05_wallet_cost_trigger.sql`
6. `06_charging_rpc.sql`
7. `07_partner_access.sql` – partner role, write policies for stations/chargers/bookings, booking guard trigger, realtime publication

Then give your account partner rights:

```sql
UPDATE public.ev_user SET role = 'operator' WHERE email = 'you@example.com';
```

Accounts with role `driver` can open the Partner console but its controls are disabled.

Wallet top-up, charging start and stop still go only through the existing RPCs; the browser never writes balances or bills.

## Realtime

`07_partner_access.sql` adds the tables to the `supabase_realtime` publication. Both workspaces debounce events (450 ms) and do not re-render while the user is typing in a field, has a half-filled form, has a dialog open, or is in edit mode; the held refresh runs as soon as they finish. Switching workspace always re-fetches.
