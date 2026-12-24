import { test, expect } from '@playwright/test'
import { ADMIN_AUTH_FILE } from '../playwright.config.js'
import { createEphemeralVaultUser, deleteEphemeralVaultUser } from './helpers/users.js'

test.describe('API Security Boundaries (Guest Context)', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('blocks unauthenticated access to protected Vault endpoints', async ({ request }) => {
    const endpoints = [
      { method: 'get', url: '/api/method/frappe_vault.api.secrets.list' },
      { method: 'post', url: '/api/method/frappe_vault.api.demo.clear_demo_data' },
      {
        method: 'post',
        url: '/api/resource/Vault Share',
        data: { share_type: 'User', shared_doctype: 'Vault Secret', shared_name: 'VS-0001' },
      },
      {
        method: 'post',
        url: '/api/resource/Vault One Time Link',
        data: { secret: 'VS-0001', max_views: 10 },
      },
    ]

    for (const ep of endpoints) {
      const res = ep.method === 'get'
        ? await request.get(ep.url)
        : await request.post(ep.url, { data: ep.data })

      expect(res.status(), `${ep.method.toUpperCase()} ${ep.url} should be blocked`).toBeGreaterThanOrEqual(400)
    }
  })
})

test.describe('Security & Permission Boundaries (Vault User)', () => {
  let adminUnsharedSecret = null
  let adminSharedSecret = null
  let adminExtraSecret = null
  let shareName = null
  let testUser = null
  let nonVaultUser = null

  test.beforeAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    testUser = await createEphemeralVaultUser(adminCtx, csrf, 'sec')

    const nonVaultEmail = `e2e_nonvault_${Date.now()}_${Math.floor(Math.random() * 1000)}@example.com`
    const nvRes = await adminCtx.request.post('/api/resource/User', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        email: nonVaultEmail,
        first_name: 'E2E NonVault',
        enabled: 1,
        user_type: 'Website User',
        send_welcome_email: 0,
      },
    })
    expect(nvRes.ok(), `Failed to create non-Vault test user: ${nvRes.status()}`).toBeTruthy()
    nonVaultUser = { email: nonVaultEmail, created: true }

    const s1 = await adminCtx.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        title: `E2E Admin Private ${Date.now()}`,
        secret_type: 'Password',
        password: 'AdminOnlySecret!99',
      },
    })
    expect(s1.ok()).toBeTruthy()
    adminUnsharedSecret = (await s1.json()).message?.name

    const s2 = await adminCtx.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        title: `E2E Shared TOTP ${Date.now()}`,
        secret_type: 'Password',
        username: 'shared@example.com',
        password: 'SharedPassword!99',
        totp_secret: 'JBSWY3DPEHPK3PXP',
      },
    })
    expect(s2.ok()).toBeTruthy()
    adminSharedSecret = (await s2.json()).message?.name

    const shareRes = await adminCtx.request.post('/api/method/frappe_vault.api.sharing.share', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        shared_name: adminSharedSecret,
        shared_doctype: 'Vault Secret',
        share_type: 'User',
        user: testUser.email,
        permission_level: 'View Only',
      },
    })
    expect(shareRes.ok()).toBeTruthy()
    shareName = (await shareRes.json()).message?.name

    await adminCtx.close()
  })

  test.afterAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    for (const name of [adminExtraSecret, adminUnsharedSecret, adminSharedSecret]) {
      if (name) {
        await adminCtx.request.post('/api/method/frappe_vault.api.secrets.delete', {
          headers: { 'X-Frappe-CSRF-Token': csrf },
          data: { name },
        })
      }
    }
    await deleteEphemeralVaultUser(adminCtx, csrf, testUser)
    await deleteEphemeralVaultUser(adminCtx, csrf, nonVaultUser)
    await adminCtx.close()
  })

  test('blocks REST privilege escalation, demo clear, log cleanup, and masks TOTP seed for View Only user', async ({ browser }) => {
    const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const loginRes = await userCtx.request.post('/api/method/login', {
      data: { usr: testUser.email, pwd: testUser.password },
    })
    expect(loginRes.ok(), 'Vault User login failed').toBeTruthy()

    const page = await userCtx.newPage()
    await page.goto(`/vault/secrets/${adminSharedSecret}`)
    const userCsrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    await expect(page.getByText('TOTP Secret (2FA)')).toBeVisible()
    await expect(page.getByTitle('Get TOTP Code')).toBeVisible()
    await expect(page.getByTitle('Reveal TOTP Secret (2FA)')).toHaveCount(0)
    await expect(page.getByTitle('Copy TOTP Secret (2FA)')).toHaveCount(0)

    await page.getByTitle('Reveal Password').click()
    await expect(page.getByText('SharedPassword!99')).toBeVisible()
    await expect(page.getByText('TOTP Secret (2FA)')).toBeVisible()

    const selfShare = await userCtx.request.post('/api/resource/Vault Share', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: {
        share_type: 'User',
        user: testUser.email,
        shared_doctype: 'Vault Secret',
        shared_name: adminUnsharedSecret,
        permission_level: 'Full Control',
      },
    })
    expect(selfShare.status()).toBe(403)

    const otlHack = await userCtx.request.post('/api/resource/Vault One Time Link', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { secret: adminUnsharedSecret, max_views: 100 },
    })
    expect(otlHack.status()).toBe(403)

    const demoClear = await userCtx.request.post('/api/method/frappe_vault.api.demo.clear_demo_data', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
    })
    expect(demoClear.status()).toBe(403)

    const logCleanup = await userCtx.request.post(
      '/api/method/frappe_vault.background_jobs.log_cleanup.cleanup_old_logs',
      { headers: { 'X-Frappe-CSRF-Token': userCsrf } },
    )
    expect(logCleanup.status()).toBe(403)

    const decryptRes = await userCtx.request.post('/api/method/frappe_vault.api.secrets.decrypt', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { name: adminSharedSecret },
    })
    expect(decryptRes.ok()).toBeTruthy()
    expect((await decryptRes.json()).message?.decrypted?.totp_secret).toBeNull()

    await userCtx.close()
  })

  test('revokes one-time links on unshare, scopes get_user_info and dashboard counts, and rejects invalid invite keys', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const adminPage = await adminCtx.newPage()
    await adminPage.goto('/vault')
    const adminCsrf = await adminPage.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const loginRes = await userCtx.request.post('/api/method/login', {
      data: { usr: testUser.email, pwd: testUser.password },
    })
    expect(loginRes.ok()).toBeTruthy()

    const userPage = await userCtx.newPage()
    await userPage.goto('/vault')
    const userCsrf = await userPage.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    // 1. User creates OTL -> Guest can consume once (with totp_secret masked) -> Admin unshares -> token rejected
    const linkRes = await userCtx.request.post('/api/method/frappe_vault.api.sharing.create_one_time_link', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { secret_name: adminSharedSecret, max_views: 5 },
    })
    expect(linkRes.ok()).toBeTruthy()
    const linkData = (await linkRes.json()).message
    expect(linkData?.token).toBeTruthy()

    const guestCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const validConsumeRes = await guestCtx.request.post('/api/method/frappe_vault.api.sharing.consume_link', {
      data: { token: linkData.token },
    })
    expect(validConsumeRes.ok()).toBeTruthy()
    const validConsumeBody = (await validConsumeRes.json()).message
    expect(validConsumeBody?.decrypted?.password).toBe('SharedPassword!99')
    expect(validConsumeBody?.decrypted?.totp_secret).toBeNull()

    const unshareRes = await adminCtx.request.post('/api/method/frappe_vault.api.sharing.unshare', {
      headers: { 'X-Frappe-CSRF-Token': adminCsrf },
      data: { share_name: shareName },
    })
    expect(unshareRes.ok()).toBeTruthy()

    const consumeRes = await guestCtx.request.post('/api/method/frappe_vault.api.sharing.consume_link', {
      data: { token: linkData.token },
    })
    const consumeBody = await consumeRes.json()
    expect(consumeBody.message?.error || consumeRes.status() >= 400).toBeTruthy()
    await guestCtx.close()

    // 2. get_user_info scopes users, omits user_type, and handles bad input safely
    const infoRes = await userCtx.request.post('/api/method/frappe_vault.api.session.get_user_info', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { users: JSON.stringify([testUser.email, nonVaultUser.email]) },
    })
    expect(infoRes.ok()).toBeTruthy()
    const infoList = (await infoRes.json()).message || []
    const names = infoList.map(u => u.name)
    expect(names).toContain(testUser.email)
    expect(names).not.toContain(nonVaultUser.email)
    for (const u of infoList) {
      expect(u).not.toHaveProperty('user_type')
    }

    const badInfoRes = await userCtx.request.post('/api/method/frappe_vault.api.session.get_user_info', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { users: JSON.stringify(123) },
    })
    expect(badInfoRes.ok()).toBeTruthy()
    expect((await badInfoRes.json()).message).toEqual([])

    // 3. get_chart(total_secrets) does not leak other users' counts
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)
    const adminBeforeRes = await adminCtx.request.post('/api/method/frappe_vault.api.dashboard.get_chart', {
      headers: { 'X-Frappe-CSRF-Token': adminCsrf },
      data: { name: 'total_secrets', type: 'number', from_date: weekAgo, to_date: tomorrow },
    })
    expect(adminBeforeRes.ok()).toBeTruthy()
    const adminBefore = (await adminBeforeRes.json()).message

    const beforeRes = await userCtx.request.post('/api/method/frappe_vault.api.dashboard.get_chart', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { name: 'total_secrets', type: 'number', from_date: weekAgo, to_date: tomorrow },
    })
    expect(beforeRes.ok()).toBeTruthy()
    const beforeChart = (await beforeRes.json()).message
    expect(typeof beforeChart?.value).toBe('number')
    expect(typeof beforeChart?.tooltip).toBe('string')

    const extraRes = await adminCtx.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': adminCsrf },
      data: {
        title: `E2E Admin Hidden ${Date.now()}`,
        secret_type: 'Password',
        password: 'HiddenFromUser!2026',
      },
    })
    expect(extraRes.ok()).toBeTruthy()
    adminExtraSecret = (await extraRes.json()).message?.name

    const adminAfterRes = await adminCtx.request.post('/api/method/frappe_vault.api.dashboard.get_chart', {
      headers: { 'X-Frappe-CSRF-Token': adminCsrf },
      data: { name: 'total_secrets', type: 'number', from_date: weekAgo, to_date: tomorrow },
    })
    expect(adminAfterRes.ok()).toBeTruthy()
    const adminAfter = (await adminAfterRes.json()).message
    expect(adminAfter.value).toBeGreaterThan(adminBefore.value)

    const afterRes = await userCtx.request.post('/api/method/frappe_vault.api.dashboard.get_chart', {
      headers: { 'X-Frappe-CSRF-Token': userCsrf },
      data: { name: 'total_secrets', type: 'number', from_date: weekAgo, to_date: tomorrow },
    })
    expect(afterRes.ok()).toBeTruthy()
    const afterChart = (await afterRes.json()).message
    expect(typeof afterChart?.value).toBe('number')
    expect(typeof afterChart?.tooltip).toBe('string')

    expect(afterChart.value).toBe(beforeChart.value)
    expect(afterChart.tooltip).toBe(beforeChart.tooltip)

    // 4. accept_invitation rejects invalid/plaintext keys
    const invRes = await userCtx.request.get('/api/method/frappe_vault.api.user.accept_invitation?key=invalid-key')
    expect(invRes.status()).toBeGreaterThanOrEqual(400)

    await userCtx.close()
    await adminCtx.close()
  })
})
