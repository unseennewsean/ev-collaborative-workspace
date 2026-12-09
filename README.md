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
- `src/chatWeb.js` – AI assistant page used by both workspaces (history, evidence: tool/SQL + raw result table)
- `supabase/functions/chat/index.ts` – Edge Function: LLM tool calling (method A) + checked Text-to-SQL (method B), logs to `chat_logs`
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
8. `08_chat_assistant.sql` – `chat_readonly_query` (read-only Text-to-SQL runner) and `chat_logs` policies

Then give your account partner rights:

```sql
UPDATE public.ev_user SET role = 'operator' WHERE email = 'you@example.com';
```

Accounts with role `driver` can open the Partner console but its controls are disabled.

Wallet top-up, charging start and stop still go only through the existing RPCs; the browser never writes balances or bills.

## Realtime

`07_partner_access.sql` adds the tables to the `supabase_realtime` publication. Both workspaces debounce events (450 ms) and do not re-render while the user is typing in a field, has a half-filled form, has a dialog open, or is in edit mode; the held refresh runs as soon as they finish. Switching workspace always re-fetches.

## AI assistant (Chat)

Architecture: browser → Supabase Edge Function `chat` → LLM (OpenAI-compatible API) → tools / read-only SQL → Supabase (with the user's JWT, so RLS applies) → answer + evidence → `chat_logs`.

- Method A, tool calling: `find_available_chargers`, `get_station_performance`, `get_monthly_revenue`, `get_reservation_summary`, `get_my_summary`, `get_my_charging_history`, `get_my_reservations`
- Method B, Text-to-SQL: `run_sql` → checked in the function (SELECT only, whitelisted views/tables) → `chat_readonly_query` (STABLE, SECURITY INVOKER, 5 s timeout, max 200 rows)
- Every answer shows the tool called, the SQL, and the raw rows. History is saved in `chat_logs` (bonus).

Deploy (Supabase CLI, run in the project folder):

```bash
npx supabase login
npx supabase link --project-ref sdrkcknvkkxvvtqrunay
npx supabase secrets set LLM_API_KEY=your-key
# optional, defaults to Groq llama-3.3-70b-versatile:
npx supabase secrets set LLM_BASE_URL=https://api.groq.com/openai/v1 LLM_MODEL=llama-3.3-70b-versatile
npx supabase functions deploy chat --no-verify-jwt
```

Other providers (any OpenAI-compatible endpoint):

| Provider | LLM_BASE_URL | LLM_MODEL example |
|---|---|---|
| Groq | https://api.groq.com/openai/v1 | llama-3.3-70b-versatile |
| Google Gemini | https://generativelanguage.googleapis.com/v1beta/openai | gemini-2.5-flash (add LLM_REASONING_EFFORT=none for faster replies) |
| OpenAI | https://api.openai.com/v1 | gpt-4o-mini |
| Anthropic Claude | https://api.anthropic.com/v1 | claude-haiku-4-5 |

The API key lives only in Supabase Secrets. It is never in the browser bundle or the repo.
