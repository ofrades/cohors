// npm install --prefix /tmp/board-browser playwright-core
// NODE_PATH=/tmp/board-browser/node_modules scripts/board-fixture.sh node ../scripts/board-browser.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function test(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        window.boardStream = this;
        this.addEventListener('bw-op', () => { window.bound = true; });
      }
    };
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const posts = [];
  page.on('response', response => {
    if (response.request().method() === 'POST') posts.push(response);
  });
  const button = name => page.getByRole('button', {name});
  const observer = await browser.newPage();
  await observer.goto(process.env.BOARD_URL);
  await page.goto(process.env.BOARD_URL + '/?sid=caller-selected');
  await page.waitForFunction(() => window.bound);
  await button(/^Board/).click();
  await page.getByRole('searchbox').waitFor();
  assert.equal(posts[0].status(), 200);
  const request = posts[0].request();
  assert.ok(request.headers()['x-cohors-csrf']);
  assert.notEqual(new URL(request.url()).searchParams.get('sid'), 'caller-selected');
  const theme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  const initialTheme = await theme();
  await button('Toggle light and dark theme').click();
  assert.notEqual(await theme(), initialTheme);
  await button('Toggle light and dark theme').click();
  assert.equal(await theme(), initialTheme);
  await button(/Fixture/).click();
  await page.getByRole('heading', {name:'Fixture'}).waitFor();
  const issue = button(/FIX-1.*Review fixture/);
  const summary = page.locator('.issue-group summary').first();
  await summary.click();
  assert.equal(await issue.isVisible(), false);
  await summary.click();
  await button(/Move FIX-1 to In progress/).click();
  await page.locator('.cohors-banner-error').filter({hasText:'Spec'}).waitFor();
  await button('Dismiss').click();
  await page.locator('.cohors-banner-error').waitFor({state:'hidden'});
  const search = page.getByRole('searchbox');
  await search.fill('absent');
  await issue.waitFor({state:'hidden'});
  await search.fill('');
  await issue.click();
  await page.getByText('Edit task', {exact:true}).click();
  await page.getByLabel('Task title', {exact:true}).fill('Updated fixture');
  await button('Save changes').click();
  await page.getByRole('heading', {name:/Updated fixture/}).waitFor();
  await button('Close drawer').click();
  await button(/FIX-1.*Updated fixture/).waitFor();
  assert.ok(posts.every(r => r.status() === 200));
  assert.deepEqual(errors, []);
  // Replay the actual click without a token from the same origin.
  const status = await page.evaluate(async ([url, body]) =>
    (await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body})).status,
    [request.url(), request.postData()]);
  assert.equal(status, 403);
  const stale = await page.evaluate(async ([url, body]) =>
    (await fetch(url, {method:'POST', headers:{'Content-Type':'application/json',
      'X-Cohors-CSRF':document.querySelector('#app').dataset.csrf}, body})).status,
    [request.url(), request.postData()]);
  assert.equal(stale, 400);
  await observer.getByText('Updated fixture', {exact:true}).first().waitFor({timeout:6000});
  const reconnect = await page.evaluate(async () => {
    const response = await fetch(window.boardStream.url, {signal:AbortSignal.timeout(6000), headers:{'Last-Event-ID':'2'}});
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let wire = '';
    while (!wire.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      wire += chunk.value;
    }
    await reader.cancel();
    return wire;
  });
  assert.match(reconnect, /^event: bw-resync$/m);
  const oldToken = await page.locator('#app').getAttribute('data-csrf');
  await Promise.all([
    page.waitForEvent('load'),
    page.evaluate(() => window.boardStream.dispatchEvent(new MessageEvent('bw-resync')))
  ]);
  assert.notEqual(await page.locator('#app').getAttribute('data-csrf'), oldToken);
  await page.getByText('Updated fixture', {exact:true}).first().waitFor();
  console.log('Board navigation, search, edit, cross-tab SSE, resync, persistence and CSRF rejection passed');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium'});
  try { await test(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
