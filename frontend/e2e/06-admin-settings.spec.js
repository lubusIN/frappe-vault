import { test, expect } from '@playwright/test'
import { ADMIN_AUTH_FILE } from '../playwright.config.js'
import { createEphemeralVaultUser, deleteEphemeralVaultUser } from './helpers/users.js'

test.describe('Admin Settings, Expiry Reminders & Role Isolation', () => {
  let testUser = null
  let originalSettings = null

  test.beforeAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    const res = await adminCtx.request.get(
      '/api/method/frappe_vault.api.settings.get_expiry_reminder_settings',
    )
    expect(res.ok()).toBeTruthy()
    originalSettings = (await res.json()).message

    testUser = await createEphemeralVaultUser(adminCtx, csrf, 'role_iso')
    await adminCtx.close()
  })

  test.afterAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    if (originalSettings) {
      await adminCtx.request.post(
        '/api/method/frappe_vault.api.settings.update_expiry_reminder_settings',
        {
          headers: { 'X-Frappe-CSRF-Token': csrf },
          data: {
            disable_expiry_reminders: originalSettings.disable_expiry_reminders,
            enable_expiry_reminder_emails: originalSettings.enable_expiry_reminder_emails,
            expiry_reminder_schedule: originalSettings.expiry_reminder_schedule,
          },
        },
      )
    }

    await deleteEphemeralVaultUser(adminCtx, csrf, testUser)
    await adminCtx.close()
  })

  test('Vault Admin can access admin routes and Settings tabs including Expiry Reminders', async ({ page }) => {
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    // Arrange email-disabled state before checking disabled default toggle
    await page.request.post(
      '/api/method/frappe_vault.api.settings.update_expiry_reminder_settings',
      {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: {
          disable_expiry_reminders: 0,
          enable_expiry_reminder_emails: 0,
          expiry_reminder_schedule: originalSettings?.expiry_reminder_schedule || '30, 7, 1, 0',
        },
      },
    )

    await page.goto('/vault/shares')
    await expect(page).toHaveURL(/\/vault\/shares/)

    await page.goto('/vault/audit')
    await expect(page).toHaveURL(/\/vault\/audit/)

    await page.goto('/vault')
    await page.locator('nav').getByRole('button').first().click()
    await page.getByText('Settings', { exact: true }).click()

    await expect(page.getByText('Users')).toBeVisible()
    await expect(page.getByText('Invite User')).toBeVisible()
    await expect(page.getByText('Accounts')).toBeVisible()
    await expect(page.getByText('Templates')).toBeVisible()
    await expect(page.getByText('Expiry Reminders')).toBeVisible()

    await page.getByRole('tab', { name: 'Profile' }).click()
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()

    await page.getByRole('tab', { name: 'Appearance' }).click()
    await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
    await expect(page.getByText('Theme', { exact: true })).toBeVisible()

    await page.getByRole('tab', { name: 'Users' }).click()
    await expect(page.getByText(testUser.email).first()).toBeVisible()

    // Clicking "+ New -> Invite New User" should jump to the Invite User tab
    await page.getByRole('button', { name: 'New' }).click()
    await page.getByText('Invite New User', { exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Send Invites' })).toBeVisible()
    await expect(page.getByText('Invite By Email', { exact: true })).toBeVisible()
    await expect(page.getByText('Invite As', { exact: true })).toBeVisible()

    await page.getByRole('tab', { name: 'Accounts' }).click()
    await expect(page.getByRole('heading', { name: 'Email Accounts', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add Account' })).toBeVisible()

    await page.getByRole('tab', { name: 'Templates' }).click()
    await expect(page.getByRole('heading', { name: 'Email Templates', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New' })).toBeVisible()

    await page.getByRole('tab', { name: 'Expiry Reminders' }).click()
    await expect(page.getByText('Outgoing Email', { exact: true })).toBeVisible()
    await expect(page.getByText('In-App Expiry Reminders', { exact: true })).toBeVisible()
    await expect(page.getByText('Email Expiry Reminders', { exact: true })).toBeVisible()
    await expect(page.getByText('Reminder Schedule (days before expiry)', { exact: true })).toBeVisible()

    // Ensure In-App Expiry Reminders switch is enabled before editing schedule
    const inAppSwitch = page.getByRole('switch').first()
    const emailSwitch = page.getByRole('switch').nth(1)
    if ((await inAppSwitch.getAttribute('aria-checked')) === 'false') {
      await inAppSwitch.click()
    }

    // When no outgoing Email Account exists, Configure Email must be visible and Email switch OFF/disabled
    const configureBtn = page.getByRole('button', { name: 'Configure Email' })
    const noOutgoingEmail = !originalSettings?.has_outgoing_email
    if (noOutgoingEmail) {
      await expect(configureBtn).toBeVisible()
      await expect(emailSwitch).toHaveAttribute('aria-checked', 'false')
      await expect(emailSwitch).toBeDisabled()
    }

    // Save Reminder Schedule directly via UI button
    const scheduleInput = page.getByPlaceholder('30, 7, 1, 0')
    await scheduleInput.fill('30, 14, 7, 1, 0')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.getByText('Expiry reminder settings saved')).toBeVisible()

    // Reload and confirm saved schedule persists in the UI input
    await page.reload()
    await page.locator('nav').getByRole('button').first().click()
    await page.getByText('Settings', { exact: true }).click()
    await page.getByRole('tab', { name: 'Expiry Reminders' }).click()
    await expect(page.getByPlaceholder('30, 7, 1, 0')).toHaveValue('30, 14, 7, 1, 0')

    // Turning In-App reminders OFF disables Email switch and Reminder Schedule input
    const inAppSwitchAfterReload = page.getByRole('switch').first()
    const emailSwitchAfterReload = page.getByRole('switch').nth(1)
    await inAppSwitchAfterReload.click()
    await expect(emailSwitchAfterReload).toBeDisabled()
    await expect(page.getByPlaceholder('30, 7, 1, 0')).toBeDisabled()
    // Toggle back ON for clean state
    await inAppSwitchAfterReload.click()
    await expect(page.getByPlaceholder('30, 7, 1, 0')).toBeEnabled()

    // Configure Email button jumps straight to Accounts tab
    if (noOutgoingEmail) {
      await page.getByRole('button', { name: 'Configure Email' }).click()
      await expect(page.getByRole('heading', { name: 'Email Accounts', exact: true })).toBeVisible()
    }
  })

  test('Vault Admin can update expiry reminder settings and outgoing email validation is enforced', async ({ page }) => {
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    const getRes = await page.request.get(
      '/api/method/frappe_vault.api.settings.get_expiry_reminder_settings',
    )
    expect(getRes.ok()).toBeTruthy()
    const current = (await getRes.json()).message
    expect(current).toHaveProperty('disable_expiry_reminders')
    expect(current).toHaveProperty('enable_expiry_reminder_emails')
    expect(current).toHaveProperty('has_outgoing_email')

    const updRes = await page.request.post(
      '/api/method/frappe_vault.api.settings.update_expiry_reminder_settings',
      {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: {
          disable_expiry_reminders: 0,
          enable_expiry_reminder_emails: 0,
          expiry_reminder_schedule: '30, 14, 7, 1, 0',
        },
      },
    )
    expect(updRes.ok()).toBeTruthy()
    const updated = (await updRes.json()).message
    expect(updated.expiry_reminder_schedule).toBe('30, 14, 7, 1, 0')
    expect(updated.enable_expiry_reminder_emails).toBe(0)

    if (!current.has_outgoing_email) {
      const badRes = await page.request.post(
        '/api/method/frappe_vault.api.settings.update_expiry_reminder_settings',
        {
          headers: { 'X-Frappe-CSRF-Token': csrf },
          data: {
            disable_expiry_reminders: 0,
            enable_expiry_reminder_emails: 1,
            expiry_reminder_schedule: '30, 7, 1, 0',
          },
        },
      )
      expect(badRes.status()).toBeGreaterThanOrEqual(400)
    }
  })

  test('Standard Vault User is redirected from admin routes and blocked from admin settings API & tabs', async ({ browser }) => {
    const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const loginRes = await userCtx.request.post('/api/method/login', {
      data: { usr: testUser.email, pwd: testUser.password },
    })
    expect(loginRes.ok()).toBeTruthy()

    const page = await userCtx.newPage()
    await page.goto('/vault/shares')
    await expect(page).not.toHaveURL(/\/vault\/shares/)

    await page.goto('/vault/audit')
    await expect(page).not.toHaveURL(/\/vault\/audit/)

    await page.goto('/vault')
    const userCsrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    // Admin settings GET API must be blocked
    const getRes = await userCtx.request.get(
      '/api/method/frappe_vault.api.settings.get_expiry_reminder_settings',
    )
    expect(getRes.status()).toBe(403)
    expect((await getRes.json()).exc_type).toBe('PermissionError')

    // Admin settings POST API with valid payload must be rejected with PermissionError
    const updRes = await userCtx.request.post(
      '/api/method/frappe_vault.api.settings.update_expiry_reminder_settings',
      {
        headers: { 'X-Frappe-CSRF-Token': userCsrf },
        data: {
          disable_expiry_reminders: 0,
          enable_expiry_reminder_emails: 0,
          expiry_reminder_schedule: '30, 7, 1, 0',
        },
      },
    )
    expect(updRes.status()).toBe(403)
    expect((await updRes.json()).exc_type).toBe('PermissionError')

    // Admin Settings tabs must be hidden in UI
    await page.getByRole('button', { name: /Vault/i }).first().click()
    await page.getByText('Settings', { exact: true }).click()
    await expect(page.getByRole('tab', { name: 'Profile' })).toBeVisible()
    await expect(page.getByText('Expiry Reminders')).toHaveCount(0)
    await expect(page.getByText('Invite User')).toHaveCount(0)

    await userCtx.close()
  })
})
