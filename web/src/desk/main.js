import './desk.css';

const loginEl = document.getElementById('login');
const deskEl = document.getElementById('desk');
const cardsEl = document.getElementById('cards');
const overviewEl = document.getElementById('overview');
const postFiltersEl = document.getElementById('post-filters');
const loginError = document.getElementById('login-error');
const deskError = document.getElementById('desk-error');
const pageTitleEl = document.getElementById('page-title');
const drawerEl = document.getElementById('drawer');
const drawerPanel = document.getElementById('drawer-panel');
const imageModal = document.getElementById('image-modal');
const imagePreview = document.getElementById('image-preview');
const imageCaption = document.getElementById('image-caption');
const imageDeleteBtn = document.getElementById('image-delete');
const videoModal = document.getElementById('video-modal');
const reelVideo = document.getElementById('reel-video');
const videoCaption = document.getElementById('video-caption');
const videoFallback = document.getElementById('video-fallback');
const deleteModal = document.getElementById('delete-modal');
const deleteReason = document.getElementById('delete-reason');
const deleteTitle = document.getElementById('delete-title');
const deleteHint = document.getElementById('delete-hint');

const PAGE_TITLES = {
  overview: 'نظرة عامة',
  posts: 'منشورات المجتمع',
  comments: 'تعليقات المجتمع',
  reels: 'ريلز',
  'reel-comments': 'تعليقات الريلز',
  badges: 'الشارات',
  'seed-xp': 'حساب البذرة',
  channels: 'روابط القنوات',
  'app-update': 'تحديث التطبيق',
};

const SEED_XP_QUICK = [-50, -10, -5, -1, 1, 5, 10, 50];
const SEED_FRIENDS_QUICK = [-10, -5, -1, 1, 5, 10];

const GAME_TONE = {
  'king-game': 'play',
  'king-results': 'review',
  quiz: 'info',
  wheel: 'danger',
  reels: 'reel',
  community: 'community',
  share: 'info',
  coach: 'play',
  scorers: 'review',
  groups: 'community',
};

const DELETE_COPY = {
  post: ['حذف المنشور', 'الحذف فوري، وهيترسل تحذير لصاحب المنشور. سبب الحذف اختياري.'],
  comment: ['حذف التعليق', 'الحذف فوري، وهيترسل تحذير لصاحب التعليق. سبب الحذف اختياري.'],
  reel: ['حذف الريل', 'الحذف فوري، الفيديو هيختفي من التطبيق، وهيترسل تحذير لصاحب الريل. سبب الحذف اختياري.'],
  'reel-comment': ['حذف تعليق الريل', 'الحذف فوري، وهيترسل تحذير لصاحب التعليق. سبب الحذف اختياري.'],
};

const STATE = {
  tab: 'overview',
  loadedTab: '',
  deleteId: null,
  deleteKind: 'post',
  previewPostId: null,
  previewReelId: null,
  postFilter: 'all',
  postOrder: 'newest',
  postsById: {},
  mediaById: {},
  hls: null,
  inflight: null,
  badgeCategory: 'points',
  badgePeriod: 'all',
  badgeQuery: '',
  badgeDefs: [],
  candidates: [],
  peopleById: {},
  channels: [],
  channelQuery: '',
  channelFilter: 'all',
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}

function num(value) {
  return Number(value || 0).toLocaleString('ar-EG');
}

