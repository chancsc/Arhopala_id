let multiSp2 = new Set();

function buildMultiSp2(nodes) {
  const counts = new Map();
  for (const node of Object.values(nodes)) {
    if (!node || node.type !== 'result' || !node.name || !node.name.startsWith('Arhopala ')) continue;
    const w = node.name.split(' ');
    if (w.length < 3) continue;
    const sp2 = w[0] + ' ' + w[1];
    counts.set(sp2, (counts.get(sp2) || 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, v]) => v > 1).map(([k]) => k));
}

function sciDisplay(name) {
  if (!name || !name.startsWith('Arhopala ')) return name;
  const w = name.split(' ');
  if (w.length <= 2) return name;
  const sp2 = w[0] + ' ' + w[1];
  return multiSp2.has(sp2) ? name : sp2;
}

const state = {
  tree: null,
  species: null,       // Map<taxon_id (number), species object>
  speciesIndex: [],    // [{name, region, common_name, note, taxon_photos, inat_url, cp, tailed}] sorted A-Z
  idKeyData: null,     // { couplets, leads, species_paths } from id_key.json (C&P key)
  region: 'Malaysia',  // country selected on the species page
  regionQuestions: {}, // country → its own questions (not C&P), from data/region_questions.json
  currentNodeId: null,
  history: []          // [{ nodeId, choiceLabel }, ...]
};

const ESTIMATED_MAX_DEPTH = 8;

// ===== Init =====

async function init() {
  const loadingEl = document.getElementById('loading');
  const appEl = document.getElementById('app');

  try {
    const [treeRes, speciesRes] = await Promise.all([
      fetch('data/tree.json', { cache: 'no-cache' }),
      fetch('data/species.json', { cache: 'no-cache' })
    ]);

    if (!treeRes.ok || !speciesRes.ok) throw new Error('Failed to load data files');

    const [treeData, speciesData] = await Promise.all([
      treeRes.json(),
      speciesRes.json()
    ]);

    state.tree = treeData;
    multiSp2 = buildMultiSp2(treeData.nodes);
    state.species = new Map(speciesData.species.map(s => [s.id, s]));
    state.speciesIndex = buildSpeciesIndex(treeData, speciesData);
    state.currentNodeId = treeData.start;
    state.history = [];

    loadingEl.style.display = 'none';
    appEl.style.display = 'block';
    document.getElementById('app-topbar').style.display = '';
    render();
    initMenuListeners();
  } catch (err) {
    loadingEl.style.display = 'none';
    appEl.style.display = 'block';
    appEl.innerHTML = renderErrorCard('Could not load identification data. Please refresh the page.');
  }
}

// Build a flat sorted array of all result nodes enriched with species photo/url data
function buildSpeciesIndex(treeData, speciesData) {
  const seen = new Set();
  const index = [];

  for (const node of Object.values(treeData.nodes)) {
    if (node.type !== 'result') continue;
    const name = node.name || '';
    const region = (typeof ArRegion !== 'undefined') ? ArRegion.of(node) : (node.region || 'Malaysia');
    const key = region + '|' + name;
    if (!name || seen.has(key)) continue;
    seen.add(key);

    // Match species entry by first two words (genus + species). species.json
    // describes the Malaysian taxa, so other regions only borrow its iNat link
    // when the node has none of its own.
    const sp2 = name.split(' ').slice(0, 2).join(' ');
    let spData = null;
    for (const s of speciesData.species) {
      if (s.name.split(' ').slice(0, 2).join(' ') === sp2) { spData = s; break; }
    }
    const local = region === 'Malaysia';

    index.push({
      key,
      name,
      region,
      common_name: node.common_name || (local && spData && spData.common_name) || '',
      group: node.group || '',
      note: node.note || '',
      taxon_photos: (local && spData && spData.taxon_photos) || [],
      inat_url: node.inat_url || (spData && spData.inat_url)
        || `https://www.inaturalist.org/search?q=${encodeURIComponent(sp2)}`,
      resultFeatures: node.features || {},
      cp: Array.isArray(node.cp_path) ? { path: node.cp_path, end: node.cp_path_end || null } : null,
      tailed: typeof node.tailed === 'boolean' ? node.tailed : null,
      editAnswers: node.edit_answers || {}
    });
  }

  return index.sort((a, b) => a.name.localeCompare(b.name));
}

// ===== Main render =====

function render() {
  const appEl = document.getElementById('app');
  const node = state.tree.nodes[state.currentNodeId];

  if (!node) {
    appEl.innerHTML = renderErrorCard(`Unknown node: "${state.currentNodeId}". Please restart.`);
    return;
  }

  const breadcrumbHTML = buildBreadcrumb();
  const progressHTML = buildProgressBar();

  let bodyHTML;
  if (node.type === 'question') {
    bodyHTML = renderQuestion(node);
  } else if (node.type === 'result') {
    bodyHTML = renderResult(node);
  } else if (node.type === 'group') {
    bodyHTML = renderGroup(node);
  } else {
    bodyHTML = renderErrorCard(`Unknown node type: "${node.type}"`);
  }

  appEl.innerHTML = `
    ${breadcrumbHTML}
    ${progressHTML}
    ${bodyHTML}
  `;

  // Attach event listeners after render
  const backBtn = appEl.querySelector('.back-btn');
  if (backBtn) backBtn.addEventListener('click', handleBack);

  const restartBtn = appEl.querySelector('.btn-restart');
  if (restartBtn) restartBtn.addEventListener('click', restart);

  const termsBtn = appEl.querySelector('.question-terms-btn');
  if (termsBtn) {
    termsBtn.addEventListener('click', e => {
      e.stopPropagation();
      toggleChoiceTooltip(termsBtn);
    });
  }

  const choicesEl = appEl.querySelector('.choices');
  if (choicesEl) {
    choicesEl.addEventListener('click', e => {
      hideChoiceTooltip();
      const btn = e.target.closest('.choice-btn');
      if (btn) handleChoice(btn.dataset.label, btn.dataset.next);
    });
  }

  const speciesIdBtn = appEl.querySelector('.btn-species-id');
  if (speciesIdBtn) {
    speciesIdBtn.addEventListener('click', () => {
      handleChoice('Identify to species', speciesIdBtn.dataset.next);
    });
  }
}

