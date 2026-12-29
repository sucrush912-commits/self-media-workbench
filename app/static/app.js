const $ = id => document.getElementById(id);
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cutStr = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');
const safeEnc = s => {
  const txt = String(s ?? '');
  const clean = typeof txt.toWellFormed === 'function'
    ? txt.toWellFormed()
    : txt.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|([^\uD800-\uDBFF])[\uDC00-\uDFFF]|^[\uDC00-\uDFFF]/g, '$1');
  return encodeURIComponent(clean);
};
const cleanXhsKwPart = s => String(s ?? '')
  .replace(/#[^\s#]+/g, ' ')
  .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}【】\[\]🔥✨❗️‼️❓❗💡🎬🍟🥹👍🔘🎀｜|]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const xhsSearchUrl = (title, author) => {
  const rawTitle = String(title ?? '').replace(/#[^\s#]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanTitle = cleanXhsKwPart(title) || rawTitle;
  const rawAuthor = String(author ?? '').trim();
  const cleanAuthor = cleanXhsKwPart(author) || rawAuthor;
  const kw = [cutStr(cleanTitle, 20), cleanAuthor].filter(Boolean).join(' ').trim();
  return kw
    ? `https://www.xiaohongshu.com/search_result?keyword=${safeEnc(kw)}&source=web_explore_feed`
    : 'https://www.xiaohongshu.com/explore';
};
const itemPlatformId = item => {
  const raw = String(item?.platform ?? '').trim().toLowerCase();
  if (raw === 'douyin' || raw === '抖音' || raw === 'dy') return 'douyin';
  if (raw === 'xiaohongshu' || raw === '小红书' || raw === 'xhs') return 'xiaohongshu';
  const id = String(item?.id ?? '').trim();
  if (id.startsWith('dy:') || id.startsWith('dy_creator:')) return 'douyin';
  const u = String(item?.url || item?.profile_url || '').trim();
  if (u && /douyin\.com/i.test(u)) return 'douyin';
  return 'xiaohongshu';
};
const itemPlatformMeta = item => {
  const pid = itemPlatformId(item);
  return pid === 'douyin'
    ? { id: 'douyin', label: '抖音', cls: 'is-dy' }
    : { id: 'xiaohongshu', label: '小红书', cls: 'is-xhs' };
};
const renderPlatformPill = (item, extraCls = '') => {
  const meta = itemPlatformMeta(item);
  return `<span class="plat-pill ${meta.cls}${extraCls ? ` ${extraCls}` : ''}" title="来源平台：${meta.label}">${meta.label}</span>`;
};
const platformSearchUrl = (item, title, author) => {
  if (itemPlatformId(item) === 'douyin') {
    const cleanTitle = cleanXhsKwPart(title) || String(title ?? '').trim();
    const cleanAuthor = cleanXhsKwPart(author) || String(author ?? '').trim();
    const kw = [cutStr(cleanTitle, 20), cleanAuthor].filter(Boolean).join(' ').trim();
    return kw ? `https://www.douyin.com/search/${safeEnc(kw)}` : 'https://www.douyin.com/';
  }
  return xhsSearchUrl(title, author);
};
const isHttpUrl = u => {
  const s = String(u ?? '').trim();
  return (s.startsWith('http://') || s.startsWith('https://')) ? s : '';
};
const safeCssUrl = u => {
  const s = isHttpUrl(u) || String(u ?? '').startsWith('/') ? String(u) : '';
  return s.replace(/["'()\\\r\n]/g, ch => '\\' + ch);
};
const _KW_CASE_PATTERNS = [
  ['chatgpt', 'ChatGPT'], ['deepseek', 'DeepSeek'], ['notebooklm', 'NotebookLM'],
  ['openai', 'OpenAI'], ['claude', 'Claude'], ['gemini', 'Gemini'],
  ['codex', 'Codex'], ['cursor', 'Cursor'], ['obsidian', 'Obsidian'],
  ['agent', 'Agent'], ['skill', 'Skill'], ['token', 'Token'], ['prompt', 'Prompt'],
  ['aigc', 'AIGC'], ['api', 'API'], ['cli', 'CLI'], ['llm', 'LLM'],
  ['gpt', 'GPT'], ['mcp', 'MCP'], ['pdf', 'PDF'], ['ppt', 'PPT'],
  ['sop', 'SOP'], ['roi', 'ROI'], ['kpi', 'KPI'], ['okr', 'OKR'],
  ['app', 'App'], ['ai', 'AI'],
].map(([low, proper]) => [new RegExp(`(?<![a-zA-Z])${low}(?![a-zA-Z])`, 'gi'), proper]);
let _lastHeaderSig = '';
let _stateReqSeq = 0;
const _inFlightActions = new Set();
const _searchTimers = {};
function _debouncedRun(key, fn, delay = 120) {
  clearTimeout(_searchTimers[key]);
  _searchTimers[key] = setTimeout(fn, delay);
}
function isAnyInputFocused() {
  const ae = document.activeElement;
  if (!ae) return false;
  const tag = ae.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(ae.isContentEditable);
}
const hasXhsToken = u => {
  const s = isHttpUrl(u);
  if (!s) return false;
  try {
    const parsed = new URL(s);
    if (!/(^|\.)xiaohongshu\.com$/i.test(parsed.hostname)) return true;
    return Boolean(parsed.searchParams.get('xsec_token'));
  } catch {
    return /[?&]xsec_token=[^&#]+/i.test(s);
  }
};
function buildTokenizedProfileMaps() {
  const byUid = {};
  const byName = {};
  const add = (url, uidHint, nameHint) => {
    if (!hasXhsToken(url)) return;
    const uid = String(uidHint || '').trim() || (url.match(/\/user\/profile\/([a-f0-9]{24})/i)?.[1] || '');
    if (uid && !byUid[uid]) byUid[uid] = url;
    const nm = String(nameHint || '').trim().toLowerCase();
    if (nm && !byName[nm]) byName[nm] = url;
  };
  (state?.creators || []).forEach(c => add(c?.profile_url, c?.platform_uid, c?.name));
  (state?.materials || []).forEach(m => add(m?.author_url, m?.author_uid, m?.author));
  return { byUid, byName };
}
const resolveSafeAuthorUrl = (m, maps) => {
  const direct = isHttpUrl(m?.author_url);
  if (hasXhsToken(direct)) return direct;
  const uid = String(m?.author_uid || '').trim();
  if (uid && maps.byUid[uid]) return maps.byUid[uid];
  const nm = String(m?.author || '').trim().toLowerCase();
  if (nm && maps.byName[nm]) return maps.byName[nm];
  return '';
};
const resolveSafeCreatorUrl = (c, maps) => {
  const direct = isHttpUrl(c?.profile_url);
  if (hasXhsToken(direct)) return direct;
  const uid = String(c?.platform_uid || '').trim() || (direct.match(/\/user\/profile\/([a-f0-9]{24})/i)?.[1] || '');
  if (uid && maps.byUid[uid]) return maps.byUid[uid];
  const nm = String(c?.name || '').trim().toLowerCase();
  if (nm && maps.byName[nm]) return maps.byName[nm];
  return '';
};
const renderAuthorLink = (name, url, cls = 'author-inline-link', { title = '', fallback = '', stopProp = false, rawUrl = '' } = {}) => {
  const txt = String(name || fallback || '').trim();
  if (!txt) return '';
  const ttl = title || (url ? `打开 ${txt} 的主页` : (rawUrl ? '该主页链接缺 xsec_token，防风控已禁裸链直跳' : ''));
  const ttlAttr = ttl ? ` title="${h(ttl)}"` : '';
  if (url) {
    const sp = stopProp ? ' onclick="event.stopPropagation()"' : '';
    return `<a class="${cls} is-link" href="${h(url)}" target="_blank" rel="noopener noreferrer"${ttlAttr}${sp}><span class="mt-author-name">${h(txt)}</span><span class="mt-ext">↗</span></a>`;
  }
  return `<span class="${cls}"${ttlAttr}>${h(txt)}</span>`;
};
const fmtNum = n => n == null ? '—' : Number(n).toLocaleString('zh-CN');
const compact = n => n == null ? '—' : n >= 10000 ? (n / 10000).toFixed(1) + '万' : Number(n).toLocaleString('zh-CN');
const shareValOf = m => m?.share_count ?? m?.metrics?.shares ?? null;
const pct = v => v == null ? '—' : `${v}%`;
const signed = v => v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`;

const TABS = [
  { id: 'overview',   label: '大屏' },
  { id: 'benchmarks', label: '对标库' },
  { id: 'topics',     label: '选题策划' },
  { id: 'studio',     label: '视频审批' },
  { id: 'articles',   label: '文字审批' },
  { id: 'lab',        label: '作品数据' },
  { id: 'sponsor',    label: '商单引擎', feature: 'sponsor' }
];

let wbSetup = {
  loaded: false,
  setup_completed: true,
  brand_name: '自媒体',
  brand_sub: '工作台',
  account_name: '',
  audience: '',
  direction: '',
  builder: 'none',
  scopes: ['主账号', '副账号'],
  features: { sponsor: false, extra_platforms: false, getnote: false, tikhub: false, feishu: false },
};
const scopeList = () => (Array.isArray(wbSetup.scopes) && wbSetup.scopes.length ? wbSetup.scopes : ['主账号', '副账号']);
const scopePrimary = () => scopeList()[0] || '主账号';
const scopeSecondary = () => scopeList()[1] || scopePrimary();
const activeTabs = () => TABS.filter(t => !t.feature || Boolean(wbSetup.features?.[t.feature]));

async function loadSetupStatus() {
  try {
    const r = await fetch('/api/setup/status', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    wbSetup = {
      ...wbSetup,
      ...d,
      loaded: true,
      features: { ...wbSetup.features, ...(d.features || {}) },
    };
    const brandName = (wbSetup.brand_name || '自媒体').trim();
    const brandSub = (wbSetup.brand_sub || '工作台').trim();
    if ($('brandLogo')) $('brandLogo').textContent = brandName;
    if ($('brandSub')) $('brandSub').textContent = brandSub;
    document.title = `${brandName} · ${brandSub}`;
    if (Array.isArray(d.scopes) && d.scopes.length) wbSetup.scopes = d.scopes;
    if (!wbSetup.features.sponsor && tab === 'sponsor') tab = 'overview';
    if (d.setup_completed === false && !$('modal')?.open) {
      openSetupWizard(1);
    }
  } catch {}
}

function openSetupWizard(step = 1) {
  const dlg = $('modal');
  if (!dlg) return;
  const s = Math.max(1, Math.min(3, step));
  const f = wbSetup.features || {};
  const bodyHtml = s === 1 ? `
    <div class="wb-form-stack">
      <div class="wb-sec-title">目录确认</div>
      <div class="wb-field"><span>代码目录</span><div class="wb-readonly">${h(wbSetup.repo_root || '—')}</div></div>
      <label class="wb-field"><span>绑定工作目录</span><input id="wizWorkspace" class="wb-input" value="${h(wbSetup.bound_workspace || wbSetup.workspace || '')}"></label>
      <div class="wb-sec-title">账号与品牌</div>
      <div class="wb-form-row2">
        <label class="wb-field"><span>品牌简称</span><input id="wizBrandName" class="wb-input" value="${h(wbSetup.brand_name || '自媒体')}"></label>
        <label class="wb-field"><span>副标题</span><input id="wizBrandSub" class="wb-input" value="${h(wbSetup.brand_sub || '工作台')}"></label>
      </div>
      <label class="wb-field"><span>主账号名称</span><input id="wizAccountName" class="wb-input" value="${h(wbSetup.account_name || '')}"></label>
      <label class="wb-field"><span>账号方向</span><textarea id="wizDirection" class="wb-textarea" rows="2">${h(wbSetup.direction || '')}</textarea></label>
    </div>
  ` : s === 2 ? `
    <div class="wb-form-stack">
      <label class="wb-field"><span>AI 引擎</span>
        <select id="wizBuilder" class="wb-select">
          <option value="none" ${(wbSetup.builder === 'none') ? 'selected' : ''}>离线规则模式</option>
          <option value="openai_compat" ${(wbSetup.builder === 'openai_compat') ? 'selected' : ''}>OpenAI 兼容 API</option>
          <option value="codebuddy" ${(wbSetup.builder === 'codebuddy') ? 'selected' : ''}>CodeBuddy CLI</option>
          <option value="codex" ${(wbSetup.builder === 'codex') ? 'selected' : ''}>Codex CLI</option>
          <option value="workbuddy" ${(wbSetup.builder === 'workbuddy') ? 'selected' : ''}>WorkBuddy</option>
        </select>
      </label>
      <div id="wizOaiBox" class="wb-oai-box" style="display:${wbSetup.builder === 'openai_compat' ? 'flex' : 'none'}">
        <label class="wb-field"><span>接口地址（Base URL）</span><input id="wizOaiUrl" class="wb-input" value="${h(wbSetup.openai_base_url || '')}" placeholder="https://api.deepseek.com/v1"></label>
        <div class="wb-form-row2">
          <label class="wb-field"><span>模型名称</span><input id="wizOaiModel" class="wb-input" value="${h(wbSetup.openai_model || '')}" placeholder="deepseek-chat"></label>
          <label class="wb-field"><span>API Key</span><input id="wizOaiKey" class="wb-input" type="password" autocomplete="off" placeholder="${h(wbSetup.has_openai_key ? '已配置（留空保持不变）' : 'sk-...')}"></label>
        </div>
      </div>
    </div>
  ` : `
    <div class="wb-feat-grid">
      <label class="wb-feat-card"><span>商单引擎</span><input type="checkbox" id="wizFeatSponsor" ${f.sponsor ? 'checked' : ''}></label>
      <label class="wb-feat-card"><span>海外占位（X / YouTube）</span><input type="checkbox" id="wizFeatExtra" ${f.extra_platforms ? 'checked' : ''}></label>
      <label class="wb-feat-card"><span>Get笔记逐字稿</span><input type="checkbox" id="wizFeatGetnote" ${f.getnote ? 'checked' : ''}></label>
      <label class="wb-feat-card"><span>飞书素材拉取</span><input type="checkbox" id="wizFeatFeishu" ${f.feishu ? 'checked' : ''}></label>
    </div>
  `;
  dlg.innerHTML = `<div class="modal-box">
    <div class="modal-head"><h3>首次配置向导（${s}/3）</h3><button type="button" class="btn btn-sm" id="wizCloseBtn">关闭</button></div>
    <div class="settings-body">${bodyHtml}</div>
    <div class="modal-foot">
      ${s > 1 ? '<button type="button" class="btn btn-sm" id="wizPrevBtn">上一步</button>' : ''}
      <div style="flex:1"></div>
      ${s < 3 ? '<button type="button" class="btn btn-sm primary" id="wizNextBtn">下一步</button>' : '<button type="button" class="btn btn-sm primary" id="wizFinishBtn">完成并进入工作台</button>'}
    </div>
  </div>`;
  const captureStep = () => {
    if (s === 1) {
      wbSetup.bound_workspace = ($('wizWorkspace')?.value || '').trim() || wbSetup.workspace || '';
      wbSetup.brand_name = ($('wizBrandName')?.value || '').trim() || '自媒体';
      wbSetup.brand_sub = ($('wizBrandSub')?.value || '').trim() || '工作台';
      wbSetup.account_name = ($('wizAccountName')?.value || '').trim();
      wbSetup.direction = ($('wizDirection')?.value || '').trim();
    } else if (s === 2) {
      wbSetup.builder = $('wizBuilder')?.value || 'none';
      wbSetup.openai_base_url = ($('wizOaiUrl')?.value || '').trim();
      wbSetup.openai_model = ($('wizOaiModel')?.value || '').trim();
      const wizKey = ($('wizOaiKey')?.value || '').trim();
      if (wizKey) wbSetup._pendingOpenaiKey = wizKey;
    } else if (s === 3) {
      wbSetup.features = {
        ...wbSetup.features,
        sponsor: Boolean($('wizFeatSponsor')?.checked),
        extra_platforms: Boolean($('wizFeatExtra')?.checked),
        getnote: Boolean($('wizFeatGetnote')?.checked),
        feishu: Boolean($('wizFeatFeishu')?.checked),
        tikhub: false,
      };
    }
  };
  $('wizCloseBtn')?.addEventListener('click', () => dlg.close());
  $('wizBuilder')?.addEventListener('change', () => {
    const b = $('wizOaiBox');
    if (b) b.style.display = $('wizBuilder')?.value === 'openai_compat' ? 'flex' : 'none';
  });
  $('wizPrevBtn')?.addEventListener('click', () => { captureStep(); openSetupWizard(s - 1); });
  $('wizNextBtn')?.addEventListener('click', () => { captureStep(); openSetupWizard(s + 1); });
  $('wizFinishBtn')?.addEventListener('click', async () => {
    captureStep();
    try {
      const wizPayload = {
        workspace: wbSetup.bound_workspace || wbSetup.workspace || '',
        brand_name: wbSetup.brand_name,
        brand_sub: wbSetup.brand_sub,
        account_name: wbSetup.account_name,
        direction: wbSetup.direction,
        builder: wbSetup.builder,
        openai_base_url: wbSetup.openai_base_url || '',
        openai_model: wbSetup.openai_model || '',
        features: wbSetup.features,
      };
      if (wbSetup._pendingOpenaiKey) wizPayload.openai_api_key = wbSetup._pendingOpenaiKey;
      const res = await post('/api/setup/complete', wizPayload);
      delete wbSetup._pendingOpenaiKey;
      wbSetup.has_openai_key = Boolean(res?.has_openai_key ?? wbSetup.has_openai_key);
      wbSetup.setup_completed = true;
      if ($('brandLogo')) $('brandLogo').textContent = wbSetup.brand_name;
      if ($('brandSub')) $('brandSub').textContent = wbSetup.brand_sub;
      document.title = `${wbSetup.brand_name} · ${wbSetup.brand_sub}`;
      dlg.close();
      toast(res?.workspace_changed ? '配置已保存（新工作目录需重启生效）' : '配置已保存');
      await loadState({ force: true });
    } catch (err) {
      toast(err.message || '保存失败');
    }
  });
  if (!dlg.open) dlg.showModal();
}

const SHORTCUT_STORAGE_KEY = 'qc_wb_shortcuts_v3';
const SHORTCUT_LEGACY_V2_KEY = 'qc_wb_shortcuts_v2';
const SHORTCUT_SLOTS = [
  ...TABS.map((t, idx) => ({ id: t.id, label: t.label, desc: `#${idx + 1}`, group: 'tabs' })),
  { id: 'prevTab', label: '上一标签', desc: '左切', group: 'cycle' },
  { id: 'nextTab', label: '下一标签', desc: '右切', group: 'cycle' },
  { id: 'prevSubTab', label: '上一二级标签', desc: '左切', group: 'subcycle' },
  { id: 'nextSubTab', label: '下一二级标签', desc: '右切', group: 'subcycle' },
  { id: 'prevItem', label: '上一项', desc: '上切', group: 'itemcycle' },
  { id: 'nextItem', label: '下一项', desc: '下切', group: 'itemcycle' },
];
const DEFAULT_SHORTCUT_BINDINGS = {
  overview: 'Digit1',
  benchmarks: 'Digit2',
  topics: 'Digit3',
  studio: 'Digit4',
  lab: 'Digit5',
  sponsor: 'Digit6',
  prevTab: 'BracketLeft',
  nextTab: 'BracketRight',
  prevSubTab: 'KeyQ',
  nextSubTab: 'KeyE',
  prevItem: 'KeyW',
  nextItem: 'KeyS',
};
const MODIFIER_KEY_CODES = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Fn', 'OSLeft', 'OSRight'
]);
const RESERVED_SINGLE_CODES = new Set(['Space', 'ArrowLeft', 'ArrowRight', 'Enter', 'NumpadEnter', 'Backspace', 'Delete']);
const CODE_LABELS = {
  BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Minus: '-', Equal: '=', Backquote: '`',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Space: 'Space', PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home', End: 'End'
};

function sanitizeShortcutCombo(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const parts = s.split('+').map(p => p.trim()).filter(Boolean);
  if (!parts.length) return '';
  const code = parts[parts.length - 1];
  if (!code || MODIFIER_KEY_CODES.has(code) || code === 'Escape' || code === 'Tab') return '';
  const modSet = new Set(parts.slice(0, -1));
  if (modSet.has('Meta')) return '';
  const mods = ['Ctrl', 'Alt', 'Shift'].filter(m => modSet.has(m));
  if (!mods.length && RESERVED_SINGLE_CODES.has(code)) return '';
  return [...mods, code].join('+');
}

function loadShortcutConfig() {
  let parsed = null;
  let fromLegacyV2 = false;
  try {
    const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (raw) {
      parsed = JSON.parse(raw);
    } else {
      const legacy = localStorage.getItem(SHORTCUT_LEGACY_V2_KEY);
      if (legacy) {
        parsed = JSON.parse(legacy);
        fromLegacyV2 = true;
      }
    }
  } catch {}
  const directEnabled = parsed ? Boolean(parsed.directEnabled) : true;
  const origBindings = (parsed && typeof parsed.bindings === 'object' && parsed.bindings) || null;
  const rawBindings = fromLegacyV2 && origBindings ? { ...origBindings } : origBindings;
  if (fromLegacyV2 && rawBindings && sanitizeShortcutCombo(rawBindings.nextSubTab) === 'KeyW') {
    const usedInV2 = new Set(
      Object.entries(rawBindings)
        .filter(([k]) => k !== 'nextSubTab')
        .map(([, v]) => sanitizeShortcutCombo(v))
        .filter(Boolean)
    );
    if (!usedInV2.has('KeyE')) rawBindings.nextSubTab = 'KeyE';
  }
  const bindings = {};
  const used = new Set();
  const ordered = [
    ...SHORTCUT_SLOTS.filter(s => s.group !== 'tabs'),
    ...SHORTCUT_SLOTS.filter(s => s.group === 'tabs'),
  ];
  for (const slot of ordered) {
    const hasKey = rawBindings && Object.prototype.hasOwnProperty.call(rawBindings, slot.id);
    const val = sanitizeShortcutCombo(hasKey ? rawBindings[slot.id] : DEFAULT_SHORTCUT_BINDINGS[slot.id]);
    const isActiveSlot = slot.group !== 'tabs' || directEnabled;
    if (!isActiveSlot) {
      bindings[slot.id] = val;
    } else if (val && !used.has(val)) {
      bindings[slot.id] = val;
      used.add(val);
    } else {
      bindings[slot.id] = '';
    }
  }
  return {
    enabled: parsed ? parsed.enabled !== false : true,
    directEnabled,
    bindings,
  };
}

function saveShortcutConfig(cfg) {
  try { localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(cfg)); } catch {}
}

function formatCodeLabel(code) {
  if (!code) return '';
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`;
  return code;
}

function shortcutParts(combo) {
  const norm = sanitizeShortcutCombo(combo);
  if (!norm) return [];
  const parts = norm.split('+');
  const code = parts[parts.length - 1];
  const modNames = { Ctrl: 'Ctrl', Alt: 'Option', Shift: 'Shift' };
  return [...parts.slice(0, -1).map(m => modNames[m] || m), formatCodeLabel(code)];
}

function formatShortcutText(combo) {
  return shortcutParts(combo).join(' + ');
}

function renderShortcutCaps(combo) {
  const parts = shortcutParts(combo);
  if (!parts.length) return '未设置';
  return parts.map(p => `<kbd class="sc-kbd">${h(p)}</kbd>`).join('<span class="sc-kbd-sep">+</span>');
}

function eventToCombo(e) {
  if (!e?.code) return { error: '无法识别当前按键' };
  if (MODIFIER_KEY_CODES.has(e.code)) return { pending: true };
  if (e.code === 'Escape') return { cancel: true };
  if (e.metaKey) return { error: '⌘ 组合键为浏览器/系统快捷键，请改用单键、Option 或 Ctrl 组合' };
  if (e.code === 'Tab') return { error: 'Tab 键用于页面焦点与浏览器标签切换，不支持绑定' };
  const hasMod = e.ctrlKey || e.altKey || e.shiftKey;
  if (!hasMod) {
    if (e.code === 'Space' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      return { error: '空格与 ← / → 已用于作品审批视频播控，请改用其他按键或加修饰键' };
    }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      return { error: 'Enter 用于确认与表单操作，不支持设为单键快捷键' };
    }
    if (e.code === 'Backspace' || e.code === 'Delete') {
      return { error: 'Backspace / Delete 易误触，请点右侧「清空」或改用其他按键' };
    }
  }
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return { combo: [...mods, e.code].join('+') };
}

function eventModifierKey(e) {
  if (!e?.code || MODIFIER_KEY_CODES.has(e.code)) return '';
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, e.code].join('+');
}

function isTextInputElement(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const t = String(el.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color'].includes(t);
  }
  return false;
}

let shortcutConfig = loadShortcutConfig();
let shortcutDraft = null;
let recordingScId = '';
let shortcutModalMsg = null;
let suppressModalCancelUntil = 0;

const UNIFIED_HANGHAI_DATE = '2026-12-10T00:00:00+00:00';

const savedUI = (() => {
  try { return JSON.parse(localStorage.getItem('qc_wb_ui_v1') || '{}') || {}; } catch { return {}; }
})();

let state = null;
let tab = savedUI.tab || localStorage.getItem('qc_wb_tab') || 'overview';
if (tab === 'radar') tab = 'benchmarks';
if (tab === 'dissect') tab = 'topics';
if (!TABS.some(t => t.id === tab)) tab = 'overview';

let heroEpId = savedUI.heroEpId || '';
let studioEpKey = savedUI.studioEpKey || '';
let safeZoneOn = Boolean(savedUI.safeZoneOn);
let coverSafeOn = savedUI.coverSafeOn === undefined ? true : Boolean(savedUI.coverSafeOn);
let duelBatch = Math.max(0, Number(savedUI.duelBatch) || 0);
let pushUI = null; // 四端预填进度：{folder, status:'running'|'done'|'failed', text, pct, error}
let pubAutoSyncTimer = 0;
let pubSettingsSaveTimer = 0;
let pubMetaState = { status: 'synced', error: '', epKey: '', dirty: false }; // synced | dirty | saving | error
let pubSchedDraft = null; // { epKey, enabled, date, baseTime, jitter, autoSubmit, forceReplace, declaration, enableOriginal, xhsAiNote, wxHideLocation, biliPartition, platforms:{xhs,dy,wx,bili}, rolled:{xhs,dy,wx,bili}, sig }
let radarSub = ['gallery', 'creators', 'study'].includes(savedUI.radarSub) ? savedUI.radarSub : 'gallery';
let radarScope = savedUI.radarScope || 'all';
let activeBmId = savedUI.activeBmId || '';
let radarQuery = savedUI.radarQuery || '';
let radarSort = (savedUI.sortVer === 3 && ['collected_desc', 'published_desc', 'likes_desc'].includes(savedUI.radarSort)) ? savedUI.radarSort : 'collected_desc';
let radarView = ['list', 'card'].includes(savedUI.radarView) ? savedUI.radarView : (localStorage.getItem('qc_radar_view') || 'list');
let radarPageSize = [10, 20, 50].includes(Number(savedUI.radarPageSize)) ? Number(savedUI.radarPageSize) : (Number(localStorage.getItem('qc_radar_ps')) || 20);
let radarPage = Math.max(1, Number(savedUI.radarPage) || 1);
let studyScope = savedUI.studyScope || 'all';
let studyQuery = savedUI.studyQuery || '';
let studySort = ['study_desc', 'published_desc', 'likes_desc'].includes(savedUI.studySort) ? savedUI.studySort : 'study_desc';
let studyView = ['list', 'card'].includes(savedUI.studyView) ? savedUI.studyView : 'list';
let studyPageSize = [10, 20, 50].includes(Number(savedUI.studyPageSize)) ? Number(savedUI.studyPageSize) : 20;
let studyPage = Math.max(1, Number(savedUI.studyPage) || 1);
const expandedStudyIds = new Set();
let studyModalMatId = '';
let creatorScope = savedUI.creatorScope || 'all';
let creatorQuery = savedUI.creatorQuery || '';
let creatorSort = ['collected_desc', 'published_desc', 'likes_desc', 'fans_desc'].includes(savedUI.creatorSort) ? savedUI.creatorSort : 'collected_desc';
let creatorView = ['list', 'card'].includes(savedUI.creatorView) ? savedUI.creatorView : (localStorage.getItem('qc_creator_view') || 'card');
let creatorPageSize = [10, 20, 50].includes(Number(savedUI.creatorPageSize)) ? Number(savedUI.creatorPageSize) : (Number(localStorage.getItem('qc_creator_ps')) || 20);
let creatorPage = Math.max(1, Number(savedUI.creatorPage) || 1);
let isComposingSearch = false;
let predictingVid = '';
let predRetraining = false;
let impTarget = 'material';
let impTargetManual = false;
let impScopeManual = false;
let impClassifyTimer = null;
let impClassifySeq = 0;
let topicSub = ['library', 'cocreate', 'used', 'compare'].includes(savedUI.topicSub) ? savedUI.topicSub : 'library';
let topicPoolMode = ['keywords', 'library'].includes(savedUI.topicPoolMode) ? savedUI.topicPoolMode : 'keywords';
let activeCocreateId = savedUI.activeCocreateId || '';
let ccPoolQuery = '';
let ccBusyStep = '';
let ccFollowupDraft = '';
let ccSaveTimer = null;
let ccDirty = false;
let topicLibView = ['list', 'card'].includes(savedUI.topicLibView) ? savedUI.topicLibView : 'list';
let usedLibView = ['list', 'card'].includes(savedUI.usedLibView) ? savedUI.usedLibView : 'list';
const expandedKwGroups = new Set();
let topicLibScope = savedUI.topicLibScope || 'all';
let usedOriginFilter = ['all', 'benchmark', 'self'].includes(savedUI.usedOriginFilter) ? savedUI.usedOriginFilter : 'all';
let topicLibSort = (savedUI.sortVer === 3 && ['created_desc', 'published_desc', 'likes_desc'].includes(savedUI.topicLibSort)) ? savedUI.topicLibSort : 'created_desc';
let kwSort = (savedUI.kwSortVer === 2 && ['smart_multi', 'count_desc', 'created_desc', 'kw_az'].includes(savedUI.kwSort)) ? savedUI.kwSort : 'smart_multi';
let topicLibQuery = savedUI.topicLibQuery || '';
let activeTopicId = savedUI.activeTopicId || '';
let uploadingBm = false;
let downloadingTopicId = '';
let extractingMatId = '';
let reportingTopicId = '';
let hookLoopOn = true;
let hookRate = 1;
let lastTopicVideoId = 'bmVideo';
const expandedAnalysisIds = new Set();
let activeDiagVid = savedUI.activeDiagVid || '';
let labPlat = ['xhs', 'dy', 'wx'].includes(savedUI.labPlat) ? savedUI.labPlat : 'xhs';
let labBase = ['all', 'tpl', 'active'].includes(savedUI.labBase) ? savedUI.labBase : 'all';
let labRange = ['all', '30d', '7d'].includes(savedUI.labRange) ? savedUI.labRange : 'all';
let labBoardPlat = ['all', 'dy', 'xhs', 'wx', 'gzh', 'x'].includes(savedUI.labBoardPlat) ? savedUI.labBoardPlat : 'all';
let labCat = typeof savedUI.labCat === 'string' ? savedUI.labCat : 'all';
let labSort = ['date', 'views', 'fans', 'interact'].includes(savedUI.labSort) ? savedUI.labSort : 'date';
let studioSub = savedUI.studioSub === 'article' ? 'article' : 'video';
let articlesData = null;
let articlesLoading = false;
let articleStageView = 'draft'; // 'draft' (02_待发) | 'scheduled' (03_已定时)
let articleChannelFilter = 'all'; // 'all' | 'gzh' | 'xhs_dy' | 'x'
let activeArticleKey = '';
let activeArticleDoc = null;
let articleMidTab = 'edit'; // 'edit' | 'cover'
let articleShowXSync = false;
let articleNavOpen = true;
let articleBusy = false;
let lastLatestPubId = savedUI.lastLatestPubId || '';
let briefDraft = '';
let briefResult = null;
let quoteNet = 1500;
let quoteRebate = 30;
let posterTheme = savedUI.posterTheme === 'dark' ? 'dark' : 'light'; // 统一白色卡片默认
let reportVid = savedUI.reportVid || '视频5';
let clientReport = null;
let dissectingId = '';
let toastTimer;
let serverOnline = true;
let serverLastCheck = '';
let lastDataRevision = '';
let aiTesting = false;
let metricsRefreshing = false;
const XHS_SEARCH_COOLDOWN_MS = 3000;
let xhsSearchWin = null;
let lastXhsSearchAt = 0;
let briefingRunning = false;
let seenBriefingId = localStorage.getItem('qc_seen_briefing_id') || '';

function saveUIState() {
  try {
    localStorage.setItem('qc_wb_tab', tab);
    localStorage.setItem('qc_wb_ui_v1', JSON.stringify({
      tab, heroEpId, studioEpKey, prepEpKey, safeZoneOn, coverSafeOn, duelBatch,
      radarSub, radarScope, activeBmId, activeTopicId, radarQuery, radarSort, radarView, radarPageSize, radarPage,
      studyScope, studyQuery, studySort, studyView, studyPageSize, studyPage,
      creatorScope, creatorQuery, creatorSort, creatorView, creatorPageSize, creatorPage,
      topicSub, topicPoolMode, activeCocreateId, topicLibView, usedLibView, topicLibScope, usedOriginFilter, topicLibSort, kwSort, topicLibQuery, sortVer: 3, kwSortVer: 2,
      activeDiagVid, labPlat, labBase, labRange, labBoardPlat, labCat, labSort, studioSub, lastLatestPubId, posterTheme, reportVid
    }));
  } catch {}
}

function toast(msg, ms = 3600, tone = '') {
  const el = $('toast');
  if (!el) return;
  const isErr = tone === 'error' || /(?:失败|报错|请先|请至少|不可|错误|异常|不支持|为空|过长)/.test(String(msg || ''));
  el.className = `toast${isErr ? ' error' : ''}`;
  el.textContent = msg;
  el.style.display = 'block';
  if (typeof el.showPopover === 'function') {
    try { if (el.matches(':popover-open')) el.hidePopover(); } catch {}
    try { el.showPopover(); } catch {}
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (typeof el.hidePopover === 'function') {
      try { el.hidePopover(); } catch {}
    }
    el.style.display = 'none';
  }, ms);
}

async function post(url, body) {
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': window.WORKBENCH_TOKEN },
      body: JSON.stringify(body || {})
    });
  } catch {
    serverOnline = false;
    renderHeader();
    throw new Error('工作台常驻服务未连接，请检查 :18520');
  }
  serverOnline = true;
  const d = await r.json();
  if (!r.ok) {
    if (r.status === 403 && d.error === '请在工作台页面操作') {
      toast('服务刚重启，正在自动刷新页面令牌…', 2500);
      setTimeout(() => window.location.reload(), 600);
    }
    const err = new Error(d.error || '请求失败');
    if (d.can_force) err.canForce = true;
    throw err;
  }
  return d;
}

async function pollTask(taskId, label) {
  toast(`${label}已启动，后台执行中…`, 10000);
  for (let i = 0; i < 180; i++) {
    await new Promise(res => setTimeout(res, 1500));
    let r;
    try {
      r = await fetch(`/api/task/${encodeURIComponent(taskId)}`, { cache: 'no-store' });
    } catch {
      serverOnline = false;
      renderHeader();
      continue;
    }
    if (r.status === 404) throw new Error('任务状态已失效，请刷新查看');
    if (!r.ok) continue;
    serverOnline = true;
    const t = await r.json();
    if (t.status === 'done' || t.status === 'completed' || t.status === 'success' || t.status === 'partial') {
      await loadState();
      toast(t.status === 'partial' ? `${label}部分完成` : `${label}完成`, 4200);
      return t;
    }
    if (t.status === 'failed' || t.status === 'error') {
      await loadState();
      throw new Error(t.error || `${label}失败`);
    }
  }
  toast(`${label}仍在后台运行，稍后点刷新查看`);
}

const sleep = ms => new Promise(res => setTimeout(res, ms));
const fmtPushTime = iso => (iso ? String(iso).slice(5, 16).replace('T', ' ') : '');

// 作品审批只关心「还没发布」的作品：生产中 + 待发布
function activeEpisodes() {
  return allEpisodes().filter(ep => ep.stage !== 'published').sort((a, b) => (a.num || 0) - (b.num || 0));
}

function paintPush() {
  const wrap = $('pushWrap');
  if (!wrap) return;
  const ep = activeEpisodes().find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || activeEpisodes()[0];
  if (!ep) return;
  const P = pushUI && pushUI.folder === ep.folder_name ? pushUI : null;
  const fill = wrap.querySelector('.pb-fill');
  if (P?.status === 'running' && fill) {
    fill.style.width = `${P.pct}%`;
    const txt = wrap.querySelector('.pb-txt');
    if (txt) txt.textContent = `${P.text} · ${P.pct}%`;
    return;
  }
  wrap.innerHTML = pushWrapHtml(ep);
}

async function watchPushTask(taskId, folder) {
  for (let i = 0; i < 1200; i++) {
    await sleep(700);
    let t;
    try {
      const r = await fetch(`/api/task/${encodeURIComponent(taskId)}`, { cache: 'no-store' });
      if (r.status === 404) throw new Error('任务状态已失效，请刷新查看');
      if (!r.ok) continue;
      t = await r.json();
    } catch (e) {
      if (String(e.message).includes('失效')) { pushUI = { ...(pushUI || { folder }), status: 'failed', error: e.message }; paintPush(); return; }
      continue;
    }
    if (!pushUI || pushUI.folder !== folder) pushUI = { folder, status: 'running', text: '', pct: 0 };
    if (t.progress) pushUI.text = t.progress;
    if (t.progress_pct != null) pushUI.pct = t.progress_pct;
    if (t.status === 'queued' || t.status === 'running') {
      paintPush();
      if (document.hidden) await sleep(1500);
      continue;
    }
    if (t.status === 'failed' || t.status === 'error') {
      pushUI = { ...pushUI, status: 'failed', error: t.error || '推送失败' };
      await loadState();
      toast(`四端预填失败：${pushUI.error}`, 6000, 'error');
      return;
    }
    if (t.status !== 'success' && t.status !== 'partial') {
      pushUI = { ...pushUI, status: 'failed', error: t.error || `异常状态：${t.status}` };
      await loadState();
      toast(`四端预填异常：${pushUI.error}`, 6000, 'error');
      return;
    }
    const res = t.result || {};
    const rows = Array.isArray(res.results) ? res.results : [];
    const schedCnt = rows.filter(r => r.status === 'scheduled').length;
    const pureOkCnt = rows.filter(r => r.status === 'ok').length;
    const errRows = rows.filter(r => r.status === 'error' || r.status === 'login_required');
    const warnRows = rows.filter(r => r.status === 'warning' || r.status === 'draft_exists');
    const goodCnt = schedCnt + pureOkCnt;
    const hasProblem = errRows.length > 0 || warnRows.length > 0;
    if (rows.length && goodCnt === 0) {
      const detail = [...errRows, ...warnRows]
        .map(r => `${r.label || r.platform}：${humanizePrefillMsg(String(r.message || r.status).slice(0, 120), '')}`)
        .join('；');
      pushUI = { ...pushUI, status: 'failed', pct: 0, error: detail || '各端均未成功，请核对' };
      paintPush();
      await loadState();
      toast(`发布未成功（失败 ${errRows.length} · 待核 ${warnRows.length}）`, 6500, 'error');
      return;
    }
    if (hasProblem) {
      pushUI = null;
      await loadState();
      const parts = [];
      if (schedCnt) parts.push(`定时 ${schedCnt}`);
      if (pureOkCnt) parts.push(`已填 ${pureOkCnt}`);
      if (errRows.length) parts.push(`失败 ${errRows.length}`);
      if (warnRows.length) parts.push(`待核 ${warnRows.length}`);
      toast(`部分完成：${parts.join(' · ')}`, 6000, errRows.length ? 'error' : undefined);
      return;
    }
    pushUI = { ...pushUI, status: 'done', pct: 100 };
    paintPush();
    await sleep(900);
    pushUI = null;
    await loadState();
    const summary = rows.length
      ? (schedCnt === rows.length ? `已提交 ${schedCnt}/${rows.length} 端定时发布` : `已填齐 ${goodCnt}/${rows.length} 端`)
      : '处理完成';
    toast(summary, 3800);
    return;
  }
  toast('预填仍在后台运行，稍后刷新查看', 5200);
}

function resumePushIfRunning() {
  const t = (state?.tasks || []).find(x => x.kind === 'publish_prefill' && (x.status === 'queued' || x.status === 'running'));
  if (!t || (pushUI && pushUI.status === 'running')) return;
  const folder = t.payload?.folder_name || '';
  pushUI = { folder, status: 'running', text: t.progress || '预填进行中…', pct: t.progress_pct || 0 };
  watchPushTask(t.id, folder).catch(() => {});
}

function allEpisodes() {
  const ready = state?.pipeline?.ready || [];
  const producing = state?.pipeline?.producing || [];
  const pub = state?.pipeline?.published || [];
  return [...ready, ...producing, ...pub];
}

// 手机信息流的对比封面：取「最近采集入库」的对标作品（采集到新笔记就自动换新），不再固定用高赞老封面
function viralFeedPool() {
  const seen = new Set();
  return [...(state?.materials || [])]
    .filter(m => m.cover_url)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .filter(m => (seen.has(m.cover_url) ? false : (seen.add(m.cover_url), true)))
    .slice(0, 40);
}

function collectKey(m) {
  if (m.source === '航海万赞库') return UNIFIED_HANGHAI_DATE;
  return String(m.created_at || '');
}

function collectLabel(m) {
  if (m.source === '航海万赞库') return '2026-12-10 航海';
  const s = String(m.created_at || '');
  return s ? s.slice(0, 10) + ' 自采' : '—';
}

function creatorCollectKey(c) {
  if (c.source === '航海对标账号') return UNIFIED_HANGHAI_DATE;
  if (c.source === '个人实测') return '2026-12-15T00:00:00+00:00';
  return String(c.captured_at || c.updated_at || '');
}

function creatorCollectLabel(c) {
  if (c.source === '航海对标账号') return { text: '2026-12-10 航海', cls: '' };
  if (c.source === '个人实测') return { text: '2026-12-15 实测', cls: 'blue' };
  const s = String(c.captured_at || c.updated_at || '');
  return { text: s ? s.slice(0, 10) + ' 自采' : '自采', cls: 'green' };
}

function fmtCheckTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

async function probeServerHealth({ reloadOnRecover = false, notify = false } = {}) {
  const wasOnline = serverOnline;
  let tm = null;
  try {
    const ctrl = new AbortController();
    tm = setTimeout(() => ctrl.abort(), 3000);
    const r = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) throw new Error('服务响应异常');
    const d = await r.json();
    if (!d?.ok) throw new Error('服务状态异常');
    serverOnline = true;
    serverLastCheck = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    if ((!wasOnline || !state) && reloadOnRecover) {
      await loadState();
      if (notify) toast('常驻服 :18520 已恢复连接');
      return true;
    }
    const rev = String(d?.data_revision || '');
    const studioPlaying = Boolean($('studioVideo') && !$('studioVideo').paused && !$('studioVideo').ended);
    const uiBusy = Boolean(tab === 'articles' || $('modal')?.open || $('confirmDlg')?.open || $('videoDlg')?.open || isComposingSearch || isAnyInputFocused() || studioPlaying);
    if (reloadOnRecover && rev && lastDataRevision && rev !== lastDataRevision && !uiBusy) {
      await loadState();
      if (!lastDataRevision) lastDataRevision = rev;
      return true;
    }
    if (rev && !lastDataRevision) lastDataRevision = rev;
    if (!wasOnline || notify) renderHeader();
    if (notify) toast('常驻服 :18520 连接正常');
    return true;
  } catch {
    serverOnline = false;
    renderHeader();
    if (notify) toast('常驻服 :18520 未连接，请检查 launchd 服务', 4200, 'error');
    return false;
  } finally {
    if (tm) clearTimeout(tm);
  }
}

async function loadState(opts = {}) {
  const reqSeq = ++_stateReqSeq;
  const forceFull = Boolean(opts && opts.force);
  const fetchHeaders = {};
  if (!forceFull && state !== null && lastDataRevision) {
    fetchHeaders['If-None-Match'] = `"${lastDataRevision}"`;
  }
  let r;
  try {
    r = await fetch('/api/state', { cache: 'no-store', headers: fetchHeaders });
  } catch {
    if (reqSeq !== _stateReqSeq) return;
    serverOnline = false;
    renderHeader();
    throw new Error('工作台服务未连接');
  }
  if (r.status === 304) {
    if (reqSeq !== _stateReqSeq) return;
    serverOnline = true;
    serverLastCheck = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return;
  }
  if (!r.ok) {
    if (reqSeq !== _stateReqSeq) return;
    serverOnline = false;
    renderHeader();
    throw new Error('工作台服务未连接');
  }
  const nextState = await r.json();
  if (reqSeq !== _stateReqSeq) return;
  serverOnline = true;
  serverLastCheck = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  state = nextState;
  if (Array.isArray(state?.config?.scopes) && state.config.scopes.length) wbSetup.scopes = state.config.scopes;
  if (state?.data_revision) lastDataRevision = String(state.data_revision);
  if (!briefDraft) briefDraft = state.sample_brief || '';
  if (!briefResult && state.sample_brief_analysis) briefResult = state.sample_brief_analysis;
  if (!clientReport) {
    clientReport = state.client_report;
    if (!reportVid && clientReport?.video_id) reportVid = clientReport.video_id;
  }
  const eps = activeEpisodes();
  const pubVids = state.dashboard?.videos || [];
  const latestPubId = pubVids[0]?.id || '';
  const hasNewPublished = Boolean(
    latestPubId && (
      (lastLatestPubId && latestPubId !== lastLatestPubId)
      || (!lastLatestPubId && pubVids[0]?.pending_collect && heroEpId !== latestPubId)
    )
  );
  if (hasNewPublished) {
    heroEpId = latestPubId;
    activeDiagVid = latestPubId;
  }
  if (latestPubId) lastLatestPubId = latestPubId;
  if ((!heroEpId || !pubVids.some(v => v.id === heroEpId)) && pubVids.length) heroEpId = pubVids[0].id;
  if (!studioEpKey || !eps.some(ep => `${ep.stage}:${ep.folder_name}` === studioEpKey)) {
    studioEpKey = eps.length ? `${eps[0].stage}:${eps[0].folder_name}` : '';
  }
  if ((!activeBmId || !(state.benchmarks || []).some(b => b.id === activeBmId)) && (state.benchmarks || []).length) {
    activeBmId = state.benchmarks[0].id;
  }
  if ((!activeDiagVid || !pubVids.some(v => v.id === activeDiagVid)) && pubVids.length) activeDiagVid = pubVids[0].id;
  if (tab === 'sponsor' && reportVid && clientReport?.video_id !== reportVid) {
    try { clientReport = await post('/api/report', { video_id: reportVid }); } catch {}
  }
  render();
  resumePushIfRunning();
}

function renderHeader() {
  const pendingReviewCnt = (state?.pipeline?.producing || [])
    .filter(ep => !ep.scheduled_publish_at && !ep.prefill_at && Boolean(ep.assets?.video)).length;
  const topNavHtml = activeTabs().map(t => {
    const combo = (shortcutConfig.enabled && shortcutConfig.directEnabled) ? shortcutConfig.bindings[t.id] : '';
    const scLabel = combo ? formatShortcutText(combo) : '';
    const tip = scLabel ? `${t.label}（快捷键：${scLabel}）` : t.label;
    return `
      <button data-tab="${t.id}" class="${tab === t.id ? 'active' : ''}" title="${h(tip)}">
        ${t.label}${t.id === 'studio' && pendingReviewCnt ? '<span class="nav-dot"></span>' : ''}
      </button>
    `;
  }).join('');

  const srvHtml = serverOnline
    ? `<button class="st-chip btn-chip" data-action="check-server" title="${h(`本地服务运行正常（最近探活 ${serverLastCheck || '刚刚'}）；点击立即重测`)}"><i class="st-dot"></i>服务在线</button>`
    : `<button class="st-chip btn-chip is-err" data-action="check-server" title="本地服务未响应，点击重测"><i class="st-dot err"></i>服务已断开</button>`;

  const ai = state?.ai || {};
  const aiLast = ai.last_test || null;
  const aiLabel = ai.label || 'CodeBuddy CLI';
  const aiShort = aiLabel.replace(/\s*CLI$/i, '');
  let aiDotCls = 'muted';
  let aiChipCls = '';
  let aiText = `${aiShort} · 待测连`;
  let aiTitle = `已检测到本机 ${aiLabel}，点击发起真实连通测试`;
  if (!state) {
    aiText = `${aiShort} · 待连接`;
    aiTitle = '等待工作台服务响应后读取引擎状态';
  } else if (!ai.installed) {
    aiDotCls = 'err';
    aiChipCls = 'is-err';
    aiText = `${aiShort} · 未安装`;
    aiTitle = ai.message || `未检测到本机 ${aiLabel}`;
  } else if (aiTesting) {
    aiDotCls = 'amber';
    aiText = `${aiShort} · 测连中…`;
    aiTitle = `正在测试 ${aiLabel} 真实授权与响应…`;
  } else if (aiLast?.status === 'success') {
    aiDotCls = '';
    aiText = `${aiShort} · 已连通`;
    const when = fmtCheckTime(aiLast.checked_at);
    aiTitle = `${aiLabel} 正常可用${when ? `（最近验证 ${when}）` : ''}；点击重新测试连接`;
  } else if (aiLast?.status === 'failed') {
    aiDotCls = 'err';
    aiChipCls = 'is-err';
    aiText = `${aiShort} · 未连通`;
    const when = fmtCheckTime(aiLast.checked_at);
    aiTitle = `${aiLabel} 连接异常${when ? `（${when}）` : ''}：${aiLast.message || '请检查登录状态'}；点击重试`;
  }
  const aiHtml = `<button class="st-chip btn-chip ${aiChipCls}" data-action="test-ai" ${aiTesting ? 'disabled' : ''} title="${h(aiTitle)}"><i class="st-dot ${aiDotCls}"></i>${h(aiText)}</button>`;

  const activeRefreshTask = (state?.tasks || []).some(t => t.kind === 'metrics_refresh' && (t.status === 'queued' || t.status === 'running'));
  const isRefreshing = metricsRefreshing || activeRefreshTask;
  const collectedAt = state?.dashboard?.collected_at || '';
  const syncTitle = collectedAt
    ? `启动 ego lite 采集后台数据（默认四端，可单选平台｜上次采集：${collectedAt}）`
    : '启动 ego lite 采集后台数据（默认四端，可单选平台）';
  const syncIco = `<svg class="st-ico ${isRefreshing ? 'spin' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;
  const syncHtml = `<button class="st-chip btn-chip action-chip" data-action="refresh-metrics" ${isRefreshing ? 'disabled' : ''} title="${h(syncTitle)}">${syncIco}${isRefreshing ? '采集中…' : '采集数据'}</button>`;

  const sched = state?.metrics_schedule || {};
  const schedOn = sched.enabled !== false;
  const schedTimes = Array.isArray(sched.times) && sched.times.length ? sched.times : ['10:10', '22:10'];
  const clockIco = `<svg class="st-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>`;
  const lastRunTxt = sched.last_run_at ? `｜上次：${fmtCheckTime(sched.last_run_at)}（${sched.last_status === 'failed' ? '未完成' : '成功'}）` : '';
  const schedTitle = schedOn
    ? `工作台自动采集已开启（${schedTimes.join(' / ')}）${sched.next_run?.label ? `｜下次：${sched.next_run.label}` : ''}${lastRunTxt}；点击修改时段或开关`
    : `工作台自动采集已关闭（仅手动点击采集）${lastRunTxt}；点击设置并开启`;
  const schedHtml = `<button class="st-chip btn-chip ${schedOn ? '' : 'is-warn'}" data-action="open-schedule-modal" title="${h(schedTitle)}"><i class="st-dot ${schedOn ? '' : 'muted'}"></i>${clockIco}${schedOn ? h(schedTimes.join(' · ')) : '定时已关'}</button>`;

  const statusPillsHtml = `${srvHtml}${aiHtml}<span class="st-sep" aria-hidden="true"></span>${syncHtml}${schedHtml}`;
  const headerSig = topNavHtml + '||' + statusPillsHtml;
  if (headerSig === _lastHeaderSig) return;
  _lastHeaderSig = headerSig;
  if ($('topNav')) $('topNav').innerHTML = topNavHtml;
  if ($('statusPills')) $('statusPills').innerHTML = statusPillsHtml;
}

const PLAT_META = {
  xhs: { name: '小红书', icon: '/icons/xhs.png', color: '#ff2442', sub: '已开通运营' },
  dy:  { name: '抖音',   icon: '/icons/dy.png',  color: '#18181b', sub: '已开通运营' },
  wx:  { name: '视频号', icon: '/icons/wx.svg',  color: '#f28c28', sub: '已开通运营' },
  gzh: { name: '公众号', icon: '/icons/gzh.svg', color: '#07c160', sub: '已开通运营' },
  x:   { name: 'Twitter',icon: '/icons/x.svg',   color: '#0f1419', sub: '已开通运营' },
  yt:  { name: 'YouTube',icon: '/icons/yt.svg',  color: '#ff0033', sub: '暂未开通' }
};

const OV_PLAT_KEYS = ['xhs', 'dy', 'wx', 'gzh', 'x'];
const OV_PLATS_STORAGE_KEY = 'qc_ov_plats_v2';
const DEFAULT_OV_PLATS = { xhs: true, dy: true, wx: true, gzh: true, x: true };

function loadOvPlatforms() {
  try {
    const raw = JSON.parse(localStorage.getItem(OV_PLATS_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const merged = {};
      for (const k of OV_PLAT_KEYS) {
        merged[k] = typeof raw[k] === 'boolean' ? raw[k] : DEFAULT_OV_PLATS[k];
      }
      if (OV_PLAT_KEYS.some(k => merged[k])) return merged;
    }
  } catch {}
  return { ...DEFAULT_OV_PLATS };
}

let ovPlats = loadOvPlatforms();

function saveOvPlatforms(next) {
  ovPlats = next;
  try { localStorage.setItem(OV_PLATS_STORAGE_KEY, JSON.stringify(ovPlats)); } catch {}
}

function isOvPlatOn(key) {
  if (key === 'yt' && !wbSetup.features?.extra_platforms) return false;
  return Boolean(ovPlats[key]);
}

let settingsModalTab = 'platforms';

function buildSettingsModalHeader() {
  return `
    <div class="modal-head"><h3>工作台设置</h3><button type="button" class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="settings-tabs" role="tablist">
      <button type="button" class="settings-tab ${settingsModalTab === 'general' ? 'active' : ''}" data-action="switch-settings-tab" data-settings-tab="general">通用与引擎</button>
      <button type="button" class="settings-tab ${settingsModalTab === 'platforms' ? 'active' : ''}" data-action="switch-settings-tab" data-settings-tab="platforms">大屏平台</button>
      <button type="button" class="settings-tab ${settingsModalTab === 'shortcuts' ? 'active' : ''}" data-action="switch-settings-tab" data-settings-tab="shortcuts">快捷键</button>
    </div>
  `;
}

function buildGeneralSettingsTabHtml() {
  const f = wbSetup.features || {};
  const b = wbSetup.builder || 'none';
  const showOai = b === 'openai_compat';
  const keyPh = wbSetup.has_openai_key ? '已配置（留空保持不变）' : 'sk-...';
  return `
    ${buildSettingsModalHeader()}
    <div class="settings-body">
      <div class="wb-form-stack">
        <div class="wb-sec-title">目录位置</div>
        <div class="wb-field"><span>代码目录</span><div class="wb-readonly">${h(wbSetup.repo_root || '—')}</div></div>
        <label class="wb-field"><span>绑定工作目录</span><input id="setWorkspace" class="wb-input" value="${h(wbSetup.bound_workspace || wbSetup.workspace || '')}"></label>
        <div class="wb-field"><span>数据目录 / 数据库</span><div class="wb-readonly">${h(wbSetup.db_path || wbSetup.data_root || '—')}</div></div>

        <div class="wb-sec-title">品牌与账号</div>
        <div class="wb-form-row2">
          <label class="wb-field"><span>品牌简称</span><input id="setBrandName" class="wb-input" value="${h(wbSetup.brand_name || '')}"></label>
          <label class="wb-field"><span>副标题</span><input id="setBrandSub" class="wb-input" value="${h(wbSetup.brand_sub || '')}"></label>
        </div>
        <label class="wb-field"><span>主账号名称</span><input id="setAccountName" class="wb-input" value="${h(wbSetup.account_name || '')}"></label>
        <label class="wb-field"><span>账号方向</span><textarea id="setDirection" class="wb-textarea" rows="3">${h(wbSetup.direction || '')}</textarea></label>

        <div class="wb-sec-title">AI 引擎</div>
        <label class="wb-field"><span>当前引擎</span>
          <select id="setBuilder" class="wb-select">
            <option value="none" ${b === 'none' ? 'selected' : ''}>离线规则模式</option>
            <option value="openai_compat" ${b === 'openai_compat' ? 'selected' : ''}>OpenAI 兼容 API</option>
            <option value="codebuddy" ${b === 'codebuddy' ? 'selected' : ''}>CodeBuddy CLI</option>
            <option value="codex" ${b === 'codex' ? 'selected' : ''}>Codex CLI</option>
            <option value="workbuddy" ${b === 'workbuddy' ? 'selected' : ''}>WorkBuddy</option>
          </select>
        </label>
        <div id="setOaiBox" class="wb-oai-box" style="display:${showOai ? 'flex' : 'none'}">
          <label class="wb-field"><span>接口地址（Base URL）</span><input id="setOaiUrl" class="wb-input" value="${h(wbSetup.openai_base_url || '')}" placeholder="https://api.deepseek.com/v1"></label>
          <div class="wb-form-row2">
            <label class="wb-field"><span>模型名称</span><input id="setOaiModel" class="wb-input" value="${h(wbSetup.openai_model || '')}" placeholder="deepseek-chat"></label>
            <label class="wb-field"><span>API Key</span><input id="setOaiKey" class="wb-input" type="password" autocomplete="off" placeholder="${h(keyPh)}"></label>
          </div>
        </div>

        <div class="wb-sec-title">可选模块</div>
        <div class="wb-feat-grid">
          <label class="wb-feat-card"><span>商单引擎</span><input type="checkbox" id="setFeatSponsor" ${f.sponsor ? 'checked' : ''}></label>
          <label class="wb-feat-card"><span>海外占位（X / YouTube）</span><input type="checkbox" id="setFeatExtra" ${f.extra_platforms ? 'checked' : ''}></label>
          <label class="wb-feat-card"><span>Get笔记逐字稿</span><input type="checkbox" id="setFeatGetnote" ${f.getnote ? 'checked' : ''}></label>
          <label class="wb-feat-card"><span>飞书素材拉取</span><input type="checkbox" id="setFeatFeishu" ${f.feishu ? 'checked' : ''}></label>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-sm" data-action="reopen-setup-wizard">重开向导</button>
      <div style="flex:1"></div>
      <button type="button" class="btn btn-sm primary" data-action="save-general-settings">保存设置</button>
    </div>
  `;
}

function bindGeneralSettingsEvents() {
  const sel = $('setBuilder');
  const box = $('setOaiBox');
  if (sel && box) {
    sel.addEventListener('change', () => {
      box.style.display = sel.value === 'openai_compat' ? 'flex' : 'none';
    });
  }
}

function buildOvPlatformsTabHtml() {
  return `
    ${buildSettingsModalHeader()}
    <div class="settings-body">
      <div id="ovPlatToggleGrid" class="plat-toggle-grid">
        ${OV_PLAT_KEYS.map(k => {
          const m = PLAT_META[k];
          return `<label class="plat-toggle-card">
            <div class="plat-toggle-left">
              ${platLogo(k, 'plat-logo')}
              <div class="plat-toggle-info">
                <div class="plat-toggle-name">${h(m.name)}</div>
                <div class="plat-toggle-sub">${h(m.sub || '')}</div>
              </div>
            </div>
            <input type="checkbox" data-ov-plat="${k}" ${isOvPlatOn(k) ? 'checked' : ''}>
          </label>`;
        }).join('')}
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-sm" data-action="reset-ov-platforms">恢复默认</button>
      <div style="flex:1"></div>
      <button type="button" class="btn btn-sm" data-action="close-modal">完成</button>
    </div>
  `;
}

function bindOvPlatformsToggleEvents() {
  const box = $('ovPlatToggleGrid');
  if (!box) return;
  box.addEventListener('change', e => {
    const inp = e.target?.closest?.('input[data-ov-plat]');
    if (!inp) return;
    const next = {};
    box.querySelectorAll('input[data-ov-plat]').forEach(el => {
      next[el.dataset.ovPlat] = Boolean(el.checked);
    });
    if (!OV_PLAT_KEYS.some(k => next[k])) {
      inp.checked = true;
      toast('请至少保留 1 个显示平台', 3600, 'err');
      return;
    }
    saveOvPlatforms(next);
    render();
  });
}

function renderSettingsModal() {
  const dlg = $('modal');
  if (!dlg) return;
  const html = settingsModalTab === 'general'
    ? buildGeneralSettingsTabHtml()
    : (settingsModalTab === 'shortcuts' ? buildShortcutsModalHtml() : buildOvPlatformsTabHtml());
  if (!dlg.open) {
    openModal(html);
  } else {
    dlg.innerHTML = `<div class="modal-box">${html}</div>`;
  }
  if (settingsModalTab === 'platforms') bindOvPlatformsToggleEvents();
  if (settingsModalTab === 'general') bindGeneralSettingsEvents();
}

function openSettingsModal(tab = 'general') {
  settingsModalTab = tab;
  shortcutDraft = {
    enabled: shortcutConfig.enabled !== false,
    directEnabled: Boolean(shortcutConfig.directEnabled),
    bindings: { ...shortcutConfig.bindings }
  };
  recordingScId = '';
  shortcutModalMsg = null;
  renderSettingsModal();
}

function showOvPlatformsModal() {
  return openSettingsModal('platforms');
}

function platLogo(key, cls = 'plat-logo') {
  const m = PLAT_META[key];
  return m?.icon ? `<img class="${cls}" src="${m.icon}" alt="${h(m.name)}">` : '';
}

function shortDate(s) {
  const full = String(s || '').match(/\d{4}-(\d{2})-(\d{2})/);
  if (full) return `${full[1]}.${full[2]}`;
  const md = String(s || '').match(/(\d{2})[.\/-](\d{2})/);
  return md ? `${md[1]}.${md[2]}` : '近期';
}

function fmtSigned(n) {
  if (n == null) return '—';
  const num = Number(n);
  return num > 0 ? `+${fmtNum(num)}` : (num === 0 ? '+0' : fmtNum(num));
}

function fmtMilestone(n) {
  return n >= 10000 ? `${Math.round(n / 10000)}万` : `${Math.round(n / 1000)}千`;
}

/* ================= SVG Sparkline & Trend Charts ================= */
function sparklineSVG(values, color, idKey, labels) {
  const pts = (values || []).length >= 2 ? values : [0, ...(values || [0])];
  const W = 240, H = 48, padX = 5, padY = 6;
  const minV = Math.min(...pts);
  const maxV = Math.max(...pts, minV + 1);
  const x = i => padX + (i / Math.max(1, pts.length - 1)) * (W - padX * 2);
  const y = v => padY + (1 - (v - minV) / (maxV - minV)) * (H - padY * 2);
  const coords = pts.map((v, i) => [x(i), y(v)]);
  let d = `M${coords[0][0].toFixed(1)},${coords[0][1].toFixed(1)}`;
  for (let i = 1; i < coords.length; i++) {
    const [x0, y0] = coords[i - 1], [x1, y1] = coords[i];
    const cx = ((x0 + x1) / 2).toFixed(1);
    d += ` C${cx},${y0.toFixed(1)} ${cx},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  const area = `${d} L${coords[coords.length - 1][0].toFixed(1)},${H} L${coords[0][0].toFixed(1)},${H} Z`;
  const last = coords[coords.length - 1];
  const dots = coords.slice(0, -1).map(([cx, cy], idx) => {
    const tip = labels && labels[idx] ? `${labels[idx]}: ${fmtNum(pts[idx])} 播` : `${fmtNum(pts[idx])} 播`;
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="#fff" stroke="${color}" stroke-width="1.5"><title>${h(tip)}</title></circle>`;
  }).join('');
  const lastTip = labels && labels[pts.length - 1] ? `${labels[pts.length - 1]}: ${fmtNum(pts[pts.length - 1])} 播` : `${fmtNum(pts[pts.length - 1])} 播`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs><linearGradient id="sg-${idKey}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${color}" stop-opacity=".22"/>
      <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${area}" fill="url(#sg-${idKey})"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round"/>
    ${dots}
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.4" fill="${color}"><title>${h(lastTip)}</title></circle>
  </svg>`;
}

function episodeBarsSVG(values, labels, curIdx, color, pubFlags = [], unit = '播') {
  const W = 240, H = 48, padX = 4, padT = 4, padB = 3;
  const n = Math.max(1, values.length);
  const maxV = Math.max(1, ...values.map(v => v || 0));
  const slot = (W - padX * 2) / n;
  const bw = Math.min(24, slot * 0.62);
  const bars = values.map((v, i) => {
    const cx = padX + slot * (i + 0.5);
    const x = (cx - bw / 2).toFixed(1);
    const lbl = labels[i] || '';
    const isCur = i === curIdx;
    if (v == null) {
      const missTip = pubFlags[i] ? `${lbl}: 已发布，待下次采集同步` : `${lbl}: 未发`;
      const missFill = isCur && pubFlags[i] ? color : '#dfe3ea';
      const missOp = isCur && pubFlags[i] ? '0.45' : '1';
      return `<rect x="${x}" y="${H - padB - 2}" width="${bw.toFixed(1)}" height="2" rx="1" fill="${missFill}" opacity="${missOp}"><title>${h(missTip)}</title></rect>`;
    }
    const bh = Math.max(2.5, (v / maxV) * (H - padT - padB));
    return `<rect x="${x}" y="${(H - padB - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.2" fill="${color}" opacity="${isCur ? 1 : 0.3}"><title>${h(`${lbl}: ${fmtNum(v)} ${unit}${isCur ? '（最新/当前）' : ''}`)}</title></rect>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg>`;
}

function standbyBaselineSVG(dotColor = '#00a1d6', lineColor = '#bae6fd') {
  return `<svg viewBox="0 0 240 42" preserveAspectRatio="none">
    <line x1="6" y1="30" x2="234" y2="30" stroke="${lineColor}" stroke-width="1.4" stroke-dasharray="4 4"/>
    <circle cx="14" cy="30" r="3" fill="${dotColor}"/>
    <circle cx="226" cy="30" r="3" fill="${dotColor}" opacity=".45"/>
  </svg>`;
}

function niceCeil(v) {
  if (v <= 100) return Math.ceil(v / 20) * 20;
  if (v <= 1000) return Math.ceil(v / 200) * 200;
  return Math.ceil(v / 2000) * 2000;
}

function parseUTCDate(str) {
  const [y, m, d] = String(str || '').split('-').map(Number);
  return (y && m && d) ? new Date(Date.UTC(y, m - 1, d)) : null;
}
function addUTCDays(str, days) {
  const dt = parseUTCDate(str);
  if (!dt) return str;
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/* 每日净增粉丝（近 30 天各平台堆叠；无数据日期空白；虚线＝发片日；当日未出日净增表时展示截至本次采集的实测增量） */
const NET_ORDER = [['xhs', '小红书', '#ff2442', '#ff8a9b'], ['dy', '抖音', '#18181b', '#5b5b66'], ['wx', '视频号', '#f28c28', '#fbc27a'], ['gzh', '公众号', '#07c160', '#86efac']];
const FANS_NET_START = '2026-12-12';
function netFansSVG(rows, videos, todayStr, todayLive) {
  const raw = (rows || []).filter(r => r && r.date && r.date >= FANS_NET_START);
  const byDate = Object.fromEntries(raw.map(r => [r.date, r]));
  if (todayStr && todayStr >= FANS_NET_START && todayLive) {
    const settled = byDate[todayStr];
    const hasSettled = settled && NET_ORDER.some(([k]) => settled[k] != null);
    const liveTot = NET_ORDER.reduce((a, [k]) => a + Math.max(0, Number(todayLive[k] || 0)), 0);
    if (!hasSettled && liveTot > 0) {
      const liveRow = { date: todayStr, isLive: true };
      NET_ORDER.forEach(([k]) => { liveRow[k] = Math.max(0, Number(todayLive[k] || 0)); });
      byDate[todayStr] = liveRow;
    }
  }
  const allDates = Object.keys(byDate).sort();
  const firstDate = FANS_NET_START;
  const lastDataDate = allDates.length ? allDates[allDates.length - 1] : firstDate;
  const anchorEnd = (todayStr && todayStr > lastDataDate) ? todayStr : lastDataDate;
  const rollingStart = addUTCDays(anchorEnd, -29);
  const winStart = rollingStart < firstDate ? firstDate : rollingStart;
  const slots = [];
  for (let i = 0; i < 30; i++) {
    const d = addUTCDays(winStart, i);
    slots.push({ date: d, mmdd: d.slice(5), row: byDate[d] || null });
  }

  const W = 540, H = 172, pL = 28, pR = 10, pT = 22, pB = 18;
  const rawMax = Math.max(4, ...slots.map(s => s.row ? NET_ORDER.reduce((a, [k]) => a + Math.max(0, Number(s.row[k] || 0)), 0) : 0));
  const maxV = rawMax <= 5 ? 5 : rawMax <= 10 ? 10 : rawMax <= 20 ? 20 : rawMax <= 30 ? 30 : niceCeil(rawMax);
  const step = (W - pL - pR) / slots.length;
  const barW = Math.max(6, Math.min(14, step * 0.56));
  const plotH = H - pT - pB;
  const y = v => pT + (1 - v / maxV) * plotH;
  const grid = [0, 0.5, 1].map(f => {
    const val = Math.round(maxV * f * 10) / 10;
    const yy = y(val).toFixed(1);
    return `<line x1="${pL}" y1="${yy}" x2="${W - pR}" y2="${yy}" stroke="#ebeff5" stroke-dasharray="3 3"/><text x="${pL - 5}" y="${Number(yy) + 3}" text-anchor="end" style="font-size:var(--fs-xs)" fill="#9aa3b2">${val > 0 ? '+' + val : 0}</text>`;
  }).join('');
  const defs = NET_ORDER.map(([k, , c1, c2]) => `<linearGradient id="gn-${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${c2}"/><stop offset="100%" stop-color="${c1}"/></linearGradient>`).join('');

  const idxByDate = Object.fromEntries(slots.map((s, i) => [s.date, i]));
  const pubByDate = new Map();
  (videos || []).forEach(v => {
    if (!v.publish_date || idxByDate[v.publish_date] == null) return;
    if (!pubByDate.has(v.publish_date)) pubByDate.set(v.publish_date, []);
    pubByDate.get(v.publish_date).push(v);
  });
  const markers = [...pubByDate.entries()].map(([dt, list]) => {
    const cx = pL + step * (idxByDate[dt] + 0.5);
    const nums = list.map(v => String(v.id || '').replace(/\D/g, '')).filter(Boolean).join('·');
    const tip = list.map(v => `${dt} 发布 ${v.id}：${v.title || ''}`).join('；');
    return `<g><title>${h(tip)}</title><line x1="${cx.toFixed(1)}" y1="${pT - 9}" x2="${cx.toFixed(1)}" y2="${H - pB}" stroke="#60a5fa" stroke-width="1" stroke-dasharray="2.5 2.5" opacity=".75"/><text x="${cx.toFixed(1)}" y="${pT - 12}" text-anchor="middle" style="font-size:var(--fs-xs);font-weight:var(--fw-bold)" fill="#2563eb">${h(nums)}</text></g>`;
  }).join('');

  let lastLabelCx = -999, lastLabelY = -999;
  const popCount = slots.filter(s => s.row && NET_ORDER.some(([k]) => Number(s.row[k] || 0) > 0)).length;
  const bars = slots.map((s, i) => {
    const cx = pL + step * (i + 0.5);
    const x0 = cx - barW / 2;
    const r = s.row;
    const showTick = (i % 5 === 0) || i === slots.length - 1;
    const tickHtml = showTick ? `<text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle" style="font-size:var(--fs-xs)" fill="#7d8594">${h(s.mmdd)}</text>` : '';
    if (!r) return tickHtml ? `<g>${tickHtml}</g>` : '';

    const isLive = Boolean(r.isLive);
    let top = H - pB;
    const segs = [];
    let tot = 0;
    NET_ORDER.forEach(([k]) => {
      const v = Math.max(0, Number(r[k] || 0));
      if (v <= 0) return;
      tot += v;
      const hh = (v / maxV) * plotH;
      const yy = top - hh;
      segs.push(`<rect x="${x0.toFixed(1)}" y="${(yy + 0.5).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, hh - 1).toFixed(1)}" rx="${Math.min(barW / 2, 3.2).toFixed(1)}" fill="url(#gn-${k})"/>`);
      top = yy;
    });
    const realTot = NET_ORDER.reduce((a, [k]) => a + Number(r[k] || 0), 0);
    const parts = NET_ORDER.filter(([k]) => r[k] != null).map(([k, n]) => {
      const v = Number(r[k] || 0);
      const pctTxt = tot > 0 && v > 0 ? ` (${Math.round(v / tot * 100)}%)` : '';
      return `${n} ${v > 0 ? '+' : ''}${v}${pctTxt}`;
    });
    const tipPrefix = isLive ? `${s.date} 截至本次采集实际涨粉（明日以官方日结算回算）` : `${s.date} 净增`;
    const tip = `${tipPrefix} ${realTot > 0 ? '+' : ''}${realTot}${parts.length ? '：' + parts.join(' / ') : ''}`;
    const minGap = tot >= 10 ? 16 : 12;
    const labelY = Math.max(pT - 2, top - 3);
    let labelHtml = '';
    if (tot > 0 && popCount <= 20 && (cx - lastLabelCx >= minGap || Math.abs(labelY - lastLabelY) >= 12)) {
      lastLabelCx = cx;
      lastLabelY = labelY;
      labelHtml = `<text x="${cx.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" style="font-size:var(--fs-xs);font-weight:var(--fw-bold)" fill="#14171f">+${tot}</text>`;
    }
    const barGroup = segs.length ? `<g><title>${h(tip)}</title>${segs.join('')}</g>` : '';
    return `${barGroup}${labelHtml}${tickHtml}`;
  }).join('');
  return `<div class="ov-bar-wrap"><svg viewBox="0 0 ${W} ${H}"><defs>${defs}</defs>${grid}${markers}${bars}</svg></div>`;
}

function buildOverviewDynamics(dash, pipe) {
  const ready = pipe.ready || [];
  const producing = pipe.producing || [];
  const active = [...ready, ...producing];
  const alerts = (dash.alerts || []).map(raw => {
    const text = String(raw || '').trim();
    const m = text.match(/\[(视频\d+)\]/);
    const vid = m ? m[1] : '';
    const body = text.replace(/^\[视频\d+\]\s*/, '');
    return { vid, body };
  });
  const recentMats = [...(state.materials || [])]
    .filter(m => m.source !== '航海万赞库' && m.created_at)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, 3);
  return { active, alerts, recentMats };
}

function getOverviewHeroPool() {
  return state?.dashboard?.videos || [];
}

/* ================= VIEW 1: VIEWPORT-FIT SINGLE-SCREEN OVERVIEW ================= */
function renderOverview() {
  const dash = state.dashboard || {};
  const fg = dash.fan_goal || { total_fans: 0, xhs_fans: 0, wx_fans: 0, dy_fans: 0, bili_fans: 0, xhs_stage: 1, xhs_total_stages: 5, xhs_stage_name: '蒲公英启航', xhs_target: 1000, xhs_pct: 0 };
  const ps = dash.platform_stats || {};
  const hist = state.history || [];
  const videos = dash.videos || [];
  const pipe = state.pipeline || {};
  const eps = allEpisodes();

  // Left-Top Col 1: Hero Published Episode (Left Tilted Cover + Right Data Aligned Over 抖音)
  const heroPool = getOverviewHeroPool();
  const heroIdx = Math.max(0, heroPool.findIndex(v => v.id === heroEpId));
  const heroDiag = heroPool[heroIdx] || heroPool[0];
  const prevEp = heroIdx + 1 < heroPool.length ? heroPool[heroIdx + 1] : null;
  const nextEp = heroIdx > 0 ? heroPool[heroIdx - 1] : null;
  const heroEp = (pipe.published || []).find(ep => ep.video_id === heroDiag?.id) || eps.find(ep => ep.video_id === heroDiag?.id);
  const coverUrl = heroEp?.cover_url || heroDiag?.cover_url || '';

  const xViews = heroDiag?.xhs?.views ?? 0;
  const wPlays = heroDiag?.wx?.plays ?? 0;
  const dPlays = heroDiag?.dy?.plays ?? 0;
  const bPlays = heroDiag?.bili?.plays ?? null;
  const xTwPlays = heroDiag?.x?.plays ?? null;
  const ytPlays = heroDiag?.yt?.plays ?? null;
  const totViews = xViews + wPlays + dPlays + (bPlays || 0) + (xTwPlays || 0) + (ytPlays || 0);
  const totInter = heroDiag
    ? (heroDiag.xhs?.likes || 0) + (heroDiag.xhs?.favs || 0) + (heroDiag.xhs?.comments || 0) + (heroDiag.xhs?.shares || 0)
      + (heroDiag.wx?.forwards || 0) + (heroDiag.wx?.thumb_like || 0) + (heroDiag.wx?.recommend_heart || 0) + (heroDiag.wx?.comments || 0)
      + (heroDiag.dy?.likes || 0) + (heroDiag.dy?.favs || 0) + (heroDiag.dy?.comments || 0) + (heroDiag.dy?.shares || 0)
      + (heroDiag.bili?.likes || 0) + (heroDiag.bili?.favs || 0) + (heroDiag.bili?.comments || 0) + (heroDiag.bili?.shares || 0)
      + (heroDiag.x?.likes || 0) + (heroDiag.x?.bookmarks || 0) + (heroDiag.x?.replies || 0) + (heroDiag.x?.reposts || 0)
      + (heroDiag.yt?.likes || 0) + (heroDiag.yt?.comments || 0)
    : 0;
  const interRate = totViews > 0 ? ((totInter / totViews) * 100).toFixed(1) + '%' : '—';

  const wAvg = pairs => {
    let wSum = 0, vSum = 0;
    for (const [w, val] of pairs) {
      if (w > 0 && val != null) { wSum += w; vSum += w * Number(val); }
    }
    return wSum > 0 ? (vSum / wSum).toFixed(1) + '%' : '—';
  };
  const ctrVal = heroDiag?.xhs?.ctr_pct != null ? `${Number(heroDiag.xhs.ctr_pct).toFixed(1)}%` : '—';
  const exit2sVal = wAvg([[xViews, heroDiag?.xhs?.exit2s_pct], [dPlays, heroDiag?.dy?.exit2s_pct]]);
  const fin5sVal = wAvg([[xViews, heroDiag?.xhs?.finish5s_pct], [dPlays, heroDiag?.dy?.finish5s_pct]]);
  const exit2sTip = [
    heroDiag?.xhs?.exit2s_pct != null ? `小红书 ${heroDiag.xhs.exit2s_pct}%` : '',
    heroDiag?.dy?.exit2s_pct != null ? `抖音 ${heroDiag.dy.exit2s_pct}%` : ''
  ].filter(Boolean).join(' · ') || '暂无 2s 跳出率';
  const fin5sTip = [
    heroDiag?.xhs?.finish5s_pct != null ? `小红书 ${heroDiag.xhs.finish5s_pct}%` : '',
    heroDiag?.dy?.finish5s_pct != null ? `抖音 ${heroDiag.dy.finish5s_pct}%` : ''
  ].filter(Boolean).join(' · ') || '暂无 5s 完播率';

  const hasAnyPlatData = Boolean(heroDiag && (heroDiag.xhs || heroDiag.wx || heroDiag.dy || heroDiag.bili || heroDiag.x || heroDiag.yt));
  let pubTimeStr = '';
  if (heroDiag?.publish_ts) {
    const elapsedH = Math.max(0, (Date.now() / 1000 - heroDiag.publish_ts) / 3600);
    const durStr = elapsedH < 1
      ? `${Math.max(1, Math.round(elapsedH * 60))} 分钟`
      : (elapsedH < 48
        ? `${Math.floor(elapsedH)} 小时`
        : `${Math.floor(elapsedH / 24)} 天 ${Math.floor(elapsedH % 24)} 小时`);
    pubTimeStr = `${heroDiag.publish_time || shortDate(heroDiag.publish_date)} 发布，已发 ${durStr}`;
  } else if (heroDiag && !hasAnyPlatData) {
    const archStr = heroDiag.archived_at ? `（${fmtCheckTime(heroDiag.archived_at)} 归档）` : '';
    pubTimeStr = `${heroDiag.publish_date || '近期'} 已发布${archStr} · 待下次采集同步`;
  } else if (heroDiag) {
    const hStr = heroDiag.age_hours != null ? `，已发 ${Math.round(heroDiag.age_hours)} 小时` : '';
    pubTimeStr = `${heroDiag.publish_date || '近期'} 发布${hStr}`;
  } else {
    pubTimeStr = '等待首条已发布作品入库';
  }

  const shareSegs = [
    { key: 'xhs', name: '小红书', short: '红书', color: '#ff2442', val: heroDiag?.xhs ? xViews : 0 },
    { key: 'dy',  name: '抖音',   short: '抖音', color: '#18181b', val: heroDiag?.dy ? dPlays : 0 },
    { key: 'wx',  name: '视频号', short: '视频', color: '#f59e0b', val: heroDiag?.wx ? wPlays : 0 }
  ];
  const segHtml = totViews > 0
    ? shareSegs.filter(s => s.val > 0).map(s => {
        const p = (s.val / totViews) * 100;
        return `<i style="width:${p.toFixed(2)}%;background:${s.color}" title="${h(`${s.name} ${fmtNum(s.val)} 播 (${p.toFixed(1)}%)`)}"></i>`;
      }).join('')
    : '<i style="width:100%;background:#e5e7eb"></i>';
  const segLegend = totViews > 0
    ? shareSegs.filter(s => s.val > 0).map(s => {
        const rawP = totViews > 0 ? (s.val / totViews) * 100 : 0;
        const pctTxt = s.val > 0 && rawP < 1
          ? (rawP < 0.1 ? '<0.1%' : `${rawP.toFixed(1)}%`)
          : `${Math.round(rawP)}%`;
        return `<span title="${h(`${s.name} ${rawP.toFixed(1)}% (${fmtNum(s.val)} 播)`)}"><i style="background:${s.color}"></i>${s.short}${pctTxt}</span>`;
      }).join('')
    : `<span>${heroDiag && !hasAnyPlatData ? '已发布 · 待下次采集同步各端播放占比' : '暂无各端播放占比'}</span>`;

  const ph = dash.platform_health || {};
  const isEpPublished = (v, k) => Boolean((v?.published_platforms || []).includes(k) || v?.platform_ids?.[k]);
  const platErrText = st => (st?.status === 'auth_expired' ? '登录过期' : '采集失败');

  const heroPlatRows = [
    { key: 'xhs', name: '小红书', val: heroDiag?.xhs ? fmtNum(xViews) : null, stale: Boolean(heroDiag?.xhs?.stale), staleFrom: heroDiag?.xhs?.stale_from },
    { key: 'dy',  name: '抖音',   val: heroDiag?.dy ? fmtNum(dPlays) : null,  stale: Boolean(heroDiag?.dy?.stale),  staleFrom: heroDiag?.dy?.stale_from },
    { key: 'wx',  name: '视频号', val: heroDiag?.wx ? fmtNum(wPlays) : null,  stale: Boolean(heroDiag?.wx?.stale),  staleFrom: heroDiag?.wx?.stale_from },
  ].filter(row => isOvPlatOn(row.key)).map(row => {
    const st = ph[row.key] || {};
    const pub = isEpPublished(heroDiag, row.key);
    const hasErr = Boolean(st.status && st.status !== 'ok');
    if (row.val != null) {
      const tip = row.stale
        ? `${row.name} ${row.val}（本次${platErrText(st)}，暂沿用 ${shortDate(String(row.staleFrom || '').slice(0, 10)) || '上次'} 实测数据）`
        : `${row.name} ${row.val}`;
      return { ...row, standby: false, isStale: row.stale, tip };
    }
    if (st.status === 'auth_expired') {
      return { ...row, val: '待登录', standby: true, isStale: true, tip: `${row.name} 登录已过期，扫码后补采` };
    }
    if (pub && hasErr) {
      return { ...row, val: '采失败', standby: true, isStale: true, tip: `${row.name} 已发布，本次${platErrText(st)}待补采` };
    }
    if (pub) {
      return { ...row, val: '待同步', standby: true, isStale: false, tip: `${row.name} 已发布，待下次采集同步` };
    }
    const fallbackVal = row.unpubVal || '—';
    return { ...row, val: fallbackVal, standby: true, isStale: false, tip: `${row.name} ${row.unpubTip || fallbackVal}` };
  });

  const heroCard = `<section class="card hero-stage">
    <h2 class="card-title hero-card-title">作品回顾</h2>
    ${coverUrl ? `<div class="hero-amb" style="background-image:url('${safeCssUrl(coverUrl)}')"></div>` : ''}
    <div class="cover-stage">
      <div class="cover-float">
        <div class="cover-tilt" data-jump-lab="${h(heroDiag?.id || '')}">
          ${coverUrl ? `<img src="${h(coverUrl)}" alt="${h(heroDiag?.title || '')}">` : '<div class="cover-empty">已发布作品<br>点击查看诊断</div>'}
          <i class="cover-glare"></i>
        </div>
      </div>
    </div>
    <div class="hero-info">
      <div class="hero-top">
        <div class="hero-nav">
          <button class="hero-nav-btn" data-hero-ep="${h(prevEp?.id || '')}" title="Q" ${prevEp ? '' : 'disabled'}>‹ 上一期</button>
          <span class="hero-nav-cur">${h(heroDiag?.id || '暂无')}${heroPool.length ? ` · ${heroIdx + 1}/${heroPool.length}` : ''}</span>
          <button class="hero-nav-btn" data-hero-ep="${h(nextEp?.id || '')}" title="E" ${nextEp ? '' : 'disabled'}>下一期 ›</button>
        </div>
        <div class="hero-title-block">
          <h1 class="hero-title">${h(heroDiag?.title || heroEp?.publish_title || '等待首条已发布作品入库')}</h1>
          <div class="hero-pub-meta">${h(pubTimeStr)}</div>
        </div>
      </div>
      <div class="plat-mini-grid">
        ${heroPlatRows.map(p => `<div class="pm-chip ${p.standby ? 'is-standby' : ''} ${p.isStale ? 'is-stale' : ''}" ${p.isStale && p.tip ? `title="${h(p.tip)}"` : ''}><span>${platLogo(p.key, 'plat-logo-sm')}<em>${h(p.name)}</em></span><b class="num">${h(p.val)}</b></div>`).join('')}
      </div>
      <div class="hero-metrics">
        <div class="hm-cell is-primary"><span>全端播放</span><b class="num">${hasAnyPlatData ? fmtNum(totViews) : '—'}</b></div>
        <div class="hm-cell is-primary"><span>总互动</span><b class="num">${hasAnyPlatData ? fmtNum(totInter) : '—'}</b></div>
        <div class="hm-cell is-primary"><span>互动率</span><b class="num">${interRate}</b></div>
        <div class="hm-cell" title="仅小红书双列入口提供封面点击率（抖音/视频号无封面点击率）"><span>红书封面点击</span><b class="num">${ctrVal}</b></div>
        <div class="hm-cell" title="${h(exit2sTip)}"><span>2s跳出</span><b class="num">${exit2sVal}</b></div>
        <div class="hm-cell" title="${h(fin5sTip)}"><span>5s完播</span><b class="num">${fin5sVal}</b></div>
      </div>
      <div class="hero-share-wrap">
        <div class="hero-share-bar">${segHtml}</div>
        <div class="hero-share-legend">${segLegend}</div>
      </div>
    </div>
  </section>`;

  // Left-Top Col 2: Total Fans (5 platforms: xhs/dy/wx/gzh/x, no Bilibili), Platform Share Bar & Daily Net Fan Growth
  const collectedShort = dash.collected_at ? dash.collected_at.slice(5, 16) : '';
  const fgrowth = state.fan_growth || {};
  const byPlat = fgrowth.by_platform || {};
  const todayBreak = [['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['gzh', '公众号'], ['x', 'Twitter']]
    .map(([k, n]) => `${n} ${fmtSigned(byPlat[k] ?? 0)}`).join(' / ');
  const growthPill = (label, val, tip) => {
    const cls = val > 0 ? 'is-up' : (val < 0 ? 'is-down' : 'is-flat');
    return `<span class="growth-pill ${cls}" ${tip ? `title="${h(tip)}"` : ''}><span>${label}</span><b class="num">${fmtSigned(val)}</b></span>`;
  };
  const fanSegs = [
    { key: 'xhs', name: '小红书', color: 'var(--xhs)', val: Number(ps.xhs?.fans || 0), tip: '小红书当前粉丝' },
    { key: 'dy',  name: '抖音',   color: 'var(--dy)',  val: Number(ps.dy?.fans || 0),  tip: '抖音当前粉丝' },
    { key: 'gzh', name: '公众号', color: 'var(--gzh)', val: Number(ps.gzh?.fans || 0), tip: '公众号当前粉丝' },
    { key: 'x',   name: 'Twitter',color: 'var(--x)',   val: Number(ps.x?.fans || 0),   tip: 'Twitter 关注者' },
    { key: 'wx',  name: '视频号', color: 'var(--wx)',  val: Number(ps.wx?.fans || 0),  tip: '视频号当前粉丝' }
  ].filter(s => isOvPlatOn(s.key));
  const fanTotal = fanSegs.reduce((a, s) => a + s.val, 0) || Number(fg.total_fans || 0);
  const fanBarHtml = fanTotal > 0
    ? fanSegs.filter(s => s.val > 0).map(s => {
        const p = (s.val / fanTotal) * 100;
        const pctTxt = (s.val > 0 && p < 1) ? '<1%' : `${Math.round(p)}%`;
        return `<span class="fan-seg" style="width:${p.toFixed(2)}%;background:${s.color}"><em>${pctTxt}</em></span>`;
      }).join('')
    : '<span class="fan-seg is-empty" style="width:100%;background:#e5e7eb"></span>';
  const issuePlats = [['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['gzh', '公众号'], ['x', 'Twitter']].filter(([k]) => ph[k]?.status && ph[k].status !== 'ok');
  const fanTagsHtml = fanSegs.map(s => {
    const p = fanTotal > 0 ? (s.val / fanTotal) * 100 : 0;
    const st = ph[s.key] || {};
    const isStale = Boolean(ps[s.key]?.stale || st.stale);
    const hasErr = Boolean(st.status && st.status !== 'ok');
    const valStr = (s.val === 0 && st.status === 'auth_expired') ? '待登录' : fmtNum(s.val);
    const note = isStale
      ? `（本次${platErrText(st)}，暂沿用 ${shortDate(String(st.stale_from || ps[s.key]?.stale_from || '').slice(0, 10)) || '上次'} 数据）`
      : (hasErr ? `（本次${platErrText(st)}，扫码后补采）` : '');
    return `<span class="fs-tag ${isStale || hasErr ? 'is-stale' : ''}" ${(isStale || hasErr) && note ? `title="${h(`${s.name}${note}`)}"` : ''}><i style="background:${s.color}"></i><span>${s.name}</span><b class="num">${valStr}</b>${isStale ? '<em>旧</em>' : ''}</span>`;
  }).join('');

  const growthCard = `<section class="card growth-card">
    <div class="card-head" style="margin-bottom:0">
      <h2 class="card-title">大盘增长</h2>
      <span class="card-note" ${issuePlats.length ? `title="${h(`${issuePlats.map(([k, n]) => `${n}${platErrText(ph[k])}`).join('、')}，暂沿用上次实测值`)}"` : ''}>${collectedShort ? `采集 ${h(collectedShort)}` : '待采集同步'}${issuePlats.length ? ` · ${h(issuePlats.map(([, n]) => n).join('/'))}缓存` : ''}</span>
    </div>
    <div class="fans-hero">
      <div class="fans-top">
        <div class="fans-big num">${fmtNum(fg.total_fans)}</div>
        <span class="fans-sub">全平台粉丝</span>
      </div>
      <div class="growth-pills">
        ${growthPill('今日', fgrowth.today, '')}
        ${growthPill('近 7 天', fgrowth.d7, '')}
        ${growthPill('近 30 天', fgrowth.d30, '')}
      </div>
    </div>
    <div class="fan-share-block">
      <div class="fan-share-bar">${fanBarHtml}</div>
      <div class="fan-share-tags">${fanTagsHtml}</div>
    </div>
    <div class="growth-chart-block">
      <div class="chart-legend">
        <span class="g-title">每日净增 <em>近 30 天</em></span>
        <div class="legend-dots">
          <span><i style="background:var(--xhs)"></i>小红书</span>
          <span><i style="background:var(--dy)"></i>抖音</span>
          <span><i style="background:var(--wx)"></i>视频号</span>
          <span><i style="background:#07c160"></i>公众号</span>
        </div>
      </div>
      ${netFansSVG(state.fans_net || [], videos, (dash.collected_at || '').slice(0, 10), byPlat)}
    </div>
  </section>`;

  // Left-Bottom Row: 6 Platform Cards — 与主卡联动：显示「当前所选期」在各平台的真实数据
  const poolAsc = [...heroPool].reverse();
  const poolLabels = poolAsc.map(v => v.id);
  const curIdxAsc = poolAsc.findIndex(v => v.id === heroDiag?.id);
  const sumN = (...a) => a.reduce((s, x) => s + (Number(x) || 0), 0);
  const epMeta = (getPlays) => {
    const series = poolAsc.map(v => { const n = getPlays(v); return n == null ? null : Number(n); });
    const cur = heroDiag ? getPlays(heroDiag) : null;
    const others = series.filter((n, i) => n != null && i !== curIdxAsc);
    const avg = others.length ? others.reduce((a, b) => a + b, 0) / others.length : null;
    const deltaPct = cur != null && avg > 0 ? Math.round((Number(cur) / avg - 1) * 100) : null;
    return { series, cur: cur == null ? null : Number(cur), deltaPct, avg, n: others.length };
  };

  const epCard = ({ key, color, fans, getPlays, gain, kpis, roleHint }) => {
    const m = epMeta(getPlays);
    const has = m.cur != null;
    const isPub = isEpPublished(heroDiag, key);
    const st = ph[key] || {};
    const curObj = heroDiag?.[key];
    const isStale = Boolean(curObj?.stale);
    const hasErr = Boolean(st.status && st.status !== 'ok');
    const staleDate = shortDate(String(curObj?.stale_from || st.stale_from || '').slice(0, 10));
    let chipTxt = !has ? '本期未发' : (m.deltaPct != null ? `均值 ${m.deltaPct > 0 ? '+' : ''}${m.deltaPct}%` : '首个样本');
    let chipCls = has && m.deltaPct != null && m.deltaPct >= 0 ? '' : 'soft';
    let chipTip = has && m.deltaPct != null
      ? `${heroDiag?.id || '本期'} 播放 ${fmtNum(m.cur)}，同平台其余 ${m.n} 期均值 ${fmtNum(Math.round(m.avg))}（各期发布时长不同，仅供参考）`
      : '';
    if (!has && isPub) {
      if (hasErr) {
        chipTxt = platErrText(st);
        chipCls = 'is-err';
        chipTip = `${heroDiag?.id || '本期'} 已发布${PLAT_META[key].name}，本次${platErrText(st)}待补采`;
      } else {
        chipTxt = '待同步';
        chipTip = `${heroDiag?.id || '本期'} 已发布${PLAT_META[key].name}，待下次采集同步`;
      }
    } else if (has && isStale) {
      chipTxt = `沿用 ${staleDate || '缓存'}`;
      chipCls = 'is-stale';
      chipTip = `本次${PLAT_META[key].name}${platErrText(st)}，暂沿用 ${curObj?.stale_from || '上次'} 实测数据（${fmtNum(m.cur)} 播）`;
    }
    const gNum = gain == null ? null : Number(gain);
    const todayPlatNet = fgrowth?.by_platform?.[key];
    const tNum = todayPlatNet == null ? null : Number(todayPlatNet);
    const clsFor = n => (n == null ? ' is-flat' : (n > 0 ? ' is-gain' : (n < 0 ? ' is-drop' : ' is-flat')));
    const epTip = `${heroDiag?.id || '本期'} ${PLAT_META[key].name}单期${gNum == null ? '涨粉待平台产出' : `新增 ${gNum >= 0 ? '+' : ''}${fmtNum(gNum)} 粉`}（账号总粉 ${fmtNum(fans)}${isStale ? '；当前沿用缓存' : ''}）`;
    const todayTip = `${PLAT_META[key].name} 全号今日净增${tNum == null ? '暂无数据' : ` ${tNum >= 0 ? '+' : ''}${fmtNum(tNum)} 粉`}（含老视频长尾，账号总粉 ${fmtNum(fans)}）`;
    const rolesHtml = !has
      ? `<span class="pc-role num" title="${h(isPub ? `${heroDiag?.id || '本期'} 已发布${PLAT_META[key].name}，本次未采到（账号总粉 ${fmtNum(fans)}）` : `${heroDiag?.id || '本期'}未发${PLAT_META[key].name}（账号总粉 ${fmtNum(fans)}）`)}">${h(isPub ? (hasErr ? (st.status === 'auth_expired' ? '需重登' : '待补采') : '待同步') : '未发')}</span>`
      : `<div class="pc-role-group">
          <span class="pc-role num${clsFor(gNum)}" title="${h(epTip)}">${h(gNum == null ? '本期 —' : `本期 ${gNum >= 0 ? '+' : ''}${fmtNum(gNum)}${isStale ? '·旧' : ''}`)}</span>
          ${tNum != null ? `<span class="pc-role num${clsFor(tNum)}" title="${h(todayTip)}">${h(`今日 ${tNum >= 0 ? '+' : ''}${fmtNum(tNum)}`)}</span>` : ''}
        </div>`;
    const pubFlags = poolAsc.map(v => isEpPublished(v, key));
    const spanTxt = has
      ? `近${poolAsc.length}期播放${isStale ? ' · 缓存' : ''}`
      : (isPub ? (hasErr ? '本次未采到' : '等待同步') : (roleHint || '待跟发'));
    const fpGs = dash?.account_summary?.[key]?.fans_portrait?.gender_summary;
    const fpFootHtml = fpGs ? `<div class="pc-gender-bar" title="${h(`${PLAT_META[key].name}全号粉丝男女比：${fpGs.label}`)}">
        <span class="pc-g-txt"><i class="is-f">女 ${fpGs.female_pct}%</i><i class="is-m">男 ${fpGs.male_pct}%</i></span>
        <span class="fp-gbar fp-gbar-xs"><b class="fp-gbar-f" style="width:${Math.max(0, Math.min(100, fpGs.female_pct))}%"></b><b class="fp-gbar-m" style="width:${Math.max(0, Math.min(100, fpGs.male_pct))}%"></b></span>
      </div>` : '';
    return `
    <article class="card plat-card ${isStale ? 'is-stale' : ''}">
      <div class="pc-top"><span class="pc-brand">${platLogo(key)}${h(PLAT_META[key].name)}</span>${rolesHtml}</div>
      <div class="pc-metric-block">
        <div class="pc-metric-lbl">${has ? (isStale ? '沿用播放' : '本期播放') : '播放'}</div>
        <div class="pc-num num">${has ? fmtNum(m.cur) : '—'}</div>
        <div class="pc-chip-row"><span class="delta-chip ${chipCls}" ${(isStale || hasErr) && chipTip ? `title="${h(chipTip)}"` : ''}>${h(chipTxt)}</span></div>
      </div>
      <div class="pc-spark-wrap">
        <span class="pc-span-lbl">${h(heroDiag?.id || '')} · ${h(spanTxt)}</span>
        <div class="pc-spark">${episodeBarsSVG(m.series, poolLabels, curIdxAsc, color, pubFlags)}</div>
      </div>
      <div class="pc-kpis">
        ${kpis.map(([lbl, val]) => `<div class="pc-k"><div class="pc-k-label">${h(lbl)}</div><div class="pc-k-val num">${h(has ? val : '—')}</div></div>`).join('')}
      </div>
      ${fpFootHtml}
    </article>`;
  };

  const standbyCard = (key, dotColor, lineColor, kpis) => `
    <article class="card plat-card is-standby">
      <div class="pc-top"><span class="pc-brand">${platLogo(key)}${h(PLAT_META[key].name)}</span><span class="pc-role">待开通</span></div>
      <div class="pc-metric-block">
        <div class="pc-metric-lbl">播放</div>
        <div class="pc-num num">—</div>
        <div class="pc-chip-row"><span class="delta-chip soft">暂未开</span></div>
      </div>
      <div class="pc-spark-wrap">
        <span class="pc-span-lbl">暂未接入采集</span>
        <div class="pc-spark">${standbyBaselineSVG(dotColor, lineColor)}</div>
      </div>
      <div class="pc-kpis">
        ${kpis.map(([lbl, val]) => `<div class="pc-k"><div class="pc-k-label">${h(lbl)}</div><div class="pc-k-val num">${h(val)}</div></div>`).join('')}
      </div>
    </article>`;

  const socialCard = ({ key, color, rolesHtml, metricLbl, metricVal, chipTxt, chipCls = 'soft', sparkLbl, series, labels, curIdx, unit = '阅读', kpis }) => {
    const fpGs = dash?.account_summary?.[key]?.fans_portrait?.gender_summary;
    const fpFootHtml = fpGs ? `<div class="pc-gender-bar" title="${h(`${PLAT_META[key]?.name || key}全号粉丝男女比：${fpGs.label}`)}">
        <span class="pc-g-txt"><i class="is-f">女 ${fpGs.female_pct}%</i><i class="is-m">男 ${fpGs.male_pct}%</i></span>
        <span class="fp-gbar fp-gbar-xs"><b class="fp-gbar-f" style="width:${Math.max(0, Math.min(100, fpGs.female_pct))}%"></b><b class="fp-gbar-m" style="width:${Math.max(0, Math.min(100, fpGs.male_pct))}%"></b></span>
      </div>` : '';
    return `
    <article class="card plat-card">
      <div class="pc-top"><span class="pc-brand">${platLogo(key)}${h(PLAT_META[key]?.name || key)}</span>${rolesHtml}</div>
      <div class="pc-metric-block">
        <div class="pc-metric-lbl">${h(metricLbl)}</div>
        <div class="pc-num num">${h(metricVal)}</div>
        <div class="pc-chip-row"><span class="delta-chip ${h(chipCls)}">${h(chipTxt)}</span></div>
      </div>
      <div class="pc-spark-wrap">
        <span class="pc-span-lbl">${h(sparkLbl)}</span>
        <div class="pc-spark">${episodeBarsSVG(series, labels, curIdx, color, [], unit)}</div>
      </div>
      <div class="pc-kpis">
        ${kpis.map(([lbl, val]) => `<div class="pc-k"><div class="pc-k-label">${h(lbl)}</div><div class="pc-k-val num">${h(val)}</div></div>`).join('')}
      </div>
      ${fpFootHtml}
    </article>`;
  };

  const hx = heroDiag?.xhs, hd = heroDiag?.dy, hw = heroDiag?.wx;
  const spData = dash.social_platforms || {};
  const gzhD = spData.gzh || {};
  const xD = spData.x || {};

  // 公众号真实有效指标与近期文章阅读柱图
  const gzhItems = (gzhD.items || []).filter(it => it && it.title);
  const gzhWithViews = gzhItems.filter(it => it.views != null && Number(it.views) >= 0);
  const gzhAsc = [...gzhWithViews].reverse();
  const gzhReads = gzhWithViews.reduce((a, it) => a + Number(it.views || 0), 0);
  const gzhLikes = gzhItems.reduce((a, it) => a + Number(it.likes || 0), 0);
  const gzhShares = gzhItems.reduce((a, it) => a + Number(it.shares || 0), 0);
  const gzhComments = gzhItems.reduce((a, it) => a + Number(it.comments || 0), 0);
  const gzhAvgReads = gzhWithViews.length ? Math.round(gzhReads / gzhWithViews.length) : 0;
  const gzhLatestRead = gzhWithViews[0]?.views ?? null;
  const gzhDelta30 = Number(gzhD.delta_30d || 0);
  const gzhRolesHtml = `<div class="pc-role-group">
    <span class="pc-role num${gzhDelta30 > 0 ? ' is-gain' : gzhDelta30 < 0 ? ' is-drop' : ' is-flat'}">30日 ${fmtSigned(gzhDelta30)}</span>
    <span class="pc-role num is-flat">粉 ${fmtNum(ps.gzh?.fans ?? fg.gzh_fans ?? 0)}</span>
  </div>`;

  // Twitter 真实有效指标与近期推文曝光柱图
  const twItems = (xD.items || []).filter(it => it && it.title);
  const twWithViews = twItems.filter(it => it.views != null && Number(it.views) > 0);
  const twSeriesSrc = twWithViews.length ? [...twWithViews].reverse() : [...twItems].reverse();
  const twViews = twItems.reduce((a, it) => a + Number(it.views || 0), 0);
  const twLikes = twItems.reduce((a, it) => a + Number(it.likes || 0), 0);
  const twComments = twItems.reduce((a, it) => a + Number(it.comments || 0), 0);
  const twShares = twItems.reduce((a, it) => a + Number(it.shares || 0), 0);
  const twFavs = twItems.reduce((a, it) => a + Number(it.favs || 0), 0);
  const twEng = twLikes + twComments + twShares + twFavs;
  const twAvgViews = twWithViews.length ? Math.round(twViews / twWithViews.length) : 0;
  const twEngRate = twViews > 0 ? `${(twEng / twViews * 100).toFixed(1)}%` : '—';
  const twLatestViews = twWithViews[0]?.views ?? null;
  const twRolesHtml = `<div class="pc-role-group">
    <span class="pc-role num is-flat">粉 ${fmtNum(ps.x?.fans ?? fg.x_fans ?? 0)}</span>
    <span class="pc-role num is-flat">${fmtNum(xD.total_posts || 0)} 帖</span>
  </div>`;

  const allPlatCardHtml = {
    xhs: epCard({
      key: 'xhs', color: '#ff2442', fans: ps.xhs?.fans ?? fg.xhs_fans,
      getPlays: v => v.xhs?.views, gain: hx?.rise_fans,
      kpis: [
        ['赞藏', fmtNum(sumN(hx?.likes, hx?.favs))],
        ['封面点击', pct(hx?.ctr_pct)],
        ['2s跳出', pct(hx?.exit2s_pct)],
        ['5s完播', pct(hx?.finish5s_pct)],
      ],
    }),
    dy: epCard({
      key: 'dy', color: '#18181b', fans: ps.dy?.fans ?? fg.dy_fans,
      getPlays: v => v.dy?.plays, gain: hd?.net_fans,
      kpis: [
        ['赞藏', fmtNum(sumN(hd?.likes, hd?.favs))],
        ['推荐占比', pct(hd?.rec_source_pct)],
        ['2s跳出', pct(hd?.exit2s_pct)],
        ['5s完播', pct(hd?.finish5s_pct)],
      ],
    }),
    wx: epCard({
      key: 'wx', color: '#f28c28', fans: ps.wx?.fans ?? fg.wx_fans,
      getPlays: v => v.wx?.plays, gain: hw?.follows,
      kpis: [
        ['赞心', fmtNum(sumN(hw?.thumb_like, hw?.recommend_heart))],
        ['转发', fmtNum(hw?.forwards)],
        ['完播率', pct(hw?.completion_rate_pct)],
        ['扩散率', pct(hw?.social_spread_rate_pct)],
      ],
    }),
    gzh: socialCard({
      key: 'gzh',
      color: '#07c160',
      rolesHtml: gzhRolesHtml,
      metricLbl: gzhLatestRead != null ? '最新篇阅读' : '实测总阅读',
      metricVal: gzhLatestRead != null ? fmtNum(gzhLatestRead) : fmtNum(gzhReads),
      chipTxt: `篇均 ${fmtNum(gzhAvgReads)} 阅读`,
      chipCls: gzhLatestRead != null && gzhAvgReads > 0 && gzhLatestRead >= gzhAvgReads ? '' : 'soft',
      sparkLbl: `近${gzhAsc.length}篇阅读趋势`,
      series: gzhAsc.map(it => Number(it.views || 0)),
      labels: gzhAsc.map(it => `${shortDate(it.publish_date)} ${String(it.title || '').slice(0, 14)}`),
      curIdx: Math.max(0, gzhAsc.length - 1),
      unit: '阅读',
      kpis: [
        ['累计发文', `${fmtNum(gzhD.total_posts || gzhItems.length)} 篇`],
        ['实测总阅读', gzhReads ? fmtNum(gzhReads) : '—'],
        ['点赞/在看', gzhLikes ? fmtNum(gzhLikes) : '—'],
        ['转发/留言', `${fmtNum(gzhShares)}/${fmtNum(gzhComments)}`],
      ],
    }),
    x: socialCard({
      key: 'x',
      color: '#0f1419',
      rolesHtml: twRolesHtml,
      metricLbl: twLatestViews != null ? '最新帖曝光' : '近期总互动',
      metricVal: twLatestViews != null ? fmtNum(twLatestViews) : fmtNum(twEng),
      chipTxt: twAvgViews > 0 ? `篇均 ${fmtNum(twAvgViews)} 曝光` : `单帖最高 ${fmtNum(Math.max(0, ...twItems.map(it => Number(it.likes || 0) + Number(it.comments || 0) + Number(it.shares || 0) + Number(it.favs || 0))))} 互动`,
      chipCls: twLatestViews != null && twAvgViews > 0 && twLatestViews >= twAvgViews ? '' : 'soft',
      sparkLbl: twWithViews.length ? `近${twSeriesSrc.length}帖曝光趋势` : `近${twSeriesSrc.length}帖互动趋势`,
      series: twSeriesSrc.map(it => twWithViews.length ? Number(it.views || 0) : (Number(it.likes || 0) + Number(it.comments || 0) + Number(it.shares || 0) + Number(it.favs || 0))),
      labels: twSeriesSrc.map(it => `${shortDate(it.publish_date)} ${String(it.title || '').slice(0, 14)}`),
      curIdx: Math.max(0, twSeriesSrc.length - 1),
      unit: twWithViews.length ? '曝光' : '互动',
      kpis: twViews > 0 ? [
        ['近期总曝光', fmtNum(twViews)],
        ['赞/回复', `${fmtNum(twLikes)}/${fmtNum(twComments)}`],
        ['转发/收藏', `${fmtNum(twShares)}/${fmtNum(twFavs)}`],
        ['互动率', twEngRate],
      ] : [
        ['累计发帖', `${fmtNum(xD.total_posts || 0)} 帖`],
        ['近期点赞', fmtNum(twLikes)],
        ['近期回复', fmtNum(twComments)],
        ['最高单帖', `${fmtNum(Math.max(0, ...twItems.map(it => Number(it.likes || 0) + Number(it.comments || 0) + Number(it.shares || 0) + Number(it.favs || 0))))} 互动`],
      ],
    }),
  };
  const enabledPlatKeys = OV_PLAT_KEYS.filter(k => isOvPlatOn(k) && allPlatCardHtml[k]);
  const platCards = `<section class="ov-plat-6" style="--ov-plat-cols:${Math.max(1, enabledPlatKeys.length)}">
    ${enabledPlatKeys.map(k => allPlatCardHtml[k]).join('')}
  </section>`;

  // Right Full-Height Sidebar: 工作台动态（去重待处理 / 最新数据简报 / 跨模块动态流）
  const { alerts: dynAlerts } = buildOverviewDynamics(dash, pipe);
  const bg = dash.batch_goal || { done: videos.length, target: 10 };
  const prodCnt = (pipe.producing || []).length;
  const readyCnt2 = (pipe.ready || []).length;
  const ctxsAll = buildTopicContexts();
  const topicsPending = ctxsAll.filter(x => !x.isPublished && !x.matchedEp).length;
  const firstProdKey = pipe.producing?.[0] ? `producing:${pipe.producing[0].folder_name}` : '';
  const firstReadyKey = pipe.ready?.[0] ? `ready:${pipe.ready[0].folder_name}` : '';

  const flowHtml = `<div class="flow-strip">
      <button class="flow-step ${topicsPending ? 'is-on' : ''}" data-tab="topics"><b class="num">${topicsPending}</b><span>待立项</span></button>
      <button class="flow-step ${prodCnt ? 'is-on' : ''}" ${firstProdKey ? `data-jump-studio="${h(firstProdKey)}"` : 'data-tab="studio"'}><b class="num">${prodCnt}</b><span>制作中</span></button>
      <button class="flow-step ${readyCnt2 ? 'is-ready' : ''}" ${firstReadyKey ? `data-jump-studio="${h(firstReadyKey)}"` : 'data-tab="studio"'}><b class="num">${readyCnt2}</b><span>待发布</span></button>
      <button class="flow-step is-done" data-jump-lab="${h(heroDiag?.id || '')}"><b class="num">${videos.length}</b><span>已发布</span></button>
    </div>`;

  // Block 1: 待处理（合并去重：待发布/制作中 + 平台异常 + 临近节点 + 数据预警/指令）
  const assetOkCount = ep => {
    const a = ep.assets || {};
    return [a.has_footage, a.video, a.cover, String(ep.publish_body || '').trim(), a.has_benchmark].filter(Boolean).length;
  };
  const CHECKPOINTS = [[24, '24h 初验'], [72, '72h 终验'], [168, '7日 收官']];
  const fmtLeft = hrs => {
    const t = Math.max(1, Math.ceil(hrs));
    return t < 24 ? `${t} 小时` : `${Math.floor(t / 24)} 天 ${t % 24} 小时`;
  };
  const actionItems = [];
  (pipe.ready || []).forEach(ep => actionItems.push({
    tag: ep.video_id, cls: 'green', title: ep.scheduled_publish_at ? '定时待发' : '待发布',
    sub: ep.scheduled_publish_at
      ? `定时 ${fmtPushTime(ep.scheduled_publish_at)} · 自动归档`
      : (ep.prefill_at ? `已预填 ${fmtPushTime(ep.prefill_at)} · 待确认发布` : '已就绪 · 等你发布'),
    jump: `data-jump-studio="${h(`ready:${ep.folder_name}`)}"`,
    tip: `${ep.video_id}：${ep.short_title || ep.publish_title || ep.folder_name}`,
  }));
  (pipe.producing || []).forEach(ep => {
    const canReview = Boolean(ep.assets?.video && ep.assets?.cover);
    actionItems.push({
      tag: ep.video_id, cls: 'blue', title: canReview ? '可验收' : '制作中',
      sub: canReview ? '成片与封面已就绪，去验收' : `素材进度 ${assetOkCount(ep)}/5 · ${ep.short_title || ep.folder_name}`,
      jump: `data-jump-studio="${h(`producing:${ep.folder_name}`)}"`,
      tip: `${ep.video_id}：${ep.short_title || ep.publish_title || ep.folder_name}`,
    });
  });
  if (issuePlats.length) {
    actionItems.push({
      tag: '采集', cls: 'amber', title: `${issuePlats.map(([, n]) => n).join('/')} 异常`,
      sub: issuePlats.map(([k, n]) => `${n}${platErrText(ph[k])}`).join('、') + '，暂沿用缓存',
      jump: 'data-action="open-schedule-modal"',
      tip: '点击打开采集设置查看详情',
    });
  }
  videos
    .filter(v => v.age_hours != null && !v.window_closed && !v.stat_frozen)
    .map(v => {
      const nx = CHECKPOINTS.find(([t]) => v.age_hours < t);
      return nx ? { id: v.id, label: nx[1], left: nx[0] - v.age_hours } : null;
    })
    .filter(r => r && r.left < 24)
    .sort((a, b) => a.left - b.left)
    .slice(0, 2)
    .forEach(r => actionItems.push({
      tag: r.id, cls: 'amber', title: r.label,
      sub: `还剩 ${fmtLeft(r.left)}`,
      jump: `data-jump-lab="${h(r.id)}"`,
      tip: `${r.id} 距 ${r.label} 还剩约 ${fmtLeft(r.left)}`,
      isCompact: true,
    }));
  dynAlerts.slice(0, 2).forEach(al => actionItems.push({
    tag: al.vid || '预警', cls: 'orange', title: '数据预警',
    sub: al.body,
    jump: `data-jump-lab="${h(al.vid || heroDiag?.id || '')}"`,
    tip: al.body,
  }));
  (dash.directives?.items || [])
    .filter(it => (it.level === 'orange' || it.level === 'red') && String(it.action || '').trim())
    .slice(0, 2)
    .forEach(it => actionItems.push({
      tag: '指令', cls: it.level === 'red' ? 'red' : 'amber', title: it.title,
      sub: it.action,
      jump: 'data-tab="lab"',
      tip: `${it.title}：${it.action}`,
    }));

  const actionHtml = `<div class="dyn-sec">
    <div class="dyn-sec-title">待处理${actionItems.length > 1 ? `（${actionItems.length}）` : ''}</div>
    ${actionItems.length
      ? `<div class="todo-list">${actionItems.slice(0, 4).map(t => t.isCompact
        ? `<button class="cp-row is-soon" ${t.jump} title="${h(t.tip || '')}"><b>${h(t.tag)}</b><span>${h(t.title)}</span><em>${h(t.sub)}</em></button>`
        : `<button class="todo-row" ${t.jump} title="${h(t.tip || '')}">
            <div class="todo-top"><span class="todo-tag ${t.cls}">${h(t.tag)}</span><b>${h(t.title)}</b><i class="ins-arr">›</i></div>
            <div class="todo-txt">${h(t.sub)}</div>
          </button>`).join('')}</div>`
      : `<div class="dyn-ok"><i></i><span>当前无待处理事项</span></div>`}
  </div>`;

  // Block 2: 最新数据简报（保留并带上自动采集节奏）
  const briefs = state?.metrics_briefings || [];
  const latestBrief = briefs[0] || null;
  const hasUnreadBrief = Boolean(latestBrief && latestBrief.id && latestBrief.id !== seenBriefingId);
  const briefTagCls = lvl => (lvl === 'red' ? 'red' : lvl === 'orange' ? 'amber' : lvl === 'green' ? 'green' : 'blue');
  const schedMeta = state?.metrics_schedule || {};
  const nextRunMatch = schedMeta.enabled !== false && schedMeta.next_run?.label ? String(schedMeta.next_run.label).match(/\d{2}:\d{2}/) : null;
  const briefSubMeta = latestBrief
    ? `${fmtCheckTime(latestBrief.created_at) || latestBrief.date || ''}${nextRunMatch ? ` · 下次 ${nextRunMatch[0]}` : ''}`
    : (nextRunMatch ? `下次 ${nextRunMatch[0]}` : '');
  const briefHtml = `<div class="dyn-sec">
    <div class="dyn-sec-title dyn-title-row">
      <span>数据简报${hasUnreadBrief ? '<i class="brief-unread" title="最新数据简报未读"></i>' : ''}</span>
      ${briefSubMeta ? `<em class="dyn-sub-ts">${h(briefSubMeta)}</em>` : ''}
    </div>
    ${latestBrief
      ? `<button class="todo-row brief-row ${hasUnreadBrief ? 'is-unread' : ''}" data-action="open-briefing-modal" data-brief-id="${h(latestBrief.id)}" title="点击查看完整数据简报与历史记录">
          <div class="todo-top"><span class="todo-tag ${briefTagCls(latestBrief.level)}">${h(latestBrief.generator === 'fallback' ? '规则摘要' : 'CodeBuddy')}</span><b>${h(latestBrief.title || '最新数据简报')}</b><i class="ins-arr">›</i></div>
          <div class="todo-txt">${h(latestBrief.summary || '')}</div>
        </button>`
      : `<button class="brief-empty-btn" data-action="run-briefing-only" ${briefingRunning ? 'disabled' : ''}>
          <span>${briefingRunning ? '正在调用 CodeBuddy 生成数据简报…' : '⚡ 点击生成首份数据简报（基于现有快照）'}</span>
          <i class="ins-arr">›</i>
        </button>`}
  </div>`;

  // Block 3: 全工作台动态流（按时间倒序汇总各模块真实变更）
  const parseActivityTs = raw => {
    const s = String(raw || '').trim();
    if (!s) return null;
    const norm = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s.replace(' ', 'T');
    const ms = Date.parse(norm);
    if (!Number.isFinite(ms)) return null;
    return { ms, dateKey: s.slice(0, 10), mmdd: s.slice(5, 10) };
  };
  const actEvents = [];
  const pushAct = (rawTs, kind, text, jump, tip = '') => {
    const ts = parseActivityTs(rawTs);
    if (!ts) return;
    actEvents.push({ ms: ts.ms, mmdd: ts.mmdd, kind, text, jump, tip: tip || text });
  };

  // 1) 对标库素材入库（按日合并）
  const matByDay = new Map();
  (state.materials || []).filter(m => m.source !== '航海万赞库' && m.created_at).forEach(m => {
    const dk = String(m.created_at).slice(0, 10);
    if (!matByDay.has(dk)) matByDay.set(dk, { ts: m.created_at, items: [] });
    const entry = matByDay.get(dk);
    if (String(m.created_at) > String(entry.ts)) entry.ts = m.created_at;
    entry.items.push(m);
  });
  [...matByDay.values()].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 2).forEach(({ ts, items }) => {
    const txt = items.length === 1 ? `入库：${items[0].title || '未命名素材'}` : `新入库 ${items.length} 条爆款素材`;
    pushAct(ts, '素材', txt, 'data-jump-bm="gallery"', items.map(x => x.title).filter(Boolean).slice(0, 3).join('；'));
  });

  // 2) 对标账号新增（按日合并）
  const crByDay = new Map();
  (state.creators || []).filter(c => c.source !== '航海对标账号' && c.source !== '个人实测' && (c.captured_at || c.updated_at)).forEach(c => {
    const rawTs = c.captured_at || c.updated_at;
    const dk = String(rawTs).slice(0, 10);
    if (!crByDay.has(dk)) crByDay.set(dk, { ts: rawTs, items: [] });
    const entry = crByDay.get(dk);
    if (String(rawTs) > String(entry.ts)) entry.ts = rawTs;
    entry.items.push(c);
  });
  [...crByDay.values()].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 1).forEach(({ ts, items }) => {
    const txt = items.length === 1 ? `新增账号：${items[0].name || '对标账号'}` : `新增 ${items.length} 个对标账号`;
    pushAct(ts, '账号', txt, 'data-jump-bm="creators"', items.map(x => x.name).filter(Boolean).slice(0, 3).join('、'));
  });

  // 3) 作品流转（定时 / 预填 / 发布归档）
  [...(pipe.ready || []), ...(pipe.producing || [])].forEach(ep => {
    if (ep.scheduled_publish_at) {
      pushAct(ep.prefill_at || ep.scheduled_publish_at, '定时', `${ep.video_id} 已定 ${fmtPushTime(ep.scheduled_publish_at)}`, `data-jump-studio="${h(`${ep.stage}:${ep.folder_name}`)}"`);
    } else if (ep.prefill_at) {
      pushAct(ep.prefill_at, '预填', `${ep.video_id} 已预填发布页`, `data-jump-studio="${h(`${ep.stage}:${ep.folder_name}`)}"`);
    }
  });
  (pipe.published || []).slice(0, 3).forEach(ep => {
    const pubTs = ep.archived_at || ep.publish_date;
    if (pubTs) {
      pushAct(pubTs, '发布', `${ep.video_id} 已发布：${ep.short_title || ep.publish_title || ''}`, `data-jump-lab="${h(ep.video_id || '')}"`);
    }
  });

  // 4) 选题策划（最新分析 / 新增）
  (state.topics || []).forEach(t => {
    if (t.analysis?.analyzed_at) {
      pushAct(t.analysis.analyzed_at, '选题', `AI 研判：${t.title || ''}`, 'data-tab="topics"');
    } else if (t.created_at) {
      pushAct(t.created_at, '选题', `新加选题：${t.title || ''}`, 'data-tab="topics"');
    }
  });

  // 5) 商单引擎变动
  (state.deals || []).slice(0, 3).forEach(d => {
    const dTs = d.updated_at || d.date;
    if (dTs && d.brand) {
      pushAct(dTs, '商单', `${d.brand} · ${d.status || '跟进中'}`, 'data-action="open-deals"');
    }
  });

  // 6) 最近一次定时/手动采集记录
  if (schedMeta.last_run_at) {
    pushAct(schedMeta.last_run_at, '采集', schedMeta.last_status === 'failed' ? '四端采集未完成' : '四端数据采集完成', 'data-action="open-schedule-modal"');
  }

  actEvents.sort((a, b) => b.ms - a.ms);
  const actFeedHtml = actEvents.length
    ? `<div class="dyn-sec">
        <div class="dyn-sec-title">最近动态</div>
        <div class="dyn-feed-list">${actEvents.slice(0, 5).map(ev => `
          <button class="dyn-feed-row" ${ev.jump} title="${h(ev.tip)}">
            <span class="dyn-date num">${h(ev.mmdd)}</span>
            <span class="dyn-ftitle"><em>${h(ev.kind)}</em>${h(ev.text)}</span>
          </button>`).join('')}</div>
      </div>`
    : '';

  const sidePanel = `<aside class="card ov-side">
    <div class="card-head" style="margin-bottom:0">
      <h2 class="card-title">工作台动态</h2>
      <span class="card-note">本批 ${h(bg.done)}/${h(bg.target)}</span>
    </div>
    ${flowHtml}
    <div class="ov-side-scroll">
      ${actionHtml}
      ${briefHtml}
      ${actFeedHtml}
    </div>
    <div class="dyn-mini-footer">
      <button class="dyn-mini-link" data-tab="topics">选题 <b class="num">${ctxsAll.filter(x => !x.isDoneOrApproved).length}</b></button>
      <i>·</i>
      <button class="dyn-mini-link" data-jump-bm="gallery">素材 <b class="num">${(state.materials || []).length}</b></button>
      <i>·</i>
      <button class="dyn-mini-link" data-jump-bm="creators">账号 <b class="num">${(state.creators || []).length}</b></button>
    </div>
  </aside>`;

  const deals = [...(state.deals || [])].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || '')) || String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
  );
  const inqDeals = deals.filter(d => d.status !== '未成交');
  const signedDeals = deals.filter(d => d.status === '已接单' || d.status === '已结款');
  const paidDeals = deals.filter(d => d.status === '已结款');
  const pendingDeals = deals.filter(d => d.status === '已接单');
  const paidTotal = paidDeals.reduce((s, d) => s + (Number(d.net) || 0), 0);
  const pendingTotal = pendingDeals.reduce((s, d) => s + (Number(d.net) || 0), 0);
  const highPurityCnt = videos.filter(v => String(v.xhs?.portrait?.grade || '').includes('高纯')).length;
  const pgyUnlocked = Number(fg.xhs_fans || 0) >= 1000;
  const latestDeal = deals[0] || null;
  const obStatusTxt = latestDeal
    ? `最近动态：${shortDate(latestDeal.date)} ${latestDeal.brand}（${latestDeal.mode} · ${latestDeal.status}${Number(latestDeal.net) > 0 ? ` · ¥${fmtNum(latestDeal.net)}` : ''}）`
    : `最近动态：待首单破冰 · CPE 免千粉门槛（高纯凭证 ${highPurityCnt} 篇）`;
  const moneyTip = pendingTotal > 0 ? `已结款 ¥${fmtNum(Math.round(paidTotal))} · 已接单待结算 ¥${fmtNum(Math.round(pendingTotal))}` : '累计已结款实际净到手金额';
  const bottomBar = `<footer class="card ov-bottombar">
    <div class="ob-left">
      <span class="ob-title ${pgyUnlocked || signedDeals.length ? 'is-live' : ''}"><i></i>商单变现 · ${pgyUnlocked ? '蒲公英已开通' : h(fg.xhs_stage_name || '蒲公英启航')}</span>
      <div class="ob-kpis">
        <span class="ob-kpi" title="${h(`小红书当前 ${fmtNum(fg.xhs_fans)} 粉，距 ${fmtNum(fg.xhs_target)} 粉开启蒲公英还差 ${fmtNum(fg.xhs_remaining)} 粉（${fg.xhs_pct}%）`)}"><span>千粉门槛</span><b class="num">${fmtNum(fg.xhs_fans)}/${fmtNum(fg.xhs_target)}</b></span>
        <span class="ob-kpi" title="当前有效商单询盘与在跟合作总数"><span>商单询盘</span><b class="num">${fmtNum(inqDeals.length)}</b></span>
        <span class="ob-kpi" title="已确认接单与已完结商单数"><span>已接单</span><b class="num">${fmtNum(signedDeals.length)}</b></span>
        <span class="ob-kpi ${paidTotal > 0 ? 'is-money' : ''}" title="${h(moneyTip)}"><span>商单收入</span><b class="num">¥${fmtNum(Math.round(paidTotal))}</b></span>
      </div>
    </div>
    <div class="ob-right">
      <button class="ob-dyn" data-action="open-deals" title="${h(obStatusTxt)}">${h(obStatusTxt)}</button>
      <button class="ob-act" data-action="open-deals">+ 记询盘</button>
      <button class="ob-link" data-tab="sponsor">商单引擎 ›</button>
    </div>
  </footer>`;

  return `<div class="ov-screen">
    <div class="ov-layout">
      <div class="ov-main">
        <div class="ov-top-2">${heroCard}${growthCard}</div>
        ${platCards}
      </div>
      ${sidePanel}
    </div>
    ${bottomBar}
  </div>`;
}

const ICO_PLAY = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4.5 3.2v9.6l8-4.8-8-4.8z"/></svg>';
const ICO_PAUSE = '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="3" width="3" height="10" rx="1"/><rect x="9" y="3" width="3" height="10" rx="1"/></svg>';
const ICO_VOL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2h2.6l3.4-2.8v9.2L5.1 9.8H2.5z" fill="currentColor" stroke="none"/><path d="M11 5.6a3.5 3.5 0 0 1 0 4.8"/><path d="M12.9 3.9a5.8 5.8 0 0 1 0 8.2"/></svg>';
const ICO_MUTE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2h2.6l3.4-2.8v9.2L5.1 9.8H2.5z" fill="currentColor" stroke="none"/><path d="M11 6l3 4m0-4l-3 4"/></svg>';
const ICO_FS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5l-4.2 4.2M6.5 13.5h-4v-4M2.5 13.5l4.2-4.2"/></svg>';
const ICO_CLEAR = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
const ICO_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6"/><path d="M10.8 5.2V3.9a1.4 1.4 0 0 0-1.4-1.4H3.9a1.4 1.4 0 0 0-1.4 1.4v5.5a1.4 1.4 0 0 0 1.4 1.4h1.3"/></svg>';

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ================= VIEW 2: 4-COLUMN REVIEW STUDIO ================= */
function _pad2(n) { return String(n).padStart(2, '0'); }
function _fmtDateYMD(d) { return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}`; }
function _parseLocalDT(str) {
  const m = String(str || '').replace('T', ' ').trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  return Number.isFinite(dt.getTime()) ? dt : null;
}
function _fmtLocalDT(dt) { return `${_fmtDateYMD(dt)} ${_pad2(dt.getHours())}:${_pad2(dt.getMinutes())}`; }
function _floor5Min(dt) {
  const d = new Date(dt.getTime());
  d.setMinutes(Math.floor(d.getMinutes() / 5) * 5, 0, 0);
  return d;
}
function _pubSettingsSnapshot() {
  const s = state?.settings || {};
  const bt = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(s.publish_schedule_time || '')) ? String(s.publish_schedule_time) : '18:30';
  const rawJ = Number(s.publish_schedule_jitter);
  const jitter = Number.isFinite(rawJ) ? Math.max(0, Math.min(30, Math.round(rawJ))) : 5;
  const decl = ['personal_opinion', 'ai_generated', 'none'].includes(String(s.publish_declaration || '')) ? String(s.publish_declaration) : 'personal_opinion';
  return {
    baseTime: bt,
    jitter,
    declaration: decl,
    enableOriginal: s.publish_enable_original !== false,
    xhsAiNote: s.publish_xhs_ai_note !== false,
    wxHideLocation: s.publish_wx_hide_location !== false,
    autoSubmit: s.publish_auto_submit !== false,
    biliPartition: String(s.publish_bili_partition || '人工智能').trim() || '人工智能',
  };
}
function _defaultPublishDate(baseTime, ep) {
  const epSched = _parseLocalDT(ep?.scheduled_publish_at || '');
  if (epSched && epSched.getTime() > Date.now() + 10 * 60 * 1000) return _fmtDateYMD(epSched);
  const now = new Date();
  const [hh, mm] = String(baseTime || '18:30').split(':').map(Number);
  const todayTarget = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number.isFinite(hh) ? hh : 18, Number.isFinite(mm) ? mm : 30, 0, 0);
  // 抖音要求距当前 ≥2 小时：今天基准时间不足 2h05m 自动顺延明天
  if (todayTarget.getTime() < now.getTime() + 125 * 60 * 1000) {
    const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return _fmtDateYMD(tmr);
  }
  return _fmtDateYMD(now);
}
function _minDyScheduleDate(jitterMins = 0) {
  // 留 5 分钟上传/填表缓冲，确保提单那一秒抖音仍满足 ≥2 小时
  const base = new Date(Date.now() + 125 * 60 * 1000);
  base.setSeconds(0, 0);
  const j = Math.max(0, Math.min(30, Math.round(Number(jitterMins) || 0)));
  if (j > 0) base.setMinutes(base.getMinutes() + Math.floor(Math.random() * (Math.min(j, 5) + 1)));
  return base;
}
function _rollPlatformSchedules(dateStr, baseTime, jitter) {
  const base = _parseLocalDT(`${dateStr} ${baseTime}`);
  const out = { xhs: '', dy: '', wx: '', bili: '' };
  const shifted = { xhs: false, dy: false, wx: false, bili: false };
  if (!base) return { rolled: out, shifted };
  const j = Math.max(0, Math.min(30, Math.round(Number(jitter) || 0)));
  const defaults = { xhs: 2, dy: -1, wx: -1, bili: -5 };
  const dyMinMs = Date.now() + 125 * 60 * 1000;
  const used = new Set();
  for (const pk of ['xhs', 'dy', 'wx', 'bili']) {
    let dt = null;
    if (j > 0) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const delta = Math.floor(Math.random() * (j * 2 + 1)) - j;
        const cand = new Date(base.getTime() + delta * 60000);
        const norm = pk === 'bili' ? _floor5Min(cand) : cand;
        const key = _fmtLocalDT(norm);
        dt = norm;
        if (!used.has(key)) break;
      }
    } else {
      const cand = new Date(base.getTime() + (defaults[pk] || 0) * 60000);
      dt = pk === 'bili' ? _floor5Min(cand) : cand;
    }
    if (pk === 'dy' && dt.getTime() < dyMinMs) {
      dt = _minDyScheduleDate(j);
      shifted.dy = true;
    }
    const formatted = _fmtLocalDT(dt);
    out[pk] = formatted;
    used.add(formatted);
  }
  return { rolled: out, shifted };
}
const PUB_DRAFT_STORE_KEY = 'qc_wb_pub_draft_v1';
function _loadPubDraftStore() {
  try { return JSON.parse(localStorage.getItem(PUB_DRAFT_STORE_KEY) || '{}') || {}; } catch { return {}; }
}
function _savePubDraftSnapshot(d) {
  if (!d || !d.epKey) return;
  try {
    const all = _loadPubDraftStore();
    all[d.epKey] = {
      enabled: Boolean(d.enabled),
      date: d.date,
      baseTime: d.baseTime,
      jitter: d.jitter,
      autoSubmit: Boolean(d.autoSubmit),
      forceReplace: Boolean(d.forceReplace),
      declaration: d.declaration,
      enableOriginal: Boolean(d.enableOriginal),
      xhsAiNote: Boolean(d.xhsAiNote),
      wxHideLocation: Boolean(d.wxHideLocation),
      biliPartition: d.biliPartition,
      platforms: d.platforms,
      rolled: d.rolled,
      shifted: d.shifted,
      sig: d.sig,
      savedAt: Date.now(),
    };
    // 只保留最近 12 期的界面草稿，防膨胀
    const keys = Object.keys(all);
    if (keys.length > 12) {
      keys.sort((a, b) => (all[b]?.savedAt || 0) - (all[a]?.savedAt || 0));
      keys.slice(12).forEach(k => { delete all[k]; });
    }
    localStorage.setItem(PUB_DRAFT_STORE_KEY, JSON.stringify(all));
  } catch {}
}
function ensurePubSchedDraft(ep, forceReroll = false) {
  const epKey = ep ? `${ep.stage}:${ep.folder_name}` : '';
  const cfg = _pubSettingsSnapshot();
  if (!pubSchedDraft || pubSchedDraft.epKey !== epKey) {
    const savedMap = _loadPubDraftStore();
    const saved = epKey ? savedMap[epKey] : null;
    const todayStr = _fmtDateYMD(new Date());
    const validSavedDate = saved?.date && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) && saved.date >= todayStr;
    const date = validSavedDate ? saved.date : _defaultPublishDate(cfg.baseTime, ep);
    const sig = `${date}|${cfg.baseTime}|${cfg.jitter}`;
    let rolled = null;
    let shifted = { xhs: false, dy: false, wx: false, bili: false };
    if (!forceReroll && saved && saved.sig === sig && saved.rolled && typeof saved.rolled === 'object') {
      rolled = { ...saved.rolled };
      shifted = { ...(saved.shifted || shifted) };
      // 读回后仅对尚未提交定时的抖音检查 <2h05m 安全顺延
      const dyRec = ep?.prefill_platforms?.dy;
      if (dyRec?.status !== 'scheduled') {
        const dyDt = _parseLocalDT(rolled.dy || '');
        if (!dyDt || dyDt.getTime() < Date.now() + 125 * 60 * 1000) {
          rolled.dy = _fmtLocalDT(_minDyScheduleDate(cfg.jitter));
          shifted.dy = true;
        }
      } else if (dyRec.scheduled_at) {
        rolled.dy = String(dyRec.scheduled_at).replace('T', ' ').slice(0, 16);
        shifted.dy = false;
      }
    } else {
      const rolledRes = _rollPlatformSchedules(date, cfg.baseTime, cfg.jitter);
      rolled = rolledRes.rolled;
      shifted = rolledRes.shifted;
    }
    pubSchedDraft = {
      epKey,
      enabled: saved?.enabled !== undefined ? Boolean(saved.enabled) : true,
      date,
      baseTime: saved?.baseTime && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(saved.baseTime) ? saved.baseTime : cfg.baseTime,
      jitter: Number.isFinite(Number(saved?.jitter)) ? Math.max(0, Math.min(30, Math.round(Number(saved.jitter)))) : cfg.jitter,
      autoSubmit: saved?.autoSubmit !== undefined ? Boolean(saved.autoSubmit) : cfg.autoSubmit,
      forceReplace: Boolean(saved?.forceReplace),
      declaration: ['personal_opinion', 'ai_generated', 'none'].includes(saved?.declaration) ? saved.declaration : cfg.declaration,
      enableOriginal: saved?.enableOriginal !== undefined ? Boolean(saved.enableOriginal) : cfg.enableOriginal,
      xhsAiNote: saved?.xhsAiNote !== undefined ? Boolean(saved.xhsAiNote) : cfg.xhsAiNote,
      wxHideLocation: saved?.wxHideLocation !== undefined ? Boolean(saved.wxHideLocation) : cfg.wxHideLocation,
      biliPartition: saved?.biliPartition ? String(saved.biliPartition) : cfg.biliPartition,
      platforms: (saved?.platforms && typeof saved.platforms === 'object')
        ? { xhs: saved.platforms.xhs !== false, dy: saved.platforms.dy !== false, wx: saved.platforms.wx !== false, bili: saved.platforms.bili !== false }
        : { xhs: true, dy: true, wx: true, bili: true },
      rolled,
      shifted,
      sig,
    };
    _savePubDraftSnapshot(pubSchedDraft);
    return pubSchedDraft;
  }
  const sig = `${pubSchedDraft.date}|${pubSchedDraft.baseTime}|${pubSchedDraft.jitter}`;
  if (forceReroll || pubSchedDraft.sig !== sig) {
    const rolledRes = _rollPlatformSchedules(pubSchedDraft.date, pubSchedDraft.baseTime, pubSchedDraft.jitter);
    const pf = ep?.prefill_platforms || {};
    for (const pk of ['xhs', 'dy', 'wx', 'bili']) {
      if (pf[pk]?.status === 'scheduled' && pf[pk]?.scheduled_at) {
        rolledRes.rolled[pk] = String(pf[pk].scheduled_at).replace('T', ' ').slice(0, 16);
        rolledRes.shifted[pk] = false;
      }
    }
    pubSchedDraft.rolled = rolledRes.rolled;
    pubSchedDraft.shifted = rolledRes.shifted;
    pubSchedDraft.sig = sig;
    _savePubDraftSnapshot(pubSchedDraft);
  }
  return pubSchedDraft;
}
function persistPubSettingsPatch(patch, immediate = false) {
  if (!state) return;
  state.settings = { ...(state.settings || {}), ...patch };
  clearTimeout(pubSettingsSaveTimer);
  const run = async () => {
    try {
      const saved = await post('/api/settings', patch);
      if (state && saved && typeof saved === 'object') {
        state.settings = { ...(state.settings || {}), ...saved };
      }
    } catch (err) {
      toast(`保存发布偏好失败：${err.message}`, 3200, 'error');
    }
  };
  if (immediate) run();
  else pubSettingsSaveTimer = setTimeout(run, 200);
}
function _topicSplitCounts(rawContent) {
  const parsed = splitPubContent(rawContent);
  const tags = String(parsed.hashtags || '').match(/#[^\s#]+/g) || [];
  return { total: tags.length, xhsBili: Math.min(tags.length, 10), dyWx: Math.min(tags.length, 5) };
}
function _dyLeadTimeWarn(dtStr) {
  const dt = _parseLocalDT(dtStr);
  if (!dt) return false;
  return dt.getTime() < Date.now() + 120 * 60 * 1000;
}
function _paintPubSchedTiles() {
  if (!pubSchedDraft) return;
  const grid = $('pubPlatGrid');
  if (!grid) return;
  const actEps = activeEpisodes();
  const ep = actEps.find(x => `${x.stage}:${x.folder_name}` === pubSchedDraft.epKey) || actEps[0];
  const pf = ep?.prefill_platforms || {};
  const meta = [['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['bili', 'B站']];
  grid.innerHTML = meta.map(([k, lbl]) => _pubPlatTileHtml(k, lbl, pubSchedDraft, pf[k])).join('');
  const pushWrap = $('pushWrap');
  if (pushWrap && ep) pushWrap.innerHTML = pushWrapHtml(ep);
}
function _pubPlatTileHtml(k, lbl, d, rec) {
  const on = Boolean(d.platforms[k]);
  const isScheduled = rec?.status === 'scheduled';
  const lockedFull = isScheduled && rec?.scheduled_at ? String(rec.scheduled_at).replace('T', ' ').slice(0, 16) : '';
  const full = lockedFull || d.rolled[k] || '';
  const dyShifted = Boolean(!isScheduled && d.enabled && k === 'dy' && d.shifted?.dy);
  const xhsDt = (!isScheduled && d.enabled && k === 'xhs') ? _parseLocalDT(full) : null;
  const xhsPlatformShift = Boolean(xhsDt && xhsDt.getTime() < Date.now() + 65 * 60 * 1000);
  const timeTxt = (isScheduled && lockedFull)
    ? (lockedFull.slice(0, 10) !== d.date ? `${lockedFull.slice(5, 10)} ${lockedFull.slice(11, 16)}` : lockedFull.slice(11, 16))
    : (d.enabled && full ? (dyShifted && full.slice(0, 10) !== d.date ? `次日 ${full.slice(11, 16)}` : full.slice(11, 16)) : '仅预填');
  const stCls = rec ? (rec.status === 'scheduled' ? 'is-sched' : (rec.status === 'ok' ? 'is-ok' : (rec.status === 'warning' ? 'is-warn' : (rec.status === 'draft_exists' ? 'is-skip' : 'is-err')))) : '';
  const stTxt = rec ? (rec.status === 'scheduled' ? '已定时' : (rec.status === 'ok' ? '已填' : (rec.status === 'warning' ? '待核' : (rec.status === 'draft_exists' ? '跳过' : (rec.status === 'login_required' ? '未登录' : '失败'))))) : '';
  const tileCls = [
    'pub-plat-tile',
    on ? 'is-on' : 'is-off',
    (!isScheduled && on && (dyShifted || xhsPlatformShift)) ? 'is-shifted' : '',
    rec?.status === 'error' ? 'is-err' : '',
  ].filter(Boolean).join(' ');
  const tipParts = [
    isScheduled && lockedFull ? `已定时 ${lockedFull}` : (d.enabled && full ? `预计 ${full}` : ''),
    dyShifted ? '原定不足 2 小时，已自动顺延至当前 2 小时后' : '',
    xhsPlatformShift ? '小红书定时不足 1 小时，平台会自动顺延约 1 小时' : '',
    rec?.account ? `@${rec.account}` : '',
    rec?.message ? humanizePrefillMsg(rec.message, lbl) : '',
  ].filter(Boolean);
  return `<div class="${tileCls}" data-plat-tile="${k}" title="${h(tipParts.join(' · '))}">
    <div class="pub-plat-row1">
      <label class="pub-plat-chk"><input type="checkbox" data-pub-plat="${k}" ${on ? 'checked' : ''}><span>${lbl}</span></label>
      ${rec ? `<button type="button" class="pub-plat-st ${stCls}" data-action="retry-prefill-one" data-plat="${k}">${stTxt}</button>` : ''}
    </div>
    <div class="pub-plat-row2">
      <span class="pub-plat-time">${h(timeTxt)}</span>
      ${dyShifted ? '<span class="pub-shift-pill">已顺延</span>' : (xhsPlatformShift ? '<span class="pub-shift-pill">约1h顺延</span>' : '')}
    </div>
  </div>`;
}

function pushWrapHtml(ep) {
  const v = ep.assets?.video;
  const P = pushUI && pushUI.folder === ep.folder_name ? pushUI : null;
  if (P?.status === 'running') {
    return `<button class="btn push-btn is-running" disabled><span class="pb-fill" style="width:${P.pct}%"></span><span class="pb-txt">${h(P.text || '正在处理…')} · ${P.pct}%</span></button>`;
  }
  if (P?.status === 'done') {
    return `<button class="btn push-btn is-done" disabled><span class="pb-fill" style="width:100%"></span><span class="pb-txt">✓ 已完成</span></button>`;
  }
  if (P?.status === 'failed') {
    return `<button class="btn push-btn is-failed" data-action="start-prefill-direct">⚠ 提交失败 · 点击重试</button><div class="push-err">${h(P.error || '')}</div>`;
  }
  const d = ensurePubSchedDraft(ep);
  const pf = ep.prefill_platforms || {};
  const selPlats = ['xhs', 'dy', 'wx', 'bili'].filter(k => d.platforms[k]);
  const pendingPlats = selPlats.filter(k => pf[k]?.status !== 'scheduled');
  const schedDoneCnt = selPlats.length - pendingPlats.length;
  const hasPrev = Boolean(ep.scheduled_publish_at || ep.prefill_at);
  let label = '';
  let extraCls = '';
  if (!d.enabled) {
    label = `预填发布页（${selPlats.length} 端 · 不点发布）`;
    extraCls = ' is-preview';
  } else if (!d.autoSubmit) {
    const cnt = pendingPlats.length || selPlats.length;
    label = `预填定时（${cnt} 端 · 停在发布前）`;
    extraCls = ' is-preview';
  } else if (selPlats.length && pendingPlats.length === 0) {
    label = `✓ 已全部定时（点此重发）`;
  } else if (schedDoneCnt > 0 && pendingPlats.length > 0) {
    label = `↻ 仅重试未完成（${pendingPlats.length} 端）`;
  } else {
    label = hasPrev ? `↻ 重新定时发布（${selPlats.length} 端）` : `一键定时发布（${selPlats.length} 端）`;
  }
  return `<button class="btn push-btn${extraCls}" data-action="start-prefill-direct" ${(!v || !selPlats.length) ? 'disabled' : ''}>${h(label)}</button>`;
}

function prefillStatusRowHtml(ep) {
  const pf = ep.prefill_platforms || {};
  const keys = [['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['bili', 'B站']];
  const hasAny = keys.some(([k]) => pf[k]);
  if (!hasAny) return '';
  return `<div class="pf-status-row">${keys.map(([k, lbl]) => {
    const r = pf[k];
    if (!r) return `<span class="pf-pill is-idle">${lbl}</span>`;
    const cls = r.status === 'scheduled' ? 'is-sched' : (r.status === 'ok' ? 'is-ok' : (r.status === 'warning' ? 'is-warn' : (r.status === 'draft_exists' ? 'is-skip' : 'is-err')));
    const ico = r.status === 'scheduled' ? '⏱' : (r.status === 'ok' ? '✓' : (r.status === 'warning' ? '!' : (r.status === 'draft_exists' ? '跳过' : '×')));
    const tipParts = [r.account ? `@${r.account}` : '', r.scheduled_at ? `定时 ${r.scheduled_at}` : '', r.reused_tab ? '复用页' : '新开页', r.video_reused ? '复用视频' : '', r.message || ''].filter(Boolean);
    return `<button type="button" class="pf-pill ${cls}" data-action="retry-prefill-one" data-plat="${k}" title="${h(tipParts.join(' · '))}">${lbl} ${ico}</button>`;
  }).join('')}</div>`;
}

function joinPubContent(body, hashtags) {
  const b = String(body || '').trim();
  const t = String(hashtags || '').trim();
  if (b && t) return b.includes(t) ? b : `${b}\n\n${t}`;
  return b || t;
}

function splitPubContent(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { body: '', hashtags: '' };
  const lines = text.split('\n');
  const bodyLines = [];
  const tagTokens = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      bodyLines.push('');
      continue;
    }
    const tokens = trimmed.split(/[\s,，、]+/).filter(Boolean);
    if (tokens.length && tokens.every(tok => /^#[^\s#]+$/.test(tok))) {
      tagTokens.push(...tokens);
    } else {
      bodyLines.push(line);
    }
  }
  let body = bodyLines.join('\n').trim();
  let hashtags = tagTokens.join(' ');
  if (!hashtags && body) {
    const inlineTags = body.match(/#[^\s#]+/g);
    if (inlineTags && inlineTags.length) {
      hashtags = inlineTags.join(' ');
      body = body.replace(/(?:[\s,，、]*#[^\s#]+)+$/g, '').trim();
    }
  }
  return { body, hashtags };
}

function getStageArticlesPool() {
  if (!articlesData) return [];
  return articleStageView === 'scheduled'
    ? (articlesData.scheduled || [])
    : (articlesData.drafts || []);
}

function filterArticlesByChannel(items, chan) {
  const list = Array.isArray(items) ? items : [];
  if (!chan || chan === 'all' || chan === 'active') return list;
  return list.filter(x => (x.channel || 'gzh') === chan);
}

async function fetchArticlesList(force = false) {
  if (articlesLoading && !force) return;
  articlesLoading = true;
  try {
    const r = await fetch('/api/articles', { cache: 'no-store' });
    if (r.ok) {
      articlesData = await r.json();
      const stagePool = getStageArticlesPool();
      const filtered = filterArticlesByChannel(stagePool, articleChannelFilter);
      const pool = filtered.length ? filtered : stagePool;
      if (!activeArticleKey || !pool.some(x => x.id === activeArticleKey)) {
        activeArticleKey = pool[0]?.id || '';
      }
      if (activeArticleKey) {
        const [st, ...rest] = activeArticleKey.split(':');
        await fetchArticleDoc(st, rest.join(':'), null, false);
      } else {
        activeArticleDoc = null;
      }
    }
  } finally {
    articlesLoading = false;
    if (tab === 'articles') render();
  }
}

async function fetchArticleDoc(stage, filename, style = null, doRender = true) {
  if (!filename) { activeArticleDoc = null; if (doRender) render(); return; }
  const q = new URLSearchParams({ stage, filename });
  if (style) q.set('style', style);
  const r = await fetch(`/api/articles/read?${q.toString()}`, { cache: 'no-store' });
  if (r.ok) {
    activeArticleDoc = await r.json();
    activeArticleKey = activeArticleDoc.id;
    articleShowXSync = Boolean(activeArticleDoc.channel === 'x' || String(activeArticleDoc.x_copy || '').trim());
  }
  if (doRender) render();
}

function showNewArticleModal(presetTitle = '', presetChannel = 'gzh') {
  const pendingTopics = (state?.topics || [])
    .filter(t => t.decision !== 'confirmed' && !t.episode_id && t.title)
    .slice(0, 14);
  openModal(`
    <div class="modal-head"><h3>新建文章（同步 Obsidian · 02_待发）</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    ${pendingTopics.length ? `<div class="modal-field">
      <span>从选题库一键填入（可选）</span>
      <div class="art-topic-chips">
        ${pendingTopics.map(t => `<button type="button" class="art-topic-chip ${t.title === presetTitle ? 'active' : ''}" data-art-pick-topic="${h(t.title)}">${h(cutStr(t.title, 22))}</button>`).join('')}
      </div>
    </div>` : ''}
    <div class="modal-field"><span>文章标题</span><input id="newArtTitleIn" value="${h(presetTitle)}" placeholder="例如：AI 时代，为什么判断力比执行力更稀缺"></div>
    <div class="modal-field"><span>目标发布渠道</span>
      <select id="newArtChannelSel" class="wb-select">
        <option value="gzh" ${presetChannel === 'gzh' ? 'selected' : ''}>微信公众号（长文排版 + HTML）</option>
        <option value="xhs_dy" ${presetChannel === 'xhs_dy' ? 'selected' : ''}>红抖图文（小红书 / 抖音图文版）</option>
        <option value="x" ${presetChannel === 'x' ? 'selected' : ''}>Twitter (X)（长帖 / 跨境实历专发）</option>
      </select>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-art-new">创建并打开编辑</button>
    </div>
  `);
  setTimeout(() => $('newArtTitleIn')?.focus(), 50);
}

function renderArticleStudio() {
  if (!articlesData && !articlesLoading) {
    setTimeout(() => fetchArticlesList(false), 0);
  }
  const draftsList = articlesData?.drafts || [];
  const schedList = articlesData?.scheduled || [];
  const stagePool = articleStageView === 'scheduled' ? schedList : draftsList;
  const covers = articlesData?.covers || [];
  const styles = articlesData?.styles || [
    { id: 'zen', name: '留白禅意' },
    { id: 'minimal', name: '极简黑白' },
    { id: 'medium', name: 'Medium 随笔' },
    { id: 'stripe', name: 'Stripe 文档' },
    { id: 'ft', name: 'FT 商业分析' },
  ];

  const gzhCnt = filterArticlesByChannel(stagePool, 'gzh').length;
  const xhsCnt = filterArticlesByChannel(stagePool, 'xhs_dy').length;
  const xCnt = filterArticlesByChannel(stagePool, 'x').length;
  const visibleDrafts = filterArticlesByChannel(stagePool, articleChannelFilter);

  const doc = activeArticleDoc;
  const curStyle = doc?.style || 'zen';
  const styleName = (styles.find(s => s.id === curStyle) || {}).name || '留白禅意';
  const curChan = doc?.channel || 'gzh';
  const isGzh = curChan === 'gzh';
  const isX = curChan === 'x';
  const isXhsDy = curChan === 'xhs_dy';
  const isScheduledStage = doc?.stage === 'scheduled';
  const chanBadgeMap = { gzh: '公众号', xhs_dy: '红抖', x: 'X' };

  const stageTabsHtml = `<div class="art-chan-pills" role="tablist" aria-label="文章状态文件夹">
    <button type="button" class="${articleStageView === 'draft' ? 'active' : ''}" data-art-stage="draft" title="对应本地文件夹：主线内容/02_待发/">待发<span class="num">${draftsList.length}</span></button>
    <button type="button" class="${articleStageView === 'scheduled' ? 'active' : ''}" data-art-stage="scheduled" title="对应本地文件夹：主线内容/03_已定时/">已定时<span class="num">${schedList.length}</span></button>
  </div>`;

  const chanTabsHtml = `<div class="art-chan-pills" role="tablist" aria-label="文章平台分类">
    <button type="button" class="${articleChannelFilter === 'all' ? 'active' : ''}" data-art-chan="all">全部<span class="num">${stagePool.length}</span></button>
    <button type="button" class="${articleChannelFilter === 'gzh' ? 'active' : ''}" data-art-chan="gzh">公众号<span class="num">${gzhCnt}</span></button>
    <button type="button" class="${articleChannelFilter === 'xhs_dy' ? 'active' : ''}" data-art-chan="xhs_dy">红抖图文<span class="num">${xhsCnt}</span></button>
    <button type="button" class="${articleChannelFilter === 'x' ? 'active' : ''}" data-art-chan="x">Twitter (X)<span class="num">${xCnt}</span></button>
  </div>`;

  const navItemsHtml = visibleDrafts.map(it => {
    const ch = it.channel || 'gzh';
    const isSched = it.stage === 'scheduled' || Boolean(it.scheduled_at);
    const badgeCls = `is-${ch}`;
    const badgeTxt = chanBadgeMap[ch] || '公众号';
    const rightTxt = isSched && it.scheduled_at ? `定时 ${it.scheduled_at.slice(5, 16)}` : `${fmtNum(it.word_count)} 字`;
    return `<button type="button" class="art-nav-item ${it.id === activeArticleKey ? 'active' : ''}" data-art-pick="${h(it.id)}" title="${h(it.title)}">
      <div class="art-nav-title">${h(it.title || it.stem || '未命名文章')}</div>
      <div class="art-nav-meta">
        <span class="art-nav-badge ${badgeCls}">${h(badgeTxt)}</span>
        <span>${h(rightTxt)}</span>
      </div>
    </button>`;
  }).join('');

  const headHtml = `<div class="art-head-bar">
    <div class="art-head-left">
      <h2 class="page-title">文字审批</h2>
      ${stageTabsHtml}
      ${chanTabsHtml}
    </div>
    <div class="studio-tools">
      <button type="button" class="btn btn-sm" data-tab="topics">去选题库挑题</button>
      <button type="button" class="btn btn-dark btn-sm" data-action="art-new-modal">+ 新建文章</button>
      <button type="button" class="btn btn-sm" data-action="art-reload">↻ 重载</button>
    </div>
  </div>`;

  if (!articlesData) {
    return `<div class="art-screen">${headHtml}<div class="card studio-empty"><h3>正在读取 Obsidian 文章库…</h3></div></div>`;
  }
  if (!visibleDrafts.length || !doc) {
    return `<div class="art-screen">${headHtml}<div class="card studio-empty">
      <div class="se-ico">✓</div>
      <h3>${articleStageView === 'scheduled' ? '「03_已定时」中暂无文章' : '当前分类下暂无待发文章'}</h3>
      <p>${articleStageView === 'scheduled'
        ? '在「待发」里点「一键定时发布」或「审核通过 · 挪入已定时」后，文件会自动挪入本地 03_已定时/ 文件夹。'
        : '点击「+ 新建文章」或去「选题策划」点「→ 写文章」，会直接创建到 Obsidian 主线内容/02_待发/。'}</p>
      <div class="se-act">
        <button type="button" class="btn btn-dark" data-action="art-new-modal">+ 新建文章</button>
        <button type="button" class="btn" data-tab="topics">去选题策划</button>
      </div>
    </div></div>`;
  }

  const titleLen = String(doc?.title || '').length;
  const titleMax = isXhsDy ? 20 : 64;
  const xLen = String(doc?.x_copy || '').length;
  const gzhCover = doc?.cover_url || '';
  const vertCoverObj = covers.find(c => c.name.startsWith('3比4') && (doc?.stem && c.name.includes(doc.stem.slice(0, 10))));
  const previewTitle = isX ? 'X 长帖预览' : (isXhsDy ? '图文预览' : '公众号预览');
  const showXBox = isX || articleShowXSync;
  const folderName = doc?.folder || (isScheduledStage ? '03_已定时' : '02_待发');

  return `<div class="art-screen">
    ${headHtml}
    <div class="art-workspace ${articleNavOpen ? '' : 'is-nav-collapsed'}">
      ${articleNavOpen ? `
      <!-- Left Sidebar: 竖向文章列表 + 贴边 ‹ 收缩箭头 -->
      <aside class="card art-nav-col">
        <div class="art-nav-head">
          <div class="art-nav-head-l"><b>${articleStageView === 'scheduled' ? '已定时' : '待发列表'}</b><span>${visibleDrafts.length} 篇</span></div>
          <button type="button" class="art-nav-arrow" data-action="art-toggle-nav" title="收起文章列表" aria-label="收起文章列表">‹</button>
        </div>
        <div class="art-nav-list" id="artNavList">${navItemsHtml}</div>
      </aside>
      ` : `
      <!-- Collapsed Left Edge Rail: 贴边 › 展开箭头 -->
      <button type="button" class="art-nav-rail" data-action="art-toggle-nav" title="展开文章列表（${visibleDrafts.length} 篇）" aria-label="展开文章列表">
        <span class="art-nav-arrow">›</span>
        <span class="art-nav-rail-lbl">文章列表</span>
        <span class="art-nav-rail-cnt">${visibleDrafts.length}</span>
      </button>
      `}
      <!-- Column 1: 渠道自适应预览（纯阅读滚动，不绑封面 click 放大，杜绝误跳封面） -->
      <section class="card art-col">
        <div class="stage-col-head">
          <h3 class="card-title stage-col-title">${previewTitle}</h3>
          <div class="art-preview-tools">
            ${isGzh ? `<select id="artStyleSel" class="sel-pill" style="padding:3px 8px;font-size:var(--fs-xs)">
              ${styles.map(s => `<option value="${h(s.id)}" ${s.id === curStyle ? 'selected' : ''}>${h(s.name)}</option>`).join('')}
            </select>` : ''}
            <button type="button" class="btn btn-sm" data-action="art-fullscreen-preview" title="单独弹出大屏审全文">放大预览</button>
            ${isGzh
              ? `<button type="button" class="btn btn-dark btn-sm" data-action="art-copy-html">复制 HTML</button>`
              : `<button type="button" class="btn btn-dark btn-sm" data-action="art-copy-body">复制全文</button>`}
          </div>
        </div>
        <div class="art-phone-shell">
          <div class="art-phone-bar">
            <span>${isX ? `${h(state?.config?.twitter_handle || 'Twitter (X)')} · Twitter (X)` : (isXhsDy ? '小红书 / 抖音图文' : `${h(state?.config?.gzh_name || wbSetup.account_name || wbSetup.brand_name || '公众号')} · ${h(styleName)}`)}</span>
            ${isGzh
              ? `<button type="button" class="art-pub-copy" data-action="art-refresh-html" ${articleBusy ? 'disabled' : ''}>↻ 刷新并导出 HTML</button>`
              : `<span>${fmtNum(doc?.word_count || 0)} 字</span>`}
          </div>
          <div class="art-phone-scroll" id="artPhoneScroll">
            ${isX ? `
              <div class="art-x-head">
                <div class="art-x-avatar">${h((wbSetup.brand_name || wbSetup.account_name || 'X').slice(0, 1).toUpperCase())}</div>
                <div><div style="font-weight:var(--fw-bold);font-size:var(--fs-body)">${h(wbSetup.brand_name || wbSetup.account_name || 'Twitter (X)')}</div><div style="font-size:var(--fs-xs);color:var(--muted)">${h(state?.config?.twitter_handle || 'Twitter (X)')} · Twitter (X) 专发</div></div>
              </div>
              <div class="art-x-notice">合规提醒：跨境金融 / 港卡等实历教程仅发 Twitter (X)，严禁同步小红书、抖音。</div>
            ` : (gzhCover ? `<img class="art-phone-cov" src="${h(gzhCover)}" alt="${h(doc?.title || '')}">` : '')}
            <div class="art-phone-head">
              <h4 id="artPhoneHeadTitle">${h(doc?.title || '未命名文章')}</h4>
              <span>${isX ? 'X Article / Thread' : (isXhsDy ? '小红书 · 抖音长图文' : h(state?.config?.gzh_name || wbSetup.account_name || wbSetup.brand_name || '公众号'))} · ${fmtNum(doc?.word_count || 0)} 字${isGzh && doc?.html_file ? ` · 已导出 HTML` : ''}</span>
            </div>
            <div id="artHtmlPreview" class="art-html-preview">${doc?.html || ''}</div>
          </div>
        </div>
      </section>

      <!-- Column 2: 纯编辑（已自动隐藏顶部 YAML 元数据，写回 Obsidian 自动保留原属性） / 封面审核 -->
      <section class="card art-col">
        <div class="stage-col-head">
          <div class="view-toggle">
            <button type="button" class="${articleMidTab === 'edit' ? 'active' : ''}" data-art-tab="edit">纯编辑（同步 Ob）</button>
            <button type="button" class="${articleMidTab === 'cover' ? 'active' : ''}" data-art-tab="cover">封面审核（${gzhCover ? '1' : '0'}/2）</button>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            ${articleMidTab === 'edit'
              ? `<button type="button" class="btn btn-sm" data-action="art-save" ${articleBusy ? 'disabled' : ''}>💾 保存同步 Obsidian</button>`
              : `<button type="button" class="btn btn-dark btn-sm" data-action="art-gen-cover-modal">✨ 一键生成封面</button>`}
          </div>
        </div>
        <div class="art-mid-body ${articleMidTab === 'cover' ? 'is-scroll' : ''}">
          ${articleMidTab === 'edit' ? `
            <textarea id="artMdIn" class="art-md-area" spellcheck="false" placeholder="直接在这里编辑正文 Markdown，保存后实时写回 Obsidian 原文件…">${h(doc?.content || '')}</textarea>
          ` : `
            <div class="art-cov-grid">
              <div class="art-cov-card">
                <div class="art-pub-box-head"><b>2.35:1 公众号横封</b><span>${h(doc?.cover_name || '未绑定')}</span></div>
                <div class="art-cov-preview" ${gzhCover ? `data-zoom="${h(gzhCover)}"` : ''}>
                  ${gzhCover ? `<img src="${h(gzhCover)}" alt="公众号横封">` : '<span class="card-note">暂未绑定横封，点右上角「✨ 一键生成封面」或下方选择</span>'}
                </div>
                <select id="artCoverSel" class="wb-select">
                  <option value="">不绑定封面</option>
                  ${covers.map(c => `<option value="${h(c.name)}" ${c.name === doc?.cover_name ? 'selected' : ''}>${h(c.name)}</option>`).join('')}
                </select>
              </div>
              <div class="art-cov-card">
                <div class="art-pub-box-head"><b>3:4 竖版封面（小红书 / 抖音图文）</b><span>${h(vertCoverObj?.name || '未匹配')}</span></div>
                <div class="art-cov-preview" ${vertCoverObj ? `data-zoom="${h(vertCoverObj.url)}"` : ''}>
                  ${vertCoverObj ? `<img src="${h(vertCoverObj.url)}" alt="3:4竖封">` : '<span class="card-note">如需竖封，点右上角「✨ 一键生成封面」选择 3:4 比例</span>'}
                </div>
              </div>
            </div>
          `}
        </div>
      </section>

      <!-- Column 3: 发布配置（标题实时联动同步本地 .md；状态变更同步挪动 02_待发 / 03_已定时 / 04_已发布） -->
      <section class="card art-col">
        <div class="stage-col-head">
          <h3 class="card-title stage-col-title">发布配置</h3>
          <span class="tag ${isScheduledStage ? 'blue' : 'amber'}">${isScheduledStage ? (doc?.scheduled_at ? `定时 ${h(doc.scheduled_at.slice(5, 16))}` : '已定时') : '待发'}</span>
        </div>

        <div class="art-pub-scroll">
          <div class="art-pub-box">
            <div class="art-pub-box-head">
              <span>发布归属</span>
              <span>${h(doc?.channel_label || '公众号')}</span>
            </div>
            <select id="artChannelSel" class="wb-select" style="padding:6px 10px;font-size:var(--fs-meta)">
              <option value="gzh" ${curChan === 'gzh' ? 'selected' : ''}>微信公众号（长文）</option>
              <option value="xhs_dy" ${curChan === 'xhs_dy' ? 'selected' : ''}>红抖图文（小红书 · 抖音）</option>
              <option value="x" ${curChan === 'x' ? 'selected' : ''}>Twitter (X) 专发</option>
            </select>
          </div>

          <div class="art-pub-box">
            <div class="art-pub-box-head">
              <span>发布标题 · <b id="artTitleLen" style="color:${titleLen > titleMax ? 'var(--red)' : 'var(--ink)'}">${titleLen}</b> / ${titleMax} 字</span>
              <button type="button" class="art-pub-copy" data-action="art-copy-title">复制</button>
            </div>
            <input id="artTitleIn" class="art-pub-title-in" value="${h(doc?.title || '')}" placeholder="修改标题会同步更新本地 Obsidian 文档标题">
          </div>

          ${!isX ? `<label class="art-sync-toggle">
            <span>同时写一条 Twitter (X) 同步推文（可选）</span>
            <input type="checkbox" id="artSyncXToggle" ${showXBox ? 'checked' : ''}>
          </label>` : ''}

          ${showXBox ? `
            <div class="art-pub-box is-grow">
              <div class="art-pub-box-head">
                <span>Twitter (X) ${isX ? '发布文案' : '同步文案'} · <b>${xLen}</b> 字</span>
                <div style="display:flex;gap:10px">
                  <button type="button" class="art-pub-copy" data-action="art-fill-x-suggest" title="把正文前几句填入做草稿，不点不填">✨ 提炼草稿</button>
                  <button type="button" class="art-pub-copy" data-action="art-copy-x">复制</button>
                </div>
              </div>
              <textarea id="artXCopyIn" class="art-pub-x-in" placeholder="默认留空，想发 X 时自己写，或点右上角「✨ 提炼草稿」…">${h(doc?.x_copy || '')}</textarea>
            </div>
          ` : `
            <div class="art-pub-box is-grow">
              <div class="art-pub-box-head">
                <span>${isXhsDy ? '图文配文 / 话题备注（选填）' : '公众号导语 / 摘要（选填）'}</span>
                <button type="button" class="art-pub-copy" data-action="art-copy-summary">复制</button>
              </div>
              <textarea id="artSummaryIn" class="art-pub-x-in" placeholder="${isXhsDy ? '选填：小红书 / 抖音话题标签或配文备注…' : '选填：公众号推送摘要，不填则用微信默认摘要…'}">${h(doc?.summary || '')}</textarea>
            </div>
          `}
        </div>

        <div class="art-pub-foot">
          <div class="art-pub-meta">
            <span>目录：</span>
            <b title="${h(`${folderName}/${doc?.filename || ''}`)}">${h(`${folderName}/${doc?.filename || ''}`)}</b>
            <span class="tag tag-xs green" style="margin-left:auto">同步 Ob</span>
          </div>
          <div class="art-pub-row">
            ${isScheduledStage
              ? `<button type="button" class="btn" data-action="art-move-draft" ${articleBusy ? 'disabled' : ''}>↩ 退回待发</button>`
              : `<button type="button" class="btn" data-action="art-save" ${articleBusy ? 'disabled' : ''}>同步到本地</button>`}
            ${isXhsDy
              ? `<button type="button" class="btn btn-dark" data-action="art-copy-body" ${articleBusy ? 'disabled' : ''}>复制图文正文</button>`
              : `<button type="button" class="btn btn-dark" data-action="art-prefill-modal" ${articleBusy ? 'disabled' : ''}>${isX ? '打开 X 预填' : '一键定时发布'}</button>`}
          </div>
          ${isScheduledStage
            ? `<button type="button" class="btn btn-green" style="width:100%" data-action="art-archive" ${articleBusy ? 'disabled' : ''}>✓ 我已发布 · 移入 04_已发布</button>`
            : `<button type="button" class="btn art-pub-approve" data-action="art-move-scheduled" ${articleBusy ? 'disabled' : ''}>✓ 审核通过 · 挪入 03_已定时</button>`}
        </div>
      </section>
    </div>
  </div>`;
}

function renderStudio() {
  const studioPool = activeEpisodes();
  const ep = studioPool.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || studioPool[0];
  if (!ep) {
    return `<div class="studio-head"><h2 class="page-title">视频审批</h2></div>
      <div class="card studio-empty">
        <div class="se-ico">✓</div>
        <h3>暂无「生产中」或「待发布」的视频</h3>
        <p>新视频立项后会出现在这里；已发布的作品数据请到「作品数据」查看。</p>
        <div class="se-act"><button class="btn btn-dark" data-action="open-new-ep">+ 新建视频任务</button><button class="btn" data-tab="topics">去选题策划</button><button class="btn" data-tab="lab">看已发布数据</button></div>
      </div>`;
  }
  const v = ep.assets?.video;
  const cu = ep.cover_urls || {};
  const c3x4 = cu['3x4'] || ep.cover_url || '';
  const c4x3 = cu['4x3'] || '';
  const c16x9 = cu['16x9'] || '';

  // 5 viral benchmark covers + my 3:4 cover inside 9:16 mobile feed
  const pool = viralFeedPool();
  const rivals = [];
  if (pool.length) {
    const start = (duelBatch * 5) % pool.length;
    for (let i = 0; i < Math.min(5, pool.length); i++) {
      rivals.push(pool[(start + i) % pool.length]);
    }
  }
  const feedItems = [];
  if (rivals[0]) feedItems.push({ kind: 'rival', m: rivals[0] });
  feedItems.push({ kind: 'mine', ep, cover: c3x4 });
  rivals.slice(1).forEach(m => feedItems.push({ kind: 'rival', m }));

  const switcher = studioPool.map(x => {
    const k = `${x.stage}:${x.folder_name}`;
    const dotCls = x.stage === 'ready' ? 'is-ready' : 'is-prod';
    const stLbl = x.stage === 'ready' ? '待发布' : '生产中';
    return `<button class="ep-pill ${k === `${ep.stage}:${ep.folder_name}` ? 'active' : ''} ${dotCls}" data-studio-ep="${h(k)}" title="${h(x.publish_title || x.short_title || '')}"><i></i><b>${h(x.video_id)}</b><em>${stLbl}</em></button>`;
  }).join('');
  const isReady = ep.stage === 'ready';
  const flowHtml = `<div class="ep-flow">
      <span class="${isReady ? 'is-done' : 'is-cur'}">生产中</span><i>›</i>
      <span class="${isReady ? 'is-cur' : ''}">待发布</span><i>›</i>
      <span>已发布</span>
    </div>`;

  const pubTitleVal = ep.publish_title || ep.short_title || '';
  const titleOver = pubTitleVal.length > 20;
  const covCount = [c3x4, c16x9].filter(Boolean).length;

  return `<div class="studio-screen">
    <div class="studio-head">
      <div class="studio-head-left">
        <h2 class="page-title">视频审批</h2>
        ${flowHtml}
        <div class="ep-pills">${switcher}</div>
      </div>
      <div class="studio-tools">
        <button class="btn btn-sm" data-action="open-new-ep">+ 新建视频</button>
        <button class="btn btn-sm" data-action="open-finder">📂 Finder</button>
      </div>
    </div>

    <div class="studio-workspace">
      <!-- Column 1: 9:19.5 Simulated Mobile Phone Dual-Column Discovery Feed -->
      <section class="card studio-col studio-feed-col">
        <div class="stage-col-head">
          <h3 class="card-title stage-col-title">手机信息流</h3>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="tag tag-xs">19.5:9</span>
            <button class="btn btn-sm" data-action="swap-rival">换一批 ↻</button>
          </div>
        </div>
        <div class="feed-stage">
          <div class="phone-feed-frame">
            <div class="pf-statusbar"><span>16:30</span><span>5G 100%</span></div>
            <div class="pf-tabs"><span>关注</span><b>发现</b><span>附近</span></div>
            <div class="pf-scroll">
              <div class="xhs-sim-cols">
                ${feedItems.map(item => item.kind === 'mine' ? `
                  <div class="sim-note mine">
                    ${item.cover ? `<img src="${h(item.cover)}" data-zoom="${h(item.cover)}" data-cap="${h(ep.video_id)} · 3:4 封面" alt="">` : '<div class="cov-missing" style="aspect-ratio:3/4">待出封面</div>'}
                    <div class="sim-cap">
                      <div class="sim-t">${h(pubTitleVal)}</div>
                      <div class="sim-meta"><span class="sim-author">${h(wbSetup.account_name || wbSetup.brand_name || '我的账号')}</span><span style="color:var(--blue);font-weight:var(--fw-bold);flex-shrink:0">本期</span></div>
                    </div>
                  </div>
                ` : `
                  <div class="sim-note">
                    <img loading="lazy" referrerpolicy="no-referrer" src="${h(item.m.cover_url)}" data-zoom="${h(item.m.cover_url)}" data-cap="${h(item.m.author || '')}" alt="">
                    <div class="sim-cap">
                      <div class="sim-t">${h(item.m.title || '对标笔记')}</div>
                      <div class="sim-meta">${renderAuthorLink(item.m.author, resolveSafeAuthorUrl(item.m, buildTokenizedProfileMaps()), 'sim-author', { rawUrl: item.m.author_url, stopProp: true })}<span style="flex-shrink:0">♡${compact(item.m.metrics?.likes)}</span></div>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Column 2: Strict 9:16 Native Video Review + Pixel-Accurate Safe Zone Overlay -->
      <section class="card studio-col studio-video-col">
        <div class="stage-col-head">
          <h3 class="card-title stage-col-title">视频审核</h3>
          <div style="display:flex;gap:6px;align-items:center">
            <button class="btn btn-sm" data-action="zoom-video" ${!ep.video_url ? 'disabled' : ''}>放大</button>
            <button class="btn btn-sm ${safeZoneOn ? 'btn-accent' : ''}" data-action="toggle-safe">${safeZoneOn ? '✓ 安全区红线已开' : '⊞ 安全区红线'}</button>
          </div>
        </div>
        <div class="video-stage">
          <div id="phoneFrame" class="phone-frame" data-action="toggle-play">
            ${ep.video_url
              ? `<video id="studioVideo" preload="metadata" playsinline disablepictureinpicture controlslist="nodownload nofullscreen noremoteplayback" src="${h(ep.video_url)}" poster="${h(c3x4)}"></video>`
              : '<div class="cover-empty" style="color:#94a3b8;height:100%">未导出 MP4</div>'}
            <div class="safe-overlay ${safeZoneOn ? 'on' : ''}">
              <div class="safe-l"></div><div class="safe-r"></div>
              <div class="safe-t"></div><div class="safe-b"></div>
              <span class="safe-lbl">左右 70px 裁切带 · 顶 220 / 底 1600</span>
            </div>
          </div>
        </div>
        <div class="vid-ctrl">
          <button id="vidPlayBtn" class="vid-btn" type="button" data-action="toggle-play" ${!ep.video_url ? 'disabled' : ''}>${ICO_PLAY}</button>
          <input id="vidSeek" class="vid-seek" type="range" min="0" max="1000" value="0" ${!ep.video_url ? 'disabled' : ''}>
          <span id="vidTime" class="vid-time">0:00 / 0:00</span>
          <button id="vidMuteBtn" class="vid-btn" type="button" data-action="toggle-mute" ${!ep.video_url ? 'disabled' : ''}>${ICO_VOL}</button>
          <button id="vidFsBtn" class="vid-btn" type="button" data-action="zoom-video" title="弹窗放大播放" ${!ep.video_url ? 'disabled' : ''}>${ICO_FS}</button>
        </div>
      </section>

      <!-- Column 3: Main Cover Audit (Top: 3:4 Vertical / Bottom: 16:9 Horizontal w/ 4:3 Safe Zone) -->
      <section class="card studio-col studio-cov-col">
        <div class="stage-col-head">
          <h3 class="card-title stage-col-title">封面审核</h3>
          <div style="display:flex;gap:6px;align-items:center">
            <button class="btn btn-sm ${coverSafeOn ? 'btn-accent' : ''}" data-action="toggle-cover-safe">${coverSafeOn ? '✓ 4:3安全区已开' : '⊞ 4:3安全区'}</button>
            <span class="tag ${covCount === 2 ? 'green' : 'amber'}">${covCount}/2</span>
          </div>
        </div>
        <div class="cov-v-stack">
          <div class="cov-card cov-card-3x4">
            <div class="cov-sublbl"><span>3:4 竖封</span><span class="card-note">${c3x4 ? '已出' : '待出'}</span></div>
            <div class="cov-media-stage">
              <div class="cov-media is-3x4">
                ${c3x4
                  ? `<img src="${h(c3x4)}" data-zoom="${h(c3x4)}" data-cap="${h(ep.video_id)} · 3:4 封面" alt="">`
                  : (() => {
                      const covOpts = Array.isArray(ep.cover_options) ? ep.cover_options : [];
                      const curRaw = String(ep.cover_title || covOpts[0] || '').trim();
                      const covConf = Boolean(ep.cover_confirmed);
                      const covDisplay = (!covConf && covOpts.length > 1 && curRaw === String(covOpts[0] || '').trim())
                        ? covOpts.map((opt, idx) => `${idx + 1}. ${String(opt).replace(/\n+/g, ' / ')}`).join('\n\n')
                        : curRaw;
                      return `<div class="cov-draft">
                        <textarea id="covTitleIn" class="cov-draft-ta" placeholder="未拟封面文案" aria-label="3:4 封面文案">${h(covDisplay)}</textarea>
                        <div class="cov-draft-foot">
                          <span id="covConfState" class="tag ${covConf ? 'green' : 'amber'}">${covConf ? '✓ 已定稿' : '待定'}</span>
                          <button type="button" id="covConfirmBtn" class="btn btn-sm ${covConf ? '' : 'btn-accent'}" data-action="confirm-cover-title">确认最终版</button>
                        </div>
                      </div>`;
                    })()}
              </div>
            </div>
          </div>
          <div class="cov-card cov-card-16x9">
            <div class="cov-sublbl"><span>16:9 横封</span><span class="card-note">${c16x9 ? '已出' : (c4x3 ? '旧版4:3已存' : '待出')}</span></div>
            <div class="cov-media-stage">
              <div class="cov-media is-16x9">
                ${c16x9
                  ? `<img src="${h(c16x9)}" data-zoom="${h(c16x9)}" data-cap="${h(ep.video_id)} · 16:9 封面" data-safe-4x3="1" alt="">`
                  : `<div class="cov-missing">未出 16:9</div>`}
                <div class="cover-safe-overlay ${coverSafeOn ? 'on' : ''}">
                  <div class="csafe-l"></div><div class="csafe-r"></div>
                  <span class="csafe-lbl">4:3 安全区</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Column 4: 4-Platform Publish Config -->
      <div class="studio-right">
        ${(() => {
          const pd = ensurePubSchedDraft(ep);
          const contentRaw = joinPubContent(ep.publish_body, ep.hashtags);
          const tCnt = _topicSplitCounts(contentRaw);
          const pfMap = ep.prefill_platforms || {};
          const epKey = `${ep.stage}:${ep.folder_name}`;
          const syncSt = (pubMetaState.epKey === epKey) ? pubMetaState.status : 'synced';
          const syncTxt = syncSt === 'saving' ? '保存中…' : (syncSt === 'dirty' ? '待保存' : (syncSt === 'error' ? '同步失败 · 点重试' : '已自动同步'));
          const syncCls = syncSt === 'error' ? 'is-err' : ((syncSt === 'saving' || syncSt === 'dirty') ? 'is-dirty' : 'is-synced');
          return `<section class="card studio-col studio-pub-card">
            <div class="stage-col-head">
              <h3 class="card-title stage-col-title">四端发布配置</h3>
              ${v ? `<span class="tag blue">${v.size_mb} MB · ${covCount}/2 封</span>` : '<span class="tag amber">待导出 MP4</span>'}
            </div>
            <div class="pub-body-scroll">
              <div class="pub-fields">
              <div class="copy-field">
                <div class="cf-head">
                  <span class="copy-field-lbl">发布标题 · <b id="pubTitleLen" class="cf-len ${titleOver ? 'is-over' : ''}">${pubTitleVal.length}</b> / 20</span>
                  <button type="button" class="cf-copy" data-copy-input="pubTitleIn" title="复制标题">复制</button>
                </div>
                <input id="pubTitleIn" class="cf-input" value="${h(pubTitleVal)}" placeholder="输入四端发布标题（小红书建议 ≤ 20 字）">
              </div>
              <div class="copy-field is-compact">
                <div class="cf-head">
                  <span class="cf-head-left">
                    <span class="copy-field-lbl">正文 / 话题</span>
                    <span id="pubTagSplitMeta" class="cf-split-meta ${tCnt.total > 10 ? 'is-warn' : ''}">小红书·B站 ${tCnt.xhsBili}/10 · 抖·视 ${tCnt.dyWx}/5</span>
                  </span>
                  <button type="button" class="cf-copy" data-copy-input="pubContentIn" title="复制正文与话题">复制</button>
                </div>
                <textarea id="pubContentIn" class="cf-ta" placeholder="话题如 #AI工具 #效率神器；正文写上方">${h(contentRaw)}</textarea>
              </div>
            </div>

            <div class="pub-sched-card">
              <div class="pub-sched-top">
                <label class="pub-toggle-lbl"><input type="checkbox" id="pubSchedOn" ${pd.enabled ? 'checked' : ''}><span>定时发布</span></label>
                <div class="pub-jitter-ctl">
                  <select id="pubJitterSel" class="pub-jitter-sel" aria-label="随机波动分钟" ${pd.enabled ? '' : 'disabled'}>
                    ${[0, 3, 5, 10, 15].map(n => `<option value="${n}" ${pd.jitter === n ? 'selected' : ''}>${n === 0 ? '固定错峰' : `±${n} 分钟`}</option>`).join('')}
                  </select>
                  <button type="button" class="pub-reroll-btn" id="pubRerollBtn" data-action="reroll-pub-sched" title="重新随机生成四端时间" ${pd.enabled ? '' : 'disabled'}>↻ 重随</button>
                </div>
              </div>
              <div class="pub-sched-dt">
                <input id="pubSchedDate" class="pub-mini-in" type="date" value="${h(pd.date)}" aria-label="发布日期" ${pd.enabled ? '' : 'disabled'}>
                <button type="button" id="pubTimeBtn" class="pub-time-trigger" data-action="toggle-pub-time-pop" aria-label="基准时间" ${pd.enabled ? '' : 'disabled'}>
                  <span id="pubTimeTxt">${h(pd.baseTime)}</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
                </button>
              </div>
              <div id="pubPlatGrid" class="pub-plat-grid">
                ${[['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['bili', 'B站']].map(([k, lbl]) => _pubPlatTileHtml(k, lbl, pd, pfMap[k])).join('')}
              </div>
              <div class="pub-mode-seg" role="group" aria-label="提交方式">
                <button type="button" class="pub-mode-btn is-preview ${!pd.autoSubmit ? 'is-active' : ''}" data-action="set-pub-submit-mode" data-auto-submit="0" ${pd.enabled ? '' : 'disabled'}>停在发布前（不点发布）</button>
                <button type="button" class="pub-mode-btn ${pd.autoSubmit ? 'is-active' : ''}" data-action="set-pub-submit-mode" data-auto-submit="1" ${pd.enabled ? '' : 'disabled'}>自动提交定时</button>
              </div>
            </div>

            <div class="pub-opts-card">
              <div class="pub-opts-row">
                <label class="pub-opt-field">
                  <span class="pub-opt-lbl">内容声明</span>
                  <select id="pubDeclSel" class="pub-mini-in">
                    <option value="personal_opinion" ${pd.declaration === 'personal_opinion' ? 'selected' : ''}>个人观点 / 仅供参考</option>
                    <option value="ai_generated" ${pd.declaration === 'ai_generated' ? 'selected' : ''}>含 AI 生成内容</option>
                    <option value="none" ${pd.declaration === 'none' ? 'selected' : ''}>不自动选</option>
                  </select>
                </label>
                <label class="pub-opt-field">
                  <span class="pub-opt-lbl">B站分区</span>
                  <input id="pubBiliPart" class="pub-mini-in" value="${h(pd.biliPartition)}" placeholder="人工智能">
                </label>
              </div>
              <div class="pub-chip-toggles">
                <label class="pub-chip-tog ${pd.enableOriginal ? 'is-on' : ''}"><input type="checkbox" id="pubOptOrig" ${pd.enableOriginal ? 'checked' : ''}>原创</label>
                <label class="pub-chip-tog ${pd.xhsAiNote ? 'is-on' : ''}"><input type="checkbox" id="pubOptXhsAi" ${pd.xhsAiNote ? 'checked' : ''}>AI合成</label>
                <label class="pub-chip-tog ${pd.wxHideLocation ? 'is-on' : ''}"><input type="checkbox" id="pubOptWxNoLoc" ${pd.wxHideLocation ? 'checked' : ''}>隐位置</label>
                <label class="pub-chip-tog ${pd.forceReplace ? 'is-on' : ''}"><input type="checkbox" id="pubOptForceReplace" ${pd.forceReplace ? 'checked' : ''}>覆写草稿</label>
              </div>
            </div>
            </div>

            <div class="pub-foot">
              <div class="pub-channel">
                <span class="pub-channel-left"><b id="pubSyncPlan">${h(ep.plan_file || '发布文案.md')}</b><button type="button" id="pubSyncState" class="sync-badge ${syncCls}" data-action="save-pub-meta" title="${h(pubMetaState.error || '改动已自动同步，点击可立即强刷')}">${syncTxt}</button></span>
                ${(() => {
                  const pfEntries = ['xhs', 'dy', 'wx', 'bili'].map(k => pfMap[k]).filter(Boolean);
                  const sCnt = pfEntries.filter(r => r.status === 'scheduled').length;
                  const oCnt = pfEntries.filter(r => r.status === 'ok').length;
                  const eCnt = pfEntries.filter(r => r.status === 'error' || r.status === 'login_required').length;
                  const wCnt = pfEntries.filter(r => r.status === 'warning' || r.status === 'draft_exists').length;
                  const hasIssues = eCnt > 0 || wCnt > 0;
                  const hasAnyRec = pfEntries.length > 0 || Boolean(ep.prefill_at);
                  const recheckBtn = hasAnyRec
                    ? `<button type="button" class="pub-reroll-btn" data-action="verify-scheduled" title="只读查后台作品列表核实是否已定时（绝不新建）">复核</button>`
                    : '';
                  if (hasIssues) {
                    const txt = sCnt > 0
                      ? `成功 ${sCnt} · ${eCnt ? `失败 ${eCnt}` : `待核 ${wCnt}`}`
                      : (eCnt > 0 ? `失败 ${eCnt}${wCnt ? ` · 待核 ${wCnt}` : ''}` : `待核 ${wCnt} 端`);
                    return `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0">${recheckBtn}<button type="button" id="pubErrPopBtn" class="pub-err-pop-btn ${eCnt === 0 ? 'is-warn' : ''}" data-action="toggle-pub-err-pop" title="点击查看各端报错与重试">${txt} ▾</button></span>`;
                  }
                  if (ep.scheduled_publish_at) return `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0">${recheckBtn}<em class="pub-sched-pill">⏱ ${h(fmtPushTime(ep.scheduled_publish_at))}</em></span>`;
                  if (oCnt > 0) return `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0">${recheckBtn}<em class="pub-pushed-pill">✓ 已填齐</em></span>`;
                  return ep.prefill_at ? `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0">${recheckBtn}<em class="pub-pushed-pill">✓ 已预填 ${h(fmtPushTime(ep.prefill_at))}</em></span>` : '';
                })()}
              </div>
              ${ep.auto_archive_last_error ? `<div class="push-err">自动归档异常：${h(ep.auto_archive_last_error)}</div>` : ''}
              <div class="studio-btn-row">
                <div id="pushWrap" class="push-wrap">${pushWrapHtml(ep)}</div>
              </div>
              <div class="studio-sub-actions">
                ${isReady
                  ? `<button class="btn btn-sm btn-green" style="width:100%" data-action="open-archive">✓ 我已发布 · 更新为已发布</button>`
                  : `<button class="btn btn-sm" style="width:100%" data-action="approve-episode" ${!v ? 'disabled' : ''}>仅转入待发布</button>`}
              </div>
            </div>
          </section>`;
        })()}
      </div>
    </div>
  </div>`;
}

/* ================= VIEW 2: 对标库（爆款素材库 + 对标账号） ================= */
const normScope = s => (s && s !== 'all' ? String(s) : scopePrimary());
const itemScopes = x => {
  if (Array.isArray(x?.account_scopes) && x.account_scopes.length) {
    const valid = x.account_scopes.map(s => String(s || '').trim()).filter(Boolean);
    if (valid.length) return valid;
  }
  return [normScope(x?.account_scope)];
};

function renderSearchPill(id, placeholder, value, extraCls = '') {
  const val = String(value || '');
  return `<div class="search-pill${extraCls ? ' ' + extraCls : ''}">
    <label class="search-main"><span aria-hidden="true">🔍</span><input id="${id}" placeholder="${h(placeholder)}" value="${h(val)}"></label>
    <button type="button" class="search-clear" data-clear-search="${id}" aria-label="清空搜索" title="清空"${val ? '' : ' disabled'}>${ICO_CLEAR}</button>
  </div>`;
}

function syncSearchClearBtn(inputEl) {
  const id = typeof inputEl === 'string' ? inputEl : inputEl?.id;
  if (!id) return;
  const el = typeof inputEl === 'string' ? $(id) : inputEl;
  const clearBtn = document.querySelector(`[data-clear-search="${id}"]`);
  if (clearBtn) clearBtn.disabled = !(el && el.value.length > 0);
}

function renderScopeTabs(items, activeScope, attrName) {
  const totalAll = items.length;
  const scopes = scopeList();
  const btns = scopes.map(sc => {
    const cnt = items.filter(x => itemScopes(x).includes(sc)).length;
    return `<button type="button" class="${activeScope === sc ? 'active' : ''}" ${attrName}="${h(sc)}">${h(sc)}<span class="num">${cnt}</span></button>`;
  }).join('');
  return `<div class="view-toggle scope-tabs-pill" role="tablist" aria-label="分组筛选">
    <button type="button" class="${activeScope === 'all' ? 'active' : ''}" ${attrName}="all">全部<span class="num">${totalAll}</span></button>
    ${btns}
  </div>`;
}

function renderScopeBadges(item, attrName, idVal, interactive = true) {
  const scopes = itemScopes(item);
  const allScopes = scopeList();
  const clsMap = ['ai', 'aigc', 'sc-2', 'sc-3'];
  return scopes.map(sc => {
    const idx = allScopes.indexOf(sc);
    const cls = clsMap[idx >= 0 ? idx % clsMap.length : 0];
    if (!interactive) return `<span class="scope-tag ${cls}">${h(sc)}</span>`;
    const tip = scopes.length > 1 ? `点击移除 ${sc}` : `点击切换分组（${allScopes.join(' / ')}）`;
    return `<button type="button" class="scope-tag ${cls}" ${attrName}="${h(idVal)}" data-scope-val="${h(sc)}" title="${h(tip)}">${h(sc)}</button>`;
  }).join('');
}

function nextScopesAfterClick(curScopes, clickedScope) {
  const allScopes = scopeList();
  if (curScopes.length > 1) {
    const rest = curScopes.filter(s => s !== clickedScope);
    return rest.length ? rest : [clickedScope];
  }
  const idx = allScopes.indexOf(curScopes[0]);
  const next = allScopes[(idx >= 0 ? idx + 1 : 0) % allScopes.length];
  return [next];
}

function buildGalleryData() {
  const mats = state?.materials || [];
  const topicRefIds = new Set((state?.topics || []).flatMap(t => t.references || []));
  const q = radarQuery.trim().toLowerCase();
  const list = mats.filter(m => {
    const scopes = itemScopes(m);
    if (radarScope !== 'all' && !scopes.includes(radarScope)) return false;
    if (q && ![m.ref_code, m.id, m.title, m.author, m.brand_name, m.source, ...scopes, ...(m.hashtags || [])].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  if (radarSort === 'ratio_desc') {
    list.sort((a, b) => fanLikeRatioNum(b) - fanLikeRatioNum(a) || ((b.metrics?.likes || 0) - (a.metrics?.likes || 0)));
  } else if (radarSort === 'saves_desc') {
    list.sort((a, b) => (b.metrics?.saves || 0) - (a.metrics?.saves || 0) || ((b.metrics?.likes || 0) - (a.metrics?.likes || 0)));
  } else if (radarSort === 'collected_desc') {
    list.sort((a, b) =>
      collectKey(b).slice(0, 10).localeCompare(collectKey(a).slice(0, 10))
      || String(b.published_at || '').localeCompare(String(a.published_at || ''))
      || ((b.metrics?.likes || 0) - (a.metrics?.likes || 0))
    );
  } else if (radarSort === 'likes_desc') {
    list.sort((a, b) => (b.metrics?.likes || 0) - (a.metrics?.likes || 0));
  } else {
    list.sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));
  }
  const perPage = radarPageSize;
  const totalP = Math.max(1, Math.ceil(list.length / perPage));
  if (radarPage > totalP) radarPage = totalP;
  const shown = list.slice((radarPage - 1) * perPage, radarPage * perPage);
  return { list, shown, totalP, topicRefIds };
}

function pageSizeOptions(cur) {
  return [10, 20, 50].map(n => `<option value="${n}" ${cur === n ? 'selected' : ''}>${n} 条/页</option>`).join('');
}

function renderCoverBox(url, boxCls, cap = '', extraHtml = '') {
  if (!url) return `<div class="${boxCls}">${extraHtml}</div>`;
  return `<div class="${boxCls} cover-fit-box"><img loading="lazy" referrerpolicy="no-referrer" src="${h(url)}" data-zoom="${h(url)}"${cap ? ` data-cap="${h(cap)}"` : ''} alt="">${extraHtml}</div>`;
}

function adaptCoverFit(img) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  const box = img.closest('.cover-fit-box');
  if (!box) return;
  const ratio = img.naturalWidth / img.naturalHeight;
  const isNon34 = Math.abs(ratio - 0.75) > 0.08;
  box.classList.toggle('is-non34', isNon34);
  if (isNon34) {
    const src = img.currentSrc || img.src || '';
    if (src) box.style.setProperty('--cover-bg', `url("${safeCssUrl(src)}")`);
  } else {
    box.style.removeProperty('--cover-bg');
  }
}

function materialDurText(m) {
  if (m?.duration_text) return String(m.duration_text);
  const sec = Number(m?.duration_sec);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const s = Math.round(sec);
  const min = Math.floor(s / 60);
  const rem = s % 60;
  return min > 0 ? (rem ? `${min}分${rem}秒` : `${min}分`) : `${s}秒`;
}

const EP_DUR_STORAGE_KEY = 'qc_ep_dur_cache_v1';
const epDurCache = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(EP_DUR_STORAGE_KEY) || '{}');
    return new Map(Object.entries(raw || {}));
  } catch { return new Map(); }
})();
const epDurProbing = new Set();
const epDurQueue = [];
let epDurActive = 0;
let epDurSaveTimer = null;
function _scheduleEpDurSave() {
  clearTimeout(epDurSaveTimer);
  epDurSaveTimer = setTimeout(() => {
    try { localStorage.setItem(EP_DUR_STORAGE_KEY, JSON.stringify(Object.fromEntries(epDurCache))); } catch {}
  }, 400);
}
function _pumpEpDurQueue() {
  while (epDurActive < 3 && epDurQueue.length) {
    const url = epDurQueue.shift();
    if (!epDurProbing.has(url)) continue;
    epDurActive++;
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    let done = false;
    const timer = setTimeout(() => cleanup(), 8000);
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      epDurProbing.delete(url);
      epDurActive = Math.max(0, epDurActive - 1);
      v.removeAttribute('src');
      v.load();
      _pumpEpDurQueue();
    };
    v.addEventListener('loadedmetadata', () => {
      const dur = Number(v.duration);
      if (Number.isFinite(dur) && dur > 0) {
        epDurCache.set(url, dur);
        _scheduleEpDurSave();
        const txt = materialDurText({ duration_sec: dur });
        document.querySelectorAll('[data-ep-dur]').forEach(node => {
          if (node.getAttribute('data-ep-dur') === url) {
            node.textContent = txt;
            node.style.display = '';
          }
        });
        if (tab === 'topics' && topicSub === 'compare') requestAnimationFrame(drawCompareArrows);
      }
      cleanup();
    }, { once: true });
    v.addEventListener('error', cleanup, { once: true });
    v.src = url;
  }
}
function getCachedEpDurText(url) {
  if (!url) return '';
  const sec = Number(epDurCache.get(url));
  return Number.isFinite(sec) && sec > 0 ? materialDurText({ duration_sec: sec }) : '';
}
function hydrateCompareMyDurations() {
  document.querySelectorAll('[data-ep-dur]').forEach(el => {
    const url = el.getAttribute('data-ep-dur') || '';
    if (!url) return;
    const cached = getCachedEpDurText(url);
    if (cached) {
      el.textContent = cached;
      el.style.display = '';
      return;
    }
    if (epDurProbing.has(url)) return;
    epDurProbing.add(url);
    epDurQueue.push(url);
  });
  _pumpEpDurQueue();
}

function bindCoverFits(root = document) {
  root.querySelectorAll('.cover-fit-box img').forEach(img => {
    if (img.complete && img.naturalWidth) adaptCoverFit(img);
  });
}

function materialVideoCandidates(m) {
  const localBm = (state?.benchmarks || []).find(b => b.has_video && b.video_url && (
    (b.material_id && b.material_id === m?.id) ||
    (m?.title && b.title && cleanTextKey(b.title) === cleanTextKey(m.title))
  ));
  const out = [];
  if (localBm?.video_url) out.push(localBm.video_url);
  const raw = String(m?.video_play_url || '').trim();
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    try {
      const u = new URL(raw);
      if (u.hostname.toLowerCase().endsWith('.xhscdn.com') && u.pathname && u.pathname.startsWith('/')) {
        for (const host of ['https://sns-video-bd.xhscdn.com', 'https://sns-video-hw.xhscdn.com']) {
          const cand = `${host}${u.pathname}`;
          if (!out.includes(cand)) out.push(cand);
        }
      }
    } catch {}
    if (!out.includes(raw)) out.push(raw);
  }
  return { localBm, urls: out };
}

function renderRefCodePill(code, cls = 'ref-code-pill') {
  if (!code) return '';
  return `<button type="button" class="${cls}" data-copy-ref="${h(code)}" title="点击复制编号 ${h(code)}，发给 AI 可直接检索全字段与拉片">${h(code)}</button>`;
}

function formatMaterialRefText(m) {
  if (!m) return '';
  const url = String(m.url || m.note_url || '').trim();
  return `对标编号：${m.ref_code || m.id}｜${m.title || '无标题'}${m.author ? `（${m.author}）` : ''}${url ? `\n原帖：${url}` : ''}`;
}

function formatCreatorRefText(c) {
  if (!c) return '';
  return `对标账号：${c.ref_code || c.id}｜${c.name || '未命名博主'}`;
}

function formatMaterialStudyParts(m) {
  const transcript = String(m?.source_content || m?.video_transcript || '').trim();
  const cleanContent = String(m?.content || '')
    .replace(/\[话题\]#/g, ' #')
    .replace(/\[话题\]/g, '')
    .trim();
  const copyAll = [
    m?.title ? `标题：${m.title}` : '',
    cleanContent ? `【笔记正文】\n${cleanContent}` : '',
    transcript ? `【语音逐字稿】\n${transcript}` : '',
  ].filter(Boolean).join('\n\n');
  const preview = transcript || cleanContent || '尚未提取语音逐字稿，可点击右侧按钮用 Get笔记免费提取';
  return { transcript, cleanContent, copyAll, preview };
}

function renderMaterialMainCell(m, { extraMetaHtml = '' } = {}) {
  const dur = materialDurText(m);
  const canPlay = Boolean(materialVideoCandidates(m).urls.length);
  const pubDate = String(m.published_at || '').slice(0, 10) || '—';
  const searchHref = platformSearchUrl(m, m.title, m.author);
  const isDy = itemPlatformId(m) === 'douyin';
  return `<td>
    <div class="mt-main">
      ${renderCoverBox(m.cover_url, 'mt-thumb', m.title)}
      <div class="mt-main-text">
        <div class="mt-title" title="${h(m.title || '无标题')}">${h(m.title || '无标题')}</div>
        <div class="mt-tags mt-inline-ops">
          ${renderPlatformPill(m)}
          ${renderRefCodePill(m.ref_code)}
          ${dur ? `<span class="mt-dur-pill" title="视频时长">${h(dur)}</span>` : ''}
          <button type="button" class="mt-op-pill is-play" data-play-material="${h(m.id)}" ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 看视频</button>
          <button type="button" class="mt-op-pill copy-ico-btn" data-copy-material="${h(m.id)}" title="复制对标编号、标题与原帖链接，直接发给 AI 拆解" aria-label="复制对标编号">${ICO_COPY}<span>复制给AI</span></button>
          <a class="mt-op-pill xhs-search-link" href="${h(searchHref)}" ${isDy ? 'target="_blank" rel="noopener noreferrer"' : 'data-xhs-search="1" target="qc_xhs_search"'} title="建议优先点「原帖 ↗」">${isDy ? '搜索' : '直搜'}</a>
        </div>
        <div class="mt-meta-line">
          ${renderScopeBadges(m, 'data-mat-scope', m.id)}
          <span class="mt-pub-line num">发布 ${h(pubDate)}</span>
          <span class="tag ${m.source === '个人收集' ? 'green' : ''}">${h(collectLabel(m))}</span>
          ${extraMetaHtml}
        </div>
      </div>
    </div>
  </td>`;
}

function renderMaterialAuthorCell(m, profileMaps) {
  const aUrl = resolveSafeAuthorUrl(m, profileMaps);
  const platLbl = itemPlatformMeta(m).label;
  const authorCell = aUrl
    ? `<a class="mt-author-cell is-link" href="${h(aUrl)}" target="_blank" rel="noopener noreferrer" title="${h(`${m.author || '作者'} · 点击打开${platLbl}主页 ↗`)}"><span class="mt-author-name">${h(m.author || '—')}</span><span class="mt-ext">↗</span></a>`
    : `<span class="mt-author-cell" title="${h(`${m.author || '—'}（暂无含 token 主页链接，防风控已禁用裸链直跳；建议点下方「原帖 ↗」进主页）`)}">${h(m.author || '—')}</span>`;
  return `<td>
    <div class="mt-author-stack">
      <div class="mt-author-row">
        ${authorCell}
        ${isHttpUrl(m.url) ? `<a class="mt-link-pill" href="${h(isHttpUrl(m.url))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
      </div>
      ${m.author_fans != null ? `<span class="mt-author-fans num">粉丝 ${compact(m.author_fans)}</span>` : ''}
    </div>
  </td>`;
}

function renderMaterialStatBox(m) {
  return `<td>
    <div class="mt-stat-box">
      <span class="mt-stat-item is-primary"><span>赞</span><b>${compact(m.metrics?.likes)}</b></span>
      <span class="mt-stat-item is-primary"><span>藏</span><b>${compact(m.metrics?.saves)}</b></span>
      <span class="mt-stat-item"><span>评</span><b>${compact(m.metrics?.comments)}</b></span>
      <span class="mt-stat-item" title="分享数"><span>享</span><b>${compact(shareValOf(m))}</b></span>
    </div>
  </td>`;
}

function renderMaterialCardShell(m, profileMaps, { dateText, footHtml }) {
  const dur = materialDurText(m);
  const refOverlay = `<div class="xhs-badges">${renderPlatformPill(m, 'xhs-badge')}${m.ref_code ? renderRefCodePill(m.ref_code, 'xhs-badge ref-badge') : ''}</div>`;
  const durBadge = dur ? `<span class="xhs-dur-badge" title="视频时长">${h(dur)}</span>` : '';
  const aUrl = resolveSafeAuthorUrl(m, profileMaps);
  const platLbl = itemPlatformMeta(m).label;
  const cardAuthor = aUrl
    ? `<a class="xhs-author-link" href="${h(aUrl)}" target="_blank" rel="noopener noreferrer" title="${h(`${m.author || '作者'} · 打开${platLbl}主页 ↗`)}">${h(m.author || '—')} ↗</a>`
    : `<span title="暂无含 token 主页链接（防风控已禁用裸链直跳，建议点原帖进主页）">${h(m.author || '—')}</span>`;
  return `<article class="xhs-card">
    ${renderCoverBox(m.cover_url, 'xhs-cover', m.title, refOverlay + durBadge)}
    <div class="xhs-body">
      <div class="xhs-title">${h(m.title || '无标题')}</div>
      <div class="xhs-meta">${cardAuthor}<span class="xhs-meta-right">${isHttpUrl(m.url) ? `<a class="xhs-orig-link" href="${h(isHttpUrl(m.url))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}<span>${h(dateText)}</span></span></div>
      <div class="xhs-stats"><span>赞 ${compact(m.metrics?.likes)}</span><span>藏 ${compact(m.metrics?.saves)}</span><span>评 ${compact(m.metrics?.comments)}</span>${shareValOf(m) != null ? `<span>分享 ${compact(shareValOf(m))}</span>` : ''}<span style="margin-left:auto;display:inline-flex;gap:4px">${renderScopeBadges(m, 'data-mat-scope', m.id)}</span></div>
      <div class="xhs-foot">${footHtml}</div>
    </div>
  </article>`;
}

function renderMaterialStudyBox(m, { expanded = false, inModal = false } = {}) {
  const { transcript, cleanContent, copyAll, preview } = formatMaterialStudyParts(m);
  const busyExt = extractingMatId === m.id;
  const bodyHtml = expanded ? `<div class="study-sections">
    <div class="study-sec">
      <div class="study-sec-head">
        <b>原版语音逐字稿</b>
        ${transcript ? `<button type="button" class="btn btn-sm" data-copy="${h(transcript)}">复制逐字稿</button>` : ''}
      </div>
      ${transcript
        ? `<div class="study-sec-body">${h(transcript)}</div>`
        : `<div class="card-note">尚未提取口播逐字稿，可点上方「🎙️ Get笔记提取（0扣费）」获取完整口播词。</div>`}
    </div>
    <div class="study-sec">
      <div class="study-sec-head">
        <b>笔记正文与话题</b>
        ${cleanContent ? `<button type="button" class="btn btn-sm" data-copy="${h(cleanContent)}">复制正文</button>` : ''}
      </div>
      ${cleanContent
        ? `<div class="study-sec-body">${h(cleanContent)}</div>`
        : `<div class="card-note">原帖暂无额外正文文案。</div>`}
    </div>
  </div>` : '';
  return `<div class="study-content-box">
    <div class="study-content-head">
      <div style="display:flex;gap:6px;align-items:center;min-width:0;flex:1;flex-wrap:wrap">
        <span class="tag ${transcript ? 'green' : ''}">${transcript ? '✓ 已有逐字稿' : '未提逐字稿'}</span>
        ${cleanContent ? '<span class="tag blue">有笔记正文</span>' : ''}
        ${!expanded ? `<span class="study-preview" title="${h(preview)}">${h(preview)}</span>` : ''}
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        ${copyAll ? `<button type="button" class="btn btn-sm" data-copy="${h(copyAll)}">📋 复制内容</button>` : ''}
        <button type="button" class="btn btn-sm" data-extract-mat="${h(m.id)}" ${busyExt ? 'disabled' : ''}>${busyExt ? '⏳ 提取中…' : (transcript ? '↻ 重新提取' : '🎙️ Get笔记提取（0扣费）')}</button>
        ${inModal ? '' : `<button type="button" class="btn btn-sm" data-toggle-study-content="${h(m.id)}">${expanded ? '收起内容' : '展开内容'}</button>`}
      </div>
    </div>
    ${bodyHtml}
  </div>`;
}

function openStudyContentModal(matId) {
  const m = (state?.materials || []).find(x => x.id === matId);
  if (!m) return;
  studyModalMatId = matId;
  const canPlay = Boolean(materialVideoCandidates(m).urls.length);
  openModal(`
    <div class="modal-head">
      <h3>${h(m.ref_code ? `${m.ref_code} · ` : '')}${h(m.title || '学习素材内容')}</h3>
      <button type="button" class="btn btn-sm" data-action="close-modal">关闭</button>
    </div>
    <div class="meta-row" style="margin-bottom:10px">
      <span>作者：<b>${renderAuthorLink(m.author, resolveSafeAuthorUrl(m, buildTokenizedProfileMaps()), 'author-inline-link', { fallback: '—', rawUrl: m.author_url })}</b></span>
      <button type="button" class="btn btn-sm" data-play-material="${h(m.id)}" ${canPlay ? '' : 'disabled'}>▶ 看视频</button>
      ${m.url ? `<a class="btn btn-sm" href="${h(m.url)}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
    </div>
    ${renderMaterialStudyBox(m, { expanded: true, inModal: true })}
  `);
}

function buildMaterialStageMap() {
  const map = new Map();
  const rankOf = info => info?.rank || 0;
  for (const ctx of buildTopicContexts()) {
    const t = ctx.topic;
    const ep = ctx.matchedEp;
    let info;
    if (ep && ep.stage === 'published') {
      info = {
        rank: 5,
        key: 'published',
        label: `已发布 · ${ep.video_id}`,
        shortLabel: `已发 · ${ep.video_id}`,
        cls: 'is-stage is-published',
        jumpAttr: 'data-jump-lab',
        jumpVal: ep.video_id || '',
        tip: `已做成 ${ep.video_id} 并发布；点击前往「作品数据」查看数据`,
      };
    } else if (ep && ep.stage === 'ready') {
      info = {
        rank: 4,
        key: 'ready',
        label: `待发布 · ${ep.video_id}`,
        shortLabel: `待发 · ${ep.video_id}`,
        cls: 'is-stage is-ready',
        jumpAttr: 'data-jump-studio',
        jumpVal: `ready:${ep.folder_name}`,
        tip: `已关联 ${ep.video_id}（待发布）；点击前往「作品审批」`,
      };
    } else if (ep) {
      info = {
        rank: 3,
        key: 'producing',
        label: `生产中 · ${ep.video_id}`,
        shortLabel: `在制 · ${ep.video_id}`,
        cls: 'is-stage is-producing',
        jumpAttr: 'data-jump-studio',
        jumpVal: `producing:${ep.folder_name}`,
        tip: `已关联排期 ${ep.video_id}（生产中）；点击前往「作品审批」`,
      };
    } else {
      info = {
        rank: 1,
        key: 'in_topic',
        label: '✓ 已入选题库',
        shortLabel: '已入选题库',
        cls: 'is-topic',
        tip: '已加入选题库（尚未排期）；再次点击可移出',
      };
    }
    const refs = new Set([...(t.references || []), ...(ctx.refMats || []).map(rm => rm.id)]);
    for (const mid of refs) {
      if (!mid) continue;
      if (info.rank > rankOf(map.get(mid))) map.set(mid, info);
    }
  }
  return map;
}

function renderMaterialStageBtn(mId, stageMap, { compact = false, addLabel = '+ 加入选题', addTip = '加入选题库' } = {}) {
  const st = stageMap?.get(mId);
  if (!st) {
    return `<button type="button" class="btn btn-sm is-add" data-add-topic="${h(mId)}" title="${h(addTip)}">${h(addLabel)}</button>`;
  }
  const text = compact ? st.shortLabel : st.label;
  if (st.jumpAttr) {
    return `<button type="button" class="btn btn-sm ${st.cls}" ${st.jumpAttr}="${h(st.jumpVal)}" title="${h(st.tip)}">${h(text)}</button>`;
  }
  return `<button type="button" class="btn btn-sm ${st.cls}" data-add-topic="${h(mId)}" title="${h(st.tip)}">${h(text)}</button>`;
}

function renderGalleryPagerAndBody() {
  const { list, shown, totalP } = buildGalleryData();
  const stageMap = buildMaterialStageMap();
  const profileMaps = buildTokenizedProfileMaps();

  const pagerInfo = `<span class="card-note">第 ${radarPage}/${totalP} 页 · 共 ${list.length} 条</span>
    <button class="btn btn-sm" data-rpage="${radarPage - 1}" ${radarPage <= 1 ? 'disabled' : ''}>上一页</button>
    <button class="btn btn-sm" data-rpage="${radarPage + 1}" ${radarPage >= totalP ? 'disabled' : ''}>下一页</button>`;

  const body = radarView === 'list'
    ? `<section class="card mat-list-card">
        <table class="mat-tbl mat-gallery-tbl">
          <colgroup>
            <col class="col-main">
            <col class="col-author">
            <col class="col-stats">
            <col class="col-ops">
          </colgroup>
          <thead>
            <tr>
              <th>封面与素材</th>
              <th>作者 / 原帖</th>
              <th>互动数据</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${shown.map(m => {
              const inStudy = Boolean(m.for_study);
              return `<tr>
                ${renderMaterialMainCell(m)}
                ${renderMaterialAuthorCell(m, profileMaps)}
                ${renderMaterialStatBox(m)}
                <td>
                  <div class="mt-actions is-stack">
                    ${renderMaterialStageBtn(m.id, stageMap)}
                    <button class="${inStudy ? 'is-study' : 'is-learn-btn'}" data-toggle-study="${h(m.id)}" title="${inStudy ? '再次点击移出学习素材' : '不加入选题，加入「学习素材」学习内容'}">${inStudy ? '✓ 已入学习' : '+ 加入学习'}</button>
                    <button class="del-btn" data-del-material="${h(m.id)}" data-title="${h(m.title || m.author || '该对标')}">删除</button>
                  </div>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </section>`
    : `<div class="xhs-grid">
        ${shown.map(m => {
          const inStudy = Boolean(m.for_study);
          const canPlay = Boolean(materialVideoCandidates(m).urls.length);
          const footHtml = `
            <button type="button" class="is-play" data-play-material="${h(m.id)}" ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 视频</button>
            ${renderMaterialStageBtn(m.id, stageMap, { compact: true })}
            <button class="${inStudy ? 'is-study' : 'is-learn-btn'}" data-toggle-study="${h(m.id)}" title="${inStudy ? '再次点击移出学习素材' : '不加入选题，加入「学习素材」学习内容'}">${inStudy ? '✓ 已入学习' : '+ 加入学习'}</button>
            <a class="xhs-search-link" href="${h(xhsSearchUrl(m.title, m.author))}" data-xhs-search="1" target="qc_xhs_search" title="建议优先点「原帖 ↗」；直搜固定复用同一标签页并设 3 秒冷却">直搜</a>
            <button type="button" class="copy-ico-btn" data-copy-material="${h(m.id)}" title="复制对标编号与标题发给 AI（AI 可自查全部字段并下载原片）" aria-label="复制对标编号">${ICO_COPY}</button>
            <button class="del-btn" data-del-material="${h(m.id)}" data-title="${h(m.title || m.author || '该对标')}">删除</button>`;
          return renderMaterialCardShell(m, profileMaps, {
            dateText: radarSort === 'collected_desc' ? collectLabel(m) : String(m.published_at || '').slice(0, 10),
            footHtml,
          });
        }).join('')}
      </div>`;

  const bottomPager = shown.length
    ? `<div class="bottom-pager">
        <div class="radar-controls">
          <select class="sel-pill" data-rpagesize aria-label="每页条数">${pageSizeOptions(radarPageSize)}</select>
          ${pagerInfo}
        </div>
      </div>`
    : '';
  return { pagerInfo, body: body + bottomPager };
}

function updateGalleryResultsDOM() {
  const { pagerInfo, body } = renderGalleryPagerAndBody();
  if ($('radarPagerInfo')) $('radarPagerInfo').innerHTML = pagerInfo;
  if ($('radarResults')) {
    $('radarResults').innerHTML = body;
    bindCoverFits($('radarResults'));
  }
  saveUIState();
}

function renderBenchmarks() {
  const mats = state.materials || [];
  const crs = state.creators || [];
  const studyMats = mats.filter(m => Boolean(m.for_study));
  if (!['gallery', 'creators', 'study'].includes(radarSub)) radarSub = 'gallery';

  const subNav = `<div class="bench-head">
    <div class="sub-tabs">
      <button class="${radarSub === 'gallery' ? 'active' : ''}" data-rsub="gallery">爆款素材库（${mats.length}）</button>
      <button class="${radarSub === 'creators' ? 'active' : ''}" data-rsub="creators">对标账号（${crs.length}）</button>
      <button class="${radarSub === 'study' ? 'active' : ''}" data-rsub="study">学习素材（${studyMats.length}）</button>
    </div>
    <div style="display:flex;gap:8px;align-items:center">
      <button class="btn btn-dark btn-sm" data-action="open-import">${radarSub === 'creators' ? '+ 新增对标账号' : '+ 导入爆款'}</button>
    </div>
  </div>`;

  if (radarSub === 'gallery') {
    const { pagerInfo, body } = renderGalleryPagerAndBody();
    const toolbar = `<div class="radar-bar">
      <div class="radar-controls">
        ${renderSearchPill('radarSearch', '搜编号、标题、作者或话题', radarQuery)}
        ${renderScopeTabs(mats, radarScope, 'data-rscope')}
        <select id="radarSortSel" class="sel-pill">
          <option value="collected_desc" ${radarSort === 'collected_desc' ? 'selected' : ''}>按采集时间</option>
          <option value="published_desc" ${radarSort === 'published_desc' ? 'selected' : ''}>按发布时间</option>
          <option value="likes_desc" ${radarSort === 'likes_desc' ? 'selected' : ''}>按点赞数</option>
        </select>
        <div class="view-toggle">
          <button class="${radarView === 'list' ? 'active' : ''}" data-rview="list">☰ 列表</button>
          <button class="${radarView === 'card' ? 'active' : ''}" data-rview="card">⊞ 卡片</button>
        </div>
      </div>
      <div class="radar-controls">
        <select id="radarPageSizeSel" class="sel-pill">
          <option value="10" ${radarPageSize === 10 ? 'selected' : ''}>10 条/页</option>
          <option value="20" ${radarPageSize === 20 ? 'selected' : ''}>20 条/页</option>
          <option value="50" ${radarPageSize === 50 ? 'selected' : ''}>50 条/页</option>
        </select>
        <div id="radarPagerInfo" class="radar-controls">${pagerInfo}</div>
      </div>
    </div>`;

    return subNav + toolbar + `<div id="radarResults">${body}</div>`;
  }

  if (radarSub === 'study') {
    function buildStudyData() {
      const topicRefIds = new Set((state?.topics || []).flatMap(t => t.references || []));
      const q = studyQuery.trim().toLowerCase();
      const list = studyMats.filter(m => {
        const scopes = itemScopes(m);
        if (studyScope !== 'all' && !scopes.includes(studyScope)) return false;
        if (q && ![m.ref_code, m.id, m.title, m.author, m.content, m.source_content, m.video_transcript, ...scopes, ...(m.hashtags || [])].join(' ').toLowerCase().includes(q)) return false;
        return true;
      });
      if (studySort === 'published_desc') {
        list.sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));
      } else if (studySort === 'likes_desc') {
        list.sort((a, b) => (b.metrics?.likes || 0) - (a.metrics?.likes || 0));
      } else {
        list.sort((a, b) => String(b.study_added_at || b.updated_at || '').localeCompare(String(a.study_added_at || a.updated_at || '')));
      }
      const perPage = studyPageSize;
      const totalP = Math.max(1, Math.ceil(list.length / perPage));
      if (studyPage > totalP) studyPage = totalP;
      const shown = list.slice((studyPage - 1) * perPage, studyPage * perPage);
      return { list, shown, totalP, topicRefIds };
    }

    function renderStudyPagerAndBody() {
      const { list, shown, totalP } = buildStudyData();
      const stageMap = buildMaterialStageMap();
      const profileMaps = buildTokenizedProfileMaps();
      const pagerInfo = `<span class="card-note">第 ${studyPage}/${totalP} 页 · 共 ${list.length} 条</span>
        <button class="btn btn-sm" data-spage="${studyPage - 1}" ${studyPage <= 1 ? 'disabled' : ''}>上一页</button>
        <button class="btn btn-sm" data-spage="${studyPage + 1}" ${studyPage >= totalP ? 'disabled' : ''}>下一页</button>`;

      if (!shown.length) {
        const emptyMsg = studyMats.length
          ? '当前搜索/筛选下暂无学习素材'
          : '暂无学习素材，在「爆款素材库」点击 <b>+ 加入学习</b> 即可收入这里专心学习内容（不会加入选题库）';
        return { pagerInfo, body: `<div class="card" style="text-align:center;padding:42px 20px;color:var(--muted)">${emptyMsg}</div>` };
      }

      const body = studyView === 'list'
        ? `<section class="card mat-list-card">
            <table class="mat-tbl mat-gallery-tbl mat-study-tbl">
              <colgroup>
                <col class="col-main">
                <col class="col-author">
                <col class="col-stats">
                <col class="col-ops">
              </colgroup>
              <thead>
                <tr>
                  <th>封面与素材</th>
                  <th>作者 / 原帖</th>
                  <th>互动数据</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${shown.map(m => {
                  const expanded = expandedStudyIds.has(m.id);
                  const studyDate = String(m.study_added_at || '').slice(5, 10);
                  const extraMeta = studyDate ? `<span class="tag purple">学习 ${h(studyDate)}</span>` : '';
                  return `<tr class="study-parent-tr">
                    ${renderMaterialMainCell(m, { extraMetaHtml: extraMeta })}
                    ${renderMaterialAuthorCell(m, profileMaps)}
                    ${renderMaterialStatBox(m)}
                    <td>
                      <div class="mt-actions is-stack">
                        <button class="is-study" data-toggle-study="${h(m.id)}" title="移出学习素材">移出学习</button>
                        ${renderMaterialStageBtn(m.id, stageMap, { addLabel: '+ 转入选题', addTip: '转为选题并加入选题库' })}
                      </div>
                    </td>
                  </tr>
                  <tr class="study-content-tr"><td colspan="4">${renderMaterialStudyBox(m, { expanded })}</td></tr>`;
                }).join('')}
              </tbody>
            </table>
          </section>`
        : `<div class="xhs-grid">
            ${shown.map(m => {
              const canPlay = Boolean(materialVideoCandidates(m).urls.length);
              const footHtml = `
                <button type="button" class="is-play" data-play-material="${h(m.id)}" ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 视频</button>
                <button type="button" class="is-learn-btn" data-open-study-content="${h(m.id)}" title="查看笔记正文与语音逐字稿">📄 内容</button>
                ${renderMaterialStageBtn(m.id, stageMap, { compact: true, addLabel: '+ 选题', addTip: '转为选题并加入选题库' })}
                <button type="button" class="copy-ico-btn" data-copy-material="${h(m.id)}" title="复制对标编号与标题发给 AI" aria-label="复制对标编号">${ICO_COPY}</button>
                <button class="is-study" data-toggle-study="${h(m.id)}" title="移出学习素材">移出</button>`;
              return renderMaterialCardShell(m, profileMaps, {
                dateText: studySort === 'published_desc' ? String(m.published_at || '').slice(0, 10) : (String(m.study_added_at || '').slice(5, 10) ? `学习 ${String(m.study_added_at).slice(5, 10)}` : collectLabel(m)),
                footHtml,
              });
            }).join('')}
          </div>`;

      const bottomPager = `<div class="bottom-pager">
        <div class="radar-controls">
          <select class="sel-pill" data-spagesize aria-label="每页条数">${pageSizeOptions(studyPageSize)}</select>
          ${pagerInfo}
        </div>
      </div>`;
      return { pagerInfo, body: body + bottomPager };
    }

    window.__updateStudyDOM = () => {
      const { pagerInfo, body } = renderStudyPagerAndBody();
      if ($('studyPagerInfo')) $('studyPagerInfo').innerHTML = pagerInfo;
      if ($('studyResults')) {
        $('studyResults').innerHTML = body;
        bindCoverFits($('studyResults'));
      }
      saveUIState();
    };

    const { pagerInfo: stPagerInfo, body: stBody } = renderStudyPagerAndBody();
    const stToolbar = `<div class="radar-bar">
      <div class="radar-controls">
        ${renderSearchPill('studySearch', '搜编号、标题、作者、正文或逐字稿', studyQuery)}
        ${renderScopeTabs(studyMats, studyScope, 'data-sscope')}
        <select id="studySortSel" class="sel-pill">
          <option value="study_desc" ${studySort === 'study_desc' ? 'selected' : ''}>按加入学习时间</option>
          <option value="published_desc" ${studySort === 'published_desc' ? 'selected' : ''}>按发布时间</option>
          <option value="likes_desc" ${studySort === 'likes_desc' ? 'selected' : ''}>按点赞数</option>
        </select>
        <div class="view-toggle">
          <button class="${studyView === 'list' ? 'active' : ''}" data-sview="list">☰ 列表</button>
          <button class="${studyView === 'card' ? 'active' : ''}" data-sview="card">⊞ 卡片</button>
        </div>
      </div>
      <div class="radar-controls">
        <select id="studyPageSizeSel" class="sel-pill">
          <option value="10" ${studyPageSize === 10 ? 'selected' : ''}>10 条/页</option>
          <option value="20" ${studyPageSize === 20 ? 'selected' : ''}>20 条/页</option>
          <option value="50" ${studyPageSize === 50 ? 'selected' : ''}>50 条/页</option>
        </select>
        <div id="studyPagerInfo" class="radar-controls">${stPagerInfo}</div>
      </div>
    </div>`;

    return subNav + stToolbar + `<div id="studyResults">${stBody}</div>`;
  }

  // 对标账号（复用爆款素材库同类筛选、排序、分页、列表/卡片切换与完整账号档案卡）
  function buildCreatorsData() {
    const q = creatorQuery.trim().toLowerCase();
    const enriched = crs.map(c => {
      const matched = mats.filter(m => m.author === c.name);
      const maxLikes = matched.reduce((mx, m) => Math.max(mx, m.metrics?.likes || 0), 0);
      const latestPub = matched.reduce((mx, m) => {
        const p = String(m.published_at || '');
        return p > mx ? p : mx;
      }, '');
      const fans = c.fans_count ?? matched.find(m => m.author_fans)?.author_fans ?? null;
      return { c, matched, maxLikes, latestPub, fans };
    }).filter(({ c }) => {
      const scopes = itemScopes(c);
      if (creatorScope !== 'all' && !scopes.includes(creatorScope)) return false;
      if (!q) return true;
      return [c.ref_code, c.id, c.name, c.xhs_id, c.ip_location, c.bio, c.direction, c.learn, c.group, ...scopes]
        .join(' ').toLowerCase().includes(q);
    });

    if (creatorSort === 'published_desc') {
      enriched.sort((a, b) => b.latestPub.localeCompare(a.latestPub) || creatorCollectKey(b.c).localeCompare(creatorCollectKey(a.c)) || ((b.fans || 0) - (a.fans || 0)));
    } else if (creatorSort === 'likes_desc') {
      enriched.sort((a, b) => ((b.c.likes_saves_count ?? b.maxLikes ?? 0) - (a.c.likes_saves_count ?? a.maxLikes ?? 0)) || ((b.fans || 0) - (a.fans || 0)));
    } else if (creatorSort === 'fans_desc') {
      enriched.sort((a, b) => ((b.fans || 0) - (a.fans || 0)) || ((b.c.likes_saves_count ?? b.maxLikes ?? 0) - (a.c.likes_saves_count ?? a.maxLikes ?? 0)));
    } else {
      // 按采集时间：自采最新 > 实测 > 2026-12-10 航海基线（同批次按星标与粉丝/赞排序）
      enriched.sort((a, b) =>
        creatorCollectKey(b.c).localeCompare(creatorCollectKey(a.c))
        || (Number(Boolean(b.c.starred)) - Number(Boolean(a.c.starred)))
        || ((b.fans || 0) - (a.fans || 0))
        || (b.maxLikes - a.maxLikes)
      );
    }

    const totalP = Math.max(1, Math.ceil(enriched.length / creatorPageSize));
    if (creatorPage > totalP) creatorPage = totalP;
    const shown = enriched.slice((creatorPage - 1) * creatorPageSize, creatorPage * creatorPageSize);
    return { enriched, shown, totalP };
  }

  function renderCreatorsPagerAndBody() {
    const { enriched, shown, totalP } = buildCreatorsData();
    const crProfileMaps = buildTokenizedProfileMaps();

    const pagerInfo = `<span class="card-note">第 ${creatorPage}/${totalP} 页 · 共 ${enriched.length} 位</span>
      <button class="btn btn-sm" data-cpage="${creatorPage - 1}" ${creatorPage <= 1 ? 'disabled' : ''}>上一页</button>
      <button class="btn btn-sm" data-cpage="${creatorPage + 1}" ${creatorPage >= totalP ? 'disabled' : ''}>下一页</button>`;

    const body = creatorView === 'list'
      ? `<section class="card mat-list-card">
          <table class="mat-tbl mat-creators-tbl">
            <colgroup>
              <col class="col-main">
              <col class="col-stats">
              <col class="col-ops">
            </colgroup>
            <thead>
              <tr>
                <th>博主与档案</th>
                <th>账号数据</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${shown.map(({ c, matched, maxLikes, fans }) => {
                const colLbl = creatorCollectLabel(c);
                const subText = c.bio ? c.bio.replace(/\n+/g, ' · ') : (c.direction || '');
                const safeProfUrl = resolveSafeCreatorUrl(c, crProfileMaps);
                const profBtnHtml = safeProfUrl
                  ? `<a href="${h(safeProfUrl)}" target="_blank" rel="noopener noreferrer">主页 ↗</a>`
                  : (c.profile_url ? `<button type="button" class="is-muted" disabled title="该主页链接缺 xsec_token，防风控已禁裸链直跳；请从「看爆款→原帖」进主页">缺token</button>` : '');
                const firstLabel = c.following_count != null ? '关注' : (c.notes_count != null ? '作品' : '代表作');
                const firstVal = c.following_count != null ? fmtNum(c.following_count) : (c.notes_count != null ? fmtNum(c.notes_count) : `${(c.works || []).length}`);
                return `<tr>
                  <td>
                    <div class="mt-main">
                      ${c.cover_url ? `<img class="cr-avatar cr-list-avatar" referrerpolicy="no-referrer" src="${h(c.cover_url)}" data-zoom="${h(c.cover_url)}" data-cap="${h(c.name)}" alt="">` : `<div class="cr-avatar-fallback cr-list-avatar">${h(cutStr(c.name || '?', 1))}</div>`}
                      <div class="mt-main-text">
                        <div class="mt-cr-head">
                          <button class="star-btn ${c.starred ? 'on' : ''}" data-star-creator="${h(c.id)}">${c.starred ? '★' : '☆'}</button>
                          <span class="mt-cr-name" title="${h(c.name)}">${h(c.name)}</span>
                          <span class="tag ${colLbl.cls}">${h(colLbl.text)}</span>
                        </div>
                        <div class="mt-tags mt-cr-tags">
                          ${renderPlatformPill(c)}
                          ${renderRefCodePill(c.ref_code)}
                          ${renderScopeBadges(c, 'data-cr-scope', c.id)}
                          ${c.xhs_id ? `<span class="tag">${h(c.xhs_id)}</span>` : ''}
                          ${c.ip_location ? `<span class="tag">IP ${h(c.ip_location)}</span>` : ''}
                          ${c.gender ? `<span class="tag">${h(c.gender)}</span>` : ''}
                          ${!c.xhs_id && !c.ip_location ? `<span class="tag">${h(c.group || 'AI 工具')}</span>` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div class="mt-stat-box">
                      <span class="mt-stat-item"><span>${firstLabel}</span><b>${firstVal}</b></span>
                      <span class="mt-stat-item is-primary"><span>粉丝</span><b>${fans != null ? compact(fans) : '—'}</b></span>
                      <span class="mt-stat-item is-primary"><span>${c.likes_saves_count != null ? (itemPlatformId(c) === 'douyin' ? '获赞' : '赞藏') : '高赞'}</span><b>${c.likes_saves_count != null ? compact(c.likes_saves_count) : (maxLikes ? compact(maxLikes) : '—')}</b></span>
                      <span class="mt-stat-item"><span>爆款</span>${matched.length ? `<button type="button" class="cr-link-btn" data-filter-author="${h(c.name)}">${matched.length} 条</button>` : '<b>0</b>'}</span>
                    </div>
                  </td>
                  <td>
                    <div class="mt-actions">
                      ${isHttpUrl(c.pgy_url) ? `<a class="pgy-link" href="${h(isHttpUrl(c.pgy_url))}" target="_blank" rel="noopener noreferrer">蒲公英 ↗</a>` : ''}
                      ${profBtnHtml}
                      ${matched.length ? `<button data-filter-author="${h(c.name)}">看爆款(${matched.length})</button>` : ''}
                      <button type="button" class="copy-ico-btn" data-copy-creator="${h(c.id)}" title="复制账号编号与名称发给 AI（AI 可自查博主档案与代表作）" aria-label="复制账号编号">${ICO_COPY}</button>
                      <button class="del-btn" data-del-creator="${h(c.id)}" data-name="${h(c.name)}">删除</button>
                    </div>
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </section>`
      : `<div class="creators-grid">
          ${shown.map(({ c, matched, maxLikes, fans }) => {
            const w0 = (c.works || [])[0];
            const colLbl = creatorCollectLabel(c);
            const safeProfUrl = resolveSafeCreatorUrl(c, crProfileMaps);
            const profBtnHtml = safeProfUrl
              ? `<a href="${h(safeProfUrl)}" target="_blank" rel="noopener noreferrer">主页 ↗</a>`
              : (c.profile_url ? `<button type="button" class="is-muted" disabled title="该主页链接缺 xsec_token，防风控已禁裸链直跳；可点左侧代表作或「看爆款→原帖」进主页">缺token</button>` : '');
            const metaTags = [
              c.xhs_id ? c.xhs_id : '',
              c.ip_location ? `IP ${c.ip_location}` : '',
              [c.gender, c.region].filter(Boolean).join('·')
            ].filter(Boolean);
            const descText = c.bio || c.direction || '';
            const firstLabel = c.following_count != null ? '关注' : (c.notes_count != null ? '作品数' : '代表作');
            const firstVal = c.following_count != null ? fmtNum(c.following_count) : (c.notes_count != null ? fmtNum(c.notes_count) : `${(c.works || []).length} 条`);
            return `<article class="card creator-card">
              <div class="cr-top">
                ${c.cover_url ? `<img loading="lazy" class="cr-avatar" referrerpolicy="no-referrer" src="${h(c.cover_url)}" data-zoom="${h(c.cover_url)}" data-cap="${h(c.name)}" alt="${h(c.name)}">` : `<div class="cr-avatar-fallback">${h(cutStr(c.name || '?', 1))}</div>`}
                <div class="cr-head">
                  <div class="cr-name-row">
                    <div style="display:flex;align-items:center;gap:5px;min-width:0">
                      <button class="star-btn ${c.starred ? 'on' : ''}" data-star-creator="${h(c.id)}" title="星标">${c.starred ? '★' : '☆'}</button>
                      <span class="cr-name">${h(c.name)}</span>
                    </div>
                    <span class="tag tag-xs ${colLbl.cls}" style="flex-shrink:0">${h(colLbl.text)}</span>
                  </div>
                  <div class="cr-badges">
                    ${renderPlatformPill(c)}
                    ${renderRefCodePill(c.ref_code)}
                    ${renderScopeBadges(c, 'data-cr-scope', c.id)}
                    ${metaTags.map(t => `<span class="tag">${h(t)}</span>`).join('')}
                    ${!metaTags.length ? `<span class="tag">${h(c.group || 'AI 工具 / AI 教程')}</span>` : ''}
                  </div>
                </div>
              </div>

              <div class="cr-kpi-4 num">
                <div class="cr-kpi"><span>${firstLabel}</span><b>${firstVal}</b></div>
                <div class="cr-kpi"><span>粉丝</span><b>${fans != null ? compact(fans) : '—'}</b></div>
                <div class="cr-kpi"><span>${c.likes_saves_count != null ? (itemPlatformId(c) === 'douyin' ? '获赞' : '获赞收藏') : '最高赞'}</span><b>${c.likes_saves_count != null ? compact(c.likes_saves_count) : (maxLikes ? compact(maxLikes) : '—')}</b></div>
                <div class="cr-kpi"><span>库内爆款</span>${matched.length ? `<button class="cr-link-btn" data-filter-author="${h(c.name)}">${matched.length} 条 ›</button>` : '<b>0 条</b>'}</div>
              </div>

              ${descText ? `<div class="cr-bio">${h(descText)}</div>` : ''}
              ${!c.bio && c.learn ? `<div class="cr-learn">${h(c.learn)}</div>` : ''}

              <div class="cr-work">
                ${w0 && isHttpUrl(w0.url)
                  ? `<a class="work-t" href="${h(isHttpUrl(w0.url))}" target="_blank" rel="noopener noreferrer" title="${h(w0.title)}">代表作：${h(w0.title)} ↗</a>`
                  : w0
                  ? `<span class="work-t" title="${h(w0.title)}">代表作：${h(w0.title)}</span>`
                  : `<span class="card-note">${c.captured_at ? `采集于 ${h(String(c.captured_at).slice(0, 16).replace('T', ' '))}` : h(c.group || '对标账号')}</span>`}
                <div class="mt-actions">
                  ${w0 ? `<a class="xhs-search-link" href="${h(platformSearchUrl(c, w0.title, c.name))}" ${itemPlatformId(c) === 'douyin' ? 'target="_blank" rel="noopener noreferrer"' : 'data-xhs-search="1" target="qc_xhs_search"'} title="建议优先点代表作">${itemPlatformId(c) === 'douyin' ? '搜索' : '直搜'}</a>` : ''}
                  ${isHttpUrl(c.pgy_url) ? `<a class="pgy-link" href="${h(isHttpUrl(c.pgy_url))}" target="_blank" rel="noopener noreferrer">蒲公英 ↗</a>` : ''}
                  ${profBtnHtml}
                  <button type="button" class="copy-ico-btn" data-copy-creator="${h(c.id)}" title="复制账号编号与名称发给 AI（AI 可自查博主档案与代表作）" aria-label="复制账号编号">${ICO_COPY}</button>
                  <button class="del-btn" data-del-creator="${h(c.id)}" data-name="${h(c.name)}">删除</button>
                </div>
              </div>
            </article>`;
          }).join('')}
        </div>`;
    const bottomPager = shown.length
      ? `<div class="bottom-pager">
          <div class="radar-controls">
            <select class="sel-pill" data-cpagesize aria-label="每页条数">${pageSizeOptions(creatorPageSize)}</select>
            ${pagerInfo}
          </div>
        </div>`
      : '';
    return { pagerInfo, body: body + bottomPager };
  }

  window.__updateCreatorsDOM = () => {
    const { pagerInfo, body } = renderCreatorsPagerAndBody();
    if ($('creatorPagerInfo')) $('creatorPagerInfo').innerHTML = pagerInfo;
    if ($('creatorResults')) $('creatorResults').innerHTML = body;
    saveUIState();
  };

  const { pagerInfo: crPagerInfo, body: crBody } = renderCreatorsPagerAndBody();
  const crToolbar = `<div class="radar-bar">
    <div class="radar-controls">
      ${renderSearchPill('creatorSearch', '搜编号、昵称、小红书号、IP或简介', creatorQuery)}
      ${renderScopeTabs(crs, creatorScope, 'data-cscope')}
      <select id="creatorSortSel" class="sel-pill">
        <option value="collected_desc" ${creatorSort === 'collected_desc' ? 'selected' : ''}>按采集时间</option>
        <option value="published_desc" ${creatorSort === 'published_desc' ? 'selected' : ''}>按发布时间</option>
        <option value="likes_desc" ${creatorSort === 'likes_desc' ? 'selected' : ''}>按点赞数</option>
        <option value="fans_desc" ${creatorSort === 'fans_desc' ? 'selected' : ''}>按粉丝数</option>
      </select>
      <div class="view-toggle">
        <button class="${creatorView === 'card' ? 'active' : ''}" data-cview="card">⊞ 卡片</button>
        <button class="${creatorView === 'list' ? 'active' : ''}" data-cview="list">☰ 列表</button>
      </div>
    </div>
    <div class="radar-controls">
      <select id="creatorPageSizeSel" class="sel-pill">
        <option value="10" ${creatorPageSize === 10 ? 'selected' : ''}>10 条/页</option>
        <option value="20" ${creatorPageSize === 20 ? 'selected' : ''}>20 条/页</option>
        <option value="50" ${creatorPageSize === 50 ? 'selected' : ''}>50 条/页</option>
      </select>
      <div id="creatorPagerInfo" class="radar-controls">${crPagerInfo}</div>
    </div>
  </div>`;

  return subNav + crToolbar + `<div id="creatorResults">${crBody}</div>`;
}

function calcRatioText(num, den, suffix = 'x') {
  const a = Number(num);
  const b = Number(den);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return '—';
  const r = a / b;
  return suffix === '%' ? `${Math.round(r * 100)}%` : `${r.toFixed(r >= 10 ? 1 : 2)}x`;
}

function fanLikeRatioNum(m) {
  const likes = Number(m?.metrics?.likes);
  const fans = Number(m?.author_fans);
  return (Number.isFinite(likes) && Number.isFinite(fans) && fans > 0) ? likes / fans : -1;
}

function buildTopicContexts() {
  const topics = [...(state?.topics || [])].sort((a, b) =>
    String(b.created_at || b.updated_at || '').localeCompare(String(a.created_at || a.updated_at || ''))
  );
  const matMap = new Map((state?.materials || []).map(m => [m.id, m]));
  const bms = (state?.benchmarks || []).filter(b => b.has_video !== false && b.video_url);
  const eps = allEpisodes();

  return topics.map(t => {
    const refMats = (t.references || []).map(id => matMap.get(id)).filter(Boolean);
    const m0 = refMats[0] || null;
    const epById = t.episode_id ? (eps.find(ep => ep.video_id === t.episode_id) || null) : null;
    const tClean = cleanTextKey(t.title);
    const matchedEp = epById || (
      !t.episode_id && t.decision === 'confirmed' && tClean.length >= 10
        ? eps.find(ep => {
            const epClean = cleanTextKey(ep.short_title);
            return epClean.length >= 10 && (epClean.includes(tClean.slice(0, 12)) || tClean.includes(epClean.slice(0, 12)));
          }) || null
        : null
    );
    const tKey = cleanTextKey(t.title).slice(0, 8);
    const mTitleKey = cleanTextKey(m0?.title).slice(0, 8);
    const isPending = !t.decision || t.decision === 'pending';
    const matchedBm = (t.bm_id ? bms.find(b => b.id === t.bm_id) : null)
      || bms.find(b => b.topic_id === t.id)
      || bms.find(b => m0?.id && b.material_id === m0.id && (!b.episode || b.episode === '选题待立项' || b.episode === matchedEp?.folder_name))
      || (matchedEp ? bms.find(b => b.episode === matchedEp.folder_name && (!m0?.author || b.author === m0.author || (mTitleKey && cleanTextKey(b.title).includes(mTitleKey)))) : null)
      || (!isPending ? bms.find(b => (mTitleKey && cleanTextKey(b.title).includes(mTitleKey)) || (m0?.author && b.author === m0.author && tKey && cleanTextKey(b.title).includes(tKey))) : null)
      || null;
    const isPublished = Boolean(matchedEp && matchedEp.stage === 'published');
    const isDoneOrApproved = Boolean(matchedEp && (matchedEp.stage === 'ready' || matchedEp.stage === 'published'));
    const hasLinkedEp = Boolean(matchedEp);
    const isConfirmed = t.decision === 'confirmed' || hasLinkedEp;
    const isInDissect = false;
    const isBacklog = !isDoneOrApproved && !hasLinkedEp && !isInDissect;
    const isDissected = Boolean(matchedBm?.has_sheet || matchedBm?.has_hook_clip);
    const hasVideo = Boolean(matchedBm?.video_url);
    return { topic: t, refMats, m0, matchedEp, matchedBm, isPublished, isDoneOrApproved, hasLinkedEp, isConfirmed, isInDissect, isBacklog, isDissected, hasVideo };
  }).filter(x => !((x.topic.references || []).length > 0 && x.refMats.length === 0 && !x.matchedEp));
}

function cleanTextKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

function renderTopicFrameSlot(t, m, clsPrefix = 'mt') {
  const url = String(t?.first_frame_url || '').trim();
  const slotCls = clsPrefix === 'xhs' ? 'xhs-frame-slot' : 'mt-frame-slot';
  if (url) {
    return `<div class="${slotCls} has-img"><img loading="lazy" src="${h(url)}" data-zoom="${h(url)}" data-cap="${h((t?.title || m?.title || '') + ' · 1s')}" alt=""><span class="mt-frame-badge">1s</span></div>`;
  }
  const hasVid = Boolean(m?.video_play_url);
  if (!hasVid) return '';
  return `<div class="${slotCls}"><button type="button" class="mt-frame-btn" data-fetch-first-frame="${h(t.id)}">截1s帧</button></div>`;
}

function _normTopicKw(s) {
  return String(s || '').trim().toLowerCase().replace(/[\s\p{P}\p{S}_丨]+/gu, '');
}

function _topicKwInitial(s) {
  const ch = String(s || '').trim().charAt(0);
  if (!ch) return '~';
  if (/[a-zA-Z]/.test(ch)) return ch.toUpperCase();
  if (/[0-9]/.test(ch)) return '#';
  if (/[\u4e00-\u9fff]/.test(ch)) {
    const letters = 'ABCDEFGHJKLMNOPQRSTWXYZ';
    const marks = '阿八嚓哒妸发旮哈讥咔垃痳拿噢妑七呥扨它哇夕丫帀';
    for (let i = letters.length - 1; i >= 0; i--) {
      if (ch.localeCompare(marks[i], 'zh-Hans-CN') >= 0) return letters[i];
    }
    return 'A';
  }
  return ch.toUpperCase();
}

function _compareTopicKwAZ(a, b) {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  const ia = _topicKwInitial(sa);
  const ib = _topicKwInitial(sb);
  if (ia !== ib) {
    const rank = ch => {
      if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 65;
      if (ch === '#') return 26;
      return 27;
    };
    return rank(ia) - rank(ib);
  }
  const aAscii = /^[a-zA-Z0-9]/.test(sa);
  const bAscii = /^[a-zA-Z0-9]/.test(sb);
  if (aAscii !== bAscii) return aAscii ? -1 : 1;
  return sa.localeCompare(sb, 'zh-Hans-CN', { sensitivity: 'base', numeric: true });
}

function _kwPrefix3(label) {
  const norm = String(label || '')
    .toLowerCase()
    .replace(/[\s·|｜丨\-—_\/：:、，,+（）()\[\]【】]+/g, '');
  return norm.slice(0, 3);
}

function _parseKwInput(str) {
  const seen = new Set();
  const out = [];
  for (const part of String(str || '').split(/[,，、;；\n]+/)) {
    const v = part.replace(/\s+/g, ' ').trim().slice(0, 80);
    const k = v.toLowerCase();
    if (v && !seen.has(k)) {
      seen.add(k);
      out.push(v);
    }
    if (out.length >= 20) break;
  }
  return out;
}

function _topicRawKws(t) {
  const arr = Array.isArray(t?.keywords) ? t.keywords.map(x => String(x || '').trim()).filter(Boolean) : [];
  if (arr.length) return [...new Set(arr)];
  const single = String(t?.keyword || '').trim();
  return single ? [single] : [];
}

function _topicKwPairs(t) {
  const raws = _topicRawKws(t);
  const ckMap = (t?.canonical_keywords && typeof t.canonical_keywords === 'object') ? t.canonical_keywords : {};
  const legacyCanon = String(t?.canonical_keyword || '').trim();
  const usedSet = _topicUsedKwNormSet(t);
  return raws.map((raw, idx) => {
    const eff = String(ckMap[raw] || (idx === 0 ? legacyCanon : '') || raw).trim();
    const nk = _normTopicKw(eff) || _normTopicKw(raw);
    const used = usedSet.has(_normTopicKw(raw)) || usedSet.has(nk);
    return { raw, eff, nk, used };
  });
}

function _topicUsedKwNormSet(t) {
  const arr = Array.isArray(t?.used_keywords) ? t.used_keywords : [];
  return new Set(arr.map(x => _normTopicKw(x)).filter(Boolean));
}

function _topicUnusedKwPairs(t, hasMatchedEp = false) {
  const pairs = _topicKwPairs(t);
  if (!pairs.length) return [];
  const hasExplicitUsed = Array.isArray(t?.used_keywords) && t.used_keywords.length > 0;
  // 若是老数据（已绑定排期且未记录 used_keywords），视作全部已用，保持兼容
  if (hasMatchedEp && !hasExplicitUsed) return [];
  return pairs.filter(p => !p.used);
}

function _topicHasUnusedKw(ctx) {
  if (!ctx?.matchedEp) return true;
  return _topicUnusedKwPairs(ctx.topic, true).length > 0;
}

function _isManualKwTopic(ctx) {
  return !ctx?.m0?.id && !(ctx?.topic?.references?.length);
}

function _normalizeKwCasing(s) {
  let text = String(s || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  for (const [re, proper] of _KW_CASE_PATTERNS) {
    text = text.replace(re, proper);
  }
  return text;
}

function _topicEffectiveKw(t) {
  const pairs = _topicKwPairs(t);
  return pairs.length ? pairs[0].eff : '';
}

function renderTopicKwPill(t) {
  const pairs = _topicKwPairs(t);
  if (!pairs.length) {
    return `<div class="topic-kw-row"><button type="button" class="topic-kw-pill is-empty" data-edit-topic-kw="${h(t.id)}">+ 关键词</button></div>`;
  }
  return `<div class="topic-kw-row">${pairs.map((p, i) => {
    const titleParts = [];
    if (p.raw && p.eff && p.raw !== p.eff) titleParts.push(`归类：${p.eff}`);
    if (p.used) titleParts.push('已用此方向建任务');
    const titleAttr = titleParts.length ? ` title="${h(titleParts.join(' · '))}"` : '';
    const prefix = i === 0 ? '关键词：' : '';
    const usedCls = p.used ? ' is-used' : '';
    return `<button type="button" class="topic-kw-pill${usedCls}" data-edit-topic-kw="${h(t.id)}"${titleAttr}>${prefix}${h(p.raw)}${p.used ? ' ✓' : ''}</button>`;
  }).join('')}</div>`;
}

function renderTopicUsedKwPill(t) {
  const pairs = _topicKwPairs(t);
  if (!pairs.length) {
    return `<div class="topic-kw-row"><button type="button" class="topic-kw-pill is-empty" data-edit-topic-kw="${h(t.id)}">+ 关键词</button></div>`;
  }
  const usedPairs = pairs.filter(p => p.used);
  const showPairs = usedPairs.length ? usedPairs : pairs;
  return `<div class="topic-kw-row">${showPairs.map(p => {
    const titleAttr = (p.raw && p.eff && p.raw !== p.eff) ? ` title="原词：${h(p.raw)}"` : '';
    return `<button type="button" class="topic-kw-pill" data-edit-topic-kw="${h(t.id)}"${titleAttr}>已用：${h(p.eff)}</button>`;
  }).join('')}</div>`;
}

function showAddTopicKeywordModal(mid) {
  const m = (state?.materials || []).find(x => x.id === mid);
  if (!m) return toast('未找到该对标素材');
  const title = m.title || m.getnote_title || '无标题';
  openModal(`
    <div class="modal-head"><h3>加入选题</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <input id="addTopicMid" type="hidden" value="${h(mid)}">
    <div class="bind-topic-preview">
      ${m.cover_url ? `<img src="${h(m.cover_url)}" alt="">` : ''}
      <div class="bind-topic-preview-body">
        <div class="bind-topic-preview-title">${h(title)}</div>
        <div class="bind-topic-preview-meta">
          ${renderRefCodePill(m.ref_code)}
          ${renderAuthorLink(m.author, resolveSafeAuthorUrl(m, buildTokenizedProfileMaps()), 'author-inline-link', { fallback: '对标素材', rawUrl: m.author_url })}
        </div>
      </div>
    </div>
    <div class="modal-field">
      <span>选题关键词</span>
      <input id="addTopicKwIn" maxlength="200" placeholder="多个方向用逗号、顿号分隔，如：AI工具盘点，ai工具排序" autocomplete="off">
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-add-topic-kw">确认加入</button>
    </div>
  `);
  const inp = $('addTopicKwIn');
  if (inp) {
    inp.focus();
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        document.querySelector('[data-action="confirm-add-topic-kw"]')?.click();
      }
    });
  }
}

function showCreateTopicKeywordModal() {
  const scopes = scopeList();
  const defaultScope = scopes.includes(topicLibScope) ? topicLibScope : scopes[0];
  const catOpts = ['待拍', '文字选题', 'AI教程', '商业案例', '思考判断', '直播切片'];
  const defaultCat = catOpts.includes(topicLibScope) ? topicLibScope : '待拍';
  openModal(`
    <div class="modal-head"><h3>新建选题</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="modal-field">
      <span>选题标题 / 关键词</span>
      <input id="newTopicKwIn" maxlength="200" placeholder="输入选题标题（多个可用逗号或顿号分隔）" autocomplete="off">
    </div>
    <div class="wb-form-row2">
      <div class="modal-field">
        <span>选题分类</span>
        <select id="newTopicCatSel" class="wb-select">
          ${catOpts.map(c => `<option value="${h(c)}" ${c === defaultCat ? 'selected' : ''}>${h(c)}</option>`).join('')}
        </select>
      </div>
      <div class="modal-field">
        <span>所属分组</span>
        <select id="newTopicKwScope" class="wb-select">
          ${scopes.map(sc => `<option value="${h(sc)}" ${defaultScope === sc ? 'selected' : ''}>${h(sc)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-create-topic-kw">确认创建</button>
    </div>
  `);
  const inp = $('newTopicKwIn');
  if (inp) {
    inp.focus();
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        document.querySelector('[data-action="confirm-create-topic-kw"]')?.click();
      }
    });
  }
}

function showEditTopicKwModal(tid) {
  const t = (state?.topics || []).find(x => x.id === tid);
  if (!t) return toast('未找到该选题');
  let draftKws = _topicRawKws(t).slice();
  const usedSet = _topicUsedKwNormSet(t);
  openModal(`
    <div class="modal-head"><h3>选题关键词</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <input id="editTopicKwTid" type="hidden" value="${h(tid)}">
    <div class="modal-field">
      <span>已添加关键词（可多个方向）</span>
      <div id="editTopicKwChips" class="kw-editor-chips"></div>
    </div>
    <div class="modal-field">
      <span>新增关键词（回车或逗号添加）</span>
      <div style="display:flex;gap:8px;align-items:center">
        <input id="editTopicKwIn" maxlength="200" placeholder="输入后回车或用逗号、顿号分隔" autocomplete="off" style="flex:1">
        <button type="button" class="btn btn-sm" id="addKwChipBtn">添加</button>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-edit-topic-kw">保存</button>
    </div>
  `);
  const chipsEl = $('editTopicKwChips');
  const inp = $('editTopicKwIn');
  let editingIdx = -1;
  const renamePairs = new Map(); // newKw -> oldKw
  const syncChips = () => {
    if (!chipsEl) return;
    if (!draftKws.length) {
      chipsEl.innerHTML = '<span class="card-note">暂未添加</span>';
      return;
    }
    chipsEl.innerHTML = draftKws.map((kw, i) => {
      const isUsed = usedSet.has(_normTopicKw(kw));
      if (editingIdx === i) {
        return `<span class="kw-editor-chip is-editing"><input type="text" class="kw-chip-edit-in" data-edit-kw-input="${i}" value="${h(kw)}" maxlength="80"></span>`;
      }
      return `<span class="kw-editor-chip${isUsed ? ' is-used' : ''}"><button type="button" class="kw-chip-text" data-edit-kw-idx="${i}" title="点击修改">${h(kw)}${isUsed ? ' ✓' : ''}</button><button type="button" class="kw-chip-del" data-del-kw-idx="${i}" title="移除">×</button></span>`;
    }).join('');
    if (editingIdx >= 0) {
      const editIn = chipsEl.querySelector(`[data-edit-kw-input="${editingIdx}"]`);
      if (editIn) {
        editIn.focus();
        editIn.select();
        const finishEdit = (cancel = false) => {
          if (editingIdx < 0) return;
          const idx = editingIdx;
          const oldVal = draftKws[idx];
          editingIdx = -1;
          if (!cancel) {
            const nextVal = editIn.value.replace(/\s+/g, ' ').trim().slice(0, 80);
            if (!nextVal) {
              draftKws.splice(idx, 1);
            } else if (nextVal !== oldVal) {
              const dup = draftKws.some((x, j) => j !== idx && x.toLowerCase() === nextVal.toLowerCase());
              if (dup) {
                draftKws.splice(idx, 1);
              } else {
                draftKws[idx] = nextVal;
                renamePairs.set(nextVal, renamePairs.get(oldVal) || oldVal);
                if (usedSet.has(_normTopicKw(oldVal))) usedSet.add(_normTopicKw(nextVal));
              }
            }
          }
          syncChips();
        };
        editIn.addEventListener('blur', () => finishEdit(false));
        editIn.addEventListener('keydown', e => {
          if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finishEdit(false); }
          if (e.key === 'Escape') { e.preventDefault(); finishEdit(true); }
        });
      }
    }
    chipsEl.querySelectorAll('[data-edit-kw-idx]').forEach(btn => {
      btn.onclick = () => {
        editingIdx = Number(btn.dataset.editKwIdx);
        syncChips();
      };
    });
    chipsEl.querySelectorAll('[data-del-kw-idx]').forEach(btn => {
      btn.onclick = () => {
        draftKws.splice(Number(btn.dataset.delKwIdx), 1);
        syncChips();
      };
    });
  };
  const commitInput = () => {
    const news = _parseKwInput(inp?.value || '');
    if (!news.length) return;
    for (const k of news) {
      if (!draftKws.some(x => x.toLowerCase() === k.toLowerCase())) draftKws.push(k);
    }
    if (inp) inp.value = '';
    syncChips();
  };
  window.__editTopicDraftKws = () => {
    if (editingIdx >= 0) {
      const editIn = chipsEl?.querySelector(`[data-edit-kw-input="${editingIdx}"]`);
      if (editIn) {
        const oldVal = draftKws[editingIdx];
        const nextVal = editIn.value.replace(/\s+/g, ' ').trim().slice(0, 80);
        if (nextVal && nextVal !== oldVal) {
          draftKws[editingIdx] = nextVal;
          renamePairs.set(nextVal, renamePairs.get(oldVal) || oldVal);
        }
        editingIdx = -1;
      }
    }
    commitInput();
    return draftKws.slice();
  };
  window.__editTopicRenamePairs = () => renamePairs;
  syncChips();
  const addBtn = $('addKwChipBtn');
  if (addBtn) addBtn.onclick = () => { commitInput(); inp?.focus(); };
  if (inp) {
    inp.focus();
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (inp.value.trim()) {
          commitInput();
        } else {
          document.querySelector('[data-action="confirm-edit-topic-kw"]')?.click();
        }
      }
    });
  }
}

function buildTopicLibData(backlogCtxs) {
  const q = topicLibQuery.trim().toLowerCase();
  const list = backlogCtxs.filter(x => {
    const m = x.m0;
    const scopes = m ? itemScopes(m) : itemScopes(x.topic);
    const tCat = String(x.topic?.topic_category || '').trim();
    if (topicLibScope !== 'all' && tCat !== topicLibScope && !scopes.includes(topicLibScope)) return false;
    if (!q) return true;
    const hay = [
      x.topic.title,
      x.topic.keyword,
      x.topic.canonical_keyword,
      ..._topicKwPairs(x.topic).flatMap(p => [p.raw, p.eff]),
      m?.ref_code,
      m?.id,
      m?.title,
      m?.author,
      m?.content,
      x.topic.analysis?.topic_essence,
      x.topic.analysis?.summary,
      ...scopes,
      ...(m?.hashtags || []),
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });
  const usedRank = x => x.matchedEp ? 1 : 0;
  const epNumOf = ep => Number(ep?.num) || Number(String(ep?.video_id || ep?.folder_name || '').match(/\d+/)?.[0]) || 0;
  const cmpBySort = (a, b) => {
    if (topicLibSort === 'smart_multi') {
      const score = x => {
        const addTs = Date.parse(x.topic?.created_at || x.topic?.updated_at || '') || 0;
        const pubTs = Date.parse(x.m0?.published_at || '') || 0;
        return addTs * 0.6 + pubTs * 0.4;
      };
      const kwA = _kwPrefix3(_topicEffectiveKw(a.topic));
      const kwB = _kwPrefix3(_topicEffectiveKw(b.topic));
      if (kwA && kwB && kwA === kwB) return score(b) - score(a);
      return score(b) - score(a) || _compareTopicKwAZ(_topicEffectiveKw(a.topic), _topicEffectiveKw(b.topic));
    }
    if (topicLibSort === 'kw_az') return _compareTopicKwAZ(_topicEffectiveKw(a.topic), _topicEffectiveKw(b.topic));
    if (topicLibSort === 'ratio_desc') return fanLikeRatioNum(b.m0) - fanLikeRatioNum(a.m0) || ((b.m0?.metrics?.likes || 0) - (a.m0?.metrics?.likes || 0));
    if (topicLibSort === 'saves_desc') return (b.m0?.metrics?.saves || 0) - (a.m0?.metrics?.saves || 0) || ((b.m0?.metrics?.likes || 0) - (a.m0?.metrics?.likes || 0));
    if (topicLibSort === 'likes_desc') return (b.m0?.metrics?.likes || 0) - (a.m0?.metrics?.likes || 0);
    if (topicLibSort === 'published_desc') return String(b.m0?.published_at || '').localeCompare(String(a.m0?.published_at || ''));
    return String(b.topic.created_at || b.topic.updated_at || '').localeCompare(String(a.topic.created_at || a.topic.updated_at || ''));
  };
  list.sort((a, b) => {
    const rDiff = usedRank(a) - usedRank(b);
    if (rDiff !== 0) return rDiff;
    if (usedRank(a) === 1) {
      const eDiff = epNumOf(b.matchedEp) - epNumOf(a.matchedEp);
      if (eDiff !== 0) return eDiff;
    }
    return cmpBySort(a, b);
  });
  return list;
}

function renderTopicAnalysisBox(x) {
  const t = x.topic;
  const a = t.analysis;
  if (!a) return '';
  const cls = a.fit_verdict === '推荐做' ? 'green' : a.fit_verdict === '谨慎避坑' ? 'amber' : 'blue';
  const expanded = expandedAnalysisIds.has(t.id);
  const angles = Array.isArray(a.angles) ? a.angles : [];
  return `<div class="ai-analysis-box">
    <div class="ai-analysis-head">
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <span class="tag ${cls}">${h(a.fit_verdict || 'AI 研判')}</span>
        ${a.topic_essence ? `<span class="tag">${h(a.topic_essence)}</span>` : ''}
        <b style="font-size:var(--fs-meta);color:var(--ink)">${h(a.summary || '')}</b>
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        <span class="card-note">${h(a.provider || 'CodeBuddy')} · ${h(String(a.analyzed_at || '').slice(5, 16))}</span>
        <button type="button" class="btn btn-sm" data-toggle-analysis="${h(t.id)}">${expanded ? '收起详情' : '展开角度与详情'}</button>
      </div>
    </div>
    ${expanded ? `
      <div style="font-size:var(--fs-meta);color:var(--ink-2);line-height:1.55">
        <b>适配评估：</b>${h(a.fit_reason || '—')}<br>
        <b>红线/风险：</b>${h(a.audience_risk || '暂无明显风险')}<br>
        <b>跳原帖重点看：</b>${h(a.watch_focus || '前 3 秒钩子与画面形式')}
      </div>
      ${angles.length ? `<div class="ai-angles">
        ${angles.map(ang => `<div class="ai-angle-card">
          <div style="display:flex;justify-content:space-between;gap:6px;align-items:flex-start">
            <b>${h(ang.title || '')}</b>
            ${ang.title ? `<button type="button" class="btn btn-sm" data-apply-topic-title="${h(t.id)}" data-new-title="${h(ang.title)}">用此标题</button>` : ''}
          </div>
          <p><b>前3s钩子：</b>${h(ang.hook_idea || '')}</p>
          <p><b>切入逻辑：</b>${h(ang.why || '')}</p>
        </div>`).join('')}
      </div>` : ''}
    ` : ''}
  </div>`;
}

function renderTopicLibBody(backlogCtxs, mode = 'library') {
  const shown = buildTopicLibData(backlogCtxs);
  const isUsed = mode === 'used';
  const isKeywords = mode === 'keywords';
  const curView = 'list';
  if (!shown.length) {
    return `<div class="card" style="text-align:center;padding:42px 20px;color:var(--muted)">${backlogCtxs.length ? '当前搜索/筛选下暂无选题' : (isUsed ? '暂无已排期的对标素材' : '选题库暂无待排期选题，去「对标库」点 <b>+ 加入选题</b> 即可放入这里')}</div>`;
  }
  const profileMaps = buildTokenizedProfileMaps();
  const stageMap = isUsed ? buildMaterialStageMap() : null;
  if (isKeywords) {
    const buckets = new Map();
    for (const [idx, x] of shown.entries()) {
      const unused = _topicUnusedKwPairs(x.topic, Boolean(x.matchedEp));
      const entries = unused.length ? unused : (!x.matchedEp ? [{ raw: '', eff: '', nk: '__none__' }] : []);
      const addedNk = new Set();
      for (const p of entries) {
        const nk = p.nk || '__none__';
        if (addedNk.has(nk)) continue;
        addedNk.add(nk);
        if (!buckets.has(nk)) {
          buckets.set(nk, { nk, firstIdx: idx, latestTs: '', labelCount: new Map(), rawSet: new Set(), items: [] });
        }
        const b = buckets.get(nk);
        b.items.push(x);
        const ts = String(x.topic?.created_at || x.topic?.updated_at || '');
        if (ts > b.latestTs) b.latestTs = ts;
        if (p.eff) b.labelCount.set(p.eff, (b.labelCount.get(p.eff) || 0) + 1);
        if (p.raw) b.rawSet.add(p.raw);
      }
    }
    const rawGroups = [...buckets.values()].map(b => {
      const label = b.nk === '__none__'
        ? '未设关键词'
        : [...b.labelCount.entries()].sort((a, c) => c[1] - a[1] || a[0].length - c[0].length || a[0].localeCompare(c[0], 'zh-Hans-CN', { sensitivity: 'base' }))[0][0];
      const prefix3 = b.nk === '__none__' ? '' : _kwPrefix3(label);
      return { ...b, label, prefix3, count: b.items.length };
    });
    const clusterStats = new Map();
    for (const g of rawGroups) {
      if (g.nk === '__none__') continue;
      const pk = g.prefix3 || g.nk;
      if (!clusterStats.has(pk)) {
        clusterStats.set(pk, { totalCount: 0, latestTs: '', repLabel: g.label });
      }
      const cs = clusterStats.get(pk);
      cs.totalCount += g.count;
      if (g.latestTs > cs.latestTs) cs.latestTs = g.latestTs;
      if (_compareTopicKwAZ(g.label, cs.repLabel) < 0) cs.repLabel = g.label;
    }
    const groups = rawGroups.sort((a, b) => {
      if (a.nk === '__none__') return 1;
      if (b.nk === '__none__') return -1;
      const pa = a.prefix3 || a.nk;
      const pb = b.prefix3 || b.nk;
      const ca = clusterStats.get(pa);
      const cb = clusterStats.get(pb);
      const cmpWithin = () => (
        (b.count - a.count)
        || String(b.latestTs).localeCompare(String(a.latestTs))
        || _compareTopicKwAZ(a.label, b.label)
      );
      if (kwSort === 'kw_az') {
        if (pa !== pb) return _compareTopicKwAZ(ca.repLabel, cb.repLabel);
        return _compareTopicKwAZ(a.label, b.label) || cmpWithin();
      }
      if (kwSort === 'created_desc') {
        return String(b.latestTs).localeCompare(String(a.latestTs))
          || (b.count - a.count)
          || _compareTopicKwAZ(a.label, b.label);
      }
      if (kwSort === 'count_desc') {
        if (b.count !== a.count) return b.count - a.count;
        if (pa !== pb) return String(cb.latestTs).localeCompare(String(ca.latestTs)) || _compareTopicKwAZ(ca.repLabel, cb.repLabel);
        return cmpWithin();
      }
      // smart_multi (默认多级排序): 前3字簇聚合 -> 簇累计素材数降序 -> 簇最新加入时间降序 -> 簇首字母 A-Z -> 簇内数量降序 -> 时间降序 -> 首字母 A-Z
      if (pa !== pb) {
        return (cb.totalCount - ca.totalCount)
          || String(cb.latestTs).localeCompare(String(ca.latestTs))
          || _compareTopicKwAZ(ca.repLabel, cb.repLabel);
      }
      return cmpWithin();
    });
    return `<div class="card tlib-kw-card">
      <div class="tlib-kw-head-3">
        <div class="tlib-kw-col-name">选题（${groups.length}）</div>
        <div class="tlib-kw-col-gallery">素材数量与封面</div>
        <div class="tlib-kw-col-time">入库时间</div>
        <div class="tlib-kw-col-ops">操作</div>
      </div>
      ${groups.map(g => {
        const distinctRaws = new Set([...g.rawSet].map(s => s.replace(/\s+/g, ' ').trim().toLowerCase()));
        const variantCnt = distinctRaws.size;
        const rawList = [...g.rawSet];
        const varCounts = {};
        for (const x of g.items) {
          for (const rk of _topicRawKws(x.topic)) {
            if (g.rawSet.has(rk)) varCounts[rk] = (varCounts[rk] || 0) + 1;
          }
        }
        window.__kwVariantsMap = window.__kwVariantsMap || {};
        const kwPureCount = g.items.filter(x => !x.m0?.id && !x.matchedEp && x.topic?.decision !== 'confirmed').length;
        const kwMatCount = g.items.filter(x => x.m0?.id && !x.matchedEp && x.topic?.decision !== 'confirmed').length;
        const kwLockedCount = g.items.filter(x => x.matchedEp || x.topic?.decision === 'confirmed').length;
        window.__kwVariantsMap[g.nk] = {
          label: g.label,
          raws: rawList,
          counts: varCounts,
          pureCount: kwPureCount,
          matCount: kwMatCount,
          lockedCount: kwLockedCount,
        };
        return `<div class="tlib-kw-group">
          <div class="tlib-kw-row-3">
            <div class="tlib-kw-col-name">
              ${g.nk === '__none__'
                ? `<span class="tlib-kw-title">${h(_normalizeKwCasing(g.label))}</span>`
                : `<button type="button" class="tlib-kw-title-btn" data-show-kw-variants="${h(g.nk)}" title="${variantCnt > 1 ? '点击查看并统一写法' : '点击修改关键词'}"><span class="tlib-kw-title">${h(_normalizeKwCasing(g.label))}</span><span class="tlib-kw-edit-ico" aria-hidden="true">✎</span></button>`}
              ${variantCnt > 1 ? `<button type="button" class="tag tag-xs tlib-kw-var-btn" data-show-kw-variants="${h(g.nk)}" title="点击查看并统一写法">含 ${variantCnt} 种写法 ▾</button>` : ''}
            </div>
            <div class="tlib-kw-col-media">
              ${(() => {
                const matItems = g.items.filter(x => x.m0?.id);
                const coverSelfItems = g.items.filter(x => !x.m0?.id && x.topic?.first_frame_url);
                const selfItems = g.items.filter(x => !x.m0?.id && (x.topic?.note || (x.topic?.title && _normTopicKw(x.topic.title) !== g.nk)));
                const tCat = String(g.items[0]?.topic?.topic_category || '').trim();
                const catCls = tCat === '待拍' ? 'green' : (tCat === '直播切片' ? 'amber' : 'blue');
                if (!matItems.length && !selfItems.length) {
                  const catBadge = `<span class="tag ${catCls} tlib-kw-self-badge">${h(tCat || '自创选题')}</span>`;
                  if (!coverSelfItems.length) return catBadge;
                  const covHtml = `<div class="tlib-kw-gallery">
                    ${coverSelfItems.map(x => `<div class="tlib-kw-tile">${renderCoverBox(x.topic.first_frame_url, 'tlib-kw-cover', x.topic.title)}</div>`).join('')}
                  </div>`;
                  return `${catBadge}<div class="tlib-kw-media-stack">${covHtml}</div>`;
                }
                const countHtml = matItems.length
                  ? `<span class="tlib-kw-count-pill"><b>${matItems.length}</b> 条</span>`
                  : `<span class="tag ${catCls} tlib-kw-self-badge">${h(tCat || '自创选题')}</span>`;
                const selfHtml = selfItems.length
                  ? `<div class="tlib-kw-self-list">
                      ${selfItems.map(x => {
                        const t = x.topic;
                        const showTitle = t.title && _normTopicKw(t.title) !== g.nk;
                        return `<div class="tlib-kw-self-item">
                          <div class="tlib-kw-self-body">
                            ${showTitle ? `<div class="tlib-kw-self-title">${h(t.title)}</div>` : ''}
                            ${t.note ? `<div class="tlib-kw-self-note">${h(t.note)}</div>` : ''}
                          </div>
                          <div class="tlib-kw-self-acts">
                            <button type="button" class="mt-op-pill copy-ico-btn" data-copy="${h(t.title || g.label)}" title="复制选题标题">${ICO_COPY}<span>复制</span></button>
                            <button type="button" class="del-btn" data-topic-del="${h(t.id)}" title="移出选题关键词">移出</button>
                          </div>
                        </div>`;
                      }).join('')}
                    </div>`
                  : '';
                const galleryHtml = matItems.length
                  ? `<div class="tlib-kw-gallery">
                      ${matItems.map(x => {
                        const t = x.topic;
                        const m = x.m0 || {};
                        const canPlay = Boolean(m.id && materialVideoCandidates(m).urls.length);
                        const dur = m.id ? materialDurText(m) : (m.duration_text || '');
                        return `<div class="tlib-kw-tile">
                          ${renderCoverBox(m.cover_url, 'tlib-kw-cover', t.title)}
                          <div class="tlib-kw-tile-foot">
                            <span class="mt-dur-pill" title="视频时长">${h(dur || '—')}</span>
                            <button type="button" class="mt-op-pill is-play" ${m.id ? `data-play-material="${h(m.id)}"` : ''} ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 看视频</button>
                          </div>
                        </div>`;
                      }).join('')}
                    </div>`
                  : '';
                return `${countHtml}<div class="tlib-kw-media-stack">${selfHtml}${galleryHtml}</div>`;
              })()}
            </div>
            <div class="tlib-kw-col-time" title="${h(g.latestTs && !Number.isNaN(new Date(g.latestTs).getTime()) ? new Date(g.latestTs).toLocaleString('zh-CN', { hour12: false }) : '')}">${h(fmtCheckTime(g.latestTs) || '—')}</div>
            <div class="tlib-kw-col-ops">
              ${(!isUsed && g.nk !== '__none__') ? `<button type="button" class="btn btn-dark btn-sm" data-newep-pick-kw="${h(g.label)}">→ 建视频</button><button type="button" class="btn btn-sm" data-art-from-topic="${h(g.label)}">→ 写文章</button><button type="button" class="btn btn-sm del-btn" data-del-kw-group="${h(g.nk)}" title="删除关键词">删除</button>` : ''}
            </div>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }
  if (curView === 'card') {
    return `<div class="xhs-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${shown.map(x => {
        const t = x.topic;
        const m = x.m0 || {};
        const a = t.analysis;
        const busyD = downloadingTopicId === t.id;
        const canPlay = Boolean(m.id && materialVideoCandidates(m).urls.length);
        const aUrl = m.author ? resolveSafeAuthorUrl(m, profileMaps) : '';
        const dur = m.id ? materialDurText(m) : (m.duration_text || '');
        const durBadge = dur ? `<span class="xhs-dur-badge" title="视频时长">${h(dur)}</span>` : '';
        const badgesHtml = `<div class="xhs-badges">
              ${renderRefCodePill(m.ref_code, 'xhs-badge ref-badge')}
              ${x.matchedEp ? `<span class="xhs-badge">已排·${h(x.matchedEp.video_id)}</span>` : ''}
            </div>`;
        if (!m.id) {
          return `<article class="xhs-card is-self-topic">
            <div class="xhs-body">
              <div class="mt-meta-line">
                <span class="tag blue">自创选题</span>
                ${x.matchedEp ? `<span class="tag ${x.matchedEp.stage === 'published' ? 'green' : 'blue'}">已排·${h(x.matchedEp.video_id)}</span>` : ''}
              </div>
              ${isUsed ? renderTopicUsedKwPill(t) : renderTopicKwPill(t)}
              <div class="xhs-title" title="${h(t.title)}">${h(t.title)}</div>
              ${t.note ? `<div class="tlib-kw-self-note">${h(t.note)}</div>` : ''}
              <div class="xhs-foot">
                <button type="button" class="${x.matchedEp ? 'is-scheduled' : 'is-add'}" data-bind-schedule="${h(t.id)}">${x.matchedEp ? '改任务' : '→ 建任务'}</button>
                <button type="button" class="copy-ico-btn" data-copy="${h(t.title)}" title="复制选题标题" aria-label="复制选题标题">${ICO_COPY}</button>
                <button type="button" class="del-btn" data-topic-del="${h(t.id)}" title="移出选题库">×</button>
              </div>
            </div>
          </article>`;
        }
        return `<article class="xhs-card">
          <div class="xhs-cover-pair">
            ${renderCoverBox(m.cover_url, 'xhs-cover', t.title, badgesHtml + durBadge)}
            ${renderTopicFrameSlot(t, m, 'xhs')}
          </div>
          <div class="xhs-body">
            ${isUsed ? renderTopicUsedKwPill(t) : renderTopicKwPill(t)}
            <div class="xhs-title" title="${h(t.title)}">${h(t.title)}</div>
            <div class="xhs-meta">
              ${aUrl ? `<a class="xhs-author-link" href="${h(aUrl)}" target="_blank" rel="noopener noreferrer">${h(m.author || '—')} ↗</a>` : `<span>${h(m.author || '—')}</span>`}
              <span class="xhs-meta-right">${isHttpUrl(m.url) ? `<a class="xhs-orig-link" href="${h(isHttpUrl(m.url))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}<span>${m.author_fans != null ? `粉 ${compact(m.author_fans)}` : h(String(m.published_at || '').slice(0, 10))}</span></span>
            </div>
            <div class="xhs-stats">
              <span>赞 ${compact(m.metrics?.likes)}</span>
              <span>藏 ${compact(m.metrics?.saves)}</span>
              <span>粉赞 ${calcRatioText(m.metrics?.likes, m.author_fans)}</span>
              <span style="margin-left:auto">${m.id ? renderScopeBadges(m, '', '', false) : ''}</span>
            </div>
            <div class="xhs-foot">
              <button type="button" class="is-play" ${m.id ? `data-play-material="${h(m.id)}"` : ''} ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 视频</button>
              ${isUsed && m.id ? `${x.isPublished ? '' : renderMaterialStageBtn(m.id, stageMap, { compact: true })}<button type="button" data-bind-schedule="${h(t.id)}" title="修改关联任务">改任务</button>` : `<button type="button" class="${x.matchedEp ? 'is-scheduled' : 'is-add'}" data-bind-schedule="${h(t.id)}">${x.matchedEp ? '改任务' : '→ 建任务'}</button>`}
              <button type="button" class="copy-ico-btn" ${m.id ? `data-copy-material="${h(m.id)}" title="复制对标编号与标题发给 AI（AI 可自查全部字段并下载原片）"` : `data-copy="${h(t.title)}" title="复制选题标题"`} aria-label="复制对标编号">${ICO_COPY}</button>
              <button type="button" class="del-btn" data-topic-del="${h(t.id)}" title="移出选题库">×</button>
            </div>
          </div>
        </article>`;
      }).join('')}
    </div>`;
  }

  return `<section class="card mat-list-card">
    <table class="mat-tbl mat-gallery-tbl mat-tlib-tbl">
      <colgroup>
        <col class="col-main">
        <col class="col-author">
        <col class="col-stats">
        <col class="col-ops">
      </colgroup>
      <thead>
        <tr>
          <th>封面与素材</th>
          <th>作者 / 原帖</th>
          <th>互动数据</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        ${shown.map(x => {
          const t = x.topic;
          const m = x.m0 || {};
          const a = t.analysis;
          const busyD = downloadingTopicId === t.id;
          const titleText = t.title || m.title || '无标题';
          const dur = m.id ? materialDurText(m) : (m.duration_text || '');
          const canPlay = Boolean(m.id && materialVideoCandidates(m).urls.length);
          const aUrl = m.author ? resolveSafeAuthorUrl(m, profileMaps) : '';
          const authorCell = aUrl
            ? `<a class="mt-author-cell is-link" href="${h(aUrl)}" target="_blank" rel="noopener noreferrer" title="${h(`${m.author || '作者'} · 点击打开小红书主页 ↗`)}"><span class="mt-author-name">${h(m.author || '—')}</span><span class="mt-ext">↗</span></a>`
            : `<span class="mt-author-cell" title="${h(`${m.author || '—'}（暂无含 token 主页链接，防风控已禁用裸链直跳；建议点右侧「原帖 ↗」进主页）`)}">${h(m.author || '—')}</span>`;
          const pubDate = String(m.published_at || '').slice(0, 10) || '—';
          if (!m.id) {
            return `<tr class="mt-self-topic-row">
              <td colspan="3">
                <div class="mt-self-topic">
                  <div class="mt-meta-line">
                    <span class="tag blue">自创选题</span>
                    <button type="button" class="mt-op-pill copy-ico-btn" data-copy="${h(titleText)}" title="复制选题标题" aria-label="复制选题标题">${ICO_COPY}<span>复制</span></button>
                  </div>
                  <div class="mt-title" title="${h(titleText)}">${h(titleText)}</div>
                  ${t.note ? `<div class="tlib-kw-self-note">${h(t.note)}</div>` : ''}
                </div>
              </td>
              <td>
                ${isUsed ? (x.isDirectEp ? `<div class="tlib-ops-cell is-used-clean">
                  <div class="tlib-used-acts">
                    ${x.matchedEp.stage === 'published'
                      ? `<button type="button" class="btn btn-sm is-stage is-published" data-jump-lab="${h(x.matchedEp.video_id)}">已发布 · ${h(x.matchedEp.video_id)}</button>`
                      : x.matchedEp.stage === 'ready'
                        ? `<button type="button" class="btn btn-sm is-stage is-ready" data-jump-studio="${h(`${x.matchedEp.stage}:${x.matchedEp.folder_name}`)}">待发布 · ${h(x.matchedEp.video_id)}</button>`
                        : `<button type="button" class="btn btn-sm is-stage is-producing" data-prep-jump="${h(`${x.matchedEp.stage}:${x.matchedEp.folder_name}`)}">生产中 · ${h(x.matchedEp.video_id)}</button>`}
                  </div>
                </div>` : `<div class="tlib-ops-cell is-used-clean">
                  <div class="tlib-used-kws">${renderTopicUsedKwPill(t)}</div>
                  <div class="tlib-used-acts">
                    ${x.matchedEp ? (x.matchedEp.stage === 'published'
                      ? `<button type="button" class="btn btn-sm is-stage is-published" data-jump-lab="${h(x.matchedEp.video_id)}">已发布 · ${h(x.matchedEp.video_id)}</button>`
                      : x.matchedEp.stage === 'ready'
                        ? `<button type="button" class="btn btn-sm is-stage is-ready" data-jump-studio="${h(`${x.matchedEp.stage}:${x.matchedEp.folder_name}`)}">待发布 · ${h(x.matchedEp.video_id)}</button>`
                        : `<button type="button" class="btn btn-sm is-stage is-producing" data-prep-jump="${h(`${x.matchedEp.stage}:${x.matchedEp.folder_name}`)}">生产中 · ${h(x.matchedEp.video_id)}</button>`) : ''}
                    <button type="button" class="btn btn-sm" data-bind-schedule="${h(t.id)}">改任务</button>
                  </div>
                </div>`) : `<div class="tlib-ops-cell">
                  <div class="tlib-ops-btns">
                    ${renderTopicKwPill(t)}
                    <div class="mt-actions is-stack">
                      <button type="button" class="${x.matchedEp ? 'is-scheduled' : 'is-add'}" data-bind-schedule="${h(t.id)}">${x.matchedEp ? '改任务' : '→ 建视频'}</button>
                      <button type="button" class="btn btn-sm" data-art-from-topic="${h(titleText)}">→ 写文章</button>
                      <button type="button" class="del-btn" data-topic-del="${h(t.id)}">移出</button>
                    </div>
                  </div>
                </div>`}
              </td>
            </tr>`;
          }
          return `<tr>
            <td>
              <div class="mt-main">
                ${renderCoverBox(m.cover_url, 'mt-thumb', titleText)}
                <div class="mt-main-text">
                  <div class="mt-title" title="${h(titleText)}">${h(titleText)}</div>
                  <div class="mt-tags mt-inline-ops">
                    ${renderRefCodePill(m.ref_code)}
                    ${dur ? `<span class="mt-dur-pill" title="视频时长">${h(dur)}</span>` : ''}
                    <button type="button" class="mt-op-pill is-play" ${m.id ? `data-play-material="${h(m.id)}"` : ''} ${canPlay ? '' : 'disabled title="暂无视频直链，请点「原帖 ↗」查看"'}>▶ 看视频</button>
                    <button type="button" class="mt-op-pill copy-ico-btn" ${m.id ? `data-copy-material="${h(m.id)}" title="复制对标编号与标题发给 AI（AI 可自查全部字段并下载原片）"` : `data-copy="${h(titleText)}" title="复制选题标题"`} aria-label="复制对标编号">${ICO_COPY}<span>复制</span></button>
                    ${(m.title || t.title || m.author) ? `<a class="mt-op-pill xhs-search-link" href="${h(xhsSearchUrl(m.title || t.title, m.author))}" data-xhs-search="1" target="qc_xhs_search" title="建议优先点「原帖 ↗」；直搜固定复用同一标签页并设 3 秒冷却">直搜</a>` : ''}
                  </div>
                  <div class="mt-meta-line">
                    ${m.id ? renderScopeBadges(m, 'data-mat-scope', m.id) : ''}
                    <span class="mt-pub-line num">发布 ${h(pubDate)}</span>
                    ${m.id ? `<span class="tag ${m.source === '个人收集' ? 'green' : ''}">${h(collectLabel(m))}</span>` : ''}
                  </div>
                </div>
              </div>
            </td>
            <td>
              <div class="mt-author-stack">
                <div class="mt-author-row">
                  ${authorCell}
                  ${isHttpUrl(m.url) ? `<a class="mt-link-pill" href="${h(isHttpUrl(m.url))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
                </div>
                ${m.author_fans != null ? `<span class="mt-author-fans num">粉丝 ${compact(m.author_fans)}</span>` : ''}
              </div>
            </td>
            <td>
              <div class="mt-stat-box">
                <span class="mt-stat-item is-primary"><span>赞</span><b>${compact(m.metrics?.likes)}</b></span>
                <span class="mt-stat-item is-primary"><span>藏</span><b>${compact(m.metrics?.saves)}</b></span>
                <span class="mt-stat-item"><span>评</span><b>${compact(m.metrics?.comments)}</b></span>
                <span class="mt-stat-item" title="分享数"><span>享</span><b>${compact(shareValOf(m))}</b></span>
              </div>
            </td>
            <td>
              ${isUsed ? `<div class="tlib-ops-cell is-used-clean">
                <div class="tlib-used-kws">${renderTopicUsedKwPill(t)}</div>
                <div class="tlib-used-acts">
                  ${x.matchedEp ? (x.matchedEp.stage === 'published'
                    ? `<button type="button" class="btn btn-sm is-stage is-published" data-jump-lab="${h(x.matchedEp.video_id)}">已发布 · ${h(x.matchedEp.video_id)}</button>`
                    : (m.id ? renderMaterialStageBtn(m.id, stageMap) : `<button type="button" class="btn btn-sm is-stage is-producing" data-prep-jump="${h(`${x.matchedEp.stage}:${x.matchedEp.folder_name}`)}">生产中 · ${h(x.matchedEp.video_id)}</button>`)) : ''}
                  <button type="button" class="btn btn-sm" data-bind-schedule="${h(t.id)}">改任务</button>
                </div>
              </div>` : `<div class="tlib-ops-cell">
                ${renderTopicFrameSlot(t, m, 'mt')}
                <div class="tlib-ops-btns">
                  ${renderTopicKwPill(t)}
                  <div class="mt-actions is-stack">
                    <button type="button" class="${x.matchedEp ? 'is-scheduled' : 'is-add'}" data-bind-schedule="${h(t.id)}">${x.matchedEp ? '改任务' : '→ 建任务'}</button>
                    <button type="button" class="del-btn" data-topic-del="${h(t.id)}">移出</button>
                  </div>
                </div>
              </div>`}
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
  </section>`;
}

function updateTopicLibResultsDOM() {
  const ctxs = buildTopicContexts();
  const isPoolKw = topicSub === 'library' && topicPoolMode === 'keywords';
  const targetCtxs = topicSub === 'used'
    ? _buildUnifiedUsedCtxs(ctxs).filter(x => usedOriginFilter === 'all' ? true : (usedOriginFilter === 'self' ? !x.m0?.id : Boolean(x.m0?.id)))
    : isPoolKw
      ? ctxs.filter(x => _topicHasUnusedKw(x))
      : ctxs.filter(x => _topicHasUnusedKw(x) && !_isManualKwTopic(x));
  const mode = topicSub === 'used' ? 'used' : (isPoolKw ? 'keywords' : 'library');
  const el = $('topicLibResults');
  if (el) {
    el.innerHTML = renderTopicLibBody(targetCtxs, mode);
    bindCoverFits(el);
  }
  saveUIState();
}

function buildEpisodeCompareBenchmarks(ep, ctxs) {
  if (!ep) return { items: [], regBench: '' };
  const bms = state?.benchmarks || [];
  const regMap = new Map((state?.dashboard?.videos || []).map(v => [v.id, v]));
  const epCtxs = (ctxs || []).filter(x => x.matchedEp?.folder_name === ep.folder_name || x.topic.episode_id === ep.video_id);
  const localBms = bms
    .filter(b => b.episode === ep.folder_name)
    .sort((a, b) => Number(Boolean(b.video_url)) - Number(Boolean(a.video_url)));
  const seenIds = new Set();
  const out = [];
  const findMatForBm = bm => {
    const allMats = state?.materials || [];
    if (bm.material_id) {
      const direct = allMats.find(m => m.id === bm.material_id);
      if (direct) return direct;
    }
    const ba = cleanTextKey(bm.author);
    const btFull = cleanTextKey(bm.title);
    const matchByAuthor = rm => {
      const rma = cleanTextKey(rm.author);
      if (!ba || !rma || !(ba.includes(rma) || rma.includes(ba))) return false;
      const rmtFull = cleanTextKey(rm.title);
      if (!btFull || !rmtFull) return true;
      return btFull.includes(rmtFull.slice(0, 4)) || rmtFull.includes(btFull.slice(0, 4));
    };
    const matchByExactTitle = rm => {
      const rmtFull = cleanTextKey(rm.title);
      return btFull.length >= 6 && rmtFull.length >= 6 && (btFull === rmtFull);
    };
    for (const x of epCtxs) {
      const hit = (x.refMats || []).find(matchByAuthor);
      if (hit) return hit;
    }
    const globalAuthorHit = allMats.find(matchByAuthor);
    if (globalAuthorHit) return globalAuthorHit;
    for (const x of epCtxs) {
      const hit = (x.refMats || []).find(matchByExactTitle);
      if (hit) return hit;
    }
    return allMats.find(matchByExactTitle) || null;
  };
  for (const bm of localBms) {
    if (seenIds.has(bm.id)) continue;
    seenIds.add(bm.id);
    const rm = findMatForBm(bm);
    const cands = rm ? materialVideoCandidates(rm).urls : [];
    const playUrls = [bm.video_url, ...cands].filter((u, idx, arr) => u && arr.indexOf(u) === idx);
    out.push({
      id: bm.id,
      kind: bm.video_url ? 'video' : 'cover',
      author: bm.author || rm?.author || '对标参考',
      author_url: rm?.author_url || '',
      author_uid: rm?.author_uid || '',
      title: bm.title || bm.filename || rm?.title || '对标素材',
      video_url: bm.video_url || '',
      play_urls: playUrls,
      cover_url: bm.cover_url || rm?.cover_url || '',
      orientation: bm.orientation || bm.meta?.orientation || 'portrait',
      width: bm.width || bm.meta?.width || 0,
      height: bm.height || bm.meta?.height || 0,
      source_url: rm?.url || '',
      metrics: rm?.metrics || null,
      share_count: rm ? shareValOf(rm) : null,
      author_fans: rm?.author_fans ?? null,
      duration_text: (rm && materialDurText(rm)) || (bm.meta?.duration_sec ? materialDurText({ duration_sec: bm.meta.duration_sec }) : ''),
      bm_id: bm.id,
      ref_code: rm?.ref_code || '',
      material_id: rm?.id || bm.material_id || '',
    });
  }
  for (const x of epCtxs) {
    const mb = x.matchedBm;
    let addedForTopic = false;
    if (mb && !seenIds.has(mb.id)) {
      seenIds.add(mb.id);
      addedForTopic = true;
      const rm = x.m0 || null;
      const cands = rm ? materialVideoCandidates(rm).urls : [];
      const playUrls = [mb.video_url, ...cands].filter((u, idx, arr) => u && arr.indexOf(u) === idx);
      out.push({
        id: mb.id,
        kind: mb.video_url ? 'video' : 'cover',
        author: mb.author || rm?.author || '对标参考',
        author_url: rm?.author_url || '',
        author_uid: rm?.author_uid || '',
        title: mb.title || x.topic.title,
        video_url: mb.video_url || '',
        play_urls: playUrls,
        cover_url: mb.cover_url || rm?.cover_url || '',
        orientation: mb.orientation || mb.meta?.orientation || 'portrait',
        width: mb.width || mb.meta?.width || 0,
        height: mb.height || mb.meta?.height || 0,
        source_url: rm?.url || '',
        metrics: rm?.metrics || null,
        share_count: rm ? shareValOf(rm) : null,
        author_fans: rm?.author_fans ?? null,
        duration_text: (rm && materialDurText(rm)) || (mb.meta?.duration_sec ? materialDurText({ duration_sec: mb.meta.duration_sec }) : ''),
        bm_id: mb.id,
        ref_code: rm?.ref_code || '',
        material_id: rm?.id || mb.material_id || '',
        topic_id: x.topic.id,
        can_unlink: mb.episode !== ep.folder_name,
      });
    }
    for (const rm of (x.refMats || [])) {
      const rma = cleanTextKey(rm.author);
      const rmtFull = cleanTextKey(rm.title);
      const dup = out.some(it => {
        if (it.material_id && rm.id && it.material_id === rm.id) return true;
        const ia = cleanTextKey(it.author);
        const itFull = cleanTextKey(it.title);
        const sameAuthor = Boolean(rma && ia && (ia.includes(rma) || rma.includes(ia)));
        if (sameAuthor && rmtFull && itFull && (itFull.includes(rmtFull.slice(0, 4)) || rmtFull.includes(itFull.slice(0, 4)))) return true;
        if (sameAuthor && (!rmtFull || !itFull)) return true;
        return Boolean(rmtFull.length >= 6 && itFull.length >= 6 && rmtFull === itFull);
      });
      if (!dup) {
        addedForTopic = true;
        const playUrls = materialVideoCandidates(rm).urls;
        out.push({
          id: `mat:${rm.id}`,
          kind: playUrls.length ? 'video' : 'material',
          author: rm.author || '对标博主',
          author_url: rm.author_url || '',
          author_uid: rm.author_uid || '',
          title: rm.title || '对标笔记',
          video_url: '',
          play_urls: playUrls,
          cover_url: rm.cover_url || '',
          orientation: 'portrait',
          width: 0,
          height: 0,
          source_url: rm.url || '',
          metrics: rm.metrics || null,
          share_count: shareValOf(rm),
          author_fans: rm.author_fans ?? null,
          duration_text: materialDurText(rm) || '',
          bm_id: '',
          ref_code: rm.ref_code || '',
          material_id: rm.id || '',
          topic_id: x.topic.id,
          can_unlink: true,
        });
      }
    }
  }
  const regBench = String(regMap.get(ep.video_id)?.benchmark || ep.benchmark || '').trim();
  return { items: out, regBench: (regBench && regBench !== '待标注') ? regBench : '' };
}

function _smoothCurvePath(x1, y1, x2, y2, tail = 7) {
  const dy = y2 - y1;
  if (Math.abs(dy) <= 1.5) {
    return `M ${x1.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }
  const endCurveX = Math.max(x1 + 8, x2 - tail);
  const dx = Math.max(28, (endCurveX - x1) * 0.78);
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(endCurveX - dx).toFixed(1)} ${y2.toFixed(1)}, ${endCurveX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function drawCompareArrows() {
  if (typeof document === 'undefined' || tab !== 'topics' || topicSub !== 'compare') return;
  const isStacked = typeof window !== 'undefined' && window.innerWidth <= 1180;
  const measurements = [];
  document.querySelectorAll('.cmp-flow-row').forEach((row, rIdx) => {
    const svg = row.querySelector('.cmp-svg-arrows');
    const myCard = row.querySelector('.cmp-my-card');
    const predCard = row.querySelector('.cmp-pred-card');
    const bmCards = [...row.querySelectorAll('.cmp-bm-card')];
    if (!svg || !myCard || !bmCards.length) return;
    const rowR = row.getBoundingClientRect();
    if (!rowR.width || !rowR.height) return;
    measurements.push({
      rIdx,
      svg,
      rowR,
      myR: myCard.getBoundingClientRect(),
      predR: predCard ? predCard.getBoundingClientRect() : null,
      bmItems: bmCards.map(c => ({ r: c.getBoundingClientRect(), isEmpty: c.classList.contains('is-empty') })),
    });
  });
  for (const m of measurements) {
    const { rIdx, svg, rowR, myR, predR, bmItems } = m;
    svg.setAttribute('viewBox', `0 0 ${Math.round(rowR.width)} ${Math.round(rowR.height)}`);
    const mBlue = `cmpArr_${rIdx}`;
    const mMuted = `cmpArrMuted_${rIdx}`;
    const mPurple = `cmpArrPurp_${rIdx}`;
    const defs = `<defs>
      <marker id="${mBlue}" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth">
        <path d="M0.8,1 L6.4,3.5 L0.8,6 Z" fill="#2f54eb"/>
      </marker>
      <marker id="${mMuted}" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth">
        <path d="M0.8,1 L6.4,3.5 L0.8,6 Z" fill="#a0a8b8"/>
      </marker>
      <marker id="${mPurple}" markerWidth="6.5" markerHeight="6.5" refX="5.5" refY="3.25" orient="auto-start-reverse" markerUnits="strokeWidth">
        <path d="M0.8,0.8 L5.8,3.25 L0.8,5.7 Z" fill="#6d4aff"/>
      </marker>
    </defs>`;
    const myMidY = (myR.top + myR.bottom) / 2 - rowR.top;
    const paths = [];
    if (isStacked) {
      const x2 = (myR.left + myR.right) / 2 - rowR.left;
      const y2 = myR.top - rowR.top - 5;
      bmItems.forEach(({ r: bmR, isEmpty }) => {
        const stroke = isEmpty ? '#cbd5e1' : '#2f54eb';
        const dash = isEmpty ? 'stroke-dasharray="5 4"' : '';
        const marker = isEmpty ? mMuted : mBlue;
        const x1 = (bmR.left + bmR.right) / 2 - rowR.left;
        const y1 = bmR.bottom - rowR.top + 1;
        paths.push(`<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2" ${dash} stroke-linecap="round" marker-end="url(#${marker})"/>`);
      });
    } else {
      const x2 = myR.left - rowR.left - 5;
      const x1 = Math.max(...bmItems.map(it => it.r.right - rowR.left)) + 2;
      const allEmpty = bmItems.every(it => it.isEmpty);
      const trunkStroke = allEmpty ? '#cbd5e1' : '#2f54eb';
      const trunkDash = allEmpty ? 'stroke-dasharray="5 4"' : '';
      const trunkMarker = allEmpty ? mMuted : mBlue;
      if (bmItems.length === 1) {
        const y1 = (bmItems[0].r.top + bmItems[0].r.bottom) / 2 - rowR.top;
        paths.push(`<path d="${_smoothCurvePath(x1, y1, x2, myMidY, 8)}" fill="none" stroke="${trunkStroke}" stroke-width="2" ${trunkDash} stroke-linecap="round" stroke-linejoin="round" marker-end="url(#${trunkMarker})"/>`);
      } else {
        const spread = Math.min(20, (myR.height * 0.42) / (bmItems.length - 1));
        bmItems.forEach(({ r: bmR, isEmpty }, idx) => {
          const stroke = isEmpty ? '#cbd5e1' : '#2f54eb';
          const dash = isEmpty ? 'stroke-dasharray="5 4"' : '';
          const marker = isEmpty ? mMuted : mBlue;
          const y1 = (bmR.top + bmR.bottom) / 2 - rowR.top;
          const y2 = myMidY + (idx - (bmItems.length - 1) / 2) * spread;
          const isMiddle = bmItems.length >= 3 && bmItems.length % 2 === 1 && idx === (bmItems.length - 1) / 2;
          const d = isMiddle
            ? (Math.abs(y2 - y1) <= 24
                ? `M ${x1.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`
                : `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`)
            : _smoothCurvePath(x1, y1, x2, y2, 8);
          paths.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="2" ${dash} stroke-linecap="round" stroke-linejoin="round" marker-end="url(#${marker})"/>`);
        });
      }
    }
    if (predR) {
      if (isStacked) {
        const px1 = (myR.left + myR.right) / 2 - rowR.left;
        const py1 = myR.bottom - rowR.top + 5;
        const px2 = (predR.left + predR.right) / 2 - rowR.left;
        const py2 = predR.top - rowR.top - 2;
        paths.push(`<path d="M ${px1.toFixed(1)} ${py1.toFixed(1)} L ${px2.toFixed(1)} ${py2.toFixed(1)}" fill="none" stroke="#6d4aff" stroke-width="1.8" stroke-dasharray="4 3" stroke-linecap="round" marker-start="url(#${mPurple})"/>`);
      } else {
        const px1 = myR.right - rowR.left + 5;
        const px2 = predR.left - rowR.left - 2;
        const py2 = (predR.top + predR.bottom) / 2 - rowR.top;
        paths.push(`<path d="${_smoothCurvePath(px1, myMidY, px2, py2, 6)}" fill="none" stroke="#6d4aff" stroke-width="1.8" stroke-dasharray="4 3" stroke-linecap="round" stroke-linejoin="round" marker-start="url(#${mPurple})"/>`);
      }
    }
    svg.innerHTML = defs + paths.join('');
  }
}

function _rhoGrade(rho, n) {
  if (n != null && n < 4) return ['样本少', ''];
  if (rho == null) return ['—', ''];
  if (rho >= 0.75) return ['很准', 'green'];
  if (rho >= 0.5) return ['较准', 'blue'];
  if (rho >= 0.2) return ['一般', ''];
  return ['暂不准', 'amber'];
}

function _featSrcLabel(src) {
  if (src === 'blind_visual_semantic') return '看封面+视频评分';
  if (src === 'llm_content_only') return 'AI 读文案+视频';
  if (src === 'heuristic_physical') return '自动测画面+文案';
  return src || '—';
}

function _roundLabel(r) {
  const subMap = {
    all_12: '全部 12 项特征',
    core_8: '精简 8 项核心特征',
    visual_core_7: '视觉与开头 7 项',
    minimal_5: '极简 5 项特征',
    growth_6: '高纯增长 6 项特征',
    content_13_nn: '纯内容 13 项非负',
    content_11_clean: '去冗余 11 项非负',
  };
  const subName = subMap[r?.subset] || r?.subset || '内容特征';
  if (r?.prior_profile === 'v1_nn_adaptive_2stage') {
    return `${subName} · 平台自适应+联动(λ=${r.lam})`;
  }
  if (r?.prior_profile === 'v1_nn_adaptive') {
    return `${subName} · 平台自适应(λ=${r.lam})`;
  }
  if (r?.prior_profile === 'v1_nn_huber') {
    return `${subName} · 抗离群 Huber(λ=${r.lam})`;
  }
  if (r?.prior_profile === 'v1_nn_ridge') {
    return `${subName} · 标准化非负(λ=${r.lam})`;
  }
  if (r?.prior_profile === 'v0_public_pretrained') {
    return `${subName} · 叠对标规律`;
  }
  if (r?.prior_profile === 'v0_balanced_low_var') {
    return `${subName} · 温和起点`;
  }
  if (r?.prior_profile === 'v0_hook_heavy') {
    return `${subName} · 重开头`;
  }
  const lam = Number(r?.lam || 0);
  const tier = lam <= 2.0 ? '灵活档' : (lam <= 3.5 ? '均衡档' : (lam <= 5.0 ? '稳妥档' : '保守档'));
  return `${subName} · ${tier}`;
}

function _fmtShortSched(ts) {
  const s = String(ts || '').trim();
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[2]}-${m[3]} ${m[4]}` : s.slice(5, 16).replace('T', ' ');
}

function _fmtEpScheduleSummary(ep) {
  const ps = ep?.platform_schedules;
  if (ps && typeof ps === 'object' && Object.keys(ps).length) {
    const names = { xhs: '红', dy: '抖', wx: '视', bili: 'B' };
    const groups = new Map();
    for (const [k, v] of Object.entries(ps)) {
      const t = _fmtShortSched(v);
      if (!t) continue;
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(names[k] || k);
    }
    if (groups.size === 1) {
      const [[t, plats]] = [...groups.entries()];
      return `定时 ${t}（${plats.join('/')}）`;
    }
    if (groups.size > 1) {
      return '定时 ' + [...groups.entries()].map(([t, plats]) => `${plats.join('')}${t}`).join(' · ');
    }
  }
  if (ep?.scheduled_publish_at) {
    return `定时 ${_fmtShortSched(ep.scheduled_publish_at)}`;
  }
  return '';
}

function _isCompareEpisode(ep) {
  if (!ep) return false;
  if (ep.stage === 'published') return true;
  if (ep.scheduled_publish_at) return true;
  return Boolean(state?.prediction?.predictions?.[ep.video_id]?.predictions);
}

function predStatusTag(entry, ep = null) {
  if (!entry) return ['未预测', ''];
  const cmp = entry.comparison || {};
  const xhsM = cmp.xhs?.metrics?.views;
  if (!entry.calibrated) {
    if (cmp.xhs && !cmp.xhs.mature_72h) return [`刚发 ${Math.round(cmp.xhs.age_hours || 0)}h`, 'amber'];
    if (cmp.dy && !cmp.dy.mature_72h) return [`刚发 ${Math.round(cmp.dy.age_hours || 0)}h`, 'amber'];
    if (cmp.wx && !cmp.wx.mature_72h) return [`刚发 ${Math.round(cmp.wx.age_hours || 0)}h`, 'amber'];
    if (ep?.scheduled_publish_at) return [`定时 ${_fmtShortSched(ep.scheduled_publish_at)}`, 'purple'];
    return ['等 72h 数据', 'purple'];
  }
  const coreVals = [
    cmp.xhs?.metrics?.views, cmp.xhs?.metrics?.likes, cmp.xhs?.metrics?.fans,
    cmp.dy?.metrics?.plays, cmp.dy?.metrics?.likes, cmp.dy?.metrics?.fans,
    cmp.wx?.metrics?.plays, cmp.wx?.metrics?.likes, cmp.wx?.metrics?.fans,
    cmp.bili?.metrics?.plays, cmp.bili?.metrics?.likes,
  ].filter(Boolean);
  if (!coreVals.length) return ['已校准', 'blue'];
  const hits = coreVals.filter(x => x.status === 'hit').length;
  if (xhsM?.status === 'hit') return [`猜中 ${hits}/${coreVals.length}`, 'green'];
  if (xhsM?.status === 'above') return [`超预期 ${hits}/${coreVals.length}`, 'green'];
  return [`偏了 ${hits}/${coreVals.length}`, 'amber'];
}

function _predActCell(actInfo, prefix = '') {
  if (!actInfo) return `<span class="cpg-act is-empty">—</span>`;
  if (actInfo.status === 'observing') {
    return `<span class="cpg-act is-obs num">${prefix}${compact(actInfo.actual)}</span>`;
  }
  const cls = actInfo.status === 'hit' ? 'is-hit' : actInfo.status === 'above' ? 'is-above' : 'is-below';
  const mark = actInfo.status === 'hit' ? '✓' : actInfo.status === 'above' ? '↑' : '↓';
  return `<span class="cpg-act ${cls} num">${prefix}${compact(actInfo.actual)}<i>${mark}</i></span>`;
}

function renderComparePredictionCard(ep) {
  const predData = state?.prediction || {};
  const entry = (predData.predictions || {})[ep.video_id] || null;
  const busy = predictingVid === ep.video_id;
  if (!entry || !entry.predictions) {
    return `<aside class="cmp-pred-card is-empty">
      <div class="cmp-pred-head">
        <span class="cmp-pred-title">内容预测</span>
        <span class="tag tag-xs">未生成</span>
      </div>
      <div class="cmp-pred-empty-body">
        <button type="button" class="btn btn-dark btn-sm" data-pred-run="${h(ep.video_id)}" ${busy ? 'disabled' : ''}>${busy ? '预测中…' : '生成预测'}</button>
      </div>
    </aside>`;
  }
  const [stLbl, stCls] = predStatusTag(entry, ep);
  const p = entry.predictions;
  const c = entry.comparison || {};
  const rawVer = String(entry.model_version || predData.model?.version || 'v0');
  const verText = rawVer.replace('·LOO', ' 盲测');
  const hasAnyActual = Boolean(c.xhs || c.dy || c.wx || c.bili);
  const hasAnyMature = Boolean(c.xhs?.mature_72h || c.dy?.mature_72h || c.wx?.mature_72h || c.bili?.mature_72h);
  const rows = [
    { name: '小红书', cls: 'is-xhs', play: p.xhs?.views, like: p.xhs?.likes, fan: p.xhs?.fans, actP: c.xhs?.metrics?.views, actL: c.xhs?.metrics?.likes, actF: c.xhs?.metrics?.fans, mature: Boolean(c.xhs?.mature_72h), hasAct: Boolean(c.xhs) },
    { name: '抖音', cls: 'is-dy', play: p.dy?.plays, like: p.dy?.likes, fan: p.dy?.fans, actP: c.dy?.metrics?.plays, actL: c.dy?.metrics?.likes, actF: c.dy?.metrics?.fans, mature: Boolean(c.dy?.mature_72h), hasAct: Boolean(c.dy) },
    { name: '视频号', cls: 'is-wx', play: p.wx?.plays, like: p.wx?.likes, fan: p.wx?.fans, actP: c.wx?.metrics?.plays, actL: c.wx?.metrics?.likes, actF: c.wx?.metrics?.fans, mature: Boolean(c.wx?.mature_72h), hasAct: Boolean(c.wx) },
  ];
  return `<aside class="cmp-pred-card">
    <div class="cmp-pred-head">
      <div class="cmp-pred-hl">
        <span class="cmp-pred-title">内容预测</span>
        <span class="cmp-pred-ver">${h(verText)}</span>
      </div>
      <span class="tag tag-xs ${stCls}">${h(stLbl)}</span>
    </div>
    <div class="cmp-pred-grid">
      <div class="cpg-head"><span>平台</span><span></span><span>播放数</span><span>点赞数</span><span>涨粉数</span></div>
      ${rows.map(r => {
        const subKind = r.hasAct ? (r.mature ? '实' : '暂') : '围';
        const subLblCls = r.hasAct ? (r.mature ? 'is-real' : 'is-obs') : 'is-rng';
        return `<div class="cpg-block ${r.cls}">
          <div class="cpg-plat-col"><span class="cpg-plat"><i></i>${r.name}</span></div>
          <div class="cpg-lines">
            <div class="cpg-line is-pred">
              <em class="cpg-k is-pred">预</em>
              <span class="cpg-pre num">${r.play ? compact(r.play.p50) : '—'}</span>
              <span class="cpg-pre num">${r.like ? compact(r.like.p50) : '—'}</span>
              <span class="cpg-pre num">${r.fan ? `+${compact(r.fan.p50)}` : '—'}</span>
            </div>
            <div class="cpg-line is-sub">
              <em class="cpg-k ${subLblCls}">${subKind}</em>
              ${r.hasAct
                ? `${_predActCell(r.actP)}${_predActCell(r.actL)}${r.fan ? _predActCell(r.actF, '+') : '<span class="cpg-act is-empty">—</span>'}`
                : `<span class="cpg-rng num">${r.play ? `${compact(r.play.p20)}–${compact(r.play.p80)}` : '—'}</span>
                   <span class="cpg-rng num">${r.like ? `${compact(r.like.p20)}–${compact(r.like.p80)}` : '—'}</span>
                   <span class="cpg-rng num">${r.fan ? `+${compact(r.fan.p20)}–${compact(r.fan.p80)}` : '—'}</span>`
              }
            </div>
          </div>
        </div>`;
      }).join('')}
    </div>
    <div class="cmp-pred-foot">
      <div class="cpg-legend">${hasAnyMature
        ? '<span class="is-hit">✓猜中</span><span class="is-above">↑超预期</span><span class="is-below">↓偏低</span>'
        : (hasAnyActual ? '<span class="is-obs">暂＝未满72h</span>' : '<span class="is-rng">围＝参考范围</span>')}</div>
      <div class="cmp-pred-btns">
        <button type="button" class="btn btn-sm" data-pred-detail="${h(ep.video_id)}">详情</button>
        <button type="button" class="btn btn-sm" data-pred-run="${h(ep.video_id)}" ${busy ? 'disabled' : ''}>${busy ? '重算中…' : (entry.calibrated ? '重测' : '刷新预测')}</button>
      </div>
    </div>
  </aside>`;
}

function showPredDetailModal(vid) {
  const predData = state?.prediction || {};
  const entry = (predData.predictions || {})[vid];
  const fdoc = (predData.features || {})[vid] || {};
  if (!entry) return toast('暂无预测记录');
  const p = entry.predictions || {};
  const c = entry.comparison || {};
  const epObj = allEpisodes().find(x => x.video_id === vid) || null;
  const labels = predData.feature_labels || {};
  const [stLbl, stCls] = predStatusTag(entry, epObj);
  const verText = String(entry.model_version || '').replace('·LOO', ' 盲测');

  const platSpec = [
    ['xhs', '小红书', [['views', '播放数'], ['likes', '点赞数'], ['fans', '涨粉数']], [['favs', '收藏数'], ['ctr_pct', '封面点击%'], ['exit2s_pct', '2秒滑走%'], ['finish5s_pct', '5秒留存%'], ['inter_pct', '互动率%']]],
    ['dy', '抖音', [['plays', '播放数'], ['likes', '点赞数'], ['fans', '涨粉数']], [['exit2s_pct', '2秒滑走%'], ['finish5s_pct', '5秒留存%']]],
    ['wx', '视频号', [['plays', '播放数'], ['likes', '点赞数'], ['fans', '涨粉数']], [['spread_pct', '转发推荐%'], ['comp_pct', '完播率%']]],
  ];

  const renderCells = (pp, cm, cols, isCore) => cols.map(([k, lbl]) => {
    const it = pp[k];
    if (!it) return '';
    const ac = cm[k];
    const sCls = ac ? (ac.status === 'hit' ? 'is-hit' : ac.status === 'above' ? 'is-above' : ac.status === 'below' ? 'is-below' : 'is-obs') : '';
    const pref = k === 'fans' ? '+' : '';
    return `<div class="pred-m-cell ${isCore ? 'is-core' : ''}">
      <span>${lbl}</span>
      <b class="num">${pref}${it.p50}</b>
      <small class="num">范围 ${pref}${it.p20}–${it.p80}</small>
      ${ac ? `<em class="num ${sCls}">${ac.status === 'observing' ? '目前' : '实际'} ${pref}${ac.actual}</em>` : ''}
    </div>`;
  }).join('');

  const tablesHtml = platSpec.map(([pk, pname, coreCols, secCols]) => {
    const pp = p[pk] || {};
    const cm = c[pk]?.metrics || {};
    const ageH = c[pk]?.age_hours;
    return `<div class="pred-m-sec">
      <div class="pred-m-sh"><b>${pname}</b><span>${c[pk] ? (c[pk].mature_72h ? `满 72h 实测（${ageH}h）` : `刚发观测（${ageH}h）`) : '待发布'}</span></div>
      <div class="pred-m-grid cols-${coreCols.length}">${renderCells(pp, cm, coreCols, true)}</div>
      ${secCols.length ? `<div class="pred-m-grid cols-${secCols.length} is-sub">${renderCells(pp, cm, secCols, false)}</div>` : ''}
    </div>`;
  }).join('');

  const factors = (p.xhs?.views?.top_factors || []);
  const featObj = fdoc.features || {};
  const featBars = Object.keys(featObj).map(k => {
    const v = Number(featObj[k] || 0);
    return `<div class="pred-fbar"><span>${h(labels[k] || k)}</span><div><i style="width:${Math.round(v * 100)}%"></i></div><b class="num">${Math.round(v * 100)} 分</b></div>`;
  }).join('');

  openModal(`
    <div class="modal-head"><div class="pred-mh-l"><h3>${h(vid)} · 预测详情</h3><span class="cmp-pred-ver">${h(verText)}</span><span class="tag tag-xs ${stCls}">${h(stLbl)}</span></div><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="pred-m-meta">
      <span>标题：<b>${h(fdoc.title || vid)}</b></span>
      <span>时长 <b class="num">${fdoc.physical?.duration_sec || '—'} 秒</b></span>
      <span>正文 <b>${fdoc.has_body ? '有' : '无'}</b></span>
      <span>评估方式 <b>${h(_featSrcLabel(fdoc.source || entry.feature_source))}</b></span>
      <span>锁定 <b class="num">${h(String(entry.locked_at || '').slice(5, 16).replace('T', ' '))}</b></span>
    </div>
    ${factors.length ? `<div class="pred-m-factors">${factors.map(f => `<span class="tag tag-xs ${f.impact >= 0 ? 'green' : 'amber'}">${h(f.label)} ${f.impact >= 0 ? '+' : ''}${(f.impact * 100).toFixed(0)}%</span>`).join('')}</div>` : ''}
    ${tablesHtml}
    ${featBars ? `<div class="pred-m-sec"><div class="pred-m-sh"><b>内容打分（满分 100）</b><span>不看粉丝量</span></div><div class="pred-fbars">${featBars}</div></div>` : ''}
    <div class="modal-foot">
      <button type="button" class="btn" data-action="close-modal">关闭</button>
      <button type="button" class="btn btn-dark" data-pred-run="${h(vid)}">重新预测</button>
    </div>
  `, 'pred-dlg');
}

function showPredModelModal() {
  const predData = state?.prediction || {};
  const mdl = predData.model || {};
  const ms = mdl.metrics_summary || {};
  const loo = ms.loo_cv?.by_platform || {};
  const wf = ms.walk_forward?.by_platform || {};
  const rounds = predData.rounds || [];
  const wrows = mdl.weight_rows || [];
  const [wxG] = _rhoGrade(loo.wx?.spearman_rho, loo.wx?.n);

  const platRows = [
    ['xhs', '小红书'], ['wx', '视频号'], ['dy', '抖音'],
  ].map(([k, name]) => {
    const l = loo[k] || {};
    const [gLbl, gCls] = _rhoGrade(l.spearman_rho, l.n);
    const nVal = l.n ?? 0;
    return `<tr>
      <td><b>${name}</b></td>
      <td class="num">${nVal || '—'} 条</td>
      <td class="num">${l.band_hit_pct != null ? `${l.band_hit_pct}%` : '—'}</td>
      <td class="num">${l.likes_band_hit_pct != null ? `${l.likes_band_hit_pct}%` : '—'}</td>
      <td class="num">${l.fans_band_hit_pct != null ? `${l.fans_band_hit_pct}%` : '—'}</td>
      <td><span class="tag tag-xs ${gCls}">${gLbl}</span></td>
    </tr>`;
  }).join('');

  let lastKeepIdx = -1;
  rounds.forEach((r, i) => { if (r.verdict === 'KEEP') lastKeepIdx = i; });
  const roundRows = rounds.map((r, i) => {
    const isWin = i === lastKeepIdx;
    const badge = isWin
      ? '<span class="tag tag-xs green">当前在用</span>'
      : (r.verdict === 'KEEP' ? '<span class="tag tag-xs blue">曾更优</span>' : '<span class="tag tag-xs">未采用</span>');
    return `<tr>
      <td class="num"><b>${i + 1}</b></td>
      <td>${h(_roundLabel(r))}</td>
      <td class="num">${r.loo_xhs_band != null ? `${r.loo_xhs_band}%` : '—'}</td>
      <td class="num">${r.loo_xhs_mdape != null ? `±${Math.round(r.loo_xhs_mdape)}%` : '—'}</td>
      <td class="num">${Math.max(0, Math.round((1 - Number(r.loo_loss || 0)) * 100))} 分</td>
      <td>${badge}</td>
    </tr>`;
  }).join('');

  const maxW = Math.max(0.01, ...wrows.map(x => Math.abs(x.xhs_views || 0)));
  const wBars = wrows.slice(0, 10).map(r => {
    const pct = Math.round(Math.abs(r.xhs_views || 0) / maxW * 100);
    const dir = r.xhs_views >= 0 ? '加分' : '减分';
    return `<div class="pred-fbar">
      <span>${h(r.label)}</span>
      <div><i class="${r.xhs_views < 0 ? 'is-neg' : ''}" style="width:${pct}%"></i></div>
      <b class="num">${dir} ${Math.round(Math.abs(r.xhs_views || 0) * 100)}</b>
    </div>`;
  }).join('');

  openModal(`
    <div class="modal-head"><div class="pred-mh-l"><h3>预测准不准（${h(mdl.version || '—')}）</h3><span class="tag tag-xs blue">±30% 内算猜中（小粉数 ±1）</span></div><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="pred-kpis">
      <div><span>小红书播放猜中</span><b class="num">${loo.xhs?.band_hit_pct ?? '—'}%</b><small>时间演练 ${wf.xhs?.band_hit_pct ?? '—'}%</small></div>
      <div><span>小红书点赞猜中</span><b class="num">${loo.xhs?.likes_band_hit_pct ?? '—'}%</b><small>平均差 ±${loo.xhs?.likes_mae ?? '—'} 赞</small></div>
      <div><span>小红书涨粉猜中</span><b class="num">${loo.xhs?.fans_band_hit_pct ?? '—'}%</b><small>平均差 ±${loo.xhs?.fans_mae ?? '—'} 粉</small></div>
      <div><span>视频号播放</span><b class="num">${wxG}</b><small>猜中 ${loo.wx?.band_hit_pct ?? '—'}%</small></div>
      <div><span>已拿来验过</span><b class="num">${ms.mature_video_count ?? 0} 期</b><small>对比了 ${ms.rounds_count ?? 0} 套方案</small></div>
    </div>
    <div class="pred-m-sec">
      <div class="pred-m-sh"><b>各平台三大指标盲测准度</b><span>不偷看答案 · ±30% 内算猜中</span></div>
      <div class="pred-tbl-wrap"><table class="pred-tbl">
        <thead><tr><th>平台</th><th>样本</th><th>播放猜中</th><th>点赞猜中</th><th>涨粉猜中</th><th>播放排序</th></tr></thead>
        <tbody>${platRows}</tbody>
      </table></div>
    </div>
    <div class="pred-m-sec">
      <div class="pred-m-sh"><b>筛选过的 ${rounds.length} 套方案</b><span>综合分越高越准</span></div>
      <div class="pred-tbl-wrap"><table class="pred-tbl">
        <thead><tr><th>#</th><th>方案</th><th>±30%猜中</th><th>小红书误差</th><th>综合分</th><th>结果</th></tr></thead>
        <tbody>${roundRows}</tbody>
      </table></div>
    </div>
    ${predData.public_pretrain ? (() => {
      const pc = predData.public_pretrain.counts || {};
      const all5 = predData.public_pretrain.all_111_meta_5fold || {};
      const refGrade = rho => rho >= 0.25 ? '较有参考' : (rho >= 0.12 ? '有点参考' : '参考较弱');
      return `<div class="pred-m-sec">
        <div class="pred-m-sh"><b>从对标库学到了什么</b><span>${pc.total_public ?? 0} 条封面 · ${pc.primary_scope_with_video ?? 0} 条视频 · ${pc.transcripts_ok ?? 0} 条摘要</span></div>
        <div class="pred-m-grid">
          <div class="pred-m-cell"><span>收藏规律</span><b class="num">${refGrade(all5.save_like_ratio?.spearman_rho ?? 0)}</b><small>样本 ${all5.save_like_ratio?.n ?? 0} 条</small></div>
          <div class="pred-m-cell"><span>转发规律</span><b class="num">${refGrade(all5.share_like_ratio?.spearman_rho ?? 0)}</b><small>样本 ${all5.share_like_ratio?.n ?? 0} 条</small></div>
          <div class="pred-m-cell"><span>评论规律</span><b class="num">${refGrade(all5.comment_like_ratio?.spearman_rho ?? 0)}</b><small>样本 ${all5.comment_like_ratio?.n ?? 0} 条</small></div>
          <div class="pred-m-cell"><span>总点赞参考</span><b class="num">偏高估</b><small>缺少低赞对照</small></div>
        </div>
      </div>`;
    })() : ''}
    <div class="pred-m-sec">
      <div class="pred-m-sh"><b>最影响播放的因素</b><span>紫＝加分 · 橙＝减分</span></div>
      <div class="pred-fbars">${wBars}</div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn" data-action="close-modal">关闭</button>
      <button type="button" class="btn" data-action="pred-retrain" ${predRetraining ? 'disabled' : ''}>${predRetraining ? '训练中…' : '重新筛选'}</button>
      <button type="button" class="btn btn-dark" data-action="pred-retrain-refresh" ${predRetraining ? 'disabled' : ''}>重筛并刷新未发</button>
    </div>
  `, 'pred-dlg');
}

function showArticlePredDetailModal(aid) {
  const art = (state?.article_predictions || []).find(a => a.id === aid);
  if (!art) return toast('暂无文章预测记录');
  const p = art.predictions || {};
  const feats = art.features || {};
  const labels = art.feature_labels || {};
  const platSpecs = [];
  if (p.xhs) platSpecs.push(['xhs', '小红书图文', [['views', '阅读/曝光'], ['likes', '点赞数'], ['fans', '涨粉数']]]);
  if (p.dy) platSpecs.push(['dy', '抖音图文', [['plays', '阅读/播放'], ['likes', '点赞数'], ['fans', '涨粉数']]]);
  if (p.gzh) platSpecs.push(['gzh', '微信公众号', [['views', '阅读数'], ['likes', '点赞数'], ['shares', '转发数']]]);
  if (p.x) platSpecs.push(['x', 'Twitter (X)', [['views', '曝光数'], ['likes', '点赞数'], ['replies', '回复数']]]);

  const tablesHtml = platSpecs.map(([pk, pname, cols]) => {
    const pp = p[pk] || {};
    return `<div class="pred-m-sec">
      <div class="pred-m-sh"><b>${pname}</b><span>定时 ${h(_fmtShortSched(art.scheduled_at) || '待定')}</span></div>
      <div class="pred-m-grid">${cols.map(([k, lbl]) => {
        const it = pp[k];
        if (!it) return '';
        const pref = k === 'fans' ? '+' : '';
        return `<div class="pred-m-cell is-core">
          <span>${lbl}</span>
          <b class="num">${pref}${it.p50}</b>
          <small class="num">范围 ${pref}${it.p20}–${it.p80}</small>
        </div>`;
      }).join('')}</div>
    </div>`;
  }).join('');

  const fBars = Object.entries(feats).map(([k, v]) => {
    const pct = Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100);
    return `<div class="pred-fbar">
      <span class="pred-flbl">${h(labels[k] || k)}</span>
      <div class="pred-ftrack"><i style="width:${pct}%"></i></div>
      <span class="pred-fval num">${Number(v).toFixed(2)}</span>
    </div>`;
  }).join('');

  openModal(`
    <div class="modal-head">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <h3>${h(art.channel_label || '图文')} · ${h(art.title)}</h3>
        <span class="tag tag-xs purple">定时 ${h(_fmtShortSched(art.scheduled_at) || '待定')}</span>
        <span class="tag tag-xs">${h(art.model_version || 'article_v1')}</span>
      </div>
      <button type="button" class="x" data-action="close-modal">×</button>
    </div>
    <div class="card-note" style="margin-bottom:10px">${h(art.prior_note || '独立图文预测轨（与视频模型隔离）')} · 正文 ${compact(art.word_count)} 字</div>
    ${tablesHtml}
    <div class="pred-m-sec">
      <div class="pred-m-sh"><b>6 维内容文本评分（0–1，不混入视频特征）</b></div>
      <div class="pred-fbars">${fBars}</div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn" data-action="close-modal">关闭</button>
      <button type="button" class="btn btn-dark" data-art-pred-run="${h(art.id)}">刷新文章预测</button>
    </div>
  `, 'pred-dlg');
}

function renderArticleCompareRow(art) {
  const p = art.predictions || {};
  const busy = predictingVid === art.id;
  const isGzhOnly = art.channel === 'gzh' || (Object.keys(p).length === 1 && Boolean(p.gzh));
  const isXOnly = art.channel === 'x' || (Object.keys(p).length === 1 && Boolean(p.x));
  const schedTxt = art.scheduled_at ? `定时 ${_fmtShortSched(art.scheduled_at)}` : '已定时';
  const platBadge = (art.scheduled_platforms || []).map(k => ({ xhs: '红', dy: '抖', gzh: '公', x: 'X' }[k] || k)).join('/');
  const rows = [];
  if (p.xhs) rows.push({ name: '小红书', cls: 'is-xhs', col1: p.xhs.views, col2: p.xhs.likes, col3: p.xhs.fans, col3Pref: '+' });
  if (p.dy) rows.push({ name: '抖音', cls: 'is-dy', col1: p.dy.plays, col2: p.dy.likes, col3: p.dy.fans, col3Pref: '+' });
  if (p.gzh) rows.push({ name: '公众号', cls: 'is-gzh', col1: p.gzh.views, col2: p.gzh.likes, col3: p.gzh.shares, col3Pref: '' });
  if (p.x) rows.push({ name: 'Twitter', cls: 'is-dy', col1: p.x.views, col2: p.x.likes, col3: p.x.replies, col3Pref: '' });

  const bmLeft = `<div class="cmp-card cmp-bm-card is-empty"><div>
    <div style="font-weight:var(--fw-bold);color:var(--ink-2)">图文独立轨道</div>
    <div class="card-note" style="margin-top:4px">${h(art.prior_note || '与视频模型隔离 · 独立先验')}</div>
  </div></div>`;

  const myCard = `<article class="cmp-card cmp-my-card">
    ${renderCoverBox(art.cover_url, 'cmp-thumb', art.title)}
    <div class="cmp-card-body">
      <div class="cmp-card-top">
        <span class="tag tag-xs purple">${h(art.channel_label || '图文')} · 定时待发</span>
        <span class="tag tag-xs">${compact(art.word_count)} 字</span>
      </div>
      <div class="cmp-title" title="${h(art.title)}">${h(art.title)}</div>
      <div class="cmp-meta"><span>${h(schedTxt)}${platBadge ? ` (${h(platBadge)})` : ''}</span></div>
      <div class="cmp-acts">
        <button type="button" class="btn btn-sm" data-jump-article="${h(art.filename)}">文字审批 ›</button>
      </div>
    </div>
  </article>`;

  const predCard = `<aside class="cmp-pred-card">
    <div class="cmp-pred-head">
      <div class="cmp-pred-hl">
        <span class="cmp-pred-title">图文预测</span>
        <span class="cmp-pred-ver">${h(art.model_version || 'article_v1')}</span>
      </div>
      <span class="tag tag-xs purple">${h(schedTxt)}</span>
    </div>
    <div class="cmp-pred-grid">
      <div class="cpg-head"><span>平台</span><span></span><span>${isGzhOnly ? '阅读数' : (isXOnly ? '曝光数' : '阅读/播')}</span><span>点赞数</span><span>${isGzhOnly ? '转发数' : (isXOnly ? '回复数' : '涨粉数')}</span></div>
      ${rows.map(r => `<div class="cpg-block ${r.cls}">
        <div class="cpg-plat-col"><span class="cpg-plat"><i></i>${r.name}</span></div>
        <div class="cpg-lines">
          <div class="cpg-line is-pred">
            <em class="cpg-k is-pred">预</em>
            <span class="cpg-pre num">${r.col1 ? compact(r.col1.p50) : '—'}</span>
            <span class="cpg-pre num">${r.col2 ? compact(r.col2.p50) : '—'}</span>
            <span class="cpg-pre num">${r.col3 ? `${r.col3Pref}${compact(r.col3.p50)}` : '—'}</span>
          </div>
          <div class="cpg-line is-sub">
            <em class="cpg-k is-rng">围</em>
            <span class="cpg-rng num">${r.col1 ? `${compact(r.col1.p20)}–${compact(r.col1.p80)}` : '—'}</span>
            <span class="cpg-rng num">${r.col2 ? `${compact(r.col2.p20)}–${compact(r.col2.p80)}` : '—'}</span>
            <span class="cpg-rng num">${r.col3 ? `${r.col3Pref}${compact(r.col3.p20)}–${compact(r.col3.p80)}` : '—'}</span>
          </div>
        </div>
      </div>`).join('')}
    </div>
    <div class="cmp-pred-foot">
      <div class="cpg-legend"><span class="is-rng">围＝冷启动参考范围</span></div>
      <div class="cmp-pred-btns">
        <button type="button" class="btn btn-sm" data-art-pred-detail="${h(art.id)}">详情</button>
        <button type="button" class="btn btn-sm" data-art-pred-run="${h(art.id)}" ${busy ? 'disabled' : ''}>${busy ? '重算中…' : '刷新预测'}</button>
      </div>
    </div>
  </aside>`;

  return `<section class="cmp-flow-row" id="cmpRowArt_${h(art.filename)}">
    <div class="cmp-bm-stack">${bmLeft}</div>
    <div class="cmp-conn-col" aria-hidden="true"></div>
    <div class="cmp-my-col">${myCard}</div>
    <div class="cmp-pred-conn" aria-hidden="true"></div>
    <div class="cmp-pred-col">${predCard}</div>
    <svg class="cmp-svg-arrows" aria-hidden="true"></svg>
  </section>`;
}

function renderEpisodeCompare(subNav, ctxs) {
  const epNum = ep => Number(ep?.num) || Number(String(ep?.video_id || ep?.folder_name || '').match(/\d+/)?.[0]) || 0;
  const schedArts = (state?.article_predictions || []).filter(a => a && a.predictions);
  const eps = [...allEpisodes()].filter(ep => _isCompareEpisode(ep));
  const schedEps = eps.filter(ep => ep.stage !== 'published');
  const pubEps = eps.filter(ep => ep.stage === 'published')
    .sort((a, b) => epNum(b) - epNum(a) || String(b.date || '').localeCompare(String(a.date || '')));

  const upcomingItems = [
    ...schedEps.map(ep => ({ kind: 'video', schedKey: String(ep.scheduled_publish_at || '9999').replace('T', ' ').slice(0, 16), ep })),
    ...schedArts.map(art => ({ kind: 'article', schedKey: String(art.scheduled_at || '9999').replace('T', ' ').slice(0, 16), art })),
  ].sort((a, b) => a.schedKey.localeCompare(b.schedKey));

  if (!upcomingItems.length && !pubEps.length) {
    return subNav + `<div class="card" style="text-align:center;padding:46px 20px;color:var(--muted)">暂无已发布或已定时作品可对照</div>`;
  }
  const dashMap = new Map((state.dashboard?.videos || []).map(v => [v.id, v]));
  const stageBadge = ep => ep.stage === 'published'
    ? ['已发布', 'green']
    : (ep.scheduled_publish_at ? ['定时待发', 'purple'] : (ep.stage === 'ready' ? ['待发布', 'blue'] : ['生产中', 'amber']));

  const profileMapsMemo = buildTokenizedProfileMaps();
  const renderVideoRow = ep => {
    const epKey = `${ep.stage}:${ep.folder_name}`;
    const [stLbl, stCls] = stageBadge(ep);
    const { items: benchList, regBench } = buildEpisodeCompareBenchmarks(ep, ctxs);
    const myCover = ep.cover_urls?.['3x4'] || ep.cover_url || '';
    const myTitle = ep.publish_title || ep.short_title || ep.folder_name;
    const vidStat = dashMap.get(ep.video_id) || null;

    const bmCardsHtml = benchList.length
      ? benchList.map((b, i) => {
          const canPlay = Boolean((b.play_urls || []).length);
          return `<article class="cmp-card cmp-bm-card">
            ${renderCoverBox(b.cover_url, 'cmp-thumb', b.title)}
            <div class="cmp-card-body">
              <div class="cmp-card-top">
                ${renderRefCodePill(b.ref_code)}
                <span class="tag tag-xs blue">${benchList.length > 1 ? `对标 ${i + 1}` : '对标'}</span>
                ${renderAuthorLink(b.author, resolveSafeAuthorUrl(b, profileMapsMemo), 'cmp-author', { rawUrl: b.author_url })}
              </div>
              <div class="cmp-title" title="${h(b.title)}">${h(b.title)}</div>
              ${b.metrics ? `<div class="cmp-meta">
                <span>赞 ${compact(b.metrics.likes)}</span>
                <span>藏 ${compact(b.metrics.saves)}</span>
                <span>评 ${compact(b.metrics.comments)}</span>
                <span>享 ${compact(b.share_count ?? b.metrics.shares)}</span>
              </div>` : `<div class="cmp-meta"><span>本地原片 · 未收录</span></div>`}
              <div class="cmp-acts">
                ${b.duration_text ? `<span class="cmp-dur-pill" title="视频时长">${h(b.duration_text)}</span>` : ''}
                ${canPlay ? `<button type="button" class="btn btn-sm is-play" data-cmp-play-bm="${h(epKey)}" data-cmp-bm-idx="${i}">▶ 播视频</button>` : ''}
                ${b.material_id ? `<button type="button" class="btn btn-sm copy-ico-btn" data-copy-material="${h(b.material_id)}" title="复制对标编号与标题发给 AI" aria-label="复制对标编号">${ICO_COPY}<span>复制</span></button>` : ''}
                ${isHttpUrl(b.source_url) ? `<a class="btn btn-sm" href="${h(isHttpUrl(b.source_url))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
              </div>
            </div>
          </article>`;
        }).join('')
      : `<div class="cmp-card cmp-bm-card is-empty"><div><div style="font-weight:var(--fw-bold);color:var(--ink-2)">暂无对标</div>${regBench ? `<div class="card-note" style="margin-top:4px">${h(regBench)}</div>` : ''}</div></div>`;

    const vidHasData = Boolean(vidStat && (vidStat.xhs || vidStat.dy || vidStat.wx || vidStat.bili));
    const schedSummary = ep.stage !== 'published' ? _fmtEpScheduleSummary(ep) : '';
    const myStatsHtml = vidHasData
      ? `<div class="cmp-meta"><span>红 ${compact(vidStat.xhs?.views)} · 抖 ${vidStat.dy ? compact(vidStat.dy.plays) : '—'} · 视 ${vidStat.wx ? compact(vidStat.wx.plays) : '—'}${vidStat.bili ? ` · B ${compact(vidStat.bili.plays)}` : ''}</span></div>`
      : (schedSummary
          ? `<div class="cmp-meta"><span>${h(schedSummary)}</span></div>`
          : (ep.stage === 'published'
              ? `<div class="cmp-meta"><span>${h(ep.publish_date || ep.date_str || '近期')} · 待采集</span></div>`
              : (ep.publish_date || ep.date_str ? `<div class="cmp-meta"><span>日期 ${h(ep.publish_date || ep.date_str)}</span></div>` : '')));

    const canDelete = Boolean(ep.can_delete ?? (ep.stage === 'producing' && !ep.scheduled_publish_at && !ep.prefill_at && !ep.assets?.video && !ep.assets?.cover && !ep.assets?.has_footage && !ep.assets?.has_plan && !ep.assets?.has_bench));
    const myCardHtml = `<article class="cmp-card cmp-my-card">
      ${renderCoverBox(myCover, 'cmp-thumb', myTitle)}
      <div class="cmp-card-body">
        <div class="cmp-card-top">
          <span class="tag tag-xs ${stCls}">${h(ep.video_id)} · ${stLbl}</span>
          <span class="tag tag-xs ${benchList.length ? 'blue' : ''}">${benchList.length ? `${benchList.length} 对标` : '无对标'}</span>
        </div>
        <div class="cmp-title" title="${h(myTitle)}">${h(myTitle)}</div>
        ${myStatsHtml}
        <div class="cmp-acts">
          ${ep.video_url ? (() => { const myDur = getCachedEpDurText(ep.video_url); return `<span class="cmp-dur-pill" data-ep-dur="${h(ep.video_url)}" title="成片时长" style="${myDur ? '' : 'display:none'}">${h(myDur)}</span><button type="button" class="btn btn-sm is-play" data-cmp-play-my="${h(epKey)}">▶ 播成片</button>`; })() : ''}
          <button type="button" class="btn btn-sm" data-cmp-link-bm="${h(ep.video_id)}">+ 关联</button>
          ${ep.stage === 'published'
            ? `<button type="button" class="btn btn-sm" data-jump-lab="${h(ep.video_id)}">数据 ›</button>`
            : `<button type="button" class="btn btn-sm" data-jump-studio="${h(epKey)}">审批 ›</button>`}
          ${canDelete ? `<button type="button" class="btn btn-sm del-btn" data-delete-empty-ep="${h(ep.folder_name)}" data-stage="${h(ep.stage)}" data-vid="${h(ep.video_id)}">删除</button>` : ''}
        </div>
      </div>
    </article>`;

    const predCardHtml = renderComparePredictionCard(ep);

    return `<section class="cmp-flow-row" id="cmpRow_${h(ep.video_id)}">
      <div class="cmp-bm-stack">${bmCardsHtml}</div>
      <div class="cmp-conn-col" aria-hidden="true"></div>
      <div class="cmp-my-col">${myCardHtml}</div>
      <div class="cmp-pred-conn" aria-hidden="true"></div>
      <div class="cmp-pred-col">${predCardHtml}</div>
      <svg class="cmp-svg-arrows" aria-hidden="true"></svg>
    </section>`;
  };

  const rowsHtml = [
    ...upcomingItems.map(it => it.kind === 'article' ? renderArticleCompareRow(it.art) : renderVideoRow(it.ep)),
    ...pubEps.map(ep => renderVideoRow(ep)),
  ].join('');

  return subNav + `<div class="cmp-board">${rowsHtml}</div>`;
}

/* ================= VIEW 3: 选题策划（二级切换：选题库 / 已使用 / 关联预测） ================= */
function _buildUnifiedUsedCtxs(ctxs) {
  const base = ctxs.filter(x => Boolean(x.matchedEp));
  const coveredVids = new Set(base.map(x => x.matchedEp?.video_id).filter(Boolean));
  const direct = [];
  for (const ep of allEpisodes()) {
    if (!ep?.video_id || coveredVids.has(ep.video_id)) continue;
    const t = {
      id: `direct:${ep.video_id}`,
      title: ep.publish_title || ep.short_title || ep.folder_name,
      keywords: [],
      references: [],
      origin: 'direct_episode',
      topic_category: ep.template || '',
      account_scope: scopePrimary(),
      created_at: ep.publish_date || ep.date || '',
    };
    direct.push({
      topic: t,
      m0: null,
      refMats: [],
      matchedEp: ep,
      matchedBm: null,
      isPublished: ep.stage === 'published',
      isDirectEp: true,
    });
  }
  return [...base, ...direct];
}

function renderTopics() {
  const bms = (state.benchmarks || []).filter(b => b.has_video !== false && b.video_url);
  const ctxs = buildTopicContexts();
  const allUnusedCtxs = ctxs.filter(x => _topicHasUnusedKw(x));
  const libraryCtxs = allUnusedCtxs.filter(x => !_isManualKwTopic(x));
  const usedCtxs = _buildUnifiedUsedCtxs(ctxs);
  const kwCount = (() => {
    const s = new Set();
    for (const x of allUnusedCtxs) {
      const pairs = _topicUnusedKwPairs(x.topic, Boolean(x.matchedEp));
      if (!pairs.length) {
        if (!x.matchedEp) s.add('__none__');
      } else {
        for (const p of pairs) s.add(p.nk || '__none__');
      }
    }
    return s.size;
  })();
  const allEps = allEpisodes();

  const pubEpsCnt = allEps.filter(ep => _isCompareEpisode(ep)).length + (state?.article_predictions || []).filter(a => a && a.predictions).length;
  const prepEps = (state?.pipeline?.producing || []).filter(ep => !ep.scheduled_publish_at);
  const subNav = `<div class="bench-head">
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <div class="sub-tabs">
        <button class="${topicSub === 'library' ? 'active' : ''}" data-tsub="library">选题库（${kwCount}）</button>
        <button class="${topicSub === 'cocreate' ? 'active' : ''}" data-tsub="cocreate">筹备台（${prepEps.length}）</button>
        <button class="${topicSub === 'compare' ? 'active' : ''}" data-tsub="compare">关联预测（${pubEpsCnt}）</button>
        <button class="${topicSub === 'used' ? 'active' : ''}" data-tsub="used">已使用（${usedCtxs.length}）</button>
      </div>
      ${topicSub === 'library' ? `<button type="button" class="btn btn-dark btn-sm" data-action="open-create-topic-kw">+ 新建选题</button>` : ''}
      ${(topicSub === 'cocreate' || topicSub === 'compare') ? `<button class="btn btn-dark btn-sm" data-action="open-new-ep">+ 新建视频任务</button>` : ''}
    </div>
    ${topicSub === 'compare' ? (() => {
      const pm = state?.prediction?.model || {};
      const looX = pm.metrics_summary?.loo_cv?.by_platform?.xhs || {};
      const pillTxt = pm.version ? `预测准度 · ${pm.version}${looX.band_hit_pct != null ? `（±30% 猜中 ${looX.band_hit_pct}%）` : ''}` : '预测准度';
      return `<button class="btn btn-sm pred-model-btn" data-action="open-pred-model">${h(pillTxt)}</button>`;
    })() : ''}
  </div>`;

  if (topicSub === 'cocreate') {
    return renderPrepDesk(subNav, prepEps, ctxs);
  }

  if (topicSub === 'compare') {
    return renderEpisodeCompare(subNav, ctxs);
  }

  if (topicSub === 'library' || topicSub === 'used') {
    const isPoolKw = topicSub === 'library' && topicPoolMode === 'keywords';
    const isPoolMat = topicSub === 'library' && topicPoolMode === 'library';
    const usedFilteredCtxs = topicSub === 'used'
      ? usedCtxs.filter(x => usedOriginFilter === 'all' ? true : (usedOriginFilter === 'self' ? !x.m0?.id : Boolean(x.m0?.id)))
      : usedCtxs;
    const targetCtxs = topicSub === 'used' ? usedFilteredCtxs : (isPoolKw ? allUnusedCtxs : libraryCtxs);
    const usedBmCnt = topicSub === 'used' ? usedCtxs.filter(x => Boolean(x.m0?.id)).length : 0;
    const usedSelfCnt = topicSub === 'used' ? usedCtxs.filter(x => !x.m0?.id).length : 0;
    const libraryMats = targetCtxs.map(x => x.m0 || { account_scope: x.topic.account_scope || scopePrimary(), account_scopes: x.topic.account_scopes });
    const showLibControls = topicSub === 'library';
    const topicCatTabsHtml = (() => {
      const counts = new Map();
      targetCtxs.forEach(x => {
        const c = String(x.topic?.topic_category || '').trim();
        if (c) counts.set(c, (counts.get(c) || 0) + 1);
      });
      if (!counts.size) {
        const validScopes = new Set(['all', ...activeScopes()]);
        if (!validScopes.has(topicLibScope)) topicLibScope = 'all';
        return renderScopeTabs(libraryMats, topicLibScope, 'data-tlscope');
      }
      if (topicLibScope !== 'all' && !counts.has(topicLibScope)) {
        topicLibScope = 'all';
      }
      const order = ['待拍', '文字选题', '直播切片', 'AI教程', '真人口播', '商业案例', '思考判断'];
      const cats = [...counts.keys()].sort((a, b) => {
        const ia = order.indexOf(a), ib = order.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (counts.get(b) - counts.get(a));
      });
      return `<div class="view-toggle scope-tabs-pill" role="tablist" aria-label="选题分类">
        <button type="button" class="${topicLibScope === 'all' ? 'active' : ''}" data-tlscope="all">全部<span class="num">${targetCtxs.length}</span></button>
        ${cats.map(c => `<button type="button" class="${topicLibScope === c ? 'active' : ''}" data-tlscope="${h(c)}">${h(c)}<span class="num">${counts.get(c)}</span></button>`).join('')}
      </div>`;
    })();
    const toolbar = `<div class="radar-bar">
      <div class="radar-controls">
        ${topicSub === 'library' ? `<div class="view-toggle">
          <button type="button" class="${isPoolKw ? 'active' : ''}" data-pool-mode="keywords">按选题（${kwCount}）</button>
          <button type="button" class="${isPoolMat ? 'active' : ''}" data-pool-mode="library">按素材（${libraryCtxs.length}）</button>
        </div>` : ''}
        ${renderSearchPill('topicLibSearch', '搜编号、标题、作者或关键词', topicLibQuery)}
        ${topicCatTabsHtml}
        ${isPoolMat ? `<select id="topicLibSortSel" class="sel-pill">
          <option value="smart_multi" ${topicLibSort === 'smart_multi' ? 'selected' : ''}>综合排序</option>
          <option value="created_desc" ${topicLibSort === 'created_desc' ? 'selected' : ''}>按加入时间</option>
          <option value="published_desc" ${topicLibSort === 'published_desc' ? 'selected' : ''}>按发布时间</option>
          <option value="likes_desc" ${topicLibSort === 'likes_desc' ? 'selected' : ''}>按点赞数</option>
        </select>` : ''}
        ${isPoolKw ? `<select id="kwSortSel" class="sel-pill" title="默认综合排序：前3字相近聚在一起 → 累计素材数降序 → 最新加入时间降序 → 首字母 A–Z">
          <option value="smart_multi" ${kwSort === 'smart_multi' ? 'selected' : ''}>综合排序</option>
          <option value="count_desc" ${kwSort === 'count_desc' ? 'selected' : ''}>按素材数量</option>
          <option value="created_desc" ${kwSort === 'created_desc' ? 'selected' : ''}>按加入时间</option>
          <option value="kw_az" ${kwSort === 'kw_az' ? 'selected' : ''}>按首字母 A–Z</option>
        </select>` : ''}
        ${topicSub === 'used' ? `<div class="view-toggle">
          <button type="button" class="${usedOriginFilter === 'all' ? 'active' : ''}" data-used-origin="all">全部（${usedCtxs.length}）</button>
          <button type="button" class="${usedOriginFilter === 'benchmark' ? 'active' : ''}" data-used-origin="benchmark">有对标（${usedBmCnt}）</button>
          <button type="button" class="${usedOriginFilter === 'self' ? 'active' : ''}" data-used-origin="self">自创（${usedSelfCnt}）</button>
        </div>` : ''}
      </div>
    </div>`;
    return subNav + toolbar + `<div id="topicLibResults">${renderTopicLibBody(targetCtxs, topicSub === 'used' ? 'used' : (isPoolKw ? 'keywords' : 'library'))}</div>`;
  }

  return renderEpisodeCompare(subNav, ctxs);
}

/* ================= 筹备台（已立项期次 · 单屏分板块策划 & 可编辑口播稿） ================= */
let prepEpKey = savedUI.prepEpKey || '';
let prepPlanRawOn = false;
const prepDocsCache = new Map();
const prepDocsDirty = new Map();
let prepLoadingKey = '';

function _prepInlineMd(s) {
  return h(String(s || ''))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<span class="prep-code">$1</span>');
}

function renderCleanMdBody(raw) {
  const lines = String(raw || '').split('\n');
  const out = [];
  let inList = false;
  let inCode = false;
  let codeBuf = [];
  let tableBuf = [];

  const flushList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const flushTable = () => {
    if (!tableBuf.length) return;
    const rows = tableBuf.filter(r => !/^\|[\s:|-]+\|$/.test(r.trim()));
    if (rows.length) {
      const cells = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(1).map(cells);
      out.push(`<div class="prep-tbl-wrap"><table class="prep-tbl"><thead><tr>${head.map(c => `<th>${_prepInlineMd(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${_prepInlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    }
    tableBuf = [];
  };

  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('```')) {
      if (inCode) {
        out.push(`<pre class="prep-pre">${h(codeBuf.join('\n'))}</pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        flushList();
        flushTable();
        inCode = true;
      }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    if (t.startsWith('|') && t.endsWith('|')) {
      flushList();
      tableBuf.push(t);
      continue;
    }
    flushTable();
    if (!t || t === '---') { flushList(); continue; }
    if (/^[-*]\s+/.test(t) || /^\d+\.\s+/.test(t)) {
      if (!inList) { out.push('<ul class="prep-ul">'); inList = true; }
      const item = t.replace(/^([-*]|\d+\.)\s+/, '');
      out.push(`<li>${_prepInlineMd(item)}</li>`);
      continue;
    }
    flushList();
    if (t.startsWith('>')) {
      out.push(`<p class="prep-quote">${_prepInlineMd(t.replace(/^>\s*/, ''))}</p>`);
      continue;
    }
    if (t.startsWith('### ')) {
      out.push(`<div class="prep-subh">${_prepInlineMd(t.slice(4))}</div>`);
      continue;
    }
    out.push(`<p class="prep-p">${_prepInlineMd(t)}</p>`);
  }
  flushList();
  flushTable();
  if (inCode && codeBuf.length) out.push(`<pre class="prep-pre">${h(codeBuf.join('\n'))}</pre>`);
  return out.join('');
}

function parseMdSections(md) {
  const lines = String(md || '').split('\n');
  const intro = [];
  const sections = [];
  let cur = null;
  for (const line of lines) {
    if (line.startsWith('# ') && !cur && !intro.length) continue;
    if (line.startsWith('## ')) {
      if (cur) sections.push(cur);
      cur = { title: line.slice(3).trim(), lines: [] };
      continue;
    }
    if (cur) cur.lines.push(line);
    else intro.push(line);
  }
  if (cur) sections.push(cur);
  return {
    intro: intro.join('\n').trim(),
    sections: sections.map(s => ({ title: s.title, body: s.lines.join('\n').trim() })),
  };
}

function splitScriptDoc(md) {
  const parsed = parseMdSections(md);
  const mainIdx = parsed.sections.findIndex(s => s.title.includes('本期口播稿'));
  if (mainIdx === -1) {
    return {
      mainTitle: '本期口播稿',
      mainText: String(md || '').trim(),
      extras: [],
      hasStructured: false,
      mainMode: 'raw',
    };
  }
  const sec = parsed.sections[mainIdx];
  const fence = sec.body.match(/```(?:text|markdown|md)?\n([\s\S]*?)```/);
  let mainText = '';
  let mainMode = 'section';
  let subAfter = '';
  if (fence) {
    mainText = fence[1].trim();
    mainMode = 'fence';
    subAfter = sec.body.slice(fence.index + fence[0].length).trim();
  } else {
    mainText = sec.body.trim();
  }
  const extras = [];
  if (subAfter) extras.push({ title: '备选与补充', body: subAfter });
  parsed.sections.forEach((s, i) => {
    if (i !== mainIdx) extras.push(s);
  });
  return {
    mainTitle: sec.title,
    mainText,
    extras,
    hasStructured: true,
    mainMode,
  };
}

function mergeScriptDoc(origMd, newMainText) {
  const txt = String(origMd || '');
  const m = txt.match(/(##\s*本期口播稿[^\n]*\n[\s\S]*?```(?:text|markdown|md)?\n)([\s\S]*?)(```)/);
  if (m) {
    return txt.slice(0, m.index + m[1].length) + String(newMainText || '').trim() + '\n' + txt.slice(m.index + m[1].length + m[2].length);
  }
  const s = txt.match(/(##\s*本期口播稿[^\n]*\n)([\s\S]*?)(\n##\s|$)/);
  if (s) {
    return txt.slice(0, s.index + s[1].length) + '\n```text\n' + String(newMainText || '').trim() + '\n```\n' + txt.slice(s.index + s[1].length + s[2].length);
  }
  return String(newMainText || '');
}

async function ensurePrepDocs(ep) {
  if (!ep) return;
  const k = `${ep.stage}:${ep.folder_name}`;
  if (prepDocsCache.has(k) || prepLoadingKey === k) return;
  prepLoadingKey = k;
  try {
    const res = await fetch(`/api/pipeline/docs?stage=${encodeURIComponent(ep.stage)}&folder_name=${encodeURIComponent(ep.folder_name)}`);
    if (!res.ok) throw new Error('读取失败');
    const data = await res.json();
    prepDocsCache.set(k, {
      '策划方案.md': data?.docs?.['策划方案.md'] || '',
      '口播稿.md': data?.docs?.['口播稿.md'] || '',
    });
  } catch (err) {
    toast(`读取期夹文档失败：${err?.message || String(err)}`, 3600, 'error');
  } finally {
    if (prepLoadingKey === k) prepLoadingKey = '';
    if (tab === 'topics' && topicSub === 'cocreate') render();
  }
}

function renderPrepDesk(subNav, prepEps, ctxs = []) {
  if (!prepEps.length) {
    return `${subNav}<div class="card" style="text-align:center;padding:48px 20px;color:var(--muted)">暂无「生产中」的视频期次</div>`;
  }
  const cur = prepEps.find(x => `${x.stage}:${x.folder_name}` === prepEpKey) || prepEps[0];
  const curKey = `${cur.stage}:${cur.folder_name}`;
  if (prepEpKey !== curKey) {
    prepEpKey = curKey;
    saveUIState();
  }
  const cached = prepDocsCache.get(curKey);
  if (!cached && prepLoadingKey !== curKey) {
    setTimeout(() => ensurePrepDocs(cur), 0);
  }
  const planMd = cached ? (cached['策划方案.md'] || '') : '';
  const scriptMd = cached ? (cached['口播稿.md'] || '') : '';
  const dirtySet = prepDocsDirty.get(curKey) || new Set();
  const isPlanDirty = dirtySet.has('策划方案.md');
  const isScriptDirty = dirtySet.has('口播稿.md');

  const planParsed = parseMdSections(planMd);
  const scriptSplit = splitScriptDoc(scriptMd);
  const { items: benchList } = buildEpisodeCompareBenchmarks(cur, ctxs);
  const profileMapsMemo = buildTokenizedProfileMaps();
  const bmStripHtml = `<div class="card prep-bm-strip">
    <div class="prep-bm-head">
      <div class="prep-bm-head-left">
        <span class="prep-bm-lbl">关联对标</span>
        <span class="tag ${benchList.length ? 'blue' : ''}">${benchList.length ? `${benchList.length} 条` : '暂无'}</span>
      </div>
      <button type="button" class="btn btn-sm" data-cmp-link-bm="${h(cur.video_id)}">+ 关联</button>
    </div>
    ${benchList.length ? `<div class="prep-bm-list">
      ${benchList.map((b, i) => {
        const canPlay = Boolean((b.play_urls || []).length);
        return `<div class="prep-bm-item">
          ${renderCoverBox(b.cover_url, 'prep-bm-thumb', b.title)}
          <div class="prep-bm-info">
            <div class="prep-bm-top">
              ${renderRefCodePill(b.ref_code)}
              ${renderAuthorLink(b.author, resolveSafeAuthorUrl(b, profileMapsMemo), 'cmp-author', { rawUrl: b.author_url })}
              ${b.metrics ? `<span class="prep-bm-stat">赞 ${compact(b.metrics.likes)} · 藏 ${compact(b.metrics.saves)}</span>` : ''}
            </div>
            <div class="prep-bm-title" title="${h(b.title)}">${h(b.title)}</div>
          </div>
          <div class="prep-bm-acts">
            ${canPlay ? `<button type="button" class="btn btn-sm is-play" data-cmp-play-bm="${h(curKey)}" data-cmp-bm-idx="${i}">▶ 播视频</button>` : ''}
            ${b.material_id ? `<button type="button" class="btn btn-sm copy-ico-btn" data-copy-material="${h(b.material_id)}" title="复制对标编号">${ICO_COPY}<span>复制</span></button>` : ''}
            ${b.source_url ? `<a class="btn btn-sm" href="${h(b.source_url)}" target="_blank" rel="noopener">原帖 ↗</a>` : ''}
          </div>
        </div>`;
      }).join('')}
    </div>` : ''}
  </div>`;

  const listHtml = prepEps.map(ep => {
    const k = `${ep.stage}:${ep.folder_name}`;
    const active = k === curKey;
    const tone = ep.stage === 'ready' ? 'green' : (ep.assets?.video ? 'blue' : 'amber');
    return `<button type="button" class="prep-ep-card${active ? ' active' : ''}" data-prep-ep="${h(k)}">
      <div class="prep-ep-top">
        <b>${h(ep.video_id)}</b>
        <span class="tag ${tone}">${h(ep.step_label || (ep.stage === 'ready' ? '待发布' : '生产中'))}</span>
      </div>
      <div class="prep-ep-title">${h(ep.publish_title || ep.short_title || ep.folder_name)}</div>
    </button>`;
  }).join('');

  const planBodyHtml = !cached
    ? '<div class="prep-empty">读取中…</div>'
    : prepPlanRawOn
      ? `<textarea class="prep-doc-ta is-fill" data-prep-ta="策划方案.md">${h(planMd)}</textarea>`
      : `<div class="prep-sections">
          ${planParsed.intro ? `<div class="prep-sec is-intro">${renderCleanMdBody(planParsed.intro)}</div>` : ''}
          ${planParsed.sections.length
            ? planParsed.sections.map(s => `<div class="prep-sec"><div class="prep-sec-title">${h(s.title)}</div><div class="prep-sec-body">${renderCleanMdBody(s.body)}</div></div>`).join('')
            : (planParsed.intro ? '' : '<div class="prep-empty">暂无策划方案</div>')}
        </div>`;

  const scriptExtrasHtml = scriptSplit.extras.map((ex, i) => `
    <div class="prep-sec">
      <div class="prep-sec-head">
        <span class="prep-sec-title">${h(ex.title)}</span>
        <button type="button" class="btn btn-sm" data-prep-copy-extra="${i}">复制</button>
      </div>
      <div class="prep-sec-body">${renderCleanMdBody(ex.body)}</div>
    </div>`).join('');

  return `<div class="prep-screen">
  ${subNav}
  <div class="prep-layout">
    <aside class="card prep-list-col">
      <div class="prep-col-head">
        <h3>生产中（${prepEps.length}）</h3>
      </div>
      <div class="prep-ep-list">${listHtml}</div>
    </aside>

    <section class="prep-docs-col">
      <div class="card prep-topbar">
        <div class="prep-topbar-left">
          <span class="tag ${cur.stage === 'ready' ? 'green' : 'blue'}">${h(cur.video_id)}</span>
          <b class="prep-topbar-title">${h(cur.publish_title || cur.short_title || cur.folder_name)}</b>
        </div>
        <div class="prep-topbar-acts">
          <button type="button" class="btn btn-sm" data-prep-copy="agy">复制给 AGY</button>
          <button type="button" class="btn btn-sm" data-prep-copy="script" ${!scriptSplit.mainText ? 'disabled' : ''}>复制口播稿</button>
          <button type="button" class="btn btn-sm" data-prep-finder="${h(curKey)}">📂 Finder</button>
          ${cur.can_delete ? `<button type="button" class="btn btn-sm del-btn" data-delete-empty-ep="${h(cur.folder_name)}" data-stage="${h(cur.stage)}" data-vid="${h(cur.video_id)}">删除</button>` : ''}
          <button type="button" class="btn btn-dark btn-sm" data-jump-studio="${h(curKey)}">→ 去审批</button>
        </div>
      </div>

      ${bmStripHtml}

      <div class="prep-split">
        <div class="card prep-doc-card is-core">
          <div class="prep-doc-head">
            <h3>口播稿</h3>
            <button type="button" class="btn btn-sm ${isScriptDirty ? 'btn-accent' : ''}" data-prep-save="口播稿.md" ${(!cached || !isScriptDirty) ? 'disabled' : ''}>${isScriptDirty ? '保存同步到本地' : '已同步本地'}</button>
          </div>
          <div class="prep-doc-body">
            <div class="prep-script-edit-box">
              <div class="prep-sec-head">
                <span class="prep-sec-title">本期口播稿</span>
                <button type="button" class="btn btn-sm" data-prep-copy="script" ${!scriptSplit.mainText ? 'disabled' : ''}>复制</button>
              </div>
              <textarea class="prep-script-ta" data-prep-script="1" placeholder="${cached ? '输入本期口播稿…' : '读取中…'}" ${!cached ? 'disabled' : ''}>${h(scriptSplit.mainText)}</textarea>
            </div>
            ${scriptExtrasHtml ? `<div class="prep-sections" style="margin-top:10px">${scriptExtrasHtml}</div>` : ''}
          </div>
        </div>

        <div class="card prep-doc-card">
          <div class="prep-doc-head">
            <h3>策划方案</h3>
            <div style="display:flex;gap:6px;align-items:center">
              <button type="button" class="btn btn-sm" data-prep-toggle-raw="1">${prepPlanRawOn ? '分板块查看' : '编辑原文'}</button>
              ${prepPlanRawOn ? `<button type="button" class="btn btn-sm ${isPlanDirty ? 'btn-accent' : ''}" data-prep-save="策划方案.md" ${(!cached || !isPlanDirty) ? 'disabled' : ''}>${isPlanDirty ? '保存同步' : '已保存'}</button>` : ''}
            </div>
          </div>
          <div class="prep-doc-body">${planBodyHtml}</div>
        </div>
      </div>
    </section>
  </div>
  </div>`;
}

/* ================= 共创工坊（B轨·共鸣原创轨） ================= */
const CC_STATUS_META = {
  draft:     { label: '待提问', tone: '' },
  questions: { label: '问答中', tone: 'blue' },
  angles:    { label: '已出观点', tone: 'purple' },
  outlined:  { label: '大纲已成', tone: 'amber' },
  scripted:  { label: '已成稿', tone: 'green' },
  created:   { label: '已立项', tone: 'green' },
};

function ccGetActive() {
  const list = state.cocreate || [];
  if (!list.length) return null;
  return list.find(x => x.id === activeCocreateId) || list[0];
}

function ccBuildPoolItems(ctxs) {
  const q = String(ccPoolQuery || '').trim().toLowerCase();
  return (ctxs || [])
    .filter(x => !x.matchedEp)
    .filter(x => {
      if (!q) return true;
      const hay = `${x.topic?.title || ''} ${x.topic?.keyword || ''} ${(x.topic?.keywords || []).join(' ')} ${x.m0?.author || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => String(b.topic?.created_at || '').localeCompare(String(a.topic?.created_at || '')));
}

function ccRenderPoolRows(ctxs) {
  const rows = ccBuildPoolItems(ctxs);
  if (!rows.length) {
    return `<div class="cc-empty-mini">${ccPoolQuery ? '当前搜索暂无匹配选题' : '待选池暂无未拍选题，去「对标库」点 + 加入选题'}</div>`;
  }
  const linkedMap = new Map((state.cocreate || []).filter(s => s.topic_id).map(s => [s.topic_id, s]));
  return rows.slice(0, 40).map(x => {
    const t = x.topic || {};
    const linked = linkedMap.get(t.id);
    const likes = x.m0?.metrics?.likes;
    const kw = (t.keywords && t.keywords[0]) || t.keyword || '';
    return `<button type="button" class="cc-pool-item ${linked?.id === activeCocreateId ? 'is-linked' : ''}" data-cc-start-topic="${h(t.id)}">
      <div class="cc-pool-title">${h(t.title || '未命名选题')}</div>
      <div class="cc-pool-meta">
        ${kw ? `<span>${h(kw)}</span>` : ''}
        ${likes != null ? `<span>${fmtNum(likes)} 赞</span>` : ''}
        ${linked ? `<span class="cc-mini-tag">已有共创</span>` : ''}
      </div>
    </button>`;
  }).join('');
}

function ccUpdatePoolDOM() {
  const el = $('ccPoolList');
  if (el) el.innerHTML = ccRenderPoolRows(buildTopicContexts());
}

function ccSetDirtyUI(dirty) {
  ccDirty = Boolean(dirty);
  const btn = document.querySelector('[data-action="cc-save"]');
  if (btn) btn.textContent = ccDirty ? '保存*' : '已保存';
}

function ccScheduleSave() {
  ccSetDirtyUI(true);
  clearTimeout(ccSaveTimer);
  ccSaveTimer = setTimeout(() => { ccFlushSave(true).catch(() => {}); }, 900);
}

async function ccFlushSave(silent = false) {
  clearTimeout(ccSaveTimer);
  ccSaveTimer = null;
  const cur = ccGetActive();
  if (!cur) return null;
  if (!ccDirty && silent) return cur;
  const payload = {
    id: cur.id,
    title: cur.title || '',
    emotion_note: cur.emotion_note || '',
    selected_angle_id: cur.selected_angle_id || '',
    outline_text: cur.outline_text || '',
    script: cur.script || '',
    hook_2s: cur.hook_2s || '',
    hook_visual: cur.hook_visual || '',
    cta_follow: cur.cta_follow || '',
    publish_title: cur.publish_title || '',
    hashtags: Array.isArray(cur.hashtags) ? cur.hashtags : [],
    questions: Array.isArray(cur.questions) ? cur.questions : [],
  };
  const d = await post('/api/cocreate/save', payload);
  if (d?.session) {
    state.cocreate = (state.cocreate || []).map(x => x.id === d.session.id ? d.session : x);
  }
  ccSetDirtyUI(false);
  if (!silent) toast('共创草稿已保存');
  return d?.session || cur;
}

function ccBuildCopyText(s) {
  const qa = (s.questions || []).map((q, i) => `Q${i + 1}（${q.dimension || '深挖'}）：${q.question}\n答：${q.answer || '（未填）'}`).join('\n\n');
  const sel = (s.angles || []).find(a => a.id === s.selected_angle_id);
  const fups = (s.followups || []).map(f => `${f.role === 'ai' ? 'AI追问' : '我'}：${f.text}`).join('\n');
  const tags = (s.hashtags || []).join(' ');
  return [
    `# 共创工坊：${s.title || ''}`,
    s.emotion_note ? `情绪/切入备注：${s.emotion_note}` : '',
    qa ? `\n## 10 个反向问答\n${qa}` : '',
    fups ? `\n## 补充深聊\n${fups}` : '',
    sel ? `\n## 锁定独特观点\n${sel.title}\n- 观点：${sel.insight}\n- 共鸣：${sel.resonance}\n- 避焦虑：${sel.avoid_anxiety}` : '',
    s.outline_text ? `\n## 口播大纲\n${s.outline_text}` : '',
    s.script ? `\n## 口播稿\n${s.script}` : '',
    (s.hook_2s || s.cta_follow) ? `\n## 出稿共检\n- 前2秒钩子：${s.hook_2s || ''}\n- 0-2s画面：${s.hook_visual || ''}\n- 结尾关注引导：${s.cta_follow || ''}\n- 标题：${s.publish_title || ''}\n- 话题：${tags}` : '',
  ].filter(Boolean).join('\n');
}

function renderCocreate(subNav, ctxs) {
  const sessions = state.cocreate || [];
  let cur = ccGetActive();
  if (cur && activeCocreateId !== cur.id) {
    activeCocreateId = cur.id;
  }

  const sessListHtml = sessions.length
    ? sessions.map(s => {
        const sm = CC_STATUS_META[s.status] || { label: s.status || '草稿', tone: '' };
        const ansCnt = (s.questions || []).filter(q => String(q.answer || '').trim()).length;
        const totQ = (s.questions || []).length;
        const isAct = cur && s.id === cur.id;
        return `<div class="cc-sess-card ${isAct ? 'active' : ''}" data-cc-pick-session="${h(s.id)}">
          <div class="cc-sess-top">
            <span class="cc-sess-title">${h(s.title || '未命名共创')}</span>
            <button type="button" class="del-btn cc-del-btn" data-cc-del-session="${h(s.id)}" title="删除会话">×</button>
          </div>
          <div class="cc-sess-meta">
            <span class="tag ${sm.tone}">${h(sm.label)}</span>
            ${totQ ? `<span>已答 ${ansCnt}/${totQ}</span>` : ''}
            ${s.episode_id ? `<span>${h(s.episode_id)}</span>` : ''}
          </div>
        </div>`;
      }).join('')
    : `<div class="cc-empty-mini">还没有共创会话，从下面待选池点一个选题开始 👇</div>`;

  const leftCol = `<div class="cc-col">
    <div class="card cc-panel">
      <div class="card-head"><h3 class="card-title">进行中的共创</h3><span class="card-note">${sessions.length}</span></div>
      <div class="cc-sess-list">${sessListHtml}</div>
    </div>
    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">待选选题池</h3>
        <button type="button" class="btn btn-sm" data-action="cc-goto-bench">去对标库</button>
      </div>
      <div style="margin-bottom:8px">${renderSearchPill('ccPoolSearch', '搜池中选题 / 关键词', ccPoolQuery)}</div>
      <div id="ccPoolList" class="cc-pool-list">${ccRenderPoolRows(ctxs)}</div>
    </div>
  </div>`;

  if (!cur) {
    const emptyRight = `<div class="cc-col cc-empty-stage">
      <div class="card" style="padding:48px 28px;text-align:center">
        <div style="font-size:var(--fs-title);font-weight:var(--fw-bold);margin-bottom:8px">B 轨 · 共鸣原创共创工坊</div>
        <div style="color:var(--muted);max-width:440px;margin:0 auto;line-height:1.7">不用凭空想题：从左侧<b>「待选选题池」</b>点一条有感觉的 AI 话题，按「<b>反向 10 问 → 撞独特观点 → 大纲 → 口播成稿 → 一键立项</b>」走完即可。</div>
      </div>
    </div>`;
    return subNav + `<div class="cc-layout cc-layout-empty">${leftCol}${emptyRight}</div>`;
  }

  const sm = CC_STATUS_META[cur.status] || { label: cur.status || '草稿', tone: '' };
  const qs = cur.questions || [];
  const ansCnt = qs.filter(q => String(q.answer || '').trim()).length;
  const angles = cur.angles || [];
  const followups = cur.followups || [];
  const scriptTxt = String(cur.script || '');
  const scriptChars = scriptTxt.replace(/\s+/g, '').length;
  const estSec = scriptChars ? Math.max(1, Math.round(scriptChars / 4.2)) : 0;
  const titleLen = String(cur.publish_title || '').length;
  const hookOk = Boolean(String(cur.hook_2s || '').trim());
  const ctaOk = Boolean(String(cur.cta_follow || '').trim());
  const busy = Boolean(ccBusyStep);

  const midCol = `<div class="cc-col">
    <div class="card cc-panel">
      <div class="cc-head-row">
        <input class="cc-title-input" data-cc-field="title" value="${h(cur.title || '')}" placeholder="共创选题标题" />
        <div class="cc-head-actions">
          <span class="tag ${sm.tone}">${h(sm.label)}</span>
          <button type="button" class="btn btn-sm" data-action="cc-copy">复制上下文</button>
          <button type="button" class="btn btn-sm" data-action="cc-save">${ccDirty ? '保存*' : '已保存'}</button>
        </div>
      </div>
      <textarea class="cc-note-ta" data-cc-field="emotion_note" rows="2" placeholder="自我 × 大众都关心什么？让你爽 / 烦 / 又高兴又难受的点写在这里（可空）">${h(cur.emotion_note || '')}</textarea>
    </div>

    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">1. 反向提问（${qs.length ? `已答 ${ansCnt}/${qs.length}` : '待生成'}）</h3>
        <button type="button" class="btn btn-dark btn-sm" data-cc-ai="questions" ${busy ? 'disabled' : ''}>${ccBusyStep === 'questions' ? '生成中…' : (qs.length ? '重生成 10 问' : '生成 10 问')}</button>
      </div>
      ${qs.length ? `<div class="cc-q-list">${qs.map((q, idx) => `
        <div class="cc-q-item">
          <div class="cc-q-head"><span class="cc-q-num">Q${idx + 1}</span><span class="cc-dim-tag">${h(q.dimension || '深挖')}</span><span class="cc-q-text">${h(q.question || '')}</span></div>
          <textarea class="cc-q-ans" data-cc-q-idx="${idx}" rows="2" placeholder="用大白话写你的真实经历、卡点或感受（可跳过）">${h(q.answer || '')}</textarea>
        </div>`).join('')}</div>` : `<div class="cc-empty-mini">点右上角「生成 10 问」，AI 会围绕这条选题先问你 10 个具体问题，逼出真实经历与情绪。</div>`}
    </div>

    <div class="card cc-panel">
      <div class="card-head"><h3 class="card-title">补充深聊</h3><span class="card-note">把零碎想法继续喂给 AI</span></div>
      ${followups.length ? `<div class="cc-fup-list">${followups.map(f => `
        <div class="cc-fup-item ${f.role === 'ai' ? 'is-ai' : 'is-user'}">
          <span class="cc-fup-role">${f.role === 'ai' ? 'AI 追问' : '我'}</span>
          <span>${h(f.text || '')}</span>
        </div>`).join('')}</div>` : ''}
      <div class="cc-fup-input-row">
        <textarea id="ccFollowupIn" rows="2" placeholder="想到新吐槽、反例或回答 AI 追问…">${h(ccFollowupDraft)}</textarea>
        <button type="button" class="btn btn-sm" data-action="cc-add-followup">记录想法</button>
      </div>
    </div>

    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">2. 独特观点碰撞（共鸣路线）</h3>
        <button type="button" class="btn btn-dark btn-sm" data-cc-ai="angles" ${busy ? 'disabled' : ''}>${ccBusyStep === 'angles' ? '碰撞中…' : (angles.length ? '重新碰撞' : '撞出独特观点')}</button>
      </div>
      ${angles.length ? `<div class="cc-angle-list">${angles.map(a => {
        const picked = a.id === cur.selected_angle_id;
        return `<div class="cc-angle-card ${picked ? 'active' : ''}" data-cc-angle="${h(a.id)}">
          <div class="cc-angle-head"><b>${h(a.title || '')}</b><span class="tag ${picked ? 'green' : ''}">${picked ? '✓ 已锁定' : '点选锁定'}</span></div>
          <div class="cc-angle-row"><span>观点：</span>${h(a.insight || '')}</div>
          <div class="cc-angle-row"><span>共鸣：</span>${h(a.resonance || '')}</div>
          <div class="cc-angle-row cc-muted"><span>避焦虑：</span>${h(a.avoid_anxiety || '')}</div>
          ${a.hook_2s ? `<div class="cc-angle-hook">前 2 秒示例：${h(a.hook_2s)}</div>` : ''}
        </div>`;
      }).join('')}</div>` : `<div class="cc-empty-mini">答完几个问题后点「撞出独特观点」，AI 会提炼 2–3 个「我能想到但用户想不到」且不制造恐慌焦虑的角度。</div>`}
    </div>
  </div>`;

  const rightCol = `<div class="cc-col">
    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">3. 口播大纲</h3>
        <button type="button" class="btn btn-dark btn-sm" data-cc-ai="outline" ${busy ? 'disabled' : ''}>${ccBusyStep === 'outline' ? '生成中…' : (cur.outline_text ? '重生成大纲' : '生成大纲')}</button>
      </div>
      <textarea class="cc-big-ta" data-cc-field="outline_text" rows="8" placeholder="锁定观点后生成 30–60 秒大纲，你也可以直接在这里改…">${h(cur.outline_text || '')}</textarea>
    </div>

    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">4. 口播成稿 <span id="ccScriptMeta" class="card-note">${scriptChars ? `${scriptChars} 字 · 约 ${estSec} 秒` : ''}</span></h3>
        <button type="button" class="btn btn-dark btn-sm" data-cc-ai="script" ${busy ? 'disabled' : ''}>${ccBusyStep === 'script' ? '写稿中…' : (cur.script ? '重写成稿' : '按我口气出稿')}</button>
      </div>
      <textarea class="cc-big-ta cc-script-ta" data-cc-field="script" rows="11" placeholder="生成后按自己说话习惯微调即可开录…">${h(cur.script || '')}</textarea>
    </div>

    <div class="card cc-panel">
      <div class="card-head">
        <h3 class="card-title">出稿共检（2 项必查）</h3>
        <span class="card-note">${hookOk && ctaOk ? '✅ 齐备' : '请补齐缺项'}</span>
      </div>
      <div class="cc-check-field">
        <label><span class="cc-dot ${hookOk ? 'ok' : ''}"></span>① 前 2 秒钩子（实测最大流失在 1s→2s）</label>
        <input data-cc-field="hook_2s" value="${h(cur.hook_2s || '')}" placeholder="第一句话直接抛反差 / 真实卡点，零客套" />
      </div>
      <div class="cc-check-field">
        <label>0–2 秒画面建议</label>
        <input data-cc-field="hook_visual" value="${h(cur.hook_visual || '')}" placeholder="避免静止打字干撑，给可拍动作或真实界面" />
      </div>
      <div class="cc-check-field">
        <label><span class="cc-dot ${ctaOk ? 'ok' : ''}"></span>② 结尾进主页 / 关注由头</label>
        <input data-cc-field="cta_follow" value="${h(cur.cta_follow || '')}" placeholder="把泛流量接进粉丝数（不硬广、不写正文首评）" />
      </div>
      <div class="cc-check-field">
        <label>发布标题 <span id="ccTitleLen" class="card-note ${titleLen > 20 ? 'is-over' : ''}">${titleLen}/20</span></label>
        <input data-cc-field="publish_title" value="${h(cur.publish_title || '')}" placeholder="≤20 字大白话标题" />
      </div>
      <div class="cc-check-field">
        <label>话题（空格分隔）</label>
        <input data-cc-field="hashtags" value="${h((cur.hashtags || []).join(' '))}" placeholder="#AI日常 #人工智能 #效率工具" />
      </div>
      <div class="cc-launch-bar">
        ${cur.episode_id
          ? `<span class="tag green">✅ 已立项：${h(cur.episode_id)}${cur.episode_folder ? ` · ${h(cur.episode_folder)}` : ''}</span>`
          : `<button type="button" class="btn btn-dark cc-launch-btn" data-action="cc-create-episode">一键立项进生产</button>`}
      </div>
    </div>
  </div>`;

  return subNav + `<div class="cc-layout">${leftCol}${midCol}${rightCol}</div>`;
}

/* ================= VIEW 4: 作品数据 (DIAGNOSIS + BENCHMARK + ALL-PLATFORM DATA) ================= */
function renderRetentionSVG(trend) {
  if (!trend?.deltas || !Object.keys(trend.deltas).length) return '<div class="lab-diag-empty">留存曲线次日回算中</div>';
  const secs = Object.keys(trend.deltas).map(Number).sort((a, b) => a - b);
  const pts = [{ sec: 0, mine: 100, similar: 100 }, ...secs.map(s => ({ sec: s, mine: trend.deltas[String(s)].mine, similar: trend.deltas[String(s)].similar }))];
  const W = 440, H = 182, pL = 42, pR = 20, pT = 28, pB = 26;
  const x = i => pL + (i / Math.max(1, pts.length - 1)) * (W - pL - pR);
  const y = v => pT + (1 - Math.max(0, Math.min(100, v)) / 100) * (H - pT - pB);
  const mkPath = k => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const area = `${mkPath('mine')} L${x(pts.length - 1).toFixed(1)},${H - pB} L${x(0).toFixed(1)},${H - pB} Z`;
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
    <defs><linearGradient id="retGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2f54eb" stop-opacity=".18"/><stop offset="100%" stop-color="#2f54eb" stop-opacity="0"/></linearGradient></defs>
    ${[0, 50, 100].map(v => `<line x1="${pL}" y1="${y(v)}" x2="${W - pR}" y2="${y(v)}" stroke="#edf0f6"/><text x="${pL - 8}" y="${y(v) + 3}" text-anchor="end" style="font-size:var(--fs-xs)" fill="#9aa3b2">${v}%</text>`).join('')}
    <path d="${area}" fill="url(#retGrad)"/>
    <path d="${mkPath('similar')}" fill="none" stroke="#9aa3b2" stroke-width="1.8" stroke-dasharray="4 3"/>
    <path d="${mkPath('mine')}" fill="none" stroke="#2f54eb" stroke-width="2.6" stroke-linecap="round"/>
    ${pts.map((p, i) => {
      const lx = i === 0 ? x(i) + 6 : x(i);
      const anc = i === 0 ? 'start' : 'middle';
      return `<circle cx="${x(i)}" cy="${y(p.mine)}" r="3.6" fill="#2f54eb"/><text x="${lx}" y="${y(p.mine) - 9}" text-anchor="${anc}" style="font-size:var(--fs-xs);font-weight:var(--fw-bold)" fill="#14171f">${Math.round(p.mine)}%</text><text x="${x(i)}" y="${H - 6}" text-anchor="middle" style="font-size:var(--fs-xs)" fill="#7d8594">${p.sec}s</text>`;
    }).join('')}
  </svg>`;
}

function renderDualCurveSVG(minePts, peerPts, color = '#00a1d6', gradId = 'dualRet') {
  if (!minePts?.length) return '<div class="lab-diag-empty">留存曲线待回算</div>';
  const secs = [...new Set([...minePts.map(p => p.sec), ...(peerPts || []).map(p => p.sec)])].sort((a, b) => a - b);
  const maxSec = Math.max(1, secs[secs.length - 1] || 1);
  const W = 440, H = 182, pL = 42, pR = 20, pT = 26, pB = 26;
  const x = s => pL + (s / maxSec) * (W - pL - pR);
  const y = v => pT + (1 - Math.max(0, Math.min(100, v)) / 100) * (H - pT - pB);
  const pathOf = arr => arr.map((p, i) => `${i ? 'L' : 'M'}${x(p.sec).toFixed(1)},${y(p.rate_pct).toFixed(1)}`).join(' ');
  const mPath = pathOf(minePts);
  const area = `${mPath} L${x(minePts[minePts.length - 1].sec).toFixed(1)},${H - pB} L${x(minePts[0].sec).toFixed(1)},${H - pB} Z`;
  const tickStep = Math.max(1, Math.ceil(minePts.length / 6));
  const ticks = minePts.filter((_, i) => i === 0 || i === minePts.length - 1 || i % tickStep === 0);
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
    <defs><linearGradient id="${h(gradId)}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${h(color)}" stop-opacity=".18"/><stop offset="100%" stop-color="${h(color)}" stop-opacity="0"/></linearGradient></defs>
    ${[0, 50, 100].map(v => `<line x1="${pL}" y1="${y(v)}" x2="${W - pR}" y2="${y(v)}" stroke="#edf0f6"/><text x="${pL - 8}" y="${y(v) + 3}" text-anchor="end" style="font-size:var(--fs-xs)" fill="#9aa3b2">${v}%</text>`).join('')}
    <path d="${area}" fill="url(#${h(gradId)})"/>
    ${peerPts?.length ? `<path d="${pathOf(peerPts)}" fill="none" stroke="#9aa3b2" stroke-width="1.8" stroke-dasharray="4 3"/>` : ''}
    <path d="${mPath}" fill="none" stroke="${h(color)}" stroke-width="2.5" stroke-linecap="round"/>
    ${ticks.map(p => `<circle cx="${x(p.sec)}" cy="${y(p.rate_pct)}" r="3.2" fill="${h(color)}"/><text x="${x(p.sec)}" y="${y(p.rate_pct) - 8}" text-anchor="middle" style="font-size:var(--fs-xs);font-weight:var(--fw-bold)" fill="#14171f">${Math.round(p.rate_pct)}%</text><text x="${x(p.sec)}" y="${H - 6}" text-anchor="middle" style="font-size:var(--fs-xs)" fill="#7d8594">${p.sec}s</text>`).join('')}
  </svg>`;
}

function renderBarCurveSVG(pts, valKey = 'views', lblKey = 'time', color = '#18181b') {
  if (!pts?.length) return '<div class="lab-diag-empty">暂无走势数据</div>';
  const maxV = Math.max(1, ...pts.map(p => Number(p[valKey]) || 0));
  const W = 440, H = 160, pL = 38, pR = 14, pT = 20, pB = 26;
  const plotW = W - pL - pR;
  const plotH = H - pT - pB;
  const bw = Math.max(3, Math.min(18, plotW / pts.length - 2));
  const x = i => pL + (i + 0.5) * (plotW / pts.length);
  const y = v => pT + (1 - (Number(v) || 0) / maxV) * plotH;
  const tickStep = Math.max(1, Math.ceil(pts.length / 5));
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
    ${[0, maxV / 2, maxV].map(v => `<line x1="${pL}" y1="${y(v)}" x2="${W - pR}" y2="${y(v)}" stroke="#edf0f6"/><text x="${pL - 6}" y="${y(v) + 3}" text-anchor="end" style="font-size:var(--fs-xs)" fill="#9aa3b2">${compact(Math.round(v))}</text>`).join('')}
    ${pts.map((p, i) => {
      const v = Number(p[valKey]) || 0;
      const barH = Math.max(v > 0 ? 2 : 0, (v / maxV) * plotH);
      return `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(H - pB - barH).toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${h(color)}" opacity=".84"><title>${h(p[lblKey])} · ${fmtNum(v)}</title></rect>`;
    }).join('')}
    ${pts.map((p, i) => (i === 0 || i === pts.length - 1 || i % tickStep === 0) ? `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" style="font-size:var(--fs-xs)" fill="#7d8594">${h(String(p[lblKey]).slice(-5))}</text>` : '').join('')}
  </svg>`;
}

function labMetricCell(label, val, sub = '') {
  return `<div class="lab-mcell"><span>${h(label)}</span><b>${val == null || val === '' ? '—' : h(val)}</b>${sub ? `<em>${h(sub)}</em>` : ''}</div>`;
}

function labDistBox(title, items, platCls = '') {
  if (!items?.length) return '';
  const maxPct = Math.max(1, ...items.map(it => Number(it.pct) || 0));
  return `<div class="lab-dist-box">
    <div class="lab-dist-title">${h(title)}</div>
    ${items.map(it => {
      const p = Number(it.pct) || 0;
      const w = Math.max(2, Math.min(100, (p / maxPct) * 100));
      const tgiHtml = it.tgi != null ? `<span class="lab-tgi ${it.tgi >= 120 ? 'is-hi' : ''}">TGI ${it.tgi}</span>` : '';
      return `<div class="lab-dist-row"><span class="lbl" title="${h(it.label)}">${h(it.label)}</span><div class="lab-dist-bar"><i class="${platCls}" style="width:${w.toFixed(1)}%"></i></div><span class="val">${p.toFixed(1)}%${tgiHtml}</span></div>`;
    }).join('')}
  </div>`;
}

function labDeltaBadge(curVal, avgVal, unit = '', lowerBetter = false) {
  if (curVal == null || avgVal == null || Number.isNaN(Number(curVal)) || Number.isNaN(Number(avgVal))) {
    return '<span class="lab-delta flat">—</span>';
  }
  const c = Number(curVal), a = Number(avgVal);
  if (unit === '%' || unit === 's' || unit === 'ratio') {
    const diff = c - a;
    if (Math.abs(diff) < 0.05) return '<span class="lab-delta flat">持平</span>';
    const good = lowerBetter ? diff < 0 : diff > 0;
    const s = diff > 0 ? `+${diff.toFixed(1)}` : diff.toFixed(1);
    const uTxt = unit === 'ratio' ? '' : (unit === '%' ? 'pp' : 's');
    return `<span class="lab-delta ${good ? 'good' : 'bad'}">${s}${uTxt}</span>`;
  }
  if (a === 0) return '<span class="lab-delta flat">—</span>';
  const r = ((c - a) / a) * 100;
  if (Math.abs(r) < 3) return '<span class="lab-delta flat">持平</span>';
  const good = lowerBetter ? r < 0 : r > 0;
  return `<span class="lab-delta ${good ? 'good' : 'bad'}">${r > 0 ? '+' : ''}${Math.round(r)}%</span>`;
}

function labFmtVal(v, unit = '') {
  if (v == null || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  if (unit === '%') return `${Number(n.toFixed(2))}%`;
  if (unit === 's') return `${n.toFixed(1)}s`;
  if (unit === 'ratio') return n.toFixed(2);
  if (unit === 'cnt') return fmtNum(Math.round(n));
  if (unit === 'avg_cnt') return n >= 100 ? fmtNum(Math.round(n)) : n.toFixed(1);
  return fmtNum(n);
}

function renderLabBenchmarkTable(cur, bmScope) {
  const xr = cur.xhs || {}, dr = cur.dy || {}, wr = cur.wx || {}, br = cur.bili || {};
  const xFull = xr.extra?.full_view_rate_pct ?? xr.finish_rate_pct ?? null;
  const plats = [
    { id: 'xhs', name: '小红书', cls: 'is-p-xhs' },
    { id: 'dy', name: '抖音', cls: 'is-p-dy' },
    { id: 'wx', name: '视频号', cls: 'is-p-wx' },
  ];

  const rows = [
    { label: '播放 / 观看', unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'views', val: xr.views }, dy: { key: 'plays', val: dr.plays }, wx: { key: 'plays', val: wr.plays }, bili: { key: 'plays', val: br.plays }
    }},
    { label: '点赞', sub: '视频号=大拇指赞', unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'likes', val: xr.likes }, dy: { key: 'likes', val: dr.likes }, wx: { key: 'thumb_like', val: wr.thumb_like }, bili: { key: 'likes', val: br.likes }
    }},
    { label: '评论', unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'comments', val: xr.comments }, dy: { key: 'comments', val: dr.comments }, wx: { key: 'comments', val: wr.comments }, bili: { key: 'comments', val: br.comments }
    }},
    { label: '转发 / 分享', unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'shares', val: xr.shares }, dy: { key: 'shares', val: dr.shares }, wx: { key: 'forwards', val: wr.forwards }, bili: { key: 'shares', val: br.shares }
    }},
    { label: '涨粉', sub: '抖音为净涨粉', unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'rise_fans', val: xr.rise_fans }, dy: { key: 'net_fans', val: dr.net_fans }, wx: { key: 'follows', val: wr.follows }, bili: { key: 'net_fans', val: br.net_fans }
    }},
    { label: '完播率', unit: '%', cells: {
      xhs: { key: 'full_view_rate_pct', val: xFull }, dy: { key: 'completion_rate_pct', val: dr.completion_rate_pct }, wx: { key: 'completion_rate_pct', val: wr.completion_rate_pct }, bili: { key: 'completion_rate_pct', val: br.completion_rate_pct }
    }},
    { label: '平均时长', unit: 's', cells: {
      xhs: { key: 'avg_sec', val: xr.avg_sec }, dy: { key: 'avg_sec', val: dr.avg_sec }, wx: { key: 'avg_sec', val: wr.avg_sec }, bili: { key: 'avg_sec', val: br.avg_sec }
    }},
    { label: '收藏', sub: '部分平台共有', sep: true, unit: 'cnt', avgUnit: 'avg_cnt', cells: {
      xhs: { key: 'favs', val: xr.favs }, dy: { key: 'favs', val: dr.favs }, wx: null, bili: { key: 'favs', val: br.favs }
    }},
    { label: '开头退出率', sub: '小红书/抖音 2s 退出', unit: '%', lower: true, cells: {
      xhs: { key: 'exit2s_pct', val: xr.exit2s_pct }, dy: { key: 'exit2s_pct', val: dr.exit2s_pct }, wx: null, bili: { key: 'exit3s_pct', val: br.exit3s_pct }
    }},
    { label: '封面点击率', sub: '小红书双列入口', unit: '%', cells: {
      xhs: { key: 'ctr_pct', val: xr.ctr_pct, med: xr.ctr_median }, dy: null, wx: null, bili: { key: 'ctr_pct', val: br.ctr_pct }
    }},
  ];

  return `<div class="lab-tbl-wrap"><table class="lab-mx-tbl">
    <thead><tr>
      <th>共有指标</th>
      ${plats.map(p => `<th class="${p.cls}"><span class="lab-mx-th">${platLogo(p.id, 'plat-logo-sm')}${p.name}</span></th>`).join('')}
    </tr></thead>
    <tbody>${rows.map(r => `<tr class="${r.sep ? 'is-sep' : ''}">
      <td class="is-label">${h(r.label)}${r.sub ? `<small>${h(r.sub)}</small>` : ''}</td>
      ${plats.map(p => {
        const spec = r.cells[p.id];
        if (!spec) return '<td><span class="lab-mx-na">—</span></td>';
        const hasPlat = Boolean(cur[p.id]);
        if (!hasPlat) return '<td><span class="lab-mx-na">未采</span></td>';
        const avgObj = bmScope?.[p.id]?.[spec.key] || null;
        const avgVal = avgObj?.avg ?? null;
        const val = spec.val;
        const subParts = [];
        if (avgVal != null) subParts.push(`均 ${labFmtVal(avgVal, r.avgUnit || r.unit)}`);
        if (spec.med != null) subParts.push(`中位 ${spec.med}%`);
        return `<td>
          <div class="lab-mx-main">${val != null ? labFmtVal(val, r.unit) : '—'}</div>
          <div class="lab-mx-sub">
            ${subParts.length ? `<span>${h(subParts.join(' · '))}</span>` : ''}
            ${val != null && avgVal != null ? labDeltaBadge(val, avgVal, r.unit, Boolean(r.lower)) : ''}
          </div>
        </td>`;
      }).join('')}
    </tr>`).join('')}</tbody>
  </table></div>`;
}

function renderLabPlatXhs(cur, missInfo) {
  const xr = cur.xhs;
  if (!xr) return `<div class="card"><div class="lab-diag-empty">${h(missInfo.head)} · ${h(missInfo.sub)}</div></div>`;
  const ex = xr.extra || {};
  const pt = xr.portrait || {};
  const pf = ex.portrait_full || {};
  const srcs = ex.sources_full?.length ? ex.sources_full : Object.entries(xr.sources || {}).map(([title, s]) => ({ title, ...(s || {}) }));
  const fansRows = ex.fans_vs_all || [];
  const fansShare = ex.fans_share || {};
  const analyse = ex.analyse_infos || [];
  const daily = ex.daily_series || [];
  const hourly = ex.hourly_views || [];
  const noteTags = ex.note_tags || [];
  const diag5TextEntries = Object.entries(ex.diag5_text || {}).map(([k, txt]) => {
    const clean = String(txt || '').replace(/^.*?超过\s*\d+%\s*同类作者\s*·?\s*/, '').trim();
    return [k, clean || String(txt || '')];
  });
  const diag5 = xr.diag5 || {};
  const diagOrder = ['流量转化', '互动表现', '开头吸引力', '内容深度', '视频画质'].filter(k => diag5[k]);

  return `<div style="display:grid;gap:14px">
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">${platLogo('xhs', 'plat-logo-sm')}小红书独有指标</h3>
        <span class="card-note">${ex.duration_sec ? `时长 ${ex.duration_sec}s · ` : ''}${ex.note_post_days != null ? `发布第 ${ex.note_post_days} 天 · ` : ''}${ex.data_updated_at ? `更新 ${h(ex.data_updated_at)}` : ''}</span>
      </div>
      <div class="lab-metric-grid cols-8">
        ${labMetricCell('曝光', fmtNum(xr.imp))}
        ${labMetricCell('5s 完播率', pct(xr.finish5s_pct), xr.finish5s_median != null ? `中位 ${xr.finish5s_median}%` : '')}
        ${labMetricCell('互动率', pct(xr.interaction_rate_pct), xr.interaction_beat_pct != null ? `超 ${Math.round(xr.interaction_beat_pct)}%` : '')}
        ${labMetricCell('藏赞比', xr.fav_like_ratio != null ? xr.fav_like_ratio : '—')}
        ${labMetricCell('分享率', pct(xr.share_rate_pct))}
        ${labMetricCell('弹幕', ex.danmaku != null ? fmtNum(ex.danmaku) : '—')}
        ${labMetricCell('引用 / 60s播', `${ex.quotes ?? 0} / ${ex.play60s ?? 0}`)}
        ${labMetricCell('视频画质', xr.quality_score != null ? xr.quality_score : '—')}
      </div>
      ${noteTags.length ? `<div class="lab-kv-strip" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)"><span class="card-note"><b>话题标签：</b></span>${noteTags.map(t => `<span class="tag">#${h(t)}</span>`).join('')}</div>` : ''}
    </div>

    <div class="lab-2col">
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">留存曲线（我 vs 同类）</h3>
          <span class="tag ${xr.trend?.verdict?.includes('跑赢') ? 'green' : (xr.trend?.verdict ? 'amber' : '')}">${h(xr.trend?.verdict || '—')}</span>
        </div>
        ${renderRetentionSVG(xr.trend)}
        <div class="lab-tip-box" style="margin-top:8px">
          <b>最大单秒流失：</b>${h(xr.trend?.max_drop_span || '—')}（-${xr.trend?.max_drop_pt ?? '—'}%）
          ${ex.trend_summary ? `<div style="margin-top:4px">${h(ex.trend_summary)}</div>` : ''}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">官方诊断指标对照（同类基准）</h3><span class="card-note">${analyse.length ? `${analyse.length} 项` : '5 维'}</span></div>
        ${analyse.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>指标</th><th class="is-num">当期</th><th class="is-num">同类中位</th><th class="is-num">超越同类</th><th>评级</th></tr></thead>
          <tbody>${analyse.map(a => {
            const bp = Math.round(a.beat_pct || 0);
            const cls = bp >= 70 ? 'green' : bp < 35 ? 'red' : 'amber';
            return `<tr><td><b>${h(a.label)}</b></td><td class="is-num">${a.value != null ? `${a.value}${h(a.unit)}` : '—'}</td><td class="is-num" style="color:var(--muted)">${a.median != null ? `${a.median}${h(a.unit)}` : '—'}</td><td class="is-num"><b>${bp}%</b></td><td><span class="tag tag-xs ${cls}">${h(a.display || '—')}</span></td></tr>`;
          }).join('')}</tbody>
        </table></div>` : `<div class="bar-stack">${diagOrder.length ? diagOrder.map(k => {
          const it = diag5[k], bp = Math.round(it.beat_pct ?? 0);
          const cls = bp >= 70 ? 'good' : bp < 35 ? 'bad' : bp < 55 ? 'warn' : '';
          return `<div><div class="bar-item-head"><span><b>${h(k)}</b> · ${it.value}${it.unit || ''}</span><span style="font-weight:var(--fw-bold)">超 ${bp}% 同类</span></div><div class="bar-bg"><div class="bar-val ${cls}" style="width:${Math.max(4, bp)}%"></div></div></div>`;
        }).join('') : '<div class="lab-diag-empty">次日回算中</div>'}</div>`}
      </div>
    </div>

    <div class="lab-2col">
      <div class="card">
        <div class="card-head"><h3 class="card-title">流量来源全列</h3><span class="card-note">总曝光 ${fmtNum(xr.imp)}</span></div>
        ${srcs.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>来源</th><th class="is-num">观看占比</th><th class="is-num">曝光</th><th class="is-num">曝光占</th><th class="is-num">观看</th><th class="is-num">点击率</th><th class="is-num">均时</th><th class="is-num">互动率</th><th class="is-num">赞/藏/评</th></tr></thead>
          <tbody>${srcs.map(s => `<tr>
            <td><b>${h(s.title)}</b></td>
            <td class="is-num">${pct(s.view_pct)}</td>
            <td class="is-num">${s.imp_count != null ? fmtNum(s.imp_count) : '—'}</td>
            <td class="is-num" style="color:var(--muted)">${pct(s.imp_rate)}</td>
            <td class="is-num">${s.view_count != null ? fmtNum(s.view_count) : '—'}</td>
            <td class="is-num ${s.title === '首页推荐' && s.click_rate != null && s.click_rate < 3.5 ? 'is-bad' : ''}">${pct(s.click_rate)}</td>
            <td class="is-num">${s.view_time_avg != null ? `${s.view_time_avg}s` : '—'}</td>
            <td class="is-num ${s.interaction_rate >= 15 ? 'is-good' : ''}">${pct(s.interaction_rate)}</td>
            <td class="is-num" style="color:var(--muted)">${s.like_count != null ? `${s.like_count}/${s.collect_count ?? 0}/${s.comment_count ?? 0}` : '—'}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="lab-diag-empty">暂无来源数据</div>'}
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">粉丝 vs 大盘表现</h3><span class="card-note">观看来自粉丝 ${pct(fansShare.view_pct)}</span></div>
        ${fansRows.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>指标</th><th class="is-num">大盘</th><th class="is-num">粉丝</th><th class="is-num">差值</th></tr></thead>
          <tbody>${fansRows.map(r => `<tr>
            <td><b>${h(r.label)}</b></td>
            <td class="is-num">${r.all != null ? `${r.all}${h(r.unit)}` : '—'}</td>
            <td class="is-num">${r.fans != null ? `${r.fans}${h(r.unit)}` : '—'}</td>
            <td class="is-num">${labDeltaBadge(r.fans, r.all, r.unit, Boolean(r.lower_better))}</td>
          </tr>`).join('')}</tbody>
        </table></div>
        <div class="lab-kv-strip" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);font-size:var(--fs-xs);color:var(--muted)">
          <span>粉丝占比：曝光 ${pct(fansShare.imp_pct)}</span>
          <span>赞 ${pct(fansShare.like_pct)}</span>
          <span>藏 ${pct(fansShare.collect_pct)}</span>
          <span>评 ${pct(fansShare.comment_pct)}</span>
          <span>转 ${pct(fansShare.share_pct)}</span>
        </div>` : '<div class="lab-diag-empty">暂无粉丝分层数据</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">受众画像全量</h3>
        <div class="lab-kv-strip">
          ${(xr.gender_summary || ex.gender_summary) ? `<span class="tag fp-tag-gender">${h((xr.gender_summary || ex.gender_summary).label)}</span>` : ''}
          ${(xr.age_summary || ex.age_summary) ? `<span class="tag fp-tag-age" title="${h((xr.age_summary || ex.age_summary).label)}">年龄 ${h((xr.age_summary || ex.age_summary).short)}</span>` : ''}
          <span class="tag ${String(pt.grade).includes('高纯') ? 'green' : (pt.grade ? 'amber' : '')}">${h(pt.grade || (Number(xr.views || 0) < 100 ? '观看不足100暂无画像' : '画像回算中'))}${pt.age_25_44_pct != null ? ` · 25-44岁 ${pct(pt.age_25_44_pct)}` : ''}${pt.tier1_overseas_pct != null ? ` · 一线海外 ${pct(pt.tier1_overseas_pct)}` : ''}</span>
        </div>
      </div>
      ${(pf.gender?.length || pf.age?.length || pf.city?.length || pf.interest?.length)
        ? `<div class="lab-dist-grid">${labDistBox('性别分布', pf.gender, 'is-xhs')}${labDistBox('年龄分布', pf.age, 'is-xhs')}${labDistBox('城市 Top 8', pf.city, 'is-xhs')}${labDistBox('兴趣 Top 8', pf.interest, 'is-xhs')}</div>`
        : `<div class="spec-line" style="color:var(--ink-2)"><b>25–44岁：</b>${pct(pt.age_25_44_pct)} ｜ <b>一线海外：</b>${pct(pt.tier1_overseas_pct)} ｜ <b>Top 城市：</b>${h((pt.top_cities || []).join(' / ') || '—')} ｜ <b>兴趣：</b>${h((pt.core_interest_hits || []).join(' / ') || '—')}</div>`}
    </div>

    ${(hourly.length || diag5TextEntries.length) ? `<div class="lab-2col">
      ${hourly.length ? `<div class="card">
        <div class="card-head"><h3 class="card-title">分小时观看走势</h3><span class="card-note">${hourly.length} 时点</span></div>
        ${renderBarCurveSVG(hourly, 'views', 'time', '#ff2442')}
      </div>` : ''}
      ${diag5TextEntries.length ? `<div class="card">
        <div class="card-head"><h3 class="card-title">官方 5 维评语原文</h3></div>
        <div style="display:grid;gap:7px">${diag5TextEntries.map(([k, txt]) => `<div class="lab-tip-box"><b>${h(k)}：</b>${h(txt)}</div>`).join('')}</div>
      </div>` : ''}
    </div>` : ''}

    ${daily.length ? `<div class="card">
      <div class="card-head"><h3 class="card-title">按日走势明细</h3><span class="card-note">共 ${daily.length} 天</span></div>
      <div class="lab-tbl-wrap"><table class="lab-tbl">
        <thead><tr><th>日期</th><th class="is-num">曝光</th><th class="is-num">观看</th><th class="is-num">点击率</th><th class="is-num">2s退出</th><th class="is-num">5s完播</th><th class="is-num">完播率</th><th class="is-num">均时</th><th class="is-num">互动率</th><th class="is-num">涨粉</th><th class="is-num">赞/藏/评/转</th></tr></thead>
        <tbody>${daily.map(d => `<tr>
          <td><b>${h(d.date)}</b></td>
          <td class="is-num">${d.imp != null ? fmtNum(d.imp) : '—'}</td>
          <td class="is-num">${d.views != null ? fmtNum(d.views) : '—'}</td>
          <td class="is-num">${pct(d.ctr_pct)}</td>
          <td class="is-num">${pct(d.exit2s_pct)}</td>
          <td class="is-num">${pct(d.finish5s_pct)}</td>
          <td class="is-num">${pct(d.full_view_pct)}</td>
          <td class="is-num">${d.avg_sec != null ? `${d.avg_sec}s` : '—'}</td>
          <td class="is-num">${pct(d.interact_rate_pct)}</td>
          <td class="is-num">${d.rise_fans != null ? fmtNum(d.rise_fans) : '—'}</td>
          <td class="is-num" style="color:var(--muted)">${d.likes ?? 0}/${d.favs ?? 0}/${d.comments ?? 0}/${d.shares ?? 0}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>` : ''}
  </div>`;
}

function renderLabPlatDy(cur, missInfo) {
  const dr = cur.dy;
  if (!dr) return `<div class="card"><div class="lab-diag-empty">${h(missInfo.head)} · ${h(missInfo.sub)}</div></div>`;
  const ex = dr.extra || {};
  const pf = ex.portrait_full || {};
  const kwFrom = ex.search_keywords?.from || [];
  const kwInspire = ex.search_keywords?.inspire || [];
  const catLabels = ex.category_labels || [];
  const cmpRows = ex.item_compare || [];
  const prog = ex.progress_analysis || {};
  const backPts = (prog.jump_backward || []).filter(x => x.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 8);
  const fwdPts = (prog.jump_forward || []).filter(x => x.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 8);
  const cmts = ex.comments || { total: 0, items: [] };

  return `<div style="display:grid;gap:14px">
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">${platLogo('dy', 'plat-logo-sm')}抖音独有指标</h3>
        <div class="lab-kv-strip">
          ${(dr.gender_summary || ex.gender_summary) ? `<span class="tag fp-tag-gender">${h((dr.gender_summary || ex.gender_summary).label)}</span>` : ''}
          ${(dr.age_summary || ex.age_summary) ? `<span class="tag fp-tag-age" title="${h((dr.age_summary || ex.age_summary).label)}">年龄 ${h((dr.age_summary || ex.age_summary).short)}</span>` : ''}
          ${catLabels.length ? `<span class="tag blue">${h(catLabels.join(' · '))}</span>` : ''}
          ${ex.duration_sec ? `<span class="tag">${ex.duration_sec}s</span>` : ''}
          ${ex.review_status ? `<span class="tag ${ex.review_status === '已过审' ? 'green' : 'amber'}">${h(ex.review_status)}</span>` : ''}
          ${dr.stale ? '<span class="tag amber">沿用缓存</span>' : ''}
        </div>
      </div>
      ${(dr.punish_info?.reason || dr.status_desc) ? `<div class="lab-tip-box" style="margin-bottom:10px;background:var(--red-bg);border-color:rgba(217,48,37,.16);color:var(--red)"><b>状态/处罚：</b>${h(dr.punish_info?.reason || dr.status_desc)}</div>` : ''}
      <div class="lab-metric-grid cols-5">
        ${labMetricCell('封面展示', ex.cover_show != null ? fmtNum(ex.cover_show) : '—')}
        ${labMetricCell('5s 完播率', pct(dr.finish5s_pct))}
        ${labMetricCell('平均播放占比', pct(ex.avg_view_proportion_pct))}
        ${labMetricCell('赞率 / 藏率', `${pct(ex.like_rate_pct)} / ${pct(ex.favorite_rate_pct)}`)}
        ${labMetricCell('评率 / 转率', `${pct(ex.comment_rate_pct)} / ${pct(ex.share_rate_pct)}`)}
        ${labMetricCell('弹幕', ex.danmaku_count != null ? fmtNum(ex.danmaku_count) : '—')}
        ${labMetricCell('下载', ex.download_count != null ? fmtNum(ex.download_count) : '—')}
        ${labMetricCell('不喜欢', ex.dislike_count != null ? fmtNum(ex.dislike_count) : '—', ex.dislike_rate_pct != null ? `率 ${ex.dislike_rate_pct}%` : '')}
        ${labMetricCell('主页访问', ex.homepage_visit_count != null ? fmtNum(ex.homepage_visit_count) : '—')}
        ${labMetricCell('粉丝观看比', pct(ex.fan_view_proportion_pct), ex.subscribe_count != null ? `关${ex.subscribe_count}/取${ex.unsubscribe_count ?? 0}` : '')}
      </div>
    </div>

    <div class="lab-2col">
      <div class="card">
        <div class="card-head"><h3 class="card-title">流量来源与历史差值</h3><span class="card-note">推荐流 ${pct(dr.rec_source_pct)}</span></div>
        ${ex.sources?.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>来源</th><th class="is-num">占比</th><th class="is-num">较历史均值</th></tr></thead>
          <tbody>${ex.sources.map(s => `<tr>
            <td><b>${h(s.label)}</b></td>
            <td class="is-num">${s.pct.toFixed(2)}%</td>
            <td class="is-num">${s.history_diff_pct != null ? `<span class="lab-delta ${s.history_diff_pct > 0.2 ? 'good' : s.history_diff_pct < -0.2 ? 'bad' : 'flat'}">${s.history_diff_pct > 0 ? '+' : ''}${s.history_diff_pct.toFixed(2)}pp</span>` : '—'}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="lab-diag-empty">暂无来源明细</div>'}
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">分小时播放走势</h3><span class="card-note">${ex.hourly_views?.length ? `${ex.hourly_views.length} 时点` : ''}</span></div>
        ${renderBarCurveSVG(ex.hourly_views, 'views', 'time', '#18181b')}
        ${(kwFrom.length || kwInspire.length) ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
          <div class="card-note"><b>搜索来源词：</b></div>
          <div class="lab-kw-list">${kwFrom.map(k => `<span class="tag blue">${h(k.kw)} · ${k.pct}%</span>`).join('')}${kwInspire.map(k => `<span class="tag">${h(k.kw)}（联想）</span>`).join('')}</div>
        </div>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">受众画像全量（含 TGI 浓度）</h3>
        <div class="lab-kv-strip">
          ${(dr.gender_summary || ex.gender_summary) ? `<span class="tag fp-tag-gender">${h((dr.gender_summary || ex.gender_summary).label)}</span>` : ''}
          ${(dr.age_summary || ex.age_summary) ? `<span class="tag fp-tag-age">${h((dr.age_summary || ex.age_summary).label)}</span>` : ''}
        </div>
      </div>
      ${(pf.gender?.length || pf.age?.length || pf.city_level?.length || pf.province?.length || pf.career?.length)
        ? `<div class="lab-dist-grid">${labDistBox('性别分布', pf.gender, 'is-dy')}${labDistBox('年龄分布', pf.age, 'is-dy')}${labDistBox('城市等级', pf.city_level, 'is-dy')}${labDistBox('省份 Top 8', pf.province, 'is-dy')}${labDistBox('职业 Top 8', pf.career, 'is-dy')}${labDistBox('活跃度 / 新老客', [...(pf.active || []), ...(pf.new_user || [])], 'is-dy')}</div>`
        : '<div class="lab-diag-empty">暂无受众画像数据</div>'}
    </div>

    ${cmpRows.length ? `<div class="card">
      <div class="card-head">
        <h3 class="card-title">内容分析 · 官方诊断对比（vs 近期历史均值）</h3>
        <span class="card-note">${ex.compare_hour != null ? `发布 ${ex.compare_hour}h 同阶段对比 · ` : ''}${cmpRows.length} 项</span>
      </div>
      <div class="lab-tbl-wrap"><table class="lab-tbl">
        <thead><tr><th>指标</th><th class="is-num">本期</th><th class="is-num">历史均值</th><th class="is-num">差值</th><th>官方诊断建议</th></tr></thead>
        <tbody>${cmpRows.map(r => {
          const isBad = r.affect_type === 1;
          const dStr = r.diff_val != null ? `${r.diff_val > 0 ? '+' : ''}${r.diff_val}${h(r.unit)}` : '—';
          return `<tr>
            <td><b>${h(r.label)}</b></td>
            <td class="is-num">${r.self_val != null ? `${r.self_val}${h(r.unit)}` : '—'}</td>
            <td class="is-num" style="color:var(--muted)">${r.compare_val != null ? `${r.compare_val}${h(r.unit)}` : '—'}</td>
            <td class="is-num"><span class="lab-delta ${isBad ? 'bad' : 'good'}">${dStr}</span></td>
            <td style="font-size:var(--fs-xs);color:var(--ink-2)">${h(r.suggestion || '—')}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
    </div>` : ''}

    ${(backPts.length || fwdPts.length) ? `<div class="card">
      <div class="card-head"><h3 class="card-title">内容分析 · 进度拖动与回看热区</h3><span class="card-note">按视频秒数统计回看 / 快进占比</span></div>
      <div class="lab-2col">
        <div>
          <div class="card-note" style="margin-bottom:6px"><b>回看热区（观众往回拖）：</b></div>
          ${backPts.length ? `<div class="lab-kw-list">${backPts.map(pt => `<span class="tag green">${pt.sec}s · ${pt.pct}%</span>`).join('')}</div>` : '<span class="card-note">暂无明显回看</span>'}
        </div>
        <div>
          <div class="card-note" style="margin-bottom:6px"><b>快进跳过（观众往后拖）：</b></div>
          ${fwdPts.length ? `<div class="lab-kw-list">${fwdPts.map(pt => `<span class="tag amber">${pt.sec}s · ${pt.pct}%</span>`).join('')}</div>` : '<span class="card-note">暂无明显快进</span>'}
        </div>
      </div>
    </div>` : ''}

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">评论明细</h3>
        <span class="card-note">共 ${fmtNum(cmts.total || cmts.items?.length || 0)} 条${cmts.items?.length ? `（已展示 ${cmts.items.length} 条）` : ''}</span>
      </div>
      ${cmts.items?.length ? `<div style="display:grid;gap:8px">${cmts.items.map(c => `<div class="lab-tip-box" style="display:flex;flex-direction:column;gap:4px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--muted)">
          <b style="color:var(--ink)">${h(c.user || '匿名用户')}</b>
          ${c.ip_label ? `<span>${h(c.ip_label)}</span>` : ''}
          ${c.time ? `<span>${h(c.time)}</span>` : ''}
          <span style="margin-left:auto">赞 ${fmtNum(c.digg_count)} · 回复 ${fmtNum(c.reply_count)}${c.is_author_digged ? ' · 作者已赞' : ''}</span>
        </div>
        <div style="color:var(--ink);line-height:1.55">${h(c.text)}</div>
      </div>`).join('')}</div>` : '<div class="lab-diag-empty">暂无评论或待采集补全</div>'}
    </div>
  </div>`;
}

function renderLabPlatWx(cur, missInfo) {
  const wr = cur.wx;
  if (!wr) return `<div class="card"><div class="lab-diag-empty">${h(missInfo.head)} · ${h(missInfo.sub)}</div></div>`;
  const ex = wr.extra || {};
  const srcs = ex.sources || [];
  const fansSplit = ex.fans_split || [];
  const curve = (wr.detail?.retention_curve?.length ? wr.detail.retention_curve : ex.retention_curve) || [];
  const maxLost = ex.max_lost_sec ?? wr.detail?.max_lost_sec;

  return `<div style="display:grid;gap:14px">
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">${platLogo('wx', 'plat-logo-sm')}视频号独有指标（纯原始采集）</h3>
        <span class="card-note">${ex.video_len || wr.detail?.video_len ? `时长 ${ex.video_len || wr.detail?.video_len}s` : ''}${wr.stale ? ' · 沿用缓存' : ''}</span>
      </div>
      <div class="lab-metric-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
        ${labMetricCell('小红心推荐', fmtNum(wr.recommend_heart))}
        ${labMetricCell('最大流失点', maxLost != null ? `${maxLost}s` : '—')}
        ${labMetricCell('总浏览（8渠道）', fmtNum(ex.total_browse ?? wr.detail?.source_total_browse))}
      </div>
    </div>

    <div class="lab-2col">
      <div class="card">
        <div class="card-head"><h3 class="card-title">留存曲线</h3><span class="card-note">最大跌点 @${maxLost ?? '—'}s</span></div>
        ${renderDualCurveSVG(curve, [], '#f28c28', 'wxDual')}
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">8 渠道来源分布</h3><span class="card-note">总浏览 ${fmtNum(ex.total_browse ?? wr.detail?.source_total_browse)}</span></div>
        ${srcs.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>渠道</th><th class="is-num">浏览</th><th class="is-num">小红心</th><th class="is-num">点赞</th><th class="is-num">转发</th><th class="is-num">评论</th><th class="is-num">涨粉</th></tr></thead>
          <tbody>${srcs.map(s => `<tr>
            <td><b>${h(s.name)}</b></td>
            <td class="is-num">${fmtNum(s.browse)}</td>
            <td class="is-num">${fmtNum(s.heart_like)}</td>
            <td class="is-num">${fmtNum(s.thumb_like)}</td>
            <td class="is-num">${fmtNum(s.forward)}</td>
            <td class="is-num">${fmtNum(s.comment)}</td>
            <td class="is-num">${fmtNum(s.follow)}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="lab-diag-empty">暂无来源明细</div>'}
      </div>
    </div>

    ${fansSplit.length ? `<div class="card">
      <div class="card-head"><h3 class="card-title">内容分析 · 粉丝 vs 非粉丝分层</h3></div>
      <div class="lab-tbl-wrap"><table class="lab-tbl">
        <thead><tr><th>人群</th><th class="is-num">浏览</th><th class="is-num">小红心</th><th class="is-num">点赞</th><th class="is-num">转发</th><th class="is-num">评论</th><th class="is-num">关注/取关</th><th class="is-num">弹幕</th></tr></thead>
        <tbody>${fansSplit.map(f => `<tr>
          <td><b>${h(f.label)}</b></td>
          <td class="is-num">${fmtNum(f.browse)}</td>
          <td class="is-num">${fmtNum(f.heart_like)}</td>
          <td class="is-num">${fmtNum(f.thumb_like)}</td>
          <td class="is-num">${fmtNum(f.forward)}</td>
          <td class="is-num">${fmtNum(f.comment)}</td>
          <td class="is-num">+${fmtNum(f.follow)} / -${fmtNum(f.unfollow)}</td>
          <td class="is-num">${fmtNum(f.danmaku)}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>` : ''}
  </div>`;
}

function renderLabPlatBili(cur, missInfo) {
  const br = cur.bili;
  if (!br) return `<div class="card"><div class="lab-diag-empty">${h(missInfo.head)} · ${h(missInfo.sub)}</div></div>`;
  const ex = br.extra || {};
  const t1Pending = (br.not_ready_fields || []).some(f => f === 'crash_rate' || f === 'full_play_ratio');
  const qi = ex.quit_info || br.quit_info || {};
  const bd = ex.compare_breakdown || [];
  const dev = ex.device_proportion || null;
  const aud = ex.audience_proportion || null;

  return `<div style="display:grid;gap:14px">
    <div class="card">
      <div class="card-head">
        <h3 class="card-title">${platLogo('bili', 'plat-logo-sm')}B站独有指标</h3>
        <div class="lab-kv-strip">
          ${br.bvid ? `<span class="tag">${h(br.bvid)}</span>` : ''}
          ${ex.duration_sec ? `<span class="tag">${ex.duration_sec}s</span>` : ''}
          ${t1Pending ? '<span class="tag amber">T+1 深度待12:00</span>' : '<span class="tag green">深度已齐</span>'}
          ${br.limit_state ? `<span class="tag red">限流：${h(br.limit_reason || '异常')}</span>` : ''}
        </div>
      </div>
      <div class="lab-metric-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
        ${labMetricCell('投币', fmtNum(br.coins))}
        ${labMetricCell('弹幕', fmtNum(br.danmaku))}
        ${labMetricCell('互动率', pct(br.interact_rate_pct))}
        ${labMetricCell('播转粉率', pct(br.play_trans_fan_pct))}
      </div>
    </div>

    <div class="lab-2col">
      <div class="card">
        <div class="card-head"><h3 class="card-title">留存曲线（我 vs 同类）</h3><span class="card-note">${qi.full_play_avg_pct != null ? `同类均完播 ${qi.full_play_avg_pct}%` : ''}</span></div>
        ${renderDualCurveSVG(br.retention_curve || [], ex.peer_curve || [], '#00a1d6', 'biliDual')}
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">访客 vs 粉丝 / 同类中位对照</h3><span class="card-note">${t1Pending ? '部分待出' : '已齐备'}</span></div>
        ${bd.length ? `<div class="lab-tbl-wrap"><table class="lab-tbl">
          <thead><tr><th>指标</th><th class="is-num">总计</th><th class="is-num">游客 (中位)</th><th class="is-num">粉丝 (中位)</th><th class="is-num">同类中位 / p50</th><th class="is-num">超越 / 星级</th></tr></thead>
          <tbody>${bd.map(r => `<tr>
            <td><b>${h(r.label)}</b></td>
            <td class="is-num">${r.ready ? pct(r.all) : '<span style="color:var(--muted)">待出</span>'}</td>
            <td class="is-num">${r.ready && r.viewer != null ? pct(r.viewer) : '—'}${r.viewer_med != null ? ` <span style="color:var(--muted);font-size:var(--fs-xs)">(${r.viewer_med}%)</span>` : ''}</td>
            <td class="is-num">${r.ready && r.fans != null ? pct(r.fans) : '—'}${r.fans_med != null ? ` <span style="color:var(--muted);font-size:var(--fs-xs)">(${r.fans_med}%)</span>` : ''}</td>
            <td class="is-num" style="color:var(--muted)">${r.med != null ? pct(r.med) : '—'}${r.p50 != null ? ` / ${r.p50}%` : ''}</td>
            <td class="is-num">${r.pass_pct != null ? `${r.pass_pct}%` : '—'}${r.star != null ? ` <span class="tag tag-xs">${r.star}分</span>` : ''}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="lab-diag-empty">暂无对照数据</div>'}
        ${ex.danmu_info ? `<div class="lab-kv-strip" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:var(--fs-xs);color:var(--muted)"><span>弹幕总数：${fmtNum(ex.danmu_info.total ?? 0)}</span><span>时间分布点数：${(ex.danmu_info.list || []).length}</span></div>` : ''}
      </div>
    </div>

    ${(br.audience_tip || br.trans_fan_tip || ex.guest_suggestion || ex.tag || ex.recent_tags || aud || dev) ? `<div class="card">
      <div class="card-head"><h3 class="card-title">平台诊断提示与标签</h3></div>
      <div style="display:grid;gap:8px">
        ${br.audience_tip ? `<div class="lab-tip-box"><b>近五稿表现：</b>${h(br.audience_tip)}</div>` : ''}
        ${br.trans_fan_tip ? `<div class="lab-tip-box"><b>转粉诊断：</b>${h(br.trans_fan_tip)}</div>` : ''}
        ${ex.guest_suggestion ? `<div class="lab-tip-box"><b>互动建议：</b>${h(ex.guest_suggestion)}</div>` : ''}
        ${(ex.tag || ex.recent_tags) ? `<div class="lab-kv-strip" style="font-size:var(--fs-meta);color:var(--ink-2)">
          ${ex.tag ? `<span><b>稿件标签：</b>${h(ex.tag)}</span>` : ''}
          ${ex.recent_tags ? `<span><b>近期标签：</b>${h(ex.recent_tags)}</span>` : ''}
        </div>` : ''}
        ${aud ? `<div class="lab-kv-strip" style="font-size:var(--fs-meta);color:var(--muted)"><span>粉丝观看占比：${aud.fans ?? 0}%</span><span>游客占比：${aud.guest ?? 0}%</span></div>` : ''}
      </div>
    </div>` : ''}
  </div>`;
}

function renderGenderBar(gs, compactBar = false) {
  if (!gs || (gs.female_pct == null && gs.male_pct == null)) return '';
  const f = Math.max(0, Math.min(100, Number(gs.female_pct || 0)));
  const m = Math.max(0, Math.min(100, Number(gs.male_pct || 0)));
  const o = Math.max(0, Math.min(100, Number(gs.other_pct || 0)));
  return `<div class="fp-gender-wrap${compactBar ? ' is-compact' : ''}">
    <div class="fp-gender-nums num">
      <span class="is-f">女 <b>${f}%</b></span>
      <span class="is-m">男 <b>${m}%</b></span>
      ${o >= 0.5 ? `<span class="is-o">未知 ${o}%</span>` : ''}
    </div>
    <div class="fp-gbar${compactBar ? ' fp-gbar-xs' : ''}">
      <b class="fp-gbar-f" style="width:${f}%"></b>
      <b class="fp-gbar-m" style="width:${m}%"></b>
      ${o >= 0.5 ? `<b class="fp-gbar-o" style="width:${o}%"></b>` : ''}
    </div>
  </div>`;
}

function renderAccountFansPortraitCard(accSum, focusPlat) {
  const defs = [
    { key: 'xhs', name: '小红书', color: '#ff2442' },
    { key: 'dy', name: '抖音', color: '#18181b' },
    { key: 'gzh', name: '公众号', color: '#07c160' },
    { key: 'wx', name: '视频号', color: '#f28c28' },
  ];
  const cards = defs.map(d => {
    const info = accSum?.[d.key] || {};
    const fp = info.fans_portrait || null;
    const gs = fp?.gender_summary || null;
    const srcs = Array.isArray(info.fans_source) ? info.fans_source : [];
    const hasAnything = Boolean(gs || srcs.length || info.fans_portrait_note || info.fans > 0);
    if (!hasAnything) return '';
    const isFocus = focusPlat && focusPlat === d.key;
    const ageTop = [...(fp?.age || [])]
      .filter(x => x.label && x.label !== '未知' && Number(x.pct || 0) > 0)
      .sort((a, b) => Number(b.pct || 0) - Number(a.pct || 0))
      .slice(0, 2)
      .map(x => `${x.label} ${x.pct}%`)
      .join(' · ');
    const cityTop = (fp?.city || []).slice(0, 3).map(x => `${x.label}${x.pct != null ? ` ${x.pct}%` : ''}`).join(' / ');
    const extraTags = [];
    if (fp?.device?.[0]) extraTags.push(`${fp.device[0].label} ${fp.device[0].pct}%`);
    if (fp?.active?.[0]) extraTags.push(`${fp.active[0].label}活跃 ${fp.active[0].pct}%`);
    return `<div class="fp-card${isFocus ? ' is-focus' : ''}">
      <div class="fp-card-head">
        <span class="fp-brand">${platLogo(d.key, 'plat-logo-sm')}<b>${h(d.name)}</b></span>
        <span class="fp-fans num">${fmtNum(info.fans || 0)} 粉</span>
      </div>
      <div class="fp-sec">
        <div class="fp-sec-lbl">男女粉丝比例</div>
        ${gs
          ? renderGenderBar(gs)
          : `<div class="fp-note-box">${h(info.fans_portrait_note || '暂无官方性别画像')}</div>`}
      </div>
      <div class="fp-sec">
        <div class="fp-sec-lbl">粉丝画像来源${info.fans_source_note ? `<em>${h(info.fans_source_note)}</em>` : ''}</div>
        ${srcs.length
          ? `<div class="fp-src-list">${srcs.slice(0, 4).map(s => `<div class="fp-src-row">
              <span class="fp-src-name">${h(s.label)}</span>
              <span class="fp-src-track"><i style="width:${Math.max(4, Math.min(100, Number(s.pct || 0)))}%;background:${d.color}"></i></span>
              <span class="fp-src-pct num">${Number(s.pct || 0).toFixed(1)}%${s.count != null ? `<em>(${fmtNum(s.count)})</em>` : ''}</span>
            </div>`).join('')}</div>`
          : '<div class="fp-note-box">暂无粉丝来源明细</div>'}
      </div>
      ${(ageTop || cityTop || extraTags.length) ? `<div class="fp-meta">
        ${ageTop ? `<div><span>年龄</span><b>${h(ageTop)}</b></div>` : ''}
        ${cityTop ? `<div><span>地域</span><b>${h(cityTop)}</b></div>` : ''}
        ${extraTags.length ? `<div><span>特征</span><b>${h(extraTags.join(' · '))}</b></div>` : ''}
      </div>` : ''}
    </div>`;
  }).filter(Boolean);
  if (!cards.length) return '';
  return `<div class="card fp-board-card">
    <div class="card-head" style="flex-wrap:wrap;gap:8px">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <h3 class="card-title">全平台粉丝画像与来源</h3>
        <span class="tag blue">男女比例 · 获粉来源 · 年龄地域</span>
      </div>
      <span class="card-note">全号存量粉丝画像（下方作品表同步标注每条视频男女比与年龄层）</span>
    </div>
    <div class="fp-grid">${cards.join('')}</div>
  </div>`;
}

function fmtVideoGenderCell(r, plat) {
  const mkLine = (tag, gs) => `<div class="lab-g-line">${tag ? `<em>${tag}</em>` : ''}<span class="is-f">女${gs.female_pct}%</span><span class="is-m">男${gs.male_pct}%</span></div>`;
  if (plat === 'all') {
    const lines = [];
    if (r.dGender) lines.push(mkLine('抖', r.dGender));
    if (r.xGender) lines.push(mkLine('红', r.xGender));
    else if (r.v?.xhs && r.xV < 100) lines.push('<div class="lab-g-line"><em>红</em><span class="lab-g-na">&lt;100播</span></div>');
    return lines.length ? `<div class="lab-g-cell">${lines.join('')}</div>` : '<span class="lab-g-na">—</span>';
  }
  if (plat === 'dy') {
    return r.dGender
      ? `<div class="lab-g-cell">${mkLine('', r.dGender)}<span class="fp-gbar fp-gbar-xs"><b class="fp-gbar-f" style="width:${r.dGender.female_pct}%"></b><b class="fp-gbar-m" style="width:${r.dGender.male_pct}%"></b></span></div>`
      : '<span class="lab-g-na">—</span>';
  }
  if (plat === 'xhs') {
    if (r.xGender) {
      return `<div class="lab-g-cell">${mkLine('', r.xGender)}<span class="fp-gbar fp-gbar-xs"><b class="fp-gbar-f" style="width:${r.xGender.female_pct}%"></b><b class="fp-gbar-m" style="width:${r.xGender.male_pct}%"></b></span></div>`;
    }
    return `<span class="lab-g-na" title="小红书单条观看不足100时，官方后台暂不开放受众画像">${r.xV < 100 ? '&lt;100播' : '—'}</span>`;
  }
  return '<span class="lab-g-na" title="微信视频号后台暂未开放单条视频性别画像">未开放</span>';
}

function fmtVideoAgeCell(r, plat) {
  const mkLine = (tag, ag, useFull = false) => `<div class="lab-g-line" title="${h(ag.label || ag.short || '')}">${tag ? `<em>${tag}</em>` : ''}<span class="lab-age-txt">${h(useFull ? (ag.label || ag.short) : (ag.short || ag.label))}</span></div>`;
  if (plat === 'all') {
    const lines = [];
    if (r.dAge) lines.push(mkLine('抖', r.dAge, false));
    if (r.xAge) lines.push(mkLine('红', r.xAge, false));
    else if (r.v?.xhs && r.xV < 100) lines.push('<div class="lab-g-line"><em>红</em><span class="lab-g-na">&lt;100播</span></div>');
    return lines.length ? `<div class="lab-g-cell">${lines.join('')}</div>` : '<span class="lab-g-na">—</span>';
  }
  if (plat === 'dy') {
    return r.dAge ? `<div class="lab-g-cell">${mkLine('', r.dAge, true)}</div>` : '<span class="lab-g-na">—</span>';
  }
  if (plat === 'xhs') {
    if (r.xAge) return `<div class="lab-g-cell">${mkLine('', r.xAge, true)}</div>`;
    return `<span class="lab-g-na" title="小红书单条观看不足100时，官方后台暂不开放年龄画像">${r.xV < 100 ? '&lt;100播' : '—'}</span>`;
  }
  return '<span class="lab-g-na" title="微信视频号后台暂未开放单条视频年龄画像">未开放</span>';
}

function renderLabOverviewBoard(videos, curId) {
  const days = labRange === '7d' ? 7 : (labRange === '30d' ? 30 : 0);
  const nowMs = Date.now();
  const inTimeWindow = dStr => {
    if (!days) return true;
    const s = String(dStr || '').slice(0, 10);
    if (!s) return true;
    const ts = Date.parse(`${s}T00:00:00+08:00`);
    if (!Number.isFinite(ts)) return true;
    return (nowMs - ts) <= (days + 1) * 86400000;
  };

  const social = state.dashboard?.social_platforms || {};
  const accSum = state.dashboard?.account_summary || {};
  const ph = state.dashboard?.platform_health || {};
  const isTextPlat = labBoardPlat === 'gzh' || labBoardPlat === 'x';

  // Normalize rows according to selected platform view (actually switches KPI + chart + table!)
  let rows = [];
  if (isTextPlat) {
    const pData = social[labBoardPlat] || {};
    const rawItems = (pData.items || []).filter(it => inTimeWindow(it.publish_date));
    rows = rawItems.map(it => ({
      isSocial: true,
      id: it.id,
      title: it.title || '未命名',
      publish_date: it.publish_date || '',
      cover_url: it.cover_url || '',
      url: it.url || '',
      sub: it.source || (labBoardPlat === 'gzh' ? '公众号' : 'Twitter'),
      views: Number(it.views || 0),
      viewsKnown: it.views != null,
      likes: Number(it.likes || 0),
      favs: Number(it.favs || 0),
      comments: Number(it.comments || 0),
      shares: Number(it.shares || 0),
      fans: Number(it.net_fans || 0),
      ctr: null,
      statusCls: 'blue',
      statusLabel: labBoardPlat === 'gzh' ? '公众号' : 'Twitter',
    }));
  } else {
    const platMatchedVids = videos.filter(v => {
      if (!inTimeWindow(v.publish_date)) return false;
      if (labBoardPlat === 'dy') return Boolean(v.dy);
      if (labBoardPlat === 'xhs') return Boolean(v.xhs);
      if (labBoardPlat === 'wx') return Boolean(v.wx);
      return true;
    });
    const catNameOf = v => String(v.template || v.topic_category || '未分类').trim() || '未分类';
    const filteredVids = labCat === 'all' ? platMatchedVids : platMatchedVids.filter(v => catNameOf(v) === labCat);
    rows = filteredVids.map(v => {
      const xr = v.xhs || {}, dr = v.dy || {}, wr = v.wx || {};
      const xV = Number(xr.views || 0), dV = Number(dr.plays || 0), wV = Number(wr.plays || 0);
      let views = xV + dV + wV;
      let likes = Number(xr.likes || 0) + Number(dr.likes || 0) + Number(wr.likes || 0);
      let favs = Number(xr.favs || 0) + Number(dr.favs || 0);
      let fans = Number(xr.rise_fans || 0) + Number(dr.net_fans || 0) + Number(wr.follows || 0);
      if (labBoardPlat === 'dy') {
        views = dV; likes = Number(dr.likes || 0); favs = Number(dr.favs || 0); fans = Number(dr.net_fans || 0);
      } else if (labBoardPlat === 'xhs') {
        views = xV; likes = Number(xr.likes || 0); favs = Number(xr.favs || 0); fans = Number(xr.rise_fans || 0);
      } else if (labBoardPlat === 'wx') {
        views = wV; likes = Number(wr.likes || 0); favs = 0; fans = Number(wr.follows || 0);
      }
      const dInter = dV > 0 ? ((Number(dr.likes || 0) + Number(dr.favs || 0) + Number(dr.comments || 0) + Number(dr.shares || 0)) * 100 / dV) : null;
      const wSpread = wr.social_spread_rate_pct != null ? Number(wr.social_spread_rate_pct) : null;
      const allInter = (xV + dV + wV) > 0 ? ((Number(xr.likes || 0) + Number(xr.favs || 0) + Number(dr.likes || 0) + Number(dr.favs || 0) + Number(dr.comments || 0) + Number(dr.shares || 0) + Number(wr.likes || 0) + Number(wr.forwards || 0)) * 100 / (xV + dV + wV)) : null;
      const vd = v.diagnosis || {};
      const vCls = vd.score_status === 'win' ? 'green' : vd.score_status === 'risk' ? 'red' : vd.score_status === 'weak' ? 'amber' : 'blue';
      return {
        isSocial: false,
        v,
        id: v.id,
        title: v.title || '',
        publish_date: v.publish_date || '',
        cover_url: v.cover_url || '',
        sub: `${v.id} · ${v.template || '—'}`,
        xV, dV, wV,
        views,
        viewsKnown: true,
        likes, favs, fans,
        ctr: xr.ctr_pct,
        xGender: xr.gender_summary || xr.extra?.gender_summary || null,
        dGender: dr.gender_summary || dr.extra?.gender_summary || null,
        xAge: xr.age_summary || xr.extra?.age_summary || null,
        dAge: dr.age_summary || dr.extra?.age_summary || null,
        dyInter: dInter != null ? Number(dInter.toFixed(2)) : null,
        wxSpread: wSpread != null ? Number(wSpread.toFixed(2)) : null,
        allInter: allInter != null ? Number(allInter.toFixed(2)) : null,
        statusCls: vCls,
        statusLabel: vd.score_label || '已入库',
      };
    });
  }

  const sumPlays = rows.reduce((a, r) => a + r.views, 0);
  const sumDy = rows.reduce((a, r) => a + (r.dV || 0), 0);
  const sumXhs = rows.reduce((a, r) => a + (r.xV || 0), 0);
  const sumWx = rows.reduce((a, r) => a + (r.wV || 0), 0);
  const sumLikes = rows.reduce((a, r) => a + r.likes, 0);
  const sumFavs = rows.reduce((a, r) => a + r.favs, 0);
  const sumFans = rows.reduce((a, r) => a + r.fans, 0);
  const ctrs = rows.map(r => r.ctr).filter(c => typeof c === 'number' && c > 0);
  const avgCtr = ctrs.length ? (ctrs.reduce((a, b) => a + b, 0) / ctrs.length) : null;
  const dyInters = rows.map(r => r.dyInter).filter(c => typeof c === 'number');
  const avgDyInter = dyInters.length ? (dyInters.reduce((a, b) => a + b, 0) / dyInters.length) : null;
  const wxSpreads = rows.map(r => r.wxSpread).filter(c => typeof c === 'number');
  const avgWxSpread = wxSpreads.length ? (wxSpreads.reduce((a, b) => a + b, 0) / wxSpreads.length) : null;
  const allInterRate = sumPlays > 0 ? ((sumLikes + sumFavs) * 100 / sumPlays) : null;
  const saveLike = sumLikes > 0 ? (sumFavs / sumLikes) : null;
  const fansPer1k = sumPlays > 0 ? (sumFans * 1000 / sumPlays) : null;

  const vidNum = id => Number(String(id || '').replace(/\D+/g, '')) || 0;
  const chrono = [...rows].sort((a, b) => String(a.publish_date).localeCompare(String(b.publish_date)) || (vidNum(a.id) - vidNum(b.id)));
  const maxPlay = Math.max(1, ...chrono.map(r => r.views || r.likes || 0));

  const sorted = [...rows].sort((a, b) => {
    if (labSort === 'views') return b.views - a.views || (b.likes - a.likes);
    if (labSort === 'fans') return b.fans - a.fans || (b.views - a.views);
    if (labSort === 'interact') return (b.likes + b.favs) - (a.likes + a.favs);
    return String(b.publish_date).localeCompare(String(a.publish_date)) || (vidNum(b.id) - vidNum(a.id));
  });

  const rangeTitle = labRange === 'all' ? '全部' : (labRange === '30d' ? '近 30 天' : '近 7 天');
  const platLabels = { all: '全平台', dy: '抖音', xhs: '小红书', wx: '视频号', gzh: '公众号', x: 'Twitter' };
  const platTitle = platLabels[labBoardPlat] || '全平台';
  const playLabel = labBoardPlat === 'gzh' ? '总阅读' : (labBoardPlat === 'xhs' ? '小红书总观看' : (labBoardPlat === 'dy' ? '抖音总播放' : (labBoardPlat === 'x' ? (sumPlays > 0 ? 'Twitter 总曝光' : 'Twitter 总互动') : '全端总播放')));
  const playSub = labBoardPlat === 'all'
    ? `抖 ${compact(sumDy)} · 红 ${compact(sumXhs)}${sumWx ? ` · 视 ${compact(sumWx)}` : ''}`
    : (labBoardPlat === 'gzh'
      ? `账号总粉 ${fmtNum(accSum.gzh?.fans || 0)} · 累计 ${accSum.gzh?.total_posts || rows.length} 篇`
      : (labBoardPlat === 'x'
        ? `账号总粉 ${fmtNum(accSum.x?.fans || 0)} · 累计 ${accSum.x?.total_posts || rows.length} 帖`
        : `${platTitle}粉丝 ${fmtNum(accSum[labBoardPlat]?.fans || 0)}`));

  let kpi5Title = '全端赞藏率';
  let kpi5Val = allInterRate != null ? allInterRate.toFixed(2) + '%' : '—';
  let kpi5Sub = avgCtr != null ? `小红书封面点击率 ${avgCtr.toFixed(1)}%` : `${rows.length} 条统计`;
  let platCol5Head = '封面点击率';
  if (labBoardPlat === 'xhs') {
    kpi5Title = '小红书封面点击率';
    kpi5Val = avgCtr != null ? avgCtr.toFixed(1) + '%' : '—';
    kpi5Sub = `双列入口 · ${ctrs.length} 条有效`;
    platCol5Head = '封面点击率';
  } else if (labBoardPlat === 'dy') {
    kpi5Title = '抖音均互动率';
    kpi5Val = avgDyInter != null ? avgDyInter.toFixed(2) + '%' : '—';
    kpi5Sub = `单列自动播无点击率 · ${dyInters.length} 条`;
    platCol5Head = '互动率';
  } else if (labBoardPlat === 'wx') {
    kpi5Title = '视频号社交扩散率';
    kpi5Val = avgWxSpread != null ? avgWxSpread.toFixed(2) + '%' : '—';
    kpi5Sub = `(转发+小红心)/播 · ${wxSpreads.length} 条`;
    platCol5Head = '扩散率';
  } else if (labBoardPlat === 'gzh') {
    kpi5Title = '公众号粉丝';
    kpi5Val = fmtNum(accSum.gzh?.fans || 0);
    kpi5Sub = `30日净增 ${fmtSigned(accSum.gzh?.delta_30d || 0)} · 7日 ${fmtSigned(accSum.gzh?.delta_7d || 0)}`;
  } else if (labBoardPlat === 'x') {
    kpi5Title = 'Twitter 粉丝';
    kpi5Val = fmtNum(accSum.x?.fans || 0);
    kpi5Sub = state?.config?.twitter_handle || 'Twitter (X)';
  }

  const wxWarnHtml = (labBoardPlat === 'wx' && ph.wx?.status === 'auth_expired' && !rows.length)
    ? `<div class="lab-board-empty">视频号助手当前登录已过期，暂未采回作品数据；在 ego-browser 扫码登录后点顶部「采集数据」即可自动补齐。</div>`
    : '';

  const catBarHtml = (() => {
    if (isTextPlat) return '';
    const baseVids = videos.filter(v => {
      if (!inTimeWindow(v.publish_date)) return false;
      if (labBoardPlat === 'dy') return Boolean(v.dy);
      if (labBoardPlat === 'xhs') return Boolean(v.xhs);
      if (labBoardPlat === 'wx') return Boolean(v.wx);
      return true;
    });
    const counts = new Map();
    baseVids.forEach(v => {
      const c = String(v.template || v.topic_category || '未分类').trim() || '未分类';
      counts.set(c, (counts.get(c) || 0) + 1);
    });
    const order = ['真人口播', '直播切片', 'AI教程'];
    const cats = [...counts.keys()].sort((a, b) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (counts.get(b) - counts.get(a));
    });
    if (cats.length <= 1) return '';
    return `<div class="lab-seg" aria-label="内容分类">
      <button type="button" class="${labCat === 'all' ? 'active' : ''}" data-lab-cat="all">全部分类 (${baseVids.length})</button>
      ${cats.map(c => `<button type="button" class="${labCat === c ? 'active' : ''}" data-lab-cat="${h(c)}">${h(c)} (${counts.get(c)})</button>`).join('')}
    </div>`;
  })();

  return `${renderAccountFansPortraitCard(accSum, labBoardPlat)}<div class="card lab-board-card">
    <div class="card-head" style="flex-wrap:wrap;gap:10px">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <h3 class="card-title">作品数据看板 · ${platTitle}${!isTextPlat && labCat !== 'all' ? ` · ${h(labCat)}` : ''} · ${rangeTitle}</h3>
        <span class="tag blue">${rows.length} 条</span>
      </div>
      <div class="lab-board-controls">
        ${catBarHtml}
        <div class="lab-seg" aria-label="时间范围">
          <button type="button" class="${labRange === 'all' ? 'active' : ''}" data-lab-range="all">全部</button>
          <button type="button" class="${labRange === '30d' ? 'active' : ''}" data-lab-range="30d">近 30 天</button>
          <button type="button" class="${labRange === '7d' ? 'active' : ''}" data-lab-range="7d">近 7 天</button>
        </div>
        <div class="lab-seg" aria-label="平台视角">
          ${['all', 'dy', 'xhs', 'wx', 'gzh', 'x'].map(pk => `<button type="button" class="${labBoardPlat === pk ? 'active' : ''}" data-lab-board-plat="${pk}">${platLabels[pk]}</button>`).join('')}
        </div>
        <div class="lab-seg" aria-label="排序方式">
          <button type="button" class="${labSort === 'date' ? 'active' : ''}" data-lab-sort="date">按时间</button>
          <button type="button" class="${labSort === 'views' ? 'active' : ''}" data-lab-sort="views">按播放</button>
          <button type="button" class="${labSort === 'fans' ? 'active' : ''}" data-lab-sort="fans">按涨粉</button>
          <button type="button" class="${labSort === 'interact' ? 'active' : ''}" data-lab-sort="interact">按赞藏</button>
        </div>
      </div>
    </div>

    <div class="lab-board-kpis">
      <div class="lab-board-kpi"><span>${playLabel}</span><b class="num">${labBoardPlat === 'x' && sumPlays === 0 ? fmtNum(sumLikes + rows.reduce((a, r) => a + r.comments, 0)) : fmtNum(sumPlays)}</b><em>${playSub}</em></div>
      <div class="lab-board-kpi"><span>总点赞</span><b class="num">${fmtNum(sumLikes)}</b><em>均 ${rows.length ? fmtNum(Math.round(sumLikes / rows.length)) : '—'}/条</em></div>
      <div class="lab-board-kpi"><span>总收藏</span><b class="num">${fmtNum(sumFavs)}</b><em>藏赞比 ${saveLike != null ? saveLike.toFixed(2) : '—'}</em></div>
      <div class="lab-board-kpi"><span>作品归因涨粉</span><b class="num">${fmtNum(sumFans)}</b><em>千播涨粉 ${fansPer1k != null ? fansPer1k.toFixed(1) : '—'}</em></div>
      <div class="lab-board-kpi"><span>${kpi5Title}</span><b class="num">${kpi5Val}</b><em>${kpi5Sub}</em></div>
      <div class="lab-board-kpi"><span>篇均表现</span><b class="num">${rows.length && sumPlays > 0 ? fmtNum(Math.round(sumPlays / rows.length)) : '—'}</b><em>单条最高 ${sumPlays > 0 ? compact(maxPlay) : '—'}</em></div>
    </div>

    ${wxWarnHtml}

    ${chrono.length && !wxWarnHtml ? `<div class="lab-board-bars" aria-label="周期作品播放分布">
      ${chrono.map(r => {
        const val = r.views || r.likes || 0;
        const pctH = Math.max(8, Math.round(Math.sqrt(val / maxPlay) * 100));
        const active = !r.isSocial && r.id === curId ? 'is-active' : '';
        return `<button type="button" class="lab-bar-col ${active}" ${r.isSocial ? '' : `data-diag="${h(r.id)}"`} title="${h(r.publish_date)} ${h(r.title)}｜${platTitle} ${fmtNum(val)}">
          <span class="lab-bar-val num">${compact(val)}</span>
          <span class="lab-bar-track"><i style="height:${pctH}%"></i></span>
          <span class="lab-bar-lbl">${h(shortDate(r.publish_date) || r.id)}</span>
        </button>`;
      }).join('')}
    </div>` : ''}

    ${sorted.length ? `<div class="lab-board-tbl-wrap">
      <table class="lab-board-tbl">
        <thead>
          <tr>
            <th>作品</th>
            <th>日期</th>
            ${isTextPlat
              ? `<th class="num-col">${labBoardPlat === 'gzh' ? '阅读' : '查看'}</th><th class="num-col">点赞</th><th class="num-col">${labBoardPlat === 'gzh' ? '收藏' : '回复'}</th><th class="num-col">涨粉</th>`
              : (labBoardPlat === 'all'
                ? `<th class="num-col">全端播放</th><th class="num-col">抖音</th><th class="num-col">小红书</th><th class="num-col">视频号</th><th class="num-col">赞 / 藏</th><th class="num-col">涨粉</th><th>男女比</th><th>年龄层</th>`
                : `<th class="num-col">${platTitle}播放</th><th class="num-col">${platCol5Head}</th><th class="num-col">赞 / 藏</th><th class="num-col">涨粉</th><th>男女比</th><th>年龄层</th>`)}
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          ${sorted.map(r => `<tr class="${!r.isSocial && r.id === curId ? 'is-active' : ''}" ${r.isSocial ? '' : `data-diag="${h(r.id)}"`}>
              <td>
                <div class="lab-tbl-work">
                  ${r.cover_url ? `<img src="${h(r.cover_url)}" alt="">` : '<span class="lab-tbl-cov-empty"></span>'}
                  <div style="min-width:0">
                    <div class="lab-tbl-title">${r.url ? `<a href="${h(r.url)}" target="_blank" rel="noopener">${h(r.title)}</a>` : h(r.title)}</div>
                    <div class="lab-tbl-sub">${h(r.sub)}</div>
                  </div>
                </div>
              </td>
              <td class="num">${h(shortDate(r.publish_date) || '—')}</td>
              ${isTextPlat
                ? `<td class="num-col num"><b>${r.viewsKnown && r.views > 0 ? fmtNum(r.views) : '—'}</b></td>
                   <td class="num-col num">${fmtNum(r.likes)}</td>
                   <td class="num-col num">${labBoardPlat === 'gzh' ? fmtNum(r.favs) : fmtNum(r.comments)}</td>
                   <td class="num-col num">${r.fans ? '+' + fmtNum(r.fans) : '—'}</td>`
                : (labBoardPlat === 'all'
                  ? `<td class="num-col num"><b>${fmtNum(r.views)}</b></td>
                     <td class="num-col num">${r.v?.dy ? fmtNum(r.dV) : '—'}</td>
                     <td class="num-col num">${r.v?.xhs ? fmtNum(r.xV) : '—'}</td>
                     <td class="num-col num">${r.v?.wx ? fmtNum(r.wV) : '—'}</td>
                     <td class="num-col num">${fmtNum(r.likes)} / ${fmtNum(r.favs)}</td>
                     <td class="num-col num">${r.fans ? '+' + fmtNum(r.fans) : '0'}</td>
                     <td class="lab-g-td">${fmtVideoGenderCell(r, 'all')}</td>
                     <td class="lab-age-td">${fmtVideoAgeCell(r, 'all')}</td>`
                  : `<td class="num-col num"><b>${fmtNum(r.views)}</b></td>
                     <td class="num-col num">${labBoardPlat === 'xhs' ? (r.ctr != null ? r.ctr + '%' : '—') : (labBoardPlat === 'dy' ? (r.dyInter != null ? r.dyInter + '%' : '—') : (r.wxSpread != null ? r.wxSpread + '%' : '—'))}</td>
                     <td class="num-col num">${fmtNum(r.likes)} / ${fmtNum(r.favs)}</td>
                     <td class="num-col num">${r.fans ? '+' + fmtNum(r.fans) : '0'}</td>
                     <td class="lab-g-td">${fmtVideoGenderCell(r, labBoardPlat)}</td>
                     <td class="lab-age-td">${fmtVideoAgeCell(r, labBoardPlat)}</td>`)}
              <td><span class="tag tag-xs ${r.statusCls}" title="${h((r.v?.risk_flags || []).join('；') || r.v?.diagnosis?.summary_line || '')}">${h(r.statusLabel)}</span></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>` : ''}
  </div>`;
}

function renderLab() {
  const videos = state.dashboard?.videos || [];
  const bm = state.dashboard?.benchmarks || {};
  const catOf = v => String(v.template || v.topic_category || '未分类').trim() || '未分类';
  const navVideos = (labCat && labCat !== 'all') ? videos.filter(v => catOf(v) === labCat) : videos;
  const activePool = navVideos.length ? navVideos : videos;
  const cur = activePool.find(v => v.id === activeDiagVid) || activePool[0];
  if (!cur) return '<div class="card">暂无已发布作品数据。</div>';

  const xr = cur.xhs || {}, wr = cur.wx || {}, dr = cur.dy || {};
  const diag = cur.diagnosis || { score_status: 'pending', score_label: '待采', summary_line: '', good: [], issues: [], next_actions: [] };
  const d5 = xr.trend?.deltas?.['5']?.delta;
  const totalViews = (xr.views || 0) + (dr.plays || 0) + (wr.plays || 0);
  const ph = state.dashboard?.platform_health || {};
  const isPub = pk => Boolean((cur.published_platforms || []).includes(pk) || cur.platform_ids?.[pk]);
  const missLbl = (pk, unpubTxt) => {
    const st = ph[pk] || {};
    if (st.status === 'auth_expired') return { head: '登录过期', sub: '需重新登录后补采' };
    if (!isPub(pk)) return { head: '未发', sub: unpubTxt };
    if (st.status && st.status !== 'ok') return { head: '采集失败', sub: '本次采集异常待补采' };
    return { head: '待同步', sub: '已发布待下次采集' };
  };

  const tplKey = cur.template && cur.template !== '待标注' ? cur.template : '';
  const bmScope = labBase === 'tpl' && tplKey && bm.by_template?.[tplKey]
    ? bm.by_template[tplKey]
    : (labBase === 'active' && bm.active ? bm.active : (bm.all || {}));
  const scoreCls = diag.score_status === 'win' ? 'green' : diag.score_status === 'risk' ? 'red' : diag.score_status === 'weak' ? 'amber' : 'blue';
  const curHasData = Boolean(cur.xhs || cur.dy || cur.wx);

  const platTabHtml = [
    { id: 'xhs', label: '小红书', cnt: xr.views },
    { id: 'dy', label: '抖音', cnt: dr.plays },
    { id: 'wx', label: '视频号', cnt: wr.plays },
  ].map(p => `<button type="button" class="${labPlat === p.id ? 'active' : ''}" data-lab-plat="${p.id}">
    ${platLogo(p.id, 'plat-logo-sm')}<span>${p.label}</span><span class="lab-plat-cnt">${p.cnt != null ? compact(p.cnt) : (ph[p.id]?.status === 'auth_expired' ? '待登录' : (isPub(p.id) ? '待采' : '未发'))}</span>
  </button>`).join('');

  const platDetailHtml = labPlat === 'xhs' ? renderLabPlatXhs(cur, missLbl('xhs', '本期未发小红书'))
    : labPlat === 'dy' ? renderLabPlatDy(cur, missLbl('dy', '本期未发抖音'))
    : renderLabPlatWx(cur, missLbl('wx', '本期未发视频号'));

  if (labBoardPlat === 'gzh' || labBoardPlat === 'x') {
    return `${renderLabOverviewBoard(videos, cur.id)}`;
  }
  return `${renderLabOverviewBoard(videos, cur.id)}<div class="lab-grid">
    <aside class="vid-nav">
      ${activePool.map(v => {
        const vd = v.diagnosis || {};
        const vHasData = Boolean(v.xhs || v.dy || v.wx);
        const vCls = !vHasData ? 'amber' : (vd.score_status === 'win' ? 'green' : vd.score_status === 'risk' ? 'red' : vd.score_status === 'weak' ? 'amber' : 'blue');
        const vTag = !vHasData ? '待采' : (vd.score_label || '持平');
        return `<button class="vid-nav-btn ${v.id === cur.id ? 'active' : ''}" data-diag="${h(v.id)}">
          ${v.cover_url ? `<img src="${h(v.cover_url)}" alt="">` : '<div style="width:40px;height:53px;border-radius:8px;background:#e5e7eb;flex-shrink:0"></div>'}
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:5px"><b class="vn-id">${h(v.id)}</b><span class="tag tag-xs ${vCls}" title="${h((v.risk_flags || []).join('；') || vd.summary_line || '')}">${h(vTag)}</span>${v.stat_frozen ? '<span class="tag tag-xs">归档</span>' : ''}</div>
            <div class="vn-title">${h(v.title)}</div>
            <div class="vn-sub">${vHasData ? `抖 ${v.dy ? compact(v.dy.plays) : '—'} · 红 ${compact(v.xhs?.views)} · 视 ${compact(v.wx?.plays)}` : `${h(shortDate(v.publish_date) || '近期')} · 待采集`}</div>
          </div>
        </button>`;
      }).join('')}
    </aside>

    <section class="lab-main">
      <div class="card lab-hero">
        <div style="min-width:0;flex:1">
          <div class="lab-hero-meta">
            <span class="tag blue">${h(cur.id)} · ${h(cur.template || '—')}</span>
            <span class="tag ${scoreCls}">${h(diag.score_label)}</span>
            <span class="tag">${cur.stat_frozen ? '7日已冻结' : (curHasData ? '活跃期' : '待采集')}</span>
            ${cur.quadrant ? `<span class="tag">${h(cur.quadrant)}</span>` : ''}
            ${cur.publish_time || cur.publish_date ? `<span class="card-note">${h(cur.publish_time || cur.publish_date)}</span>` : ''}
          </div>
          <h2 class="page-title">${h(cur.title)}</h2>
        </div>
        <div class="lab-hero-kpis">
          <div class="lab-kpi"><span>全端播放</span><b class="num">${curHasData ? fmtNum(totalViews) : '—'}</b></div>
          <div class="lab-kpi"><span>小红书点击</span><b class="num" style="color:${xr.ctr_pct == null ? 'inherit' : (xr.ctr_pct < 3.5 ? 'var(--red)' : 'var(--green)')}">${pct(xr.ctr_pct)}</b></div>
          <div class="lab-kpi"><span>Δ5s 留存</span><b class="num" style="color:${d5 == null ? 'inherit' : (d5 >= 0 ? 'var(--green)' : 'var(--red)')}">${signed(d5)}</b></div>
          <div class="lab-kpi"><span>2s 退出率</span><b class="num" style="color:${xr.exit2s_pct == null ? 'inherit' : (xr.exit2s_pct >= 42 ? 'var(--red)' : 'var(--ink)')}">${pct(xr.exit2s_pct)}</b></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="flex-wrap:wrap">
          <h3 class="card-title">单期诊断与下期指导</h3>
          <span class="card-note">${h(diag.summary_line)}</span>
        </div>
        <div class="lab-diag-grid">
          <div class="lab-diag-col is-good">
            <div class="lab-diag-h">做得好的</div>
            ${diag.good?.length ? `<ul class="lab-diag-list">${diag.good.map(x => `<li>${h(x)}</li>`).join('')}</ul>` : '<div class="lab-diag-empty">暂无明显高于均值的亮点项</div>'}
          </div>
          <div class="lab-diag-col is-issue">
            <div class="lab-diag-h">问题在哪</div>
            ${diag.issues?.length ? `<ul class="lab-diag-list">${diag.issues.map(x => `<li>${h(x)}</li>`).join('')}</ul>` : '<div class="lab-diag-empty">未命中明显短板阈值</div>'}
          </div>
          <div class="lab-diag-col is-next">
            <div class="lab-diag-h">下期改什么</div>
            ${diag.next_actions?.length ? `<ul class="lab-diag-list">${diag.next_actions.map(x => `<li>${h(x)}</li>`).join('')}</ul>` : '<div class="lab-diag-empty">保持当前节奏继续观测</div>'}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="flex-wrap:wrap">
          <h3 class="card-title">三端共有指标对比（当期 vs 往期均值）</h3>
          <div class="lab-seg">
            <button type="button" class="${labBase === 'all' ? 'active' : ''}" data-lab-base="all">全部已发 (${bm.all?.count ?? 0})</button>
            ${tplKey && bm.by_template?.[tplKey] ? `<button type="button" class="${labBase === 'tpl' ? 'active' : ''}" data-lab-base="tpl">同形态 ${h(tplKey)} (${bm.by_template[tplKey].count})</button>` : ''}
            <button type="button" class="${labBase === 'active' ? 'active' : ''}" data-lab-base="active">活跃期 (${bm.active?.count ?? 0})</button>
          </div>
        </div>
        ${renderLabBenchmarkTable(cur, bmScope)}
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div class="lab-plat-tabs">${platTabHtml}</div>
      </div>

      ${platDetailHtml}
    </section>
  </div>`;
}

/* ================= VIEW 5: SPONSOR ENGINE (UNIFIED WHITE POSTER DEFAULT) ================= */
function renderSponsor() {
  const videos = state.dashboard?.videos || [];
  const rep = clientReport || state.client_report || { available: false };
  const denom = Math.max(0.1, 1 - 0.10 - Math.min(60, Math.max(0, quoteRebate)) / 100);
  const gross = Math.round(quoteNet / denom);

  return `<div class="sp-grid">
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">甲方 Brief 一键拆解台</h2>
        <button class="btn btn-sm" data-action="fill-sample-brief">载入豆包 CPE 范例</button>
      </div>
      <textarea id="briefInput" class="brief-box" placeholder="粘贴品牌方合作 Brief、私信邀约或 CPE 结算条款…">${h(briefDraft)}</textarea>
      <div style="margin-top:11px;display:flex;gap:10px;align-items:center">
        <button class="btn btn-accent" data-action="analyze-brief">⚡ 拆红线 · 必问 5 题 · M4 脚本骨架</button>
      </div>

      ${briefResult ? `<div style="margin-top:16px;display:grid;gap:12px">
        <div><span class="tag purple">${h(briefResult.mode)}</span></div>
        <div class="copy-field" style="flex-direction:column;gap:5px;background:var(--red-bg);border-color:rgba(217,48,37,.15)">
          <b class="copy-head" style="color:var(--red)">⛔ 合规红线与禁讲项</b>
          ${briefResult.redlines.map(x => `<div class="copy-list-item">• ${h(x)}</div>`).join('')}
        </div>
        <div style="display:grid;gap:7px">
          <b class="copy-head" style="color:var(--blue)">❓ 签约前必问甲方清单（可直接勾选核对）</b>
          ${briefResult.must_ask.map(x => `<label class="checklist-item"><input type="checkbox"><span>${h(x)}</span></label>`).join('')}
        </div>
        <div class="copy-field" style="flex-direction:column;gap:6px">
          <b class="copy-head" style="color:var(--green)">🎬 成果前置脚本骨架</b>
          ${briefResult.skeleton.map(s => `<div class="copy-list-item"><b>[${h(s.sec)} ${h(s.part)}]</b> ${h(s.guide)}</div>`).join('')}
        </div>
      </div>` : ''}

      <div class="slider-panel">
        <div class="slider-top">
          <div>
            <div class="card-note">蒲公英报备对外建议报价（已含 10% 平台费 + <b id="rebLbl">${quoteRebate}%</b> 返点）</div>
            <div id="quotePrice" class="quote-big num">¥${fmtNum(gross)}</div>
          </div>
          <div style="text-align:right">
            <div class="card-note">目标净到手</div>
            <input id="qNet" type="number" min="200" step="100" value="${quoteNet}" style="width:110px;padding:6px 10px;border:1px solid var(--border-strong);border-radius:9px;font-weight:var(--fw-bold);text-align:right;background:#fff">
          </div>
        </div>
        <input id="qRebate" type="range" min="0" max="45" step="5" value="${quoteRebate}" style="width:100%;accent-color:#2f54eb">
        <div class="slider-scale"><span>0% 直客</span><span>25% 媒介</span><span>30% 常规</span><span>40% 高返</span></div>
      </div>
    </section>

    <section class="card">
      <div class="card-head" style="flex-wrap:wrap">
        <h2 class="card-title">甲方结案数据战报（截图直发 PR）</h2>
        <div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
          <select id="reportVidSel" class="sel-pill" style="padding:5px 28px 5px 11px">
            ${videos.map(v => `<option value="${h(v.id)}" ${v.id === (rep.video_id || reportVid) ? 'selected' : ''}>${h(v.id)} · ${h(cutStr(v.title, 14))}</option>`).join('')}
          </select>
          <button class="btn btn-sm" data-action="toggle-poster">${posterTheme === 'light' ? '切曜石黑金' : '切浅色白金'}</button>
          ${rep.available ? `<button class="btn btn-dark btn-sm" data-copy="${h(rep.share_text)}">复制文案</button>` : ''}
        </div>
      </div>
      ${rep.available ? `<div class="poster ${posterTheme}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
          <span class="tag" style="${posterTheme === 'dark' ? 'background:rgba(255,255,255,.12);color:#fff' : 'background:var(--blue-bg);color:var(--blue)'}">${h(wbSetup.brand_name || '自媒体')} · 品牌投放多端结案凭证</span>
          <span class="poster-meta">${h(rep.publish_date)}</span>
        </div>
        <h3 class="page-title">${h(rep.title)}</h3>
        <div class="poster-kpis">
          <div class="pk-card"><span>全端真实播放</span><b class="num">${fmtNum(rep.total_views)}</b></div>
          <div class="pk-card"><span>25–44岁核心人群</span><b class="num">${pct(rep.age_25_44_pct)}</b></div>
          <div class="pk-card"><span>一线＋海外高消</span><b class="num">${pct(rep.tier1_overseas_pct)}</b></div>
        </div>
        <div class="poster-sec-lbl">核心转化与受众验证（一手平台后台实时数据）：</div>
        <ul class="poster-ul">${(rep.highlights || []).map(x => `<li>${h(x)}</li>`).join('')}</ul>
      </div>` : '<div class="card-note">暂无可用数据</div>'}
    </section>
  </div>`;
}

/* ================= LIVE PRODUCTION MODALS ================= */
let _modalOpenerEl = null;
function openModal(html, cls = '') {
  const dlg = $('modal');
  if (!dlg.open) _modalOpenerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dlg.className = cls ? `modal-dlg ${cls}` : 'modal-dlg';
  dlg.innerHTML = `<div class="modal-box">${html}</div>`;
  dlg.showModal();
}

let confirmResolver = null;
function closeConfirm(result = false) {
  const dlg = $('confirmDlg');
  const resolve = confirmResolver;
  confirmResolver = null;
  if (dlg?.open) dlg.close();
  if (resolve) resolve(Boolean(result));
}

function showConfirm({ title = '请确认', message = '', confirmText = '确定', cancelText = '取消', danger = false } = {}) {
  if (confirmResolver) closeConfirm(false);
  const dlg = $('confirmDlg');
  if (!dlg) return Promise.resolve(false);
  dlg.innerHTML = `
    <div class="modal-box confirm-box">
      <div class="modal-head"><h3>${h(title)}</h3></div>
      <div class="confirm-msg">${h(message)}</div>
      <div class="modal-foot">
        <button type="button" class="btn" data-confirm="0">${h(cancelText)}</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-dark'}" data-confirm="1">${h(confirmText)}</button>
      </div>
    </div>`;
  dlg.showModal();
  $('modalPhoneFrame')?.focus();
  return new Promise(resolve => { confirmResolver = resolve; });
}

function showCollectModal(collectedAt = '') {
  const keys = ['xhs', 'dy', 'wx'];
  const selected = new Set(keys);
  const ph = state?.dashboard?.platform_health || {};
  const statusTag = (k) => {
    const info = ph[k];
    if (!info) return '';
    if (info.status === 'auth_expired') return '<span class="cp-badge is-bad">掉登录</span>';
    if (info.status === 'incomplete') return '<span class="cp-badge is-warn">不完整</span>';
    if (info.status && info.status !== 'ok') return '<span class="cp-badge is-warn">异常</span>';
    if (info.stale) return '<span class="cp-badge is-warn">缓存</span>';
    return '';
  };
  openModal(`
    <div class="modal-head"><h3>采集后台数据</h3><button type="button" class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="confirm-msg">${collectedAt ? `默认全端执行，也可点选或点「仅此」只采集指定平台。\n上次采集：${h(collectedAt)}` : '默认全端执行，也可点选或点「仅此」只采集指定平台。'}</div>
    <div class="collect-plat-head">
      <span>采集平台</span>
      <button type="button" class="cp-all-btn" id="cpSelectAll">全选三端</button>
    </div>
    <div class="collect-plat-grid" id="cpGrid">
      ${keys.map(k => {
        const m = PLAT_META[k] || { name: k, icon: '' };
        return `<div class="cp-item is-checked" data-cp-item="${k}">
          <label class="cp-main">
            <input type="checkbox" value="${k}" checked>
            ${m.icon ? `<img class="cp-ico" src="${m.icon}" alt="">` : ''}
            <span class="cp-name">${h(m.name)}</span>
            ${statusTag(k)}
          </label>
          <button type="button" class="cp-only-btn" data-cp-only="${k}">仅此</button>
        </div>`;
      }).join('')}
    </div>
    <div class="cp-hint" id="cpHint">将顺序采集三端最新后台数据。</div>
    <div class="modal-foot">
      <button type="button" class="btn" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-dark" id="cpConfirmBtn">确认采集</button>
    </div>
  `);

  const dlg = $('modal');
  const grid = $('cpGrid');
  const hint = $('cpHint');
  const allBtn = $('cpSelectAll');
  const confirmBtn = $('cpConfirmBtn');
  if (!grid || !hint || !confirmBtn) return;

  const syncUi = () => {
    const picked = keys.filter(k => selected.has(k));
    grid.querySelectorAll('.cp-item').forEach(el => {
      const k = el.dataset.cpItem;
      const on = selected.has(k);
      el.classList.toggle('is-checked', on);
      const cb = el.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = on;
    });
    if (allBtn) allBtn.disabled = picked.length === keys.length;
    confirmBtn.disabled = picked.length === 0;
    if (picked.length === 0) {
      confirmBtn.textContent = '确认采集';
      hint.textContent = '请至少选择 1 个平台。';
      hint.classList.add('is-warn');
    } else if (picked.length === keys.length) {
      confirmBtn.textContent = '确认采集';
      hint.textContent = '将顺序采集三端最新后台数据。';
      hint.classList.remove('is-warn');
    } else {
      const names = picked.map(k => PLAT_META[k]?.name || k).join(' / ');
      confirmBtn.textContent = picked.length === 1 ? `确认采集（${names}）` : `确认采集（${picked.length} 端）`;
      hint.textContent = `仅采集 ${names}，其余未选平台保留当日既有数据、不重复打开页面。`;
      hint.classList.remove('is-warn');
    }
  };

  grid.addEventListener('change', e => {
    const cb = e.target;
    if (!(cb instanceof HTMLInputElement) || cb.type !== 'checkbox') return;
    if (cb.checked) selected.add(cb.value);
    else selected.delete(cb.value);
    syncUi();
  });
  grid.addEventListener('click', e => {
    const onlyBtn = e.target.closest?.('[data-cp-only]');
    if (!onlyBtn) return;
    e.preventDefault();
    const k = onlyBtn.dataset.cpOnly;
    selected.clear();
    selected.add(k);
    syncUi();
  });
  allBtn?.addEventListener('click', () => {
    keys.forEach(k => selected.add(k));
    syncUi();
  });
  confirmBtn.addEventListener('click', async () => {
    const picked = keys.filter(k => selected.has(k));
    if (!picked.length || metricsRefreshing) return;
    dlg?.close();
    metricsRefreshing = true;
    renderHeader();
    try {
      const body = picked.length === keys.length ? { mode: 'auto' } : { mode: 'auto', only: picked };
      const names = picked.map(k => PLAT_META[k]?.name || k).join(' / ');
      const taskLabel = picked.length === keys.length ? '四端后台数据采集' : `${names}后台数据采集`;
      const res = await post('/api/metrics/refresh', body);
      if (res.task_id) await pollTask(res.task_id, taskLabel);
    } catch (err) {
      toast(err.message || '启动采集失败', 4200, 'error');
    } finally {
      metricsRefreshing = false;
      renderHeader();
    }
  });
  syncUi();
}

function showArchiveModal(ep) {
  const _now = new Date(); const today = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
  openModal(`
    <div class="modal-head"><h3>我已发布 · ${h(ep.video_id)}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="card-note">确认后，本期夹会从 <b>生产中/</b> 真实移入 <b>已发布/</b>，并登记到 video_registry.json（发布日期、平台），之后工作台各处都按「已发布」展示（移夹前自动检查 5 分钟活跃写入与 ChatCut 占用，不触发临时采集）。</div>
    <div class="modal-field"><span>实际发布标题</span><input id="arcTitle" value="${h($('pubTitleIn')?.value || ep.publish_title || ep.short_title)}"></div>
    <div class="modal-field"><span>发布日期</span><input id="arcDate" type="date" value="${today}"></div>
    <div class="modal-field"><span>已发布平台</span>
      <div class="modal-checks">
        <label><input type="checkbox" name="arcPlat" value="xhs" checked>小红书</label>
        <label><input type="checkbox" name="arcPlat" value="dy" checked>抖音</label>
        <label><input type="checkbox" name="arcPlat" value="wx" checked>视频号</label>
      </div>
    </div>
    <div class="modal-field"><span>事后形态归因标签（不限制生产）</span>
      <select id="arcTpl">
        <option value="auto" selected>自动识别（CodeBuddy CLI）</option>
        <option value="M1">M1 · 极简实拍＋字卡</option>
        <option value="M2">M2 · 真人快口播＋功能微剧场</option>
        <option value="M3">M3 · 真人拆解＋贴图/原帖白卡</option>
        <option value="M4">M4 · 真人录屏实操／商单样片</option>
        <option value="M5">M5 · AI 小成品／工作流快讲</option>
      </select>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-archive" data-folder="${h(ep.folder_name)}">确认已发布</button>
    </div>
  `);
}

function schedSlotRowHtml(val = '10:10', canRemove = true) {
  return `<div class="sched-slot-row">
    <input type="time" class="sched-time-in" value="${h(val)}">
    ${canRemove ? '<button type="button" class="btn btn-sm" data-action="rm-sched-slot">移除</button>' : ''}
  </div>`;
}

function showScheduleModal() {
  const sched = state?.metrics_schedule || {};
  const enabled = sched.enabled !== false;
  const aiBrief = sched.ai_brief !== false;
  const times = Array.isArray(sched.times) && sched.times.length ? sched.times : ['10:10', '22:10'];
  const lastRun = sched.last_run_at
    ? `${fmtCheckTime(sched.last_run_at)}（${sched.last_trigger === 'schedule' ? `定时 ${sched.last_slot || ''}` : '手动'} · ${sched.last_status === 'failed' ? '失败' : '成功'}）`
    : '暂无工作台触发记录';
  openModal(`
    <div class="modal-head"><h3>四端自动采集与简报设置</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <label class="sched-toggle">
      <input type="checkbox" id="schedEnabled" ${enabled ? 'checked' : ''}>
      <div><b>开启工作台后台自动采集</b><span>由本地常驻服务（18520）按点自动调起，不消耗 AGY 额度</span></div>
    </label>
    <div class="modal-field">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span>每日采集时间点（24 小时制）</span>
        <div style="display:flex;gap:8px">
          <button type="button" class="link-btn" data-action="reset-sched-defaults">默认 10:10 + 22:10</button>
          <button type="button" class="link-btn" data-action="add-sched-slot">+ 添加时段</button>
        </div>
      </div>
      <div id="schedTimesList" class="sched-slots">
        ${times.map(t => schedSlotRowHtml(t, times.length > 1)).join('')}
      </div>
    </div>
    <label class="sched-toggle">
      <input type="checkbox" id="schedAiBrief" ${aiBrief ? 'checked' : ''}>
      <div><b>采完自动用 CodeBuddy 生成数据简报</b><span>同步更新至大屏右侧「生产动态」简报位（异常时自动兜底规则摘要）</span></div>
    </label>
    <div class="sched-meta-box">
      <div><span>下次预计</span><b>${enabled && sched.next_run?.label ? h(sched.next_run.label) : '已关闭'}</b></div>
      <div><span>最近一次</span><b>${h(lastRun)}</b></div>
      ${sched.last_status === 'failed' && sched.last_error ? `<div class="sched-err">${h(sched.last_error)}</div>` : ''}
      <p>小红书、抖音与视频号数据每日 10:00 齐备，B站深度诊断 12:00 出全；建议 <b>10:10</b> 与 <b>22:10</b> 间隔 12 小时采集。Mac 保持不睡眠且亮屏解锁时，视频号掉登录亦可自动点击续登。</p>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="save-schedule">保存设置</button>
    </div>
  `);
}

function shortcutSlotRowHtml(slot) {
  const combo = shortcutDraft?.bindings?.[slot.id] || '';
  const isRec = recordingScId === slot.id;
  const keyHtml = isRec ? '请按下快捷键…' : renderShortcutCaps(combo);
  return `<div class="sc-row">
    <div class="sc-row-info">
      <b>${h(slot.label)}</b>
      <span>${h(slot.desc)}</span>
    </div>
    <div class="sc-row-ops">
      <button type="button" class="sc-key-btn ${isRec ? 'is-recording' : (!combo ? 'is-empty' : '')}" data-sc-record="${h(slot.id)}">${keyHtml}</button>
      <button type="button" class="btn btn-sm sc-clear-btn" data-sc-clear="${h(slot.id)}" ${!combo && !isRec ? 'disabled' : ''}>清空</button>
    </div>
  </div>`;
}

function buildShortcutsModalHtml() {
  const enabled = shortcutDraft?.enabled !== false;
  const directEnabled = Boolean(shortcutDraft?.directEnabled);
  const tabRows = SHORTCUT_SLOTS.filter(s => s.group === 'tabs').map(shortcutSlotRowHtml).join('');
  const cycleRows = SHORTCUT_SLOTS.filter(s => s.group === 'cycle').map(shortcutSlotRowHtml).join('');
  const subCycleRows = SHORTCUT_SLOTS.filter(s => s.group === 'subcycle').map(shortcutSlotRowHtml).join('');
  const itemCycleRows = SHORTCUT_SLOTS.filter(s => s.group === 'itemcycle').map(shortcutSlotRowHtml).join('');
  const msg = shortcutModalMsg;
  const activeSlot = recordingScId ? SHORTCUT_SLOTS.find(s => s.id === recordingScId) : null;
  const hintText = msg?.text
    || (activeSlot ? `正在录入「${activeSlot.label}」快捷键：请直接按下单键或 Ctrl / Option / Shift 组合键（按 Esc 取消录入）` : '');
  const hintCls = msg?.text ? (msg.tone || '') : '';
  return `
    ${buildSettingsModalHeader()}
    <div class="settings-body">
      <label class="sched-toggle">
        <b>开启标签切换快捷键</b>
        <input type="checkbox" id="scEnabled" ${enabled ? 'checked' : ''}>
      </label>
      ${hintText ? `<div class="sc-hint ${h(hintCls)}">${h(hintText)}</div>` : ''}
      <div class="sc-groups">
        <div class="sc-group">
          <div class="sc-group-head">
            <div class="sc-group-title">一级标签直达</div>
            <label class="sc-group-toggle"><span>${directEnabled ? '已开启' : '已关闭'}</span><input type="checkbox" id="scDirectEnabled" ${directEnabled ? 'checked' : ''}></label>
          </div>
          <div class="sc-list ${directEnabled ? '' : 'is-disabled'}">${tabRows}</div>
        </div>
        <div class="sc-group">
          <div class="sc-group-title">一级标签切换</div>
          <div class="sc-list">${cycleRows}</div>
        </div>
        <div class="sc-group">
          <div class="sc-group-title">二级标签切换</div>
          <div class="sc-list">${subCycleRows}</div>
        </div>
        <div class="sc-group">
          <div class="sc-group-title">上下切换</div>
          <div class="sc-list">${itemCycleRows}</div>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn" data-action="reset-shortcuts" style="margin-right:auto">恢复默认</button>
      <button type="button" class="btn" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-dark" data-action="save-shortcuts">保存设置</button>
    </div>
  `;
}

function renderShortcutsModal() {
  settingsModalTab = 'shortcuts';
  renderSettingsModal();
}

function openShortcutsModal() {
  return openSettingsModal('shortcuts');
}

function showBriefingModal(briefId = '') {
  const briefs = state?.metrics_briefings || [];
  if (!briefs.length) return showScheduleModal();
  if (briefs[0]?.id && briefs[0].id !== seenBriefingId) {
    seenBriefingId = briefs[0].id;
    try { localStorage.setItem('qc_seen_briefing_id', seenBriefingId); } catch {}
    render();
  }
  const cur = (briefId && briefs.find(b => b.id === briefId)) || briefs[0];
  const st = cur.stats || {};
  const cmp = st.comparison || null;
  if (!cmp && !cur.__cmpFetched) {
    cur.__cmpFetched = true;
    fetch('/api/briefings?full=1&limit=14', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        const fullList = data?.briefings;
        if (!Array.isArray(fullList) || !state) return;
        state.metrics_briefings = fullList;
        if ($('modal')?.open && $('modal').querySelector('.brief-kpis')) {
          showBriefingModal(cur.id);
        }
      })
      .catch(() => {});
  }
  const tagCls = cur.level === 'red' ? 'red' : cur.level === 'orange' ? 'amber' : cur.level === 'green' ? 'green' : 'blue';
  const tabsHtml = briefs.length > 1
    ? `<div class="brief-tabs">${briefs.slice(0, 6).map(b => `<button type="button" class="g-pill ${b.id === cur.id ? 'active' : ''}" data-action="switch-briefing" data-brief-id="${h(b.id)}">${h(fmtCheckTime(b.created_at) || b.date)}</button>`).join('')}</div>`
    : '';
  const hiHtml = (cur.highlights || []).length
    ? `<ul class="brief-ul">${cur.highlights.map(x => `<li>${h(x)}</li>`).join('')}</ul>`
    : '';
  let kpisHtml = `
    <div class="brief-kpis">
      <div><span>全平台粉丝</span><b class="num">${fmtNum(st.total_fans)}</b></div>
      <div><span>今日增长</span><b class="num">${fmtSigned(st.today_growth)}</b></div>
      <div><span>近 7 天</span><b class="num">${fmtSigned(st.d7_growth)}</b></div>
      <div><span>红线告警</span><b class="num">${fmtNum(st.alerts_count)}</b></div>
    </div>`;
  let diffHtml = '';
  if (cmp) {
    const fc = cmp.fans || {};
    const pc = cmp.plays || {};
    const hc = cmp.history_context || {};
    const baseDay = cmp.baseline_day || null;
    const primPlay = pc.delta_day != null ? pc.delta_day : null;
    const primPlayLbl = baseDay?.label || '暂无前日基准';
    const primFan = fc.delta_day != null ? fc.delta_day : null;
    const thirdCard = `<div><span>往期日均播放</span><b class="num">${hc.avg_daily_plays != null ? fmtSigned(hc.avg_daily_plays) : '—'}</b><small>${hc.days_count ? `近 ${hc.days_count} 天 · 粉 ${hc.avg_daily_fans != null ? fmtSigned(hc.avg_daily_fans) : '—'}` : '样本积累中'}</small></div>`;
    const staleCnt = (cmp.stale_platforms || []).length;
    const fourthCard = staleCnt > 0
      ? `<div><span>缓存/异常</span><b class="num is-warn">${staleCnt} 端</b><small>${h((cmp.stale_platforms || []).join('、'))}</small></div>`
      : `<div><span>变动作品</span><b class="num">${fmtNum(cmp.changed_count || 0)} 条</b><small>${cmp.unchanged_count ? `无新增 ${cmp.unchanged_count} 条` : '全部有更新'}</small></div>`;
    const fanSub = primFan != null ? `较前日粉 ${fmtSigned(primFan)}` : `今日 ${fmtSigned(st.today_growth)}`;
    kpisHtml = `
      <div class="brief-kpis">
        <div><span>全平台粉丝</span><b class="num">${fmtNum(fc.total ?? st.total_fans)}</b><small>${h(fanSub)}</small></div>
        <div><span>${h(baseDay?.label || '较前日播放')}</span><b class="num">${primPlay != null ? fmtSigned(primPlay) : '—'}</b><small>${h(primPlayLbl)}</small></div>
        ${thirdCard}
        ${fourthCard}
      </div>`;

    const pPlayMap = Object.fromEntries((pc.by_platform || []).map(x => [x.key, x]));
    const platGridHtml = (fc.by_platform || []).map(fp => {
      const pp = pPlayMap[fp.key] || {};
      const isStale = Boolean(fp.stale || pp.stale);
      const pv = pp.delta_day;
      const fv = fp.delta_day;
      return `<div class="brief-plat-cell ${isStale ? 'is-stale' : ''}">
        <span class="brief-plat-name">${h(fp.name)}</span>
        <b class="num">${isStale ? '沿用缓存' : (pv != null ? `${fmtSigned(pv)} 播` : '—')}</b>
        <small class="num">${isStale ? '待补采' : `粉 ${fv != null ? fmtSigned(fv) : '—'}`}</small>
      </div>`;
    }).join('');

    const vidRows = (cmp.videos || []).map(v => {
      if (v.status === 'pending') {
        return `<div class="brief-vrow"><div class="brief-vtop"><b>${h(v.id)}</b><span class="tag blue">待首次采集</span></div><div class="brief-vsub">${h(v.title || '新发布作品')}</div></div>`;
      }
      const dParts = [];
      if (v.delta_day != null) dParts.push(`较前日 ${fmtSigned(v.delta_day)}`);
      const pChanges = (v.platform_deltas || []).filter(p => p.state === 'stale' || p.state === 'new' || (p.delta_day != null && p.delta_day !== 0))
        .map(p => p.state === 'stale' ? `${p.name}缓存` : p.state === 'new' ? `${p.name}新入库` : `${p.name}${fmtSigned(p.delta_day)}`);
      const detailParts = [];
      if (pChanges.length) detailParts.push(pChanges.join('、'));
      if (v.interaction_note) detailParts.push(`互动 ${v.interaction_note}`);
      if ((v.metric_deltas || []).length) detailParts.push(v.metric_deltas.slice(0, 2).join('；'));
      if ((v.vs_history || []).length) detailParts.push(v.vs_history[0]);
      const dvMain = v.delta_day;
      const dCls = dvMain != null && dvMain < 0 ? 'is-neg' : (dvMain != null && dvMain > 0 ? 'is-pos' : '');
      return `<div class="brief-vrow">
        <div class="brief-vtop"><b>${h(v.id)}</b><span class="num brief-vcur">总播 ${fmtNum(v.total_plays)}</span><span class="num brief-vd ${dCls}">${h(dParts.join(' · ') || '无前日基准')}</span></div>
        ${detailParts.length ? `<div class="brief-vsub">${h(detailParts.join(' · '))}</div>` : ''}
      </div>`;
    }).join('');
    const unchangedHtml = cmp.unchanged_count
      ? `<div class="brief-unchanged">其余 ${cmp.unchanged_count} 条作品（${h((cmp.unchanged_ids || []).join('、'))}）较前日无新增变化</div>`
      : '';
    const refText = baseDay?.label || '较前日快照';
    diffHtml = `
      <div class="brief-diff">
        <div class="brief-diff-head"><b>较前日变化</b><span>${h(refText)}</span></div>
        <div class="brief-plat-grid">${platGridHtml}</div>
        ${vidRows ? `<div class="brief-vlist">${vidRows}</div>` : ''}
        ${unchangedHtml}
      </div>`;
  }
  openModal(`
    <div class="modal-head"><h3>四端数据变化简报</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    ${tabsHtml}
    <div class="brief-badges">
      <span class="tag ${tagCls}">${h(cur.generator === 'fallback' ? '规则摘要' : (cur.generator_label || 'CodeBuddy CLI'))}</span>
      <span class="tag">${h(cur.trigger_label || '数据更新')}</span>
      <span class="card-note">${h(cur.collected_at || fmtCheckTime(cur.created_at))}</span>
    </div>
    <div class="brief-h">${h(cur.title || '数据简报')}</div>
    ${kpisHtml}
    ${diffHtml}
    <div class="brief-summary">${h(cur.summary || '')}</div>
    ${hiHtml}
    ${cur.action ? `<div class="brief-action"><b>下一步建议</b><span>${h(cur.action)}</span></div>` : ''}
    ${cur.ai_note ? `<div class="card-note">注：本次模型调用未就绪已自动切换规则摘要（${h(cur.ai_note)}）</div>` : ''}
    <div class="modal-foot">
      <button class="btn" data-action="run-briefing-only" ${briefingRunning ? 'disabled' : ''}>${briefingRunning ? '生成中…' : '重生成简报'}</button>
      <button class="btn btn-dark" data-action="close-modal">知道了</button>
    </div>
  `);
}

function sortedCompareEpisodes() {
  const epNum = ep => Number(ep?.num) || Number(String(ep?.video_id || ep?.folder_name || '').match(/\d+/)?.[0]) || 0;
  return [...allEpisodes()].sort((a, b) => epNum(b) - epNum(a) || String(b.date || '').localeCompare(String(a.date || '')));
}

function renderLinkBmItem(x) {
  const t = x.topic;
  const m = x.m0 || {};
  const title = t.title || m.title || '无标题';
  const hay = [title, m.ref_code, m.author, m.title].filter(Boolean).join(' ').toLowerCase();
  return `<label class="link-bm-item" data-hay="${h(hay)}">
    <input type="checkbox" value="${h(t.id)}">
    ${m.cover_url ? `<img class="link-bm-thumb" src="${h(m.cover_url)}" alt="">` : ''}
    <div class="link-bm-body">
      <div class="link-bm-title" title="${h(title)}">${h(title)}</div>
      <div class="link-bm-meta">
        ${renderRefCodePill(m.ref_code)}
        ${renderAuthorLink(m.author, resolveSafeAuthorUrl(m, buildTokenizedProfileMaps()), 'author-inline-link', { fallback: '选题库', stopProp: true, rawUrl: m.author_url })}
        ${m.metrics?.likes != null ? `<span>赞 ${compact(m.metrics.likes)}</span>` : ''}
      </div>
    </div>
  </label>`;
}

function _episodeOccupiedDateMap() {
  const map = new Map();
  for (const ep of allEpisodes()) {
    const raw = String(ep.publish_date || ep.date_str || '').trim().replace(/\//g, '-').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && !map.has(raw)) {
      map.set(raw, ep.video_id || ep.short_title || '已有任务');
    }
  }
  return map;
}

function _nextFreePublishDate(startStr, occupied) {
  let d = /^\d{4}-\d{2}-\d{2}$/.test(startStr)
    ? new Date(`${startStr}T12:00:00Z`)
    : new Date(Date.now() + 8 * 3600 * 1000);
  for (let i = 0; i < 60; i++) {
    const iso = d.toISOString().slice(0, 10);
    if (!occupied.has(iso)) return iso;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return startStr || new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}


async function showClusterKeywordsModal(force = false) {
  openModal(`
    <div class="modal-head"><h3>AI 归类选题关键词</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="kw-cluster-loading">
      <div class="card-note">正在调用 CodeBuddy CLI 分析关键词…</div>
    </div>
  `);
  let res;
  try {
    res = await post('/api/topics/cluster-keywords', { force: Boolean(force) });
  } catch (err) {
    openModal(`
      <div class="modal-head"><h3>AI 归类选题关键词</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
      <div class="kw-cluster-empty">分析失败：${h(err?.message || String(err))}</div>
      <div class="modal-foot"><button class="btn" data-action="close-modal">关闭</button></div>
    `);
    return;
  }
  const groups = Array.isArray(res?.groups) ? res.groups : [];
  if (!groups.length) {
    const warn = res?.warning ? `<div class="tag tag-xs red">${h(res.warning)}</div>` : '';
    openModal(`
      <div class="modal-head"><h3>AI 归类选题关键词</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
      <div class="kw-cluster-empty">未发现需要合并的关键词（共 ${Number(res?.total_keywords || 0)} 个）${warn ? `<div style="margin-top:8px">${warn}</div>` : ''}</div>
      <div class="modal-foot"><button class="btn btn-dark" data-action="close-modal">知道了</button></div>
    `);
    return;
  }
  const provLabel = res?.provider === 'codebuddy' ? 'CodeBuddy CLI' : '规则归一化';
  openModal(`
    <div class="modal-head">
      <h3>AI 归类选题关键词（${groups.length} 组）</h3>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="tag tag-xs">${h(provLabel)}${res?.cached ? ' · 缓存' : ''}</span>
        <button type="button" class="btn btn-sm" id="reclusterKwBtn">重新分析</button>
        <button class="btn btn-sm" data-action="close-modal">关闭</button>
      </div>
    </div>
    ${res?.warning ? `<div class="tag tag-xs red" style="margin-bottom:10px">${h(res.warning)}</div>` : ''}
    <div class="kw-cluster-list" id="kwClusterList">
      ${groups.map((g, gi) => `
        <div class="kw-cluster-card" data-group-idx="${gi}">
          <div class="kw-cluster-head">
            <label class="kw-cluster-check">
              <input type="checkbox" class="kw-grp-toggle" data-gi="${gi}" checked>
              <span class="kw-cluster-label">标准词</span>
            </label>
            <input type="text" class="kw-canon-input" data-gi="${gi}" value="${h(g.canonical || '')}" maxlength="40">
            <span class="tag tag-xs">${Number(g.total_count || 0)} 条</span>
            ${g.format ? `<span class="tag tag-xs">形式：${h(g.format)}</span>` : ''}
            ${g.reason ? `<span class="tag tag-xs">${h(g.reason)}</span>` : ''}
          </div>
          <div class="kw-cluster-members">
            ${(g.keywords || []).map(kw => {
              const cnt = Number(g.counts?.[kw] || 0);
              return `<label class="kw-member-chip">
                <input type="checkbox" class="kw-member-toggle" data-gi="${gi}" value="${h(kw)}" checked>
                <span>${h(kw)}</span>
                <b>${cnt}</b>
              </label>`;
            }).join('')}
          </div>
        </div>
      `).join('')}
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" id="confirmClusterKwBtn">确认归类</button>
    </div>
  `);
  const reBtn = $('reclusterKwBtn');
  if (reBtn) reBtn.onclick = () => showClusterKeywordsModal(true);
  const confirmBtn = $('confirmClusterKwBtn');
  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      const payloadGroups = [];
      const cards = document.querySelectorAll('#kwClusterList .kw-cluster-card');
      cards.forEach(card => {
        const gi = card.dataset.groupIdx;
        const enabled = card.querySelector(`.kw-grp-toggle[data-gi="${gi}"]`)?.checked;
        if (!enabled) return;
        const canonical = String(card.querySelector(`.kw-canon-input[data-gi="${gi}"]`)?.value || '').trim();
        const kws = [...card.querySelectorAll(`.kw-member-toggle[data-gi="${gi}"]:checked`)].map(el => el.value).filter(Boolean);
        if (canonical && kws.length >= 2) {
          payloadGroups.push({ canonical, keywords: kws });
        }
      });
      if (!payloadGroups.length) return toast('请至少保留一组（不少于 2 个关键词）');
      confirmBtn.disabled = true;
      confirmBtn.textContent = '应用中…';
      try {
        const applied = await post('/api/topics/apply-keyword-groups', { groups: payloadGroups });
        $('modal').close();
        await loadState();
        toast(`已归类 ${Number(applied?.groups_applied || payloadGroups.length)} 组（更新 ${Number(applied?.updated || 0)} 条）`);
      } catch (err) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = '确认归类';
        toast(`归类失败：${err?.message || String(err)}`);
      }
    };
  }
}

function showNewEpModal(preselectKw = '') {
  const occupied = _episodeOccupiedDateMap();
  const defaultPubDate = '';
  const allCtxs = buildTopicContexts();
  // Only show truly upcoming active topics (exclude confirmed/published and 暂缓归档/【不发】)
  const activeTopics = allCtxs
    .map(x => x.topic)
    .filter(t => {
      if (!t || t.decision === 'confirmed' || t.episode_id) return false;
      const title = String(t.title || '');
      const notes = String(t.notes || '');
      if (title.startsWith('【不发】') || notes.includes('【暂缓归档')) return false;
      return true;
    })
    .sort((a, b) => {
      const rank = t => {
        const n = String(t.notes || '');
        if (n.includes('待拍摄')) return 0;
        if (n.includes('已排期')) return 1;
        return 2;
      };
      return rank(a) - rank(b) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

  const allMats = [...(state?.materials || [])].sort((a, b) =>
    (Number(Boolean(b.starred)) - Number(Boolean(a.starred))) || (Number(b.metrics?.likes || 0) - Number(a.metrics?.likes || 0))
  );

  const wantNorm = _normTopicKw(preselectKw);
  const matchedTopic = wantNorm ? activeTopics.find(t => _normTopicKw(t.title) === wantNorm || _normTopicKw(t.keyword) === wantNorm) : null;
  const firstTopic = wantNorm ? matchedTopic : (activeTopics[0] || null);
  const selectedMatIds = new Set();

  const renderMatRows = (q = '') => {
    const kw = String(q || '').trim().toLowerCase();
    const list = (kw
      ? allMats.filter(m => `${m.title || ''} ${m.author || ''} ${m.ref_code || ''} ${(m.hashtags || []).join(' ')}`.toLowerCase().includes(kw))
      : allMats
    ).slice(0, 30);
    if (!list.length) return `<div class="link-bm-empty">未匹配到对标素材，换个关键词试试</div>`;
    return list.map(m => {
      const checked = selectedMatIds.has(m.id) ? ' checked' : '';
      const lk = m.metrics?.likes != null ? `赞 ${compact(m.metrics.likes)}` : '';
      const sv = m.metrics?.saves != null ? `藏 ${compact(m.metrics.saves)}` : '';
      const meta = [m.ref_code, m.author, m.platform, lk, sv].filter(Boolean).join(' · ');
      return `<label class="link-bm-item">
        <input type="checkbox" data-mat-pick="${h(m.id)}" value="${h(m.id)}"${checked}>
        ${m.cover_url ? `<img class="link-bm-thumb" src="${h(m.cover_url)}" alt="">` : ''}
        <div class="link-bm-body">
          <div class="link-bm-title">${h(m.title || '未命名素材')}</div>
          <div class="link-bm-meta">${h(meta)}</div>
        </div>
      </label>`;
    }).join('');
  };

  openModal(`
    <div class="modal-head"><h3>新建视频任务（视频${String(state?.pipeline?.next_num || '').padStart(2, '0')}）</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    ${activeTopics.length ? `<div class="modal-field">
      <span style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span>选择待拍选题（${activeTopics.length}）</span>
        <button type="button" class="btn btn-sm" id="newEpClearTopicBtn">手动填新题</button>
      </span>
      <div class="newep-kw-list" id="newEpKwList">
        ${activeTopics.map(t => {
          const isAct = firstTopic && t.id === firstTopic.id;
          const badgeTxt = String(t.notes || '').includes('已排期') ? '已排期' : '待拍';
          return `<button type="button" class="newep-kw-chip${isAct ? ' active' : ''}" data-newep-topic-id="${h(t.id)}" data-newep-kw="${h(t.title)}"><span>${h(t.title)}</span><b class="is-self">${badgeTxt}</b></button>`;
        }).join('')}
      </div>
    </div>` : ''}
    <div class="modal-field">
      <span>本期选题标题</span>
      <input id="newEpTitle" value="${h(firstTopic?.title || preselectKw || '')}" placeholder="点选上方选题，或直接输入新标题">
    </div>
    <div class="modal-field">
      <span style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span>发布日期（选填）</span>
        <span id="newEpDateWarn" class="tag tag-xs red" style="display:none"></span>
      </span>
      <input id="newEpDate" type="date" value="${h(defaultPubDate)}">
    </div>
    <div class="modal-field">
      <span style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <button type="button" class="btn btn-sm" id="newEpExpandMatBtn">+ 关联对标素材（选填，从 ${allMats.length} 条对标库检索）</button>
        <span style="display:inline-flex;align-items:center;gap:8px">
          <span id="newEpBmCount" class="card-note">已选 0 条</span>
          <button type="button" class="btn btn-sm" id="newEpToggleAllBtn" style="display:none">取消全选</button>
        </span>
      </span>
      <div id="newEpMatPickerWrap" style="display:none;margin-top:6px">
        <input id="newEpMatSearch" class="wb-input" type="search" placeholder="搜对标标题 / 博主名（如：江锵锵、露露、AI），可不选直接建任务">
        <div id="newEpLinkBms" class="link-bm-list" style="margin-top:6px">${renderMatRows('')}</div>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" id="confirmNewEpBtn" data-action="confirm-new-ep">创建任务</button>
    </div>
  `);
  const modalEl = $('modal');
  const listEl = $('newEpLinkBms');
  const searchEl = $('newEpMatSearch');
  const expandMatBtn = $('newEpExpandMatBtn');
  const matPickerWrap = $('newEpMatPickerWrap');
  const countEl = $('newEpBmCount');
  const toggleAllBtn = $('newEpToggleAllBtn');
  const clearTopicBtn = $('newEpClearTopicBtn');
  const titleEl = $('newEpTitle');
  const dateEl = $('newEpDate');
  const warnEl = $('newEpDateWarn');
  const submitBtn = $('confirmNewEpBtn');
  modalEl.dataset.selectedMatIds = '[]';

  expandMatBtn?.addEventListener('click', () => {
    if (!matPickerWrap) return;
    const opening = matPickerWrap.style.display === 'none';
    matPickerWrap.style.display = opening ? 'block' : 'none';
    expandMatBtn.textContent = opening
      ? '▾ 收起对标素材列表'
      : `+ 关联对标素材（选填，从 ${allMats.length} 条对标库检索）`;
    if (opening) searchEl?.focus();
  });

  const syncCount = () => {
    modalEl.dataset.selectedMatIds = JSON.stringify([...selectedMatIds]);
    if (countEl) countEl.textContent = `已选 ${selectedMatIds.size} 条`;
    if (toggleAllBtn) toggleAllBtn.style.display = selectedMatIds.size > 0 ? 'inline-flex' : 'none';
  };
  toggleAllBtn?.addEventListener('click', () => {
    selectedMatIds.clear();
    if (listEl) listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    syncCount();
  });
  clearTopicBtn?.addEventListener('click', () => {
    modalEl?.querySelectorAll('[data-newep-kw]').forEach(b => b.classList.remove('active'));
    if (titleEl) { titleEl.value = ''; titleEl.focus(); }
  });
  const syncDateGuard = () => {
    if (!dateEl || !warnEl || !submitBtn) return;
    const v = dateEl.value.trim().slice(0, 10);
    const hit = occupied.get(v);
    if (hit) {
      warnEl.textContent = `已被 ${hit} 占用`;
      warnEl.style.display = 'inline-flex';
      submitBtn.disabled = true;
    } else {
      warnEl.style.display = 'none';
      submitBtn.disabled = false;
    }
  };
  modalEl?.querySelectorAll('[data-newep-kw]').forEach(btn => {
    btn.addEventListener('click', () => {
      const kw = btn.dataset.newepKw || '';
      modalEl.querySelectorAll('[data-newep-kw]').forEach(b => b.classList.toggle('active', b === btn));
      if (titleEl) titleEl.value = kw;
    });
  });
  listEl?.addEventListener('change', e => {
    const cb = e.target.closest('input[type="checkbox"][data-mat-pick]');
    if (!cb) return;
    if (cb.checked) selectedMatIds.add(cb.value);
    else selectedMatIds.delete(cb.value);
    syncCount();
  });
  searchEl?.addEventListener('input', () => {
    if (listEl) listEl.innerHTML = renderMatRows(searchEl.value);
  });
  dateEl?.addEventListener('input', syncDateGuard);
  dateEl?.addEventListener('change', syncDateGuard);
  syncCount();
  syncDateGuard();
}

function suggestEpisodeForTopic(topic, mat, eps, ctxs) {
  const toBigrams = s => {
    const k = cleanTextKey(s);
    const set = new Set();
    for (let i = 0; i < k.length - 1; i++) set.add(k.slice(i, i + 2));
    return set;
  };
  const srcB = toBigrams(`${topic?.title || ''} ${mat?.title || ''}`);
  if (!srcB.size || !eps.length) return { ep: null, score: 0 };
  let best = { ep: null, score: 0 };
  for (const ep of eps) {
    const linkedTitles = (ctxs || [])
      .filter(x => x.topic.id !== topic?.id && (x.matchedEp?.folder_name === ep.folder_name || x.topic.episode_id === ep.video_id))
      .map(x => `${x.topic.title || ''} ${x.m0?.title || ''}`)
      .join(' ');
    const epB = toBigrams(`${ep.short_title || ''} ${ep.publish_title || ''} ${linkedTitles}`);
    if (!epB.size) continue;
    let hit = 0;
    for (const bg of srcB) if (epB.has(bg)) hit++;
    const score = hit / Math.max(1, Math.min(srcB.size, epB.size));
    if (score > best.score) best = { ep, score };
  }
  return best.score >= 0.35 ? best : { ep: null, score: best.score };
}

function showBindScheduleModal(tid) {
  const allCtxs = buildTopicContexts();
  const ctx = allCtxs.find(x => x.topic.id === tid);
  if (!ctx) return toast('未找到该选题');
  const t = ctx.topic;
  const m = ctx.m0 || {};
  const eps = sortedCompareEpisodes();
  const stageLbl = st => st === 'published' ? '已发布' : st === 'ready' ? '待发布' : '生产中';
  const matched = ctx.matchedEp ? { ep: ctx.matchedEp, score: 1 } : suggestEpisodeForTopic(t, m, eps, allCtxs);
  const autoHit = !ctx.matchedEp && Boolean(matched.ep);
  const defaultEp = matched.ep || eps.find(e => e.stage === 'producing') || eps.find(e => e.stage === 'ready') || eps[0] || null;
  const defaultMode = matched.ep ? 'existing' : 'new';
  const defaultPubDate = '';
  openModal(`
    <div class="modal-head"><h3>${ctx.matchedEp ? '修改任务' : '建任务'}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <input id="bindTopicId" type="hidden" value="${h(tid)}">
    <input id="bindModeVal" type="hidden" value="${defaultMode}">
    <div class="bind-topic-preview">
      ${m.cover_url ? `<img src="${h(m.cover_url)}" alt="">` : ''}
      <div class="bind-topic-preview-body">
        <div class="bind-topic-preview-title">${h(t.title || m.title || '无标题')}</div>
        <div class="bind-topic-preview-meta">
          ${renderRefCodePill(m.ref_code)}
          ${renderAuthorLink(m.author, resolveSafeAuthorUrl(m, buildTokenizedProfileMaps()), 'author-inline-link', { fallback: '选题库', rawUrl: m.author_url })}
          ${m.metrics?.likes != null ? `<span>赞 ${compact(m.metrics.likes)}</span>` : ''}
          ${autoHit ? `<span class="tag tag-xs green">自动识别 · ${h(matched.ep.video_id)}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="bind-mode-tabs">
      <button type="button" class="bind-mode-btn ${defaultMode === 'existing' ? 'active' : ''}" data-bind-mode="existing" ${eps.length ? '' : 'disabled'}>并入已有排期${autoHit ? `（${h(matched.ep.video_id)}）` : ''}</button>
      <button type="button" class="bind-mode-btn ${defaultMode === 'new' ? 'active' : ''}" data-bind-mode="new">新建一期排期</button>
    </div>
    <div id="bindExistingPane" style="display:${defaultMode === 'existing' ? 'grid' : 'none'};gap:8px">
      <div class="modal-field">
        <span>目标期次</span>
        <select id="bindEpSelect">
          ${eps.map(ep => `<option value="${h(ep.video_id)}" ${ep.video_id === defaultEp?.video_id ? 'selected' : ''}>${h(ep.video_id)}（${stageLbl(ep.stage)}）· ${h(ep.short_title || ep.publish_title || ep.folder_name)}${matched.ep?.video_id === ep.video_id && autoHit ? ' · 自动匹配' : ''}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="bindNewPane" style="display:${defaultMode === 'new' ? 'grid' : 'none'};gap:10px">
      <div class="modal-field">
        <span style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <span>新排期选题（视频${String(state?.pipeline?.next_num || '').padStart(2, '0')}）</span>
          <button type="button" class="btn btn-sm" id="bindSetTbdBtn">设为待定</button>
        </span>
        <input id="bindNewEpTitle" value="${h((t.title || m.title || '').slice(0, 40))}" placeholder="选题待定（可留空，后续修改）">
      </div>
      <div class="modal-field"><span>发布日期（选填）</span><input id="bindNewEpDate" type="date" value="${h(defaultPubDate)}"></div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-bind-schedule">确认</button>
    </div>
  `);
  const modalEl = $('modal');
  modalEl?.querySelector('#bindSetTbdBtn')?.addEventListener('click', () => {
    const inp = $('bindNewEpTitle');
    if (inp) { inp.value = '选题待定'; inp.focus(); }
  });
  modalEl?.querySelectorAll('[data-bind-mode]').forEach(b => {
    b.addEventListener('click', () => {
      const mode = b.dataset.bindMode;
      if ($('bindModeVal')) $('bindModeVal').value = mode;
      modalEl.querySelectorAll('[data-bind-mode]').forEach(x => x.classList.toggle('active', x.dataset.bindMode === mode));
      if ($('bindExistingPane')) $('bindExistingPane').style.display = mode === 'existing' ? 'grid' : 'none';
      if ($('bindNewPane')) $('bindNewPane').style.display = mode === 'new' ? 'grid' : 'none';
    });
  });
}

function showLinkBenchmarksModal(epVideoId) {
  const ep = allEpisodes().find(e => e.video_id === epVideoId);
  if (!ep) return toast('未找到该期排期');
  const availCtxs = buildTopicContexts().filter(x => !x.hasLinkedEp && !x.isDoneOrApproved);
  openModal(`
    <div class="modal-head"><h3>关联对标素材 · ${h(ep.video_id)}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <input id="linkBmEpId" type="hidden" value="${h(ep.video_id)}">
    <div class="card-note" style="margin-top:-4px">${h(ep.publish_title || ep.short_title || ep.folder_name)} · 从选题库勾选 1 条或多条素材作为本期对标</div>
    ${availCtxs.length ? `<div class="modal-field">
      <input id="linkBmSearch" placeholder="搜标题、博主或编号…">
    </div>
    <div id="linkBmList" class="link-bm-list">${availCtxs.map(renderLinkBmItem).join('')}</div>` : `<div class="link-bm-empty">选题库暂无未绑定素材，可先去「对标库」把视频加入选题库</div>`}
    <div class="modal-foot">
      <span id="linkBmCount" class="card-note" style="margin-right:auto">已选 0 条</span>
      <button class="btn" data-action="close-modal">取消</button>
      ${availCtxs.length ? `<button class="btn btn-dark" data-action="confirm-link-bms">确认关联</button>` : ''}
    </div>
  `);
  const searchEl = $('linkBmSearch');
  const listEl = $('linkBmList');
  const countEl = $('linkBmCount');
  if (searchEl && listEl) {
    searchEl.addEventListener('input', () => {
      const q = searchEl.value.trim().toLowerCase();
      listEl.querySelectorAll('.link-bm-item').forEach(row => {
        row.style.display = (!q || (row.dataset.hay || '').includes(q)) ? '' : 'none';
      });
    });
  }
  if (listEl && countEl) {
    listEl.addEventListener('change', () => {
      const n = listEl.querySelectorAll('input[type="checkbox"]:checked').length;
      countEl.textContent = `已选 ${n} 条`;
    });
  }
}

function showDealsModal(editId = '') {
  const deals = [...(state?.deals || [])].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || '')) || String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
  );
  const cur = editId ? deals.find(d => d.id === editId) : null;
  const todayStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const modeVal = cur?.mode || 'CPE 效果单';
  const statusVal = cur?.status || '询盘中';
  openModal(`
    <div class="modal-head">
      <h3>${cur ? '编辑商单记录' : '商单询盘与变现记录'}</h3>
      <button class="btn btn-sm" data-action="close-modal">关闭</button>
    </div>
    <input id="dealEditId" type="hidden" value="${h(cur?.id || '')}">
    <div class="deal-grid-2">
      <div class="modal-field"><span>品牌 / 媒介名称</span><input id="dealBrand" placeholder="如：某 AI 办公工具 / XX媒介" value="${h(cur?.brand || '')}"></div>
      <div class="modal-field"><span>日期</span><input id="dealDate" type="date" value="${h(cur?.date || todayStr)}"></div>
    </div>
    <div class="deal-grid-2">
      <div class="modal-field"><span>合作形式</span>
        <select id="dealMode">
          ${['CPE 效果单', '蒲公英报备', '常规商单', '其它合作'].map(m => `<option value="${h(m)}" ${m === modeVal ? 'selected' : ''}>${h(m)}</option>`).join('')}
        </select>
      </div>
      <div class="modal-field"><span>当前状态</span>
        <select id="dealStatus">
          ${['询盘中', '已接单', '已结款', '未成交'].map(s => `<option value="${h(s)}" ${s === statusVal ? 'selected' : ''}>${h(s)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="deal-grid-2">
      <div class="modal-field"><span>对外报价（¥）</span><input id="dealQuote" type="number" min="0" step="100" placeholder="0" value="${cur?.quote ?? ''}"></div>
      <div class="modal-field"><span>净到手 / 预计收入（¥）</span><input id="dealNet" type="number" min="0" step="100" placeholder="0" value="${cur?.net ?? ''}"></div>
    </div>
    <div class="modal-field"><span>备注</span><input id="dealNote" placeholder="可填：结算规则、交付周期、对应视频等" value="${h(cur?.note || '')}"></div>
    <div class="modal-foot" style="padding-top:2px;border-top:0">
      ${cur ? `<button class="btn" data-action="open-deals" style="margin-right:auto">新建下一条</button>` : ''}
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-save-deal">${cur ? '保存修改' : '记一笔'}</button>
    </div>
    ${deals.length ? `<div class="deal-list">${deals.map(d => {
      const cls = d.status === '已结款' ? 'green' : d.status === '已接单' ? 'blue' : d.status === '未成交' ? '' : 'amber';
      return `<div class="deal-row">
        <div class="deal-row-main">
          <div class="deal-row-top">
            <span class="tag tag-xs ${cls}">${h(d.status)}</span>
            <b>${h(d.brand)}</b>
            <span style="color:var(--muted)">${h(d.mode)} · ${h(d.date)}</span>
            ${Number(d.net) > 0 ? `<b class="num" style="color:var(--green)">¥${fmtNum(d.net)}</b>` : ''}
          </div>
          ${d.note ? `<div class="deal-row-sub">${h(d.note)}</div>` : ''}
        </div>
        <div class="deal-row-ops">
          <button class="btn btn-sm" data-edit-deal="${h(d.id)}">编辑</button>
          <button class="btn btn-sm" data-del-deal="${h(d.id)}" data-brand="${h(d.brand)}">删除</button>
        </div>
      </div>`;
    }).join('')}</div>` : ''}
  `);
}

function detectImportTarget(text, fallback = 'material') {
  const t = String(text || '').trim();
  if (!t) return fallback;
  if (/(?:^|\n)\s*(笔记ID|笔记id|笔记链接|笔记标题|笔记封面链接|笔记话题|笔记内容|点赞量|点赞数|收藏量|收藏数|评论量|评论数)\s*[:：]/.test(t)) {
    return 'material';
  }
  if (
    /(?:^|\n)\s*(博主ID|博主id|小红书号|红薯号|博主简介|博主性别|博主头像链接|博主蒲公英链接|蒲公英链接|获赞与收藏|获赞收藏|获赞与收藏数|关注|关注数|粉丝|粉丝数|IP属地|IP地址|博主昵称|博主名称|主页链接|博主链接)\s*[:：]/.test(t)
    || /xiaohongshu\.com\/user\/profile\//i.test(t)
  ) {
    return 'creator';
  }
  if (/xhslink\.com|xiaohongshu\.com\/(?:explore|discovery\/item)\//i.test(t)) {
    return 'material';
  }
  return fallback;
}

function setImportTargetUI(target) {
  impTarget = target === 'creator' ? 'creator' : 'material';
  document.querySelectorAll('#impTargetToggle [data-imp-target]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.impTarget === impTarget);
  });
}

function applyImportScopeChecks(scopes) {
  const wanted = new Set(Array.isArray(scopes) ? scopes : []);
  document.querySelectorAll('input[name="impScopeChk"]').forEach(el => {
    el.checked = wanted.has(el.value);
  });
}

function setImportScopeHint(msg = '', tone = '') {
  const el = $('impScopeHint');
  if (!el) return;
  el.className = `imp-scope-hint${tone ? ' ' + tone : ''}`;
  el.textContent = msg || '';
}

async function runImportScopeClassify(mode = 'local', { force = false } = {}) {
  const inputEl = $('impText');
  const val = (inputEl?.value || '').trim();
  if (!val) {
    impClassifySeq++;
    if (!impScopeManual || force) applyImportScopeChecks([]);
    setImportScopeHint('');
    return;
  }
  if (mode === 'local' && impScopeManual && !force) return;

  const seq = ++impClassifySeq;
  const target = impTargetManual ? impTarget : detectImportTarget(val, impTarget);
  const aiBtn = $('impAiBtn');
  if (mode === 'ai') {
    if (aiBtn) {
      aiBtn.disabled = true;
      aiBtn.textContent = '判别中…';
    }
    setImportScopeHint('AI 语义判别中…');
  }
  try {
    const res = await post('/api/classify/scope', { text: val, mode, target_type: target });
    if (!$('impText') || seq !== impClassifySeq) return;
    if (mode === 'local' && impScopeManual && !force) return;
    const scopes = Array.isArray(res.scopes) ? res.scopes : [];
    applyImportScopeChecks(scopes);
    if (mode === 'ai' && res.ai_connection && state?.ai) {
      state.ai.last_test = res.ai_connection;
      renderHeader();
    }
    if (mode === 'ai' && scopes.length) {
      impScopeManual = true;
    }
    const tone = !res.uncertain && scopes.length ? 'ok' : (res.reason ? 'warn' : '');
    setImportScopeHint(res.reason || '', tone);
  } catch (err) {
    if (mode === 'ai' && $('impText') && seq === impClassifySeq) {
      setImportScopeHint(err.message || 'AI 判别失败，请手动勾选', 'warn');
    }
  } finally {
    if (mode === 'ai' && aiBtn) {
      aiBtn.disabled = false;
      aiBtn.textContent = '✨ AI 判别';
    }
  }
}

function showImportModal() {
  clearTimeout(impClassifyTimer);
  impClassifySeq++;
  impTarget = radarSub === 'creators' ? 'creator' : 'material';
  impTargetManual = false;
  impScopeManual = false;
  openModal(`
    <div class="modal-head"><h3>导入爆款 / 对标账号</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="modal-field">
      <textarea id="impText" rows="8"></textarea>
    </div>
    <div class="modal-scope-row">
      <div class="view-toggle" id="impTargetToggle" role="tablist" aria-label="入库类型">
        <button type="button" class="${impTarget === 'material' ? 'active' : ''}" data-imp-target="material">爆款素材</button>
        <button type="button" class="${impTarget === 'creator' ? 'active' : ''}" data-imp-target="creator">对标账号</button>
      </div>
      <div class="modal-checks" role="group" aria-label="归属分组">
        ${scopeList().map(sc => `<label><input type="checkbox" name="impScopeChk" value="${h(sc)}">${h(sc)}</label>`).join('')}
        <button type="button" class="btn btn-sm imp-ai-btn" id="impAiBtn" data-action="classify-import-ai">✨ AI 判别</button>
      </div>
    </div>
    <div class="imp-scope-hint" id="impScopeHint"></div>
    <div class="modal-foot">
      <button class="btn" data-action="close-modal">取消</button>
      <button class="btn btn-dark" data-action="confirm-smart-import">确认入库</button>
    </div>
  `);
  $('impText')?.focus();
}

const INLINE_PLAYERS = {
  studio: { vid: 'studioVideo', frame: 'phoneFrame', playBtn: 'vidPlayBtn', seek: 'vidSeek', timeEl: 'vidTime', muteBtn: 'vidMuteBtn' },
  bm: { vid: 'bmVideo', frame: 'bmFrame', playBtn: 'bmPlayBtn', seek: 'bmSeek', timeEl: 'bmTime', muteBtn: 'bmMuteBtn' },
  hook: { vid: 'hookVideo', frame: 'hookFrame', playBtn: 'hookPlayBtn', seek: 'hookSeek', timeEl: 'hookTime', muteBtn: 'hookMuteBtn' },
};
let activeVideoModalKey = '';

function bindVideoPlayer({ vid, frame, playBtn, seek, timeEl, muteBtn }) {
  if (!vid || !frame) return () => {};
  const syncUI = () => {
    const playing = !vid.paused && !vid.ended;
    frame.classList.toggle('playing', playing);
    if (playBtn) playBtn.innerHTML = playing ? ICO_PAUSE : ICO_PLAY;
    if (muteBtn) muteBtn.innerHTML = vid.muted ? ICO_MUTE : ICO_VOL;
    if (timeEl) timeEl.textContent = `${fmtSec(vid.currentTime)} / ${fmtSec(vid.duration)}`;
    if (seek && vid.duration) seek.value = String(Math.round((vid.currentTime / vid.duration) * 1000));
  };
  const onMeta = () => {
    if (vid.id === 'hookVideo') {
      vid.playbackRate = hookRate;
      vid.loop = hookLoopOn;
    }
    if (frame.id !== 'phoneFrame' && frame.id !== 'modalPhoneFrame' && vid.videoWidth && vid.videoHeight) {
      frame.style.aspectRatio = `${vid.videoWidth} / ${vid.videoHeight}`;
      frame.classList.toggle('is-landscape', vid.videoWidth > vid.videoHeight);
      frame.classList.toggle('is-square', vid.videoWidth === vid.videoHeight);
    }
    syncUI();
  };
  vid.addEventListener('webkitbeginfullscreen', e => {
    e.preventDefault?.();
    try { vid.webkitExitFullscreen?.(); } catch {}
  });
  vid.addEventListener('loadedmetadata', onMeta);
  vid.addEventListener('timeupdate', syncUI);
  vid.addEventListener('seeking', syncUI);
  vid.addEventListener('seeked', syncUI);
  vid.addEventListener('play', () => {
    if (vid.id === 'bmVideo' || vid.id === 'hookVideo') lastTopicVideoId = vid.id;
    syncUI();
  });
  vid.addEventListener('pause', syncUI);
  vid.addEventListener('ended', syncUI);
  if (vid.readyState >= 1) onMeta();
  else syncUI();
  return syncUI;
}

function bindPlayerByKey(key) {
  const cfg = INLINE_PLAYERS[key];
  if (!cfg) return () => {};
  return bindVideoPlayer({
    vid: $(cfg.vid),
    frame: $(cfg.frame),
    playBtn: $(cfg.playBtn),
    seek: $(cfg.seek),
    timeEl: $(cfg.timeEl),
    muteBtn: $(cfg.muteBtn),
  });
}

function bindInlinePlayers() {
  bindPlayerByKey('studio');
  bindPlayerByKey('bm');
  bindPlayerByKey('hook');
}

function toggleVideoById(vidId) {
  const vid = $(vidId);
  if (vid) { vid.paused ? vid.play().catch(() => {}) : vid.pause(); }
}

function toggleMuteByIds(vidId, btnId) {
  const vid = $(vidId);
  if (!vid) return;
  vid.muted = !vid.muted;
  if ($(btnId)) $(btnId).innerHTML = vid.muted ? ICO_MUTE : ICO_VOL;
}

function syncSafeZoneUI() {
  document.querySelectorAll('.safe-overlay').forEach(el => el.classList.toggle('on', safeZoneOn));
  document.querySelectorAll('[data-action="toggle-safe"]').forEach(btn => {
    btn.classList.toggle('btn-accent', safeZoneOn);
    btn.textContent = safeZoneOn ? '✓ 安全区红线已开' : '⊞ 安全区红线';
  });
}

function syncCoverSafeUI() {
  document.querySelectorAll('.cover-safe-overlay').forEach(el => el.classList.toggle('on', coverSafeOn));
  document.querySelectorAll('[data-action="toggle-cover-safe"]').forEach(btn => {
    btn.classList.toggle('btn-accent', coverSafeOn);
    btn.textContent = coverSafeOn ? '✓ 4:3安全区已开' : '⊞ 4:3安全区';
  });
}

function openVideoModal({ title, videoUrl, poster = '', sourceKey = '', showSafeZone = false, isLandscape = false, forcePlay = false, extraUrl = '', fallbackUrls = [] }) {
  if (!videoUrl) return;
  const dlg = $('videoDlg');
  if (!dlg) return;
  activeVideoModalKey = sourceKey || '';
  const srcCfg = INLINE_PLAYERS[sourceKey];
  const inlineVid = srcCfg ? $(srcCfg.vid) : null;
  const curTime = inlineVid?.currentTime || 0;
  const wasPlaying = forcePlay || Boolean(inlineVid && !inlineVid.paused && !inlineVid.ended);
  const wasMuted = Boolean(inlineVid?.muted);
  if (inlineVid && !inlineVid.paused) inlineVid.pause();

  dlg.innerHTML = `
    <div class="video-dlg-box">
      <div class="modal-head">
        <h3 title="${h(title)}">${h(title)}</h3>
        <div style="display:flex;gap:6px;align-items:center;flex-shrink:0">
          ${isHttpUrl(extraUrl) ? `<a class="btn btn-sm" href="${h(isHttpUrl(extraUrl))}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
          ${showSafeZone ? `<button class="btn btn-sm ${safeZoneOn ? 'btn-accent' : ''}" data-action="toggle-safe">${safeZoneOn ? '✓ 安全区红线已开' : '⊞ 安全区红线'}</button>` : ''}
          <button class="btn btn-sm" data-action="close-video-dlg">关闭</button>
        </div>
      </div>
      <div id="modalPhoneFrame" class="video-dlg-frame ${isLandscape ? 'is-landscape' : ''}" tabindex="-1" data-action="modal-toggle-play">
        <video id="modalVideo" preload="auto" playsinline disablepictureinpicture controlslist="nodownload nofullscreen noremoteplayback" src="${h(videoUrl)}" poster="${h(poster)}"></video>
        ${showSafeZone ? '' : '<button class="vid-play-fab" type="button" data-action="modal-toggle-play" aria-label="播放">▶</button>'}
        ${showSafeZone ? `<div class="safe-overlay ${safeZoneOn ? 'on' : ''}">
          <div class="safe-l"></div><div class="safe-r"></div>
          <div class="safe-t"></div><div class="safe-b"></div>
          <span class="safe-lbl">左右 70px 裁切带 · 顶 220 / 底 1600</span>
        </div>` : ''}
      </div>
      <div class="vid-ctrl">
        <button id="modalPlayBtn" class="vid-btn" type="button" data-action="modal-toggle-play">${ICO_PLAY}</button>
        <input id="modalSeek" class="vid-seek" type="range" min="0" max="1000" value="0">
        <span id="modalTime" class="vid-time">0:00 / 0:00</span>
        <button id="modalMuteBtn" class="vid-btn" type="button" data-action="modal-toggle-mute">${ICO_VOL}</button>
      </div>
    </div>`;
  dlg.showModal();
  $('modalPhoneFrame')?.focus();

  const mv = $('modalVideo');
  let fbIdx = 0;
  mv.addEventListener('error', () => {
    if (!dlg.open || !mv.getAttribute('src')) return;
    if (fbIdx < fallbackUrls.length) {
      const nextUrl = fallbackUrls[fbIdx++];
      mv.src = nextUrl;
      mv.load();
      if (wasPlaying) mv.play().catch(() => {});
      return;
    }
    toast('视频直链暂不可播（可能已失效），可点右上角「原帖 ↗」观看', 3600, 'error');
  });
  const syncUI = bindVideoPlayer({
    vid: mv,
    frame: $('modalPhoneFrame'),
    playBtn: $('modalPlayBtn'),
    seek: $('modalSeek'),
    timeEl: $('modalTime'),
    muteBtn: $('modalMuteBtn'),
  });
  mv.muted = wasMuted;
  const applyInitial = () => {
    const frameEl = $('modalPhoneFrame');
    if (!showSafeZone && mv.videoWidth && mv.videoHeight && frameEl) {
      const isLand = mv.videoWidth > mv.videoHeight;
      frameEl.classList.toggle('is-landscape', isLand);
      frameEl.style.aspectRatio = `${mv.videoWidth} / ${mv.videoHeight}`;
    }
    if (curTime > 0 && (!mv.duration || curTime <= mv.duration)) {
      try { mv.currentTime = curTime; } catch {}
    }
    syncUI();
    if (wasPlaying) mv.play().catch(() => {});
  };
  if (mv.readyState >= 1) applyInitial();
  else mv.addEventListener('loadedmetadata', applyInitial, { once: true });
}

function openStudioVideoModal(ep, opts = {}) {
  if (!ep?.video_url) return;
  const cu = ep.cover_urls || {};
  openVideoModal({
    title: `${ep.video_id} · 视频审核`,
    videoUrl: ep.video_url,
    poster: cu['3x4'] || ep.cover_url || '',
    sourceKey: 'studio',
    showSafeZone: true,
    ...opts,
  });
}

function openBenchmarkVideoModal(bmId, topicId = '', opts = {}) {
  const bms = state?.benchmarks || [];
  const bm = bms.find(b => b.id === bmId) || bms.find(b => b.id === activeBmId);
  if (!bm?.video_url) return;
  const tp = topicId ? (state?.topics || []).find(t => t.id === topicId) : null;
  openVideoModal({
    title: `${tp?.title || bm.title} · 对标原片`,
    videoUrl: bm.video_url,
    poster: bm.cover_url || '',
    sourceKey: 'bm',
    showSafeZone: false,
    isLandscape: Boolean(bm.meta?.width && bm.meta?.height && bm.meta.width > bm.meta.height),
    ...opts,
  });
}

function openMaterialVideoModal(matId) {
  const m = (state?.materials || []).find(x => x.id === matId);
  if (!m) return;
  const { localBm, urls } = materialVideoCandidates(m);
  if (!urls.length) {
    toast('该素材暂无视频直链，请点「原帖 ↗」观看', 3200);
    return;
  }
  openVideoModal({
    title: `${m.title || '对标素材'} · 视频预览`,
    videoUrl: urls[0],
    poster: m.cover_url || '',
    showSafeZone: false,
    isLandscape: Boolean(localBm?.meta?.width && localBm?.meta?.height && localBm.meta.width > localBm.meta.height),
    forcePlay: true,
    extraUrl: m.url || '',
    fallbackUrls: urls.slice(1),
  });
}

function openCompareMyVideo(epKey) {
  const ep = allEpisodes().find(x => `${x.stage}:${x.folder_name}` === epKey);
  if (!ep?.video_url) return;
  openVideoModal({
    title: `${ep.video_id} · 我的成片`,
    videoUrl: ep.video_url,
    poster: ep.cover_urls?.['3x4'] || ep.cover_url || '',
    showSafeZone: false,
    forcePlay: true,
  });
}

function openCompareCardVideo(epKey, bmIdx) {
  const ep = allEpisodes().find(x => `${x.stage}:${x.folder_name}` === epKey);
  if (!ep) return;
  const { items } = buildEpisodeCompareBenchmarks(ep, buildTopicContexts());
  const b = items[Number(bmIdx) || 0];
  const urls = b?.play_urls || [];
  if (!urls.length) return;
  openVideoModal({
    title: `${ep.video_id} · 对标（${b.author}）`,
    videoUrl: urls[0],
    poster: b.cover_url || '',
    showSafeZone: false,
    isLandscape: b.orientation === 'landscape' || (b.width > 0 && b.height > 0 && b.width > b.height),
    forcePlay: true,
    extraUrl: b.source_url || '',
    fallbackUrls: urls.slice(1),
  });
}

let feishuPullItems = [];
async function openFeishuPullModal(ep) {
  if (!ep) return;
  openModal(`
    <div class="modal-head"><h3>从飞书拉取素材 → ${h(ep.video_id)}/拍摄素材</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
    <div class="card-note">正在读取飞书会话近期图片与原画视频文件…</div>
  `);
  try {
    const r = await fetch(`/api/pipeline/feishu-media?stage=${encodeURIComponent(ep.stage)}&folder_name=${encodeURIComponent(ep.folder_name)}&limit=35`, { cache: 'no-store' });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || '读取飞书消息失败');
    feishuPullItems = data.items || [];
    openModal(`
      <div class="modal-head"><h3>从飞书拉取素材 → ${h(ep.video_id)}/拍摄素材</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
      <div class="card-note">已自动过滤工作台发出的成片包；勾选你手机拍好发上来的视频或封面照片，直接原画存入本期 <code>拍摄素材/</code>。</div>
      ${feishuPullItems.length ? `<div class="feishu-pull-list">
        ${feishuPullItems.map((it, idx) => `<label class="feishu-pull-row">
          <input type="checkbox" name="feishuPullChk" value="${idx}" ${it.already_pulled ? '' : (idx < 3 ? '' : '')}>
          <span class="tag ${it.resource_type === 'image' ? 'blue' : 'amber'}">${it.resource_type === 'image' ? '图片' : '文件/视频'}</span>
          <b style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${h(it.filename)}</b>
          ${it.already_pulled ? '<span class="tag green">已拉取</span>' : ''}
          <span class="card-note">${h(it.create_time || '')}</span>
        </label>`).join('')}
      </div>` : `<div class="card-note" style="padding:20px 8px;text-align:center">近期飞书消息里暂无可拉取的图片或视频文件</div>`}
      <div class="modal-foot">
        <button class="btn" data-action="close-modal">取消</button>
        ${feishuPullItems.length ? `<button class="btn btn-dark" data-action="confirm-feishu-pull" data-stage="${h(ep.stage)}" data-folder="${h(ep.folder_name)}">拉入本期 拍摄素材/</button>` : ''}
      </div>
    `);
  } catch (err) {
    openModal(`
      <div class="modal-head"><h3>从飞书拉取素材</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
      <div class="push-err">${h(err.message)}</div>
    `);
  }
}

function closeVideoModal() {
  const dlg = $('videoDlg');
  const mv = $('modalVideo');
  const srcCfg = INLINE_PLAYERS[activeVideoModalKey];
  const inlineVid = srcCfg ? $(srcCfg.vid) : null;
  if (mv && inlineVid) {
    inlineVid.muted = mv.muted;
    const t = mv.currentTime || 0;
    try { if (!inlineVid.duration || t <= inlineVid.duration) inlineVid.currentTime = t; } catch {}
    if ($(srcCfg.muteBtn)) $(srcCfg.muteBtn).innerHTML = inlineVid.muted ? ICO_MUTE : ICO_VOL;
    if ($(srcCfg.timeEl)) $(srcCfg.timeEl).textContent = `${fmtSec(inlineVid.currentTime)} / ${fmtSec(inlineVid.duration)}`;
    if ($(srcCfg.seek) && inlineVid.duration) $(srcCfg.seek).value = String(Math.round((inlineVid.currentTime / inlineVid.duration) * 1000));
  }
  if (mv) {
    mv.pause();
    mv.removeAttribute('src');
    mv.load();
  }
  activeVideoModalKey = '';
  if (dlg) {
    if (dlg.open) dlg.close();
    dlg.innerHTML = '';
  }
}

function humanizePrefillMsg(raw, label = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/setInputFiles|matched 0 elements/i.test(s) && /upload|file|video/i.test(s)) {
    return `${label ? `${label}` : ''}发布页未加载出视频上传框，请重试`;
  }
  if (/page\.goto.*timed out/i.test(s)) {
    return `${label ? `${label}` : ''}发布页打开超时，请检查网络后重试`;
  }
  if (/intercepts pointer events/i.test(s)) {
    return '页面有弹窗或底栏挡住输入框，未能点中';
  }
  if (/focus or selection is outside/i.test(s)) {
    return '未能点中标题输入框，请重试';
  }
  if (/waitForFileChooser.*timed out/i.test(s)) {
    return '没能打开文件选择框，请重试';
  }
  if (/timed out/i.test(s)) {
    return '页面响应超时，请重试';
  }
  return s;
}

function _closePubErrPop() {
  const pop = $('pubErrPop');
  if (pop) pop.remove();
}
function _openPubErrPop(ep) {
  if ($('pubErrPop')) return _closePubErrPop();
  const btn = $('pubErrPopBtn');
  if (!btn || !ep) return;
  const pfMap = ep.prefill_platforms || {};
  const issues = [['xhs', '小红书'], ['dy', '抖音'], ['wx', '视频号'], ['bili', 'B站']]
    .map(([k, lbl]) => ({ k, lbl, r: pfMap[k] }))
    .filter(({ r }) => r && (r.status === 'error' || r.status === 'login_required' || r.status === 'warning' || r.status === 'draft_exists'));
  if (!issues.length) return;
  const pop = document.createElement('div');
  pop.id = 'pubErrPop';
  pop.className = 'pub-err-popover';
  pop.innerHTML = `
    <div class="pub-err-pop-head">
      <span>各端异常详情（${issues.length} 端）</span>
      <button type="button" class="pub-err-pop-close" data-action="close-pub-err-pop">关闭</button>
    </div>
    <div class="pub-err-list">
      ${issues.map(({ k, lbl, r }) => {
        const isWarn = r.status === 'warning' || r.status === 'draft_exists';
        const stLbl = r.status === 'warning' ? '待核' : (r.status === 'draft_exists' ? '跳过' : (r.status === 'login_required' ? '未登录' : '失败'));
        const rawMsg = String(r.message || (Array.isArray(r.warnings) ? r.warnings.join('；') : '') || r.status).trim();
        const msg = humanizePrefillMsg(rawMsg, lbl);
        return `<button type="button" class="pub-err-row ${isWarn ? 'is-warn' : ''}" data-action="retry-prefill-one" data-plat="${k}" title="${h(rawMsg)}">
          <span class="pub-err-row-top"><span>${lbl} · ${stLbl}</span><span class="pub-err-row-act">单独重试</span></span>
          <span>${h(msg)}</span>
        </button>`;
      }).join('')}
    </div>`;
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const popW = popRect.width || 320;
  const popH = popRect.height || 180;
  const left = Math.max(10, Math.min(window.innerWidth - popW - 10, r.right - popW));
  const openUp = r.top > popH + 14;
  pop.style.left = `${left}px`;
  pop.style.top = `${openUp ? r.top - popH - 8 : Math.min(window.innerHeight - popH - 10, r.bottom + 8)}px`;
}

function _closePubTimePop() {
  const pop = $('pubTimePop');
  if (pop) pop.remove();
  const btn = $('pubTimeBtn');
  if (btn) btn.classList.remove('is-open');
}
function _openPubTimePop() {
  if ($('pubTimePop')) return _closePubTimePop();
  const btn = $('pubTimeBtn');
  if (!btn || btn.disabled || !pubSchedDraft) return;
  const [curH, curM] = String(pubSchedDraft.baseTime || '18:30').split(':');
  const pop = document.createElement('div');
  pop.id = 'pubTimePop';
  pop.className = 'pub-time-pop';
  pop.innerHTML = `
    <div class="pub-time-col" data-pt-col="h">
      ${Array.from({ length: 24 }, (_, i) => {
        const s = _pad2(i);
        return `<button type="button" class="pub-time-opt ${s === curH ? 'is-active' : ''}" data-pt-h="${s}">${s}</button>`;
      }).join('')}
    </div>
    <div class="pub-time-col" data-pt-col="m">
      ${Array.from({ length: 60 }, (_, i) => {
        const s = _pad2(i);
        return `<button type="button" class="pub-time-opt ${s === curM ? 'is-active' : ''}" data-pt-m="${s}">${s}</button>`;
      }).join('')}
    </div>`;
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  const popH = 214;
  const popW = 140;
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, r.right - popW));
  const openUp = (window.innerHeight - r.bottom < popH + 12) && (r.top > popH + 12);
  pop.style.left = `${left}px`;
  pop.style.top = `${openUp ? r.top - popH - 6 : r.bottom + 6}px`;
  btn.classList.add('is-open');
  pop.querySelector('[data-pt-col="h"] .is-active')?.scrollIntoView({ block: 'center' });
  pop.querySelector('[data-pt-col="m"] .is-active')?.scrollIntoView({ block: 'center' });
}

function _paintPubSyncBadge(status, epKey = '', errMsg = '') {
  pubMetaState = {
    status,
    epKey: epKey || pubMetaState.epKey,
    dirty: status === 'dirty' || status === 'saving' || status === 'error',
    error: errMsg || '',
  };
  const badge = $('pubSyncState');
  if (!badge) return;
  if (status === 'saving') {
    badge.className = 'sync-badge is-dirty';
    badge.textContent = '保存中…';
    badge.title = '正在自动同步到本地文档';
  } else if (status === 'dirty') {
    badge.className = 'sync-badge is-dirty';
    badge.textContent = '待保存';
    badge.title = '即将自动同步到本地文档';
  } else if (status === 'error') {
    badge.className = 'sync-badge is-err';
    badge.textContent = '同步失败 · 点重试';
    badge.title = errMsg || '自动同步失败，点击重试';
  } else {
    badge.className = 'sync-badge is-synced';
    badge.textContent = '已自动同步';
    badge.title = '改动已自动同步到本地，点击可立即强刷';
  }
}

function markPubMetaDirty(dirty) {
  _paintPubSyncBadge(dirty ? 'dirty' : 'synced');
}

async function flushPubMetaSync({ skipPrediction = true, force = false } = {}) {
  clearTimeout(pubAutoSyncTimer);
  const actEps = activeEpisodes();
  const ep = actEps.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || actEps[0];
  if (!ep) return null;
  const epKey = `${ep.stage}:${ep.folder_name}`;
  if (!force && (!pubMetaState.dirty || pubMetaState.epKey !== epKey)) return null;
  const titleEl = $('pubTitleIn');
  const contentEl = $('pubContentIn');
  const covInEl = $('covTitleIn');
  if (!titleEl && !contentEl && !covInEl) return null;
  const pubTitle = (titleEl ? titleEl.value : (ep.publish_title || ep.short_title || '')).trim();
  if (!pubTitle) {
    _paintPubSyncBadge('error', epKey, '发布标题不能为空');
    return null;
  }
  const { body: pubBody, hashtags: pubTags } = contentEl
    ? splitPubContent(contentEl.value)
    : { body: ep.publish_body || '', hashtags: ep.hashtags || '' };
  const payload = {
    stage: ep.stage,
    folder_name: ep.folder_name,
    title: pubTitle,
    body: pubBody,
    hashtags: pubTags,
    skip_prediction: Boolean(skipPrediction),
  };
  if (covInEl) payload.cover_title = covInEl.value;
  _paintPubSyncBadge('saving', epKey);
  try {
    const res = await post('/api/pipeline/save-meta', payload);
    ep.publish_title = res.publish_title || pubTitle;
    ep.publish_body = res.publish_body ?? pubBody;
    ep.hashtags = res.hashtags ?? pubTags;
    if (covInEl && res.cover_title !== undefined) ep.cover_title = res.cover_title;
    ep.plan_file = res.plan_file || ep.plan_file;
    if ($('pubSyncPlan')) $('pubSyncPlan').textContent = ep.plan_file || '发布文案.md';
    _paintPubSyncBadge('synced', epKey);
    return res;
  } catch (err) {
    _paintPubSyncBadge('error', epKey, err.message);
    throw err;
  }
}

function schedulePubMetaAutoSync() {
  const actEps = activeEpisodes();
  const ep = actEps.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || actEps[0];
  if (!ep) return;
  const epKey = `${ep.stage}:${ep.folder_name}`;
  _paintPubSyncBadge('dirty', epKey);
  clearTimeout(pubAutoSyncTimer);
  pubAutoSyncTimer = setTimeout(() => {
    flushPubMetaSync({ skipPrediction: true }).catch(() => {});
  }, 650);
}

async function _executePrefillTask(curEp, opts) {
  const parsedPub = $('pubContentIn')
    ? splitPubContent($('pubContentIn').value)
    : { body: curEp.publish_body || '', hashtags: curEp.hashtags || '' };
  const pubTitle = $('pubTitleIn')?.value?.trim() || curEp.publish_title || curEp.short_title;
  const pubBody = parsedPub.body;
  const pubTags = parsedPub.hashtags || curEp.hashtags || '';
  pushUI = { folder: curEp.folder_name, status: 'running', text: '正在保存文案…', pct: 4 };
  paintPush();
  try {
    clearTimeout(pubAutoSyncTimer);
    if (pubTitle) {
      const synced = await post('/api/pipeline/save-meta', {
        stage: curEp.stage,
        folder_name: curEp.folder_name,
        title: pubTitle,
        body: pubBody,
        hashtags: pubTags,
        skip_prediction: true,
      });
      curEp.publish_title = synced.publish_title || pubTitle;
      curEp.publish_body = synced.publish_body ?? pubBody;
      curEp.hashtags = synced.hashtags ?? pubTags;
      curEp.plan_file = synced.plan_file || curEp.plan_file;
      if ($('pubSyncPlan')) $('pubSyncPlan').textContent = curEp.plan_file || '发布文案.md';
      _paintPubSyncBadge('synced', `${curEp.stage}:${curEp.folder_name}`);
    }
    pushUI.text = '正在提交预填任务…';
    paintPush();
    const pfBody = {
      stage: curEp.stage,
      folder_name: curEp.folder_name,
      title: pubTitle,
      body: pubBody,
      hashtags: pubTags,
      platforms: opts.plats,
      force_replace: Boolean(opts.forceReplace),
      declaration: opts.declaration || 'personal_opinion',
      xhs_ai_note: opts.xhsAiNote !== false,
      enable_original: opts.enableOriginal !== false,
      wx_hide_location: opts.wxHideLocation !== false,
      bili_partition: opts.biliPartition || '人工智能',
      bili_desc: opts.biliDesc || '',
      schedule_at: opts.scheduleAt || '',
      schedule_jitter: Number(opts.scheduleJitter || 0),
      platform_schedules: opts.platformSchedules || {},
      auto_submit: Boolean(opts.autoSubmit),
      skip_scheduled: opts.skipScheduled !== false,
    };
    let res;
    try {
      res = await post('/api/pipeline/prefill-platforms', pfBody);
    } catch (e) {
      if (!e.canForce) throw e;
      const ok = await showConfirm({
        title: '检测到 5 分钟内刚修改过文件',
        message: `${e.message}\n\n未检测到 ChatCut 占用。确认继续预填？`,
        confirmText: '继续预填',
      });
      if (!ok) { pushUI = null; paintPush(); return; }
      res = await post('/api/pipeline/prefill-platforms', { ...pfBody, force: true });
    }
    await watchPushTask(res.task_id, curEp.folder_name);
  } catch (err) {
    pushUI = { folder: curEp.folder_name, status: 'failed', text: '', pct: 0, error: err.message };
    paintPush();
    toast(`预填失败：${err.message}`, 6000, 'error');
  }
}

async function uploadBenchmarkFile(file, topicId) {
  if (!file) return;
  if (file.size > 300 * 1024 * 1024) throw new Error('视频文件超过 300MB 上限');
  uploadingBm = true;
  render();
  try {
    const url = `/api/dissect/upload?topic_id=${encodeURIComponent(topicId || '')}&filename=${encodeURIComponent(file.name || 'benchmark.mp4')}`;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'X-Workbench-Token': window.WORKBENCH_TOKEN,
        'Content-Type': file.type || 'application/octet-stream'
      },
      body: file
    });
    const saved = await r.json();
    if (!r.ok) throw new Error(saved.error || '上传失败');
    if (topicId) activeTopicId = topicId;
    activeBmId = saved.id || '';
    await loadState();
    toast('对标原片已保存，可点击「⚡ 开始拆解」切出前3秒切片与三帧');
  } finally {
    uploadingBm = false;
    render();
  }
}

function bindDissectDropzone() {
  const dz = $('bmDropzone');
  if (!dz) return;
  dz.addEventListener('dragover', e => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', e => {
    e.preventDefault();
    dz.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadBenchmarkFile(file, dz.dataset.uploadTopic || '').catch(err => toast(err.message, 4200, 'error'));
  });
}

function bindHeroTilt() {
  const stage = document.querySelector('.cover-stage');
  const card = stage?.querySelector('.cover-tilt');
  if (!stage || !card) return;
  let tiltRaf = 0;
  let lastTiltEvt = null;
  stage.addEventListener('pointermove', e => {
    lastTiltEvt = e;
    if (tiltRaf) return;
    tiltRaf = requestAnimationFrame(() => {
      tiltRaf = 0;
      const ev = lastTiltEvt;
      if (!ev) return;
      const r = card.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const nx = Math.max(-1, Math.min(1, ((ev.clientX - r.left) / r.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((ev.clientY - r.top) / r.height - 0.5) * 2));
      card.classList.add('is-tracking');
      card.style.setProperty('--ry', `${(nx * 6).toFixed(2)}deg`);
      card.style.setProperty('--rx', `${(-ny * 5).toFixed(2)}deg`);
      card.style.setProperty('--gx', `${(50 + nx * 32).toFixed(1)}%`);
      card.style.setProperty('--gy', `${(50 + ny * 32).toFixed(1)}%`);
    });
  });
  stage.addEventListener('pointerleave', () => {
    card.classList.remove('is-tracking');
    card.style.removeProperty('--ry');
    card.style.removeProperty('--rx');
    card.style.removeProperty('--gx');
    card.style.removeProperty('--gy');
  });
}

function switchTab(nextTab, { skipRender = false } = {}) {
  if (!TABS.some(t => t.id === nextTab)) return false;
  tab = nextTab;
  saveUIState();
  window.scrollTo(0, 0);
  if (!skipRender) {
    if (state) render();
    else renderHeader();
  }
  return true;
}

function syncBackToTop() {
  const btn = $('backToTopBtn');
  if (!btn) return;
  const show = (window.scrollY || document.documentElement.scrollTop || 0) > 120;
  btn.classList.toggle('is-visible', show);
  btn.setAttribute('aria-hidden', show ? 'false' : 'true');
  btn.tabIndex = show ? 0 : -1;
}

function render() {
  if (!state) return;
  const prevArtPhoneScroll = tab === 'articles' ? ($('artPhoneScroll')?.scrollTop || 0) : 0;
  const prevArtMdScroll = tab === 'articles' ? ($('artMdIn')?.scrollTop || 0) : 0;
  const prevArtNavScroll = tab === 'articles' ? ($('artNavList')?.scrollTop || 0) : 0;
  const prevArtKey = tab === 'articles' ? activeArticleKey : '';
  saveUIState();
  renderHeader();
  const studioFits = tab === 'studio' && activeEpisodes().length > 0;
  const artFits = tab === 'articles' && Boolean((articlesData?.drafts?.length || 0) + (articlesData?.scheduled?.length || 0));
  $('app').className = (tab === 'overview' || studioFits || artFits) ? 'canvas fit-screen' : 'canvas';
  const views = {
    overview: renderOverview,
    benchmarks: renderBenchmarks,
    topics: renderTopics,
    studio: renderStudio,
    articles: renderArticleStudio,
    lab: renderLab,
    sponsor: renderSponsor
  };
  $('app').innerHTML = (views[tab] || renderOverview)();
  if (tab === 'articles') {
    if ($('artNavList') && prevArtNavScroll > 0) $('artNavList').scrollTop = prevArtNavScroll;
    if (prevArtKey && prevArtKey === activeArticleKey) {
      if ($('artPhoneScroll') && prevArtPhoneScroll > 0) $('artPhoneScroll').scrollTop = prevArtPhoneScroll;
      if ($('artMdIn') && prevArtMdScroll > 0) $('artMdIn').scrollTop = prevArtMdScroll;
    }
  }
  bindHeroTilt();
  bindInlinePlayers();
  bindCoverFits($('app'));
  bindDissectDropzone();
  if (tab === 'topics' && topicSub === 'compare') {
    requestAnimationFrame(drawCompareArrows);
    hydrateCompareMyDurations();
  }
  syncBackToTop();
}

document.addEventListener('click', async e => {
  const zoom = e.target.closest('[data-zoom]');
  if (zoom) {
    const lb = $('lightbox');
    if (zoom.dataset.safe4x3 === '1') {
      lb.innerHTML = `<div class="lb-safe-wrap">
        <div class="lb-safe-bar">
          <span class="lb-safe-title">${h(zoom.dataset.cap || '16:9 封面')}</span>
          <div class="lb-safe-actions">
            <button type="button" class="btn btn-sm ${coverSafeOn ? 'btn-accent' : ''}" data-action="toggle-cover-safe">${coverSafeOn ? '✓ 4:3安全区已开' : '⊞ 4:3安全区'}</button>
            <button type="button" class="btn btn-sm" data-action="close-lightbox">关闭</button>
          </div>
        </div>
        <div class="lb-safe-stage">
          <img src="${h(zoom.dataset.zoom)}" alt="">
          <div class="cover-safe-overlay ${coverSafeOn ? 'on' : ''}">
            <div class="csafe-l"></div><div class="csafe-r"></div>
            <span class="csafe-lbl">居中 4:3 安全区 · 左右各裁 240px（12.5%）</span>
          </div>
        </div>
      </div>`;
    } else {
      lb.innerHTML = `<img src="${h(zoom.dataset.zoom)}" alt="">`;
    }
    lb.showModal();
    return;
  }
  const ptOpt = e.target.closest('[data-pt-h], [data-pt-m]');
  if (ptOpt && pubSchedDraft) {
    const [curH, curM] = String(pubSchedDraft.baseTime || '18:30').split(':');
    const nextH = ptOpt.dataset.ptH ?? curH;
    const nextM = ptOpt.dataset.ptM ?? curM;
    const nextTime = `${nextH}:${nextM}`;
    if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(nextTime)) {
      pubSchedDraft.baseTime = nextTime;
      if ($('pubTimeTxt')) $('pubTimeTxt').textContent = nextTime;
      const col = ptOpt.closest('.pub-time-col');
      col?.querySelectorAll('.pub-time-opt').forEach(el => el.classList.toggle('is-active', el === ptOpt));
      const actEps = activeEpisodes();
      const curEp = actEps.find(x => `${x.stage}:${x.folder_name}` === pubSchedDraft.epKey) || actEps[0];
      ensurePubSchedDraft(curEp, true);
      _paintPubSchedTiles();
      persistPubSettingsPatch({ publish_schedule_time: nextTime }, true);
    }
    return;
  }
  if ($('pubErrPop') && !e.target.closest('#pubErrPop') && !e.target.closest('#pubErrPopBtn')) {
    _closePubErrPop();
  }
  if ($('pubTimePop') && !e.target.closest('#pubTimePop') && !e.target.closest('#pubTimeBtn')) {
    _closePubTimePop();
  }
  const platTile = e.target.closest('[data-plat-tile]');
  if (platTile && !e.target.closest('input') && !e.target.closest('label') && !e.target.closest('button')) {
    const cb = platTile.querySelector('input[data-pub-plat]');
    if (cb) {
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return;
  }
  const jumpStudio = e.target.closest('[data-jump-studio]');
  if (jumpStudio) {
    if (pubMetaState.dirty) await flushPubMetaSync({ skipPrediction: true }).catch(() => {});
    if (jumpStudio.dataset.jumpStudio) studioEpKey = jumpStudio.dataset.jumpStudio;
    return switchTab('studio');
  }
  const jumpBm = e.target.closest('[data-jump-bm]');
  if (jumpBm) {
    const targetSub = jumpBm.dataset.jumpBm;
    radarSub = ['creators', 'study'].includes(targetSub) ? targetSub : 'gallery';
    return switchTab('benchmarks');
  }
  const jumpLab = e.target.closest('[data-jump-lab]');
  if (jumpLab) {
    if (jumpLab.dataset.jumpLab) activeDiagVid = jumpLab.dataset.jumpLab;
    return switchTab('lab');
  }
  const jumpTopic = e.target.closest('[data-jump-topic]');
  if (jumpTopic) {
    const tid = jumpTopic.dataset.jumpTopic;
    if (tid) {
      activeTopicId = tid;
      const ctx = buildTopicContexts().find(x => x.topic.id === tid);
      topicSub = ctx?.isDoneOrApproved ? 'compare' : 'library';
    }
    return switchTab('topics');
  }
  const xhsSearchLink = e.target.closest('a[data-xhs-search]');
  if (xhsSearchLink) {
    e.preventDefault();
    const waitMs = XHS_SEARCH_COOLDOWN_MS - (Date.now() - lastXhsSearchAt);
    if (waitMs > 0) {
      const sec = Math.max(1, Math.ceil(waitMs / 1000));
      toast(`防风控冷却中（${sec} 秒后再搜）；已有链接建议优先点「原帖 ↗」`, 2600);
      return;
    }
    const targetUrl = xhsSearchLink.getAttribute('href');
    if (!targetUrl || targetUrl === '#') return;
    lastXhsSearchAt = Date.now();
    let reused = false;
    if (xhsSearchWin && !xhsSearchWin.closed) {
      try {
        xhsSearchWin.location.href = targetUrl;
        xhsSearchWin.focus();
        reused = true;
      } catch {}
    }
    if (!reused) {
      const win = window.open(targetUrl, 'qc_xhs_search');
      if (win) {
        try { win.opener = null; } catch {}
        try { win.focus(); } catch {}
        xhsSearchWin = win;
      }
    }
    return;
  }
  const ccDel = e.target.closest('[data-cc-del-session]');
  const ccPick = !ccDel ? e.target.closest('[data-cc-pick-session]') : null;
  if (ccPick) {
    const cid = ccPick.dataset.ccPickSession;
    if (cid && cid !== activeCocreateId) {
      if (ccDirty) ccFlushSave(true).catch(() => {});
      activeCocreateId = cid;
      ccFollowupDraft = '';
      saveUIState();
      render();
    }
    return;
  }
  const ccAng = e.target.closest('[data-cc-angle]');
  if (ccAng) {
    const cur = ccGetActive();
    if (cur) {
      cur.selected_angle_id = ccAng.dataset.ccAngle;
      ccDirty = true;
      ccFlushSave(true).then(() => { render(); toast('已锁定该独特观点'); }).catch(err => toast(err.message, 4200, 'error'));
    }
    return;
  }
  const btn = e.target.closest('button, tr[data-diag]');
    const clickAct = e.target.closest('[data-action]')?.dataset?.action;
    if (!btn && (clickAct === 'toggle-play' || clickAct === 'bm-toggle-play' || clickAct === 'hook-toggle-play' || clickAct === 'modal-toggle-play')) {
      const vidMap = {
        'toggle-play': 'studioVideo',
        'bm-toggle-play': 'bmVideo',
        'hook-toggle-play': 'hookVideo',
        'modal-toggle-play': 'modalVideo',
      };
      toggleVideoById(vidMap[clickAct]);
      return;
    }
    if (!btn) return;
  try {
    if (btn.id === 'refreshBtn') { await loadState(); return toast('已同步最新本地数据'); }
    if (btn.dataset.deleteEmptyEp) {
      const fname = btn.dataset.deleteEmptyEp;
      const st = btn.dataset.stage || 'producing';
      const vid = btn.dataset.vid || fname;
      if (!(await showConfirm({
        title: `删除空任务 · ${vid}`,
        message: `确认删除刚创建的空任务「${fname}」？\n仅删除本地「生产中」中尚未放入内容的空文件夹；关联选题会自动退回选题库。`,
        confirmText: '确认删除',
        danger: true,
      }))) return;
      await post('/api/pipeline/delete-empty', { stage: st, folder_name: fname });
      if (prepEpKey === `${st}:${fname}`) prepEpKey = '';
      await loadState();
      return toast(`已删除空任务：${vid}（关联选题已退回选题库）`);
    }
    if (btn.dataset.scRecord) {
      if (!shortcutDraft) return;
      const sid = btn.dataset.scRecord;
      recordingScId = recordingScId === sid ? '' : sid;
      shortcutModalMsg = recordingScId ? null : { tone: '', text: '已取消按键录入' };
      renderShortcutsModal();
      if (recordingScId) $('modal')?.querySelector('.sc-key-btn.is-recording')?.focus();
      return;
    }
    if (btn.dataset.scClear) {
      if (!shortcutDraft) return;
      const sid = btn.dataset.scClear;
      shortcutDraft.bindings[sid] = '';
      if (recordingScId === sid) recordingScId = '';
      const slot = SHORTCUT_SLOTS.find(s => s.id === sid);
      shortcutModalMsg = { tone: 'ok', text: `已清空「${slot?.label || sid}」快捷键` };
      renderShortcutsModal();
      return;
    }
    if (btn.dataset.tab) { return switchTab(btn.dataset.tab); }
    if (btn.dataset.heroEp) { heroEpId = btn.dataset.heroEp; saveUIState(); return render(); }
    if (btn.dataset.studioEp) {
      if (pubMetaState.dirty) await flushPubMetaSync({ skipPrediction: true }).catch(() => {});
      studioEpKey = btn.dataset.studioEp;
      saveUIState();
      return render();
    }
    if (btn.dataset.rsub) { radarSub = btn.dataset.rsub; return render(); }
    if (btn.dataset.impTarget) {
      impTargetManual = true;
      setImportTargetUI(btn.dataset.impTarget);
      if (!impScopeManual && $('impText')?.value?.trim()) runImportScopeClassify('local');
      return;
    }
    if (btn.dataset.rscope) { radarScope = btn.dataset.rscope; radarPage = 1; return render(); }
    if (btn.dataset.sscope) { studyScope = btn.dataset.sscope; studyPage = 1; return render(); }
    if (btn.dataset.cscope) { creatorScope = btn.dataset.cscope; creatorPage = 1; return render(); }
    if (btn.dataset.matScope) {
      const cur = (state.materials || []).find(x => x.id === btn.dataset.matScope);
      if (!cur) return;
      const nextList = nextScopesAfterClick(itemScopes(cur), btn.dataset.scopeVal);
      await post('/api/materials/update', { id: cur.id, patch: { account_scope: nextList[0], account_scopes: nextList } });
      await loadState();
      return toast(`已更新归属：${nextList.join(' + ')}`);
    }
    if (btn.dataset.crScope) {
      const cur = (state.creators || []).find(x => x.id === btn.dataset.crScope);
      if (!cur) return;
      const nextList = nextScopesAfterClick(itemScopes(cur), btn.dataset.scopeVal);
      await post('/api/creators/scope', { id: cur.id, account_scope: nextList[0], account_scopes: nextList });
      await loadState();
      return toast(`已更新归属：${nextList.join(' + ')}`);
    }
    if (btn.dataset.prepJump) {
      prepEpKey = btn.dataset.prepJump;
      topicSub = 'cocreate';
      saveUIState();
      return render();
    }
    if (btn.dataset.prepEp) {
      prepEpKey = btn.dataset.prepEp;
      saveUIState();
      return render();
    }
    if (btn.dataset.prepToggleRaw) {
      prepPlanRawOn = !prepPlanRawOn;
      return render();
    }
    if (btn.dataset.prepCopyExtra != null) {
      const cached = prepDocsCache.get(prepEpKey);
      const ex = splitScriptDoc(cached?.['口播稿.md'] || '').extras[Number(btn.dataset.prepCopyExtra)];
      if (!ex?.body) return toast('当前板块为空');
      await navigator.clipboard.writeText(ex.body.replace(/^```(?:text|markdown|md)?\n|\n```$/g, '').trim());
      return toast(`已复制「${ex.title}」`);
    }
    if (btn.dataset.prepFinder) {
      const [st, ...rest] = btn.dataset.prepFinder.split(':');
      const fn = rest.join(':');
      await post('/api/pipeline/open', { stage: st, folder_name: fn });
      return;
    }
    if (btn.dataset.prepCopy) {
      if (btn.dataset.prepCopy === 'agy') {
        const ep = activeEpisodes().find(x => `${x.stage}:${x.folder_name}` === prepEpKey);
        if (!ep) return;
        const promptTxt = `继续推进 ${ep.video_id}《${ep.publish_title || ep.short_title || ep.folder_name}》（目录：${ep.path || `生产中/${ep.folder_name}/`}，当前状态：${ep.step_label || '生产中'}）。先读期夹内 策划方案.md 和 口播稿.md，再按我接下来的需求处理。`;
        await navigator.clipboard.writeText(promptTxt);
        return toast(`已复制 ${ep.video_id} 上下文给 AGY`);
      }
      const cached = prepDocsCache.get(prepEpKey);
      const txt = btn.dataset.prepCopy === 'script'
        ? splitScriptDoc(cached?.['口播稿.md'] || '').mainText
        : (cached?.[btn.dataset.prepCopy] || '');
      if (!txt) return toast('当前内容为空');
      await navigator.clipboard.writeText(txt);
      return toast('已复制本期口播稿');
    }
    if (btn.dataset.prepSave) {
      const dname = btn.dataset.prepSave;
      const [st, ...rest] = prepEpKey.split(':');
      const fn = rest.join(':');
      const cached = prepDocsCache.get(prepEpKey);
      if (!cached) return;
      btn.disabled = true;
      btn.textContent = '同步中…';
      try {
        await post('/api/pipeline/save-doc', { stage: st, folder_name: fn, doc: dname, content: cached[dname] || '' });
        const ds = prepDocsDirty.get(prepEpKey);
        if (ds) ds.delete(dname);
        btn.classList.remove('btn-accent');
        btn.textContent = dname === '口播稿.md' ? '已同步本地' : '已保存';
        toast(`已同步到本地：${dname}`);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = dname === '口播稿.md' ? '保存同步到本地' : '保存同步';
        toast(`保存失败：${err?.message || String(err)}`, 3600, 'error');
      }
      return;
    }
    if (btn.dataset.tsub) { topicSub = btn.dataset.tsub; topicLibScope = 'all'; saveUIState(); return render(); }
    if (btn.dataset.ccDelSession) {
      const cid = btn.dataset.ccDelSession;
      const ok = await showConfirm({ title: '删除共创会话', message: '确认删除该共创会话及草稿吗？（不影响选题池和已立项期夹）', confirmText: '删除', danger: true });
      if (!ok) return;
      await post('/api/cocreate/delete', { id: cid });
      if (activeCocreateId === cid) activeCocreateId = '';
      await loadState();
      return toast('已删除共创会话');
    }
    if (btn.dataset.ccStartTopic) {
      const tid = btn.dataset.ccStartTopic;
      if (ccDirty) await ccFlushSave(true).catch(() => {});
      const d = await post('/api/cocreate/create', { topic_id: tid });
      if (d?.session) {
        activeCocreateId = d.session.id;
        ccFollowupDraft = '';
        saveUIState();
      }
      await loadState();
      return toast(d?.reused ? '已切回该选题已有共创会话' : '已开启共创会话，点「生成 10 问」开始');
    }
    if (btn.dataset.ccAi) {
      const step = btn.dataset.ccAi;
      const cur = ccGetActive();
      if (!cur || ccBusyStep) return;
      if (ccDirty) await ccFlushSave(true);
      const labelMap = { questions: '反向 10 问', angles: '独特观点碰撞', outline: '口播大纲', script: '口播成稿' };
      ccBusyStep = step;
      render();
      try {
        const d = await post('/api/cocreate/ai', { id: cur.id, step });
        await pollTask(d.task_id, labelMap[step] || '共创生成');
      } finally {
        ccBusyStep = '';
        render();
      }
      return;
    }
    if (btn.dataset.tlscope) { topicLibScope = btn.dataset.tlscope; saveUIState(); return render(); }
    if (btn.dataset.poolMode) { topicPoolMode = btn.dataset.poolMode === 'library' ? 'library' : 'keywords'; saveUIState(); return render(); }
    if (btn.dataset.usedOrigin) { usedOriginFilter = btn.dataset.usedOrigin; if (usedOriginFilter === 'all') topicLibScope = 'all'; saveUIState(); return render(); }
    if (btn.dataset.tlview) { if (topicSub === 'used') { usedLibView = btn.dataset.tlview === 'card' ? 'card' : 'list'; } else { topicLibView = btn.dataset.tlview; } saveUIState(); return render(); }
    if (btn.dataset.newepPickKw) { return showNewEpModal(btn.dataset.newepPickKw); }
    if (btn.dataset.artFromTopic) { return showNewArticleModal(btn.dataset.artFromTopic, 'gzh'); }
    if (btn.dataset.artPickTopic) {
      const inp = $('newArtTitleIn');
      if (inp) inp.value = btn.dataset.artPickTopic;
      document.querySelectorAll('.art-topic-chip').forEach(c => c.classList.toggle('active', c === btn));
      return;
    }
    if (btn.dataset.delKwGroup) {
      const info = window.__kwVariantsMap?.[btn.dataset.delKwGroup];
      if (!info || !(info.raws || []).length) return;
      const kwLabel = _normalizeKwCasing(info.label || info.raws[0]);
      const execDelKw = async mode => {
        const res = await post('/api/topics/delete-keyword', { keywords: info.raws, mode });
        const delIds = res?.deleted_topic_ids || [];
        if (delIds.includes(activeTopicId)) activeTopicId = '';
        await loadState();
        const delCnt = delIds.length;
        const updCnt = Number(res?.updated || 0);
        if (mode === 'delete_topics') {
          toast(`已删除「${kwLabel}」（移出 ${delCnt} 条选题${updCnt ? `，保留 ${updCnt} 条已排期` : ''}）`);
        } else {
          toast(`已删除关键词「${kwLabel}」（清理 ${delCnt} 条，更新 ${updCnt} 条）`);
        }
      };
      if (info.matCount > 0) {
        const parts = [`${info.matCount} 条对标选题`];
        if (info.pureCount > 0) parts.push(`${info.pureCount} 条纯关键词`);
        if (info.lockedCount > 0) parts.push(`${info.lockedCount} 条已排期（保留）`);
        openModal(`
          <div class="modal-head"><h3>删除选题关键词「${h(kwLabel)}」</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
          <div class="modal-field">
            <span>关联：${h(parts.join(' / '))}</span>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modal">取消</button>
            <button type="button" class="btn" id="kwDelOnlyBtn">仅删关键词</button>
            <button type="button" class="btn btn-danger" id="kwDelTopicsBtn">连同移出选题库</button>
          </div>
        `);
        const onlyBtn = $('kwDelOnlyBtn');
        const allBtn = $('kwDelTopicsBtn');
        if (onlyBtn) onlyBtn.onclick = async () => {
          onlyBtn.disabled = true;
          if (allBtn) allBtn.disabled = true;
          try {
            $('modal').close();
            await execDelKw('keyword_only');
          } catch (err) {
            toast(`删除失败：${err?.message || String(err)}`, 4000, 'error');
          }
        };
        if (allBtn) allBtn.onclick = async () => {
          if (onlyBtn) onlyBtn.disabled = true;
          allBtn.disabled = true;
          try {
            $('modal').close();
            await execDelKw('delete_topics');
          } catch (err) {
            toast(`删除失败：${err?.message || String(err)}`, 4000, 'error');
          }
        };
        return;
      }
      const ok = await showConfirm({
        title: '删除选题关键词',
        message: `确认删除「${kwLabel}」？`,
        confirmText: '确认删除',
        danger: true,
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        await execDelKw('keyword_only');
      } catch (err) {
        toast(`删除失败：${err?.message || String(err)}`, 4000, 'error');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (btn.dataset.showKwVariants) {
      const info = window.__kwVariantsMap?.[btn.dataset.showKwVariants];
      if (!info) return;
      const isMulti = (info.raws || []).length > 1;
      const modalTitle = isMulti ? `查看并统一写法（${info.raws.length} 种）` : '修改选题关键词';
      const fieldLabel = isMulti ? '统一为（标准词）' : '关键词名称';
      const btnText = isMulti ? '一键统一' : '保存修改';
      openModal(`
        <div class="modal-head"><h3>${modalTitle}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
        ${isMulti ? `<div class="modal-field">
          <span>当前包含的原词</span>
          <div class="kw-editor-chips">
            ${info.raws.map(rk => `<span class="kw-editor-chip is-clickable" data-pick-var-name="${h(rk)}" title="点此设为统一写法"><span>${h(rk)}</span><b>${Number(info.counts?.[rk] || 0)}</b></span>`).join('')}
          </div>
        </div>` : ''}
        <div class="modal-field">
          <span>${fieldLabel}</span>
          <input id="unifyKwTarget" value="${h(_normalizeKwCasing(info.label))}" maxlength="40" autocomplete="off">
        </div>
        <div class="modal-foot">
          <button class="btn" data-action="close-modal">取消</button>
          <button class="btn btn-dark" id="confirmUnifyKwBtn">${btnText}</button>
        </div>
      `);
      document.querySelectorAll('[data-pick-var-name]').forEach(el => {
        el.onclick = () => {
          const inp = $('unifyKwTarget');
          if (inp) { inp.value = el.dataset.pickVarName; inp.focus(); }
        };
      });
      const okBtn = $('confirmUnifyKwBtn');
      const inpEl = $('unifyKwTarget');
      if (inpEl) { inpEl.focus(); inpEl.select(); inpEl.onkeydown = ev => { if (ev.key === 'Enter' && okBtn) { ev.preventDefault(); okBtn.click(); } }; }
      if (okBtn) okBtn.onclick = async () => {
        const canonical = String($('unifyKwTarget')?.value || '').trim();
        if (!canonical) return toast('请输入关键词');
        okBtn.disabled = true;
        okBtn.textContent = isMulti ? '统一中…' : '保存中…';
        try {
          const applied = await post('/api/topics/apply-keyword-groups', { groups: [{ canonical, keywords: info.raws }] });
          $('modal').close();
          await loadState();
          toast(isMulti ? `已统一为「${canonical}」（更新 ${Number(applied?.updated || 0)} 条）` : `已修改为「${canonical}」（更新 ${Number(applied?.updated || 0)} 条）`);
        } catch (err) {
          okBtn.disabled = false;
          okBtn.textContent = btnText;
          toast(`操作失败：${err?.message || String(err)}`);
        }
      };
      return;
    }
    if (btn.dataset.toggleKwGroup) {
      const nk = btn.dataset.toggleKwGroup;
      if (expandedKwGroups.has(nk)) expandedKwGroups.delete(nk); else expandedKwGroups.add(nk);
      return render();
    }
    if (btn.dataset.toggleAnalysis) {
      const tid = btn.dataset.toggleAnalysis;
      if (expandedAnalysisIds.has(tid)) expandedAnalysisIds.delete(tid);
      else expandedAnalysisIds.add(tid);
      return render();
    }
    if (btn.dataset.applyTopicTitle) {
      const tid = btn.dataset.applyTopicTitle;
      const newTitle = btn.dataset.newTitle || '';
      if (tid && newTitle) {
        await post('/api/topics/update', { id: tid, patch: { title: newTitle } });
        await loadState();
        return toast('已采用该切入角度作为选题标题');
      }
    }
    if (btn.dataset.bindSchedule) {
      return showBindScheduleModal(btn.dataset.bindSchedule);
    }
    if (btn.dataset.cmpLinkBm) {
      return showLinkBenchmarksModal(btn.dataset.cmpLinkBm);
    }
    if (btn.dataset.predDetail) {
      return showPredDetailModal(btn.dataset.predDetail);
    }
    if (btn.dataset.artPredDetail) {
      return showArticlePredDetailModal(btn.dataset.artPredDetail);
    }
    if (btn.dataset.artPredRun) {
      const aid = btn.dataset.artPredRun;
      const art = (state?.article_predictions || []).find(a => a.id === aid);
      if (!art || predictingVid) return;
      predictingVid = aid;
      render();
      try {
        await post('/api/articles/predict', { stage: art.stage || 'scheduled', filename: art.filename });
        await loadState();
        if ($('modal')?.open && $('modal')?.querySelector(`[data-art-pred-run="${aid}"]`)) showArticlePredDetailModal(aid);
        toast('已刷新文章预测');
      } finally {
        predictingVid = '';
        render();
      }
      return;
    }
    if (btn.dataset.jumpArticle) {
      tab = 'articles';
      artStage = 'scheduled';
      render();
      return;
    }
    if (btn.dataset.predRun) {
      const vid = btn.dataset.predRun;
      if (predictingVid) return;
      const prevPred = state?.prediction?.predictions?.[vid];
      if (prevPred?.calibrated || prevPred?.mode === 'oos_loo_backtest') {
        return toast('已校准作品保留盲测记录，如需重跑请点模型控制台「重新筛选」', 4200);
      }
      predictingVid = vid;
      render();
      try {
        const res = await post('/api/prediction/run', { video_id: vid, force: true, use_llm: true });
        if (res.task_id) await pollTask(res.task_id, `${vid} 内容预测`);
        if ($('modal')?.open && $('modal')?.querySelector(`[data-pred-run="${vid}"]`)) showPredDetailModal(vid);
      } finally {
        predictingVid = '';
        render();
      }
      return;
    }
    if (btn.dataset.cmpUnlinkTopic) {
      const tid = btn.dataset.cmpUnlinkTopic;
      await post('/api/topics/update', { id: tid, patch: { episode_id: '', decision: 'pending', need_dissect: false } });
      await loadState();
      render();
      return toast('已解除与本期排期的关联');
    }
    if (btn.dataset.downloadTopic) {
      const tid = btn.dataset.downloadTopic;
      downloadingTopicId = tid;
      render();
      try {
        const res = await post('/api/dissect/download', { topic_id: tid, force: false });
        if (res.task_id) await pollTask(res.task_id, '下载原视频与封面');
      } finally {
        downloadingTopicId = '';
        render();
      }
      return;
    }
    if (btn.dataset.extractMat) {
      const mid = btn.dataset.extractMat;
      extractingMatId = mid;
      render();
      if ($('modal')?.open && studyModalMatId === mid) openStudyContentModal(mid);
      try {
        const res = await post('/api/materials/extract', { material_id: mid });
        if (res.task_id) await pollTask(res.task_id, 'Get笔记提取逐字稿');
        expandedStudyIds.add(mid);
      } finally {
        extractingMatId = '';
        render();
        if ($('modal')?.open && studyModalMatId === mid) openStudyContentModal(mid);
      }
      return;
    }
    if (btn.dataset.returnLibrary) {
      const tid = btn.dataset.returnLibrary;
      await post('/api/topics/update', { id: tid, patch: { decision: 'pending', need_dissect: false } });
      if (activeTopicId === tid) activeTopicId = '';
      await loadState();
      return toast('已退回「选题库」');
    }
    if (btn.dataset.cmpPlayMy) {
      return openCompareMyVideo(btn.dataset.cmpPlayMy);
    }
    if (btn.dataset.cmpPlayBm) {
      return openCompareCardVideo(btn.dataset.cmpPlayBm, btn.dataset.cmpBmIdx);
    }
    if (btn.dataset.rview) { radarView = btn.dataset.rview; localStorage.setItem('qc_radar_view', radarView); radarPage = 1; return render(); }
    if (btn.dataset.sview) { studyView = btn.dataset.sview; studyPage = 1; return render(); }
    if (btn.dataset.cview) { creatorView = btn.dataset.cview; localStorage.setItem('qc_creator_view', creatorView); creatorPage = 1; return render(); }
    if (btn.dataset.bm) {
      activeTopicId = '';
      activeBmId = btn.dataset.bm;
      return render();
    }
    if (btn.dataset.selectTopic) {
      activeTopicId = btn.dataset.selectTopic;
      const hit = buildTopicContexts().find(x => x.topic.id === activeTopicId);
      activeBmId = hit?.matchedBm?.id || '';
      return render();
    }
    if (btn.dataset.rpage) { radarPage = Math.max(1, Number(btn.dataset.rpage)); window.scrollTo(0, 0); return render(); }
    if (btn.dataset.spage) { studyPage = Math.max(1, Number(btn.dataset.spage)); window.scrollTo(0, 0); return render(); }
    if (btn.dataset.cpage) { creatorPage = Math.max(1, Number(btn.dataset.cpage)); window.scrollTo(0, 0); return render(); }
    if (btn.dataset.clearSearch) {
      const targetId = btn.dataset.clearSearch;
      const inputEl = $(targetId);
      isComposingSearch = false;
      if (inputEl) {
        inputEl.value = '';
        inputEl.focus();
      }
      syncSearchClearBtn(inputEl || targetId);
      if (targetId === 'radarSearch') {
        radarQuery = '';
        radarPage = 1;
        updateGalleryResultsDOM();
      } else if (targetId === 'studySearch') {
        studyQuery = '';
        studyPage = 1;
        if (window.__updateStudyDOM) window.__updateStudyDOM();
      } else if (targetId === 'creatorSearch') {
        creatorQuery = '';
        creatorPage = 1;
        if (window.__updateCreatorsDOM) window.__updateCreatorsDOM();
      } else if (targetId === 'topicLibSearch') {
        topicLibQuery = '';
        updateTopicLibResultsDOM();
      }
      return;
    }
    if (btn.dataset.filterAuthor) {
      radarQuery = btn.dataset.filterAuthor;
      radarScope = 'all';
      radarPage = 1;
      radarSub = 'gallery';
      tab = 'benchmarks';
      return render();
    }
    if (btn.dataset.diag) { activeDiagVid = btn.dataset.diag; saveUIState(); return render(); }
    if (btn.dataset.labPlat) { labPlat = btn.dataset.labPlat; saveUIState(); return render(); }
    if (btn.dataset.labBase) { labBase = btn.dataset.labBase; saveUIState(); return render(); }
    if (btn.dataset.labRange) { labRange = btn.dataset.labRange; saveUIState(); return render(); }
    if (btn.dataset.labBoardPlat) { labBoardPlat = btn.dataset.labBoardPlat; saveUIState(); return render(); }
    if (btn.dataset.labCat) {
      labCat = btn.dataset.labCat;
      const allV = state?.dashboard?.videos || [];
      if (labCat !== 'all') {
        const match = allV.find(v => String(v.template || v.topic_category || '未分类').trim() === labCat);
        if (match) activeDiagVid = match.id;
        labBase = 'tpl';
      } else {
        labBase = 'all';
      }
      saveUIState();
      return render();
    }
    if (btn.dataset.labSort) { labSort = btn.dataset.labSort; saveUIState(); return render(); }
    if (btn.dataset.studioSub) {
      studioSub = btn.dataset.studioSub === 'article' ? 'article' : 'video';
      saveUIState();
      if (studioSub === 'article' && !articlesData) fetchArticlesList(false);
      return render();
    }
    if (btn.dataset.artStage) {
      articleStageView = btn.dataset.artStage === 'scheduled' ? 'scheduled' : 'draft';
      articleChannelFilter = 'all';
      const pool = getStageArticlesPool();
      activeArticleKey = pool[0]?.id || '';
      if (activeArticleKey) {
        const [st, ...rest] = activeArticleKey.split(':');
        await fetchArticleDoc(st, rest.join(':'));
      } else {
        activeArticleDoc = null;
        render();
      }
      return;
    }
    if (btn.dataset.artChan) {
      articleChannelFilter = btn.dataset.artChan;
      const pool = filterArticlesByChannel(getStageArticlesPool(), articleChannelFilter);
      if (!pool.some(x => x.id === activeArticleKey)) {
        activeArticleKey = pool[0]?.id || '';
        if (activeArticleKey) {
          const [st, ...rest] = activeArticleKey.split(':');
          await fetchArticleDoc(st, rest.join(':'));
        } else {
          activeArticleDoc = null;
          render();
        }
      } else {
        render();
      }
      return;
    }
    if (btn.dataset.artPick) {
      const [st, ...rest] = btn.dataset.artPick.split(':');
      await fetchArticleDoc(st, rest.join(':'));
      return;
    }
    if (btn.dataset.artTab) {
      articleMidTab = btn.dataset.artTab === 'cover' ? 'cover' : 'edit';
      return render();
    }
    if (btn.dataset.copy) { await navigator.clipboard.writeText(btn.dataset.copy); return toast('已复制到剪贴板'); }
    if (btn.dataset.copyRef) {
      await navigator.clipboard.writeText(btn.dataset.copyRef);
      btn.classList.add('is-copied');
      setTimeout(() => btn.classList.remove('is-copied'), 1100);
      return toast(`已复制编号 ${btn.dataset.copyRef}`);
    }
    if (btn.dataset.copyMaterial) {
      const m = (state?.materials || []).find(x => x.id === btn.dataset.copyMaterial);
      if (!m) return;
      await navigator.clipboard.writeText(formatMaterialRefText(m));
      btn.classList.add('is-copied');
      setTimeout(() => btn.classList.remove('is-copied'), 1100);
      return toast(`已复制 ${m.ref_code || '对标编号'}（AI 可按编号查全字段与拉片）`);
    }
    if (btn.dataset.copyCreator) {
      const c = (state?.creators || []).find(x => x.id === btn.dataset.copyCreator);
      if (!c) return;
      await navigator.clipboard.writeText(formatCreatorRefText(c));
      btn.classList.add('is-copied');
      setTimeout(() => btn.classList.remove('is-copied'), 1100);
      return toast(`已复制 ${c.ref_code || '账号编号'}（AI 可按编号查账号全部信息）`);
    }
    if (btn.dataset.copyInput) {
      const val = $(btn.dataset.copyInput)?.value || '';
      await navigator.clipboard.writeText(val);
      return toast('已复制到剪贴板');
    }
    if (btn.dataset.playMaterial) {
      return openMaterialVideoModal(btn.dataset.playMaterial);
    }
    if (btn.dataset.addTopic) {
      const mid = btn.dataset.addTopic;
      const matchedTopics = (state?.topics || []).filter(t => (t.references || []).includes(mid));
      if (matchedTopics.length) {
        const ctxs = buildTopicContexts();
        const guarded = matchedTopics.map(t => {
          const ctx = ctxs.find(x => x.topic.id === t.id);
          const reasons = [];
          const epId = ctx?.matchedEp?.video_id || t.episode_id || '';
          if (epId) reasons.push(`已关联排期 ${epId}`);
          else if (t.decision === 'confirmed') reasons.push('已确认立项');
          if (t.analysis) reasons.push('已有 AI 选题分析');
          return reasons.length ? { topic: t, reasons } : null;
        }).filter(Boolean);
        if (guarded.length) {
          const preview = guarded.map(g => `「${g.topic.title || '未命名选题'}」（${g.reasons.join('、')}）`).join('、');
          const willUnlinkOnly = guarded.every(g => (g.topic.references || []).length > 1);
          const confirmed = await showConfirm({
            title: willUnlinkOnly ? '取消选题关联' : '移出选题库',
            message: willUnlinkOnly
              ? `该对标所关联的选题 ${preview} 还有其他参考素材，确认仅取消当前素材的关联？`
              : `选题 ${preview}，确认将其移出选题库？`,
            confirmText: '确认移出',
            danger: true,
          });
          if (!confirmed) return;
        }
        btn.disabled = true;
        try {
          const res = await post('/api/topics/remove-material', { material_id: mid });
          if ((res.deleted_topic_ids || []).includes(activeTopicId)) activeTopicId = '';
          await loadState();
          return toast('已移出选题库');
        } finally {
          btn.disabled = false;
        }
      }
      showAddTopicKeywordModal(mid);
      return;
    }
    if (btn.dataset.editTopicKw) {
      showEditTopicKwModal(btn.dataset.editTopicKw);
      return;
    }
    if (btn.dataset.fetchFirstFrame) {
      const tid = btn.dataset.fetchFirstFrame;
      btn.disabled = true;
      btn.textContent = '截取中…';
      try {
        await post('/api/topics/first-frame', { id: tid });
        await loadState();
        return toast('已截取第 1 秒画面');
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '截1s帧';
        throw err;
      }
    }
    if (btn.dataset.toggleStudy) {
      const mid = btn.dataset.toggleStudy;
      const cur = (state?.materials || []).find(x => x.id === mid);
      if (!cur) return;
      const nextVal = !Boolean(cur.for_study);
      btn.disabled = true;
      try {
        await post('/api/materials/update', { id: mid, patch: { for_study: nextVal } });
        if (!nextVal) expandedStudyIds.delete(mid);
        await loadState();
        return toast(nextVal ? '已加入「学习素材」（不占选题，再点可移出）' : '已移出「学习素材」');
      } finally {
        btn.disabled = false;
      }
    }
    if (btn.dataset.toggleStudyContent) {
      const mid = btn.dataset.toggleStudyContent;
      if (expandedStudyIds.has(mid)) expandedStudyIds.delete(mid);
      else expandedStudyIds.add(mid);
      if (radarSub === 'study' && window.__updateStudyDOM) window.__updateStudyDOM();
      else render();
      return;
    }
    if (btn.dataset.openStudyContent) {
      return openStudyContentModal(btn.dataset.openStudyContent);
    }
    if (btn.dataset.topicCreate) {
      const tp = (state.topics || []).find(x => x.id === btn.dataset.topicCreate);
      if (tp) {
        const created = await post('/api/pipeline/create', {
          title: tp.title,
          topic_id: tp.id,
          publish_date: '',
        });
        if (created?.folder_name) studioEpKey = `producing:${created.folder_name}`;
        switchTab('studio', { skipRender: true });
        await loadState();
        return toast(`已立项并创建期夹：${created.folder_name}`);
      }
    }
    if (btn.dataset.topicDel) {
      const delId = btn.dataset.topicDel;
      await post('/api/topics/delete', { id: delId });
      if (activeTopicId === delId) activeTopicId = '';
      await loadState();
      return toast('已移出选题队列');
    }
    if (btn.dataset.starCreator) {
      await post('/api/creators/star', { id: btn.dataset.starCreator });
      await loadState();
      return toast('已更新星标状态');
    }
    if (btn.dataset.delMaterial) {
      const title = btn.dataset.title || '该爆款对标';
      if (!(await showConfirm({
        title: '删除爆款对标',
        message: `确认从爆款素材库删除「${title}」？`,
        confirmText: '确认删除',
        danger: true,
      }))) return;
      await post('/api/materials/delete', { id: btn.dataset.delMaterial });
      await loadState();
      return toast('已从爆款素材库删除');
    }
    if (btn.dataset.delCreator) {
      const name = btn.dataset.name || '该对标账号';
      if (!(await showConfirm({
        title: '删除对标账号',
        message: `确认删除对标账号「${name}」？`,
        confirmText: '确认删除',
        danger: true,
      }))) return;
      await post('/api/creators/delete', { id: btn.dataset.delCreator });
      await loadState();
      return toast(`已删除对标账号：${name}`);
    }
    if (btn.dataset.editDeal) {
      showDealsModal(btn.dataset.editDeal);
      return;
    }
    if (btn.dataset.delDeal) {
      const ok = await showConfirm({
        title: '删除商单记录',
        message: `确认删除商单记录「${btn.dataset.brand || '该记录'}」？`,
        confirmText: '确认删除',
        danger: true,
      });
      if (!ok) return;
      await post('/api/deals/delete', { id: btn.dataset.delDeal });
      await loadState();
      if ($('modal')?.open) showDealsModal();
      return toast('已删除商单记录');
    }

    const eps = allEpisodes();
    const actEps = activeEpisodes();
    const curEp = actEps.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || actEps[0];

    switch (btn.dataset.action) {
      case 'toggle-play': return toggleVideoById('studioVideo');
      case 'bm-toggle-play': return toggleVideoById('bmVideo');
      case 'hook-toggle-play': return toggleVideoById('hookVideo');
      case 'modal-toggle-play': return toggleVideoById('modalVideo');
      case 'toggle-mute': return toggleMuteByIds('studioVideo', 'vidMuteBtn');
      case 'bm-toggle-mute': return toggleMuteByIds('bmVideo', 'bmMuteBtn');
      case 'hook-toggle-mute': return toggleMuteByIds('hookVideo', 'hookMuteBtn');
      case 'modal-toggle-mute': return toggleMuteByIds('modalVideo', 'modalMuteBtn');
      case 'toggle-hook-loop': {
        hookLoopOn = !hookLoopOn;
        const hv = $('hookVideo');
        if (hv) hv.loop = hookLoopOn;
        return render();
      }
      case 'toggle-hook-rate': {
        hookRate = hookRate === 1 ? 0.5 : 1;
        const hv = $('hookVideo');
        if (hv) hv.playbackRate = hookRate;
        return render();
      }
      case 'open-topic-feishu-pull': {
        const st = btn.dataset.stage || 'producing';
        const fn = btn.dataset.folder || '';
        const targetEp = eps.find(x => x.stage === st && x.folder_name === fn);
        return targetEp && openFeishuPullModal(targetEp);
      }
      case 'open-feishu-pull': return curEp && openFeishuPullModal(curEp);
      case 'confirm-feishu-pull': {
        const checked = [...document.querySelectorAll('input[name="feishuPullChk"]:checked')].map(el => feishuPullItems[Number(el.value)]).filter(Boolean);
        if (!checked.length) throw new Error('请先勾选至少 1 个要拉取的飞书素材');
        const res = await post('/api/pipeline/pull-feishu', {
          stage: btn.dataset.stage || curEp?.stage || 'producing',
          folder_name: btn.dataset.folder || curEp?.folder_name || '',
          items: checked,
        });
        $('modal').close();
        await loadState();
        return toast(`已从飞书原画拉入 ${res.count} 个文件到「拍摄素材/」`);
      }
      case 'copy-agent-brief': {
        const tid = btn.dataset.topicId || activeTopicId;
        const ctx = buildTopicContexts().find(x => x.topic.id === tid);
        if (!ctx) return;
        const m = ctx.m0 || {};
        const b = ctx.matchedBm || {};
        const rep = ctx.topic.dissect_report || {};
        const lines = [
          `# 选题生产委托｜${ctx.topic.title}`,
          m.ref_code ? `- 对标编号：${m.ref_code}` : '',
          ctx.matchedEp ? `- 对应期夹：${ctx.matchedEp.stage_label}/${ctx.matchedEp.folder_name}（${ctx.matchedEp.video_id}）` : '- 阶段：待立项（请确认后立项建夹并出策划方案与口播稿）',
          m.url ? `- 对标原帖：${m.url}（${m.author || ''}，赞 ${m.metrics?.likes ?? '—'} / 藏 ${m.metrics?.saves ?? '—'}）` : '',
          b.mp4_path ? `- 本地原片：${b.mp4_path}` : '',
          b.cover_path ? `- 本地原封面：${b.cover_path}` : '',
          rep.replication_anchors ? `- 复刻三要素锁定：\n  - 封面：${rep.replication_anchors.cover || ''}\n  - 标题：${rep.replication_anchors.title || ''}\n  - 前3秒钩子：${rep.replication_anchors.hook_3s || ''}` : '',
          rep.hook_quote ? `- 原版开头参考：${rep.hook_quote}` : '',
          (m.source_content || m.video_transcript) ? `\n## 原版逐字稿\n${m.source_content || m.video_transcript}` : '',
        ].filter(Boolean).join('\n');
        await navigator.clipboard.writeText(lines);
        return toast('已复制完整拆解包，可直接粘贴给 Agent 出策划');
      }
      case 'zoom-video': return curEp && openStudioVideoModal(curEp);
      case 'zoom-bm-video': return openBenchmarkVideoModal(btn.dataset.bmId, btn.dataset.topicId);
      case 'close-video-dlg': return closeVideoModal();
      case 'close-lightbox': $('lightbox').close(); return;
      case 'close-modal': $('modal').close(); return;
      case 'toggle-poster': posterTheme = posterTheme === 'light' ? 'dark' : 'light'; saveUIState(); return render();
      case 'toggle-safe': {
        safeZoneOn = !safeZoneOn;
        saveUIState();
        syncSafeZoneUI();
        return;
      }
      case 'toggle-cover-safe': {
        coverSafeOn = !coverSafeOn;
        saveUIState();
        syncCoverSafeUI();
        return;
      }
      case 'confirm-cover-title': {
        if (!curEp) return;
        const covInEl = $('covTitleIn');
        const covVal = covInEl ? covInEl.value.trim() : '';
        if (!covVal) return toast('封面文案不能为空');
        const pubTitle = $('pubTitleIn')?.value?.trim() || curEp.publish_title || curEp.short_title;
        const { body: pubBody, hashtags: pubTags } = $('pubContentIn')
          ? splitPubContent($('pubContentIn').value)
          : { body: curEp.publish_body || '', hashtags: curEp.hashtags || '' };
        const res = await post('/api/pipeline/save-meta', {
          stage: curEp.stage,
          folder_name: curEp.folder_name,
          title: pubTitle,
          body: pubBody,
          hashtags: pubTags,
          cover_title: covVal,
          confirm_cover: true,
        });
        curEp.cover_title = res.cover_title ?? covVal;
        curEp.cover_confirmed = Boolean(res.cover_confirmed ?? true);
        curEp.plan_file = res.plan_file || curEp.plan_file;
        const stEl = $('covConfState');
        if (stEl) {
          stEl.className = 'tag green';
          stEl.textContent = '✓ 已定稿';
        }
        const cfBtn = $('covConfirmBtn');
        if (cfBtn) cfBtn.classList.remove('btn-accent');
        markPubMetaDirty(false);
        return toast(`封面文案已定稿并写入 ${curEp.plan_file || '策划方案.md'}`);
      }
      case 'swap-rival': duelBatch += 1; saveUIState(); return render();
      case 'open-import': return showImportModal();
      case 'scroll-top':
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      case 'link-topic-bm': {
        const tid = btn.dataset.topicId || activeTopicId;
        const bmId = $('linkBmSelect')?.value || '';
        if (!tid || !bmId) {
          toast('请先选择要关联的本地对标原片', 3600, 'error');
          return;
        }
        await post('/api/dissect/link', { topic_id: tid, bm_id: bmId });
        activeTopicId = tid;
        activeBmId = bmId;
        await loadState();
        return toast('已将该本地原片关联到当前选题');
      }
      case 'classify-import-ai': {
        if (!$('impText')?.value?.trim()) {
          toast('请先粘贴内容后再判别');
          $('impText')?.focus();
          return;
        }
        await runImportScopeClassify('ai', { force: true });
        return;
      }
      case 'confirm-smart-import': {
        const text = $('impText')?.value?.trim() || '';
        if (!text) {
          setImportScopeHint('请先粘贴爆款素材或对标账号内容', 'warn');
          $('impText')?.focus();
          throw new Error('请先粘贴内容');
        }
        const scopes = [...document.querySelectorAll('input[name="impScopeChk"]:checked')].map(el => el.value);
        if (!scopes.length) {
          const allLabel = scopeList().join(' / ');
          setImportScopeHint(`请先勾选归属分组（${allLabel}），或点右侧「AI 判别」`, 'warn');
          throw new Error(`请先勾选归属分组（${allLabel}）`);
        }
        const scopeLabel = scopes.join(' + ');
        const resolvedTarget = impTargetManual
          ? impTarget
          : detectImportTarget(text, impTarget);
        if (resolvedTarget === 'creator') {
          const res = await post('/api/creators/import-text', { text, account_scope: scopes[0], account_scopes: scopes });
          $('modal').close();
          await loadState();
          return toast(`已保存对标账号（${scopeLabel} · 新增 ${res.added ?? 0}，更新 ${res.updated ?? 0}）`);
        }
        const hasNoteFields = /(?:^|\n)\s*(笔记ID|笔记id|笔记链接|笔记标题|点赞|收藏|评论|博主昵称|博主名称)\s*[:：]/.test(text);
        if (hasNoteFields) {
          const res = await post('/api/materials/import-text', { text, account_scope: scopes[0], account_scopes: scopes });
          $('modal').close();
          await loadState();
          return toast(`入库完成（${scopeLabel}）：新增 ${res.added ?? 0} 条，更新 ${res.updated ?? 0} 条`);
        }
        const res = await post('/api/collect/link', { url: text, account_scope: scopes[0], account_scopes: scopes });
        $('modal').close();
        if (res.task_id) await pollTask(res.task_id, '小红书链接提取');
        return;
      }
      case 'check-server': {
        await probeServerHealth({ reloadOnRecover: true, notify: true });
        return;
      }
      case 'test-ai': {
        if (aiTesting) return;
        aiTesting = true;
        renderHeader();
        try {
          const res = await post('/api/ai/test', {});
          if (res.task_id) await pollTask(res.task_id, 'CodeBuddy CLI 连通测试');
        } finally {
          aiTesting = false;
          renderHeader();
        }
        return;
      }
      case 'refresh-metrics': {
        const activeRefresh = (state?.tasks || []).some(t => t.kind === 'metrics_refresh' && (t.status === 'queued' || t.status === 'running'));
        if (metricsRefreshing || activeRefresh) return;
        showCollectModal(state?.dashboard?.collected_at || '');
        return;
      }
      case 'verify-scheduled': {
        if (!curEp) return;
        const pfMap = curEp.prefill_platforms || {};
        const onlyPlat = btn.dataset.plat || '';
        const targets = onlyPlat
          ? [onlyPlat]
          : ['xhs', 'dy', 'wx', 'bili'].filter(k => pfMap[k]?.status !== 'scheduled');
        const list = targets.length ? targets : ['xhs', 'dy', 'wx', 'bili'];
        btn.disabled = true;
        const oldTxt = btn.textContent;
        btn.textContent = '复核中…';
        try {
          const pubTitle = $('pubTitleIn')?.value?.trim() || curEp.publish_title || curEp.short_title;
          const res = await post('/api/pipeline/verify-scheduled', {
            stage: curEp.stage,
            folder_name: curEp.folder_name,
            title: pubTitle,
            platforms: list,
          });
          const hit = Number(res?.synced_count || 0);
          if (hit > 0) {
            if (res?.folder_name) studioEpKey = `ready:${res.folder_name}`;
            if ($('modal')?.open) $('modal').close();
            await loadState();
            toast(`✓ 已从后台核实并同步 ${hit} 端为「已定时」`, 4200);
          } else {
            await loadState();
            const detail = (res?.results || []).map(r => `${r.label}：${r.found ? '已找到但未确认定时' : '未查到'}`).join(' · ');
            toast(`暂未核实到新定时（${detail || '可继续预填'}）`, 5200);
          }
        } catch (err) {
          toast(`复核失败：${err.message}`, 4800, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = oldTxt;
        }
        return;
      }
      case 'set-pub-submit-mode': {
        if (!curEp || !pubSchedDraft) return;
        const on = btn.dataset.autoSubmit === '1';
        pubSchedDraft.autoSubmit = on;
        _savePubDraftSnapshot(pubSchedDraft);
        persistPubSettingsPatch({ publish_auto_submit: on }, true);
        document.querySelectorAll('[data-action="set-pub-submit-mode"]').forEach(el => {
          el.classList.toggle('is-active', (el.dataset.autoSubmit === '1') === on);
        });
        paintPush();
        return;
      }
      case 'toggle-pub-err-pop':
        _openPubErrPop(curEp);
        return;
      case 'close-pub-err-pop':
        _closePubErrPop();
        return;
      case 'toggle-pub-time-pop':
        _openPubTimePop();
        return;
      case 'reroll-pub-sched': {
        if (!curEp) return;
        ensurePubSchedDraft(curEp, true);
        _paintPubSchedTiles();
        return toast('已重新随机生成四端发布时间');
      }
      case 'start-prefill-direct':
      case 'open-prefill': {
        if (!curEp) return;
        if (pushUI?.status === 'running') return toast('正在预填中，请稍候…');
        const d = ensurePubSchedDraft(curEp);
        const selPlats = ['xhs', 'dy', 'wx', 'bili'].filter(k => d.platforms[k]);
        if (!selPlats.length) return toast('请至少勾选 1 个平台', 3200, 'error');
        const pf = curEp.prefill_platforms || {};
        const pendingPlats = selPlats.filter(k => pf[k]?.status !== 'scheduled');
        let plats = pendingPlats;
        let skipScheduled = true;
        if (!pendingPlats.length) {
          const ok = await showConfirm({
            title: '已全部提交定时',
            message: `当前勾选的 ${selPlats.length} 端都已提交过定时发布。\n\n确认要重新打开并覆盖/重发吗？（可能导致重复稿件）`,
            confirmText: '仍要重发',
          });
          if (!ok) return;
          plats = selPlats;
          skipScheduled = false;
        }
        const schedOn = Boolean(d.enabled);
        const scheduleAt = schedOn ? `${d.date} ${d.baseTime}`.trim() : '';
        const platScheds = {};
        if (schedOn) {
          for (const pk of plats) {
            if (d.rolled[pk]) platScheds[pk] = d.rolled[pk];
          }
          if (plats.includes('dy') && _dyLeadTimeWarn(platScheds.dy || scheduleAt)) {
            const shifted = _minDyScheduleDate(Number(d.jitter || 0));
            platScheds.dy = _fmtLocalDT(shifted);
            d.rolled.dy = platScheds.dy;
            d.shifted = { ...(d.shifted || {}), dy: true };
            _savePubDraftSnapshot(d);
            _paintPubSchedTiles();
          }
        }
        await _executePrefillTask(curEp, {
          plats,
          forceReplace: Boolean(d.forceReplace),
          declaration: d.declaration || 'personal_opinion',
          enableOriginal: Boolean(d.enableOriginal),
          xhsAiNote: Boolean(d.xhsAiNote),
          wxHideLocation: Boolean(d.wxHideLocation),
          biliPartition: d.biliPartition || '人工智能',
          biliDesc: '',
          scheduleAt,
          scheduleJitter: Number(d.jitter || 0),
          platformSchedules: platScheds,
          autoSubmit: schedOn && Boolean(d.autoSubmit),
          skipScheduled,
        });
        return;
      }
      case 'retry-prefill-one': {
        _closePubErrPop();
        if (!curEp) return;
        if (pushUI?.status === 'running') return toast('正在预填中，请稍候…');
        const plat = btn.dataset.plat;
        const pMap = { xhs: '小红书', dy: '抖音', wx: '视频号', bili: 'B站' };
        if (!pMap[plat]) return;
        const rec = curEp.prefill_platforms?.[plat] || {};
        const d = ensurePubSchedDraft(curEp);
        const defSched = (d.rolled[plat] || `${d.date} ${d.baseTime}`).replace(' ', 'T');
        openModal(`
          <div class="modal-head"><h3>重试预填 · ${h(pMap[plat])}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
          ${rec.message ? `<div class="pf-err-box" title="${h(rec.message)}">${h(humanizePrefillMsg(rec.message, pMap[plat]))}</div>` : ''}
          <div class="modal-field"><span>内容声明</span>
            <select id="pfDecl">
              <option value="personal_opinion" ${d.declaration === 'personal_opinion' ? 'selected' : ''}>个人观点 / 仅供参考</option>
              <option value="ai_generated" ${d.declaration === 'ai_generated' ? 'selected' : ''}>含 AI 生成内容</option>
              <option value="none" ${d.declaration === 'none' ? 'selected' : ''}>不自动选</option>
            </select>
          </div>
          <div class="modal-field"><span>选项</span>
            <div class="modal-checks">
              <label><input type="checkbox" id="pfOrig" ${d.enableOriginal ? 'checked' : ''}>开启原创</label>
              <label><input type="checkbox" id="pfXhsAi" ${d.xhsAiNote ? 'checked' : ''}>小红书标 AI 合成</label>
              <label><input type="checkbox" id="pfWxNoLoc" ${d.wxHideLocation ? 'checked' : ''}>视频号不显示位置</label>
              <label><input type="checkbox" id="pfForceReplace" ${rec.status === 'draft_exists' ? 'checked' : ''}>覆盖已有草稿</label>
            </div>
          </div>
          ${plat === 'bili' ? `<div class="modal-field"><span>B站分区</span><input id="pfBiliPart" value="${h(d.biliPartition || '人工智能')}"></div><div class="modal-field"><span>B站简介（留空用标题）</span><input id="pfBiliDesc" placeholder="一句话简介"></div>` : ''}
          <div class="modal-field">
            <label style="display:flex;align-items:center;gap:8px;font-weight:var(--fw-medium)">
              <input type="checkbox" id="pfSchedOn" ${d.enabled ? 'checked' : ''}>
              <span>定时发布</span>
            </label>
            <input id="pfSchedAt" type="datetime-local" value="${h(defSched)}">
            <label style="display:flex;align-items:center;gap:8px;font-weight:var(--fw-medium);margin-top:6px">
              <input type="checkbox" id="pfAutoSubmit" ${d.autoSubmit ? 'checked' : ''}>
              <span>校验通过后自动提交定时并到点自动归档</span>
            </label>
          </div>
          <div class="modal-foot">
            <button class="btn" data-action="close-modal">取消</button>
            <button class="btn" data-action="verify-scheduled" data-plat="${h(plat)}">先查后台状态</button>
            <button class="btn btn-dark" data-action="confirm-prefill" data-only-plat="${h(plat)}">重试 ${h(pMap[plat])}</button>
          </div>
        `);
        return;
      }
      case 'confirm-prefill': {
        if (!curEp) return;
        if (pushUI?.status === 'running') return toast('正在预填中，请稍候…');
        const onlyPlat = btn.dataset.onlyPlat || '';
        const plats = onlyPlat
          ? [onlyPlat]
          : [...document.querySelectorAll('input[name="pfPlat"]:checked')].map(el => el.value);
        if (!plats.length) throw new Error('请至少勾选 1 个平台');
        const forceReplace = Boolean($('pfForceReplace')?.checked);
        const declaration = $('pfDecl')?.value || 'personal_opinion';
        const enableOriginal = $('pfOrig') ? Boolean($('pfOrig').checked) : true;
        const xhsAiNote = $('pfXhsAi') ? Boolean($('pfXhsAi').checked) : true;
        const wxHideLocation = $('pfWxNoLoc') ? Boolean($('pfWxNoLoc').checked) : true;
        const biliPartition = $('pfBiliPart')?.value?.trim() || '人工智能';
        const biliDesc = $('pfBiliDesc')?.value?.trim() || '';
        const schedOn = $('pfSchedOn') ? Boolean($('pfSchedOn').checked) : false;
        const scheduleAt = schedOn ? String($('pfSchedAt')?.value || '').replace('T', ' ').trim() : '';
        const autoSubmit = schedOn && ($('pfAutoSubmit') ? Boolean($('pfAutoSubmit').checked) : false);
        $('modal')?.close();
        const platScheds = {};
        if (schedOn && onlyPlat && scheduleAt) platScheds[onlyPlat] = scheduleAt;
        await _executePrefillTask(curEp, {
          plats,
          forceReplace,
          declaration,
          enableOriginal,
          xhsAiNote,
          wxHideLocation,
          biliPartition,
          biliDesc,
          scheduleAt,
          scheduleJitter: 0,
          platformSchedules: platScheds,
          autoSubmit,
          skipScheduled: !onlyPlat,
        });
        return;
      }
      case 'open-finder':
        if (curEp) await post('/api/pipeline/open', { stage: curEp.stage, folder_name: curEp.folder_name });
        return toast('已在 Finder 中打开该期文件夹');
      case 'open-new-ep': return showNewEpModal();
      case 'art-toggle-nav': {
        articleNavOpen = !articleNavOpen;
        return render();
      }
      case 'art-reload': {
        await fetchArticlesList(true);
        return toast('已重载 Obsidian 主线内容目录');
      }
      case 'art-new-modal': {
        const defChan = ['gzh', 'xhs_dy', 'x'].includes(articleChannelFilter) ? articleChannelFilter : 'gzh';
        return showNewArticleModal('', defChan);
      }
      case 'confirm-art-new': {
        const title = $('newArtTitleIn')?.value?.trim() || '';
        if (!title) throw new Error('请输入文章标题');
        const channel = $('newArtChannelSel')?.value || 'gzh';
        const created = await post('/api/articles/create', { title, channel });
        $('modal')?.close();
        articleStageView = 'draft';
        articleChannelFilter = channel;
        activeArticleDoc = created;
        activeArticleKey = created.id;
        articleMidTab = 'edit';
        tab = 'articles';
        await fetchArticlesList(true);
        return toast(`已新建并同步至 Obsidian：${created.filename}`);
      }
      case 'art-save':
      case 'art-refresh-html': {
        if (!activeArticleDoc || articleBusy) return;
        const doExport = action === 'art-refresh-html';
        const prevPhoneTop = $('artPhoneScroll')?.scrollTop || 0;
        const prevMdTop = $('artMdIn')?.scrollTop || 0;
        articleBusy = true;
        render();
        try {
          const plats = [...document.querySelectorAll('input[name="artPubPlat"]:checked')].map(el => el.value);
          const curChan = $('artChannelSel')?.value || activeArticleDoc.channel || 'gzh';
          const saved = await post('/api/articles/save', {
            stage: activeArticleDoc.stage,
            filename: activeArticleDoc.filename,
            title: $('artTitleIn')?.value?.trim() ?? activeArticleDoc.title,
            channel: curChan,
            content: $('artMdIn') ? $('artMdIn').value : activeArticleDoc.content,
            style: $('artStyleSel')?.value || activeArticleDoc.style || 'zen',
            cover_name: $('artCoverSel') ? $('artCoverSel').value : activeArticleDoc.cover_name,
            summary: $('artSummaryIn') ? $('artSummaryIn').value : activeArticleDoc.summary,
            x_copy: $('artXCopyIn') ? $('artXCopyIn').value : activeArticleDoc.x_copy,
            scheduled_at: $('artSchedAtIn') ? String($('artSchedAtIn').value || '').replace('T', ' ').trim() : activeArticleDoc.scheduled_at,
            scheduled_platforms: plats.length ? plats : (curChan === 'x' ? ['x'] : ['gzh']),
            export_html: doExport,
          });
          activeArticleDoc = saved;
          await fetchArticlesList(true);
          requestAnimationFrame(() => {
            if ($('artPhoneScroll')) $('artPhoneScroll').scrollTop = prevPhoneTop;
            if ($('artMdIn')) $('artMdIn').scrollTop = prevMdTop;
          });
          return toast(doExport ? `已保存 Obsidian 并导出公众号 HTML：${saved.html_file}` : `已实时同步写入 Obsidian：${saved.filename}`);
        } finally {
          articleBusy = false;
          render();
          requestAnimationFrame(() => {
            if ($('artPhoneScroll')) $('artPhoneScroll').scrollTop = prevPhoneTop;
            if ($('artMdIn')) $('artMdIn').scrollTop = prevMdTop;
          });
        }
      }
      case 'art-copy-body': {
        const bodyTxt = $('artMdIn')?.value || activeArticleDoc?.content || '';
        if (!bodyTxt.trim()) return toast('正文为空', 2500, 'error');
        await navigator.clipboard.writeText(bodyTxt);
        return toast('已复制文章正文');
      }
      case 'art-copy-summary': {
        const txt = $('artSummaryIn')?.value?.trim() || activeArticleDoc?.summary || '';
        if (!txt) return toast('摘要为空', 2500, 'error');
        await navigator.clipboard.writeText(txt);
        return toast('已复制摘要 / 备注');
      }
      case 'art-fill-x-suggest': {
        const sug = String(activeArticleDoc?.x_copy_suggested || '').trim();
        if (!sug) return toast('当前正文暂无可提炼内容');
        if ($('artXCopyIn')) $('artXCopyIn').value = sug;
        if (activeArticleDoc) activeArticleDoc.x_copy = sug;
        return toast('已填入正文提炼草稿，可自由修改或清空');
      }
      case 'art-copy-html': {
        if (!activeArticleDoc?.html) return toast('暂无可复制的 HTML', 2500, 'error');
        const htmlStr = activeArticleDoc.html;
        const plainStr = activeArticleDoc.content || activeArticleDoc.title || '';
        try {
          if (window.ClipboardItem && navigator.clipboard?.write) {
            const item = new ClipboardItem({
              'text/html': new Blob([htmlStr], { type: 'text/html' }),
              'text/plain': new Blob([plainStr], { type: 'text/plain' }),
            });
            await navigator.clipboard.write([item]);
            return toast('已复制富文本微信 HTML，切到公众号后台 Cmd+V 直接粘贴！');
          }
        } catch {}
        await navigator.clipboard.writeText(htmlStr);
        return toast('已复制 HTML 源码（建议用 Chrome/Edge 以支持富文本粘贴）');
      }
      case 'art-copy-title': {
        const txt = $('artTitleIn')?.value?.trim() || activeArticleDoc?.title || '';
        if (!txt) return toast('标题为空', 2500, 'error');
        await navigator.clipboard.writeText(txt);
        return toast('已复制文章标题');
      }
      case 'art-copy-x': {
        const txt = $('artXCopyIn')?.value?.trim() || activeArticleDoc?.x_copy || '';
        if (!txt) return toast('Twitter 文案为空', 2500, 'error');
        await navigator.clipboard.writeText(txt);
        return toast('已复制 Twitter 文案');
      }
      case 'art-fullscreen-preview': {
        if (!activeArticleDoc) return;
        const cov = activeArticleDoc.cover_url || '';
        openModal(`
          <div class="modal-head">
            <h3>公众号大屏预览 · ${h(activeArticleDoc.title || '')}</h3>
            <div style="display:flex;gap:8px">
              <button type="button" class="btn btn-dark btn-sm" data-action="art-copy-html">📋 复制微信 HTML</button>
              <button type="button" class="btn btn-sm" data-action="close-modal">关闭</button>
            </div>
          </div>
          <div class="art-full-preview-body">
            ${cov ? `<img src="${h(cov)}" style="width:100%;max-height:280px;object-fit:cover;border-radius:10px;margin-bottom:16px" alt="">` : ''}
            <h2 style="margin:0 0 8px;font-size:22px;color:var(--ink)">${h(activeArticleDoc.title || '')}</h2>
            <div style="font-size:var(--fs-xs);color:var(--muted);margin-bottom:18px;padding-bottom:12px;border-bottom:1px solid var(--border)">${h(state?.config?.gzh_name || wbSetup.account_name || wbSetup.brand_name || '公众号')} · ${fmtNum(activeArticleDoc.word_count || 0)} 字</div>
            ${activeArticleDoc.html || ''}
          </div>
        `, 'art-full-dlg');
        return;
      }
      case 'art-prefill-modal': {
        if (!activeArticleDoc) return;
        const _now = new Date();
        const todayStr = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
        const curChan = activeArticleDoc.channel || 'gzh';
        const defaultPlats = curChan === 'x' ? ['x'] : (articleShowXSync && String($('artXCopyIn')?.value || activeArticleDoc.x_copy || '').trim() ? ['gzh', 'x'] : ['gzh']);
        const curPlats = activeArticleDoc.scheduled_platforms?.length ? activeArticleDoc.scheduled_platforms : defaultPlats;
        const curSched = (activeArticleDoc.scheduled_at || `${todayStr} 20:00`).replace(' ', 'T').slice(0, 16);
        openModal(`
          <div class="modal-head"><h3>一键定时发布 · ${h(activeArticleDoc.title || '')}</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
          <div class="modal-field"><span>目标文字平台</span>
            <div class="modal-checks">
              ${curChan !== 'x' ? `<label><input type="checkbox" name="artPubPlat" value="gzh" ${curPlats.includes('gzh') ? 'checked' : ''}>微信公众号</label>` : ''}
              <label><input type="checkbox" name="artPubPlat" value="x" ${curPlats.includes('x') ? 'checked' : ''}>Twitter (X)</label>
            </div>
          </div>
          <div class="modal-field"><span>计划定时发布时间</span>
            <input id="artSchedAtIn" type="datetime-local" value="${h(curSched)}">
          </div>
          <div class="card-note">会先自动保存 Obsidian 原稿并导出最新微信 HTML，再用 ego-browser 打开对应后台预填内容（绝不自动点发送）。</div>
          <div class="modal-foot">
            <button class="btn" data-action="close-modal">取消</button>
            <button class="btn btn-dark" data-action="art-prefill">🚀 预填并打开后台</button>
          </div>
        `);
        return;
      }
      case 'art-gen-cover-modal': {
        if (!activeArticleDoc) return;
        openModal(`
          <div class="modal-head"><h3>✨ 一键生成文章封面（存入 06_公众号封面/）</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
          <div class="modal-field"><span>封面大字（1-2 行最佳）</span><input id="artCovHeadIn" value="${h($('artTitleIn')?.value?.trim() || activeArticleDoc.title || '')}"></div>
          <div class="modal-field"><span>副标题（选填）</span><input id="artCovSubIn" placeholder="例如：2026 年终真实复盘"></div>
          <div class="wb-form-row2">
            <div class="modal-field"><span>画幅比例</span>
              <select id="artCovRatioSel">
                <option value="gzh" selected>2.35:1 公众号横封 (900×383)</option>
                <option value="3x4">3:4 竖版封面 (900×1200)</option>
              </select>
            </div>
            <div class="modal-field"><span>风格配色</span>
              <select id="artCovThemeSel">
                <option value="zen" selected>留白禅意（暖白+青灰）</option>
                <option value="dark">深黑暖金（高对比）</option>
                <option value="warm">温润纸感（米黄+琥珀）</option>
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" data-action="close-modal">取消</button>
            <button class="btn btn-dark" data-action="confirm-art-gen-cover">立即生成并绑定</button>
          </div>
        `);
        return;
      }
      case 'confirm-art-gen-cover': {
        if (!activeArticleDoc) return;
        const headline = $('artCovHeadIn')?.value?.trim() || activeArticleDoc.title;
        const subline = $('artCovSubIn')?.value?.trim() || '';
        const ratio = $('artCovRatioSel')?.value || 'gzh';
        const theme = $('artCovThemeSel')?.value || 'zen';
        const updated = await post('/api/articles/generate-cover', {
          stage: activeArticleDoc.stage,
          filename: activeArticleDoc.filename,
          headline, subline, ratio, theme,
        });
        $('modal')?.close();
        activeArticleDoc = updated;
        await fetchArticlesList(true);
        return toast(`封面已生成并绑定：${updated.cover_name}`);
      }
      case 'art-prefill': {
        if (!activeArticleDoc || articleBusy) return;
        const plats = [...document.querySelectorAll('input[name="artPubPlat"]:checked')].map(el => el.value);
        if (!plats.length) throw new Error('请至少勾选 1 个发布平台（公众号 / Twitter）');
        const schedAt = String($('artSchedAtIn')?.value || '').replace('T', ' ').trim();
        $('modal')?.close();
        articleBusy = true;
        render();
        try {
          // Save current edits first
          await post('/api/articles/save', {
            stage: activeArticleDoc.stage,
            filename: activeArticleDoc.filename,
            title: $('artTitleIn')?.value?.trim() ?? activeArticleDoc.title,
            content: $('artMdIn') ? $('artMdIn').value : activeArticleDoc.content,
            style: $('artStyleSel')?.value || activeArticleDoc.style || 'zen',
            cover_name: $('artCoverSel') ? $('artCoverSel').value : activeArticleDoc.cover_name,
            x_copy: $('artXCopyIn') ? $('artXCopyIn').value : activeArticleDoc.x_copy,
            scheduled_at: schedAt,
            scheduled_platforms: plats,
            export_html: true,
          });
          toast('正在打开公众号 / Twitter 后台预填内容，请稍候…', 8000);
          const res = await post('/api/articles/prefill', {
            stage: activeArticleDoc.stage,
            filename: activeArticleDoc.filename,
            platforms: plats,
            scheduled_at: schedAt,
          });
          const msgs = (res.results || []).map(x => `${x.label}：${x.message}`).join('；');
          if (schedAt && activeArticleDoc.stage === 'draft') {
            articleStageView = 'scheduled';
            activeArticleKey = `scheduled:${activeArticleDoc.filename}`;
          }
          await fetchArticlesList(true);
          return toast(msgs || (schedAt ? '已完成预填并同步挪入 03_已定时/' : '已完成后台预填，请切换至浏览器核对'), 6000);
        } finally {
          articleBusy = false;
          render();
        }
      }
      case 'art-move-scheduled': {
        if (!activeArticleDoc || articleBusy) return;
        const _now = new Date();
        const todayStr = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
        const curSched = (activeArticleDoc.scheduled_at || `${todayStr} 20:00`).replace(' ', 'T').slice(0, 16);
        openModal(`
          <div class="modal-head"><h3>审核通过 · 挪入「03_已定时」</h3><button class="btn btn-sm" data-action="close-modal">关闭</button></div>
          <div class="modal-field"><span>定时发布时间（选填）</span><input id="artMoveSchedAtIn" type="datetime-local" value="${h(curSched)}"></div>
          <div class="card-note">确认后会先保存当前修改，并把本地 Obsidian 文件从 <b>02_待发/</b> 同步挪入 <b>03_已定时/</b>。</div>
          <div class="modal-foot">
            <button class="btn" data-action="close-modal">取消</button>
            <button class="btn btn-dark" data-action="confirm-art-move-scheduled">确认挪入 03_已定时</button>
          </div>
        `);
        return;
      }
      case 'confirm-art-move-scheduled': {
        if (!activeArticleDoc || articleBusy) return;
        const schedAt = String($('artMoveSchedAtIn')?.value || '').replace('T', ' ').trim();
        $('modal')?.close();
        articleBusy = true;
        render();
        try {
          await post('/api/articles/save', {
            stage: activeArticleDoc.stage,
            filename: activeArticleDoc.filename,
            title: $('artTitleIn')?.value?.trim() ?? activeArticleDoc.title,
            content: $('artMdIn') ? $('artMdIn').value : activeArticleDoc.content,
            summary: $('artSummaryIn') ? $('artSummaryIn').value : activeArticleDoc.summary,
            x_copy: $('artXCopyIn') ? $('artXCopyIn').value : activeArticleDoc.x_copy,
          });
          const moved = await post('/api/articles/move', {
            stage: activeArticleDoc.stage,
            filename: activeArticleDoc.filename,
            to_stage: 'scheduled',
            scheduled_at: schedAt,
          });
          articleStageView = 'scheduled';
          articleChannelFilter = 'all';
          activeArticleDoc = moved;
          activeArticleKey = moved.id;
          await fetchArticlesList(true);
          return toast(`已审核通过并同步挪入本地 03_已定时/${moved.filename}`);
        } finally {
          articleBusy = false;
          render();
        }
      }
      case 'art-move-draft': {
        if (!activeArticleDoc || activeArticleDoc.stage !== 'scheduled' || articleBusy) return;
        articleBusy = true;
        render();
        try {
          const moved = await post('/api/articles/move', {
            stage: 'scheduled',
            filename: activeArticleDoc.filename,
            to_stage: 'draft',
          });
          articleStageView = 'draft';
          articleChannelFilter = 'all';
          activeArticleDoc = moved;
          activeArticleKey = moved.id;
          await fetchArticlesList(true);
          return toast(`已退回并同步挪入本地 02_待发/${moved.filename}`);
        } finally {
          articleBusy = false;
          render();
        }
      }
      case 'art-archive': {
        if (!activeArticleDoc) return;
        const fromFolder = activeArticleDoc.folder || (activeArticleDoc.stage === 'scheduled' ? '03_已定时' : '02_待发');
        const ok = await showConfirm({
          title: '确认已发布并归档？',
          message: `将把「${activeArticleDoc.filename}」从本地 ${fromFolder}/ 移入 04_已发布-手工存档/（Obsidian 同步生效）。`,
          confirmText: '确认归档',
        });
        if (!ok) return;
        await post('/api/articles/archive', { stage: activeArticleDoc.stage, filename: activeArticleDoc.filename });
        activeArticleKey = '';
        activeArticleDoc = null;
        await fetchArticlesList(true);
        return toast('已移入本地 04_已发布-手工存档/');
      }
      case 'open-cluster-keywords': return showClusterKeywordsModal();
      case 'open-create-topic-kw': return showCreateTopicKeywordModal();
      case 'cc-goto-bench':
        radarSub = 'gallery';
        return switchTab('benchmarks');
      case 'cc-save':
        return await ccFlushSave(false);
      case 'cc-copy': {
        const cur = ccGetActive();
        if (!cur) return;
        const txt = ccBuildCopyText(cur);
        try {
          await navigator.clipboard.writeText(txt);
          return toast('已复制共创上下文，可直接粘贴进对话深聊');
        } catch {
          return toast('剪贴板写入失败，请检查浏览器权限', 4200, 'error');
        }
      }
      case 'cc-add-followup': {
        const cur = ccGetActive();
        const txt = String(ccFollowupDraft || $('ccFollowupIn')?.value || '').trim();
        if (!cur || !txt) return toast('请先输入补充想法或追问回答', 3000, 'error');
        if (ccDirty) await ccFlushSave(true);
        const d = await post('/api/cocreate/followup', { id: cur.id, text: txt });
        ccFollowupDraft = '';
        if (d?.session) {
          state.cocreate = (state.cocreate || []).map(x => x.id === d.session.id ? d.session : x);
        }
        render();
        return toast('已记录想法，点「重新碰撞」继续深挖');
      }
      case 'cc-create-episode': {
        const cur = ccGetActive();
        if (!cur) return;
        if (!String(cur.script || '').trim() && !String(cur.outline_text || '').trim()) {
          return toast('请先生成大纲或口播稿，再一键立项', 3600, 'error');
        }
        if (ccDirty) await ccFlushSave(true);
        const ok = await showConfirm({
          title: '一键立项进生产',
          message: `确认把「${cur.publish_title || cur.title}」建夹到「正在生产/」并写入口播稿与共创方案吗？`,
          confirmText: '确认立项',
        });
        if (!ok) return;
        const d = await post('/api/cocreate/create-episode', { id: cur.id, title: cur.publish_title || cur.title });
        await loadState();
        return toast(`已立项：${d?.created?.video_id || ''} · ${d?.created?.folder_name || ''}`);
      }
      case 'open-pred-model': return showPredModelModal();
      case 'pred-retrain':
      case 'pred-retrain-refresh': {
        if (predRetraining) return;
        const refreshPros = btn.dataset.action === 'pred-retrain-refresh';
        predRetraining = true;
        try {
          const res = await post('/api/prediction/retrain', { refresh_prospective: refreshPros });
          if (res.task_id) await pollTask(res.task_id, refreshPros ? '重训并刷新未发预测' : '预测模型重训评估');
          showPredModelModal();
        } finally {
          predRetraining = false;
          render();
        }
        return;
      }
      case 'confirm-new-ep': {
        if (_inFlightActions.has('confirm-new-ep')) return;
        const title = $('newEpTitle')?.value?.trim() || '';
        const publish_date = $('newEpDate')?.value?.trim() || '';
        if (!title) throw new Error('请输入本期选题标题');
        const occupied = _episodeOccupiedDateMap();
        if (publish_date && occupied.has(publish_date.slice(0, 10))) {
          throw new Error(`${publish_date} 已被 ${occupied.get(publish_date.slice(0, 10))} 占用，每天最多 1 条`);
        }
        let matIds = [];
        try { matIds = JSON.parse($('modal')?.dataset?.selectedMatIds || '[]') || []; } catch {}
        const pickedBtn = document.querySelector('#newEpKwList .newep-kw-chip.active');
        const pickedTopicId = pickedBtn?.dataset?.newepTopicId || '';
        _inFlightActions.add('confirm-new-ep');
        btn.disabled = true;
        try {
          const created = await post('/api/pipeline/create', { title, publish_date });
          if (created?.video_id) {
            if (pickedTopicId) {
              await post('/api/topics/update', { id: pickedTopicId, patch: { episode_id: created.video_id, decision: 'confirmed', need_dissect: false } });
            }
            if (matIds.length) {
              await Promise.all(matIds.map(async mid => {
                try {
                  const r = await post('/api/topics/from-material', { material_id: mid, title });
                  const tid = r?.topic?.id || r?.id;
                  if (tid) {
                    await post('/api/topics/update', { id: tid, patch: { episode_id: created.video_id, decision: 'confirmed', need_dissect: false } });
                  }
                } catch {}
              }));
            }
          }
          $('modal').close();
          if (created?.folder_name) studioEpKey = `producing:${created.folder_name}`;
          await loadState();
          return toast(matIds.length ? `已新建视频任务：${created.folder_name}（已关联 ${matIds.length} 条对标素材）` : `已新建视频任务：${created.folder_name}`);
        } finally {
          _inFlightActions.delete('confirm-new-ep');
          btn.disabled = false;
        }
      }
      case 'confirm-bind-schedule': {
        const tid = $('bindTopicId')?.value?.trim() || '';
        const mode = $('bindModeVal')?.value || 'existing';
        if (!tid) throw new Error('缺少选题 ID');
        let targetEpId = '';
        if (mode === 'new') {
          const title = $('bindNewEpTitle')?.value?.trim() || '选题待定';
          const publish_date = $('bindNewEpDate')?.value?.trim() || '';
          const created = await post('/api/pipeline/create', { title, publish_date });
          targetEpId = created?.video_id || '';
          if (created?.folder_name) studioEpKey = `producing:${created.folder_name}`;
        } else {
          targetEpId = $('bindEpSelect')?.value?.trim() || '';
        }
        if (!targetEpId) throw new Error('请选择要并入的视频排期');
        await post('/api/topics/update', { id: tid, patch: { episode_id: targetEpId, decision: 'confirmed', need_dissect: false } });
        $('modal').close();
        await loadState();
        topicSub = 'compare';
        saveUIState();
        switchTab('topics');
        requestAnimationFrame(() => document.getElementById(`cmpRow_${targetEpId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        return toast(`已绑定到 ${targetEpId}，可在「关联预测」查看`);
      }
      case 'confirm-add-topic-kw': {
        const mid = $('addTopicMid')?.value?.trim() || '';
        const rawIn = $('addTopicKwIn')?.value?.trim() || '';
        const keywords = _parseKwInput(rawIn);
        const keyword = keywords[0] || '';
        if (!mid) throw new Error('缺少素材 ID');
        const res = await post('/api/topics/from-material', { material_ids: [mid], keyword, keywords });
        const tid = res.topic_ids?.[0] || '';
        if (tid) activeTopicId = tid;
        topicSub = 'library';
        $('modal').close();
        await loadState();
        return toast(keywords.length ? `已加入「选题库」· ${keywords.join(' / ')}` : '已加入「选题库」');
      }
      case 'confirm-create-topic-kw': {
        const rawIn = $('newTopicKwIn')?.value?.trim() || '';
        const keywords = _parseKwInput(rawIn);
        if (!keywords.length) return toast('请填写选题标题或关键词');
        const account_scope = $('newTopicKwScope')?.value || scopePrimary();
        const category = $('newTopicCatSel')?.value || '待拍';
        const res = await post('/api/topics/create-keyword', { keywords, account_scope, category });
        topicSub = 'library';
        topicPoolMode = 'keywords';
        $('modal').close();
        await loadState();
        const added = Number(res?.added || 0);
        const reused = Number(res?.reused || 0);
        if (added && reused) return toast(`已新建 ${added} 个，${reused} 个已存在`);
        if (reused && !added) return toast('该选题已存在');
        return toast(`已新建「${category}」选题：${keywords.join(' / ')}`);
      }
      case 'confirm-edit-topic-kw': {
        const tid = $('editTopicKwTid')?.value?.trim() || '';
        const keywords = typeof window.__editTopicDraftKws === 'function' ? window.__editTopicDraftKws() : _parseKwInput($('editTopicKwIn')?.value || '');
        if (!tid) throw new Error('缺少选题 ID');
        const patch = { keywords };
        const tpNow = (state?.topics || []).find(x => x.id === tid);
        const renames = typeof window.__editTopicRenamePairs === 'function' ? window.__editTopicRenamePairs() : null;
        if (tpNow && renames && renames.size && Array.isArray(tpNow.used_keywords) && tpNow.used_keywords.length) {
          const nextUsed = tpNow.used_keywords.slice();
          for (const [newKw, oldKw] of renames.entries()) {
            const oldNk = _normTopicKw(oldKw);
            const idxU = nextUsed.findIndex(u => _normTopicKw(u) === oldNk);
            if (idxU >= 0 && !nextUsed.some(u => _normTopicKw(u) === _normTopicKw(newKw))) {
              nextUsed[idxU] = newKw;
            }
          }
          patch.used_keywords = nextUsed;
        }
        await post('/api/topics/update', { id: tid, patch });
        $('modal').close();
        await loadState();
        return toast(keywords.length ? `已保存 ${keywords.length} 个关键词` : '已清空关键词');
      }
      case 'confirm-link-bms': {
        const epId = $('linkBmEpId')?.value?.trim() || '';
        const checkedIds = [...document.querySelectorAll('#linkBmList input[type="checkbox"]:checked')].map(el => el.value).filter(Boolean);
        if (!epId) throw new Error('缺少排期编号');
        if (!checkedIds.length) throw new Error('请至少勾选 1 条对标素材');
        await Promise.all(checkedIds.map(id => post('/api/topics/update', { id, patch: { episode_id: epId, decision: 'confirmed', need_dissect: false } })));
        $('modal').close();
        await loadState();
        render();
        requestAnimationFrame(() => document.getElementById(`cmpRow_${epId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        return toast(`已为 ${epId} 关联 ${checkedIds.length} 条对标`);
      }
      case 'save-pub-meta': {
        if (!curEp) return;
        const res = await flushPubMetaSync({ skipPrediction: false, force: true });
        if (res) return toast(`已同步至本地 ${curEp.plan_file || '发布文案.md'}`);
        return;
      }
      case 'approve-episode': {
        if (!curEp || curEp.stage !== 'producing') return;
        await flushPubMetaSync({ skipPrediction: false, force: false }).catch(() => {});
        const parsedPub = $('pubContentIn')
          ? splitPubContent($('pubContentIn').value)
          : { body: curEp.publish_body || '', hashtags: curEp.hashtags || '' };
        const pubTitle = $('pubTitleIn')?.value?.trim() || curEp.publish_title || curEp.short_title;
        if (pubTitle) {
          const covInEl = $('covTitleIn');
          const syncPayload = {
            stage: curEp.stage,
            folder_name: curEp.folder_name,
            title: pubTitle,
            body: parsedPub.body,
            hashtags: parsedPub.hashtags || curEp.hashtags || '',
          };
          if (covInEl) syncPayload.cover_title = covInEl.value;
          const synced = await post('/api/pipeline/save-meta', syncPayload);
          curEp.publish_title = synced.publish_title || pubTitle;
          curEp.publish_body = synced.publish_body ?? parsedPub.body;
          curEp.hashtags = synced.hashtags ?? (parsedPub.hashtags || curEp.hashtags || '');
          if (covInEl && synced.cover_title !== undefined) curEp.cover_title = synced.cover_title;
          curEp.plan_file = synced.plan_file || curEp.plan_file;
          markPubMetaDirty(false);
        }
        let res;
        try {
          res = await post('/api/pipeline/approve', { folder_name: curEp.folder_name });
        } catch (e) {
          if (!e.canForce) throw e;
          const ok = await showConfirm({
            title: '检测到 5 分钟内刚修改过文件',
            message: `${e.message}\n\n未检测到 ChatCut 占用。如果是你刚导出的成片，可点「继续转入待发布」执行移夹。`,
            confirmText: '继续转入待发布',
          });
          if (!ok) return;
          res = await post('/api/pipeline/approve', { folder_name: curEp.folder_name, force: true });
        }
        if (res?.folder_name) studioEpKey = `ready:${res.folder_name}`;
        await loadState();
        toast(`✓ ${curEp.video_id} 已审核通过，转入「待发布」`);
        return;
      }
      case 'open-archive': if (curEp) showArchiveModal(curEp); return;
      case 'confirm-archive': {
        const plats = [...document.querySelectorAll('input[name="arcPlat"]:checked')].map(x => x.value);
        if (!plats.length) throw new Error('请至少勾选一个已发布平台');
        const arcPayload = {
          folder_name: btn.dataset.folder,
          title: $('arcTitle')?.value?.trim() || '',
          publish_date: $('arcDate')?.value || '',
          platforms: plats,
          template: $('arcTpl')?.value || 'auto',
        };
        let arcRes = null;
        try {
          arcRes = await post('/api/pipeline/archive', arcPayload);
        } catch (e) {
          if (!e.canForce) throw e;
          const ok = await showConfirm({
            title: '检测到 5 分钟内刚修改过文件',
            message: `${e.message}

未检测到 ChatCut 占用。确认已完成发布，现在移入「已发布/」？`,
            confirmText: '确认移入已发布',
          });
          if (!ok) return;
          arcRes = await post('/api/pipeline/archive', { ...arcPayload, force: true });
        }
        $('modal').close();
        studioEpKey = '';
        heroEpId = '';
        activeDiagVid = '';
        await loadState();
        const tplHint = arcRes?.template && arcRes.template !== '待标注' ? ` · 形态自动识别：${arcRes.template}` : '';
        return toast(`已更新为「已发布」${tplHint}：大屏、作品数据与台账已联动同步`, 5200);
      }
      case 'open-deals': return showDealsModal();
      case 'confirm-save-deal': {
        const brand = $('dealBrand')?.value?.trim() || '';
        if (!brand) throw new Error('请填写品牌或媒介名称');
        const res = await post('/api/deals/save', {
          id: $('dealEditId')?.value?.trim() || '',
          brand,
          date: $('dealDate')?.value || '',
          mode: $('dealMode')?.value || 'CPE 效果单',
          status: $('dealStatus')?.value || '询盘中',
          quote: $('dealQuote')?.value || 0,
          net: $('dealNet')?.value || 0,
          note: $('dealNote')?.value?.trim() || '',
        });
        await loadState();
        showDealsModal();
        return toast(`已保存商单：${res.brand}`);
      }
      case 'fill-sample-brief':
        briefDraft = state.sample_brief || '';
        briefResult = await post('/api/brief', { brief: briefDraft });
        return render();
      case 'analyze-brief':
        briefDraft = $('briefInput')?.value || '';
        briefResult = await post('/api/brief', { brief: briefDraft });
        return render();
      case 'open-schedule-modal':
        return showScheduleModal();
      case 'open-settings-modal':
        return openSettingsModal('general');
      case 'switch-settings-tab': {
        const target = ['general', 'platforms', 'shortcuts'].includes(btn.dataset.settingsTab) ? btn.dataset.settingsTab : 'general';
        if (target === settingsModalTab) return;
        settingsModalTab = target;
        recordingScId = '';
        return renderSettingsModal();
      }
      case 'reopen-setup-wizard':
        return openSetupWizard(1);
      case 'save-general-settings': {
        const payload = {
          workspace: ($('setWorkspace')?.value || '').trim(),
          brand_name: ($('setBrandName')?.value || '').trim() || '自媒体',
          brand_sub: ($('setBrandSub')?.value || '').trim() || '工作台',
          account_name: ($('setAccountName')?.value || '').trim(),
          direction: ($('setDirection')?.value || '').trim(),
          builder: $('setBuilder')?.value || 'none',
          openai_base_url: ($('setOaiUrl')?.value || '').trim(),
          openai_model: ($('setOaiModel')?.value || '').trim(),
          features: {
            ...wbSetup.features,
            sponsor: Boolean($('setFeatSponsor')?.checked),
            extra_platforms: Boolean($('setFeatExtra')?.checked),
            getnote: Boolean($('setFeatGetnote')?.checked),
            feishu: Boolean($('setFeatFeishu')?.checked),
            tikhub: false,
          },
        };
        const keyVal = ($('setOaiKey')?.value || '').trim();
        if (keyVal) payload.openai_api_key = keyVal;
        const res = await post('/api/setup/complete', payload);
        wbSetup = {
          ...wbSetup,
          ...payload,
          bound_workspace: res?.bound_workspace || payload.workspace || wbSetup.workspace,
          has_openai_key: Boolean(res?.has_openai_key ?? wbSetup.has_openai_key),
          setup_completed: true,
        };
        if ($('brandLogo')) $('brandLogo').textContent = wbSetup.brand_name;
        if ($('brandSub')) $('brandSub').textContent = wbSetup.brand_sub;
        document.title = `${wbSetup.brand_name} · ${wbSetup.brand_sub}`;
        if (!wbSetup.features.sponsor && tab === 'sponsor') tab = 'overview';
        $('modal')?.close();
        toast(res?.workspace_changed ? '设置已保存（新工作目录需重启生效）' : '设置已保存');
        await loadState({ force: true });
        return;
      }
      case 'open-platforms-modal':
        return openSettingsModal('platforms');
      case 'reset-ov-platforms': {
        saveOvPlatforms({ ...DEFAULT_OV_PLATS });
        const box = $('ovPlatToggleGrid');
        if (box) {
          box.querySelectorAll('input[data-ov-plat]').forEach(inp => {
            inp.checked = Boolean(DEFAULT_OV_PLATS[inp.dataset.ovPlat]);
          });
        }
        render();
        toast('已恢复默认（前 4 个开启，X / YouTube 关闭）');
        return;
      }
      case 'open-shortcuts-modal':
        return openShortcutsModal();
      case 'reset-shortcuts': {
        if (!shortcutDraft) return;
        shortcutDraft.enabled = true;
        shortcutDraft.directEnabled = true;
        shortcutDraft.bindings = { ...DEFAULT_SHORTCUT_BINDINGS };
        recordingScId = '';
        shortcutModalMsg = { tone: 'ok', text: '已恢复默认键位（一级切换 [ / ]，二级切换 Q / E，上下切换 W / S，数字直达开启），点「保存设置」生效' };
        return renderShortcutsModal();
      }
      case 'save-shortcuts': {
        if (!shortcutDraft) return;
        recordingScId = '';
        shortcutConfig = {
          enabled: Boolean(shortcutDraft.enabled),
          directEnabled: Boolean(shortcutDraft.directEnabled),
          bindings: { ...shortcutDraft.bindings }
        };
        saveShortcutConfig(shortcutConfig);
        $('modal').close();
        renderHeader();
        return toast(shortcutConfig.enabled ? '已保存工作台快捷键设置' : '已关闭工作台标签快捷键');
      }
      case 'add-sched-slot': {
        const list = $('schedTimesList');
        if (!list) return;
        const rows = list.querySelectorAll('.sched-slot-row');
        if (rows.length >= 6) return toast('最多支持设置 6 个定时时间点', 3000, 'error');
        list.insertAdjacentHTML('beforeend', schedSlotRowHtml('12:30', true));
        list.querySelectorAll('.sched-slot-row').forEach(row => {
          if (!row.querySelector('[data-action="rm-sched-slot"]')) {
            row.insertAdjacentHTML('beforeend', '<button type="button" class="btn btn-sm" data-action="rm-sched-slot">移除</button>');
          }
        });
        return;
      }
      case 'rm-sched-slot': {
        const list = $('schedTimesList');
        const row = btn.closest('.sched-slot-row');
        if (!list || !row) return;
        if (list.querySelectorAll('.sched-slot-row').length <= 1) return toast('至少保留 1 个采集时段');
        row.remove();
        if (list.querySelectorAll('.sched-slot-row').length === 1) {
          list.querySelector('[data-action="rm-sched-slot"]')?.remove();
        }
        return;
      }
      case 'reset-sched-defaults': {
        const list = $('schedTimesList');
        if (!list) return;
        list.innerHTML = ['10:10', '22:10'].map(t => schedSlotRowHtml(t, true)).join('');
        return;
      }
      case 'save-schedule': {
        const enabled = Boolean($('schedEnabled')?.checked);
        const aiBrief = Boolean($('schedAiBrief')?.checked);
        const times = [...document.querySelectorAll('#schedTimesList .sched-time-in')]
          .map(el => String(el.value || '').trim())
          .filter(Boolean);
        if (!times.length) throw new Error('请至少填写 1 个采集时间');
        const updated = await post('/api/metrics/schedule', { enabled, times, ai_brief: aiBrief });
        if (state) state.metrics_schedule = updated;
        $('modal').close();
        renderHeader();
        return toast(updated.enabled ? `已保存定时采集（${(updated.times || []).join('、')}）` : '已关闭工作台自动定时采集');
      }
      case 'open-briefing-modal':
        return showBriefingModal(btn.dataset.briefId || '');
      case 'switch-briefing':
        return showBriefingModal(btn.dataset.briefId || '');
      case 'run-briefing-only': {
        if (briefingRunning) return;
        briefingRunning = true;
        btn.disabled = true;
        btn.textContent = '生成中…';
        render();
        try {
          const res = await post('/api/metrics/briefing', {});
          if (res.task_id) await pollTask(res.task_id, '数据简报生成');
          briefingRunning = false;
          if (state?.metrics_briefings?.length) showBriefingModal(state.metrics_briefings[0].id);
        } finally {
          briefingRunning = false;
          render();
        }
        return;
      }
    }
  } catch (err) {
    dissectingId = '';
    toast(err?.message || '操作未完成', 4200, 'error');
  }
});
document.addEventListener('compositionstart', e => {
  if (e.target?.id === 'radarSearch' || e.target?.id === 'studySearch' || e.target?.id === 'creatorSearch' || e.target?.id === 'topicLibSearch') isComposingSearch = true;
});

document.addEventListener('compositionend', e => {
  if (e.target?.id === 'radarSearch') {
    isComposingSearch = false;
    syncSearchClearBtn(e.target);
    radarQuery = e.target.value;
    radarPage = 1;
    updateGalleryResultsDOM();
  } else if (e.target?.id === 'studySearch') {
    isComposingSearch = false;
    syncSearchClearBtn(e.target);
    studyQuery = e.target.value;
    studyPage = 1;
    if (window.__updateStudyDOM) window.__updateStudyDOM();
  } else if (e.target?.id === 'creatorSearch') {
    isComposingSearch = false;
    syncSearchClearBtn(e.target);
    creatorQuery = e.target.value;
    creatorPage = 1;
    if (window.__updateCreatorsDOM) window.__updateCreatorsDOM();
  } else if (e.target?.id === 'topicLibSearch') {
    isComposingSearch = false;
    syncSearchClearBtn(e.target);
    topicLibQuery = e.target.value;
    updateTopicLibResultsDOM();
  }
});

document.addEventListener('input', e => {
  if (e.target.dataset?.prepScript) {
    const cached = prepDocsCache.get(prepEpKey);
    if (cached) {
      cached['口播稿.md'] = mergeScriptDoc(cached['口播稿.md'] || '', e.target.value);
    }
    let ds = prepDocsDirty.get(prepEpKey);
    if (!ds) { ds = new Set(); prepDocsDirty.set(prepEpKey, ds); }
    ds.add('口播稿.md');
    const saveBtn = document.querySelector('[data-prep-save="口播稿.md"]');
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.classList.add('btn-accent');
      saveBtn.textContent = '保存同步到本地';
    }
    return;
  }
  if (e.target.dataset?.prepTa) {
    const dname = e.target.dataset.prepTa;
    const cached = prepDocsCache.get(prepEpKey);
    if (cached) cached[dname] = e.target.value;
    let ds = prepDocsDirty.get(prepEpKey);
    if (!ds) { ds = new Set(); prepDocsDirty.set(prepEpKey, ds); }
    ds.add(dname);
    const saveBtn = document.querySelector(`[data-prep-save="${CSS.escape(dname)}"]`);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.classList.add('btn-accent');
      saveBtn.textContent = '保存同步';
    }
    return;
  }
  if (e.target.id === 'vidSeek' || e.target.id === 'bmSeek' || e.target.id === 'hookSeek' || e.target.id === 'modalSeek') {
    const seekMap = {
      vidSeek: 'studioVideo',
      bmSeek: 'bmVideo',
      hookSeek: 'hookVideo',
      modalSeek: 'modalVideo',
    };
    const vid = $(seekMap[e.target.id]);
    if (vid && vid.duration) vid.currentTime = (Number(e.target.value) / 1000) * vid.duration;
    return;
  }
  if (e.target.id === 'pubTitleIn' || e.target.id === 'pubContentIn' || e.target.id === 'covTitleIn') {
    if (e.target.id === 'pubTitleIn') {
      const lenEl = $('pubTitleLen');
      if (lenEl) {
        lenEl.textContent = String(e.target.value.length);
        lenEl.classList.toggle('is-over', e.target.value.length > 20);
      }
      const mineSimTitle = document.querySelector('.sim-note.mine .sim-t');
      if (mineSimTitle) mineSimTitle.textContent = e.target.value || '待拟发布标题';
    }
    if (e.target.id === 'pubContentIn') {
      const splitEl = $('pubTagSplitMeta');
      if (splitEl) {
        const cnt = _topicSplitCounts(e.target.value);
        splitEl.textContent = `小红书·B站 ${cnt.xhsBili}/10 · 抖·视 ${cnt.dyWx}/5`;
        splitEl.classList.toggle('is-warn', cnt.total > 10);
      }
    }
    if (e.target.id === 'covTitleIn') {
      const stEl = $('covConfState');
      if (stEl) {
        stEl.className = 'tag amber';
        stEl.textContent = '待确认';
      }
      const cfBtn = $('covConfirmBtn');
      if (cfBtn) cfBtn.classList.add('btn-accent');
    }
    schedulePubMetaAutoSync();
    return;
  }
  if (e.target.id === 'pubBiliPart' && pubSchedDraft) {
    pubSchedDraft.biliPartition = e.target.value.trim() || '人工智能';
    _savePubDraftSnapshot(pubSchedDraft);
    persistPubSettingsPatch({ publish_bili_partition: pubSchedDraft.biliPartition }, true);
    return;
  }
  if (e.target.id === 'briefInput') {
    briefDraft = e.target.value;
    return;
  }
  if (e.target.id === 'ccPoolSearch') {
    syncSearchClearBtn(e.target);
    if (e.isComposing || isComposingSearch) return;
    ccPoolQuery = e.target.value;
    _debouncedRun('ccPool', () => ccUpdatePoolDOM(), 100);
    return;
  }
  if (e.target.id === 'ccFollowupIn') {
    ccFollowupDraft = e.target.value;
    return;
  }
  if (e.target.dataset?.ccField) {
    const cur = ccGetActive();
    if (!cur) return;
    const f = e.target.dataset.ccField;
    if (f === 'hashtags') {
      cur.hashtags = e.target.value.split(/[\s,，]+/).map(x => x.trim()).filter(Boolean).map(x => x.startsWith('#') ? x : '#' + x).slice(0, 10);
    } else {
      cur[f] = e.target.value;
    }
    if (f === 'script') {
      const meta = $('ccScriptMeta');
      if (meta) {
        const n = String(cur.script || '').replace(/\s+/g, '').length;
        meta.textContent = n ? `${n} 字 · 约 ${Math.max(1, Math.round(n / 4.2))} 秒` : '';
      }
    }
    if (f === 'publish_title') {
      const tl = $('ccTitleLen');
      if (tl) {
        const len = String(cur.publish_title || '').length;
        tl.textContent = `${len}/20`;
        tl.classList.toggle('is-over', len > 20);
      }
    }
    ccScheduleSave();
    return;
  }
  if (e.target.dataset?.ccQIdx != null) {
    const cur = ccGetActive();
    const idx = Number(e.target.dataset.ccQIdx);
    if (!cur || !Array.isArray(cur.questions) || !cur.questions[idx]) return;
    cur.questions[idx].answer = e.target.value;
    ccScheduleSave();
    return;
  }
  if (e.target.id === 'radarSearch') {
    syncSearchClearBtn(e.target);
    if (e.isComposing || isComposingSearch) return;
    radarQuery = e.target.value;
    radarPage = 1;
    _debouncedRun('radar', () => updateGalleryResultsDOM(), 120);
    return;
  }
  if (e.target.id === 'studySearch') {
    syncSearchClearBtn(e.target);
    if (e.isComposing || isComposingSearch) return;
    studyQuery = e.target.value;
    studyPage = 1;
    _debouncedRun('study', () => { if (window.__updateStudyDOM) window.__updateStudyDOM(); }, 120);
    return;
  }
  if (e.target.id === 'creatorSearch') {
    syncSearchClearBtn(e.target);
    if (e.isComposing || isComposingSearch) return;
    creatorQuery = e.target.value;
    creatorPage = 1;
    _debouncedRun('creator', () => { if (window.__updateCreatorsDOM) window.__updateCreatorsDOM(); }, 120);
    return;
  }
  if (e.target.id === 'topicLibSearch') {
    syncSearchClearBtn(e.target);
    if (e.isComposing || isComposingSearch) return;
    topicLibQuery = e.target.value;
    _debouncedRun('topicLib', () => updateTopicLibResultsDOM(), 120);
    return;
  }
  if (e.target.id === 'impText') {
    const val = e.target.value;
    if (!impTargetManual) {
      setImportTargetUI(detectImportTarget(val, radarSub === 'creators' ? 'creator' : 'material'));
    }
    clearTimeout(impClassifyTimer);
    if (!val.trim()) {
      impScopeManual = false;
      runImportScopeClassify('local', { force: true });
    } else if (!impScopeManual) {
      impClassifyTimer = setTimeout(() => runImportScopeClassify('local'), 180);
    }
    return;
  }
  if (e.target.id === 'artTitleIn' && activeArticleDoc) {
    const newTitle = e.target.value;
    const trimmed = newTitle.trim();
    const maxLen = activeArticleDoc.channel === 'xhs_dy' ? 20 : 64;
    if ($('artTitleLen')) {
      $('artTitleLen').textContent = String(newTitle.length);
      $('artTitleLen').style.color = newTitle.length > maxLen ? 'var(--red)' : 'var(--ink)';
    }
    if ($('artPhoneHeadTitle')) $('artPhoneHeadTitle').textContent = trimmed || '未命名文章';
    const actNavTitle = document.querySelector('#artNavList .art-nav-item.active .art-nav-title');
    if (actNavTitle) actNavTitle.textContent = trimmed || '未命名文章';
    const mdEl = $('artMdIn');
    if (mdEl && trimmed) {
      const curMd = mdEl.value;
      if (/^#\s+.*$/m.test(curMd)) {
        mdEl.value = curMd.replace(/^#\s+.*$/m, `# ${trimmed}`);
      }
    }
    return;
  }
  if (e.target.id === 'qNet' || e.target.id === 'qRebate') {
    quoteNet = Math.max(0, Number($('qNet')?.value || 0));
    quoteRebate = Number($('qRebate')?.value || 30);
    const denom = Math.max(0.1, 1 - 0.10 - Math.min(60, Math.max(0, quoteRebate)) / 100);
    const gross = Math.round(quoteNet / denom);
    if ($('rebLbl')) $('rebLbl').textContent = `${quoteRebate}%`;
    if ($('quotePrice')) $('quotePrice').textContent = `¥${fmtNum(gross)}`;
  }
});

document.addEventListener('change', async e => {
  if (e.target.dataset?.pubPlat && pubSchedDraft) {
    const pk = e.target.dataset.pubPlat;
    pubSchedDraft.platforms[pk] = Boolean(e.target.checked);
    _savePubDraftSnapshot(pubSchedDraft);
    _paintPubSchedTiles();
    return;
  }
  if (e.target.id === 'pubSchedOn' && pubSchedDraft) {
    pubSchedDraft.enabled = Boolean(e.target.checked);
    const dis = !pubSchedDraft.enabled;
    ['pubJitterSel', 'pubRerollBtn', 'pubSchedDate', 'pubTimeBtn'].forEach(id => {
      const el = $(id);
      if (el) el.disabled = dis;
    });
    document.querySelectorAll('[data-action="set-pub-submit-mode"]').forEach(el => { el.disabled = dis; });
    if (dis) _closePubTimePop();
    _savePubDraftSnapshot(pubSchedDraft);
    _paintPubSchedTiles();
    return;
  }
  if (e.target.id === 'pubSchedDate' && pubSchedDraft) {
    if (e.target.value) {
      pubSchedDraft.date = e.target.value;
      const actEps = activeEpisodes();
      const curEp = actEps.find(x => `${x.stage}:${x.folder_name}` === pubSchedDraft.epKey) || actEps[0];
      ensurePubSchedDraft(curEp, true);
      _paintPubSchedTiles();
    }
    return;
  }
  if (e.target.id === 'pubJitterSel' && pubSchedDraft) {
    const j = Math.max(0, Math.min(30, Math.round(Number(e.target.value) || 0)));
    pubSchedDraft.jitter = j;
    const actEps = activeEpisodes();
    const curEp = actEps.find(x => `${x.stage}:${x.folder_name}` === pubSchedDraft.epKey) || actEps[0];
    ensurePubSchedDraft(curEp, true);
    _paintPubSchedTiles();
    persistPubSettingsPatch({ publish_schedule_jitter: j }, true);
    return;
  }
  if (e.target.id === 'pubDeclSel' && pubSchedDraft) {
    pubSchedDraft.declaration = e.target.value || 'personal_opinion';
    _savePubDraftSnapshot(pubSchedDraft);
    persistPubSettingsPatch({ publish_declaration: pubSchedDraft.declaration }, true);
    return;
  }
  if (['pubOptOrig', 'pubOptXhsAi', 'pubOptWxNoLoc', 'pubOptForceReplace'].includes(e.target.id) && pubSchedDraft) {
    const on = Boolean(e.target.checked);
    const lbl = e.target.closest('.pub-chip-tog');
    if (lbl) lbl.classList.toggle('is-on', on);
    if (e.target.id === 'pubOptOrig') { pubSchedDraft.enableOriginal = on; persistPubSettingsPatch({ publish_enable_original: on }, true); }
    else if (e.target.id === 'pubOptXhsAi') { pubSchedDraft.xhsAiNote = on; persistPubSettingsPatch({ publish_xhs_ai_note: on }, true); }
    else if (e.target.id === 'pubOptWxNoLoc') { pubSchedDraft.wxHideLocation = on; persistPubSettingsPatch({ publish_wx_hide_location: on }, true); }
    else if (e.target.id === 'pubOptForceReplace') { pubSchedDraft.forceReplace = on; }
    _savePubDraftSnapshot(pubSchedDraft);
    return;
  }
  if (e.target.id === 'bmVideoInput' || e.target.id === 'bmVideoInputRight') {
    const file = e.target.files?.[0];
    const tid = e.target.dataset.uploadTopic || activeTopicId;
    e.target.value = '';
    if (file) {
      try {
        await uploadBenchmarkFile(file, tid);
      } catch (err) {
        toast(err.message, 4200, 'error');
      }
    }
    return;
  }
  if (e.target.name === 'impScopeChk') {
    impScopeManual = true;
    impClassifySeq++;
    clearTimeout(impClassifyTimer);
    setImportScopeHint('');
    return;
  }
  if (e.target.id === 'artStyleSel' && activeArticleDoc) {
    const newStyle = e.target.value;
    try {
      const saved = await post('/api/articles/save', {
        stage: activeArticleDoc.stage,
        filename: activeArticleDoc.filename,
        content: $('artMdIn') ? $('artMdIn').value : activeArticleDoc.content,
        title: $('artTitleIn')?.value?.trim() ?? activeArticleDoc.title,
        style: newStyle,
      });
      activeArticleDoc = saved;
      render();
      toast(`已切换排版风格：${newStyle}`);
    } catch (err) { toast(err.message, 3200, 'error'); }
    return;
  }
  if (e.target.id === 'artTitleIn' && activeArticleDoc) {
    const nextTitle = e.target.value.trim();
    if (!nextTitle || nextTitle === activeArticleDoc.title) return;
    try {
      const saved = await post('/api/articles/save', {
        stage: activeArticleDoc.stage,
        filename: activeArticleDoc.filename,
        title: nextTitle,
        content: $('artMdIn') ? $('artMdIn').value : undefined,
      });
      activeArticleDoc = saved;
      const stagePool = getStageArticlesPool();
      const hit = stagePool.find(x => x.id === saved.id);
      if (hit) hit.title = saved.title;
      toast('标题已同步修改到本地 Obsidian 文件');
    } catch (err) { toast(err.message, 3200, 'error'); }
    return;
  }
  if (e.target.id === 'artChannelSel' && activeArticleDoc) {
    const newChan = e.target.value;
    try {
      const saved = await post('/api/articles/save', {
        stage: activeArticleDoc.stage,
        filename: activeArticleDoc.filename,
        channel: newChan,
      });
      activeArticleDoc = saved;
      if (articleChannelFilter !== 'all') articleChannelFilter = newChan;
      await fetchArticlesList(true);
      toast(`已调整发布归属：${saved.channel_label || newChan}`);
    } catch (err) { toast(err.message, 3200, 'error'); }
    return;
  }
  if (e.target.id === 'artSyncXToggle') {
    if (activeArticleDoc && $('artSummaryIn')) activeArticleDoc.summary = $('artSummaryIn').value;
    if (activeArticleDoc && $('artXCopyIn')) activeArticleDoc.x_copy = $('artXCopyIn').value;
    articleShowXSync = Boolean(e.target.checked);
    render();
    return;
  }
  if (e.target.id === 'artCoverSel' && activeArticleDoc) {
    try {
      const saved = await post('/api/articles/save', {
        stage: activeArticleDoc.stage,
        filename: activeArticleDoc.filename,
        cover_name: e.target.value,
      });
      activeArticleDoc = saved;
      render();
      toast(e.target.value ? `已绑定封面：${e.target.value}` : '已取消绑定封面');
    } catch (err) { toast(err.message, 3200, 'error'); }
    return;
  }
  if (e.target.id === 'radarSortSel') { radarSort = e.target.value; radarPage = 1; return updateGalleryResultsDOM(); }
  if (e.target.id === 'studySortSel') { studySort = e.target.value; studyPage = 1; return window.__updateStudyDOM ? window.__updateStudyDOM() : render(); }
  if (e.target.id === 'topicLibSortSel') { topicLibSort = e.target.value; return updateTopicLibResultsDOM(); }
  if (e.target.id === 'kwSortSel') { kwSort = e.target.value; return updateTopicLibResultsDOM(); }
  if (e.target.id === 'radarPageSizeSel' || e.target.dataset.rpagesize !== undefined) {
    radarPageSize = Number(e.target.value) || 20;
    localStorage.setItem('qc_radar_ps', String(radarPageSize));
    radarPage = 1;
    window.scrollTo(0, 0);
    return render();
  }
  if (e.target.id === 'studyPageSizeSel' || e.target.dataset.spagesize !== undefined) {
    studyPageSize = Number(e.target.value) || 20;
    studyPage = 1;
    window.scrollTo(0, 0);
    return render();
  }
  if (e.target.id === 'creatorSortSel') { creatorSort = e.target.value; creatorPage = 1; return render(); }
  if (e.target.id === 'creatorPageSizeSel' || e.target.dataset.cpagesize !== undefined) {
    creatorPageSize = Number(e.target.value) || 20;
    localStorage.setItem('qc_creator_ps', String(creatorPageSize));
    creatorPage = 1;
    window.scrollTo(0, 0);
    return render();
  }
  if (e.target.id === 'scEnabled' && shortcutDraft) {
    shortcutDraft.enabled = Boolean(e.target.checked);
    if (recordingScId) {
      recordingScId = '';
      renderShortcutsModal();
    }
    return;
  }
  if (e.target.id === 'scDirectEnabled' && shortcutDraft) {
    shortcutDraft.directEnabled = Boolean(e.target.checked);
    if (!shortcutDraft.directEnabled && SHORTCUT_SLOTS.find(s => s.id === recordingScId)?.group === 'tabs') {
      recordingScId = '';
    }
    renderShortcutsModal();
    return;
  }
  if (e.target.id === 'reportVidSel') {
    reportVid = e.target.value;
    try {
      const rep = await post('/api/report', { video_id: reportVid });
      if (e.target.value === reportVid) {
        clientReport = rep;
        render();
      }
    } catch (err) {
      toast(err?.message || '战报加载失败', 4200, 'error');
    }
  }
});

$('lightbox').addEventListener('click', e => {
  if (e.target.closest('.lb-safe-wrap') && !e.target.closest('[data-action="close-lightbox"]')) return;
  $('lightbox').close();
});
$('modal').addEventListener('click', e => {
  if (e.target === $('modal')) $('modal').close();
});
$('modal').addEventListener('cancel', e => {
  if (recordingScId || Date.now() < suppressModalCancelUntil) {
    e.preventDefault();
  }
});
$('modal').addEventListener('close', () => {
  recordingScId = '';
  shortcutDraft = null;
  shortcutModalMsg = null;
  studyModalMatId = '';
  window.__editTopicDraftKws = null;
  window.__editTopicRenamePairs = null;
  $('modal').className = 'modal-dlg';
  if (_modalOpenerEl && _modalOpenerEl.isConnected) {
    try { _modalOpenerEl.focus(); } catch {}
  }
  _modalOpenerEl = null;
});
$('videoDlg').addEventListener('click', e => {
  if (e.target === $('videoDlg')) closeVideoModal();
});
$('videoDlg').addEventListener('cancel', e => {
  e.preventDefault();
  closeVideoModal();
});
$('confirmDlg').addEventListener('click', e => {
  if (e.target === $('confirmDlg')) return closeConfirm(false);
  const btn = e.target.closest('[data-confirm]');
  if (btn) closeConfirm(btn.dataset.confirm === '1');
});
$('confirmDlg').addEventListener('cancel', e => {
  e.preventDefault();
  closeConfirm(false);
});

function activeReviewVideo() {
  if ($('videoDlg')?.open) return $('modalVideo');
  if ($('modal')?.open || $('confirmDlg')?.open || $('lightbox')?.open) return null;
  if (tab === 'studio') return $('studioVideo');
  return null;
}

function handleWorkbenchTabShortcut(e) {
  if (!shortcutConfig.enabled) return false;
  if (e.isComposing || isComposingSearch || e.keyCode === 229 || e.repeat) return false;
  if ($('modal')?.open || $('videoDlg')?.open || $('confirmDlg')?.open || $('lightbox')?.open) return false;
  if (isTextInputElement(e.target) || isTextInputElement(document.activeElement)) return false;
  const pressed = eventModifierKey(e);
  if (!pressed) return false;
  const activeSlots = shortcutConfig.directEnabled ? SHORTCUT_SLOTS : SHORTCUT_SLOTS.filter(s => s.group !== 'tabs');
  const matched = activeSlots.find(s => shortcutConfig.bindings[s.id] === pressed);
  if (!matched) return false;
  e.preventDefault();
  if (matched.id === 'prevTab' || matched.id === 'nextTab') {
    const idx = Math.max(0, TABS.findIndex(t => t.id === tab));
    const delta = matched.id === 'prevTab' ? -1 : 1;
    const next = TABS[(idx + delta + TABS.length) % TABS.length]?.id;
    if (next && next !== tab) switchTab(next);
    return true;
  }
  if (matched.id === 'prevSubTab' || matched.id === 'nextSubTab') {
    const delta = matched.id === 'prevSubTab' ? -1 : 1;
    if (tab === 'overview') {
      const heroPool = getOverviewHeroPool();
      if (!heroPool.length) return false;
      const heroIdx = Math.max(0, heroPool.findIndex(v => v.id === heroEpId));
      const target = delta < 0
        ? (heroIdx + 1 < heroPool.length ? heroPool[heroIdx + 1] : null)
        : (heroIdx > 0 ? heroPool[heroIdx - 1] : null);
      if (target?.id) { heroEpId = target.id; saveUIState(); render(); }
      return true;
    }
    if (tab === 'benchmarks') {
      const list = ['gallery', 'creators', 'study'];
      const cur = list.includes(radarSub) ? radarSub : list[0];
      const next = list[(list.indexOf(cur) + delta + list.length) % list.length];
      if (next !== radarSub) { radarSub = next; saveUIState(); render(); }
      return true;
    }
    if (tab === 'topics') {
      const list = ['library', 'cocreate', 'compare', 'used'];
      const cur = list.includes(topicSub) ? topicSub : list[0];
      const next = list[(list.indexOf(cur) + delta + list.length) % list.length];
      if (next !== topicSub) { topicSub = next; saveUIState(); render(); }
      return true;
    }
    if (tab === 'studio') {
      const list = activeEpisodes().map(x => `${x.stage}:${x.folder_name}`);
      if (!list.length) return false;
      const cur = list.includes(studioEpKey) ? studioEpKey : list[0];
      const next = list[(list.indexOf(cur) + delta + list.length) % list.length];
      if (next !== studioEpKey) { studioEpKey = next; saveUIState(); render(); }
      return true;
    }
    if (tab === 'lab') {
      if (!(state?.dashboard?.videos || []).length) return false;
      const list = ['xhs', 'dy', 'wx', 'bili'];
      const cur = list.includes(labPlat) ? labPlat : list[0];
      const next = list[(list.indexOf(cur) + delta + list.length) % list.length];
      if (next !== labPlat) { labPlat = next; saveUIState(); render(); }
      return true;
    }
    return false;
  }
  if (matched.id === 'prevItem' || matched.id === 'nextItem') {
    const delta = matched.id === 'prevItem' ? -1 : 1;
    if (tab === 'lab') {
      const list = (state?.dashboard?.videos || []).map(v => v.id);
      if (!list.length) return false;
      const cur = list.includes(activeDiagVid) ? activeDiagVid : list[0];
      const next = list[(list.indexOf(cur) + delta + list.length) % list.length];
      if (next !== activeDiagVid) {
        const prevNavScroll = document.querySelector('.vid-nav')?.scrollTop || 0;
        activeDiagVid = next;
        saveUIState();
        render();
        const navEl = document.querySelector('.vid-nav');
        if (navEl) navEl.scrollTop = prevNavScroll;
        requestAnimationFrame(() => {
          document.querySelector('.vid-nav .vid-nav-btn.active')?.scrollIntoView({ block: 'nearest' });
        });
      }
      return true;
    }
    return false;
  }
  if (matched.id !== tab) switchTab(matched.id);
  return true;
}

document.addEventListener('keydown', e => {
  if (!$('modal')?.open || !recordingScId || !shortcutDraft) return;
  e.preventDefault();
  e.stopPropagation();
  const res = eventToCombo(e);
  if (res.pending) return;
  if (res.cancel) {
    suppressModalCancelUntil = Date.now() + 180;
    recordingScId = '';
    shortcutModalMsg = { tone: '', text: '已取消本次按键录入' };
    renderShortcutsModal();
    return;
  }
  if (res.error) {
    shortcutModalMsg = { tone: 'warn', text: res.error };
    renderShortcutsModal();
    return;
  }
  const sid = recordingScId;
  const combo = res.combo;
  const slot = SHORTCUT_SLOTS.find(s => s.id === sid);
  let prevLabel = '';
  for (const s of SHORTCUT_SLOTS) {
    if (s.id !== sid && shortcutDraft.bindings[s.id] === combo) {
      shortcutDraft.bindings[s.id] = '';
      prevLabel = s.label;
    }
  }
  shortcutDraft.bindings[sid] = combo;
  recordingScId = '';
  const keyText = formatShortcutText(combo);
  shortcutModalMsg = prevLabel
    ? { tone: 'ok', text: `已将「${keyText}」改绑给「${slot?.label || sid}」（原「${prevLabel}」已清空）` }
    : { tone: 'ok', text: `已设置「${slot?.label || sid}」快捷键为 ${keyText}` };
  renderShortcutsModal();
}, true);

document.addEventListener('keydown', e => {
  if (handleWorkbenchTabShortcut(e)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const ae = document.activeElement;
  const tag = ae?.tagName;
  const isRange = tag === 'INPUT' && ae.type === 'range';
  if (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !isRange) || ae?.isContentEditable || ((e.code === 'Space' || e.key === ' ') && (tag === 'BUTTON' || tag === 'A'))) return;
  const vid = activeReviewVideo();
  if (!vid) return;
  if (e.code === 'Space' || e.key === ' ') {
    e.preventDefault();
    if (vid.paused || vid.ended) vid.play().catch(() => {});
    else vid.pause();
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 5 : -5;
    const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : null;
    const target = Math.max(0, (vid.currentTime || 0) + delta);
    vid.currentTime = dur !== null ? Math.min(dur, target) : target;
    vid.dispatchEvent(new Event('timeupdate'));
  }
});

setInterval(() => {
  if (!document.hidden) probeServerHealth({ reloadOnRecover: true });
}, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) probeServerHealth({ reloadOnRecover: true });
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if ($('pubTimePop')) _closePubTimePop();
    if ($('pubErrPop')) _closePubErrPop();
  }
});

window.addEventListener('beforeunload', () => {
  saveUIState();
  if (pubSchedDraft) _savePubDraftSnapshot(pubSchedDraft);
  if (pubMetaState.dirty) {
    const actEps = activeEpisodes();
    const ep = actEps.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || actEps[0];
    const titleEl = $('pubTitleIn');
    const contentEl = $('pubContentIn');
    const pubTitle = (titleEl ? titleEl.value : (ep?.publish_title || ep?.short_title || '')).trim();
    if (ep && pubTitle) {
      const { body: pubBody, hashtags: pubTags } = contentEl
        ? splitPubContent(contentEl.value)
        : { body: ep.publish_body || '', hashtags: ep.hashtags || '' };
      const payload = {
        stage: ep.stage,
        folder_name: ep.folder_name,
        title: pubTitle,
        body: pubBody,
        hashtags: pubTags,
        skip_prediction: true,
      };
      if ($('covTitleIn')) payload.cover_title = $('covTitleIn').value;
      try {
        fetch('/api/pipeline/save-meta', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': window.WORKBENCH_TOKEN },
          body: JSON.stringify(payload),
        }).catch(() => {});
      } catch {}
    }
  }
});

document.addEventListener('focusout', e => {
  if (e.target && (e.target.id === 'pubTitleIn' || e.target.id === 'pubContentIn' || e.target.id === 'covTitleIn')) {
    if (pubMetaState.dirty) flushPubMetaSync({ skipPrediction: true }).catch(() => {});
  }
});

document.addEventListener('dblclick', e => {
  if ($('videoDlg')?.open) return;
  if (e.target.closest('#phoneFrame')) {
    const actEps = activeEpisodes();
    const curEp = actEps.find(x => `${x.stage}:${x.folder_name}` === studioEpKey) || actEps[0];
    if (curEp?.video_url) openStudioVideoModal(curEp, { forcePlay: true });
    return;
  }
  const bmFrame = e.target.closest('#bmFrame');
  if (bmFrame) {
    openBenchmarkVideoModal(bmFrame.dataset.bmId, bmFrame.dataset.topicId, { forcePlay: true });
  }
});

document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement?.tagName === 'VIDEO') {
    document.exitFullscreen?.().catch(() => {});
  }
});

document.addEventListener('load', e => {
  if (e.target?.tagName === 'IMG') adaptCoverFit(e.target);
}, true);

window.addEventListener('scroll', syncBackToTop, { passive: true });
let _resizeRaf = 0;
window.addEventListener('resize', () => {
  if (tab !== 'topics' || topicSub !== 'compare' || _resizeRaf) return;
  _resizeRaf = requestAnimationFrame(() => {
    _resizeRaf = 0;
    drawCompareArrows();
  });
});
syncBackToTop();

let _eventsEs = null;
function connectEventsSSE() {
  if (typeof EventSource === 'undefined' || _eventsEs) return;
  try {
    const es = new EventSource('/api/events');
    _eventsEs = es;
    es.addEventListener('state', ev => {
      try {
        const d = JSON.parse(ev.data || '{}');
        serverOnline = true;
        if (d.revision && lastDataRevision && d.revision !== lastDataRevision) {
          const studioPlaying = Boolean($('studioVideo') && !$('studioVideo').paused && !$('studioVideo').ended);
          const uiBusy = Boolean(tab === 'articles' || $('modal')?.open || $('confirmDlg')?.open || $('videoDlg')?.open || isComposingSearch || isAnyInputFocused() || studioPlaying);
          if (!uiBusy) {
            loadState({ force: true }).catch(() => {});
          }
        }
      } catch {}
    });
    es.onerror = () => {
      try { es.close(); } catch {}
      _eventsEs = null;
    };
  } catch {
    _eventsEs = null;
  }
}

loadSetupStatus().finally(() => loadState().then(() => connectEventsSSE()).catch(err => toast(err.message)));