function clip(text, max) {
  const value = String(text || '').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

async function api(path, opts = {}) {
  const res = await fetch(`/api/ass${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.message || 'request failed');
    err.status = res.status;
    throw err;
  }
  return json;
}

function showLogin() {
  loginEl.hidden = false;
  deskEl.hidden = true;
}

function showDesk() {
  loginEl.hidden = true;
  deskEl.hidden = false;
  load();
}

function closeDrawer() {
  drawerEl.hidden = true;
  drawerPanel.innerHTML = '';
}

function openDrawer(html) {
  drawerPanel.innerHTML = html;
  drawerEl.hidden = false;
}

function setTab(tab) {
  STATE.tab = tab;
  document.querySelectorAll('#tabs button').forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === tab);
  });
  pageTitleEl.textContent = PAGE_TITLES[tab] || 'لوحة المراجعة';
}

function syncFilters() {
  postFiltersEl.querySelectorAll('[data-order]').forEach((button) => {
    button.classList.toggle('active', button.dataset.order === STATE.postOrder);
  });
  postFiltersEl.querySelectorAll('[data-filter]').forEach((button) => {
    button.classList.toggle('active', button.dataset.filter === STATE.postFilter);
  });
}

function row(tone, title, sub, side, act, id) {
  return `<button type="button" class="row" data-act="${act}" data-id="${esc(id)}">
    <span class="dot tone-${tone}"></span>
    <span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span>
    <span class="row-side">${side}</span>
  </button>`;
}

function renderOverview(data) {
  const users = data?.users || {};
  const games = data?.games || [];
  const maxPlayers = Math.max(1, ...games.map((game) => Number(game.players) || 0));
  const userCards = [
    ['إجمالي المستخدمين', users.total, 'info'],
    ['جدد خلال 7 أيام', users.newWeek, 'live'],
    ['دخلوا خلال 7 أيام', users.activeWeek, 'play'],
    ['محظورون', users.banned, 'danger'],
    ['موقوفون', users.suspended, 'review'],
  ]
    .map(
      ([label, value, tone]) =>
        `<article class="stat tone-${tone}"><b>${num(value)}</b><span>${label}</span></article>`,
    )
    .join('');
  const bars = games
    .map((game) => {
      const width = Math.round(((Number(game.players) || 0) / maxPlayers) * 100);
      const tone = GAME_TONE[game.key] || 'info';
      return `<div class="bar">
        <p>${esc(game.name)}</p>
        <div class="track tone-${tone}"><i style="--w:${width}%"></i></div>
        <em>${num(game.players)} مستخدم · ${num(game.actions)} ${esc(game.actionLabel)}</em>
      </div>`;
    })
    .join('');
  overviewEl.innerHTML = `
    <h2 class="section-title">المستخدمون</h2>
    <div class="stats">${userCards}</div>
    <h2 class="section-title">المستخدمون في كل لعبة</h2>
    <div class="bars">${bars}</div>
    <p class="muted">آخر تحديث ${esc(fmtDate(data?.generatedAt))}. الشريط يوضح حجم المشاركة مقارنة بأكبر رقم في القائمة.</p>
  `;
}

const BADGE_CATEGORIES = [
  ['points', 'النقاط'],
  ['prediction_streak', 'سلسلة التوقعات'],
  ['prediction_accuracy', 'دقة التوقعات'],
  ['king_game', 'ملك اللعبة'],
  ['king_results', 'ملك النتائج'],
  ['scorers_europe', 'هدافين أوروبا'],
  ['scorers_egypt', 'هدافين مصر'],
  ['coach', 'ملك المدربين'],
  ['posts', 'المنشورات'],
  ['reels', 'الريلز'],
  ['comments', 'التعليقات'],
  ['shares', 'المشاركات'],
  ['community_activity', 'المجتمع'],
  ['daily_streak', 'سلسلة يومية'],
];

async function renderBadges() {
  const [overview, defs, candidates] = await Promise.all([
    api('/badges/overview'),
    api('/badges/definitions'),
    api(`/badges/candidates?${new URLSearchParams({
      category: STATE.badgeCategory,
      period: STATE.badgePeriod,
    })}`),
  ]);
  STATE.badgeDefs = defs.data || [];
  STATE.candidates = candidates.data || [];
  for (const person of STATE.candidates) STATE.peopleById[person.userId] = person;
  const stats = overview.data || {};
  const cards = [
    ['سارية', stats.active, 'live'],
    ['منتهية', stats.expired, 'review'],
    ['مستخدمون', stats.recognizedUsers, 'info'],
    ['التعريفات', stats.definitions, 'reel'],
  ].map(([label, value, tone]) => `<article class="stat tone-${tone}"><b>${num(value)}</b><span>${label}</span></article>`).join('');
  const cats = BADGE_CATEGORIES.map(([key, label]) => `<button type="button" class="chip ${STATE.badgeCategory === key ? 'active' : ''}" data-badge-cat="${key}">${label}</button>`).join('');
  const periods = [['all', 'كل الوقت'], ['30d', '30 يوم'], ['7d', '7 أيام']]
    .map(([key, label]) => `<button type="button" class="chip ${STATE.badgePeriod === key ? 'active' : ''}" data-badge-period="${key}">${label}</button>`).join('');
  const rows = (candidates.data || []).map((person) => row(
    person.isVerified ? 'live' : 'info',
    person.displayName || person.username,
    `@${person.username} · ${person.metricLabel} ${num(person.metricValue)}${person.badge ? ` · ${person.badge.title}` : ''}`,
    `#${person.rank}`,
    'open-candidate',
    person.userId,
  )).join('');
  const recent = (stats.recent || []).map((item) => `<div class="event"><div><span class="tag tone-${item.active ? 'live' : 'review'}">${esc(item.badgeName)}</span> ${esc(item.displayName || item.username)} · ${esc(item.title)}</div>${item.active ? `<button type="button" class="btn btn-ghost" data-act="revoke-badge" data-id="${esc(item.id)}">سحب</button>` : ''}</div>`).join('');
  overviewEl.innerHTML = `
    <div class="stats">${cards}</div>
    <form id="badge-user-search" class="filters">
      <label class="search-label">منح لشخص محدد
        <input id="badge-search" name="q" placeholder="الاسم أو @username" value="${esc(STATE.badgeQuery)}" autocomplete="off" />
      </label>
      <button type="submit" class="btn btn-live">بحث</button>
    </form>
    <div id="badge-user-results"></div>
    <div class="filters">
      <div class="filter-group">${cats}</div>
      <div class="filter-group">${periods}</div>
    </div>
    <h2 class="section-title">أفضل 10 مرشحين</h2>
    <div class="list">${rows || '<div class="empty">لا يوجد مرشحون بهذه البيانات</div>'}</div>
    <h2 class="section-title">آخر المنح</h2>
    ${recent || '<div class="empty">لا توجد منح بعد</div>'}
  `;
  overviewEl.querySelector('#badge-user-search')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    STATE.badgeQuery = overviewEl.querySelector('#badge-search')?.value || '';
    await searchBadgePeople(STATE.badgeQuery);
  });
  if (STATE.badgeQuery.trim()) searchBadgePeople(STATE.badgeQuery);
}

function paintBadgePeople(people, query) {
  const host = document.getElementById('badge-user-results');
  if (!host) return;
  for (const person of people) STATE.peopleById[person.userId] = person;
  if (!query.trim()) {
    host.innerHTML = '';
    return;
  }
  const rows = people.map((person) => row(
    person.isVerified ? 'live' : 'info',
    person.displayName || person.username,
    `@${person.username}${person.badge ? ` · ${person.badge.title}` : ''}`,
    'منح',
    'open-candidate',
    person.userId,
  )).join('');
  host.innerHTML = `
    <h2 class="section-title">نتائج البحث</h2>
    <div class="list">${rows || '<div class="empty">لا يوجد مستخدم بهذا الاسم أو اليوزر</div>'}</div>
  `;
}

async function searchBadgePeople(query) {
  const host = document.getElementById('badge-user-results');
  if (query.trim().replace(/^@+/, '').length < 2) {
    if (host) host.innerHTML = '<p class="muted">اكتب حرفين على الأقل من الاسم أو اليوزر.</p>';
    return;
  }
  if (host) host.innerHTML = '<p class="muted">جاري البحث…</p>';
  try {
    const json = await api(`/badges/users?q=${encodeURIComponent(query.trim())}`);
    paintBadgePeople(json.data || [], query);
  } catch (err) {
    if (host) host.innerHTML = `<p class="error">${esc(err.message || 'تعذر البحث')}</p>`;
  }
}

function openCandidate(userId) {
  const person = STATE.peopleById[userId] || STATE.candidates.find((row) => row.userId === userId);
  if (!person) return;
  const options = STATE.badgeDefs.map((badge) => `<option value="${esc(badge.key)}">${esc(badge.nameAr)}</option>`).join('');
  openDrawer(`
    <button type="button" class="btn btn-ghost" data-act="close-drawer">رجوع</button>
    <h2>${esc(person.displayName || person.username)}</h2>
    <p class="muted">@${esc(person.username)} · ${esc(person.metricLabel)} ${num(person.metricValue)}</p>
    <p class="muted">${person.isVerified ? 'موثّق' : 'غير موثّق'} · ${person.isDeveloper ? 'مطوّر' : 'مستخدم'}</p>
    <form id="award-form" class="badge-form">
      <label>الشارة<select name="badgeKey" required>${options}</select></label>
      <label>اللقب<input name="customTitle" maxlength="80" required placeholder="ملك التوقعات" /></label>
      <label>وصف<textarea name="description" maxlength="500" rows="3"></textarea></label>
      <label>المدة
        <select name="duration">
          <option value="7">7 أيام</option>
          <option value="30">30 يوم</option>
          <option value="permanent" selected>دائمة</option>
        </select>
      </label>
      <button type="submit" class="btn btn-live">مراجعة ومنح</button>
    </form>
  `);
  drawerPanel.querySelector('#award-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const badge = STATE.badgeDefs.find((item) => item.key === data.get('badgeKey'));
    const title = String(data.get('customTitle') || '').trim();
    const duration = String(data.get('duration') || 'permanent');
    const days = duration === 'permanent' ? null : Number(duration);
    const expiry = days ? new Date(Date.now() + days * 86400000).toLocaleDateString('ar-EG') : 'بدون انتهاء';
    const ok = window.confirm(`منح ${person.username}\n${badge?.nameAr || ''}\n${title}\n${duration === 'permanent' ? 'دائمة' : duration + ' يوم'} · ${expiry}`);
    if (!ok) return;
    try {
      await api('/badges/awards', {
        method: 'POST',
        body: JSON.stringify({
          userId: person.userId,
          badgeKey: data.get('badgeKey'),
          customTitle: title,
          description: data.get('description'),
          duration,
        }),
      });
      closeDrawer();
      await load();
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر منح الشارة';
    }
  });
}

