import assert from 'node:assert/strict';

export async function verifyDndCompat(page, frame, engine) {
  page.setDefaultTimeout(7000);
  await page.evaluate(() => {
    // Reproduce Tavern's body-level file drop highlight, including a row
    // consuming drop before it can reach the host.
    document.body.addEventListener('dragover', () => document.body.classList.add('dragover'));
    document.body.addEventListener('drop', () => document.body.classList.remove('dragover'));
    const style = document.createElement('style');
    style.textContent = 'body.dragover { filter:brightness(1.1) }';
    document.head.append(style);
  });
  const hostDrags = await page.evaluate(() => {
    const source = document.createElement('div');
    source.draggable = true;
    document.querySelector('#preset-manager-main-panel').append(source);
    let rowHandled = false;
    source.addEventListener('dragover', () => { rowHandled = true; });
    source.addEventListener('drop', event => event.stopPropagation());
    const outside = document.createElement('div');
    document.body.append(outside);
    const fire = (target, type, dataTransfer) =>
      target.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer }));
    const isBright = () => document.body.classList.contains('dragover');
    const internal = new DataTransfer();
    fire(source, 'dragstart', internal);
    fire(source, 'dragover', internal);
    fire(source, 'drop', internal);
    fire(source, 'dragend', internal);
    const afterDrop = isBright();
    fire(source, 'dragstart', internal);
    fire(outside, 'dragover', internal);
    fire(document.body, 'dragover', internal);
    fire(source, 'dragend', internal);
    const afterCancelOutside = isBright();
    const file = new DataTransfer();
    file.items.add(new File(['{}'], 'card.json'));
    fire(source, 'dragover', file);
    const fileHighlight = getComputedStyle(document.body).filter;
    fire(outside, 'drop', file);
    outside.remove();
    source.remove();
    return { rowHandled, afterDrop, afterCancelOutside, fileHighlight, afterFileDrop:isBright() };
  });
  assert.deepEqual(hostDrags, { rowHandled:true, afterDrop:false, afterCancelOutside:false,
    fileHighlight:'brightness(1.1)', afterFileDrop:false });
  await page.evaluate(() => {
    const api = window.__PMM_MOBILE_DND_COMPAT_V266__;
    api.setEnabled(false);
    const add = document.addEventListener;
    document.addEventListener = function(type, listener, options) {
      if (type === 'dragstart' && listener.name === 'onNativeDragStart') window.testNativeStart = listener;
      return add.call(this, type, listener, options);
    };
    try { api.setEnabled(true); } finally { document.addEventListener = add; }
    window.testTouch = (type, id, x, y) => {
      const el = document.querySelector(`:is(.prompt-item,.prompt-card)[data-prompt-id="${id}"]`);
      const init = {identifier:11, target:el, clientX:x, clientY:y};
      let event;
      try {
        const touch = new Touch(init);
        event = new TouchEvent(type, {bubbles:true, cancelable:true,
          changedTouches:[touch], touches:/end|cancel/.test(type)?[]:[touch]});
      } catch (_) {
        // Desktop WebKit exposes Touch but does not allow constructing it.
        event = new Event(type, {bubbles:true,cancelable:true});
        Object.defineProperties(event, {changedTouches:{value:[init]},touches:{value:/end|cancel/.test(type)?[]:[init]}});
      }
      el.dispatchEvent(event);
    };
    // Native isTrusted cannot be fabricated through dispatchEvent. Invoke the
    // captured production handler for that race; touch/drop still use real DOM.
    window.testNativeRace = id => {
      let prevented=false, stopped=false;
      testNativeStart({isTrusted:true, target:document.querySelector(`:is(.prompt-item,.prompt-card)[data-prompt-id="${id}"]`),
        preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}});
      return {prevented,stopped};
    };
  });
  const row = id => page.locator(`:is(.prompt-item,.prompt-card)[data-prompt-id="${id}"]`).first();
  const order = () => frame.evaluate(() => testStores().main.prompts.map(p=>p.id));
  const touch = (type,id,point) => page.evaluate(({type,id,point})=>testTouch(type,id,point.x,point.y),{type,id,point});
  const point = async id => {
    await row(id).scrollIntoViewIfNeeded();
    const r=await row(id).boundingBox();assert.ok(r);
    return {x:r.x+r.width*.35,y:r.y+r.height*.5};
  };
  const before = await order();
  const start = await point('p1');
  await touch('touchstart','p1',start);
  assert.deepEqual(await page.evaluate(()=>testNativeRace('p1')),{prevented:true,stopped:true});
  await page.waitForFunction(()=>document.querySelector('.pmm-dnd-compat-ghost'));
  assert.deepEqual(await page.evaluate(()=>testNativeRace('p1')),{prevented:true,stopped:true});
  assert.deepEqual(await page.evaluate(()=>testNativeRace('p2')),{prevented:false,stopped:false});
  const destination = await point('p0');destination.y-=8;
  await touch('touchmove','p1',destination);
  await page.waitForTimeout(50);
  await touch('touchend','p1',destination);
  await page.waitForTimeout(150);
  assert.deepEqual(await order(),['p1','p0',...before.slice(2)],'Single drop updates real preset order despite native races');
  assert.equal(await page.evaluate(()=>document.body.classList.contains('dragover')),false);
  assert.equal(await page.locator('.pmm-dnd-compat-ghost').count(),0);

  // Moving before the hold threshold remains scrolling, never a drop.
  const stable = await order(), scrollStart=await point('p2');
  await touch('touchstart','p2',scrollStart);
  await touch('touchmove','p2',{...scrollStart,y:scrollStart.y+25});
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.pmm-dnd-compat-ghost').count(),0);
  await touch('touchend','p2',scrollStart);
  assert.deepEqual(await order(),stable);

  // Disabling during a gesture cleans it up without dropping. Re-enabling works.
  await touch('touchstart','p2',scrollStart);
  await page.waitForFunction(()=>document.querySelector('.pmm-dnd-compat-ghost'));
  await page.evaluate(()=>__PMM_MOBILE_DND_COMPAT_V266__.setEnabled(false));
  assert.deepEqual(await page.evaluate(()=>testNativeRace('p2')),{prevented:false,stopped:false});
  assert.equal(await page.locator('.pmm-dnd-compat-ghost').count(),0);
  await touch('touchend','p2',scrollStart);
  assert.deepEqual(await order(),stable);
  await page.evaluate(()=>__PMM_MOBILE_DND_COMPAT_V266__.setEnabled(true));
  await touch('touchstart','p2',scrollStart);
  await page.waitForFunction(()=>document.querySelector('.pmm-dnd-compat-ghost'));
  await touch('touchcancel','p2',scrollStart);
  assert.equal(await page.locator('.pmm-dnd-compat-ghost').count(),0);
  assert.deepEqual(await order(),stable);
  await page.locator('button[title="多选"]').first().click();
  for (const id of ['p3','p2']) {
    await page.locator('.prompt-item').filter({has:row(id)}).locator('.prompt-item__checkbox').click();
  }
  const batchStart=await point('p3');
  await touch('touchstart','p3',batchStart);
  assert.deepEqual(await page.evaluate(()=>testNativeRace('p3')),{prevented:true,stopped:true});
  await page.waitForFunction(()=>document.querySelector('.pmm-dnd-compat-ghost'));
  const batchTarget=await point('p1');batchTarget.y-=8;
  await touch('touchmove','p3',batchTarget);
  await page.waitForTimeout(50);
  await touch('touchend','p3',batchTarget);
  await page.waitForTimeout(150);
  assert.deepEqual(await order(),['p2','p3','p1','p0',...before.slice(4)],'Batch drag preserves original list order, regardless of selection order');
  assert.equal(await page.locator('.pmm-dnd-compat-ghost').count(),0);
  console.log(`${engine}: compatibility native-start races, real single/batch drops, scroll/cancel and mode switching passed`);

  await page.setViewportSize({ width:1180, height:820 });
  await frame.evaluate(async () => (await __PMM_LOAD_WORLDBOOK_STITCH__()).open());
  const source = page.locator('[data-wb-drag-side="bottom"]').first();
  await source.waitFor();
  const list = page.locator('.pm-main-wrapper > .preset-panel .prompt-panel__list').first();
  for (const grouped of [false, true]) {
    if (grouped) {
      await frame.evaluate(async () => {
        const { main, groups } = testStores();
        const name = main.currentPresetName;
        const section = { id:'section_drop', displayName:'测试分组', itemIds:main.prompts.slice(0,5).map(p => p.id) };
        await groups.restorePresetSnapshot(name, {
          ...groups.getPanelState(name), groupSource:'manual', sections:[section],
        }, main.prompts);
      });
      await list.locator('[data-section-id="section_drop"] .prompt-card').first().waitFor();
    }
    for (const [size, zone] of [[3,'padding'], [40000,'padding'], [100,'gap'], [20,'above']]) {
      const previous = await order();
      const anchor = list.locator('.prompt-card[data-prompt-id]').nth(1);
      await anchor.scrollIntoViewIfNeeded();
      const hit = await anchor.evaluate((card, { size, zone }) => {
        const entry = __PMM_WORLDBOOK_STITCH_TEST3__.state.bottom.entries[0];
        entry.content = '字'.repeat(size);
        const row = card.closest('.prompt-item');
        const rect = card.getBoundingClientRect();
        const clientX = rect.left + rect.width / 2;
        const clientY = zone === 'gap' ? row.getBoundingClientRect().bottom + 1
          : zone === 'above' ? rect.top - 4 : rect.bottom + 4;
        const target = document.elementFromPoint(clientX, clientY);
        const origin = document.querySelector('[data-wb-drag-side="bottom"]');
        const dataTransfer = new DataTransfer();
        const fire = (el, type) => el.dispatchEvent(new DragEvent(type, {
          dataTransfer, clientX, clientY, bubbles:true, cancelable:true,
        }));
        fire(origin, 'dragstart');
        fire(target, 'dragover');
        fire(target, 'drop');
        fire(origin, 'dragend');
        return target.className;
      }, { size, zone });
      await frame.waitForFunction(count => testStores().main.prompts.length === count + 1, previous.length);
      const next = await order();
      const index = zone === 'above' ? 1 : 2;
      assert.deepEqual(next.filter((_, i) => i !== index), previous, JSON.stringify({ grouped, size, zone, hit }));
      if (grouped) {
        const ids = await frame.evaluate(() => testStores().groups.getPanelState('First').sections[0].itemIds);
        assert.deepEqual(ids, next.slice(0, ids.length));
        assert.ok(ids.includes(next[index]));
      }
    }
  }
  assert.equal(await page.evaluate(() => fixtureWorldWrites), 0);
  console.log(engine + ': tablet worldbook to preset row padding, gaps and saved section order passed');
}