// ===== Node renderers =====

function renderQuestion(node) {
  const hintHTML = node.hint
    ? `<p class="question-hint">${renderHint(node.hint)}</p>`
    : '';

  const guideLinkHTML = (node.guide_link && !node.question_link)
    ? `<a href="${escapeAttr(node.guide_link)}" class="question-guide-link" target="_blank" rel="noopener">&#128247; Visual guide →</a>`
    : '';

  const choicesHTML = node.choices
    .map(c => `<button class="choice-btn" data-label="${escapeAttr(c.label)}" data-next="${escapeAttr(c.next)}">${escapeHtml(c.label)}</button>`)
    .join('');

  const termsBtn = node.terms
    ? `<button class="question-terms-btn" data-terms="${escapeAttr(node.terms)}" aria-label="Explain terms">ⓘ Explain terms</button>`
    : '';

  return `
    <div class="card">
      ${buildBackButton()}
      <h2 class="question-text">${renderQuestionText(node.question, node.question_link)}</h2>
      ${termsBtn}
      ${hintHTML}
      ${guideLinkHTML}
      <div class="choices">${choicesHTML}</div>
    </div>
  `;
}

// Render a question's text, optionally turning a substring into a link to the
// visual guide. `link` is `{ text, href }` — `text` must appear verbatim in
// `question`; if it doesn't, falls back to plain escaped text.
function renderQuestionText(question, link) {
  if (!link || !link.text) return renderHint(question);
  const idx = question.indexOf(link.text);
  if (idx === -1) return renderHint(question);
  const before = question.slice(0, idx);
  const linked = question.slice(idx, idx + link.text.length);
  const after = question.slice(idx + link.text.length);
  return `${renderHint(before)}<a href="${escapeAttr(link.href)}" class="question-text-link" target="_blank" rel="noopener">${escapeHtml(linked)}</a>${renderHint(after)}`;
}

function renderResult(node) {
  const species = node.taxon_id ? state.species.get(node.taxon_id) : null;

  const commonName = (species && species.common_name) || node.common_name
    || (species && species.name) || node.name || 'Unknown Species';
  const sciName = sciDisplay((species && species.name) || node.name || '');
  const inatUrl = (species && species.inat_url)
    || (node.taxon_id ? `https://www.inaturalist.org/taxa/${node.taxon_id}` : null)
    || `https://www.inaturalist.org/search?q=${encodeURIComponent(sciName || 'Arhopala')}`;

  const noteHTML = node.note
    ? `<div class="id-note">${renderHint(node.note)}</div>`
    : '';

  const galleryHTML = buildPhotoGallery(species);

  return `
    <div class="card card--result">
      ${buildBackButton()}
      <span class="result-badge">Identification</span>
      <h2 class="species-common">${escapeHtml(commonName)}</h2>
      ${sciName ? `<p class="species-name">${escapeHtml(sciName)}</p>` : ''}
      ${noteHTML}
      ${galleryHTML}
      <div class="action-row">
        <a class="btn-inat" href="${escapeAttr(inatUrl)}" target="_blank" rel="noopener noreferrer">
          ${iconExternal()} View on iNaturalist
        </a>
        <button class="btn-restart">
          ${iconRestart()} Start Over
        </button>
      </div>
    </div>
  `;
}

function renderGroup(node) {
  const featuresHTML = node.key_features && node.key_features.length
    ? `<ul class="key-features">${node.key_features.map(f => `<li>${renderHint(f)}</li>`).join('')}</ul>`
    : '';

  const continueOrPending = node.next
    ? `<button class="btn-species-id" data-next="${escapeAttr(node.next)}">
         Identify to species ${iconArrowRight()}
       </button>`
    : node.no_next_note
    ? `<div class="species-pending">${iconPending()} ${escapeHtml(node.no_next_note)}</div>`
    : `<div class="species-pending">
         ${iconPending()} Species-level keys for this group will be added in the next update.
       </div>`;

  return `
    <div class="card card--group">
      ${buildBackButton()}
      <span class="result-badge result-badge--group">Group Identified</span>
      <h2 class="species-common">${escapeHtml(node.group_name)}</h2>
      <p class="group-description">${renderHint(node.description)}</p>
      ${featuresHTML}
      ${continueOrPending}
      <div class="action-row">
        <button class="btn-restart">
          ${iconRestart()} Start Over
        </button>
      </div>
    </div>
  `;
}

// ===== Hamburger menu =====

function initMenuListeners() {
  const overlay  = document.getElementById('menu-overlay');
  const closeBtn = document.getElementById('menu-close');
  const menuBtn  = document.getElementById('menu-btn');

  // Open menu via topbar button
  if (menuBtn) menuBtn.addEventListener('click', openMenu);

  // Close on backdrop click or close button
  closeBtn.addEventListener('click', closeMenu);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeMenu(); });

  // Keyboard: Escape closes
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && overlay.classList.contains('open')) closeMenu();
  });

  // Nav item listeners
  document.getElementById('nav-idkey').addEventListener('click', closeMenu);
}

