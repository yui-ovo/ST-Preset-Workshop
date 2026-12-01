import { personaFields, readCard, readBookEntry } from './character-card-core.js?v=2.98.71';
import { embeddedBook, updatedWorld } from './character-card-world.js?v=2.98.71';
import { runtimeResource } from './runtime-resources.js';

export const dataOf = card => card.raw.data ?? card.raw;
function rawWithFields(card, fields) {
  const raw = { ...card.raw };
  if (raw.data) {
    raw.data = { ...raw.data, ...fields };
    for (const key of Object.keys(fields)) if (key in raw) raw[key] = fields[key];
  } else Object.assign(raw, fields);
  return raw;
}

export function changeCard(card, fields) {
  return readCard(rawWithFields(card,fields));
}

// Inline typing only needs to rebuild the edited row, including for legacy object-shaped books.
export function changeBookEntry(card,index,entry) {
  const book = dataOf(card).character_book;
  const entries = Array.isArray(book.entries) ? book.entries.slice() : {...book.entries};
  const key = Array.isArray(entries) ? index : Object.keys(entries)[index];
  entries[key] = entry;
  const rows = card.book.slice();
  rows[index] = readBookEntry(entry,index);
  return {...card, raw:rawWithFields(card,{character_book:{...book,entries}}), book:rows};
}

export function itemsOf(card, book) {
  const data = dataOf(card);
  return book ? Object.values(data.character_book?.entries || {}) : [data.first_mes ?? '', ...(data.alternate_greetings || [])];
}

// Comparison rows keep the original slot even when greetings are empty or reordered between versions.
export function changeComparedBody(card, view, index, fields) {
  if (view === 'book') {
    const book = dataOf(card).character_book;
    const entries = Array.isArray(book.entries) ? book.entries.slice() : { ...book.entries };
    const key = Object.keys(entries)[index];
    entries[key] = { ...entries[key], content: fields.正文 };
    return changeCard(card, { character_book: { ...book, entries } });
  }
  if (index === -1) {
    const delta = {};
    for (const [label, key] of personaFields) {
      if (card.persona.fields[label] !== fields[label]) delta[key] = fields[label];
    }
    return changeCard(card, delta);
  }
  if (index === 0) return changeCard(card, { first_mes: fields.正文 });
  const alternatives = [...dataOf(card).alternate_greetings];
  alternatives[index - 1] = fields.正文;
  return changeCard(card, { alternate_greetings: alternatives });
}

export function putItems(card, book, items) {
  if (!book) return changeCard(card, { first_mes: items[0] ?? '', alternate_greetings: items.slice(1) });
  if (items.some(e => e.extensions?.display_index != null)) {
    items = items.map((e,index) => e.extensions?.display_index === index ? e
      : { ...e, extensions:{ ...e.extensions, display_index:index } });
  }
  return changeCard(card, { character_book: { ...dataOf(card).character_book, entries: items } });
}

export function transferItems(from, to, book, indices, at, sameSide) {
  const source = itemsOf(from, book), target = itemsOf(to, book);
  const selected = new Set(indices);
  let moved = source.filter((_, i) => selected.has(i));
  if (!moved.length || !Number.isInteger(at) || at < 0 || at > target.length) return to;
  let before = target.slice(0, at), after = target.slice(at);
  if (sameSide) {
    before = before.filter((_, i) => !selected.has(i));
    after = after.filter((_, i) => !selected.has(i + at));
  } else if (book) {
    const taken = new Set(target.map(e => String(e.id ?? e.uid)));
    let next = 0;
    moved = moved.map(entry => {
      const copy = structuredClone(entry);
      if (taken.has(String(copy.id ?? copy.uid)) || (copy.id ?? copy.uid) == null) {
        while (taken.has(String(next))) next++;
        copy.id = next++;
        if ('uid' in copy) copy.uid = copy.id;
      }
      taken.add(String(copy.id ?? copy.uid));
      return copy;
    });
  }
  // An empty primary greeting in a card without greetings is a placeholder.
  if (!book && !sameSide && target.length === 1 && !target[0]) before = after = [];
  return putItems(to, book, [...before, ...moved, ...after]);
}

