# Frappe Vault Frontend & E2E Tests

## Test Layers

1. **Unit & Component Tests (Vitest + Vue Test Utils)**
   - Location: `frontend/src/__tests__/`
   - Runs fast in `jsdom` with mocked `frappe-ui` (no live bench required).
   ```bash
   cd frontend
   yarn test
   # Watch mode
   yarn test:watch
   ```

2. **End-to-End Browser Tests (Playwright)**
   - Location: `frontend/e2e/`
   - Runs against any live Frappe bench or site URL via `BASE_URL`.
   - Test suites:
     - `auth.setup.js` — Authenticates via `/api/method/login` and saves session state (`e2e/.auth/admin.json`).
     - `01-navigation.spec.js` — Sidebar routes & mobile viewport layout.
     - `02-secrets-crud.spec.js` — Full CRUD across all 8 secret types (`Password`, `API Key`, `Credit Card`, `Database`, `SSH Key`, `Media`, `Note`, `Other`) and every field, bookmark/unbookmark, password reveal preserving TOTP & 6-digit code modal, expiry date badge lifecycle, and Notifications panel.
     - `03-security-boundaries.spec.js` — Guest & `Vault User` security boundaries (TOTP masking, REST privilege escalation blocks, demo/log cleanup blocks, OTL revocation on `unshare()`, scoped `get_user_info` & `total_secrets`, bad input handling, invalid invitation key rejection).
     - `04-folders.spec.js` — 3-level nested folder tree (root → subfolder → sub-inner subfolder), rename, secret placement, cascade share & revoke, reparenting across roots, and delete modes (keep secrets vs delete secrets).
     - `05-sharing-permissions.spec.js` — Admin → User A → User B sharing matrix (`View Only`, `Edit` preserving TOTP, `Full Control`, and `Revoke`).
     - `06-admin-settings.spec.js` — Admin vs `Vault User` route isolation, Settings modal tabs, Expiry Reminders settings (get/update, outgoing email validation, non-admin API & tab blocking).

## Running Playwright E2E

First-time browser setup:
```bash
cd frontend
npx playwright install chromium
```

Run against any running Frappe site by passing `BASE_URL` (and credentials if different from `Administrator` / `admin`):
```bash
# Headless run (Desktop + Mobile Chrome)
BASE_URL=http://localhost:8000 ADMIN_USER=Administrator ADMIN_PASS=admin yarn test:e2e

# Watch in a visible Chrome window (Desktop Chrome)
BASE_URL=http://localhost:8000 ADMIN_USER=Administrator ADMIN_PASS=admin yarn test:e2e:headed --project=setup --project=chromium

# Slow-motion Chrome (700ms pause between actions)
BASE_URL=http://localhost:8000 SLOW_MO=700 yarn test:e2e:headed --project=setup --project=chromium

# Interactive Playwright UI (step-by-step timeline & DOM inspector)
BASE_URL=http://localhost:8000 yarn test:e2e:ui

# View last HTML report
yarn test:e2e:report
```