function openMenu() {
  const overlay = document.getElementById('menu-overlay');
  overlay.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeMenu() {
  document.getElementById('menu-overlay').classList.remove('open');
  document.body.style.overflow = '';
}

function renderSearchList(query) {
  const q = (query || '').trim().toLowerCase();
  const countEl  = document.getElementById('search-count');
  const resultsEl = document.getElementById('search-results');

  const pool = state.speciesIndex.filter(s => s.region === state.region);
  const matches = q
    ? pool.filter(s =>
        s.name.toLowerCase().includes(q) ||
        (s.common_name && s.common_name.toLowerCase().includes(q)) ||
        (s.group && s.group.toLowerCase().includes(q)) ||
        (s.note && s.note.toLowerCase().includes(q)))
    : pool;

  countEl.textContent = q
    ? `${matches.length} match${matches.length !== 1 ? 'es' : ''} in ${state.region}`
    : `${pool.length} species in ${state.region}`;

  if (matches.length === 0) {
    resultsEl.innerHTML = q
      ? `<p class="search-empty">No species found for "${escapeHtml(query)}" in ${escapeHtml(state.region)}</p>`
      : `<p class="search-empty">No species profiled for ${escapeHtml(state.region)} yet</p>`;
    return;
  }

  resultsEl.innerHTML = matches.map(s => `
    <button class="search-item" role="listitem" data-key="${escapeAttr(s.key)}">
      <span class="search-item-sci">${escapeHtml(sciDisplay(s.name))}</span>
      ${s.common_name ? `<span class="search-item-common">${escapeHtml(s.common_name)}</span>` : ''}
      ${s.group ? `<span class="search-item-group">${escapeHtml(s.group)}</span>` : ''}
    </button>
  `).join('');
}

function showSpeciesDetail(sp) {
  document.getElementById('search-pane').style.display = 'none';
  document.getElementById('back-to-search').style.display = '';

  const detailEl = document.getElementById('species-detail');
  detailEl.style.display = 'block';
  detailEl.scrollTop = 0;

  const noteHTML = sp.note
    ? `<div class="id-note">${renderHint(sp.note)}</div>`
    : '';

  const galleryHTML = buildPhotoGallery(sp);

  detailEl.innerHTML = `
    <span class="result-badge">Species Info</span>
    <h2 class="species-common">${escapeHtml(sp.common_name || sciDisplay(sp.name))}</h2>
    ${sp.common_name ? `<p class="species-name">${escapeHtml(sciDisplay(sp.name))}</p>` : ''}
    ${sp.group ? `<p class="species-group">${escapeHtml(sp.group)}</p>` : ''}
    ${noteHTML}
    ${galleryHTML}
    <a class="btn-inat" href="${escapeAttr(sp.inat_url)}" target="_blank" rel="noopener noreferrer">
      ${iconExternal()} View on iNaturalist
    </a>
  `;
}

// ===== Photo gallery =====

function buildPhotoGallery(species) {
  if (!species || !species.taxon_photos || species.taxon_photos.length === 0) {
    return `
      <div class="photo-gallery">
        <div class="photo-placeholder">
          ${iconButterfly()}
          <span>No photo available</span>
        </div>
      </div>
    `;
  }

  const photos = species.taxon_photos.slice(0, 5);
  const items = photos.map(p => `
    <div class="photo-item">
      <img src="${escapeAttr(p.url)}" alt="${escapeAttr(species.name)}" loading="lazy">
      <span class="photo-attr">${escapeHtml(p.attribution)}</span>
    </div>
  `).join('');

  return `<div class="photo-gallery">${items}</div>`;
}

// ===== Navigation helpers =====

function buildBackButton() {
  const disabled = state.history.length === 0 ? ' disabled' : '';
  return `
    <button class="back-btn"${disabled}>
      ${iconBack()} Back
    </button>
  `;
}

function buildBreadcrumb() {
  if (state.history.length === 0) {
    return `<div class="breadcrumb-wrap"><div class="breadcrumb"><span class="crumb-start">Start</span></div></div>`;
  }

  const crumbs = state.history.map(h =>
    `<span class="sep">›</span><span class="crumb" title="${escapeAttr(h.choiceLabel)}">${escapeHtml(h.choiceLabel)}</span>`
  ).join('');

  return `
    <div class="breadcrumb-wrap">
      <div class="breadcrumb">
        <span class="crumb-start">Start</span>
        ${crumbs}
      </div>
    </div>
  `;
}

function buildProgressBar() {
  const pct = Math.min((state.history.length / ESTIMATED_MAX_DEPTH) * 100, 100);
  return `
    <div class="progress-bar-track">
      <div class="progress-bar-fill" style="width: ${pct}%"></div>
    </div>
  `;
}

function renderErrorCard(message) {
  return `
    <div class="card card--error">
      <div class="error-icon">⚠️</div>
      <h2>Something went wrong</h2>
      <p>${escapeHtml(message)}</p>
      <button class="btn-restart" onclick="restart()">
        ${iconRestart()} Start Over
      </button>
    </div>
  `;
}

// ===== Choice tooltip popup =====

let _tooltipEl = null;
let _tooltipIcon = null;

function getTooltipEl() {
  if (!_tooltipEl) {
    _tooltipEl = document.createElement('div');
    _tooltipEl.id = 'choice-tooltip-popup';
    document.body.appendChild(_tooltipEl);
    document.addEventListener('click', e => {
      if (!e.target.closest('.choice-info') && !e.target.closest('#choice-tooltip-popup')) {
        hideChoiceTooltip();
      }
    });
  }
  return _tooltipEl;
}

function toggleChoiceTooltip(iconEl) {
  if (_tooltipIcon === iconEl) {
    hideChoiceTooltip();
    return;
  }
  const el = getTooltipEl();
  el.textContent = iconEl.dataset.tooltip;
  el.classList.add('visible');
  _tooltipIcon = iconEl;

  const rect = iconEl.getBoundingClientRect();
  const popW = Math.min(280, window.innerWidth * 0.9);
  let left = rect.left + rect.width / 2 - popW / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));
  const top = rect.bottom + 6;
  el.style.cssText = `left:${left}px;top:${top}px;max-width:${popW}px;`;
  el.classList.add('visible');
}