export function attachBook(card, world, name) {
  if (!world?.entries || typeof world.entries !== 'object') throw Error('世界书中没有条目');
  const entries = Array.isArray(world.entries) ? world.entries : Object.values(world.entries).map(e => ({
    ...e, id: e.uid ?? e.id, keys: e.key ?? e.keys ?? [], secondary_keys: e.keysecondary ?? e.secondary_keys ?? [],
    enabled: e.enabled ?? !e.disable, insertion_order: e.insertion_order ?? e.order ?? 100,
  }));
  return changeCard(card, { character_book: { ...world, name: world.name || name, entries } });
}

export function installedRaw(record) {
  if (record.json_data) {
    const parsed = JSON.parse(record.json_data);
    if (parsed.data || parsed.name) return parsed;
  }
  if (!record.data) return record;
  return { spec: record.spec || 'chara_card_v2', spec_version: record.spec_version || '2.0', data: record.data };
}

export async function openInstalled(context, card) {
  const source = { world:null };
  if (card.binding) {
    try {
      const world = await context.loadWorldInfo?.(card.binding);
      if (!world?.entries) throw Error();
      source.world = structuredClone(world);
      card = changeCard(card,{ character_book:embeddedBook(source.world,dataOf(card).character_book,card.binding) });
    } catch {
      return { card, source, notice:'无法读取绑定世界书「' + card.binding + '」，仍可编辑并保存人设。' };
    }
  }
  return { card, source };
}

// The card editor and chat bubble have separate copies of the first greeting.
function currentOpening(ctx, avatar) {
  if (ctx.groupId != null && ctx.groupId !== '' && ctx.groupId !== false) return;
  if (ctx.characters?.[ctx.characterId]?.avatar !== avatar || ctx.chat?.length !== 1) return;
  const message = ctx.chat[0];
  if (message && !message.is_user && !message.is_system) return message;
}

async function syncOpening(win, context, avatar, opening, before, after) {
  if (!opening || !before || !after || !context.saveChat) return;
  let format = text => text;
  if (win.location?.origin) {
    try {
      const engine = await import(new URL('/scripts/extensions/regex/engine.js',win.location.origin).href);
      format = text => engine.getRegexedString(text, engine.regex_placement.AI_OUTPUT);
    } catch { /* Hosts without the native regex engine store plain greetings. */ }
  }
  context = win.SillyTavern?.getContext?.() || context;
  if (currentOpening(context,avatar) !== opening || win.document.querySelector?.('#chat [mesid="0"] .edit_textarea')) return;
  const previous = format(before), next = format(after);
  const sameText = (a,b) => typeof a === 'string' && typeof b === 'string'
    && a.replace(/\r\n?/g,'\n') === b.replace(/\r\n?/g,'\n');
  function replacement(value) {
    if (sameText(value,previous) || sameText(value,before)) return next;
    if (previous.includes('{{') && context.substituteParams && sameText(value,context.substituteParams(previous))) {
      return context.substituteParams(next);
    }
  }
  const active = (opening.swipe_id ?? 0) === 0;
  let text = active ? replacement(opening.mes) : undefined;
  if (active && text === undefined && sameText(opening.mes,next)) text = next;
  let replaceStale = false;
  if (active && text === undefined) {
    // An earlier save may have left an older greeting in this chat. It could also be a hand edit.
    if (!win.confirm?.('角色卡已保存。当前聊天的第一条消息与修改前的开场白不同，要用刚保存的开场白替换它吗？')) return true;
    text = next;
    replaceStale = true;
  }
  const swipes = opening.swipes;
  const swipe = Array.isArray(swipes) ? (replaceStale ? next : replacement(swipes[0])) : undefined;
  if (text === undefined && swipe === undefined) return;
  const oldText = opening.mes, oldSwipe = swipes?.[0], oldDisplay = opening.extra?.display_text;
  const display = active && typeof oldDisplay === 'string' ? replacement(oldDisplay) : undefined;
  if (text !== undefined) opening.mes = text;
  if (display !== undefined) opening.extra.display_text = display;
  else if (active && typeof oldDisplay === 'string') delete opening.extra.display_text;
  if (swipe !== undefined) swipes[0] = swipe;
  let renderedText = text;
  try {
    if (active) context.updateMessageBlock?.(0,opening);
    renderedText = opening.mes;
    if (await context.saveChat() === false) throw Error();
  } catch {
    if (text !== undefined && opening.mes === renderedText) opening.mes = oldText;
    if (active && typeof oldDisplay === 'string' && opening.extra.display_text === display) opening.extra.display_text = oldDisplay;
    if (swipe !== undefined && swipes[0] === swipe) swipes[0] = oldSwipe;
    if (active && currentOpening(win.SillyTavern?.getContext?.() || context,avatar) === opening) context.updateMessageBlock?.(0,opening);
    throw Error('角色卡已保存，聊天开场白同步失败，请重试保存。');
  }
  // Some mobile chat surfaces cache their own rendered message even after updateMessageBlock.
  const live = win.SillyTavern?.getContext?.() || context;
  if (active && (opening.swipe_id ?? 0) === 0 && currentOpening(live,avatar) === opening) {
    if (live.reloadCurrentChat) await live.reloadCurrentChat();
    else if (win.TavernHelper?.setChatMessages) await win.TavernHelper.setChatMessages([{message_id:0}],{refresh:'affected'});
  }
  return true;
}