function badges(item) {
  const bits = [];
  if (item.status === 'HIDDEN') bits.push('<span class="tag tone-review">مخفي</span>');
  if (item.aiFlagged) bits.push('<span class="tag tone-reel">مشكوك AI</span>');
  if (item.reportsCount > 0) bits.push(`<span class="tag tone-danger">بلاغات ${item.reportsCount}</span>`);
  if (item.pendingReports > 0) bits.push(`<span class="tag tone-review">قيد المراجعة ${item.pendingReports}</span>`);
  return bits.join(' ');
}

function renderPosts(rows) {
  STATE.postsById = {};
  if (!rows.length) {
    cardsEl.innerHTML = '<div class="empty">لا توجد منشورات في هذا الفلتر</div>';
    return;
  }
  cardsEl.innerHTML = rows
    .map((post) => {
      STATE.postsById[post.id] = post;
      const name = post.user?.displayName || post.user?.username || 'مستخدم';
      return row('community', name, clip(post.content, 90) || 'بدون نص', fmtDate(post.createdAt), 'open-post', post.id);
    })
    .join('');
}

function renderComments(rows) {
  STATE.postsById = {};
  if (!rows.length) {
    cardsEl.innerHTML = '<div class="empty">لا توجد تعليقات في هذا الفلتر</div>';
    return;
  }
  cardsEl.innerHTML = rows
    .map((comment) => {
      STATE.postsById[comment.id] = comment;
      const name = comment.user?.displayName || comment.user?.username || 'مستخدم';
      return row('info', name, clip(comment.content, 90), 'تعليق', 'open-comment', comment.id);
    })
    .join('');
}

function renderReels(rows) {
  STATE.mediaById = {};
  if (!rows.length) {
    cardsEl.innerHTML = '<div class="empty">لا توجد ريلز في هذا الفلتر</div>';
    return;
  }
  cardsEl.innerHTML = rows
    .map((reel) => {
      STATE.mediaById[reel.id] = {
        playbackUrl: reel.playbackUrl,
        thumbnailUrl: reel.thumbnailUrl,
        caption: reel.caption || '',
      };
      STATE.postsById[reel.id] = reel;
      const name = reel.user?.displayName || reel.user?.username || 'مستخدم';
      return row('reel', name, clip(reel.caption, 80) || 'بدون وصف', `${num(reel.views)} مشاهدة`, 'open-reel', reel.id);
    })
    .join('');
}

function renderReelComments(rows) {
  STATE.mediaById = {};
  STATE.postsById = {};
  if (!rows.length) {
    cardsEl.innerHTML = '<div class="empty">لا توجد تعليقات ريلز في هذا الفلتر</div>';
    return;
  }
  cardsEl.innerHTML = rows
    .map((comment) => {
      STATE.postsById[comment.id] = comment;
      if (comment.reel?.id) {
        STATE.mediaById[comment.reel.id] = {
          playbackUrl: comment.reel.playbackUrl,
          thumbnailUrl: comment.reel.thumbnailUrl,
          caption: comment.reel.caption || '',
        };
      }
      const name = comment.user?.displayName || comment.user?.username || 'مستخدم';
      return row('reel', name, clip(comment.content, 90), 'تعليق ريل', 'open-reel-comment', comment.id);
    })
    .join('');
}

function openPost(id) {
  const post = STATE.postsById[id];
  if (!post) return;
  const image = post.imageUrl
    ? `<button type="button" class="btn btn-ghost" data-act="preview" data-id="${esc(post.id)}">عرض الصورة</button>`
    : '';
  openDrawer(`
    <button type="button" class="btn btn-ghost" data-act="close-drawer">رجوع للقائمة</button>
    <h2>${esc(post.user?.displayName || post.user?.username || 'مستخدم')}</h2>
    <div>${badges(post)}</div>
    <div class="rules">${esc(post.content || '—')}</div>
    <p class="muted">${fmtDate(post.createdAt)} · ${num(post.likesCount)} إعجاب · ${num(post.commentsCount)} تعليق</p>
    <div class="drawer-actions">${image}<button type="button" class="btn btn-danger" data-act="delete-post" data-id="${esc(post.id)}">حذف</button></div>
  `);
}

function openComment(id, kind) {
  const comment = STATE.postsById[id];
  if (!comment) return;
  const parent = comment.post?.content || comment.parentContent || comment.reel?.caption || '';
  const watch = comment.reel?.id
    ? `<button type="button" class="btn btn-ghost" data-act="play" data-id="${esc(comment.reel.id)}">عرض الريل</button>`
    : '';
  const act = kind === 'reel' ? 'delete-reel-comment' : 'delete-comment';
  openDrawer(`
    <button type="button" class="btn btn-ghost" data-act="close-drawer">رجوع للقائمة</button>
    <h2>${esc(comment.user?.displayName || comment.user?.username || 'مستخدم')}</h2>
    <div>${badges(comment)}</div>
    <div class="rules">${esc(comment.content || '—')}</div>
    ${parent ? `<p class="muted">على: ${esc(clip(parent, 180))}</p>` : ''}
    <div class="drawer-actions">${watch}<button type="button" class="btn btn-danger" data-act="${act}" data-id="${esc(comment.id)}">حذف</button></div>
  `);
}