function hideChoiceTooltip() {
  if (_tooltipEl) _tooltipEl.classList.remove('visible');
  _tooltipIcon = null;
}

function handleChoice(label, nextNodeId) {
  hideChoiceTooltip();
  state.history.push({ nodeId: state.currentNodeId, choiceLabel: label });
  state.currentNodeId = nextNodeId;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function handleBack() {
  if (state.history.length === 0) return;
  const prev = state.history.pop();
  state.currentNodeId = prev.nodeId;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function restart() {
  state.history = [];
  state.currentNodeId = state.tree.start;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ===== Helpers =====

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Like escapeHtml but converts [text](https://...) to clickable links.
// Escapes plain-text segments individually so URLs are never pre-escaped.
function renderHint(str) {
  if (!str) return '';
  const re = /\[([^\]]+)\]\((https:\/\/[^)]+)\)/g;
  const out = [];
  let last = 0, m;
  while ((m = re.exec(str)) !== null) {
    out.push(escapeHtml(str.slice(last, m.index)));
    out.push(`<a href="${escapeAttr(m[2])}" target="_blank" rel="noopener">${escapeHtml(m[1])}</a>`);
    last = m.index + m[0].length;
  }
  out.push(escapeHtml(str.slice(last)));
  return out.join('');
}

function escapeAttr(str) {
  if (!str) return '';
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ===== SVG icons =====

function iconMenu() {
  return `<svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
    <path d="M3 6h16M3 11h16M3 16h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function iconBack() {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function iconExternal() {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M7 3H3a1 1 0 00-1 1v9a1 1 0 001 1h9a1 1 0 001-1V9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M10 2h4v4M14 2L8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function iconRestart() {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2 8a6 6 0 106-6H5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M2 4v4h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function iconArrowRight() {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="vertical-align:-2px">
    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function iconPending() {
  return `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="vertical-align:-2px">
    <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.5"/>
    <path d="M8 5v3.5l2 1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function iconCopy() {
  return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
    <path d="M10.5 3.5H4A1.5 1.5 0 0 0 2.5 5v6.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </svg>`;
}

function iconButterfly() {
  return `<svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <ellipse cx="11" cy="16" rx="8" ry="6" fill="#d4e2d0" opacity="0.8"/>
    <ellipse cx="29" cy="16" rx="8" ry="6" fill="#d4e2d0" opacity="0.8"/>
    <ellipse cx="12" cy="26" rx="6" ry="5" fill="#d4e2d0" opacity="0.6"/>
    <ellipse cx="28" cy="26" rx="6" ry="5" fill="#d4e2d0" opacity="0.6"/>
    <line x1="20" y1="10" x2="20" y2="32" stroke="#6b7c6b" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M18 11 Q20 9 22 11" stroke="#6b7c6b" stroke-width="1.2" stroke-linecap="round" fill="none"/>
  </svg>`;
}

// ===== Species page =====

async function initSpeciesPage() {
  const loadingEl = document.getElementById('loading');
  const appEl = document.getElementById('species-app');
  try {
    const [treeRes, speciesRes, idKeyRes, regionQRes] = await Promise.all([
      fetch('data/tree.json', { cache: 'no-cache' }),
      fetch('data/species.json', { cache: 'no-cache' }),
      fetch('data/id_key.json', { cache: 'no-cache' }).catch(() => null),
      fetch('data/region_questions.json', { cache: 'no-cache' }).catch(() => null)
    ]);
    if (!treeRes.ok || !speciesRes.ok) throw new Error('Failed to load data');
    state.regionQuestions = (regionQRes && regionQRes.ok) ? await regionQRes.json().catch(() => ({})) : {};
    const [treeData, speciesData] = await Promise.all([treeRes.json(), speciesRes.json()]);
    state.tree = treeData;
    state.speciesIndex = buildSpeciesIndex(treeData, speciesData);
    state.idKeyData = (idKeyRes && idKeyRes.ok) ? await idKeyRes.json() : null;
    loadingEl.style.display = 'none';
    appEl.style.display = '';

    // Wire up search
    const input = document.getElementById('search-input');
    const results = document.getElementById('search-results');
    const backBtn = document.getElementById('back-to-results');

    // Country picker: the list, counts and trinomial display follow the region.
    const regions = ArRegion.list(treeData);
    const applyRegion = region => {
      state.region = region;
      multiSp2 = buildMultiSp2(Object.fromEntries(Object.entries(treeData.nodes)
        .filter(([, n]) => n && n.type === 'result' && ArRegion.of(n) === region)));
    };
    applyRegion(ArRegion.load(regions));
    ArRegion.mount(document.getElementById('search-region'), regions, state.region, region => {
      applyRegion(region);
      if (backBtn && backBtn.style.display !== 'none') backBtn.click();
      renderSearchList(input.value);
    });
    let dt;
    input.addEventListener('input', e => {
      clearTimeout(dt);
      dt = setTimeout(() => {
        sessionStorage.setItem('sp-search', e.target.value);
        renderSearchList(e.target.value);
      }, 120);
    });
    // Restore previous search query from this session
    const savedQuery = sessionStorage.getItem('sp-search') || '';
    if (savedQuery) {
      input.value = savedQuery;
      renderSearchList(savedQuery);
    }
    results.addEventListener('click', e => {
      const btn = e.target.closest('.search-item');
      if (!btn) return;
      const sp = state.speciesIndex.find(s => s.key === btn.dataset.key);
      if (sp) {
        results.style.display = 'none';
        document.getElementById('search-count').style.display = 'none';
        document.getElementById('search-region').style.display = 'none';
        input.style.display = 'none';
        if (backBtn) backBtn.style.display = '';
        showSpeciesDetailInline(sp);
      }
    });
    if (backBtn) backBtn.addEventListener('click', () => {
      document.getElementById('species-detail').style.display = 'none';
      if (appEl) appEl.classList.remove('species-view');
      const spPage = appEl && appEl.querySelector('.sp-page');
      if (spPage) spPage.style.maxWidth = '';
      results.style.display = '';
      document.getElementById('search-count').style.display = '';
      document.getElementById('search-region').style.display = '';
      input.style.display = '';
      backBtn.style.display = 'none';
    });

    // Copy button in the C&P key path header (delegated; the detail is re-rendered
    // per species). Stop the click from toggling the <details> it lives in.
    const detailEl = document.getElementById('species-detail');
    if (detailEl) detailEl.addEventListener('click', e => {
      const btn = e.target.closest('.cpkey-copy');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const details = btn.closest('.path-details--cpkey');
      if (details) copyCPKeyPath(details, btn);
    });

    // Wire up menu
    const overlay = document.getElementById('menu-overlay');
    const closeBtn = document.getElementById('menu-close');
    const menuBtn = document.getElementById('menu-btn');
    if (menuBtn) menuBtn.addEventListener('click', () => { overlay.classList.add('open'); document.body.style.overflow = 'hidden'; });
    if (closeBtn) closeBtn.addEventListener('click', () => { overlay.classList.remove('open'); document.body.style.overflow = ''; });
    overlay.addEventListener('click', e => { if (e.target === overlay) { overlay.classList.remove('open'); document.body.style.overflow = ''; } });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && overlay.classList.contains('open')) { overlay.classList.remove('open'); document.body.style.overflow = ''; } });
    const navSpecies = document.getElementById('nav-species');
    if (navSpecies) navSpecies.addEventListener('click', () => { overlay.classList.remove('open'); document.body.style.overflow = ''; });

    renderSearchList('');
  } catch (err) {
    loadingEl.style.display = 'none';
    if (appEl) { appEl.style.display = ''; appEl.innerHTML = '<p style="padding:2rem">Could not load species data.</p>'; }
  }
}