// The workshop can be opened from the character list before the host has loaded a chat.
const pendingOpenings = new Map();
let stopWatchingOpenings;
function watchOpening(win, ctx, avatar, before, after) {
  const source = ctx.eventSource, types = ctx.eventTypes || ctx.event_types;
  const events = new Set([types?.CHAT_CHANGED,types?.CHAT_LOADED].filter(Boolean));
  if (!source?.on || !events.size || !win.SillyTavern?.getContext) return false;
  const last = pendingOpenings.get(avatar);
  pendingOpenings.set(avatar,{before:last?.after === before ? last.before : before,after});
  if (stopWatchingOpenings) return true;
  let timer;
  function onChatChanged() {
    win.clearTimeout(timer);
    // Let the host finish opening the chat before saving or reloading its first message.
    timer = win.setTimeout(async () => {
      const live = win.SillyTavern.getContext();
      const card = live.characters?.[live.characterId];
      const change = pendingOpenings.get(card?.avatar);
      if (!change) return;
      const opening = currentOpening(live,card.avatar);
      if (!opening) return;
      pendingOpenings.delete(card.avatar);
      try {
        if ((card.data?.first_mes ?? card.first_mes) === change.after) {
          const handled = await syncOpening(win,live,card.avatar,opening,change.before,change.after);
          if (!handled && stopWatchingOpenings === stop && !pendingOpenings.has(card.avatar)) pendingOpenings.set(card.avatar,change);
        }
      } catch (error) {
        if (stopWatchingOpenings === stop && !pendingOpenings.has(card.avatar)) pendingOpenings.set(card.avatar,change);
        console.warn('[预设工坊] 打开聊天后同步开场白失败',error);
        win.toastr?.warning?.('角色卡已保存，聊天开场白同步失败。');
      } finally {
        if (!pendingOpenings.size) stopWatchingOpenings?.();
      }
    },0);
  }
  function stop() {
    win.clearTimeout(timer);
    for (const event of events) (source.off || source.removeListener)?.call(source,event,onChatChanged);
    globalThis.removeEventListener?.('pagehide',stop);
    pendingOpenings.clear();
    stopWatchingOpenings = undefined;
  }
  stopWatchingOpenings = stop;
  for (const event of events) source.on(event,onChatChanged);
  runtimeResource(globalThis).addEventListener?.('pagehide',stop);
  onChatChanged();
  return true;
}

