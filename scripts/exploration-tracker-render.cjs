'use strict';

// Render only the ledger supplied by the caller. No local session data is bundled.
const STATUSES = {
  pending: {label: '位置未确认 / 待核查', color: '#a0aec6'},
  not_found: {label: '现场未找到', color: '#ffb66b'},
  collected: {label: '本次领取', color: '#61d9ae'},
  completed_by_user: {label: '用户手动完成', color: '#e4a6e8'},
  puzzle_pending: {label: '解谜待完成', color: '#bba0ff'},
  blocked: {label: '路线受阻', color: '#ff8192'},
  previously_collected_inferred: {label: '历史已领取（推断）', color: '#82bfff'},
  previously_collected_confirmed: {label: '历史已领取（有凭据）', color: '#54b5ee'},
  prerequisite_blocked: {label: '前置任务未完成', color: '#e5cb76'},
  quest_state_unverified: {label: '已到点，任务状态待核', color: '#79c8d6'},
};
const NAVIGATION = {unverified: '位置未确认', approximate: '大致接近', arrived: '准确到点', blocked: '当前路线受阻'};

function lines(value) {
  if (value == null) return [];
  return (Array.isArray(value) ? value : [value]).map(String).filter(Boolean);
}
function relativeFile(value, label) {
  if (value == null || value === '') return '';
  const file = String(value).replace(/\\/g, '/');
  if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(file) || /[\u0000-\u001f]/.test(file)) {
    throw new Error(label + ' 必须是本地相对路径，不能使用网址或绝对路径');
  }
  return file;
}
function evidence(items, label) {
  if (items == null) return [];
  if (!Array.isArray(items)) throw new Error(label + ' 必须是数组');
  return items.map((item, index) => {
    if (typeof item === 'string') item = {path: item};
    const file = relativeFile(item?.path, label + '[' + index + '].path');
    if (!file) throw new Error(label + '[' + index + '] 缺少 path');
    return {label: String(item.label || file.split('/').pop()), path: file};
  });
}
function sources(items = []) {
  return items.map(item => {
    if (typeof item === 'string') item = {url: item};
    const url = new URL(item.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('参考来源仅支持 HTTP(S) 网址');
    return {label: String(item.label || item.title || url.hostname), url: url.href};
  });
}
function counterSet(source = {}, label = 'counts') {
  const result = {};
  for (const key of ['baseline', 'current', 'total']) {
    const value = source[key];
    if (value != null && (!Number.isInteger(value) || value < 0)) throw new Error(label + '.' + key + ' 必须是非负整数或 null');
    result[key] = value ?? null;
  }
  return result;
}
function completion(source) {
  return source ? {method: String(source.method || ''), reportedAt: String(source.reportedAt || ''), source: String(source.source || ''), notes: lines(source.notes)} : null;
}
function normalize(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('progress.json 顶层必须是对象');
  if (source.version != null && source.version !== 1) throw new Error('只支持 version: 1');
  const floors = (source.floors || []).map((floor, index) => ({
    id: String(floor.id ?? index + 1), name: String(floor.name || floor.id || '楼层 ' + (index + 1)),
    image: relativeFile(floor.image, 'floors[' + index + '].image'), imageAlt: String(floor.imageAlt || floor.name || '现场地图截图'),
    notes: lines(floor.notes), referenceImages: evidence(floor.referenceImages, 'floors[' + index + '].referenceImages'),
  }));
  if (new Set(floors.map(floor => floor.id)).size !== floors.length) throw new Error('floors.id 不能重复');
  const floorIds = new Set(floors.map(floor => floor.id));
  const points = (source.points || []).map((point, index) => {
    const id = String(point.id ?? index + 1), floorId = String(point.floorId ?? floors[0]?.id ?? '');
    if (!floorIds.has(floorId)) throw new Error('点位 ' + id + ' 的 floorId 不存在');
    const hasCoordinates = point.x != null && point.y != null;
    if ((point.x == null) !== (point.y == null) || (hasCoordinates && ![point.x, point.y].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1))) {
      throw new Error('点位 ' + id + ' 的 x/y 必须同时为空，或均为 0 到 1 的归一化坐标');
    }
    const status = point.status || 'pending';
    if (!Object.hasOwn(STATUSES, status)) throw new Error('点位 ' + id + ' 的 status 无效: ' + status);
    const navigationStatus = point.navigationStatus || 'unverified';
    if (!Object.hasOwn(NAVIGATION, navigationStatus)) throw new Error('点位 ' + id + ' 的 navigationStatus 无效');
    return {id, floorId, x: hasCoordinates ? point.x : null, y: hasCoordinates ? point.y : null, status, kind: String(point.kind || '宝箱'),
      category: String(point.category || 'chests'), navigationStatus, location: lines(point.location), nextCheck: lines(point.nextCheck), sources: sources(point.sources),
      label: String(point.label || ''), notes: lines(point.notes), evidence: evidence(point.evidence, '点位 ' + id + ' evidence'),
      completion: completion(point.completion),
      inference: point.inference ? {basis: lines(point.inference.basis), evidence: evidence(point.inference.evidence, '点位 ' + id + ' inference.evidence')} : null,
      audit: (point.audit || []).map((entry, i) => ({at: String(entry.at || ''), result: String(entry.result || ''),
        notes: lines(entry.notes), evidence: evidence(entry.evidence, '点位 ' + id + ' audit[' + i + '].evidence')})),
    };
  });
  if (new Set(points.map(point => point.id)).size !== points.length) throw new Error('points.id 必须全局唯一');
  const pointIds = new Set(points.map(point => point.id));
  const puzzles = (source.puzzles || []).map((puzzle, index) => {
    const ids = (puzzle.pointIds || []).map(String);
    if (ids.some(id => !pointIds.has(id))) throw new Error('puzzles[' + index + '] 引用了不存在的点位');
    return {id: String(puzzle.id ?? index + 1), title: String(puzzle.title || '解谜 ' + (index + 1)),
      status: String(puzzle.status || '待核查'), notes: lines(puzzle.notes), pointIds: ids, completion: completion(puzzle.completion),
      audit: (puzzle.audit || []).map((entry, i) => ({at: String(entry.at || ''), result: String(entry.result || ''), notes: lines(entry.notes), evidence: evidence(entry.evidence, 'puzzles[' + index + '].audit[' + i + '].evidence')})),
      evidence: evidence(puzzle.evidence, 'puzzles[' + index + '].evidence')};
  });
  const counts = {...counterSet(source.counts), scope: String(source.counts?.scope || ''), observedAt: String(source.counts?.observedAt || ''), notes: lines(source.counts?.notes), evidence: evidence(source.counts?.evidence, 'counts.evidence')};
  const categories = Object.entries(source.categories || {}).map(([id, value]) => ({id, label: String(value.label || ({chests: '地图宝箱', dust: '尘灵', puzzles: '解谜奖励', quests: '任务奖励', extra: '额外奖励'}[id]) || id), ...counterSet(value, 'categories.' + id), observedAt: String(value.observedAt || ''), sessionCollected: Number.isInteger(value.sessionCollected) && value.sessionCollected >= 0 ? value.sessionCollected : null, verified: value.verified !== false, notes: lines(value.notes), evidence: evidence(value.evidence, 'categories.' + id + '.evidence')}));
  const iterations = (source.iterations || []).map((iteration, index) => {
    const ids = (iteration.collectedPointIds || []).map(String);
    if (ids.some(id => !pointIds.has(id))) throw new Error('iterations[' + index + '] 引用了不存在的点位');
    return {id: String(iteration.id || index + 1), label: String(iteration.label || (iteration.id === 'iteration-2' ? '第二轮' : iteration.id || '验证轮次 ' + (index + 1))),
      status: String(iteration.status || ''), ...counterSet(iteration, 'iterations[' + index + ']'), collectedPointIds: ids, resourceNotes: lines(iteration.resourceNotes),
      evidence: evidence(iteration.evidence, 'iterations[' + index + '].evidence')};
  });
  return {version: 1, title: String(source.title || '宝箱探索记录'), mapName: String(source.mapName || '复杂地图验证'),
    updatedAt: String(source.updatedAt || ''), summary: lines(source.summary), counts, categories, iterations, floors, points, puzzles,
    uiNotice: String(source.uiNotice || ''), statuses: STATUSES, navigation: NAVIGATION, sources: sources(source.sources),
    session: source.session ? {status: String(source.session.status || ''), endedAt: String(source.session.endedAt || ''), stopCondition: String(source.session.stopCondition || ''), freeMinutesAfter: source.session.freeMinutesAfter ?? null, cloudSessionExited: source.session.cloudSessionExited === true, resourceNotes: lines(source.session.resourceNotes), evidence: evidence(source.session.evidence, 'session.evidence')} : null};
}