// Build the C&P (Corbet & Pendlebury) dichotomous-key path for a species,
// reading species_paths + couplets + leads from data/id_key.json. Walks the
// couplet chain from Key 1 (tracking the current couplet), so it reads in the
// same question/answer style as the Direct path and stays identical to the
// scoring-page breadcrumb. Each step is badged "Key N" when the couplet's entry
// lead was taken, or "Key N → M" when the alternate lead M was taken — with the
// "→ M" suppressed when M is itself the next couplet's entry (the arrow would
// just repeat the following step's number). This navigation mirrors ksChoose in
// js/id_keys.js — keep the two in sync.
// Where a species' C&P path comes from: the book's species_paths for Malaysian
// taxa keyed in Corbet & Pendlebury; otherwise the path the compile step derived
// from the species' uploaded edit-mode answers (cp_path); otherwise none.
function cpPathSource(sp) {
  const data = state.idKeyData;
  if (!data || !data.species_paths) return null;
  if (sp.region === 'Malaysia') {
    const sp2 = sp.name.split(' ').slice(0, 2).join(' ');
    for (const [key, val] of Object.entries(data.species_paths)) {
      if (key.split(' ').slice(0, 2).join(' ') === sp2 && val.length) return { leadNums: val, derived: false };
    }
  }
  if (sp.cp && sp.cp.path.length) return { leadNums: sp.cp.path, derived: true, end: sp.cp.end };
  return null;
}

// The species' answers to its country's own questions (added in edit mode,
// not part of the C&P key).
function buildRegionCharacters(sp) {
  const qs = state.regionQuestions[sp.region] || [];
  const rows = qs.map(q => {
    const a = sp.editAnswers[q.id];
    if (a === undefined || a === 'skip' || !q.choices[Number(a)]) return '';
    return `<li class="region-char"><span class="region-char-q">${escapeHtml(q.question)}</span><span class="region-char-a">↳ ${escapeHtml(q.choices[Number(a)])}</span></li>`;
  }).filter(Boolean);
  if (!rows.length) return '';
  return `<details class="path-details region-chars" open>
      <summary class="path-summary"><span class="path-summary-label">${escapeHtml(sp.region)} characters (not in C&amp;P) — ${rows.length}</span></summary>
      <div class="path-content"><ul class="region-char-list">${rows.join('')}</ul></div>
    </details>`;
}