export async function saveInstalled(win, context, avatar, baseline, next, source) {
  const opening = currentOpening(win.SillyTavern?.getContext?.() || context, avatar);
  const api = async (path, payload) => {
    const res = await win.fetch('/api/characters/' + path, {
      method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify(payload),
    });
    if (!res.ok) throw Error('角色卡读取或保存失败（HTTP ' + res.status + '）');
    return res;
  };
  const current = await (await api('get', { avatar_url: avatar })).json();
  const latest = dataOf(readCard(installedRaw(current)));
  const original = dataOf(baseline), modified = dataOf(next), delta = {};
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of Object.keys(modified)) {
    if (same(original[key],modified[key])) continue;
    if (key !== 'character_book' && !same(latest[key],original[key]) && !same(latest[key],modified[key])) {
      throw Error('酒馆中的同一项已被修改，请先导出草稿，再重新选择角色卡。');
    }
    delta[key] = modified[key];
  }
  if (!Object.keys(delta).length) return;
  const syncBook = Boolean(baseline.binding && delta.character_book);
  let restoreWorld, savedWorld;
  if (syncBook) {
    if (latest.extensions?.world !== baseline.binding) throw Error('酒馆角色绑定的世界书已更换，请先导出草稿，再重新选择角色卡。');
    if (!source?.world || !context.saveWorldInfo) throw Error('无法同步绑定世界书，请先导出草稿并检查酒馆中的世界书。');
    const readStored = async () => {
      const res = await win.fetch('/api/worldinfo/get',{ method:'POST', headers:context.getRequestHeaders(),
        cache:'no-store', body:JSON.stringify({name:baseline.binding}) });
      if (!res.ok) throw Error('无法确认酒馆中的世界书，请检查连接后重试。');
      return res.json();
    };
    const serialize = value => JSON.stringify(value,(_,v) => v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
    const before = await readStored();
    // A draft can retain a native row that was deleted after the card was opened.
    const template = { ...before, entries:{...source.world.entries,...before.entries} };
    const desired = updatedWorld(context,template,delta.character_book);
    const wanted = serialize(desired);
    // Retry even when the cache has the desired value: the host updates it before the disk write.
    if (await context.saveWorldInfo(baseline.binding,desired,true) === false || serialize(await readStored()) !== wanted) {
      throw Error('绑定世界书保存未确认，请重试保存。');
    }
    savedWorld = desired;
    if (serialize(before) !== wanted) restoreWorld = async () => {
      const card = readCard(installedRaw(await (await api('get',{avatar_url:avatar})).json()));
      if (!same(dataOf(card).character_book,latest.character_book) || card.binding !== baseline.binding) return false;
      if (serialize(await readStored()) !== wanted || serialize(await context.loadWorldInfo(card.binding)) !== wanted) return false;
      if (await context.saveWorldInfo(card.binding,before,true) === false || serialize(await readStored()) !== serialize(before)) return false;
      return true;
    };
  }
  const mirrors = {};
  for (const key of ['description','personality','scenario','first_mes','mes_example']) if (key in delta) mirrors[key] = delta[key];
  try {
    await api('merge-attributes', { avatar, ...mirrors, data: delta });
  } catch (error) {
    if (restoreWorld && await restoreWorld().catch(() => false)) throw Error('角色卡保存失败，已还原本次世界书修改。草稿可重试保存。');
    if (syncBook) throw Error('绑定世界书已同步，角色卡保存未确认。请重试保存。');
    throw error;
  }
  const raw = changeCard(readCard(installedRaw(current)), delta).raw;
  if (syncBook) source.world = structuredClone(savedWorld);
  context = win.SillyTavern?.getContext?.() || context;
  const record = context.characters?.find(c => c?.avatar === avatar);
  if (record) {
    Object.assign(record, mirrors);
    if (record.data) Object.assign(record.data, structuredClone(delta));
    record.json_data = JSON.stringify(raw);
    const formAvatar = win.document.getElementById('avatar_url_pole');
    if ((formAvatar?.value ?? context.characters[context.characterId]?.avatar) === avatar) {
      const field = win.document.getElementById('character_json_data');
      if (field) field.value = record.json_data;
      const inputs = { description:'description_textarea', personality:'personality_textarea', scenario:'scenario_pole',
        first_mes:'firstmessage_textarea', mes_example:'mes_example_textarea', system_prompt:'system_prompt_textarea',
        post_history_instructions:'post_history_instructions_textarea' };
      for (const [key,id] of Object.entries(inputs)) {
        const input = key in delta && win.document.getElementById(id);
        if (input && input.value === (latest[key] ?? '')) input.value = delta[key];
      }
    }
  }
  if (syncBook) {
    try {
      const worldUI = win.__PMM_WORLDBOOK_STITCH_TEST3__;
      if (worldUI?.reloadOpenNativeWorldbook) await worldUI.reloadOpenNativeWorldbook(baseline.binding);
      else await context.reloadWorldInfoEditor?.(baseline.binding,false);
    }
    catch { /* The world has already been saved. */ }
  }
  if (source) source.openingNotice = '';
  if (original.first_mes && delta.first_mes) {
    const handled = await syncOpening(win,context,avatar,opening,original.first_mes,delta.first_mes);
    if (!handled) {
      const watching = watchOpening(win,context,avatar,original.first_mes,delta.first_mes);
      if (source) source.openingNotice = watching ? '进入该角色只有开场白的聊天时会同步' : '当前酒馆未提供聊天切换通知';
    }
    else pendingOpenings.delete(avatar);
    if (!pendingOpenings.size) stopWatchingOpenings?.();
  }
  return syncBook;
}

