(() => {
  const $ = id => document.getElementById(id);
  const PAGE_SIZE = 50;

  const formatYmd = d =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const nowInit = new Date();
  let goals = [];
  let view = localStorage.getItem('st_view') === 'calendar' ? 'calendar' : 'list';
  let filter = 'all';
  let searchQuery = '';
  let selectedDate = formatYmd(nowInit);
  let calYear = nowInit.getFullYear();
  let calMonth = nowInit.getMonth();
  let doneSectionOpen = false;
  let undatedOpen = false;
  const openYears = new Set();
  const visibleLimits = new Map();

  // ---------- API ----------
  async function api(url = '', method = 'GET', body) {
    try {
      const res = await fetch('/api/goals' + url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body && JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    } catch (e) {
      toast(e.message === 'Failed to fetch' ? 'Cannot reach server' : e.message, { error: true });
      throw e;
    }
  }

  async function load() {
    try {
      goals = await api();
      const newestYear = getDoneYears(goals.filter(g => g.done))[0];
      if (newestYear && openYears.size === 0) openYears.add(newestYear);
      render();
    } catch {}
  }

  function sortGoals() {
    goals.sort((a, b) => {
      if (a.done !== b.done) return a.done - b.done;
      if (!a.done) {
        const aNull = a.due_date ? 0 : 1;
        const bNull = b.due_date ? 0 : 1;
        if (aNull !== bNull) return aNull - bNull;
        if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
        return b.id - a.id;
      }
      const aDone = a.done_at || '';
      const bDone = b.done_at || '';
      if (aDone !== bDone) return aDone > bDone ? -1 : 1;
      return b.id - a.id;
    });
  }

  // ---------- Toast (with Undo support) ----------
  let toastTimer;
  function toast(msg, { error = false, actionText = '', onAction = null, duration = 3500 } = {}) {
    const t = $('toast');
    const actionBtn = $('toastAction');
    $('toastMsg').textContent = msg;
    t.classList.toggle('error', error);

    if (actionText && onAction) {
      actionBtn.textContent = actionText;
      actionBtn.hidden = false;
      actionBtn.onclick = async () => {
        t.classList.remove('show');
        clearTimeout(toastTimer);
        await onAction();
      };
    } else {
      actionBtn.hidden = true;
      actionBtn.onclick = null;
    }

    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), duration);
  }

  // ---------- Dates & Helpers ----------
  function parseLocalDate(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function dueInfo(g) {
    if (!g.due_date) return null;
    const target = parseLocalDate(g.due_date);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((target - today) / 86400000);
    const sameYear = target.getFullYear() === today.getFullYear();
    const opts = sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
    const fmt = target.toLocaleDateString('en-US', opts);
    if (g.done) return { text: fmt, overdue: false };
    if (days < 0) return { text: `Overdue · ${fmt}`, overdue: true };
    if (days === 0) return { text: 'Today', overdue: false };
    if (days === 1) return { text: 'Tomorrow', overdue: false };
    return { text: fmt, overdue: false };
  }

  function goalYear(g) {
    const raw = g.done_at || g.due_date || g.created_at || '';
    return raw.slice(0, 4) || String(new Date().getFullYear());
  }

  function getDoneYears(doneGoals) {
    const years = new Set(doneGoals.map(goalYear));
    return [...years].sort((a, b) => b.localeCompare(a));
  }

  function setFilter(next) {
    filter = next;
    document.querySelectorAll('#filters button').forEach(b => {
      b.classList.toggle('active', b.dataset.filter === filter);
    });
  }

  function setView(next) {
    view = next;
    localStorage.setItem('st_view', view);
    syncViewUI();
    render();
  }

  function syncViewUI() {
    const isCal = view === 'calendar';
    $('calendar').hidden = !isCal;
    $('toolbar').hidden = isCal;
    $('dayHeading').hidden = !isCal;
    document.querySelectorAll('#viewSwitch button').forEach(b => {
      const active = b.dataset.view === view;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    $('due').value = isCal ? selectedDate : '';
  }

  // ---------- Calendar ----------
  function renderCalendar(todayYmd) {
    const first = new Date(calYear, calMonth, 1);
    $('calTitle').textContent = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

    const todayDate = parseLocalDate(todayYmd);
    const onToday =
      selectedDate === todayYmd &&
      calYear === todayDate.getFullYear() &&
      calMonth === todayDate.getMonth();
    $('todayBtn').hidden = onToday;

    const byDate = new Map();
    for (const g of goals) {
      if (!g.due_date) continue;
      let bucket = byDate.get(g.due_date);
      if (!bucket) { bucket = []; byDate.set(g.due_date, bucket); }
      bucket.push(g);
    }

    const startOffset = (first.getDay() + 6) % 7; // Mon = 0 ... Sun = 6
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    const grid = $('calGrid');
    grid.innerHTML = '';

    for (let i = 0; i < totalCells; i++) {
      const cellDate = new Date(calYear, calMonth, 1 - startOffset + i);
      const ymd = formatYmd(cellDate);
      const inMonth = cellDate.getMonth() === calMonth;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-day';
      if (!inMonth) btn.classList.add('outside');
      if (ymd === todayYmd) btn.classList.add('today');
      if (ymd === selectedDate) btn.classList.add('selected');

      const num = document.createElement('span');
      num.textContent = cellDate.getDate();

      const dots = document.createElement('span');
      dots.className = 'cal-dots';
      const dayGoals = byDate.get(ymd) || [];
      if (dayGoals.length) {
        const order = { overdue: 0, active: 1, done: 2 };
        const statuses = dayGoals
          .map(g => (g.done ? 'done' : ymd < todayYmd ? 'overdue' : 'active'))
          .sort((a, b) => order[a] - order[b])
          .slice(0, 3);
        for (const st of statuses) {
          const dot = document.createElement('span');
          dot.className = 'dot' + (st === 'done' ? ' done' : st === 'overdue' ? ' overdue' : '');
          dots.append(dot);
        }
      }

      btn.append(num, dots);
      btn.onclick = () => {
        selectedDate = ymd;
        calYear = cellDate.getFullYear();
        calMonth = cellDate.getMonth();
        $('due').value = selectedDate;
        render();
      };
      grid.append(btn);
    }
  }

  function formatDayHeading(ymd, todayYmd) {
    const d = parseLocalDate(ymd);
    const today = parseLocalDate(todayYmd);
    const diff = Math.round((d - today) / 86400000);
    const full = d.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
    });
    if (diff === 0) return `Today · ${full}`;
    if (diff === 1) return `Tomorrow · ${full}`;
    if (diff === -1) return `Yesterday · ${full}`;
    return full;
  }

  // ---------- Render ----------
  function render() {
    const todayYmd = formatYmd(new Date());
    const allDone = goals.filter(g => g.done).length;
    $('clear').hidden = !allDone;
    $('clear').textContent = allDone ? `Clear completed (${allDone})` : 'Clear completed';
    $('exportBtn').hidden = !goals.length;
    $('search').hidden = view !== 'list' || (goals.length < 5 && !searchQuery);

    if (view === 'calendar') {
      renderCalendarView(todayYmd);
    } else {
      renderListView();
    }
  }

  function setProgress(doneCount, totalCount, prefix = '') {
    const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
    $('stat').textContent = totalCount
      ? `${prefix}${doneCount} of ${totalCount} · ${pct}%`
      : prefix ? `${prefix}no goals` : '';
    $('bar').style.width = pct + '%';
    document.querySelector('.progress').setAttribute('aria-valuenow', pct);
  }

  function renderCalendarView(todayYmd) {
    renderCalendar(todayYmd);
    const dayGoals = goals.filter(g => g.due_date === selectedDate);
    const dayDone = dayGoals.filter(g => g.done).length;
    setProgress(dayDone, dayGoals.length, 'Day: ');

    $('dayHeading').textContent = formatDayHeading(selectedDate, todayYmd);

    const list = $('list');
    list.innerHTML = '';

    if (dayGoals.length) {
      dayGoals.forEach(g => list.append(renderItem(g, true)));
    } else {
      appendEmpty(list, 'No goals scheduled for this day.');
    }

    const undatedActive = goals.filter(g => !g.due_date && !g.done);
    if (undatedActive.length) {
      const wrap = document.createElement('li');
      wrap.className = 'section-wrap';
      const toggle = createGroupToggle('Unscheduled goals', undatedActive.length, undatedOpen, () => {
        undatedOpen = !undatedOpen;
        render();
      });
      wrap.append(toggle);
      if (undatedOpen) {
        const inner = document.createElement('ul');
        appendPaginated(inner, undatedActive, 'undated');
        wrap.append(inner);
      }
      list.append(wrap);
    }
  }

  function renderListView() {
    const total = goals.length;
    const allDone = goals.filter(g => g.done).length;
    setProgress(allDone, total);

    const list = $('list');
    list.innerHTML = '';

    if (!total) {
      appendEmpty(list, 'No goals yet. Add your first one above.');
      return;
    }

    const qLower = searchQuery.trim().toLowerCase();
    if (qLower) {
      const matched = goals.filter(g => {
        if (filter === 'active' && g.done) return false;
        if (filter === 'done' && !g.done) return false;
        return g.text.toLowerCase().includes(qLower) || (g.due_date && g.due_date.includes(qLower));
      });
      if (!matched.length) return appendEmpty(list, 'No matching goals found.');
      appendPaginated(list, matched, 'search');
      return;
    }

    const activeGoals = goals.filter(g => !g.done);
    const doneGoals = goals.filter(g => g.done);

    if (filter === 'active') {
      if (!activeGoals.length) return appendEmpty(list, 'All caught up.');
      appendPaginated(list, activeGoals, 'active');
      return;
    }

    if (filter === 'done') {
      if (!doneGoals.length) return appendEmpty(list, 'No completed goals yet.');
      renderDoneByYear(list, doneGoals);
      return;
    }

    if (activeGoals.length) {
      appendPaginated(list, activeGoals, 'active');
    } else {
      appendEmpty(list, 'All active goals completed.');
    }

    if (doneGoals.length) {
      const wrap = document.createElement('li');
      wrap.className = 'section-wrap';

      const toggle = createGroupToggle('Completed', doneGoals.length, doneSectionOpen, () => {
        doneSectionOpen = !doneSectionOpen;
        if (doneSectionOpen && openYears.size === 0) {
          const newest = getDoneYears(doneGoals)[0];
          if (newest) openYears.add(newest);
        }
        render();
      });
      wrap.append(toggle);

      if (doneSectionOpen) {
        const inner = document.createElement('ul');
        renderDoneByYear(inner, doneGoals);
        wrap.append(inner);
      }
      list.append(wrap);
    }
  }

  function renderDoneByYear(container, doneGoals) {
    const byYear = new Map();
    for (const g of doneGoals) {
      const y = goalYear(g);
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(g);
    }
    const years = [...byYear.keys()].sort((a, b) => b.localeCompare(a));

    if (years.length === 1 && filter === 'all') {
      appendPaginated(container, byYear.get(years[0]), `year-${years[0]}`);
      return;
    }

    for (const y of years) {
      const items = byYear.get(y);
      const isOpen = openYears.has(y);
      const holder = document.createElement('li');

      const toggle = createGroupToggle(y, items.length, isOpen, () => {
        if (openYears.has(y)) openYears.delete(y);
        else openYears.add(y);
        render();
      });
      holder.append(toggle);

      if (isOpen) {
        const sub = document.createElement('ul');
        sub.className = 'year-group';
        appendPaginated(sub, items, `year-${y}`);
        holder.append(sub);
      }
      container.append(holder);
    }
  }

  function createGroupToggle(title, count, expanded, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'group-toggle';
    btn.setAttribute('aria-expanded', String(expanded));

    const left = document.createElement('span');
    left.className = 'group-label';
    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.textContent = '▸';
    const text = document.createElement('span');
    text.textContent = title;
    left.append(arrow, text);

    const right = document.createElement('span');
    right.className = 'group-count';
    right.textContent = count;

    btn.append(left, right);
    btn.onclick = onClick;
    return btn;
  }

  function appendPaginated(container, items, key) {
    const limit = visibleLimits.get(key) || PAGE_SIZE;
    const slice = items.slice(0, limit);
    slice.forEach(g => container.append(renderItem(g, false)));

    const remaining = items.length - slice.length;
    if (remaining > 0) {
      const li = document.createElement('li');
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'more-btn';
      const step = Math.min(PAGE_SIZE, remaining);
      more.textContent = `Show ${step} more (${remaining} remaining)`;
      more.onclick = () => {
        visibleLimits.set(key, limit + PAGE_SIZE);
        render();
      };
      li.append(more);
      container.append(li);
    }
  }

  function appendEmpty(container, msg) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = msg;
    container.append(empty);
  }

  function renderItem(g, hideSameDate) {
    const li = document.createElement('li');
    li.className = 'goal-item' + (g.done ? ' done' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'check';
    cb.checked = g.done;
    cb.setAttribute('aria-label', 'Completed');
    cb.onchange = async () => { await patch(g.id, { done: cb.checked }); };

    const body = document.createElement('div');
    body.className = 'body';
    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = g.text;
    label.ondblclick = () => startEdit(g, body);
    body.append(label);

    const info = dueInfo(g);
    if (info && (!hideSameDate || info.overdue)) {
      const meta = document.createElement('div');
      meta.className = 'meta' + (info.overdue ? ' overdue' : '');
      meta.textContent = hideSameDate && info.overdue ? 'Overdue' : info.text;
      body.append(meta);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'icon-btn edit-btn';
    editBtn.textContent = '✎';
    editBtn.title = 'Edit';
    editBtn.setAttribute('aria-label', 'Edit goal');
    editBtn.onclick = () => startEdit(g, body);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn del';
    del.textContent = '×';
    del.title = 'Delete';
    del.setAttribute('aria-label', 'Delete goal');
    del.onclick = async () => {
      const backup = { ...g };
      try {
        await api('/' + g.id, 'DELETE');
        goals = goals.filter(x => x.id !== g.id);
        render();
        toast('Goal deleted', {
          actionText: 'Undo',
          duration: 5000,
          onAction: async () => {
            try {
              let restored = await api('', 'POST', { text: backup.text, due_date: backup.due_date || null });
              if (backup.done) restored = await api('/' + restored.id, 'PATCH', { done: true });
              goals.push(restored);
              sortGoals();
              render();
            } catch {}
          },
        });
      } catch {}
    };

    actions.append(editBtn, del);
    li.append(cb, body, actions);
    return li;
  }

  function startEdit(g, body) {
    if (body.querySelector('.edit-row')) return;
    body.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'edit-row';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'edit';
    input.value = g.text;
    input.maxLength = 200;

    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'edit-date';
    dateInput.value = g.due_date || '';
    dateInput.title = 'Due date';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'edit-save';
    saveBtn.textContent = 'Save';

    wrap.append(input, dateInput, saveBtn);
    body.append(wrap);
    input.focus();
    input.select();

    let finished = false;
    const finish = async save => {
      if (finished) return;
      finished = true;
      const nextText = input.value.trim();
      const nextDue = dateInput.value || null;
      const changed = nextText !== g.text || nextDue !== (g.due_date || null);
      if (save && nextText && changed) {
        await patch(g.id, { text: nextText, due_date: nextDue });
      } else {
        render();
      }
    };

    saveBtn.onclick = () => finish(true);
    wrap.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    wrap.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!finished && document.body.contains(wrap) && !wrap.contains(document.activeElement)) {
          finish(true);
        }
      }, 0);
    });
  }

  async function patch(id, data) {
    try {
      const updated = await api('/' + id, 'PATCH', data);
      const idx = goals.findIndex(x => x.id === id);
      if (idx !== -1) goals[idx] = updated;
      if (updated.done) openYears.add(goalYear(updated));
      sortGoals();
      render();
    } catch {
      render();
    }
  }

  // ---------- Events ----------
  $('form').onsubmit = async e => {
    e.preventDefault();
    const text = $('text').value.trim();
    if (!text) return;
    const btn = $('submit');
    btn.disabled = true;
    const dueVal = $('due').value || null;
    try {
      const created = await api('', 'POST', { text, due_date: dueVal });
      goals.push(created);
      sortGoals();
      $('text').value = '';
      if (view === 'calendar') {
        if (dueVal) {
          selectedDate = dueVal;
          const d = parseLocalDate(dueVal);
          calYear = d.getFullYear();
          calMonth = d.getMonth();
        } else {
          undatedOpen = true;
        }
        $('due').value = selectedDate;
      } else {
        $('due').value = '';
        if (filter === 'done') setFilter('all');
      }
      render();
      $('text').focus();
    } catch {} finally {
      btn.disabled = false;
    }
  };

  $('clear').onclick = async () => {
    const doneCount = goals.filter(g => g.done).length;
    if (!confirm(`Permanently delete all completed goals (${doneCount})?`)) return;
    try {
      await api('', 'DELETE');
      goals = goals.filter(g => !g.done);
      render();
    } catch {}
  };

  $('exportBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(goals, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `successtracker-goals-${formatYmd(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  $('search').oninput = e => {
    searchQuery = e.target.value;
    visibleLimits.delete('search');
    render();
  };

  document.addEventListener('keydown', e => {
    if (e.key === '/' && view === 'list' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
      const s = $('search');
      if (!s.hidden) {
        e.preventDefault();
        s.focus();
      }
    }
  });

  $('filters').onclick = e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setFilter(btn.dataset.filter);
    render();
  };

  $('viewSwitch').onclick = e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setView(btn.dataset.view);
  };

  $('prevMonth').onclick = () => {
    calMonth--;
    if (calMonth < 0) { calMonth = 11; calYear--; }
    render();
  };

  $('nextMonth').onclick = () => {
    calMonth++;
    if (calMonth > 11) { calMonth = 0; calYear++; }
    render();
  };

  $('todayBtn').onclick = () => {
    const now = new Date();
    selectedDate = formatYmd(now);
    calYear = now.getFullYear();
    calMonth = now.getMonth();
    $('due').value = selectedDate;
    render();
  };

  syncViewUI();
  render();
  load();
})();