// Explains a profile-derived path, or why a species has no C&P path at all.
function buildCPPathNote(sp) {
  const src = cpPathSource(sp);
  const short = sciDisplay(sp.name);
  if (!src) {
    return sp.region === 'Malaysia'
      ? `<p class="cp-path-note">Not keyed in Corbet &amp; Pendlebury — no C&amp;P path. Profile <em>${escapeHtml(short)}</em> in edit mode to derive one.</p>`
      : `<p class="cp-path-note">No C&amp;P path yet — profile <em>${escapeHtml(short)}</em> for ${escapeHtml(sp.region)} in edit mode and upload it to derive one.</p>`;
  }
  if (!src.derived) return '';
  const end = src.end || {};
  const sp2 = sp.name.split(' ').slice(0, 2).join(' ');
  if (end.type === 'terminal' && end.species && end.species !== sp2) {
    return `<p class="cp-path-note">Path derived from this species' profile answers. Corbet &amp; Pendlebury key this route out to <em>${escapeHtml(end.species)}</em>; <em>${escapeHtml(short)}</em> is not in their key.</p>`;
  }
  if (end.type === 'unanswered') {
    return `<p class="cp-path-note">Path derived from this species' profile answers. It stops at Key ${escapeHtml(String(end.couplet))}, which the profile has not answered yet.</p>`;
  }
  return `<p class="cp-path-note">Path derived from this species' profile answers.</p>`;
}