// Keep image pixels, metadata and artwork of imported PNGs. Replace only card text chunks.
export async function exportBlob(card, png) {
  const json = JSON.stringify(card.raw, null, 2);
  if (!png) return new Blob([json], { type: 'application/json' });
  const bytes = new Uint8Array(await png.arrayBuffer()), view = new DataView(bytes.buffer);
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const parts = [bytes.subarray(0, 8)];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const end = offset + 12 + view.getUint32(offset);
    if (end > bytes.length) throw Error('PNG 文件不完整');
    const chunk = bytes.subarray(offset, end);
    const type = decoder.decode(chunk.subarray(4, 8));
    const zero = type === 'tEXt' ? chunk.indexOf(0, 8) : -1;
    const key = zero > 8 ? decoder.decode(chunk.subarray(8, zero)) : '';
    if (['chara', 'ccv3'].includes(key.toLowerCase())) {
      const raw = key.toLowerCase() === 'chara' && card.raw.spec === 'chara_card_v3'
        ? { ...card.raw, spec: 'chara_card_v2', spec_version: '2.0' } : card.raw;
      const utf8 = encoder.encode(JSON.stringify(raw));
      const blocks = [];
      for (let i = 0; i < utf8.length; i += 8192) blocks.push(String.fromCharCode(...utf8.subarray(i, i + 8192)));
      const payload = encoder.encode(key + '\0' + btoa(blocks.join('')));
      const replacement = new Uint8Array(payload.length + 12), fields = new DataView(replacement.buffer);
      fields.setUint32(0, payload.length); replacement.set(chunk.subarray(4,8), 4); replacement.set(payload, 8);
      let crc = -1;
      for (const byte of replacement.subarray(4,-4)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      fields.setUint32(replacement.length - 4, ~crc); parts.push(replacement);
    } else parts.push(chunk);
    offset = end;
  }
  return new Blob(parts, { type: 'image/png' });
}