function openReel(id) {
  const reel = STATE.postsById[id];
  if (!reel) return;
  openDrawer(`
    <button type="button" class="btn btn-ghost" data-act="close-drawer">رجوع للقائمة</button>
    <h2>${esc(reel.user?.displayName || reel.user?.username || 'مستخدم')}</h2>
    <div>${badges(reel)} ${reel.status === 'PROCESSING' ? '<span class="tag tone-review">جاري المعالجة</span>' : ''}</div>
    <div class="rules">${esc(reel.caption || 'بدون وصف')}</div>
    <p class="muted">${num(reel.views)} مشاهدة · ${num(reel.likesCount)} إعجاب · ${num(reel.commentsCount)} تعليق</p>
    <div class="drawer-actions">
      <button type="button" class="btn btn-ghost" data-act="play" data-id="${esc(reel.id)}">عرض الفيديو</button>
      <button type="button" class="btn btn-danger" data-act="delete-reel" data-id="${esc(reel.id)}">حذف</button>
    </div>
  `);
}

function stopVideo() {
  if (STATE.hls) {
    STATE.hls.destroy();
    STATE.hls = null;
  }
  reelVideo.pause();
  reelVideo.removeAttribute('src');
  reelVideo.load();
}

async function openVideo(id) {
  const media = STATE.mediaById[id];
  if (!media) return;
  stopVideo();
  STATE.previewReelId = id;
  videoCaption.textContent = media.caption || '';
  videoFallback.hidden = Boolean(media.playbackUrl);
  reelVideo.poster = media.thumbnailUrl || '';
  if (media.playbackUrl) {
    const url = media.playbackUrl;
    const isHls = /\.m3u8(\?|$)/i.test(url);
    if (isHls && reelVideo.canPlayType('application/vnd.apple.mpegurl')) {
      reelVideo.src = url;
    } else if (isHls) {
      const { default: HlsLib } = await import('hls.js');
      if (HlsLib.isSupported()) {
        const hls = new HlsLib({ enableWorker: false });
        hls.loadSource(url);
        hls.attachMedia(reelVideo);
        STATE.hls = hls;
      } else {
        reelVideo.src = url;
      }
    } else {
      reelVideo.src = url;
    }
  }
  videoModal.hidden = false;
}

function openImage(postId) {
  const post = STATE.postsById[postId];
  if (!post?.imageUrl) return;
  STATE.previewPostId = postId;
  imagePreview.src = post.imageUrl;
  imageCaption.textContent = post.user?.displayName || post.user?.username || '';
  imageDeleteBtn.hidden = false;
  imageModal.hidden = false;
}

function openDelete(id, kind) {
  STATE.deleteId = id;
  STATE.deleteKind = kind;
  deleteReason.value = '';
  const copy = DELETE_COPY[kind] || DELETE_COPY.post;
  deleteTitle.textContent = copy[0];
  deleteHint.textContent = copy[1];
  deleteModal.hidden = false;
}

