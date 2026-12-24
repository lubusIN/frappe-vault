import { test, expect } from '@playwright/test'
import { ADMIN_AUTH_FILE } from '../playwright.config.js'
import { createEphemeralVaultUser, deleteEphemeralVaultUser } from './helpers/users.js'

test.describe('Folders & Nested Hierarchy (Full CRUD, Reparenting, Cascade Share & Revocation)', () => {
  let vaultUser = null
  const createdFolders = []
  const createdSecrets = []
  let activeShare = null

  test.beforeAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)
    vaultUser = await createEphemeralVaultUser(adminCtx, csrf, 'folders')
    await adminCtx.close()
  })

  test.afterAll(async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)

    if (activeShare) {
      await adminCtx.request.post('/api/method/frappe_vault.api.sharing.unshare', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { share_name: activeShare },
      })
    }
    while (createdSecrets.length > 0) {
      const s = createdSecrets.pop()
      await adminCtx.request.post('/api/method/frappe_vault.api.secrets.delete', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { name: s },
      })
    }
    while (createdFolders.length > 0) {
      const f = createdFolders.pop()
      await adminCtx.request.post('/api/method/frappe_vault.api.folders.delete', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { name: f, delete_secrets: true },
      })
    }
    await deleteEphemeralVaultUser(adminCtx, csrf, vaultUser)
    await adminCtx.close()
  })

  test('covers 3-level nested folders, rename, secret placement, cascade share/revoke, reparenting, and delete modes', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: ADMIN_AUTH_FILE })
    const page = await adminCtx.newPage()
    await page.goto('/vault/secrets')
    const csrf = await page.evaluate(() => window.csrf_token || window.frappe?.csrf_token)
    const stamp = Date.now()

    // 1. Create Root A, Root B, Subfolder (under Root A), and Sub-inner Subfolder (under Subfolder)
    const rootAName = `E2E RootA ${stamp}`
    const rootBName = `E2E RootB ${stamp}`
    const subName = `E2E Sub ${stamp}`
    const subInnerName = `E2E SubInner ${stamp}`

    const createFolder = async (folder_name, parent_vault_folder = '', is_group = 1) => {
      const res = await adminCtx.request.post('/api/method/frappe_vault.api.folders.create', {
        headers: { 'X-Frappe-CSRF-Token': csrf },
        data: { folder_name, parent_vault_folder, is_group },
      })
      expect(res.ok(), `Create folder ${folder_name} failed: ${res.status()}`).toBeTruthy()
      const name = (await res.json()).message?.name
      createdFolders.push(name)
      return name
    }

    const rootA = await createFolder(rootAName, '', 1)
    const rootB = await createFolder(rootBName, '', 1)
    const sub = await createFolder(subName, rootA, 1)
    const subInner = await createFolder(subInnerName, sub, 0)

    // 2. Rename sub-inner folder
    const subInnerRenamed = `E2E SubInner Renamed ${stamp}`
    const renameRes = await adminCtx.request.post('/api/method/frappe_vault.api.folders.update', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name: subInner, folder_name: subInnerRenamed },
    })
    expect(renameRes.ok()).toBeTruthy()
    const renamedDocName = (await renameRes.json()).message?.name || subInner
    if (renamedDocName !== subInner) {
      const idx = createdFolders.indexOf(subInner)
      if (idx !== -1) createdFolders[idx] = renamedDocName
    }
    const renamedFolderDoc = (await (await adminCtx.request.get(
      `/api/resource/Vault Folder/${encodeURIComponent(renamedDocName)}`,
    )).json()).data
    expect(renamedFolderDoc?.folder_name).toBe(subInnerRenamed)

    // 3. Place secret inside deepest sub-inner folder
    const secretTitle = `E2E Deep Secret ${stamp}`
    const sRes = await adminCtx.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { title: secretTitle, secret_type: 'Password', password: 'DeepPassword!1', folder: renamedDocName },
    })
    expect(sRes.ok(), `Create deep secret failed: ${sRes.status()} ${await sRes.text()}`).toBeTruthy()
    const deepSecret = (await sRes.json()).message?.name
    createdSecrets.push(deepSecret)

    await page.reload()
    await expect(page.getByText(rootAName).first()).toBeVisible()
    await expect(page.getByText(secretTitle).first()).toBeVisible()

    // 4. Cascade share Root A -> Vault User can read secret inside Sub-inner folder
    const shRes = await adminCtx.request.post('/api/method/frappe_vault.api.sharing.share', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        shared_name: rootA,
        shared_doctype: 'Vault Folder',
        share_type: 'User',
        user: vaultUser.email,
        permission_level: 'View Only',
        cascade_permissions: 1,
      },
    })
    expect(shRes.ok()).toBeTruthy()
    activeShare = (await shRes.json()).message?.name

    const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const loginRes = await userCtx.request.post('/api/method/login', {
      data: { usr: vaultUser.email, pwd: vaultUser.password },
    })
    expect(loginRes.ok()).toBeTruthy()

    const canReadBefore = await userCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(canReadBefore.ok()).toBeTruthy()

    // 5. Revoke Root A share WHILE the deep secret is still accessible -> verify access flips from 200 to 403
    const canReadBeforeUnshare = await userCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(canReadBeforeUnshare.ok()).toBeTruthy()

    const unshareRes = await adminCtx.request.post('/api/method/frappe_vault.api.sharing.unshare', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { share_name: activeShare },
    })
    expect(unshareRes.ok()).toBeTruthy()

    const canReadAfterUnshare = await userCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(canReadAfterUnshare.status()).toBe(403)
    const unshareErrBody = await canReadAfterUnshare.json()
    expect(unshareErrBody.exc_type).toBe('PermissionError')
    activeShare = null

    // 6. Re-share Root A, then reparent Subfolder to Root B -> cascaded access drops with 403 PermissionError
    const reShareRes = await adminCtx.request.post('/api/method/frappe_vault.api.sharing.share', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: {
        shared_name: rootA,
        shared_doctype: 'Vault Folder',
        share_type: 'User',
        user: vaultUser.email,
        permission_level: 'View Only',
        cascade_permissions: 1,
      },
    })
    expect(reShareRes.ok()).toBeTruthy()
    activeShare = (await reShareRes.json()).message?.name

    const canReadBeforeMove = await userCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(canReadBeforeMove.ok()).toBeTruthy()

    const reparentRes = await adminCtx.request.post('/api/method/frappe_vault.api.folders.update', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name: sub, parent_vault_folder: rootB },
    })
    expect(reparentRes.ok()).toBeTruthy()
    const movedSubDoc = (await (await adminCtx.request.get(
      `/api/resource/Vault Folder/${encodeURIComponent(sub)}`,
    )).json()).data
    expect(movedSubDoc?.parent_vault_folder).toBe(rootB)

    const canReadAfterMove = await userCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(canReadAfterMove.status()).toBe(403)
    const moveErrBody = await canReadAfterMove.json()
    expect(moveErrBody.exc_type).toBe('PermissionError')

    await adminCtx.request.post('/api/method/frappe_vault.api.sharing.unshare', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { share_name: activeShare },
    })
    activeShare = null
    await userCtx.close()

    // 7. Delete Sub-inner folder WITH delete_secrets: false -> secret must still exist
    const delKeepRes = await adminCtx.request.post('/api/method/frappe_vault.api.folders.delete', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name: renamedDocName, delete_secrets: false },
    })
    expect(delKeepRes.ok()).toBeTruthy()
    createdFolders.splice(createdFolders.indexOf(renamedDocName), 1)
    const goneKeepFolder = await adminCtx.request.get(
      `/api/resource/Vault Folder/${encodeURIComponent(renamedDocName)}`,
    )
    expect(goneKeepFolder.status()).toBe(404)

    const survivingSecret = await adminCtx.request.get(
      `/api/method/frappe_vault.api.secrets.get?name=${encodeURIComponent(deepSecret)}`,
    )
    expect(survivingSecret.ok()).toBeTruthy()

    // 8. Create a dedicated secret inside `sub`, delete `sub` with delete_secrets: true, verify both are gone
    const subSecretRes = await adminCtx.request.post('/api/method/frappe_vault.api.secrets.create', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { title: `E2E Sub Delete Secret ${stamp}`, secret_type: 'Password', password: 'SubDelete!1', folder: sub },
    })
    expect(subSecretRes.ok()).toBeTruthy()
    const subSecret = (await subSecretRes.json()).message?.name
    createdSecrets.push(subSecret)

    const delSubRes = await adminCtx.request.post('/api/method/frappe_vault.api.folders.delete', {
      headers: { 'X-Frappe-CSRF-Token': csrf },
      data: { name: sub, delete_secrets: true },
    })
    expect(delSubRes.ok()).toBeTruthy()
    createdFolders.splice(createdFolders.indexOf(sub), 1)
    createdSecrets.splice(createdSecrets.indexOf(subSecret), 1)

    const goneSubFolder = await adminCtx.request.get(`/api/resource/Vault Folder/${encodeURIComponent(sub)}`)
    expect(goneSubFolder.status()).toBe(404)
    const goneSubSecret = await adminCtx.request.get(
      `/api/resource/Vault Secret/${encodeURIComponent(subSecret)}`,
    )
    expect(goneSubSecret.status()).toBe(404)

    await adminCtx.close()
  })
})
