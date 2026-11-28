// Browser checks for Nafitha. Start a local server first:
//   python3 -m http.server 8765 --bind 127.0.0.1
// then: node tests/e2e.cjs [baseUrl] [screenshotDir]
const { chromium, devices } = require('playwright');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:8765/';
const SHOTS = process.argv[3] || null;
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); };
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url()); });

  await page.goto(BASE);
  await page.waitForSelector('[data-samples] button');
  check('default language is Arabic RTL', await page.evaluate(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'));
  check('canvas area is LTR in Arabic', await page.$eval('[data-canvas-wrap]', (el) => getComputedStyle(el).direction === 'ltr'));
  check('demo badge visible', await page.isVisible('[data-demo-badge]'));
  await shot(page, '01-start-ar');

  // RTL mirroring of the layout: panel on the left in Arabic
  const panelX = await page.$eval('.panel', (el) => el.getBoundingClientRect().left);
  const stageX = await page.$eval('.stage', (el) => el.getBoundingClientRect().left);
  check('layout mirrors in Arabic (panel on the left)', panelX < stageX);

  // Load head sample
  await page.click('[data-sample="head"]');
  await page.waitForFunction(() => window.__nafitha.viewer.stack);
  await page.waitForTimeout(300);
  const st = await page.evaluate(() => { const v = window.__nafitha.viewer; return { n: v.stack.slices.length, idx: v.index, o: v.stack.orientation, wc: v.wc, ww: v.ww, preset: v.presetId, isHU: v.stack.isHU }; });
  check('head sample loads 24 slices', st.n === 24, JSON.stringify(st));
  check('file window used by default (40/80)', st.wc === 40 && st.ww === 80);
  check('orientation: patient left on screen right', st.o && st.o.right === 'L' && st.o.left === 'R' && st.o.top === 'A' && st.o.bottom === 'P');
  check('orientation markers shown physically', await page.$eval('[data-orient="right"]', (el) => el.textContent === 'L' && el.getBoundingClientRect().left > el.parentElement.getBoundingClientRect().left + el.parentElement.clientWidth / 2));

  // The bead (HU 2500) is on the patient's left: it must render on the right half of the canvas.
  await page.evaluate(() => window.__nafitha.viewer.setIndex(13));
  await page.waitForTimeout(100);
  const bead = await page.evaluate(() => {
    const v = window.__nafitha.viewer, s = v.slice;
    let best = -1, bx = 0;
    for (let i = 0; i < s.data.length; i++) { const hu = s.data[i] * s.slope + s.intercept; if (hu > best) { best = hu; bx = i % s.width; } }
    const [sx] = v.toScreen(bx + 0.5, 0);
    return { hu: best, bx, sx, cw: v.cw };
  });
  check('bead pixel is drawn on the right half of the screen', bead.sx > bead.cw / 2, JSON.stringify(bead));
  await shot(page, '02-head-ar');

  // Wheel scroll
  await page.mouse.move(600, 450);
  const before = await page.evaluate(() => window.__nafitha.viewer.index);
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(50);
  const after = await page.evaluate(() => window.__nafitha.viewer.index);
  check('mouse wheel notch moves exactly one slice', after === before + 1, `${before}->${after}`);
  // Keyboard
  await page.focus('[data-canvas-wrap]');
  await page.keyboard.press('ArrowUp');
  check('ArrowUp goes to previous slice', (await page.evaluate(() => window.__nafitha.viewer.index)) === before);
  await page.keyboard.press('End');
  check('End jumps to last slice', (await page.evaluate(() => window.__nafitha.viewer.index)) === 23);
  await page.keyboard.press('Home');

  // Window/level drag
  const box = await page.$eval('[data-canvas-wrap]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.keyboard.press('w');
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 50, { steps: 5 });
  await page.mouse.up();
  const wl = await page.evaluate(() => ({ wc: window.__nafitha.viewer.wc, ww: window.__nafitha.viewer.ww, p: window.__nafitha.viewer.presetId }));
  check('window/level drag changes width and level', wl.ww > 80 && wl.wc > 40 && wl.p === 'custom', JSON.stringify(wl));
  await page.keyboard.press('3'); // lung preset (file, brain, soft, lung …)
  const p3 = await page.evaluate(() => [window.__nafitha.viewer.presetId, window.__nafitha.viewer.ww]);
  check('number key 3 applies the 3rd preset (soft tissue)', p3[0] === 'soft' && p3[1] === 400, JSON.stringify(p3));
  await page.selectOption('[data-preset]', 'brain');
  check('preset select applies brain window', (await page.evaluate(() => window.__nafitha.viewer.ww)) === 80);

  // Measure: 100 screen px horizontally
  await page.keyboard.press('r');
  await page.keyboard.press('m');
  await page.mouse.move(box.x - 50, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y, { steps: 4 });
  await page.mouse.up();
  const m = await page.evaluate(() => { const v = window.__nafitha.viewer; const a = v.annotations[0]; return a && { text: v.lengthOf(a).text, mm: v.lengthOf(a).value, expected: 100 / v.scale * v.slice.spacing[1] }; });
  check('measurement in mm matches pixel spacing', m && Math.abs(m.mm - m.expected) < 0.6, JSON.stringify(m));
  await page.waitForTimeout(100);
  check('measurement listed in panel', (await page.$$('.ann')).length === 1);

  // Note
  await page.keyboard.press('a');
  await page.mouse.click(box.x + 20, box.y + 40);
  await page.waitForSelector('[data-note-editor]:not([hidden])');
  await page.keyboard.type('بطين جانبي');
  await page.keyboard.press('Enter');
  const notes = await page.evaluate(() => window.__nafitha.viewer.annotations.map((a) => [a.type, a.text]));
  check('note saved with Arabic text', notes.length === 2 && notes[1][1] === 'بطين جانبي', JSON.stringify(notes));
  await shot(page, '03-measure-note-ar');
  await page.keyboard.press('Control+z');
  check('Ctrl+Z removes the last note', (await page.evaluate(() => window.__nafitha.viewer.annotations.length)) === 1);

  // Switch to English
  await page.click('[data-lang-switch]');
  check('English switches to LTR', await page.evaluate(() => document.documentElement.dir === 'ltr' && document.documentElement.lang === 'en'));
  const panelX2 = await page.$eval('.panel', (el) => el.getBoundingClientRect().left);
  const stageX2 = await page.$eval('.stage', (el) => el.getBoundingClientRect().left);
  check('layout mirrors back in English (panel on the right)', panelX2 > stageX2);
  check('orientation unchanged after language switch', await page.$eval('[data-orient="right"]', (el) => el.textContent === 'L'));
  check('image state kept across language switch', (await page.evaluate(() => window.__nafitha.viewer.annotations.length)) === 1);
  await shot(page, '04-head-en');

  // Chest sample opens in lung window
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.goto(BASE + '#/');
  await page.waitForSelector('[data-sample="chest"]');
  await page.click('[data-sample="chest"]');
  await page.waitForFunction(() => window.__nafitha.viewer.stack && window.__nafitha.viewer.stack.slices.length === 20);
  await page.waitForTimeout(200);
  check('chest opens with lung preset', (await page.evaluate(() => window.__nafitha.viewer.presetId)) === 'lung');
  check('language remembered after reload (English)', await page.evaluate(() => document.documentElement.lang === 'en'));
  await shot(page, '05-chest-en');

  // PNG sample
  await page.goto(BASE + '#/');
  await page.click('[data-sample="card"]');
  await page.waitForFunction(() => window.__nafitha.viewer.stack);
  const card = await page.evaluate(() => { const v = window.__nafitha.viewer; return { kind: v.stack.kind, samples: v.stack.samples, preset: v.presetId, orient: v.stack.orientation }; });
  check('PNG opens as greyscale image with original preset', card.kind === 'image' && card.samples === 1 && card.preset === 'original' && card.orient === null, JSON.stringify(card));
  check('orientation hidden for PNG', await page.$eval('[data-orient="right"]', (el) => el.hidden));

  // Upload real DICOM files through the file input
  const fixtures = process.env.FIXTURES;
  if (fixtures) {
    await page.goto(BASE + '#/');
    await page.setInputFiles('[data-file-input]', [path.join(fixtures, 'CT_small.dcm'), path.join(fixtures, 'MR_small_RLE.dcm'), path.join(fixtures, 'cases.json')]);
    await page.waitForFunction(() => window.__nafitha.state.stacks.length >= 2);
    const up = await page.evaluate(() => ({ stacks: window.__nafitha.state.stacks.map((s) => s.modality + s.slices.length), msg: document.querySelector('[data-messages]').hidden ? '' : document.querySelector('[data-messages]').innerText }));
    check('user DICOM files open, bad file reported', up.stacks.length === 2 && up.msg.includes('cases.json'), JSON.stringify(up));
    await shot(page, '06-upload-en');
  }

  // Feedback: disabled when email not configured
  await page.goto(BASE + '#/feedback');
  await page.waitForSelector('[data-feedback-form]');
  check('feedback button disabled when email not configured', await page.$eval('[data-feedback-submit]', (b) => b.disabled));
  check('feedback notice shown', await page.isVisible('[data-feedback-off]'));
  await page.fill('#fb-message', 'Line 1 & "quotes" ?=#\nسطر عربي');
  const mail = await page.evaluate(() => { const c = window.__nafitha.composeFeedback(); return 'mailto:x@y.z?subject=' + encodeURIComponent(c.subject) + '&body=' + encodeURIComponent(c.body); });
  const parsed = new URL(mail);
  check('mailto body round-trips through URL encoding', parsed.searchParams.get('body').startsWith('Line 1 & "quotes" ?=#\nسطر عربي'), mail.slice(0, 80));
  await shot(page, '07-feedback-en');

  // Mobile, Arabic
  const m2 = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m2.newPage();
  mp.on('pageerror', (e) => errors.push('mobile: ' + e.message));
  await mp.goto(BASE);
  await mp.waitForSelector('[data-samples] button');
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('mobile: no horizontal page scroll (start)', overflow <= 0, String(overflow));
  await shot(mp, '08-mobile-start-ar');
  await mp.click('[data-sample="head"]');
  await mp.waitForFunction(() => window.__nafitha.viewer.stack);
  await mp.waitForTimeout(300);
  const overflow2 = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('mobile: no horizontal page scroll (viewer)', overflow2 <= 0, String(overflow2));
  await shot(mp, '09-mobile-head-ar');
  for (const r of ['guide', 'about', 'feedback']) {
    await mp.goto(BASE + '#/' + r);
    await mp.waitForTimeout(150);
    const o = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`mobile: no horizontal scroll on ${r}`, o <= 0, String(o));
  }
  await shot(mp, '10-mobile-feedback-ar');
  await mp.goto(BASE + '#/guide');
  await shot(mp, '11-mobile-guide-ar');

  check('no requests to other servers', external.length === 0, external.join(', '));
  check('no script errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