function boot() {
  const data = JSON.parse(document.getElementById('tracker-data').textContent);
  const statuses = data.statuses;
  let floorId = data.floors.find(floor => data.points.some(point => point.floorId === floor.id))?.id || data.floors[0]?.id || '', filter = 'all', categoryFilter = 'all', selectedId = null, zoom = 100;
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node;};
  const clear = node => node.replaceChildren();
  const floorName = id => data.floors.find(floor => floor.id === id)?.name || id;
  const categoryName = id => data.categories.find(category => category.id === id)?.label || id;
  const matches = point => point.floorId === floorId && (filter === 'all' || point.status === filter) && (categoryFilter === 'all' || point.category === categoryFilter);
  function localLink(item) {const a = el('a', 'evidence', item.label); a.href = item.path; a.target = '_blank'; a.rel = 'noopener'; return a;}
  function addNotes(node, notes) {for (const note of notes) node.append(el('p', '', note));}
  function addEvidence(node, items) {if (!items.length) return; const links = el('div', 'evidence-list'); items.forEach(item => links.append(localLink(item))); node.append(links);}
  function addSources(node, items) {if (!items.length) return; const links = el('div', 'evidence-list'); for (const item of items) {const a = el('a', 'evidence', item.label); a.href = item.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; links.append(a);} node.append(links);}
  function addCompletion(node, value) {if (!value) return; const box = el('div', 'callout info'); box.append(el('strong', '', '完成来源：' + [value.reportedAt, value.source].filter(Boolean).join(' · '))); addNotes(box, value.notes); node.append(box);}
  function statusPill(status) {const pill = el('span', 'status-pill', statuses[status].label); pill.style.setProperty('--point-color', statuses[status].color); return pill;}
  function choosePoint(id) {const point = data.points.find(item => item.id === id); if (!point) return; selectedId = id; floorId = point.floorId; if (filter !== 'all' && filter !== point.status) {filter = 'all'; $('status-filter').value = filter;} if (categoryFilter !== 'all' && categoryFilter !== point.category) {categoryFilter = 'all'; $('category-filter').value = categoryFilter;} render();}
  function pointButton(point, label) {const button = el('button', 'text-button', label || '#' + point.id); button.type = 'button'; button.onclick = () => choosePoint(point.id); return button;}
  function renderFloors() {
    clear($('floor-tabs'));
    for (const floor of data.floors) {const count = data.points.filter(point => point.floorId === floor.id).length; const button = el('button', 'floor-tab' + (floor.id === floorId ? ' active' : ''), floor.name + ' · ' + count); button.type = 'button'; button.setAttribute('aria-pressed', String(floor.id === floorId)); button.onclick = () => {floorId = floor.id; selectedId = null; zoom = 100; render();}; $('floor-tabs').append(button);}
  }
  function renderMap() {
    const floor = data.floors.find(item => item.id === floorId), plane = $('map-plane'); clear(plane); plane.style.width = zoom + '%'; $('zoom-value').textContent = zoom + '%';
    if (!floor) {plane.append(el('div', 'map-placeholder', '尚未建立楼层地图。等待 progress.json 与现场截图。')); return;}
    if (floor.image) {const img = document.createElement('img'); img.src = floor.image; img.alt = floor.imageAlt; img.draggable = false; img.onload = () => plane.classList.add('has-image'); img.onerror = () => {plane.classList.remove('has-image'); img.hidden = true; plane.prepend(el('div', 'map-placeholder', '地图截图未找到：' + floor.image + '。请把截图放到相对路径后刷新。'));}; plane.append(img);} else {plane.append(el('div', 'map-placeholder', '本楼层尚未保存现场地图截图；当前底图不能用于路线判断。'));}
    let visibleCount = 0;
    const floorPoints = data.points.filter(matches);
    for (const point of floorPoints.filter(point => point.x != null && point.y != null)) {
      visibleCount++; const marker = el('button', 'map-marker' + (point.id === selectedId ? ' selected' : ''), point.id); marker.type = 'button';
      marker.style.left = (point.x * 100) + '%'; marker.style.top = (point.y * 100) + '%'; marker.style.setProperty('--point-color', statuses[point.status].color);
      marker.title = '#' + point.id + ' · ' + statuses[point.status].label + (point.label ? ' · ' + point.label : ''); marker.setAttribute('aria-label', marker.title); marker.onclick = () => {selectedId = point.id; renderDetails(); renderTable(); document.querySelectorAll('.map-marker').forEach(item => item.classList.toggle('selected', item === marker));}; plane.append(marker);
    }
    $('map-caption').textContent = floor.name + ' · 当前显示 ' + visibleCount + ' 个标记 · ' + (floorPoints.length - visibleCount) + ' 个尚未定位（仅在清单显示） · 编号仅对应本记录点位';
    addNotes($('map-caption'), floor.notes); addEvidence($('map-caption'), floor.referenceImages);
  }
  function renderDetails() {
    const box = $('point-detail'); clear(box); const point = data.points.find(item => item.id === selectedId);
    if (!point) {box.append(el('div', 'eyebrow', 'POINT INSPECTOR'), el('h2', '', '选择一个地图标记'), el('p', 'muted', '查看现场结论、复查记录与证据。点位颜色表达记录状态，不能替代游戏内收集计数。')); return;}
    box.append(el('div', 'eyebrow', floorName(point.floorId)), el('h2', '', '#' + point.id + ' ' + (point.label || point.kind)), statusPill(point.status));
    box.append(el('p', 'detail-meta', '分类：' + categoryName(point.category) + ' · 类型：' + point.kind));
    box.append(el('p', 'detail-meta', '导航：' + data.navigation[point.navigationStatus] + ' · 坐标：' + (point.x == null ? '尚未定位' : point.x.toFixed(4) + ', ' + point.y.toFixed(4) + '（对应当前底图）')));
    addNotes(box, point.location);
    if (point.status === 'completed_by_user') addCompletion(box, point.completion);
    if (point.status === 'not_found') box.append(el('p', 'callout warn', '现场未找到：仅说明本次检查未发现，不能据此认定曾经领取。'));
    if (point.status === 'prerequisite_blocked') box.append(el('p', 'callout warn', '已现场确认前置任务尚未完成。先完成记录中的前置链，再回来核验此任务奖励；当前状态不表示路线无法到达。'));
    if (point.status === 'quest_state_unverified') box.append(el('p', 'callout info', '已到准确点位，但现场未见对应NPC、棋盘或任务标记。任务是否未触发、前置是否完成或曾经领取仍待核实，当前没有将其标为已领取。'));
    if (point.status === 'previously_collected_inferred') box.append(el('p', 'callout info', '历史已领取是依据完整计数与点位排除得到的推断；没有观察到历史开箱动作，不计入“本次领取”。'));
    if (!point.notes.length) box.append(el('p', 'muted', '尚无现场备注。')); else addNotes(box, point.notes);
    addEvidence(box, point.evidence);
    if (point.nextCheck.length) {box.append(el('h3', '', '下一项待验证')); addNotes(box, point.nextCheck);}
    if (point.sources.length) {box.append(el('h3', '', '参考来源')); addSources(box, point.sources);}
    if (point.status === 'previously_collected_inferred' && point.inference) {box.append(el('h3', '', '推断依据')); addNotes(box, point.inference.basis); addEvidence(box, point.inference.evidence);}
    if (point.audit.length) {box.append(el('h3', '', '点位复查记录')); const list = el('div', 'timeline'); for (const entry of point.audit) {const record = el('article', 'audit-entry'); record.append(el('div', 'audit-meta', [entry.at, entry.result].filter(Boolean).join(' · ') || '一次复查')); addNotes(record, entry.notes); addEvidence(record, entry.evidence); list.append(record);} box.append(list);}
  }
  function renderTable() {
    const body = $('points-body'); clear(body); const points = data.points.filter(matches);
    if (!points.length) {const row = el('tr'); const cell = el('td', 'empty-cell', '此楼层在当前筛选下没有点位。'); cell.colSpan = 4; row.append(cell); body.append(row);}
    for (const point of points) {const row = el('tr', point.id === selectedId ? 'selected-row' : ''); const id = el('td'); id.append(pointButton(point)); const kind = el('td', '', point.label || point.kind); kind.append(el('div', 'muted', categoryName(point.category) + ' · ' + data.navigation[point.navigationStatus])); const status = el('td'); status.append(statusPill(point.status)); const note = el('td', 'table-note', point.notes.join('；') || '—'); row.append(id, kind, status, note); body.append(row);}
    $('table-count').textContent = points.length + ' 个点位';
  }
  function renderAudit() {
    const box = $('unfound-list'); clear(box); const points = data.points.filter(point => point.status === 'not_found'); $('unfound-count').textContent = points.length;
    if (!points.length) {box.append(el('p', 'muted', '暂无标记为“现场未找到”的点位。')); return;}
    for (const point of points) {const item = el('article', 'unfound-card'); const title = el('div', 'card-title'); title.append(pointButton(point, '#' + point.id + ' · ' + floorName(point.floorId))); item.append(title); addNotes(item, point.notes.length ? point.notes : ['尚无现场检查描述，等待补充。']); addEvidence(item, point.evidence); if (point.audit.length) {item.append(el('div', 'audit-meta', '已记录 ' + point.audit.length + ' 次复查')); const last = point.audit[point.audit.length - 1]; item.append(el('p', 'muted', [last.at, last.result, ...last.notes].filter(Boolean).join(' · ')));} box.append(item);}
  }
  function renderPuzzles() {
    const box = $('puzzles-list'); clear(box);
    if (!data.puzzles.length) {box.append(el('p', 'muted', '尚未建立解谜或前置任务记录。')); return;}
    for (const puzzle of data.puzzles) {const item = el('article', 'puzzle-card'); const title = el('div', 'card-title'); title.append(el('h3', '', puzzle.title), el('span', 'puzzle-status', statuses[puzzle.status]?.label || puzzle.status)); item.append(title); addCompletion(item, puzzle.completion); addNotes(item, puzzle.notes); const linked = el('div', 'linked-points'); for (const id of puzzle.pointIds) linked.append(pointButton(data.points.find(point => point.id === id))); item.append(linked); addEvidence(item, puzzle.evidence); if (puzzle.audit.length) {const history = el('details'); history.append(el('summary', '', '历史记录（非当前待办）')); for (const entry of puzzle.audit) {const record = el('article', 'audit-entry'); record.append(el('div', 'audit-meta', [entry.at, entry.result].filter(Boolean).join(' · '))); addNotes(record, entry.notes); addEvidence(record, entry.evidence); history.append(record);} item.append(history);} box.append(item);}
  }
  function renderInferred() {
    const points = data.points.filter(point => point.status === 'previously_collected_inferred'), box = $('inferred-list'); clear(box); $('inferred-count').textContent = points.length;
    if (!points.length) {box.append(el('p', 'muted', '暂无依据完整计数推定历史领取的点位。')); return;}
    for (const point of points) {const card = el('article', 'inferred-card'); card.append(pointButton(point, '#' + point.id + ' · ' + (point.label || point.kind)), statusPill(point.status)); addNotes(card, point.inference?.basis || point.notes); addEvidence(card, point.inference?.evidence || point.evidence); box.append(card);}
  }
  function renderCountContext() {
    for (const category of data.categories) {const card = el('div', 'category-counter'); card.append(el('span', '', category.label), el('strong', '', (category.current ?? '—') + '/' + (category.total ?? '—')), el('small', 'muted', '开始时 ' + (category.baseline ?? '—') + (category.observedAt ? ' · 现场 ' + category.observedAt : '') + (category.verified ? '' : ' · 数量待核'))); if (category.sessionCollected != null) card.append(el('p', '', '本次实际领取 ' + category.sessionCollected + ' 项；与累计计数分别记录。')); addNotes(card, category.notes); addEvidence(card, category.evidence); $('category-counts').append(card);}
    for (const category of data.categories) {const manual = data.points.filter(point => point.category === category.id && point.status === 'completed_by_user'); if (manual.length) $('category-counts').append(el('p', 'muted', category.label + '：用户手动完成 ' + manual.length + ' 项（' + manual.map(point => point.id).join('、') + '），未据此推算游戏计数。'));}
    addNotes($('count-evidence'), data.counts.notes); addEvidence($('count-evidence'), data.counts.evidence);
    if (data.session) {const session = data.session, item = el('div', 'iteration-record'); item.append(el('strong', '', session.stopCondition || ('会话状态：' + session.status))); if (session.endedAt) item.append(el('span', 'muted', '记录结束：' + session.endedAt)); if (session.freeMinutesAfter != null) item.append(el('span', 'muted', '结束时免费时长 ' + session.freeMinutesAfter + ' 分钟')); if (session.cloudSessionExited) item.append(el('span', 'muted', '已退出云游戏')); for (const note of session.resourceNotes) item.append(el('p', 'resource-note muted', note)); addEvidence(item, session.evidence); $('iteration-summary').append(item);}
    for (const iteration of data.iterations) {const item = el('div', 'iteration-record'); const delta = iteration.current != null && iteration.baseline != null ? iteration.current - iteration.baseline : null;
      item.append(el('strong', '', iteration.label + ' · ' + (iteration.baseline ?? '—') + ' → ' + (iteration.current ?? '—')), el('span', 'muted', (delta == null ? '' : '计数新增 ' + delta + ' · ') + ({active: '仍在进行', completed: '本轮已结束', ended: '已结束'}[iteration.status] || iteration.status || '状态未记录')));
      if (iteration.collectedPointIds.length) {const ids = el('div', 'linked-points'); ids.append(el('span', 'muted', '本轮实际领取点位：')); for (const id of iteration.collectedPointIds) ids.append(pointButton(data.points.find(point => point.id === id))); item.append(ids);}
      for (const note of iteration.resourceNotes) item.append(el('p', 'resource-note muted', note));
      if (iteration.evidence.length) {const details = el('details', 'iteration-evidence'); details.append(el('summary', '', '本轮过程与结束证据 · ' + iteration.evidence.length + '项')); addEvidence(details, iteration.evidence); item.append(details);} $('iteration-summary').append(item);
    }
  }
  function render() {renderFloors(); renderMap(); renderDetails(); renderTable();}
  $('title').textContent = data.title; $('map-name').textContent = data.mapName; $('updated').textContent = data.updatedAt ? '记录更新：' + data.updatedAt : '尚未记录更新时间';
  for (const key of ['baseline', 'current', 'total']) $('count-' + key).textContent = data.counts[key] ?? '—';
  const difference = data.counts.current != null && data.counts.baseline != null ? data.counts.current - data.counts.baseline : null;
  if (data.counts.observedAt) $('count-observed').textContent = '现场读取：' + data.counts.observedAt;
  $('counter-note').textContent = (data.counts.scope ? data.counts.scope + '：' : '') + (difference == null ? '计数取自游戏内界面，缺失值不推测。' : '已记录现场计数变化 ' + (difference >= 0 ? '+' : '') + difference + '；与本次领取、用户手动完成分别记录。尘灵及额外奖励按各自统计范围核验。');
  addNotes($('summary'), data.summary);
  if (data.uiNotice) {$('notice').hidden = false; $('notice').textContent = data.uiNotice;}
  const grouped = Object.fromEntries(Object.keys(statuses).map(status => [status, data.points.filter(point => point.status === status).length]));
  for (const [status, meta] of Object.entries(statuses)) {const pill = statusPill(status); pill.append(document.createTextNode('  ' + grouped[status])); $('legend').append(pill); const option = el('option', '', meta.label); option.value = status; $('status-filter').append(option);}
  $('status-filter').onchange = event => {filter = event.target.value; renderMap(); renderTable();};
  const categoryIds = new Set([...data.categories.map(category => category.id), ...data.points.map(point => point.category)]);
  for (const id of categoryIds) {const option = el('option', '', categoryName(id)); option.value = id; $('category-filter').append(option);}
  $('category-filter').onchange = event => {categoryFilter = event.target.value; renderMap(); renderTable();};
  addSources($('source-list'), data.sources);
  $('zoom-in').onclick = () => {zoom = Math.min(250, zoom + 25); renderMap();}; $('zoom-out').onclick = () => {zoom = Math.max(100, zoom - 25); renderMap();};
  $('zoom-reset').onclick = () => {zoom = 100; renderMap();}; $('refresh').onclick = () => location.reload();
  render(); renderAudit(); renderPuzzles(); renderInferred(); renderCountContext();
}