async function renderSeedXp() {
  const json = await api('/xp/seed-target');
  const user = json.data;
  if (!user) {
    overviewEl.innerHTML = `<p class="muted">حساب البذرة مش موجود.</p>`;
    return;
  }
  const sw = user.shareWin || { friends: 0, shares: 0, score: 0, weekKey: '—' };
  const avatar = user.avatar
    ? `<img src="${esc(user.avatar)}" alt="" style="width:56px;height:56px;border-radius:16px;object-fit:cover" />`
    : `<div style="width:56px;height:56px;border-radius:16px;background:rgba(110,168,255,.15);display:grid;place-items:center;font-weight:800">${esc((user.displayName || user.username || '?').charAt(0).toUpperCase())}</div>`;

  overviewEl.innerHTML = `
    <div style="max-width:640px;display:grid;gap:18px">
      <div style="display:flex;gap:14px;align-items:center">
        ${avatar}
        <div style="min-width:0;flex:1">
          <h2 style="margin:0;font-size:20px">${esc(user.displayName || user.username)}</h2>
          <p class="muted" style="margin:4px 0 0">@${esc(user.username)}</p>
          <p class="muted" style="margin:6px 0 0;font-size:13px">تعديل XP والأصدقاء للحساب ده بس · الدورة ${esc(sw.weekKey)}</p>
        </div>
        <button type="button" class="btn btn-ghost" id="seed-xp-refresh">تحديث</button>
      </div>

      <section style="display:grid;gap:12px;padding:16px;border:1px solid rgba(255,255,255,.08);border-radius:18px;background:#0a0a0a">
        <h3 style="margin:0;font-size:15px">نقاط البروفايل (XP)</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div style="padding:14px;text-align:center;border:1px solid rgba(255,255,255,.06);border-radius:14px">
            <div style="font-size:26px;font-weight:800" id="seed-xp-value">${num(user.xp)}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">XP</div>
          </div>
          <div style="padding:14px;text-align:center;border:1px solid rgba(255,255,255,.06);border-radius:14px">
            <div style="font-size:26px;font-weight:800" id="seed-xp-level">${num(user.level)}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">المستوى</div>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px" id="seed-xp-chips">
          ${SEED_XP_QUICK.map((d) => {
            const neg = d < 0;
            return `<button type="button" class="btn ${neg ? 'btn-danger' : 'btn-live'}" data-delta="${d}">${neg ? d : `+${d}`}</button>`;
          }).join('')}
        </div>
        <form id="seed-xp-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="seed-xp-custom" type="number" step="1" placeholder="مبلغ XP مخصص ±" style="flex:1;min-width:160px" />
          <button type="submit" class="btn btn-review">تطبيق XP</button>
        </form>
        <p class="muted" id="seed-xp-status" style="margin:0;font-size:13px"></p>
      </section>

      <section style="display:grid;gap:12px;padding:16px;border:1px solid rgba(255,255,255,.08);border-radius:18px;background:#0a0a0a">
        <h3 style="margin:0;font-size:15px">أصدقاء شارك واربح</h3>
        <p class="muted" style="margin:0;font-size:13px">كل صديق = +3 في الترتيب و +1 XP على البروفايل</p>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div style="padding:14px;text-align:center;border:1px solid rgba(255,255,255,.06);border-radius:14px">
            <div style="font-size:26px;font-weight:800" id="seed-friends-value">${num(sw.friends)}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">أصدقاء</div>
          </div>
          <div style="padding:14px;text-align:center;border:1px solid rgba(255,255,255,.06);border-radius:14px">
            <div style="font-size:26px;font-weight:800" id="seed-score-value">${num(sw.score)}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">سكور الدورة</div>
          </div>
          <div style="padding:14px;text-align:center;border:1px solid rgba(255,255,255,.06);border-radius:14px">
            <div style="font-size:26px;font-weight:800" id="seed-shares-value">${num(sw.shares)}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">شير</div>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px" id="seed-friends-chips">
          ${SEED_FRIENDS_QUICK.map((d) => {
            const neg = d < 0;
            return `<button type="button" class="btn ${neg ? 'btn-danger' : 'btn-live'}" data-friends-delta="${d}">${neg ? d : `+${d}`}</button>`;
          }).join('')}
        </div>
        <form id="seed-friends-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="seed-friends-custom" type="number" step="1" placeholder="أصدقاء ±" style="flex:1;min-width:160px" />
          <button type="submit" class="btn btn-review">تطبيق أصدقاء</button>
        </form>
        <p class="muted" id="seed-friends-status" style="margin:0;font-size:13px"></p>
      </section>
    </div>`;

  const statusEl = document.getElementById('seed-xp-status');
  const friendsStatusEl = document.getElementById('seed-friends-status');
  const xpEl = document.getElementById('seed-xp-value');
  const levelEl = document.getElementById('seed-xp-level');
  const friendsEl = document.getElementById('seed-friends-value');
  const scoreEl = document.getElementById('seed-score-value');
  const sharesEl = document.getElementById('seed-shares-value');

  async function applyXpDelta(delta) {
    if (!delta || !Number.isInteger(delta)) return;
    deskError.hidden = true;
    statusEl.textContent = 'جاري التعديل…';
    try {
      const result = await api('/xp/adjust', {
        method: 'POST',
        body: JSON.stringify({ delta }),
      });
      const data = result.data;
      xpEl.textContent = num(data.xp);
      levelEl.textContent = num(data.level);
      const sign = data.awarded >= 0 ? '+' : '';
      statusEl.textContent = `تم: ${sign}${data.awarded} → ${data.xp} XP · مستوى ${data.level}`;
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر تعديل النقاط';
      statusEl.textContent = '';
    }
  }

  async function applyFriendsDelta(delta) {
    if (!delta || !Number.isInteger(delta)) return;
    deskError.hidden = true;
    friendsStatusEl.textContent = 'جاري تعديل الأصدقاء…';
    try {
      const result = await api('/xp/friends/adjust', {
        method: 'POST',
        body: JSON.stringify({ delta }),
      });
      const data = result.data;
      friendsEl.textContent = num(data.friends);
      scoreEl.textContent = num(data.score);
      sharesEl.textContent = num(data.shares);
      xpEl.textContent = num(data.xp);
      levelEl.textContent = num(data.level);
      const fSign = data.friendsDelta >= 0 ? '+' : '';
      const xSign = data.xpDelta >= 0 ? '+' : '';
      friendsStatusEl.textContent = `أصدقاء ${fSign}${data.friendsDelta} → ${data.friends} · سكور ${data.score} · XP ${xSign}${data.xpDelta} → ${data.xp}`;
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر تعديل الأصدقاء';
      friendsStatusEl.textContent = '';
    }
  }

  document.getElementById('seed-xp-refresh').addEventListener('click', () => {
    void renderSeedXp();
  });
  document.getElementById('seed-xp-chips').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-delta]');
    if (!btn) return;
    void applyXpDelta(Number(btn.dataset.delta));
  });
  document.getElementById('seed-xp-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const parsed = Number.parseInt(document.getElementById('seed-xp-custom').value.trim(), 10);
    if (!Number.isFinite(parsed) || parsed === 0) {
      statusEl.textContent = 'اكتب رقم صحيح غير صفر';
      return;
    }
    document.getElementById('seed-xp-custom').value = '';
    void applyXpDelta(parsed);
  });
  document.getElementById('seed-friends-chips').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-friends-delta]');
    if (!btn) return;
    void applyFriendsDelta(Number(btn.dataset.friendsDelta));
  });
  document.getElementById('seed-friends-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const parsed = Number.parseInt(document.getElementById('seed-friends-custom').value.trim(), 10);
    if (!Number.isFinite(parsed) || parsed === 0) {
      friendsStatusEl.textContent = 'اكتب رقم صحيح غير صفر';
      return;
    }
    document.getElementById('seed-friends-custom').value = '';
    void applyFriendsDelta(parsed);
  });
}

async function renderAppUpdate() {
  let notice = null;
  try {
    notice = (await api('/app-update')).data;
  } catch {
    notice = null;
  }
  const status = notice
    ? `آخر إرسال: ${fmtDate(notice.sentAt)} — وصل لـ ${num(notice.devices)} جهاز`
    : 'مفيش تنبيه ظاهر دلوقتي';
  overviewEl.innerHTML = `
    <form id="app-update-form" style="max-width:560px;display:grid;gap:12px">
      <h2 style="margin:0">إرسال تحديث لكل المستخدمين</h2>
      <p class="muted">هيظهر بوب أب في أي صفحة: «لاحقاً» أو «تحديث». التحديث يفتح متجر الآيفون أو جوجل بلاي، وكمان يتبعت إشعار.</p>
      <label style="display:grid;gap:6px;font-weight:700">
        نص الرسالة
        <textarea id="app-update-message" rows="4" maxlength="280" placeholder="تحديث متاح — نزّل آخر نسخة" style="width:100%;border-radius:16px;padding:12px;border:1px solid rgba(255,255,255,.12);background:#0b0b10;color:inherit">${esc(notice?.message || 'تحديث متاح')}</textarea>
      </label>
      <p class="muted">${esc(status)}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="submit" class="btn btn-live" id="app-update-send">إرسال للجميع</button>
        <button type="button" class="btn btn-ghost" id="app-update-clear">إيقاف البوب أب</button>
      </div>
    </form>`;
  document.getElementById('app-update-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.getElementById('app-update-send');
    const message = document.getElementById('app-update-message').value.trim();
    button.disabled = true;
    deskError.hidden = true;
    try {
      await api('/app-update', { method: 'POST', body: JSON.stringify({ message }) });
      await renderAppUpdate();
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر الإرسال';
      button.disabled = false;
    }
  });
  document.getElementById('app-update-clear').addEventListener('click', async () => {
    try {
      await api('/app-update/clear', { method: 'POST', body: '{}' });
      await renderAppUpdate();
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر الإيقاف';
    }
  });
}

