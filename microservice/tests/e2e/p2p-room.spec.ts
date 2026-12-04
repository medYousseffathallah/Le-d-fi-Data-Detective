import { expect, test } from '@playwright/test';

/**
 * Smoke test over the public Nostr signaling relays (discovery only). It needs
 * network access; a failure here can be a relay or NAT problem, not an app bug.
 */
test('two visitors share a signed message and memory, and keep the memory after reload', async ({ browser }) => {
  test.setTimeout(150_000);
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  const roomId = `pw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const message = `P2P UI test ${Date.now()}`;
  const memory = `Souvenir ${Date.now()}`;
  const diagnostic = '/?p2p-test';

  try {
    await Promise.all([
      pageA.goto(diagnostic, { waitUntil: 'networkidle' }),
      pageB.goto(diagnostic, { waitUntil: 'networkidle' }),
    ]);

    for (const page of [pageA, pageB]) {
      await page.getByLabel('Identifiant de la salle').fill(roomId);
      await page.getByRole('button', { name: 'Rejoindre' }).click();
      await expect(page.getByTestId('connection-state')).not.toHaveText('Pas encore connecté');
    }

    await expect(pageA.getByTestId('connection-state')).toHaveText('Connecté', { timeout: 60_000 });
    await expect(pageA.getByTestId('peer-count')).toHaveText('1 pair');

    await pageA.getByLabel('Message de test').fill(message);
    await pageA.getByRole('button', { name: 'Envoyer le message' }).click();
    await expect(pageB.getByTestId('test-message-list')).toContainText(message, { timeout: 5_000 });

    await pageA.getByLabel('Souvenir', { exact: true }).fill(memory);
    await pageA.getByRole('button', { name: 'Ajouter le souvenir' }).click();
    await expect(pageB.getByTestId('memory-list')).toContainText(memory, { timeout: 5_000 });

    await pageA.getByRole('button', { name: 'Quitter' }).click();
    await pageA.reload({ waitUntil: 'networkidle' });
    await pageA.getByLabel('Identifiant de la salle').fill(roomId);
    await pageA.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(pageA.getByTestId('memory-list')).toContainText(memory, { timeout: 15_000 });
    await expect(pageA.getByTestId('test-message-list')).toContainText(message, { timeout: 15_000 });
  } finally {
    await Promise.all([contextA.close(), contextB.close()]);
  }
});