function render(source) {
  const data = normalize(source);
  const escapedData = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const htmlTitle = data.title.replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlTitle}</title>
<style>
:root{color-scheme:dark;--bg:#10141d;--panel:#191f2b;--panel2:#202735;--line:#323c50;--text:#eef2f9;--muted:#a7b2c7;--accent:#e8cf97}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif}button,select{font:inherit}button,a,select{touch-action:manipulation}button{cursor:pointer}button:focus-visible,a:focus-visible,select:focus-visible{outline:3px solid var(--accent);outline-offset:3px}main{max-width:1560px;margin:auto;padding:32px 36px 56px}header{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;margin-bottom:24px}.eyebrow{color:var(--accent);font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase}h1{font-size:32px;line-height:1.2;margin:8px 0 8px;letter-spacing:-.5px}h2{font-size:20px;margin:10px 0 16px}h3{font-size:15px;margin:16px 0 6px}p{margin:8px 0}.muted,.detail-meta,#updated{color:var(--muted)}.subtitle{display:flex;gap:18px;flex-wrap:wrap}.button{background:var(--panel2);border:1px solid var(--line);border-radius:8px;color:var(--text);padding:8px 14px;white-space:nowrap}.button:hover{border-color:var(--accent)}.count-grid{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-bottom:8px}.count-card{padding:18px 22px;background:var(--panel);border-right:1px solid var(--line)}.count-card:last-child{border:0}.count-label{color:var(--muted);font-size:12px}.count-value{display:block;color:var(--accent);font-size:36px;line-height:1.3;font-variant-numeric:tabular-nums;margin-top:5px}.count-help{color:var(--muted);font-size:11px}#counter-note{font-size:12px;color:var(--muted);margin-bottom:16px}#summary{max-width:1050px;margin-bottom:20px}#notice{padding:16px 20px;border:1px solid #876e43;background:#30281d;border-radius:9px;margin-bottom:20px}#legend{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 18px}.status-pill{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;color:var(--point-color);font-size:12px;border:1px solid color-mix(in srgb,var(--point-color) 35%,transparent);border-radius:99px;padding:3px 9px;background:color-mix(in srgb,var(--point-color) 8%,transparent)}.status-pill:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--point-color);flex-shrink:0}.workspace{display:grid;grid-template-columns:minmax(0,1fr) 350px;gap:18px;align-items:start}.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}.map-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:12px 15px;gap:10px;border-bottom:1px solid var(--line)}#floor-tabs{display:flex;gap:6px;flex-wrap:wrap}.floor-tab{border:1px solid transparent;color:var(--muted);background:transparent;border-radius:6px;padding:6px 12px}.floor-tab.active{background:#343544;border-color:#8f815d;color:var(--accent)}.zoom-tools{display:flex;gap:6px;align-items:center}.zoom-tools button{padding:3px 10px;min-width:32px}#zoom-value{font-size:12px;color:var(--muted);min-width:42px;text-align:center}.map-viewport{overflow:auto;max-height:750px;background:#0d1017;position:relative;min-height:280px}#map-plane{position:relative;min-width:100%;margin:0}#map-plane>img{display:block;width:100%;height:auto}.map-placeholder{height:420px;display:flex;align-items:center;justify-content:center;color:var(--muted);padding:70px;text-align:center;background-image:linear-gradient(#ffffff05 1px,transparent 1px),linear-gradient(90deg,#ffffff05 1px,transparent 1px);background-size:30px 30px}.map-marker{position:absolute;transform:translate(-50%,-50%);border:2px solid #111722;border-radius:50%;min-width:30px;height:30px;padding:0 5px;font-size:12px;line-height:24px;font-weight:800;color:#10151d;background:var(--point-color);box-shadow:0 2px 6px #000b;z-index:1}.map-marker:hover,.map-marker.selected{outline:3px solid white;outline-offset:3px;z-index:2}.map-marker.selected{box-shadow:0 0 0 8px #ffffff25}#map-caption{font-size:12px;color:var(--muted);padding:10px 16px;border-top:1px solid var(--line)}.detail-panel{padding:22px;min-height:290px}.detail-meta{font-size:12px;word-break:break-word}.callout{padding:11px 13px;border-radius:6px;font-size:12px;border-left:3px solid}.warn{background:#ffb66b0c;border-color:#ffb66b;color:#ffd5a6}.info{background:#82bfff0c;border-color:#82bfff;color:#bad9ff}.evidence-list{display:flex;gap:7px;flex-wrap:wrap;margin:10px 0}.evidence{color:#bad7ff;text-decoration:none;border-bottom:1px solid #bad7ff55;font-size:12px}.evidence:hover{color:white}.timeline{border-left:1px solid var(--line);padding-left:14px}.audit-entry{padding:6px 0 12px}.audit-meta{font-size:11px;color:var(--muted);margin-top:8px}.table-panel{margin-top:18px}.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--line)}.section-head h2{margin:0;font-size:17px}.section-head small{color:var(--muted);font-size:12px;font-weight:400;margin-left:12px}.filter-label{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)}select{background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:7px 10px;max-width:220px}.table-wrap{max-height:400px;overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th{text-align:left;position:sticky;top:0;background:var(--panel2);z-index:1;color:var(--muted);font-weight:500}td,th{padding:12px 16px;border-bottom:1px solid #303a4c}td:first-child{width:65px}.table-note{min-width:240px;max-width:480px;color:var(--muted)}.selected-row{background:#e8cf970b}.text-button{padding:0;border:0;background:none;color:var(--accent);font:inherit;font-weight:600;text-align:left}.text-button:hover{text-decoration:underline}.empty-cell{color:var(--muted);padding:28px}.bottom-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:18px}.section-body{padding:6px 20px 18px}.unfound-card,.puzzle-card{padding:16px 0;border-bottom:1px solid var(--line)}.unfound-card:last-child,.puzzle-card:last-child{border:0}.card-title{display:flex;justify-content:space-between;gap:12px;align-items:baseline}.card-title h3{margin:0}.puzzle-status{font-size:11px;color:#c7b5ef}.linked-points{display:flex;gap:12px;flex-wrap:wrap}.badge{display:inline-block;background:#ffb66b22;color:#ffb66b;padding:1px 7px;border-radius:5px;margin-left:8px;font-size:12px}footer{color:var(--muted);font-size:12px;margin-top:22px;border-top:1px solid var(--line);padding-top:16px}code{color:var(--accent);word-break:break-word}noscript{display:block;padding:20px;background:#62343f;color:white}@media(max-width:1050px){main{padding:24px 20px}.workspace{grid-template-columns:minmax(0,1fr) 290px}.detail-panel{padding:17px}}@media(max-width:780px){main{padding:20px 12px}h1{font-size:25px}.workspace,.bottom-grid{grid-template-columns:1fr}.count-card{padding:14px 12px}.count-value{font-size:29px}.count-help{display:none}.section-head{align-items:flex-start;flex-direction:column}.detail-panel{min-height:160px}.map-placeholder{height:300px;padding:40px}.map-marker{min-width:26px;height:26px;line-height:20px;font-size:11px}header{gap:10px}.subtitle{gap:4px;flex-direction:column}}@media print{body{background:white;color:black}main{padding:0;max-width:none}.panel,.count-card{background:white;color:black}.workspace{grid-template-columns:1fr}.detail-panel,.zoom-tools,#refresh,.filter-label{display:none}.map-viewport,.table-wrap{max-height:none;overflow:visible}.bottom-grid{display:block}.panel{break-inside:avoid}th{position:static}.muted,.table-note,#updated,#counter-note,footer{color:#444}.status-pill{color:#333;border-color:#aaa}.count-value{color:#333}}
.point-filters{display:flex;flex-wrap:wrap;gap:8px}.category-counter{flex-wrap:wrap;max-width:460px}.category-counter p,.category-counter .evidence-list{flex-basis:100%;margin:0;font-size:12px}.workspace>div,.panel{min-width:0}.detail-panel,.section-body{overflow-wrap:anywhere}
.iteration-record .resource-note,.iteration-evidence{flex-basis:100%;margin:0;font-size:12px}.iteration-evidence summary{cursor:pointer;color:var(--accent)}.iteration-evidence .evidence{overflow-wrap:anywhere}
.count-context{margin:0 0 20px}#category-counts{display:flex;gap:12px;flex-wrap:wrap}.category-counter{display:flex;align-items:baseline;gap:12px;background:var(--panel);border:1px solid var(--line);padding:10px 16px;border-radius:8px}.category-counter strong{font-size:21px;color:var(--accent)}.category-counter small{font-size:11px}.iteration-record{display:flex;gap:10px 20px;align-items:center;flex-wrap:wrap;margin-top:12px;padding:10px 15px;border-left:3px solid var(--accent);background:var(--panel)}.iteration-record .linked-points{font-size:12px}.inferred-panel{margin-top:18px}#inferred-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:18px;padding-top:18px}.inferred-card{min-width:0;padding:0 0 8px}.inferred-card>.status-pill{display:flex;width:max-content;margin:8px 0}.inferred-card p{font-size:12px;color:var(--muted)}.inferred-panel .badge{color:#82bfff;background:#82bfff22}
</style></head><body><noscript>此离线记录需要浏览器启用 JavaScript 才能显示地图标记；不会访问网络。</noscript><main>
<header><div><div class="eyebrow">HONKAI · EXPLORATION LOG</div><h1 id="title"></h1><div class="subtitle"><span id="map-name"></span><span id="updated"></span></div></div><button class="button" type="button" id="refresh">刷新记录</button></header>
<div id="notice" hidden></div><section class="count-grid" aria-label="游戏内收集计数"><div class="count-card"><span class="count-label">开始时 · BASELINE</span><strong class="count-value" id="count-baseline">—</strong><span class="count-help">本次验证前已收集数量</span></div><div class="count-card"><span class="count-label">最近现场 · LAST OBSERVED</span><strong class="count-value" id="count-current">—</strong><span class="count-help" id="count-observed">最近一次游戏内读取</span></div><div class="count-card"><span class="count-label">总数 · TOTAL</span><strong class="count-value" id="count-total">—</strong><span class="count-help">以游戏界面的统计范围为准</span></div></section><p id="counter-note"></p><div id="summary"></div><div id="legend" aria-label="全部楼层状态汇总"></div>
<section class="count-context" aria-label="分类计数与轮次"><div id="category-counts"></div><div id="count-evidence"></div><div id="iteration-summary"></div></section>
<div class="workspace"><div><section class="panel"><div class="map-toolbar"><nav id="floor-tabs" aria-label="选择楼层"></nav><div class="zoom-tools"><button type="button" class="button" id="zoom-out" aria-label="缩小">−</button><span id="zoom-value">100%</span><button type="button" class="button" id="zoom-in" aria-label="放大">＋</button><button type="button" class="button" id="zoom-reset">复位</button></div></div><div class="map-viewport"><div id="map-plane"></div></div><div id="map-caption">等待现场地图</div></section>
<section class="panel table-panel"><div class="section-head"><h2>本层点位<small id="table-count"></small></h2><div class="point-filters"><label class="filter-label">分类<select id="category-filter"><option value="all">全部分类</option></select></label><label class="filter-label">状态<select id="status-filter"><option value="all">全部状态</option></select></label></div></div><div class="table-wrap"><table><thead><tr><th scope="col">编号</th><th scope="col">点位 / 类型</th><th scope="col">现场结论</th><th scope="col">记录</th></tr></thead><tbody id="points-body"></tbody></table></div></section></div><aside class="panel detail-panel" id="point-detail" aria-live="polite"></aside></div>
<div class="bottom-grid"><section class="panel"><div class="section-head"><h2>现场未找到 · 审计清单<span class="badge" id="unfound-count">0</span></h2></div><div class="section-body"><p class="muted">跨全部楼层列出；未找到不会自动转成已领取。</p><div id="unfound-list"></div></div></section><section class="panel"><div class="section-head"><h2>解谜与前置条件</h2></div><div class="section-body" id="puzzles-list"></div></section></div>
<section class="panel inferred-panel"><div class="section-head"><h2>历史领取推断 · 依据完整计数<span class="badge" id="inferred-count">0</span></h2></div><div class="section-body"><p class="muted">没有观察到这些点位的历史开箱动作；它们不计入本次实际领取。原先的现场未找到记录保留在各点位详情中。</p><div id="inferred-list"></div></div></section>
<footer><div id="source-list"></div>记录来源：同目录 <code>progress.json</code> 与现场截图。修改记录后运行 <code>node render-tracker.cjs</code>，再刷新本页。所有数据内嵌于本 HTML；底图与证据从相对本地路径读取。筛选与缩放不会修改源记录。</footer>
</main><script id="tracker-data" type="application/json">${escapedData}</script><script>(${boot.toString()})();</script></body></html>`;
}

module.exports = {normalize, render};