function buildCPKeyPath(sp) {
  if (!state.idKeyData) return '';
  const leads = state.idKeyData.leads;
  const couplets = state.idKeyData.couplets;
  if (!leads || !couplets) return '';
  const src = cpPathSource(sp);
  if (!src) return '';
  const speciesName = sp.name;
  const leadNums = src.leadNums;

  // Navigation (mirrors js/id_keys.js resolve model).
  const present = t => leads[String(t)] !== undefined;
  const isTerminal = t => (leads[String(t)] || '').includes('Arhopala');
  const coupletNodes = new Set(couplets.map(c => c.num_a));
  const cpByNode = new Map(couplets.map(c => [c.num_a, c]));
  // resolve() walks forward through "connector" leads — present nodes that are
  // neither a couplet (a decision) nor a terminal (a species) — to the next
  // decision couplet or terminal. It returns the connector leads it passed
  // through so the caller can show them as context steps: e.g. lead 120
  // ("…spots in line; band-like cell — agrata ace subgroup"), the group-entry
  // the "No" branch of couplet 101/120 lands on before Key 121.
  function resolve(t) {
    let s = 0; const connectors = [];
    while (present(t)) {
      if (coupletNodes.has(t)) return { couplet: cpByNode.get(t), connectors };
      if (isTerminal(t)) return { terminal: t, connectors };
      connectors.push(t);
      t += 1; if (++s > 500) break;
    }
    return { connectors };
  }
  function choose(cp, lead) {
    if (lead === cp.num_a) return isTerminal(cp.num_a) ? { terminal: cp.num_a, connectors: [] } : resolve(cp.num_a + 1);
    return resolve(cp.num_b);
  }

  // Walk the chain: one step per path element, tracking the current couplet.
  // Each couplet is a single statement (its entry lead num_a) answered Yes (the
  // specimen matches it → advance) or No (it does not → jump to lead num_b).
  // Strip a trailing "… Arhopala <sp>" and collapse whitespace for a connector's
  // display text (connectors are non-terminal, so this is normally a no-op).
  const connectorText = n => (leads[String(n)] || '')
    .replace(/\s*\.*\s*\bArhopala\s+\w+(?:\s+\w+)?\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const steps = [];
  let cp = couplets.find(c => !c.cpplus_only) || couplets[0];
  let terminalLead = null;
  for (const lead of leadNums) {
    if (!cp) break;
    const choice = lead === cp.num_a ? 'A' : lead === cp.num_b ? 'B' : null;
    if (!choice) break;
    // A display-inverted couplet shows cp.statement and flips Yes/No (Yes = B).
    const inverted = cp.invert === true;
    const statement = inverted && cp.statement ? cp.statement : cp.a_text;
    const yes = inverted ? choice === 'B' : choice === 'A';
    steps.push({ num_a: cp.num_a, statement, yes });
    const r = choose(cp, lead);
    // Show the connector leads this branch passes through before the next
    // decision (e.g. lead 120 — the group-entry the No branch lands on).
    for (const cn of (r.connectors || [])) {
      const text = connectorText(cn);
      if (text) steps.push({ connector: true, num: cn, text });
    }
    if (r.terminal != null) { terminalLead = r.terminal; break; }
    if (!r.couplet) break;
    cp = r.couplet;
  }
  if (!steps.length) return '';

  // Final identifying lead — the terminal couplet-half that names the species.
  // Showing it makes the path read as complete. When the terminal IS the last
  // decision step's own lead (A-side self-terminal, e.g. aurea at Key 196),
  // tag that step to show the species name in place of "Yes".
  let terminalStep = null;
  if (terminalLead != null) {
    const raw = leads[String(terminalLead)] || '';
    const sm = raw.match(/\bArhopala\s+\w+(?:\s+\w+)?/);
    const species = sm ? sm[0] : speciesName;
    if (steps.length && steps[steps.length - 1].num_a === terminalLead) {
      steps[steps.length - 1].selfTerminal = true;
      steps[steps.length - 1].species = species;
    } else {
      const text = raw
        .replace(/\s*\.*\s*\bArhopala\s+\w+(?:\s+\w+)?\s*$/, '')
        .replace(/\s*Fwl\s+[\d.]+(?:\s*[-–]\s*[\d.]+)?\s*mm\.?/i, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (text) terminalStep = { num: terminalLead, text, species };
    }
  }

  const totalSteps = steps.length + (terminalStep ? 1 : 0);
  let stepsHTML = steps.map(s => {
    if (s.connector) {
      return `<li class="path-step path-step--connector">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(s.num))}</span> ${escapeHtml(s.text)}</span>
      <span class="path-a path-a--connector">↓</span>
    </li>`;
    }
    if (s.selfTerminal) return `<li class="path-step path-step--final">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(s.num_a))}</span> ${escapeHtml(s.statement)}</span>
      <span class="path-a path-a--id">↳ <em>${escapeHtml(s.species)}</em></span>
    </li>`;
    return `<li class="path-step">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(s.num_a))}</span> ${escapeHtml(s.statement)}</span>
      <span class="path-a">↳ ${s.yes ? 'Yes' : 'No'}</span>
    </li>`;
  }).join('');
  if (terminalStep) stepsHTML += `<li class="path-step path-step--final">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(terminalStep.num))}</span> ${escapeHtml(terminalStep.text)}</span>
      <span class="path-a path-a--id">↳ <em>${escapeHtml(terminalStep.species)}</em></span>
    </li>`;

  return `
    <details class="path-details path-details--cpkey" data-species="${escapeAttr(speciesName)}">
      <summary class="path-summary">
        <span class="path-summary-label">C&amp;P key path${src.derived ? ' (from profile)' : ''} — ${totalSteps} step${totalSteps !== 1 ? 's' : ''}</span>
        <button type="button" class="cpkey-copy" aria-label="Copy key path">${iconCopy()}<span class="cpkey-copy-label">Copy</span></button>
      </summary>
      <div class="path-content">
        <ol class="path-steps">${stepsHTML}</ol>
      </div>
    </details>
  `;
}

// Build the C&P+ underside-only path: same walk as buildCPKeyPath but couplets
// flagged with cd_type (upperside / fw_spaces / genital) are shown as "Cannot
// determine" skips rather than Yes/No answers. Returns '' when the species has
// no cd_type couplets on its path (path would be identical to the full C&P path).
function buildCPPlusUndersidePath(sp) {
  if (!state.idKeyData) return '';
  const leads = state.idKeyData.leads;
  const couplets = state.idKeyData.couplets;
  if (!leads || !couplets) return '';
  const src = cpPathSource(sp);
  if (!src) return '';
  const speciesName = sp.name;
  const sp2 = speciesName.split(' ').slice(0, 2).join(' ');
  const leadNums = src.leadNums;

  const present = t => leads[String(t)] !== undefined;
  const isTerminal = t => (leads[String(t)] || '').includes('Arhopala');
  const coupletNodes = new Set(couplets.map(c => c.num_a));
  const cpByNode = new Map(couplets.map(c => [c.num_a, c]));
  function resolve(t) {
    let s = 0; const connectors = [];
    while (present(t)) {
      if (coupletNodes.has(t)) return { couplet: cpByNode.get(t), connectors };
      if (isTerminal(t)) return { terminal: t, connectors };
      connectors.push(t);
      t += 1; if (++s > 500) break;
    }
    return { connectors };
  }
  function choose(cp, lead) {
    if (lead === cp.num_a) return isTerminal(cp.num_a) ? { terminal: cp.num_a, connectors: [] } : resolve(cp.num_a + 1);
    return resolve(cp.num_b);
  }
  const connectorText = n => (leads[String(n)] || '')
    .replace(/\s*\.*\s*\bArhopala\s+\w+(?:\s+\w+)?\s*$/, '')
    .replace(/\s{2,}/g, ' ').trim();

  const steps = []; let cp = couplets.find(c => !c.cpplus_only) || couplets[0]; let terminalLead = null; let skippedCount = 0;

  // Prepend the gate couplet (cpplus_only) as Key 1 in C&P+ numbering. The gate
  // leads (0 / 9) are not in species_paths; derive tailed/tailless by checking
  // species_a first with subsequence word-matching (so "alaconia f. kempi" matches
  // "alaconia media f. kempi" across the intervening subspecies word), then fall
  // back to 2-word prefix matching against species_b.
  const gateCp = couplets.find(c => c.cpplus_only);
  if (gateCp) {
    const subseqMatch = (entry, name) => {
      if (entry === name) return true;
      const ew = entry.split(' '), nw = name.split(' ');
      if (ew.length <= 2) return ew.slice(0, 2).join(' ') === sp2;
      let ni = 0;
      for (const w of ew) { while (ni < nw.length && nw[ni] !== w) ni++; if (ni >= nw.length) return false; ni++; }
      return true;
    };
    const isTailed = (gateCp.species_a || []).some(s => subseqMatch(s, speciesName));
    const tailless = (src.derived && typeof sp.tailed === 'boolean')
      ? !sp.tailed
      : !isTailed && (gateCp.species_b || []).some(s => s.split(' ').slice(0, 2).join(' ') === sp2);
    const gateStatement = gateCp.a_text;
    steps.push({ num_a: gateCp.num_a, statement: gateStatement, yes: !tailless });
  }

  for (const lead of leadNums) {
    if (!cp) break;
    const choice = lead === cp.num_a ? 'A' : lead === cp.num_b ? 'B' : null;
    if (!choice) break;
    const inverted = cp.invert === true;
    const statement = inverted && cp.statement ? cp.statement : cp.a_text;
    if (cp.cd_type || cp.upperside || cp.skippable) {
      const cdLabel = cp.cd_type === 'fw_spaces'
        ? 'Cannot determine — FW spaces 2–3 not assessable'
        : cp.cd_type === 'genital'
          ? 'Cannot determine — genital character'
          : 'Cannot determine — upperside not visible';
      steps.push({ num_a: cp.num_a, statement, skipped: true, cdLabel });
      skippedCount++;
    } else {
      const yes = inverted ? choice === 'B' : choice === 'A';
      steps.push({ num_a: cp.num_a, statement, yes });
    }
    const r = choose(cp, lead);
    for (const cn of (r.connectors || [])) {
      const text = connectorText(cn);
      if (text) steps.push({ connector: true, num: cn, text });
    }
    if (r.terminal != null) { terminalLead = r.terminal; break; }
    if (!r.couplet) break;
    cp = r.couplet;
  }
  if (!steps.length || skippedCount === 0) return '';

  let terminalStep = null;
  if (terminalLead != null) {
    const raw = leads[String(terminalLead)] || '';
    const sm = raw.match(/\bArhopala\s+\w+(?:\s+\w+)?/);
    const species = sm ? sm[0] : speciesName;
    if (steps.length && steps[steps.length - 1].num_a === terminalLead) {
      steps[steps.length - 1].selfTerminal = true;
      steps[steps.length - 1].species = species;
    } else {
      const text = raw
        .replace(/\s*\.*\s*\bArhopala\s+\w+(?:\s+\w+)?\s*$/, '')
        .replace(/\s*Fwl\s+[\d.]+(?:\s*[-–]\s*[\d.]+)?\s*mm\.?/i, '')
        .replace(/\s{2,}/g, ' ').trim();
      if (text) terminalStep = { num: terminalLead, text, species };
    }
  }

  const totalSteps = steps.length + (terminalStep ? 1 : 0);
  const cpPlusNum = n => n;
  let stepsHTML = steps.map(s => {
    if (s.connector) return `<li class="path-step path-step--connector">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(cpPlusNum(s.num)))}</span> ${escapeHtml(s.text)}</span>
      <span class="path-a path-a--connector">↓</span></li>`;
    if (s.selfTerminal) return `<li class="path-step path-step--final">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(cpPlusNum(s.num_a)))}</span> ${escapeHtml(s.statement)}</span>
      <span class="path-a path-a--id">↳ <em>${escapeHtml(s.species)}</em></span></li>`;
    if (s.skipped) return `<li class="path-step path-step--skip">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(cpPlusNum(s.num_a)))}</span> ${escapeHtml(s.statement)}</span>
      <span class="path-a">↳ ${escapeHtml(s.cdLabel)}</span></li>`;
    return `<li class="path-step">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(cpPlusNum(s.num_a)))}</span> ${escapeHtml(s.statement)}</span>
      <span class="path-a">↳ ${s.yes ? 'Yes' : 'No'}</span></li>`;
  }).join('');
  if (terminalStep) stepsHTML += `<li class="path-step path-step--final">
      <span class="path-q"><span class="path-qnum">Key ${escapeHtml(String(cpPlusNum(terminalStep.num)))}</span> ${escapeHtml(terminalStep.text)}</span>
      <span class="path-a path-a--id">↳ <em>${escapeHtml(terminalStep.species)}</em></span></li>`;

  return `
    <details class="path-details path-details--cpkey path-details--cpkey-cd" data-species="${escapeAttr(speciesName)}">
      <summary class="path-summary">
        <span class="path-summary-label">C&amp;P+ underside-only path${src.derived ? ' (from profile)' : ''} — ${totalSteps} step${totalSteps !== 1 ? 's' : ''}, ${skippedCount} skipped</span>
      </summary>
      <div class="path-content">
        <ol class="path-steps">${stepsHTML}</ol>
      </div>
    </details>`;
}

// Build the plain-text form of a rendered C&P key path panel and copy it to the
// clipboard. Species name is the header; each step becomes "Key N <statement> — Yes/No".
function copyCPKeyPath(details, btn) {
  const species = details.getAttribute('data-species') || '';
  // One block per key — the statement line, then its answer line keeping the
  // on-screen symbol (↳ Yes/No/species, or ↓ for a connector) — with a blank
  // line between keys.
  const blocks = [];
  for (const step of details.querySelectorAll('.path-step')) {
    const q = (step.querySelector('.path-q')?.textContent || '').replace(/\s+/g, ' ').trim();
    const a = (step.querySelector('.path-a')?.textContent || '').replace(/\s+/g, ' ').trim();
    blocks.push(a ? `${q}\n${a}` : q);
  }
  const text = `${species} — C&P key path\n\n${blocks.join('\n\n')}`;
  const done = ok => {
    const label = btn.querySelector('.cpkey-copy-label');
    if (!label) return;
    const prev = label.textContent;
    label.textContent = ok ? 'Copied!' : 'Press Ctrl+C';
    btn.classList.toggle('cpkey-copy--done', ok);
    setTimeout(() => { label.textContent = prev; btn.classList.remove('cpkey-copy--done'); }, 1600);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false));
  } else {
    // Fallback for insecure contexts / older browsers.
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta); done(ok);
  }
}

