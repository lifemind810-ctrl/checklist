(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const CATEGORIES = { work: '💼 업무', life: '🏠 생활', study: '📚 공부', health: '💪 건강' };
  const LEGACY_KEY = 'todo-items-v1';
  const cfg = window.APP_CONFIG || {};
  const db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

  const load = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  };
  const store = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* 저장이 막힌 환경에서는 이번 실행에만 유지 */ }
  };

  let items = [];
  let user = null;
  let soundOn = load('todo-sound', true);
  let theme = load('todo-theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  let filter = 'all';
  let category = 'work';
  let removed = null;
  let toastTimer;

  /* ---------- Supabase 저장 ---------- */
  // 화면은 items 배열을 바꾸고 save()만 부른다. 바뀐 항목만 골라 서버에 반영한다.
  const cacheKey = () => `todo-cache-${user.id}`;
  // 서버에 아직 못 올린 변경이 있으면 표시해 두고, 다음에 열 때 이어서 올린다
  const dirtyKey = () => `todo-dirty-${user.id}`;
  const toRow = (it, i) => ({
    id: it.id,
    text: it.text,
    category: it.category,
    important: !!it.important,
    due: it.due || null,
    done: !!it.done,
    position: i,
  });
  const fromRow = (r) => ({
    id: r.id, text: r.text, category: r.category, important: r.important, due: r.due || '', done: r.done,
  });

  let synced = new Map(); // 서버에 있는 상태: id -> row JSON
  let syncTimer;
  let syncing = false;
  let syncAgain = false;
  let version = 0; // 화면에서 무언가 바뀔 때마다 올라간다

  function setSync(state) {
    const node = $('sync');
    node.dataset.state = state;
    node.textContent = { saving: '저장 중…', saved: '클라우드에 저장됨', error: '저장 실패 · 다시 시도 중', idle: '' }[state];
  }

  const save = () => {
    if (!user) return;
    version++;
    store(cacheKey(), items);
    store(dirtyKey(), true);
    setSync('saving');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(flush, 400);
  };

  async function flush() {
    clearTimeout(syncTimer);
    syncTimer = null;
    if (!user) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    try {
      const rows = items.map(toRow);
      const changed = rows.filter((r) => synced.get(r.id) !== JSON.stringify(r));
      const ids = new Set(rows.map((r) => r.id));
      const gone = [...synced.keys()].filter((id) => !ids.has(id));
      if (changed.length) {
        const { error } = await db.from('todos').upsert(changed);
        if (error) throw error;
        changed.forEach((r) => synced.set(r.id, JSON.stringify(r)));
      }
      if (gone.length) {
        const { error } = await db.from('todos').delete().in('id', gone);
        if (error) throw error;
        gone.forEach((id) => synced.delete(id));
      }
      if (!syncTimer && !syncAgain) store(dirtyKey(), false);
      setSync('saved');
    } catch (err) {
      console.error(err);
      setSync('error');
      syncTimer = setTimeout(flush, 5000);
    } finally {
      syncing = false;
      if (syncAgain) { syncAgain = false; flush(); }
    }
  }

  async function fetchRemote() {
    const { data, error } = await db
      .from('todos')
      .select('id,text,category,important,due,done,position')
      .order('position');
    if (error) throw error;
    return data.map(fromRow);
  }

  function applyRemote(list) {
    items = list;
    synced = new Map(list.map((it, i) => [it.id, JSON.stringify(toRow(it, i))]));
  }

  /* ---------- 효과음 (Web Audio로 직접 합성) ---------- */
  let audio;
  function tone(freq, { at = 0, length = .12, type = 'sine', volume = .14, to } = {}) {
    if (!soundOn) return;
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const start = audio.currentTime + at;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + .01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + length + .02);
  }
  const sfx = {
    add: () => tone(420, { to: 880, length: .14 }),
    done: () => { tone(659, { length: .14 }); tone(988, { at: .08, length: .25 }); },
    undone: () => tone(520, { to: 300, length: .14 }),
    remove: () => tone(260, { to: 90, length: .2, type: 'triangle', volume: .2 }),
    click: () => tone(700, { length: .05, volume: .07 }),
    error: () => { tone(180, { type: 'square', volume: .05 }); tone(150, { at: .1, type: 'square', volume: .05 }); },
    fanfare: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, { at: .2 + i * .1, length: .35, type: 'triangle' })),
  };

  /* ---------- 색종이 ---------- */
  const canvas = $('confetti');
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let pieces = [];
  let running = false;

  function burst(x, y, count, power) {
    if (reduced.matches) return;
    const colors = ['#7c5cff', '#ff6fae', '#5ad7ff', '#ffc531', '#43d9a3'];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (.3 + Math.random()) * power;
      pieces.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - power * .6,
        size: 4 + Math.random() * 5,
        spin: Math.random() * Math.PI,
        color: colors[i % colors.length],
        life: 1,
      });
    }
    if (!running) { running = true; requestAnimationFrame(draw); }
  }

  function draw() {
    if (canvas.width !== innerWidth || canvas.height !== innerHeight) {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pieces = pieces.filter((p) => p.life > 0);
    for (const p of pieces) {
      p.vx *= .98;
      p.vy = p.vy * .98 + .22;
      p.x += p.vx;
      p.y += p.vy;
      p.spin += .18;
      p.life -= .014;
      ctx.save();
      ctx.globalAlpha = Math.max(p.life, 0);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    }
    if (pieces.length) requestAnimationFrame(draw);
    else running = false;
  }

  /* ---------- 날짜 ---------- */
  const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  function dueInfo(due) {
    const days = Math.round((new Date(due + 'T00:00') - new Date(isoDate(new Date()) + 'T00:00')) / 86400000);
    if (days < 0) return { text: `${-days}일 지남`, cls: 'late' };
    if (days === 0) return { text: '오늘까지', cls: 'today' };
    if (days === 1) return { text: '내일까지', cls: '' };
    return { text: `D-${days}`, cls: '' };
  }

  function renderHeader() {
    const now = new Date();
    $('date').textContent = now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
    const h = now.getHours();
    $('greeting').textContent =
      h < 5 ? '늦은 밤이에요 🌙' : h < 12 ? '좋은 아침이에요 ☀️' : h < 18 ? '좋은 오후예요 🌤️' : '좋은 저녁이에요 🌆';
  }

  /* ---------- 화면 ---------- */
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function button(className, label, text, onClick) {
    const node = el('button', className, text);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.addEventListener('click', onClick);
    return node;
  }

  function createItem(item) {
    const li = el('li', 'item' + (item.done ? ' done' : ''));
    li.dataset.id = item.id;
    li.draggable = true;

    const check = button('check', '완료 표시', undefined, () => toggle(item.id));
    check.setAttribute('aria-pressed', item.done);
    check.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

    const body = el('div', 'body');
    const title = el('div', 'title');
    title.append(el('span', '', item.text));
    title.addEventListener('dblclick', () => startEdit(item, li, title));

    const tags = el('div', 'tags');
    tags.append(el('em', '', CATEGORIES[item.category] ?? CATEGORIES.work));
    if (item.due) {
      const info = dueInfo(item.due);
      tags.append(el('em', item.done ? '' : info.cls, item.done ? item.due : info.text));
    }
    body.append(title, tags);

    const star = button('star' + (item.important ? ' on' : ''), '중요 표시', item.important ? '★' : '☆', () => {
      item.important = !item.important;
      sfx.click();
      save();
      render();
    });
    star.setAttribute('aria-pressed', item.important);

    li.append(check, body, star, button('del', '삭제', '✕', () => remove(item.id, li)));

    li.addEventListener('dragstart', (e) => {
      e.dataTransfer.effectAllowed = 'move';
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('dragging');
      reorderFromDom();
    });
    return li;
  }

  const visible = (item) => filter === 'all' || (filter === 'done') === item.done;

  function render(enterId) {
    const list = $('list');
    list.replaceChildren(...items.filter(visible).map((item) => {
      const node = createItem(item);
      if (item.id === enterId) node.classList.add('enter');
      return node;
    }));
    renderStats();
  }

  function renderStats() {
    const total = items.length;
    const done = items.filter((i) => i.done).length;
    const left = total - done;
    const ratio = total ? done / total : 0;

    $('bar').style.strokeDashoffset = 326.73 * (1 - ratio);
    $('bar').style.opacity = ratio ? 1 : 0;
    $('percent').textContent = Math.round(ratio * 100) + '%';

    $('summaryTitle').textContent =
      !total ? '새로운 하루를 시작해요' : !left ? '모두 끝냈어요! 🎉' : ratio >= .5 ? '절반 넘게 왔어요 🔥' : '차근차근 해봐요';
    $('summaryText').textContent =
      !total ? '첫 번째 할 일을 적어보세요.' : `${total}개 중 ${done}개 완료 · ${left}개 남음`;

    const counts = { all: total, active: left, done };
    document.querySelectorAll('#filters button').forEach((b) => {
      b.querySelector('b').textContent = counts[b.dataset.filter];
    });

    $('empty').hidden = counts[filter] > 0;
    $('emptyText').textContent =
      filter === 'done' ? '아직 완료한 일이 없어요' : filter === 'active' && total ? '남은 할 일이 없어요. 푹 쉬세요!' : '할 일이 비어 있어요';
    $('clearDone').hidden = !done;
  }

  /* ---------- 동작 ---------- */
  function toggle(id) {
    const item = items.find((i) => i.id === id);
    const li = document.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    if (!item || !li) return;
    item.done = !item.done;
    save();

    li.classList.toggle('done', item.done);
    li.classList.toggle('just-done', item.done);
    const check = li.querySelector('.check');
    check.setAttribute('aria-pressed', item.done);

    if (item.done) {
      sfx.done();
      const r = check.getBoundingClientRect();
      burst(r.left + r.width / 2, r.top + r.height / 2, 28, 5);
      if (items.every((i) => i.done)) {
        sfx.fanfare();
        burst(innerWidth / 2, innerHeight / 3, 180, 11);
      }
    } else {
      sfx.undone();
    }
    renderStats();
    // 취소선·체크 애니메이션을 보여준 뒤 목록 정리
    setTimeout(() => render(), 600);
  }

  function showToast(message) {
    $('toastText').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 5000);
  }

  function remove(id, li) {
    const index = items.findIndex((i) => i.id === id);
    if (index < 0) return;
    removed = [{ item: items[index], index }];
    items.splice(index, 1);
    save();
    sfx.remove();
    li.classList.add('leave');
    renderStats();
    setTimeout(() => render(), 320);
    showToast('할 일을 삭제했어요');
  }

  $('clearDone').addEventListener('click', () => {
    removed = items.map((item, index) => ({ item, index })).filter((r) => r.item.done);
    items = items.filter((i) => !i.done);
    save();
    sfx.remove();
    render();
    showToast(`완료 항목 ${removed.length}개를 지웠어요`);
  });

  $('undo').addEventListener('click', () => {
    if (!removed) return;
    removed.forEach(({ item, index }) => items.splice(index, 0, item));
    removed = null;
    save();
    sfx.add();
    render();
    $('toast').classList.remove('show');
  });

  function startEdit(item, li, title) {
    const input = el('input', 'edit');
    input.value = item.text;
    input.maxLength = 120;
    input.setAttribute('aria-label', '할 일 수정');
    li.draggable = false;
    title.replaceChildren(input);
    input.focus();
    input.select();

    let closed = false;
    const finish = (commit) => {
      if (closed) return;
      closed = true;
      const value = input.value.trim();
      if (commit && value) {
        item.text = value;
        save();
        sfx.click();
      }
      render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  $('list').addEventListener('dragover', (e) => {
    const dragging = document.querySelector('.item.dragging');
    if (!dragging) return;
    e.preventDefault();
    const next = [...$('list').querySelectorAll('.item:not(.dragging)')].find((node) => {
      const r = node.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    $('list').insertBefore(dragging, next ?? null);
  });

  // 필터로 일부만 보일 때는 보이는 항목끼리의 자리만 바꾼다
  function reorderFromDom() {
    const order = [...$('list').children].map((node) => items.find((i) => i.id === node.dataset.id)).filter(Boolean);
    let n = 0;
    items = items.map((item) => (visible(item) ? order[n++] : item));
    save();
    sfx.click();
  }

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('input').value.trim();
    if (!text) {
      sfx.error();
      $('form').classList.remove('shake');
      void $('form').offsetWidth;
      $('form').classList.add('shake');
      $('input').focus();
      return;
    }
    const item = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      text,
      category,
      important: $('important').checked,
      due: $('due').value,
      done: false,
    };
    items.unshift(item);
    save();
    sfx.add();
    if (filter === 'done') setFilter('all');
    render(item.id);
    $('input').value = '';
    $('due').value = '';
    $('important').checked = false;
    $('input').focus();
  });

  Object.entries(CATEGORIES).forEach(([key, label]) => {
    const chip = el('button', '', label);
    chip.type = 'button';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', key === category);
    chip.addEventListener('click', () => {
      category = key;
      [...$('categoryChips').children].forEach((c) => c.setAttribute('aria-checked', c === chip));
      sfx.click();
    });
    $('categoryChips').append(chip);
  });

  function moveSlider() {
    const on = document.querySelector('#filters button.on');
    $('slider').style.width = on.offsetWidth + 'px';
    $('slider').style.transform = `translateX(${on.offsetLeft}px)`;
  }

  function setFilter(name) {
    filter = name;
    document.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('on', b.dataset.filter === name));
    moveSlider();
  }

  document.querySelectorAll('#filters button').forEach((b) => {
    b.addEventListener('click', () => {
      setFilter(b.dataset.filter);
      sfx.click();
      render();
    });
  });

  function applySettings() {
    document.documentElement.dataset.theme = theme;
    $('themeBtn').textContent = theme === 'dark' ? '☀️' : '🌙';
    $('themeBtn').setAttribute('aria-label', theme === 'dark' ? '밝은 화면으로' : '어두운 화면으로');
    $('soundBtn').textContent = soundOn ? '🔊' : '🔇';
    $('soundBtn').setAttribute('aria-label', soundOn ? '효과음 끄기' : '효과음 켜기');
  }

  $('themeBtn').addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    store('todo-theme', theme);
    applySettings();
    sfx.click();
  });
  $('soundBtn').addEventListener('click', () => {
    soundOn = !soundOn;
    store('todo-sound', soundOn);
    applySettings();
    sfx.done();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
      e.preventDefault();
      $('input').focus();
    }
  });
  addEventListener('resize', moveSlider);
  // 자정이 지나면 날짜와 D-day 갱신
  // 다른 기기에서 바뀐 내용도 다시 불러온다
  let shownDay = isoDate(new Date());
  const quiet = () => user && !syncTimer && !syncing && !load(dirtyKey(), false) && !document.querySelector('.item .edit');
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { if (syncTimer) flush(); return; }
    renderHeader();
    if (shownDay !== isoDate(new Date())) { shownDay = isoDate(new Date()); render(); }
    if (!quiet()) return;
    const before = version;
    try {
      const remote = await fetchRemote();
      // 불러오는 동안 화면에서 바뀐 게 있으면 그쪽이 더 최신이니 버린다
      if (before !== version || !quiet()) return;
      if (JSON.stringify(remote) === JSON.stringify(items)) return;
      applyRemote(remote);
      store(cacheKey(), items);
      render();
    } catch (err) {
      console.error(err);
    }
  });
  addEventListener('pagehide', () => { if (syncTimer) flush(); });

  /* ---------- 로그인 ---------- */
  let signUpMode = false;

  function setAuthMode(signUp) {
    signUpMode = signUp;
    $('authSubmit').textContent = signUp ? '계정 만들기' : '로그인';
    $('authSwitch').innerHTML = signUp ? '이미 계정이 있나요? <b>로그인</b>' : '처음이신가요? <b>계정 만들기</b>';
    $('authPassword').autocomplete = signUp ? 'new-password' : 'current-password';
    $('authMsg').textContent = '';
  }

  const authErrors = {
    'Invalid login credentials': '이메일 또는 비밀번호가 맞지 않아요.',
    'User already registered': '이미 가입된 이메일이에요. 로그인해 주세요.',
    'Email not confirmed': '메일함에서 가입 확인 메일을 먼저 눌러 주세요.',
  };

  function authFail(message) {
    $('authMsg').classList.remove('ok');
    $('authMsg').textContent = message;
    sfx.error();
    const card = $('authForm');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  }

  $('authSwitch').addEventListener('click', () => { setAuthMode(!signUpMode); sfx.click(); });

  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    if (password.length < 6) return authFail('비밀번호는 6자 이상이어야 해요.');
    $('authSubmit').disabled = true;
    try {
      const { data, error } = signUpMode
        ? await db.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } })
        : await db.auth.signInWithPassword({ email, password });
      if (error) return authFail(authErrors[error.message] ?? error.message);
      if (signUpMode && !data.session) {
        $('authMsg').classList.add('ok');
        $('authMsg').textContent = '확인 메일을 보냈어요. 메일의 링크를 누른 뒤 로그인해 주세요.';
        setAuthMode(false);
      }
    } catch (err) {
      authFail('연결에 문제가 있어요. 잠시 후 다시 해 주세요.');
    } finally {
      $('authSubmit').disabled = false;
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    if (syncTimer) await flush();
    sfx.click();
    await db.auth.signOut();
  });

  async function enterApp(nextUser) {
    user = nextUser;
    const cached = load(cacheKey(), []);
    const unsent = load(dirtyKey(), false);
    let remote = null;
    try { remote = await fetchRemote(); } catch (err) { console.error(err); }
    if (user?.id !== nextUser.id) return; // 그사이 로그아웃했음

    if (!remote) {
      // 인터넷이 안 되면 이 기기에 남아 있는 내용으로 보여 준다
      items = cached;
      setSync('error');
    } else {
      applyRemote(remote);
      const legacy = load(LEGACY_KEY, []);
      if (unsent) {
        // 지난번에 올리지 못한 변경(창을 바로 닫았거나 인터넷이 끊김)을 이어서 올린다
        items = cached;
        save();
      } else if (legacy.length) {
        // 이 기기에 로그인 전에 적어 둔 할 일이 있으면 처음 한 번 옮겨 담는다
        const have = new Set(items.map((i) => i.id));
        items = [...legacy.filter((i) => !have.has(i.id)), ...items];
        localStorage.removeItem(LEGACY_KEY);
        save();
      } else {
        store(cacheKey(), items);
        setSync('saved');
      }
    }
    $('auth').hidden = true;
    $('boot').hidden = true;
    $('app').hidden = false;
    render();
    moveSlider();
  }

  function leaveApp() {
    user = null;
    items = [];
    synced = new Map();
    clearTimeout(syncTimer);
    syncTimer = null;
    setSync('idle');
    $('app').hidden = true;
    $('boot').hidden = true;
    $('auth').hidden = false;
    $('authPassword').value = '';
    setAuthMode(false);
  }

  db.auth.onAuthStateChange((event, session) => {
    const next = session?.user ?? null;
    // 콜백 안에서 바로 Supabase를 부르면 멈출 수 있어 한 박자 늦춘다
    setTimeout(() => {
      if (next && next.id !== user?.id) enterApp(next);
      else if (!next && (user || event === 'INITIAL_SESSION')) leaveApp();
    });
  });

  applySettings();
  renderHeader();
  document.fonts?.ready.then(() => { if (user) moveSlider(); });
})();