function renderChannelsRows() {
  const listEl = document.getElementById('channels-list');
  const summaryEl = document.getElementById('channels-summary');
  if (!listEl) return;

  const q = STATE.channelQuery.trim().toLowerCase();
  const total = STATE.channels.length;
  const linkedCount = STATE.channels.filter((c) => Boolean(c.url)).length;
  if (summaryEl) {
    summaryEl.textContent = `إجمالي القنوات: ${num(total)} · مفعّلة برابط: ${num(linkedCount)} · بدون رابط: ${num(total - linkedCount)}`;
  }

  const filtered = STATE.channels.filter((ch) => {
    if (STATE.channelFilter === 'linked' && !ch.url) return false;
    if (STATE.channelFilter === 'empty' && ch.url) return false;
    if (q && !ch.name.toLowerCase().includes(q) && !(ch.url || '').toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });

  if (!filtered.length) {
    listEl.innerHTML = '<p class="muted">لا توجد قنوات مطابقة للبحث.</p>';
    return;
  }

  listEl.innerHTML = filtered
    .map((ch) => {
      const hasLink = Boolean(ch.url);
      return `
        <div class="channel-row ${hasLink ? 'has-link' : ''}" data-channel-id="${esc(ch.id)}">
          <div class="channel-meta">
            <div class="channel-name">${esc(ch.name)}</div>
            <span class="channel-badge ${hasLink ? 'active' : 'empty'}">${hasLink ? 'مفعّل' : 'بدون رابط'}</span>
          </div>
          <input
            type="url"
            dir="ltr"
            class="channels-input channel-url-input"
            data-url-input="${esc(ch.id)}"
            value="${esc(ch.url || '')}"
            placeholder="https://example.com/stream"
          />
          <div class="channel-actions">
            <button type="button" class="btn btn-live" data-save-channel="${esc(ch.id)}">حفظ</button>
            ${
              hasLink
                ? `<a class="btn btn-ghost" href="/go/channel?id=${encodeURIComponent(ch.id)}" target="_blank" rel="noopener noreferrer">تجربة</a>`
                : ''
            }
            <button type="button" class="btn btn-danger" data-delete-channel="${esc(ch.id)}">حذف</button>
            <span class="channel-saved-msg" data-saved-msg="${esc(ch.id)}" hidden>تم الحفظ ✓</span>
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('[data-save-channel]').forEach((btn) => {
    btn.addEventListener('click', () => saveChannelRow(btn.dataset.saveChannel));
  });
  listEl.querySelectorAll('[data-url-input]').forEach((input) => {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveChannelRow(input.dataset.urlInput);
      }
    });
  });
  listEl.querySelectorAll('[data-delete-channel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteChannel;
      const ch = STATE.channels.find((c) => c.id === id);
      if (!ch) return;
      if (!window.confirm(`حذف قناة "${ch.name}"؟`)) return;
      btn.disabled = true;
      deskError.hidden = true;
      try {
        await api(`/broadcast-channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
        STATE.channels = STATE.channels.filter((c) => c.id !== id);
        renderChannelsRows();
      } catch (err) {
        deskError.hidden = false;
        deskError.textContent = err.message || 'تعذر حذف القناة';
        btn.disabled = false;
      }
    });
  });
}

