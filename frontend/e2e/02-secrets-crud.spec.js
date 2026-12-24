import { test, expect } from '@playwright/test'

function localDateOffset(days) {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

test.describe('Secrets CRUD (All Types, All Fields, Bookmark, TOTP & Expiry)', () => {
  const createdSecrets = []
  let csrf = null

  test.beforeEach(async ({ page }) => {
    await page.goto('/vault')
    csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)
    expect(csrf).toBeTruthy()
  })

  test.afterEach(async ({ page }) => {
    const failed = []
    const remaining = [...createdSecrets]
    createdSecrets.length = 0
    for (const name of remaining) {
      if (!name || !csrf) continue
      const res = await page.request.post('/api/method/frappe_vault.api.secrets.delete', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { name },
      })
      if (!res.ok()) {
        createdSecrets.push(name)
        failed.push(`${name} (${res.status()})`)
      }
    }
    if (failed.length > 0) {
      throw new Error(`Failed to clean up test secrets: ${failed.join(', ')}`)
    }
  })

  test('creates, reads, edits all fields, and deletes every secret type', async ({ page }) => {
    const stamp = Date.now()
    const cases = [
      {
        secret_type: 'Password',
        create: {
          title: `E2E Password ${stamp}`,
          url: 'https://example.com/login',
          username: 'pw_user',
          email: 'pw@example.com',
          password: 'InitialPassword!1',
          totp_secret: 'JBSWY3DPEHPK3PXP',
          notes: 'Initial password notes',
        },
        edit: {
          title: `E2E Password Edited ${stamp}`,
          url: 'https://example.com/new-login',
          username: 'pw_user_edited',
          email: 'pw_edited@example.com',
          password: 'UpdatedPassword!2',
          notes: 'Updated password notes',
        },
        verifyDecrypted: { password: 'UpdatedPassword!2' },
        verifyPlain: ['username', 'email', 'url', 'notes'],
      },
      {
        secret_type: 'API Key',
        create: {
          title: `E2E API Key ${stamp}`,
          url: 'https://api.example.com/v1',
          api_key: 'ak_initial_123',
          api_secret: 'sk_initial_456',
          totp_secret: 'JBSWY3DPEHPK3PXP',
          notes: 'Initial API notes',
        },
        edit: {
          title: `E2E API Key Edited ${stamp}`,
          url: 'https://api.example.com/v2',
          api_key: 'ak_updated_789',
          api_secret: 'sk_updated_012',
          notes: 'Updated API notes',
        },
        verifyDecrypted: { api_secret: 'sk_updated_012' },
        verifyPlain: ['url', 'api_key', 'notes'],
      },
      {
        secret_type: 'Credit Card',
        create: {
          title: `E2E Card ${stamp}`,
          card_holder: 'Alice Example',
          card_number: '4111111111111111',
          card_expiry: '08/28',
          card_cvv: '123',
          notes: 'Initial card notes',
        },
        edit: {
          title: `E2E Card Edited ${stamp}`,
          card_holder: 'Alice Updated',
          card_number: '4222222222222222',
          card_expiry: '12/30',
          card_cvv: '999',
          notes: 'Updated card notes',
        },
        verifyDecrypted: { card_number: '4222222222222222', card_cvv: '999' },
        verifyPlain: ['card_holder', 'card_expiry', 'notes'],
      },
      {
        secret_type: 'Database',
        create: {
          title: `E2E DB ${stamp}`,
          url: 'https://db.example.com',
          db_host: '127.0.0.1',
          db_port: '3306',
          db_name: 'vault_db',
          username: 'db_user',
          db_password: 'DbPassword!1',
          notes: 'Initial DB notes',
        },
        edit: {
          title: `E2E DB Edited ${stamp}`,
          url: 'https://db-replica.example.com',
          db_host: '10.0.0.5',
          db_port: '5432',
          db_name: 'vault_db_prod',
          username: 'db_admin',
          db_password: 'DbPassword!2',
          notes: 'Updated DB notes',
        },
        verifyDecrypted: { db_password: 'DbPassword!2' },
        verifyPlain: ['url', 'db_host', 'db_port', 'db_name', 'username', 'notes'],
      },
      {
        secret_type: 'SSH Key',
        create: {
          title: `E2E SSH ${stamp}`,
          url: 'ssh://10.0.0.10',
          username: 'ubuntu',
          ssh_private_key: '-----BEGIN OPENSSH PRIVATE KEY-----\nINITIAL\n-----END OPENSSH PRIVATE KEY-----',
          notes: 'Initial SSH notes',
        },
        edit: {
          title: `E2E SSH Edited ${stamp}`,
          url: 'ssh://10.0.0.20',
          username: 'root',
          ssh_private_key: '-----BEGIN OPENSSH PRIVATE KEY-----\nUPDATED\n-----END OPENSSH PRIVATE KEY-----',
          notes: 'Updated SSH notes',
        },
        verifyDecrypted: {},
        verifyPlain: ['url', 'username', 'ssh_private_key', 'notes'],
      },
      {
        secret_type: 'Media',
        create: {
          title: `E2E Media ${stamp}`,
          url: 'https://cdn.example.com/asset',
          notes: 'Initial media notes',
        },
        edit: {
          title: `E2E Media Edited ${stamp}`,
          url: 'https://cdn.example.com/asset-v2',
          notes: 'Updated media notes',
        },
        verifyDecrypted: {},
        verifyPlain: ['url', 'notes'],
      },
      {
        secret_type: 'Note',
        create: {
          title: `E2E Note ${stamp}`,
          url: 'https://docs.example.com/note',
          notes: 'Initial secure note body',
        },
        edit: {
          title: `E2E Note Edited ${stamp}`,
          url: 'https://docs.example.com/note-v2',
          notes: 'Updated secure note body',
        },
        verifyDecrypted: {},
        verifyPlain: ['url', 'notes'],
      },
      {
        secret_type: 'Other',
        create: {
          title: `E2E Other ${stamp}`,
          url: 'https://other.example.com',
          notes: 'Initial other notes',
        },
        edit: {
          title: `E2E Other Edited ${stamp}`,
          url: 'https://other.example.com/v2',
          notes: 'Updated other notes',
        },
        verifyDecrypted: {},
        verifyPlain: ['url', 'notes'],
      },
    ]

    for (const c of cases) {
      // Create
      const createRes = await page.request.post('/api/method/frappe_vault.api.secrets.create', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { secret_type: c.secret_type, ...c.create },
      })
      expect(createRes.ok(), `Create ${c.secret_type} failed: ${createRes.status()}`).toBeTruthy()
      const name = (await createRes.json()).message?.name
      expect(name).toBeTruthy()
      createdSecrets.push(name)

      // Update every field
      const updateRes = await page.request.post('/api/method/frappe_vault.api.secrets.update', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { name, ...c.edit },
      })
      const updateBody = await updateRes.text()
      expect(updateRes.ok(), `Update ${c.secret_type} failed: ${updateRes.status()} ${updateBody}`).toBeTruthy()

      // Read & verify plain fields
      const getRes = await page.request.get(
        `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(name)}`,
      )
      expect(getRes.ok(), `Get ${c.secret_type} failed: ${getRes.status()}`).toBeTruthy()
      const doc = (await getRes.json()).message
      expect(doc.title).toBe(c.edit.title)
      for (const field of c.verifyPlain) {
        expect(String(doc[field] ?? ''), `${c.secret_type}.${field}`).toBe(String(c.edit[field]))
      }

      // Decrypt & verify encrypted fields
      if (Object.keys(c.verifyDecrypted).length > 0) {
        const decRes = await page.request.post('/api/method/frappe_vault.api.secrets.decrypt', {
          headers: { 'X-Frappe-CSRF-Token': csrf },
          data: { name },
        })
        expect(decRes.ok(), `Decrypt ${c.secret_type} failed: ${decRes.status()}`).toBeTruthy()
        const decrypted = (await decRes.json()).message?.decrypted || {}
        for (const [field, expectedVal] of Object.entries(c.verifyDecrypted)) {
          expect(decrypted[field], `${c.secret_type} decrypted.${field}`).toBe(expectedVal)
        }
      }

      // Delete & verify gone
      const delRes = await page.request.post('/api/method/frappe_vault.api.secrets.delete', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { name },
      })
      expect(delRes.ok(), `Delete ${c.secret_type} failed: ${delRes.status()}`).toBeTruthy()
      createdSecrets.pop()

      const goneRes = await page.request.get(
        `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(name)}`,
      )
      expect(goneRes.status(), `Deleted ${c.secret_type} should not be readable`).toBeGreaterThanOrEqual(400)
    }
  })

  test('toggles bookmark on and off and persists state', async ({ page }) => {
    const createRes = await page.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        title: `E2E Bookmark ${Date.now()}`,
        secret_type: 'Password',
        password: 'BookmarkPassword!1',
      },
    })
    expect(createRes.ok()).toBeTruthy()
    const name = (await createRes.json()).message?.name
    createdSecrets.push(name)

    // Bookmark ON
    const onRes = await page.request.post('/api/method/frappe_vault.api.secrets.toggle_bookmark', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name },
    })
    expect(onRes.ok()).toBeTruthy()
    const afterOn = (await (await page.request.get(`/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(name)}`)).json()).message
    expect(afterOn.is_bookmark).toBeTruthy()

    // Bookmark OFF
    const offRes = await page.request.post('/api/method/frappe_vault.api.secrets.toggle_bookmark', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name },
    })
    expect(offRes.ok()).toBeTruthy()
    const afterOff = (await (await page.request.get(`/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(name)}`)).json()).message
    expect(afterOff.is_bookmark).toBeFalsy()
  })

  test('revealing password preserves TOTP field and generates 6-digit code', async ({ page }) => {
    const res = await page.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        title: `E2E TOTP Test ${Date.now()}`,
        secret_type: 'Password',
        username: 'e2e@example.com',
        password: 'E2E#Password!2026',
        totp_secret: 'JBSWY3DPEHPK3PXP',
      },
    })
    expect(res.ok()).toBeTruthy()
    const name = (await res.json()).message?.name
    createdSecrets.push(name)

    await page.goto(`/vault/secrets/${name}`)
    await expect(page.getByText('TOTP Secret (2FA)')).toBeVisible()

    await page.getByTitle('Reveal Password').click()
    await expect(page.getByText('E2E#Password!2026')).toBeVisible()
    await expect(page.getByText('TOTP Secret (2FA)')).toBeVisible()

    await page.getByTitle('Get TOTP Code').click()
    await expect(page.getByText(/^\d{3}\s\d{3}$/)).toBeVisible()
  })

  test('displays expiry date, updates badge lifecycle, and opens Notifications panel', async ({ page, isMobile }) => {
    const initialExpiry = localDateOffset(10)
    const updatedExpiry = localDateOffset(45)
    const todayStr = localDateOffset(0)

    const createRes = await page.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        title: `E2E Expiry API Key ${Date.now()}`,
        secret_type: 'API Key',
        api_key: 'ak_e2e_123',
        api_secret: 'sk_e2e_456',
        expires_on: initialExpiry,
      },
    })
    expect(createRes.ok()).toBeTruthy()
    const name = (await createRes.json()).message?.name
    createdSecrets.push(name)

    await page.goto(`/vault/secrets/${name}`)
    await expect(page.getByText('Expires On')).toBeVisible()
    await expect(page.getByText(initialExpiry)).toBeVisible()
    await expect(page.getByText(/In \d+d/)).toBeVisible()

    // Move >30 days out -> badge clears
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const dateInput = page.getByRole('combobox', { name: 'Expires On' })
    await dateInput.fill(updatedExpiry)
    await dateInput.press('Enter')
    await page.getByRole('button', { name: 'Save Changes' }).click()

    await expect(page.getByText(updatedExpiry)).toBeVisible()
    await expect(page.getByText(/In \d+d|Expires today|Expired/)).toHaveCount(0)

    // Move to today -> "Expires today" badge appears
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const dateInput2 = page.getByRole('combobox', { name: 'Expires On' })
    await dateInput2.fill(todayStr)
    await dateInput2.press('Enter')
    await page.getByRole('button', { name: 'Save Changes' }).click()

    await expect(page.getByText(todayStr)).toBeVisible()
    await expect(page.getByText('Expires today')).toBeVisible()

    // Open Notifications panel (desktop sidebar only)
    test.skip(isMobile, 'Notifications entry is only reachable from the desktop sidebar')
    await page.getByRole('button', { name: 'Notifications' }).click()
    await expect(page.getByText(/Notifications/i).first()).toBeVisible()
  })
})