function showSpeciesDetailInline(sp) {
  const appEl = document.getElementById('species-app');
  if (appEl) appEl.classList.add('species-view');
  const spPage = appEl && appEl.querySelector('.sp-page');
  if (spPage) spPage.style.maxWidth = 'none';
  const detailEl = document.getElementById('species-detail');
  detailEl.style.display = 'block';
  detailEl.scrollTop = 0;
  const noteHTML = sp.note ? `<div class="id-note">${renderHint(sp.note)}</div>` : '';
  detailEl.innerHTML = `
    <span class="result-badge">Species Info</span>
    <h2 class="species-common">${escapeHtml(sp.common_name || sciDisplay(sp.name))}</h2>
    ${sp.common_name ? `<p class="species-name">${escapeHtml(sciDisplay(sp.name))}</p>` : ''}
    ${sp.group ? `<p class="species-group">${escapeHtml(sp.group)}</p>` : ''}
    ${noteHTML}
    ${buildCPPathNote(sp)}
    ${buildCPKeyPath(sp)}
    ${buildCPPlusUndersidePath(sp)}
    ${buildRegionCharacters(sp)}
    <a class="btn-inat" href="${escapeAttr(sp.inat_url)}" target="_blank" rel="noopener noreferrer">
      ${iconExternal()} View on iNaturalist
    </a>
  `;
}

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('species-app')) initSpeciesPage();
  else init();
});