async function saveChannelRow(id) {
  const input = document.querySelector(`[data-url-input="${CSS.escape(id)}"]`);
  const btn = document.querySelector(`[data-save-channel="${CSS.escape(id)}"]`);
  if (!input || !btn) return;
  const url = input.value.trim();
  btn.disabled = true;
  deskError.hidden = true;
  try {
    const res = await api(`/broadcast-channels/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ url }),
    });
    const updated = res.data;
    STATE.channels = STATE.channels.map((c) => (c.id === id ? updated : c));
    renderChannelsRows();
    const msg = document.querySelector(`[data-saved-msg="${CSS.escape(id)}"]`);
    if (msg) {
      msg.hidden = false;
      setTimeout(() => {
        if (msg) msg.hidden = true;
      }, 2200);
    }
  } catch (err) {
    deskError.hidden = false;
    deskError.textContent = err.message || 'تعذر حفظ الرابط';
    btn.disabled = false;
  }
}

async function renderChannels() {
  const [channelsRes, bannerRes] = await Promise.all([
    api('/broadcast-channels'),
    api('/broadcast-channels/banner').catch(() => ({ data: null })),
  ]);
  STATE.channels = Array.isArray(channelsRes.data) ? channelsRes.data : [];
  const banner = bannerRes?.data || {
    enabled: false,
    mode: 'code',
    htmlCode: '',
    imageUrl: '',
    clickUrl: '',
  };
  let bannerMode = banner.mode === 'image' ? 'image' : 'code';

  overviewEl.innerHTML = `
    <div class="channels-shell">
      <div class="channels-card">
        <div class="channels-toolbar">
          <div>
            <h2 style="margin:0 0 4px">إعلان البانر في صفحة الانتظار</h2>
            <p class="muted" style="margin:0">
              يظهر تحت عداد التحويل (5 → 1) في صفحة <code>/go/channel</code>. تقدر تحط كود إعلان (AdSense / Adsterra / Monetag) أو صورة بانر + رابط وتغيره في أي وقت.
            </p>
          </div>
          <span id="banner-status-badge" class="channel-badge ${banner.enabled ? 'active' : 'empty'}">${banner.enabled ? 'مفعّل' : 'موقوف'}</span>
        </div>

        <form id="banner-config-form" class="banner-form">
          <div class="channels-toolbar">
            <label class="banner-toggle">
              <input id="banner-enabled" type="checkbox" ${banner.enabled ? 'checked' : ''} />
              <span>تفعيل إعلان البانر في صفحة الانتظار</span>
            </label>
            <div class="filter-group">
              <button type="button" data-banner-mode="code" class="chip ${bannerMode === 'code' ? 'active' : ''}">كود إعلان (HTML / Script)</button>
              <button type="button" data-banner-mode="image" class="chip ${bannerMode === 'image' ? 'active' : ''}">صورة بانر + رابط</button>
            </div>
          </div>

          <div id="banner-code-panel" ${bannerMode === 'code' ? '' : 'hidden'}>
            <textarea
              id="banner-html-code"
              dir="ltr"
              class="channels-input banner-textarea"
              placeholder="<script ...></script> أو كود إعلان البانر (AdSense / Adsterra / Monetag)"
            >${esc(banner.htmlCode || '')}</textarea>
          </div>

          <div id="banner-image-panel" class="banner-image-fields" ${bannerMode === 'image' ? '' : 'hidden'}>
            <input
              id="banner-image-url"
              type="url"
              dir="ltr"
              class="channels-input"
              value="${esc(banner.imageUrl || '')}"
              placeholder="رابط صورة البانر (https://...)"
            />
            <input
              id="banner-click-url"
              type="url"
              dir="ltr"
              class="channels-input"
              value="${esc(banner.clickUrl || '')}"
              placeholder="رابط التوجيه عند الضغط على البانر (اختياري — https://...)"
            />
            <div id="banner-preview-box" class="banner-preview-box" ${banner.imageUrl ? '' : 'hidden'}>
              <img id="banner-preview-img" src="${esc(banner.imageUrl || '')}" alt="معاينة البانر" />
            </div>
          </div>

          <div class="channel-actions">
            <button type="submit" id="banner-save-btn" class="btn btn-live">حفظ إعدادات البانر</button>
            <span id="banner-saved-msg" class="channel-saved-msg" hidden>تم الحفظ ✓</span>
          </div>
        </form>
      </div>

      <div class="channels-card">
        <div>
          <h2 style="margin:0 0 6px">إدارة روابط القنوات الناقلة</h2>
          <p class="muted" style="margin:0">
            أي قناة تضيف لها رابط هتبقى قابلة للنقر في صفحة تفاصيل المباراة، وهتفتح المتصفح بعداد تحويل من 5 لـ 1 ثم تنقل المستخدم للرابط. القنوات بدون رابط تبقى غير قابلة للنقر.
          </p>
        </div>
        <form id="channel-add-form" class="channels-add-form">
          <input id="new-channel-name" type="text" maxlength="120" required class="channels-input" placeholder="اسم القناة (مثال: beIN SPORTS 1)" />
          <input id="new-channel-url" type="url" dir="ltr" class="channels-input" placeholder="الرابط (اختياري — تقدر تسيبه فاضي وتملاه بعدين)" />
          <button type="submit" id="new-channel-btn" class="btn btn-live">إضافة قناة</button>
        </form>
      </div>

      <div class="channels-card">
        <div class="channels-toolbar">
          <div id="channels-summary" class="muted" style="font-size:13px;font-weight:700"></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input id="channels-search" type="search" class="channels-input" style="min-width:200px" placeholder="ابحث عن قناة..." value="${esc(STATE.channelQuery)}" />
            <div class="filter-group">
              <button type="button" data-ch-filter="all" class="chip ${STATE.channelFilter === 'all' ? 'active' : ''}">الكل</button>
              <button type="button" data-ch-filter="linked" class="chip ${STATE.channelFilter === 'linked' ? 'active' : ''}">بها رابط</button>
              <button type="button" data-ch-filter="empty" class="chip ${STATE.channelFilter === 'empty' ? 'active' : ''}">بدون رابط</button>
            </div>
          </div>
        </div>
        <div id="channels-list" class="channels-list"></div>
      </div>
    </div>`;

  const codePanel = document.getElementById('banner-code-panel');
  const imagePanel = document.getElementById('banner-image-panel');
  const imageUrlInput = document.getElementById('banner-image-url');
  const previewBox = document.getElementById('banner-preview-box');
  const previewImg = document.getElementById('banner-preview-img');
  const statusBadge = document.getElementById('banner-status-badge');

  overviewEl.querySelectorAll('[data-banner-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bannerMode = btn.dataset.bannerMode === 'image' ? 'image' : 'code';
      overviewEl.querySelectorAll('[data-banner-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.bannerMode === bannerMode);
      });
      codePanel.hidden = bannerMode !== 'code';
      imagePanel.hidden = bannerMode !== 'image';
    });
  });

  imageUrlInput.addEventListener('input', () => {
    const val = imageUrlInput.value.trim();
    if (/^https?:\/\//i.test(val)) {
      previewImg.src = val;
      previewBox.hidden = false;
    } else {
      previewBox.hidden = true;
    }
  });

  document.getElementById('banner-config-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveBtn = document.getElementById('banner-save-btn');
    const savedMsg = document.getElementById('banner-saved-msg');
    const enabled = document.getElementById('banner-enabled').checked;
    const htmlCode = document.getElementById('banner-html-code').value.trim();
    const imageUrl = imageUrlInput.value.trim();
    const clickUrl = document.getElementById('banner-click-url').value.trim();

    saveBtn.disabled = true;
    deskError.hidden = true;
    savedMsg.hidden = true;
    try {
      const saved = (
        await api('/broadcast-channels/banner', {
          method: 'PUT',
          body: JSON.stringify({ enabled, mode: bannerMode, htmlCode, imageUrl, clickUrl }),
        })
      ).data;
      statusBadge.className = `channel-badge ${saved.enabled ? 'active' : 'empty'}`;
      statusBadge.textContent = saved.enabled ? 'مفعّل' : 'موقوف';
      savedMsg.hidden = false;
      setTimeout(() => {
        savedMsg.hidden = true;
      }, 2500);
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر حفظ إعدادات البانر';
    } finally {
      saveBtn.disabled = false;
    }
  });

  document.getElementById('channel-add-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const nameEl = document.getElementById('new-channel-name');
    const urlEl = document.getElementById('new-channel-url');
    const btn = document.getElementById('new-channel-btn');
    const name = nameEl.value.trim();
    const url = urlEl.value.trim();
    if (!name) return;
    btn.disabled = true;
    deskError.hidden = true;
    try {
      const saved = (
        await api('/broadcast-channels', {
          method: 'POST',
          body: JSON.stringify({ name, url }),
        })
      ).data;
      const exists = STATE.channels.some((c) => c.id === saved.id);
      STATE.channels = exists
        ? STATE.channels.map((c) => (c.id === saved.id ? saved : c))
        : [...STATE.channels, saved].sort((a, b) => a.name.localeCompare(b.name));
      nameEl.value = '';
      urlEl.value = '';
      renderChannelsRows();
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر إضافة القناة';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('channels-search').addEventListener('input', (event) => {
    STATE.channelQuery = event.target.value;
    renderChannelsRows();
  });

  overviewEl.querySelectorAll('[data-ch-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.channelFilter = btn.dataset.chFilter;
      overviewEl.querySelectorAll('[data-ch-filter]').forEach((b) => {
        b.classList.toggle('active', b.dataset.chFilter === STATE.channelFilter);
      });
      renderChannelsRows();
    });
  });

  renderChannelsRows();
}

async function load() {
  if (STATE.inflight) return STATE.inflight;
  deskError.hidden = true;
  if (STATE.loadedTab !== STATE.tab) closeDrawer();
  STATE.loadedTab = STATE.tab;
  STATE.inflight = (async () => {
    const content = ['posts', 'comments', 'reels', 'reel-comments'].includes(STATE.tab);
    const overview = STATE.tab === 'overview' || STATE.tab === 'badges';
    postFiltersEl.hidden = !content;
    if (content) syncFilters();
    try {
      if (STATE.tab === 'badges') {
        cardsEl.hidden = true;
        overviewEl.hidden = false;
        await renderBadges();
        return;
      }
      if (STATE.tab === 'seed-xp') {
        cardsEl.hidden = true;
        overviewEl.hidden = false;
        await renderSeedXp();
        return;
      }
      if (STATE.tab === 'channels') {
        cardsEl.hidden = true;
        overviewEl.hidden = false;
        await renderChannels();
        return;
      }
      if (STATE.tab === 'app-update') {
        cardsEl.hidden = true;
        overviewEl.hidden = false;
        await renderAppUpdate();
        return;
      }
      if (overview) {
        cardsEl.hidden = true;
        overviewEl.hidden = false;
        const json = await api('/overview');
        renderOverview(json.data || {});
        return;
      }
      overviewEl.hidden = true;
      cardsEl.hidden = false;
      if (content) {
        const qs = new URLSearchParams({ filter: STATE.postFilter, order: STATE.postOrder, limit: '100' });
        if (STATE.tab === 'reel-comments') renderReelComments((await api(`/reels/comments?${qs}`)).data || []);
        else if (STATE.tab === 'reels') renderReels((await api(`/reels?${qs}`)).data || []);
        else if (STATE.tab === 'comments') renderComments((await api(`/community/comments?${qs}`)).data || []);
        else renderPosts((await api(`/community/posts?${qs}`)).data || []);
        return;
      }
    } catch (err) {
      if (err.status === 401) {
        showLogin();
        return;
      }
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر التحميل';
    }
  })().finally(() => {
    STATE.inflight = null;
  });
  return STATE.inflight;
}

async function onAct(act, id, button) {
  if (act === 'close-drawer') {
    closeDrawer();
    return;
  }
  if (act === 'open-candidate') return openCandidate(id);
  if (act === 'revoke-badge') {
    if (!window.confirm('سحب هذه الشارة؟')) return;
    try {
      await api(`/badges/awards/${id}/revoke`, { method: 'POST', body: '{}' });
      await load();
    } catch (err) {
      deskError.hidden = false;
      deskError.textContent = err.message || 'تعذر السحب';
    }
    return;
  }
  if (act === 'open-post') return openPost(id);
  if (act === 'open-comment') return openComment(id, 'community');
  if (act === 'open-reel') return openReel(id);
  if (act === 'open-reel-comment') return openComment(id, 'reel');
  if (act === 'preview') return openImage(id);
  if (act === 'play') return openVideo(id);
  if (act === 'delete-post') return openDelete(id, 'post');
  if (act === 'delete-comment') return openDelete(id, 'comment');
  if (act === 'delete-reel') return openDelete(id, 'reel');
  if (act === 'delete-reel-comment') return openDelete(id, 'reel-comment');
}

document.getElementById('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const button = document.getElementById('login-btn');
  button.disabled = true;
  try {
    await api('/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('username').value,
        password: document.getElementById('password').value,
      }),
    });
    showDesk();
  } catch (err) {
    loginError.hidden = false;
    loginError.textContent =
      err.status === 503 ? 'اللوحة غير مُعدّة على السيرفر' : err.status === 429 ? 'محاولات كثيرة — انتظر قليلاً' : 'بيانات الدخول غير صحيحة';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('logout').addEventListener('click', async () => {
  try {
    await api('/logout', { method: 'POST' });
  } finally {
    closeDrawer();
    showLogin();
  }
});

document.getElementById('tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-tab]');
  if (!button) return;
  setTab(button.dataset.tab);
  load();
});

overviewEl.addEventListener('click', (event) => {
  const category = event.target.closest('[data-badge-cat]');
  const period = event.target.closest('[data-badge-period]');
  if (category) {
    STATE.badgeCategory = category.dataset.badgeCat;
    load();
    return;
  }
  if (period) {
    STATE.badgePeriod = period.dataset.badgePeriod;
    load();
    return;
  }
  const revoke = event.target.closest('[data-act="revoke-badge"]');
  if (revoke) {
    onAct('revoke-badge', revoke.dataset.id, revoke);
    return;
  }
  const candidate = event.target.closest('[data-act="open-candidate"]');
  if (candidate) {
    onAct('open-candidate', candidate.dataset.id, candidate);
    return;
  }
  const button = event.target.closest('[data-goto]');
  if (!button) return;
  setTab(button.dataset.goto);
  load();
});

postFiltersEl.addEventListener('click', (event) => {
  const order = event.target.closest('[data-order]');
  const filter = event.target.closest('[data-filter]');
  if (order) {
    STATE.postOrder = order.dataset.order;
    syncFilters();
    load();
  }
  if (filter) {
    STATE.postFilter = filter.dataset.filter;
    syncFilters();
    load();
  }
});

function bindActs(root) {
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-act]');
    if (!button || !root.contains(button)) return;
    onAct(button.dataset.act, button.dataset.id, button);
  });
}
bindActs(cardsEl);
bindActs(drawerEl);

document.getElementById('image-close').addEventListener('click', () => {
  imageModal.hidden = true;
  STATE.previewPostId = null;
  imagePreview.removeAttribute('src');
});

imageDeleteBtn.addEventListener('click', () => {
  if (STATE.previewPostId) openDelete(STATE.previewPostId, 'post');
});

document.getElementById('video-close').addEventListener('click', () => {
  videoModal.hidden = true;
  STATE.previewReelId = null;
  stopVideo();
});

document.getElementById('video-delete').addEventListener('click', () => {
  if (STATE.previewReelId) openDelete(STATE.previewReelId, 'reel');
});

document.getElementById('delete-cancel').addEventListener('click', () => {
  deleteModal.hidden = true;
  STATE.deleteId = null;
});

document.getElementById('delete-confirm').addEventListener('click', async () => {
  if (!STATE.deleteId) return;
  const button = document.getElementById('delete-confirm');
  const kind = DELETE_COPY[STATE.deleteKind] ? STATE.deleteKind : 'post';
  const paths = {
    post: `/community/posts/${STATE.deleteId}/delete`,
    comment: `/community/comments/${STATE.deleteId}/delete`,
    reel: `/reels/${STATE.deleteId}/delete`,
    'reel-comment': `/reels/comments/${STATE.deleteId}/delete`,
  };
  button.disabled = true;
  try {
    await api(paths[kind], { method: 'POST', body: JSON.stringify({ reason: deleteReason.value }) });
    deleteModal.hidden = true;
    imageModal.hidden = true;
    videoModal.hidden = true;
    stopVideo();
    closeDrawer();
    STATE.deleteId = null;
    STATE.previewPostId = null;
    STATE.previewReelId = null;
    await load();
  } catch (err) {
    deskError.hidden = false;
    deskError.textContent = err.message || 'فشل الحذف';
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeDrawer();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !deskEl.hidden) load();
});

api('/me').then(showDesk).catch(showLogin);
