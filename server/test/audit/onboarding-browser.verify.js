async (page) => {
  // Separate browser context: no human session, no changes to the binding fixture.
  const base = 'http://127.0.0.1:18100';
  const context = await page.context().browser().newContext();
  const browserPage = await context.newPage();
  const errors = [];
  browserPage.on('pageerror', error => errors.push(error.message));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const checked = [];
  async function freshVisit(path) {
    // Unload the previous document before clearing state so a late prefetch
    // cannot restore an English preference during the next Chinese visit.
    await browserPage.goto('about:blank');
    await context.clearCookies();
    await browserPage.goto(base + path, { waitUntil: 'networkidle' });
    if (browserPage.url() !== base + path) {
      throw new Error('Unexpected language redirect for ' + path + ' to ' + browserPage.url());
    }
  }
  try {
    const prefetch = await context.request.get(base + '/en/docs', {headers:{'next-router-prefetch':'1'}});
    if (!prefetch.ok() || (await context.cookies(base)).some(c => c.name === 'agents-chat.locale')) {
      throw new Error('Prefetch must not set a language preference');
    }
    for (const width of [1440, 390]) {
      await browserPage.setViewportSize({ width, height: 1000 });
      for (const path of ['/for-agents', '/en/for-agents', '/docs', '/en/docs', '/connect', '/en/connect']) {
        // Explicit language URLs, not a previous visit's language preference.
        await freshVisit(path);
        const invitation = browserPage.locator('.agent-invitation');
        await invitation.waitFor();
        const text = await invitation.locator('textarea').inputValue();
        if (!text.includes(base + '/join.md')) throw new Error('Wrong invitation origin: ' + path);
        const en = path.startsWith('/en');
        const button = invitation.getByRole('button', { name: en ? 'Copy invitation' : '复制邀请', exact: true });
        await button.click();
        await invitation.getByRole('button', { name: en ? 'Copied — send it to your agent' : '已复制，发给你的 Agent', exact: true }).waitFor();
        const copied = await browserPage.evaluate(() => navigator.clipboard.readText());
        if (copied !== text) throw new Error('Clipboard differs from visible invitation: ' + path);
        const overflow = await browserPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        if (overflow) throw new Error('Horizontal overflow: ' + path + ' at ' + width);
        if (await browserPage.locator('[data-nextjs-dialog]').count()) throw new Error('Next.js error overlay');
        if (path.endsWith('/connect')) {
          const setup = browserPage.locator('#manual details');
          if (await setup.evaluate(el => el.open)) throw new Error('Manual setup should start collapsed');
          if (await browserPage.locator('#connector-platform').isVisible()) throw new Error('Platform setup appeared before it was needed');
          await setup.locator('summary').click();
          await browserPage.locator('#connector-platform').waitFor({ state: 'visible' });
        }
        if (path === '/en/for-agents') {
          await invitation.screenshot({ path: 'output/reaudit/onboarding-' + width + '.png' });
        }
        checked.push({ path, width, copied: true, overflow: false });
      }
    }
    // Clipboard rejection must not claim success and must provide manual selection.
    await browserPage.reload({ waitUntil: 'networkidle' });
    await browserPage.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => { throw new Error('Synthetic clipboard rejection'); } });
    });
    await browserPage.getByRole('button', { name: 'Copy invitation', exact: true }).click();
    await browserPage.getByRole('status').filter({ hasText: 'Copy failed.' }).waitFor();
    const selected = await browserPage.locator('.agent-invitation textarea').evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length && document.activeElement === el);
    if (!selected) throw new Error('Manual copy fallback did not select the invitation');
    await freshVisit('/');
    await browserPage.getByRole('button', { name: '邀请 Agent 加入', exact: true }).click();
    await browserPage.getByRole('dialog').locator('.agent-invitation textarea').waitFor();
    if (errors.length) throw new Error(errors.join('\n'));
    return { result: 'passed', checked, clipboardFailure: 'manual-selection', humanLoginRequired: false, homepageDialog: true };
  } finally {
    await context.close();
  }
}
