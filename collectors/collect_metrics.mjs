// SelfMediaWorkbench · 零额外请求多平台创作者后台顺手旁听采集器
// 由 update_metrics.sh 注入 RUN_CONFIG 后通过 `ego-browser nodejs` 执行
// 纪律：只复用 ego lite Profile 登录态，新建 1 个临时页顺序浏览并旁听网页自带 JSON，绝不碰/不关用户原有标签页

const fs = await import("node:fs/promises");
const path = await import("node:path");
const zlib = await import("node:zlib");
const { execFile } = await import("node:child_process");
const { promisify } = await import("node:util");
const execFileAsync = promisify(execFile);

// 经老板明确授权：点完「微信快捷登录」后，轮询屏幕上的微信置顶授权弹窗（360×260，layer>=3）并点击绿色「允许」按钮
// 优先经由宿主 shell 通道执行（Antigravity/终端具备 macOS 辅助功能权限，而 ego-lite 进程无权限）
async function clickWechatConsentDialog(maxWaitMs = 10000) {
  const consentDir = typeof RUN_CONFIG !== "undefined" ? RUN_CONFIG?.wxConsentDir : "";
  if (consentDir) {
    const reqPath = path.join(consentDir, "req");
    const resPath = path.join(consentDir, "res");
    try { await fs.unlink(resPath); } catch (e) {}
    await fs.writeFile(reqPath, String(maxWaitMs), "utf8");
    const deadline = Date.now() + maxWaitMs + 4000;
    while (Date.now() < deadline) {
      try {
        const raw = await fs.readFile(resPath, "utf8");
        await fs.unlink(resPath).catch(() => {});
        return JSON.parse(raw.trim() || '{"clicked":false}');
      } catch (e) {}
      await new Promise(r => setTimeout(r, 300));
    }
    return { clicked: false };
  }
  const jxa = `
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
function findWin() {
  const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0);
  const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];
  return list.find(w =>
    w.kCGWindowOwnerName === "微信" &&
    (w.kCGWindowLayer || 0) >= 3 &&
    w.kCGWindowBounds &&
    w.kCGWindowBounds.Width >= 320 && w.kCGWindowBounds.Width <= 420 &&
    w.kCGWindowBounds.Height >= 220 && w.kCGWindowBounds.Height <= 320
  );
}
const win = findWin();
if (!win) {
  JSON.stringify({ clicked: false });
} else {
  delay(0.3);
  const b = win.kCGWindowBounds;
  const pt = $.CGPointMake(b.X + b.Width * 0.723, b.Y + b.Height * 0.824);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
  delay(0.08);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, pt, $.kCGMouseButtonLeft));
  delay(0.06);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, pt, $.kCGMouseButtonLeft));
  delay(0.8);
  JSON.stringify({ clicked: true, dismissed: !findWin() });
}
`;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], { timeout: 6000 });
      const res = JSON.parse((stdout || "{}").trim());
      if (res.clicked) return res;
    } catch (e) {}
    await new Promise(r => setTimeout(r, 500));
  }
  return { clicked: false };
}

const cfg = typeof RUN_CONFIG !== "undefined" ? RUN_CONFIG : {
  mode: "full", // "full" | "morning"
  outPath: process.env.METRICS_OUT_PATH || "./snapshots/latest.json",
  activeDays: 7,
  profileId: process.env.WORKBENCH_EGO_PROFILE || "Profile 1",
  trigger: "manual",
  existingSnapPath: "",
  cooldownPath: "",
  onlyPlatforms: [],
};

const PLAT_ALIASES = {
  xhs: "xiaohongshu",
  xiaohongshu: "xiaohongshu",
  wx: "wechat_channels",
  wechat_channels: "wechat_channels",
  dy: "douyin",
  douyin: "douyin",
  bili: "bilibili",
  bilibili: "bilibili",
};
const onlySet = Array.isArray(cfg.onlyPlatforms) && cfg.onlyPlatforms.length > 0
  ? new Set(cfg.onlyPlatforms.map(k => PLAT_ALIASES[String(k || "").trim().toLowerCase()] || String(k || "").trim()).filter(Boolean))
  : null;
function shouldRun(platKey) {
  return !onlySet || onlySet.has(platKey);
}

const now = new Date();
const nowMs = now.getTime();
const cutoffMs = nowMs - (cfg.activeDays || 7) * 86400 * 1000;
const cutoffSec = Math.floor(cutoffMs / 1000);
const DETAIL_REUSE_MIN_AGE_MS = 48 * 3600 * 1000;

let existingToday = null;
let existingHHMM = "";
if ((cfg.mode === "full" || onlySet) && cfg.existingSnapPath) {
  try {
    const buf = await fs.readFile(cfg.existingSnapPath);
    const rawTxt = String(cfg.existingSnapPath).endsWith(".gz") ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    const parsed = JSON.parse(rawTxt);
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (parsed?.date === todayStr && parsed?.mode === "full") {
      existingToday = parsed;
      const m = String(parsed.collected_at || "").match(/\s(\d{2}):(\d{2})/);
      if (m) existingHHMM = m[1] + m[2];
    }
  } catch (e) {}
}
function canReuseDetail(platKey, minHHMM = "1005") {
  return Boolean(existingToday?.platforms?.[platKey]?.status === "ok" && existingHHMM >= minHHMM);
}

let cooldownState = {};
if (cfg.cooldownPath) {
  try {
    cooldownState = JSON.parse(await fs.readFile(cfg.cooldownPath, "utf8")) || {};
  } catch (e) {
    cooldownState = {};
  }
}
function activeCooldown(platKey) {
  if ((cfg.trigger || "manual") !== "schedule") return null;
  const entry = cooldownState?.[platKey];
  if (entry && Number(entry.until || 0) > nowMs) {
    return entry;
  }
  return null;
}

// 从 video_registry.json 读取平台过滤规则（默认不过滤，按当前工作区配置生效）
let dyIgnoredIds = new Set();
let dyStartSec = 0;
let biliIgnoredIds = new Set();
let biliStartSec = 0;
let regXhsEntries = [];
let regDyEntries = [];
try {
  const regPath = path.resolve(path.dirname(cfg.outPath), "..", "video_registry.json");
  const reg = JSON.parse(await fs.readFile(regPath, "utf8"));
  for (const v of (reg?.videos || [])) {
    const pids = v?.platform_ids || {};
    const pdate = v?.publish_date ? Date.parse(`${v.publish_date}T12:00:00+08:00`) : 0;
    const xid = String(pids.xhs || "").trim();
    if (/^[0-9a-f]{24}$/i.test(xid)) {
      regXhsEntries.push({ id: xid, title: String(v.title || ""), post_time: Number.isNaN(pdate) ? 0 : pdate });
    }
    const did = String(pids.dy || "").trim();
    if (/^\d{15,22}$/.test(did)) {
      regDyEntries.push({ id: did, create_time: Number.isNaN(pdate) ? 0 : Math.floor(pdate / 1000) });
    }
  }
  const dyRule = reg?.platform_rules?.dy;
  if (Array.isArray(dyRule?.ignored_ids)) {
    dyIgnoredIds = new Set(dyRule.ignored_ids.map(String));
  }
  if (dyRule?.start_date) {
    const parsed = Date.parse(`${dyRule.start_date}T00:00:00+08:00`);
    if (!Number.isNaN(parsed)) dyStartSec = Math.floor(parsed / 1000);
  }
  const biliRule = reg?.platform_rules?.bili;
  if (Array.isArray(biliRule?.ignored_ids)) {
    biliIgnoredIds = new Set(biliRule.ignored_ids.map(String));
  }
  if (biliRule?.start_date) {
    const parsed = Date.parse(`${biliRule.start_date}T00:00:00+08:00`);
    if (!Number.isNaN(parsed)) biliStartSec = Math.floor(parsed / 1000);
  }
} catch (e) {}
function isIgnoredDouyinItem(id, createTimeSec) {
  if (id && dyIgnoredIds.has(String(id))) return true;
  const ct = Number(createTimeSec || 0);
  if (ct > 0 && ct < dyStartSec) return true;
  return false;
}
function isIgnoredBiliItem(bvid, pubTimeSec, archiveObj) {
  if (bvid && biliIgnoredIds.has(String(bvid))) return true;
  if (archiveObj) {
    if (archiveObj.is_only_self === true || archiveObj.is_only_self === 1) return true;
    const st = Number(archiveObj.state ?? 0);
    if (st === -50 || st <= -100) return true;
  }
  const pt = Number(pubTimeSec || 0);
  if (pt > 0 && pt < biliStartSec) return true;
  return false;
}

function pad2(n) { return String(n).padStart(2, "0"); }
function localTimestamp(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 精简超长签名 URL 字段，保留 100% 数值与结构化字段
function prunePayload(obj, depth = 0) {
  if (obj === null || obj === undefined || depth > 8) return obj;
  if (Array.isArray(obj)) return obj.map(x => prunePayload(x, depth + 1));
  if (typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (["media", "images_list", "url_list", "avatar_larger", "avatar_thumb", "avatar_medium", "spec", "video"].includes(k)) {
        continue;
      }
      if (typeof v === "string" && v.length > 500 && /^https?:\/\//.test(v)) {
        continue;
      }
      out[k] = prunePayload(v, depth + 1);
    }
    return out;
  }
  return obj;
}

// 1. 使用独立的 agent 临时 Space（绑定指定 Profile 登录态，绝不抢占用户已有 Space）
const spaces = await listTaskSpaces();
const existing = spaces.find(s => s.name === "ai-media-metrics-collect" && s.profileId === (cfg.profileId || "Profile 1"));
let task;
if (!existing) {
  task = await createTaskSpace("ai-media-metrics-collect", { profileId: cfg.profileId || "Profile 1" });
} else if (existing.ownership === "user") {
  task = await claimTaskSpace(existing.id);
} else if (existing.ownership === "agentDelegatedToUser") {
  task = await takeOverTaskSpace(existing.id);
} else {
  task = await useTaskSpace(existing.id);
}

const existingPages = await task.pages();
const p = existingPages.length > 0 ? existingPages[0] : await task.newPage();

// 2. 安装纯只读旁听器（仅白名单统计与审核通知接口，严格排除评论正文与抖音评论热词）
await p.cdp("Page.addScriptToEvaluateOnNewDocument", {
  source: `
    (function() {
      const ALLOW_RE = [
        // 小红书
        /\\/api\\/galaxy\\/creator\\/home\\/personal_info/,
        /\\/api\\/galaxy\\/v2\\/creator\\/datacenter\\/account\\/base/,
        /\\/api\\/galaxy\\/v2\\/creator\\/datacenter\\/audience\\/source\\/account/,
        /\\/api\\/galaxy\\/v2\\/creator\\/datacenter\\/audience\\/view\\/periods/,
        /\\/api\\/galaxy\\/creator\\/data\\/fans\\/overall_new/,
        /\\/api\\/galaxy\\/creator\\/data\\/active_fans_new/,
        /\\/api\\/galaxy\\/creator\\/data\\/fans_portrait_new/,
        /\\/api\\/galaxy\\/creator\\/data\\/fans_source/,
        /\\/api\\/galaxy\\/creator\\/datacenter\\/note\\/analyze\\/list/,
        /\\/api\\/galaxy\\/v2\\/creator\\/note\\/user\\/posted/,
        /\\/api\\/galaxy\\/creator\\/datacenter\\/note\\/base/,
        /\\/api\\/galaxy\\/creator\\/datacenter\\/note\\/analyze\\/audience\\/trend/,
        /\\/api\\/galaxy\\/creator\\/datacenter\\/note\\/audience\\/source(\\?|$)/,
        /\\/api\\/galaxy\\/creator\\/datacenter\\/note\\/audience\\/source\\/detail/,
        // 微信视频号
        /mmfinderassistant-bin\\/auth\\/auth_data/,
        /mmfinderassistant-bin\\/notification\\/notification_list/,
        /mmfinderassistant-bin\\/statistic\\/fans_trend/,
        /mmfinderassistant-bin\\/statistic\\/get-finder-total-statics/,
        /mmfinderassistant-bin\\/statistic\\/new_post_total_data/,
        /mmfinderassistant-bin\\/statistic\\/post_list/,
        /mmfinderassistant-bin\\/post\\/post_list/,
        /mmfinderassistant-bin\\/statistic\\/get_feed_lost_rate/,
        /mmfinderassistant-bin\\/statistic\\/feed_aggreagate_data_by_tab_type/,
        /mmfinderassistant-bin\\/comment\\//,
        // 抖音（含内容分析/进度曲线/流量分析/观众分析/单篇评论）
        /\\/aweme\\/v1\\/creator\\/user\\/info/,
        /\\/aweme\\/v1\\/notice\\/(multi\\/)?(\\?|$)/,
        /\\/dp\\/douyin\\/v1\\/creator\\/item\\/author_diagnosis/,
        /\\/janus\\/douyin\\/creator\\/data\\/overview\\/dashboard/,
        /\\/janus\\/douyin\\/creator\\/data\\/overview\\/item_contribution_top/,
        /\\/janus\\/douyin\\/creator\\/bff\\/data\\/fans\\/summary\\/v2/,
        /\\/janus\\/douyin\\/creator\\/pc\\/work_list/,
        /\\/web\\/api\\/creator\\/item\\/list/,
        /\\/web\\/api\\/creator\\/item\\/mget/,
        /\\/janus\\/douyin\\/creator\\/data\\/item_analysis\\/metrics_trend/,
        /\\/janus\\/douyin\\/creator\\/data\\/item\\/play\\/source/,
        /\\/janus\\/douyin\\/creator\\/data\\/item_analysis\\/search\\/keyword/,
        /\\/janus\\/douyin\\/creator\\/data\\/fans\\/item\\/portrait/,
        /\\/janus\\/douyin\\/creator\\/data\\/fans\\/item\\/others/,
        /\\/janus\\/douyin\\/creator\\/data\\/diagnose\\/item_compare/,
        /\\/janus\\/douyin\\/creator\\/bff\\/data\\/progress\\/analysis\\/v2/,
        /\\/janus\\/douyin\\/creator\\/bff\\/data\\/bullet\\/analysis\\/v2/,
        /\\/janus\\/douyin\\/creator\\/data\\/item\\/chapter/,
        /\\/web\\/api\\/third_party\\/aweme\\/api\\/comment\\/read\\/aweme\\/v1\\/web\\/comment\\/list\\/select/,
        // B站创作中心
        /\\/x\\/web-interface\\/nav/,
        /\\/x\\/web\\/index\\/v2\\/home/,
        /\\/studio\\/growup\\/web\\/up\\/status/,
        /\\/x\\/web\\/archives/,
        /\\/x\\/web\\/data\\/v2\\/fans\\/stat\\/num/,
        /\\/x\\/web\\/data\\/v2\\/fans\\/stat\\/portrayal/,
        /\\/x\\/web\\/data\\/archive_diagnose\\/compare/,
        /\\/x\\/web\\/data\\/archive_diagnose\\/overview/,
        /\\/x\\/web\\/data\\/archive_diagnose\\/play_analyze/,
        /\\/x\\/web\\/data\\/archive_diagnose\\/limit/,
        /\\/x\\/web\\/data\\/v2\\/archive\\/analyze\\/graph/,
        /\\/x\\/web\\/data\\/archive_diagnose\\/trans_fans_analyze/
      ];
      function shouldCapture(url) {
        if (!url || typeof url !== "string") return false;
        if (/\\/x\\/v2\\/reply|\\/danmu\\/recent/i.test(url)) return false;
        return ALLOW_RE.some(r => r.test(url));
      }
      function pushCap(item) {
        try {
          const topWin = window.top || window;
          topWin.__METRICS_CAP__ = topWin.__METRICS_CAP__ || [];
          topWin.__METRICS_CAP__.push(item);
        } catch (e) {}
      }
      const origFetch = window.fetch;
      window.fetch = async function(...args) {
        const url = typeof args[0] === "string" ? args[0] : (args[0]?.url || "");
        const method = (typeof args[0] === "object" && args[0]?.method) || args[1]?.method || "GET";
        let reqBody = "";
        try { reqBody = typeof args[1]?.body === "string" ? args[1].body.slice(0, 600) : ""; } catch(e) {}
        const res = await origFetch.apply(this, args);
        if (shouldCapture(url)) {
          try {
            const data = await res.clone().json();
            pushCap({ url, method, reqBody, status: res.status, data });
          } catch (e) {}
        }
        return res;
      };
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url, ...rest) {
        this.__cap_url = url;
        this.__cap_method = method;
        return origOpen.call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function(body, ...rest) {
        this.__cap_body = typeof body === "string" ? body.slice(0, 600) : "";
        if (shouldCapture(this.__cap_url)) {
          this.addEventListener("load", function() {
            try {
              const data = JSON.parse(this.responseText);
              pushCap({ url: this.__cap_url, method: this.__cap_method, reqBody: this.__cap_body, status: this.status, data });
            } catch (e) {}
          });
        }
        return origSend.call(this, body, ...rest);
      };
    })();
  `
});

async function nav(url, waitMs = 3000) {
  try {
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/navigation committed/i.test(msg)) {
      // 页面已提交导航但慢资源卡住 domcontentloaded 时，保留页面继续等 SPA 接口回包
      await p.waitForTimeout(Math.max(3500, waitMs));
      return;
    }
    await p.goto(url, { waitUntil: "commit", timeout: 25000 });
    await p.waitForTimeout(Math.max(4000, waitMs));
    return;
  }
  await p.waitForTimeout(waitMs);
}
async function clearCap() {
  try { await p.evaluate(() => { window.__METRICS_CAP__ = []; }); } catch (e) {}
}
async function readCap() {
  try { return await p.evaluate(() => window.__METRICS_CAP__ || []); } catch (e) { return []; }
}
function findLastApi(caps, pattern, matchFn = null) {
  for (let i = caps.length - 1; i >= 0; i--) {
    const c = caps[i];
    if (pattern.test(c.url) && (!matchFn || matchFn(c))) return c;
  }
  return null;
}
async function waitForApi(pattern, maxWaitMs = 9000, stepMs = 400, matchFn = null) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const caps = await readCap();
    const hit = findLastApi(caps, pattern, matchFn);
    if (hit) return { caps, hit };
    await p.waitForTimeout(stepMs);
  }
  const caps = await readCap();
  return { caps, hit: findLastApi(caps, pattern, matchFn) };
}
// 等待当前页面一组预期接口全部回包后再切页或 clearCap，避免慢回包未到就离开页面；一齐备立刻返回
async function waitForApis(specs, maxWaitMs = 10000, stepMs = 400) {
  const list = specs.map(s => (s instanceof RegExp ? { name: s.source, re: s } : s));
  const deadline = Date.now() + maxWaitMs;
  let caps = [];
  let hits = {};
  let missing = [];
  while (true) {
    caps = await readCap();
    hits = {};
    missing = [];
    for (const s of list) {
      const hit = findLastApi(caps, s.re, s.match || null);
      if (hit) hits[s.name] = hit;
      else missing.push(s.name);
    }
    if (missing.length === 0 || Date.now() >= deadline) break;
    await p.waitForTimeout(stepMs);
  }
  return { caps, hits, missing };
}
function randBetween(minMs, maxMs) {
  return minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs + 1));
}
async function humanWait(minMs = 1200, maxMs = 2600) {
  await p.waitForTimeout(randBetween(minMs, maxMs));
}
// 优先确保采全：先清缓存进页并等齐预期接口；若有缺失且非风控/登录页，随机停顿后刷新页面再等一次并合并两次命中结果
async function navWithApis(url, specs, opts = {}) {
  const {
    settleMin = 2200,
    settleMax = 3800,
    waitMs = 12000,
    reloadOnce = true,
    isLoginFn = (u) => /login/i.test(String(u || "")),
    onAfterNav = null,
    requireNames = null,
  } = opts;
  const list = specs.map(s => (s instanceof RegExp ? { name: s.source, re: s } : s));
  await clearCap();
  await nav(url, randBetween(settleMin, settleMax));
  if (onAfterNav) await onAfterNav();
  let curUrl = await p.url();
  let risk = await detectRiskOrCaptcha();
  if (risk || isLoginFn(curUrl)) {
    return { url: curUrl, risk, isLogin: isLoginFn(curUrl), caps: [], hits: {}, missing: list.map(s => s.name), reloaded: false };
  }
  const r1 = await waitForApis(list, waitMs);
  let caps = r1.caps.slice();
  const hits = { ...r1.hits };
  curUrl = await p.url();
  risk = await detectRiskOrCaptcha();
  const needReloadNames = requireNames ? list.filter(s => requireNames.includes(s.name)).map(s => s.name) : list.map(s => s.name);
  const missingReq = needReloadNames.filter(n => !hits[n]);
  let reloaded = false;
  if (reloadOnce && !risk && !isLoginFn(curUrl) && missingReq.length > 0) {
    reloaded = true;
    await humanWait(1800, 3200);
    try {
      await clearCap();
      await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await humanWait(settleMin, settleMax);
      if (onAfterNav) await onAfterNav();
      curUrl = await p.url();
      risk = await detectRiskOrCaptcha();
      if (!risk && !isLoginFn(curUrl)) {
        const r2 = await waitForApis(list, waitMs);
        caps = [...caps, ...r2.caps];
        for (const [k, v] of Object.entries(r2.hits)) hits[k] = v;
      }
    } catch (e) {}
  }
  const missing = list.map(s => s.name).filter(n => !hits[n]);
  return { url: curUrl, risk, isLogin: isLoginFn(curUrl), caps, hits, missing, reloaded };
}
async function detectRiskOrCaptcha() {
  try {
    const info = await p.evaluate(() => ({
      url: location.href || "",
      txt: (document.body?.innerText || "").slice(0, 1200),
    }));
    if (
      /captcha|verifycenter|sec_verify/i.test(info.url) ||
      /滑块验证|请完成安全验证|安全校验|环境异常|访问过于频繁|操作过于频繁|异常行为检测/.test(info.txt)
    ) {
      return info.txt.replace(/\s+/g, " ").slice(0, 100);
    }
  } catch (e) {}
  return "";
}

const snapshot = {
  schema_version: 1,
  date: localDate(now),
  collected_at: localTimestamp(now),
  mode: cfg.mode,
  active_days: cfg.activeDays || 7,
  platforms: {
    xiaohongshu: { status: "pending" },
    wechat_channels: { status: "pending" },
    douyin: { status: "pending" },
    bilibili: { status: "pending" },
  },
};

try {
  // =========================================================================
  // 平台 1：小红书
  // =========================================================================
  const xhsCd = activeCooldown("xiaohongshu");
  if (!shouldRun("xiaohongshu")) {
    snapshot.platforms.xiaohongshu = existingToday?.platforms?.xiaohongshu || { status: "skipped" };
  } else if (xhsCd) {
    snapshot.platforms.xiaohongshu = { status: "cooldown_skipped", error: `风控冷却中（${xhsCd.reason || "稍后自动恢复"}），定时任务暂跳过` };
  } else try {
    const xhs = { status: "ok", auth_expired: false, account: {}, notes_list: [], posted_status: [], note_details: {}, reused_details: 0 };

    // 1.1 首页（粉丝大盘 + 成长权益；轮询等待跳转或 personal_info，防空白壳漏判）
    await nav("https://creator.xiaohongshu.com/new/home?source=official", 2600);
    let xhsUrl = await p.url();
    let xhsRisk = await detectRiskOrCaptcha();
    let piHit = null;
    let caps = [];
    if (!xhsRisk && !/login/i.test(xhsUrl)) {
      const piRes = await waitForApi(/personal_info/, 6500);
      caps = piRes.caps;
      piHit = piRes.hit;
      xhsUrl = await p.url();
      xhsRisk = await detectRiskOrCaptcha();
      if (!xhsRisk && !/login/i.test(xhsUrl) && !piHit) {
        try {
          await clearCap();
          await p.reload({ waitUntil: "domcontentloaded", timeout: 25000 });
          await p.waitForTimeout(2500);
          const piRes2 = await waitForApi(/personal_info/, 6500);
          caps = piRes2.caps;
          piHit = piRes2.hit;
          xhsUrl = await p.url();
          xhsRisk = await detectRiskOrCaptcha();
        } catch (e) {}
      }
    }
    if (xhsRisk) {
      xhs.status = "risk_blocked";
      xhs.error = `触发验证/风控拦截：${xhsRisk}`;
    } else if (/login/i.test(xhsUrl)) {
      xhs.status = "auth_expired";
      xhs.auth_expired = true;
    } else {
      const pi = piHit;
      if (pi) xhs.account.personal_info = prunePayload(pi.data?.data || pi.data);

      // 1.2 笔记管理（缺接口自动刷新重试 1 次）
      await humanWait(1100, 2200);
      const postedAll = await navWithApis(
        "https://creator.xiaohongshu.com/new/note-manager?source=official",
        [{ name: "posted", re: /note\/user\/posted/ }],
        { waitMs: 11000, settleMin: 2000, settleMax: 3400 }
      );
      const postedRes = { hit: postedAll.hits.posted };
      if (postedRes.hit) {
        xhs.api_ok = { ...(xhs.api_ok || {}), posted: true };
        xhs.posted_status = prunePayload(postedRes.hit.data?.data?.notes || []);
      }
      if (postedAll.isLogin) {
        xhs.status = "auth_expired";
        xhs.auth_expired = true;
      }

      // 1.3 内容分析总表（缺接口自动刷新重试 1 次）
      let nlRes = { hit: null };
      if (!xhs.auth_expired) {
        await humanWait(1100, 2200);
        const nlAll = await navWithApis(
          "https://creator.xiaohongshu.com/statistics/data-analysis?source=official",
          [{ name: "notes_list", re: /note\/analyze\/list/ }],
          { waitMs: 12000, settleMin: 2000, settleMax: 3400 }
        );
        nlRes = { hit: nlAll.hits.notes_list };
        if (nlAll.isLogin) {
          xhs.status = "auth_expired";
          xhs.auth_expired = true;
        }
        if (nlRes.hit) {
          xhs.api_ok = { ...(xhs.api_ok || {}), notes_list: true };
          xhs.notes_list = prunePayload(nlRes.hit.data?.data?.note_infos || []);
        }
      }

      if (!xhs.auth_expired && !pi && !postedRes.hit && !nlRes.hit) {
        xhs.status = "error";
        xhs.error = "未捕获到 personal_info、note/user/posted 与 note/analyze/list（已刷新重试）";
        console.error(`[xhs-empty-miss] url=${await p.url()}`);
      }

      if (!xhs.auth_expired && xhs.status === "ok" && cfg.mode === "full") {
        // 1.4 账号概览 v2（等齐 3 个预期接口，缺失则刷新重试并合并）
        await humanWait(1200, 2500);
        const abAll = await navWithApis(
          "https://creator.xiaohongshu.com/statistics/account/v2?source=official",
          [
            { name: "account_base", re: /datacenter\/account\/base/ },
            { name: "audience_source", re: /audience\/source\/account/ },
            { name: "view_periods", re: /audience\/view\/periods/ },
          ],
          { waitMs: 12000, settleMin: 2200, settleMax: 3600 }
        );
        caps = abAll.caps;
        const ab = abAll.hits.account_base;
        const asrc = abAll.hits.audience_source;
        const aperiod = abAll.hits.view_periods;
        if (ab) xhs.account.account_base = prunePayload(ab.data?.data);
        if (asrc) xhs.account.audience_source = prunePayload(asrc.data?.data);
        if (aperiod) xhs.account.view_periods = prunePayload(aperiod.data?.data);
        if (abAll.missing.length) {
          xhs.missing_apis = [...(xhs.missing_apis || []), ...abAll.missing.map(m => `xhs:${m}`)];
        }

        // 1.5 粉丝数据（等齐 overall_new / active_fans_new / fans_portrait_new / fans_source）
        await humanWait(1200, 2500);
        const fanAll = await navWithApis(
          "https://creator.xiaohongshu.com/statistics/fans-data?source=official",
          [
            { name: "fans_overall", re: /fans\/overall_new/ },
            { name: "active_fans", re: /active_fans_new/ },
            { name: "fans_portrait", re: /fans_portrait_new/ },
            { name: "fans_source", re: /fans_source/ },
          ],
          {
            waitMs: 12000,
            settleMin: 2000,
            settleMax: 3400,
            onAfterNav: async () => {
              await p.evaluate(() => window.scrollTo(0, 1200)).catch(() => {});
            },
          }
        );
        const fo = fanAll.hits.fans_overall;
        const af = fanAll.hits.active_fans;
        const fp = fanAll.hits.fans_portrait;
        const fsrc = fanAll.hits.fans_source;
        if (fo) xhs.account.fans_overall = prunePayload(fo.data?.data);
        if (af) xhs.account.active_fans = prunePayload(af.data?.data);
        if (fp) xhs.account.fans_portrait = prunePayload(fp.data?.data);
        if (fsrc) xhs.account.fans_source = prunePayload(fsrc.data?.data);
        if (fanAll.missing.length) {
          xhs.missing_apis = [...(xhs.missing_apis || []), ...fanAll.missing.map(m => `xhs:${m}`)];
        }

        // 1.6 活跃期单篇详情（只看近 activeDays 天内的正常视频笔记，跳过未通过/仅自己可见）
        const postedMap = new Map();
        for (const it of xhs.posted_status) {
          if (it.id) postedMap.set(it.id, it);
        }
        const activeNotes = xhs.notes_list.filter(n => {
          const nid = n.id || n.note_id;
          const postTime = n.post_time || 0;
          const isVideo = n.type === 2 || n.type === "video";
          const pm = postedMap.get(nid);
          const isPrivateOrRejected = (n.audit_status !== undefined && n.audit_status !== 1 && n.audit_status !== 0) ||
            (pm && (pm.permission_code !== 0 && pm.permission_code !== undefined));
          return nid && isVideo && postTime >= cutoffMs && !isPrivateOrRejected;
        });
        if ((cfg.activeDays || 7) > 14 && regXhsEntries.length) {
          const seenX = new Set(activeNotes.map(n => String(n.id || n.note_id)));
          for (const rv of regXhsEntries) {
            if (!seenX.has(rv.id)) {
              seenX.add(rv.id);
              activeNotes.push({ id: rv.id, title: rv.title, post_time: rv.post_time, type: 2 });
            }
          }
        }
        xhs.expected_details = activeNotes.map(n => String(n.id || n.note_id)).filter(Boolean);

        const reuseXhsDet = canReuseDetail("xiaohongshu", "1005");
        const prevXhsDetails = existingToday?.platforms?.xiaohongshu?.note_details || {};
        for (const n of activeNotes) {
          const nid = n.id || n.note_id;
          const postMs = (n.post_time || 0) > 1e12 ? (n.post_time || 0) : (n.post_time || 0) * 1000;
          const prevDet = reuseXhsDet ? prevXhsDetails[nid] : null;
          if (
            prevDet &&
            postMs > 0 &&
            (nowMs - postMs) >= DETAIL_REUSE_MIN_AGE_MS &&
            prevDet.base &&
            ((prevDet.trend && !prevDet.trend.no_data) || prevDet.portrait)
          ) {
            xhs.note_details[nid] = prevDet;
            xhs.reused_details += 1;
            continue;
          }
          await humanWait(1300, 2600);
          await clearCap();
          await nav(`https://creator.xiaohongshu.com/statistics/note-detail?noteId=${nid}`, randBetween(2200, 3500));
          const xhsDetSpecs = [
            { name: "base", re: /datacenter\/note\/base/ },
            { name: "trend", re: /analyze\/audience\/trend/ },
            { name: "source", re: /note\/audience\/source(\?|$)/ },
            { name: "portrait", re: /note\/audience\/source\/detail/ },
          ];
          await waitForApi(/datacenter\/note\/base/, 10000);
          const detRisk = await detectRiskOrCaptcha();
          if (detRisk) {
            xhs.status = "risk_blocked";
            xhs.error = `单篇详情触发验证拦截：${detRisk}`;
            break;
          }

          // 顺手读取页面 5 维诊断文字作为精确补充
          const diag5 = {};
          for (const t of ["流量转化", "互动表现", "视频画质", "内容深度", "开头吸引力"]) {
            try {
              await p.click(`text="${t}"`, { label: `XHS diag ${t}` });
              await humanWait(800, 1450);
              diag5[t] = await p.evaluate(() => {
                const s = document.body.innerText || "";
                const i = s.lastIndexOf("笔记诊断");
                const j = s.indexOf("核心数据", i);
                return s.slice(i, j > i ? j : i + 400).trim();
              });
            } catch (e) {}
          }

          const detAll1 = await waitForApis(xhsDetSpecs, 8500);
          const detHits = { ...detAll1.hits };
          if (detAll1.missing.length > 0 && !(await detectRiskOrCaptcha())) {
            await humanWait(1800, 3200);
            try {
              await clearCap();
              await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
              await humanWait(2400, 3800);
              const detAll2 = await waitForApis(xhsDetSpecs, 11000);
              for (const [k, v] of Object.entries(detAll2.hits)) detHits[k] = v;
            } catch (e) {}
          }
          const nb = detHits.base;
          const nt = detHits.trend;
          const ns = detHits.source;
          const np = detHits.portrait;
          const xhsDetMissing = xhsDetSpecs.map(s => s.name).filter(m => !detHits[m]);
          if (xhsDetMissing.length) {
            xhs.missing_apis = [...(xhs.missing_apis || []), ...xhsDetMissing.map(m => `xhs_det:${nid}:${m}`)];
          }
          xhs.note_details[nid] = {
            title: n.title,
            post_time: n.post_time,
            diag5_text: diag5,
            base: nb ? prunePayload(nb.data?.data) : null,
            trend: nt ? prunePayload(nt.data?.data) : null,
            source: ns ? prunePayload(ns.data?.data) : null,
            portrait: np ? prunePayload(np.data?.data) : null,
          };
        }
      }
    }
    snapshot.platforms.xiaohongshu = xhs;
  } catch (err) {
    snapshot.platforms.xiaohongshu = { status: "error", error: String(err?.message || err) };
  }

  // =========================================================================
  // 平台 2：微信视频号
  // =========================================================================
  const wxCd = activeCooldown("wechat_channels");
  if (!shouldRun("wechat_channels")) {
    snapshot.platforms.wechat_channels = existingToday?.platforms?.wechat_channels || { status: "skipped" };
  } else if (wxCd) {
    snapshot.platforms.wechat_channels = { status: "cooldown_skipped", error: `风控冷却中（${wxCd.reason || "稍后自动恢复"}），定时任务暂跳过` };
  } else try {
    const wx = { status: "ok", auth_expired: false, account: {}, post_list_manage: [], stat_post_list: [], post_details: {}, notifications: [], reused_details: 0 };

    const detectWxState = async () => {
      const url = await p.url();
      const risk = await detectRiskOrCaptcha();
      const capsNow = await readCap();
      const authHit = findLastApi(capsNow, /auth\/auth_data/);
      const bodyTxt = await p.evaluate(() => (document.body?.innerText || "").slice(0, 1500)).catch(() => "");
      const hasRetry = /点击重试/.test(bodyTxt);
      const hasLoginText = /登录视频号助手|请使用微信扫描二维码|加载失败，点击重试/.test(bodyTxt) || hasRetry;
      const isLoginUrl = /login/i.test(url);
      return {
        url,
        risk,
        caps: capsNow,
        auth: authHit,
        hasRetry,
        isLoginUrl,
        needLogin: isLoginUrl || (!authHit && hasLoginText),
      };
    };

    // 2.1 首页（耐心轮询等待 auth_data 或登录跳转落地，防首屏慢跳/空白漏判）
    await nav("https://channels.weixin.qq.com/platform", randBetween(4000, 5500));
    let wxState = await detectWxState();
    let wxProbeDeadline = Date.now() + 15000;
    while (!wxState.risk && !wxState.auth && !wxState.needLogin && Date.now() < wxProbeDeadline) {
      await p.waitForTimeout(600);
      wxState = await detectWxState();
    }
    if (!wxState.risk && !wxState.auth && !wxState.needLogin) {
      await humanWait(2200, 3800);
      try {
        await clearCap();
        await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await humanWait(3500, 5000);
        wxState = await detectWxState();
        wxProbeDeadline = Date.now() + 15000;
        while (!wxState.risk && !wxState.auth && !wxState.needLogin && Date.now() < wxProbeDeadline) {
          await p.waitForTimeout(600);
          wxState = await detectWxState();
        }
      } catch (e) {}
    }

    let wxUrl = wxState.url;
    if (wxState.risk) {
      wx.status = "risk_blocked";
      wx.error = `触发验证/风控拦截：${wxState.risk}`;
      snapshot.platforms.wechat_channels = wx;
    } else {
    let caps = wxState.caps;
    let auth = wxState.auth;
    let wxNeedLogin = wxState.needLogin;
    // 经老板明确授权：登录流程放慢节奏优先保证稳稳登进（先等登录框渲染，必要时重试 iframe，弹窗与 OAuth 回调均留足余量，最多 3 轮）
    if (wxNeedLogin) {
      for (let attempt = 0; attempt < 3 && wxNeedLogin; attempt++) {
        try {
          if (attempt > 0) {
            await humanWait(3000, 5000);
            await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
            await humanWait(3000, 4600);
          } else {
            await humanWait(2000, 3500);
          }
          const riskInLogin = await detectRiskOrCaptcha();
          if (riskInLogin) {
            wx.status = "risk_blocked";
            wx.error = `登录页触发验证/风控拦截：${riskInLogin}`;
            wxNeedLogin = false;
            break;
          }
          // 最多耐心等 12s，等登录框里出现「微信快捷登录」或「点击重试」
          const hasVisibleQuickBtn = async () => p.evaluate(() =>
            [...document.querySelectorAll('button, [role="button"], a')].some(el => /微信快捷登录/.test(el.textContent || "") && el.offsetParent !== null)
          ).catch(() => false);
          const hasVisibleRetry = async () => p.evaluate(() =>
            [...document.querySelectorAll("*")].some(el => el.children.length === 0 && /点击重试/.test(el.textContent || "") && el.offsetParent !== null)
          ).catch(() => false);
          let frameWaitEnd = Date.now() + 12000;
          let frameRetryClicks = 0;
          while (Date.now() < frameWaitEnd) {
            if (await hasVisibleQuickBtn()) break;
            if (await hasVisibleRetry() && frameRetryClicks < 2) {
              frameRetryClicks += 1;
              wx.relogin_diag = wx.relogin_diag || [];
              wx.relogin_diag.push({ attempt, step: "retry_frame", click: frameRetryClicks, url: await p.url() });
              await humanWait(1000, 2000);
              await p.click('text="点击重试"', { label: "retry wx login frame" }).catch(() => {});
              await humanWait(3000, 4800);
              frameWaitEnd = Date.now() + 12000;
              continue;
            }
            await p.waitForTimeout(600);
          }
          await p.waitForSelector('loc=role:button[name="微信快捷登录"]', { state: "visible", timeout: 15000 });
          await humanWait(1000, 2000);
          await p.click('loc=role:button[name="微信快捷登录"]', { label: "click wechat quick login" });
          // 跳出浏览器：点击桌面版微信弹出的「视频号创作平台 申请使用 → 允许」置顶弹窗（不重编 helper，单次上限 15s，未弹则再等一轮）
          let consentRes = await clickWechatConsentDialog(15000);
          if (!consentRes?.clicked && consentRes?.trusted !== false) {
            await humanWait(1500, 2500);
            consentRes = await clickWechatConsentDialog(10000);
          }
          wx.relogin_diag = wx.relogin_diag || [];
          wx.relogin_diag.push({ attempt, step: "consent", consentRes, url_before: await p.url() });
          // 实测 OAuth 回调本身常耗时 12–16s，放宽到 30s 再确认落地
          await p.waitForURL((u) => !/login\.html/i.test(String(u)), { timeout: 30000 }).catch(() => {});
          await humanWait(3000, 4800);
          const urlAfter = await p.url();
          if (!/login\.html/i.test(urlAfter)) {
            await clearCap();
            await nav("https://channels.weixin.qq.com/platform", randBetween(4000, 5500));
            wxState = await detectWxState();
            let postDeadline = Date.now() + 15000;
            while (!wxState.risk && !wxState.auth && !wxState.needLogin && Date.now() < postDeadline) {
              await p.waitForTimeout(600);
              wxState = await detectWxState();
            }
            if (!wxState.risk && !wxState.auth && !wxState.needLogin) {
              await humanWait(2200, 3600);
              await clearCap();
              await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
              await humanWait(3500, 5000);
              wxState = await detectWxState();
              postDeadline = Date.now() + 15000;
              while (!wxState.risk && !wxState.auth && !wxState.needLogin && Date.now() < postDeadline) {
                await p.waitForTimeout(600);
                wxState = await detectWxState();
              }
            }
            wxUrl = wxState.url;
            caps = wxState.caps;
            auth = wxState.auth;
            wxNeedLogin = wxState.needLogin;
            wx.relogin_diag.push({ attempt, step: "post_nav", url_after: wxUrl, has_auth: Boolean(auth), need_login: wxNeedLogin });
          } else {
            wx.relogin_diag.push({ attempt, step: "still_login_url", url_after: urlAfter });
          }
        } catch (e) {
          wx.relogin_diag = wx.relogin_diag || [];
          wx.relogin_diag.push({ attempt, step: "error", message: String(e?.message || e).slice(0, 200) });
        }
      }
    }
    if (wx.status === "risk_blocked") {
      // 登录页触发风控时不再覆盖状态
    } else if (wxNeedLogin) {
      wx.status = "auth_expired";
      wx.auth_expired = true;
      const lastDiag = (wx.relogin_diag || []).slice(-3);
      if (lastDiag.length) {
        wx.error = `自动续登未完成：${JSON.stringify(lastDiag)}`.slice(0, 240);
        console.error(`[wx-relogin-failed] ${JSON.stringify(wx.relogin_diag)}`);
      }
    } else {
      if (auth) {
        const fu = auth.data?.data?.finderUser || {};
        wx.account.nickname = fu.nickname || auth.data?.data?.userAttr?.nickname || "";
        wx.account.fans_count = fu.fansCount ?? null;
        wx.account.feeds_count = fu.feedsCount ?? null;
        wx.account.uniq_id = fu.uniqId || "";
      }
      // 首页继续等齐 fans_trend 与 notification_list，避免还没回包就切走
      const wxHomeMore = await waitForApis([
        { name: "fans_trend", re: /statistic\/fans_trend/ },
        { name: "notifications", re: /notification_list/ },
      ], 6500);
      caps = wxHomeMore.caps;
      const ft = wxHomeMore.hits.fans_trend;
      if (ft) wx.account.fans_trend = prunePayload(ft.data?.data);
      if (wxHomeMore.missing.includes("fans_trend")) {
        wx.missing_apis = [...(wx.missing_apis || []), "wx:fans_trend"];
      }

      // 先从首页捕获到的 notification_list 收集通知
      const seenMsg = new Set();
      const collectWxNotices = (capArr) => {
        for (const m of capArr.filter(c => /notification_list/.test(c.url)).flatMap(c => c.data?.data?.list || [])) {
          const k = m.msgid || `${m.title}_${m.timestamp}`;
          if (!seenMsg.has(k)) {
            seenMsg.add(k);
            wx.notifications.push({ msgid: m.msgid, title: m.title, content: m.content, timestamp: m.timestamp });
          }
        }
      };
      collectWxNotices(caps);

      // 2.2 视频管理（只要没采到 post_list 且未掉登录，就刷新重试 1 次）
      await humanWait(1200, 2400);
      await clearCap();
      await nav("https://channels.weixin.qq.com/platform/post/list", randBetween(2400, 3800));
      await waitForApi(/post\/post_list/, 12000);
      caps = await readCap();
      collectWxNotices(caps);
      let pm = findLastApi(caps, /post\/post_list/);
      if (!pm) {
        const postState = await detectWxState();
        if (postState.needLogin) {
          wx.status = "auth_expired";
          wx.auth_expired = true;
          wx.error = "进入视频管理页后跳转登录页，登录态已失效";
          console.error(`[wx-post-login-redirect] url=${postState.url}`);
        } else {
          await humanWait(1800, 3000);
          try {
            await clearCap();
            await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
            await humanWait(2600, 4000);
            await waitForApi(/post\/post_list/, 12000);
            caps = await readCap();
            collectWxNotices(caps);
            pm = findLastApi(caps, /post\/post_list/);
            auth = auth || findLastApi(caps, /auth\/auth_data/);
            if (auth && !wx.account.nickname) {
              const fu = auth.data?.data?.finderUser || {};
              wx.account.nickname = fu.nickname || auth.data?.data?.userAttr?.nickname || "";
              wx.account.fans_count = fu.fansCount ?? null;
              wx.account.feeds_count = fu.feedsCount ?? null;
              wx.account.uniq_id = fu.uniqId || "";
            }
          } catch (e) {}
        }
      }
      if (!wx.auth_expired && !auth && !pm) {
        wx.status = "error";
        wx.error = "未捕获到 auth_data 与 post_list（已重试 1 次）";
        console.error(`[wx-empty-miss] url=${await p.url()} caps=${caps.length}`);
      } else if (pm) {
        wx.api_ok = { ...(wx.api_ok || {}), post_list_manage: true };
        wx.post_list_manage = (pm.data?.data?.list || []).map(it => ({
          objectId: it.objectId,
          createTime: it.createTime,
          description: (it.desc?.description || "").slice(0, 120),
          readCount: it.readCount,
          likeCount: it.likeCount,       // 小红心（推荐）
          favCount: it.favCount,         // 大拇指（点赞）
          commentCount: it.commentCount,
          forwardCount: it.forwardCount, // 转发聊天和朋友圈
          visibleType: it.visibleType,
          status: it.status,
        }));
      }

      if (!wx.auth_expired && wx.status === "ok" && cfg.mode === "full") {
        // 2.4 视频数据（全部视频 + 单篇视频；缺失任一总览接口先刷新页面再合并）
        await humanWait(1200, 2500);
        const wxTotAll = await navWithApis(
          "https://channels.weixin.qq.com/platform/statistic/post",
          [
            { name: "total_statics", re: /get-finder-total-statics/ },
            { name: "all_post_total", re: /new_post_total_data/ },
          ],
          { waitMs: 12000, settleMin: 2400, settleMax: 3800 }
        );
        caps = wxTotAll.caps;
        const totalStat = wxTotAll.hits.total_statics;
        if (totalStat) wx.account.fans_num_exact = totalStat.data?.data?.fansNum;
        const allPostData = caps.filter(c => /new_post_total_data/.test(c.url));
        if (allPostData.length) {
          wx.account.all_post_total_7d = prunePayload(allPostData[allPostData.length - 1].data?.data);
        }
        if (wxTotAll.missing.length) {
          wx.missing_apis = [...(wx.missing_apis || []), ...wxTotAll.missing.map(m => `wx:${m}`)];
        }

        // 切到「单篇视频」并轮询等待 wujie-app shadowRoot 渲染完成；返回布尔值避免静默漏点
        const clickSingleTab = async (timeoutMs = 10000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const clicked = await p.evaluate(() => {
              const w = document.querySelector("wujie-app");
              const root = w?.shadowRoot || document;
              const el = [...root.querySelectorAll("*")].find(e => e.children.length === 0 && e.textContent?.trim() === "单篇视频");
              if (el) { el.click(); return true; }
              return false;
            }).catch(() => false);
            if (clicked) return true;
            await p.waitForTimeout(350);
          }
          return false;
        };
        const returnToWxSingleList = async (minBtns = 1) => {
          const needBtns = Math.max(1, minBtns);
          const hasBtns = async (waitMs = 4500) => {
            const dl = Date.now() + waitMs;
            while (Date.now() < dl) {
              const cnt = await p.evaluate(() => {
                const w = document.querySelector("wujie-app");
                const root = w?.shadowRoot || document;
                return [...root.querySelectorAll("a, button, span")].filter(e => e.children.length === 0 && e.textContent?.trim() === "查看").length;
              }).catch(() => 0);
              if (cnt >= needBtns) return cnt;
              await p.waitForTimeout(300);
            }
            return 0;
          };
          // 优先 SPA 后退（通常 <1s），失败才重载统计页并轮询点击「单篇视频」
          try {
            await p.goBack({ waitUntil: "domcontentloaded", timeout: 8000 });
            if ((await hasBtns(4500)) >= needBtns) return true;
          } catch (e) {}
          await clearCap();
          await nav("https://channels.weixin.qq.com/platform/statistic/post", 1400);
          await clickSingleTab(10000);
          await waitForApi(/statistic\/post_list/, 8000);
          return (await hasBtns(6000)) >= needBtns;
        };
        await humanWait(600, 1100);
        await clearCap();
        await clickSingleTab(10000);
        let spRes = await waitForApi(/statistic\/post_list/, 10000);
        if (!spRes.hit && (wx.post_list_manage.length > 0 || (wx.account.feeds_count || 0) > 0)) {
          await humanWait(1200, 2000);
          try {
            await clearCap();
            await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
            await humanWait(1500, 2400);
            await clickSingleTab(10000);
            spRes = await waitForApi(/statistic\/post_list/, 12000);
          } catch (e) {}
        }
        caps = spRes.caps || [];
        const sp = spRes.hit;
        if (!sp && (wx.post_list_manage.length > 0 || (wx.account.feeds_count || 0) > 0)) {
          wx.missing_apis = [...(wx.missing_apis || []), "wx:stat_post_list"];
          console.error(`[wx-stat-miss] url=${await p.url()} manage=${wx.post_list_manage.length} feeds=${wx.account.feeds_count}`);
        }
        const expectedRows = (sp?.data?.data?.list || []).length;
        const readDomRows = async () => p.evaluate(() => {
          const w = document.querySelector("wujie-app");
          const root = w?.shadowRoot || document;
          return [...root.querySelectorAll("table tbody tr")].map((tr, i) => ({
            i,
            cells: [...tr.querySelectorAll("td")].map(td => (td.innerText || "").trim().replace(/\s+/g, " ")),
          })).filter(r => r.cells.length > 3);
        }).catch(() => []);
        let domSingleRows = await readDomRows();
        const domDeadline = Date.now() + 6000;
        while (expectedRows > 0 && domSingleRows.length < expectedRows && Date.now() < domDeadline) {
          await p.waitForTimeout(400);
          domSingleRows = await readDomRows();
        }

        const statList = (sp?.data?.data?.list || []).map((it, idx) => {
          const row = domSingleRows[idx];
          return {
            idx,
            objectId: it.objectId,
            createTime: it.createTime,
            description: (it.desc?.description || "").slice(0, 120),
            readCount: it.readCount,
            likeCount: it.likeCount,
            favCount: it.favCount,
            commentCount: it.commentCount,
            forwardCount: it.forwardCount,
            visibleType: it.visibleType,
            status: it.status,
            // DOM 行里直接带页面算好的精确完播率与均时
            dom_date: row?.cells?.[1] || "",
            dom_completion_rate: row?.cells?.[2] || "",
            dom_avg_play_sec: row?.cells?.[3] || "",
            dom_play: row?.cells?.[4] || "",
            dom_recommend: row?.cells?.[5] || "",
            dom_like_thumb: row?.cells?.[6] || "",
            dom_comment: row?.cells?.[7] || "",
            dom_follow: row?.cells?.[8] || "",
            dom_share: row?.cells?.[9] || "",
          };
        });
        if (sp) wx.api_ok = { ...(wx.api_ok || {}), stat_post_list: true };
        wx.stat_post_list = statList;

        // 对追踪窗内的单篇视频逐个点击「查看」进 postDetail，旁听留存曲线与 8 大来源分布
        const wxDetailCap = (cfg.activeDays || 7) > 14 ? 40 : 8;
        const activeWx = statList.filter(it => (it.createTime || 0) >= cutoffSec).slice(0, wxDetailCap);
        wx.expected_details = activeWx.map(it => String(it.objectId || "")).filter(Boolean);
        const reuseWxDet = canReuseDetail("wechat_channels", "1005");
        const prevWxDetails = existingToday?.platforms?.wechat_channels?.post_details || {};
        let wxNavigatedDetail = false;
        for (let k = 0; k < activeWx.length; k++) {
          const item = activeWx[k];
          const cMs = (item.createTime || 0) > 1e12 ? (item.createTime || 0) : (item.createTime || 0) * 1000;
          const prevDet = reuseWxDet ? prevWxDetails[item.objectId] : null;
          if (
            prevDet &&
            cMs > 0 &&
            (nowMs - cMs) >= DETAIL_REUSE_MIN_AGE_MS &&
            prevDet.lost_rate &&
            prevDet.source_aggregate
          ) {
            wx.post_details[item.objectId] = prevDet;
            wx.reused_details += 1;
            continue;
          }
          const targetIdx = item.idx;
          const tryClickWxDetail = async (rowIndex) => {
            for (let poll = 0; poll < 12; poll++) {
              const ok = await p.evaluate((idx) => {
                const w = document.querySelector("wujie-app");
                const root = w?.shadowRoot || document;
                const btns = [...root.querySelectorAll("a, button, span")].filter(e => e.children.length === 0 && e.textContent?.trim() === "查看");
                if (btns[idx]) { btns[idx].click(); return true; }
                return false;
              }, rowIndex).catch(() => false);
              if (ok) return true;
              await p.waitForTimeout(350);
            }
            return false;
          };
          if (wxNavigatedDetail) {
            await returnToWxSingleList(targetIdx + 1);
          }
          wxNavigatedDetail = true;
          await humanWait(500, 1000);
          await clearCap();
          let clicked = await tryClickWxDetail(targetIdx);
          if (!clicked) {
            console.error(`[wx-detail-retry] id=${item.objectId} idx=${targetIdx} 未找到查看按钮，重载列表重试`);
            await clearCap();
            await nav("https://channels.weixin.qq.com/platform/statistic/post", 1500);
            await clickSingleTab(10000);
            await waitForApi(/statistic\/post_list/, 8000);
            await p.waitForTimeout(700);
            clicked = await tryClickWxDetail(targetIdx);
          }
          if (!clicked) {
            console.error(`[wx-detail-skip] id=${item.objectId} idx=${targetIdx} 重试后仍未找到查看按钮`);
            if (prevDet && prevDet.lost_rate && prevDet.source_aggregate) {
              wx.post_details[item.objectId] = prevDet;
              wx.reused_details += 1;
            } else {
              wx.missing_apis = [...(wx.missing_apis || []), `wx_det:${item.objectId}:click_btn`];
            }
            continue;
          }
          const targetFeedId = String(activeWx[k].objectId || "");
          const matchWxFeed = (cap) => {
            try {
              const fid = cap?.reqBody ? JSON.parse(cap.reqBody).feedId : "";
              if (fid && targetFeedId && String(fid) !== targetFeedId) return false;
            } catch (e) {}
            return true;
          };
          const wxDetSpecs = [
            { name: "lost_rate", re: /get_feed_lost_rate/, match: matchWxFeed },
            { name: "source_aggregate", re: /feed_aggreagate_data_by_tab_type/, match: matchWxFeed },
          ];
          const lrAll1 = await waitForApis(wxDetSpecs, 8000);
          const wxDetHits = { ...lrAll1.hits };
          if (lrAll1.missing.length > 0) {
            await humanWait(900, 1600);
            try {
              await clearCap();
              await p.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
              await humanWait(1200, 2000);
              const lrAll2 = await waitForApis(wxDetSpecs, 8000);
              for (const [key, val] of Object.entries(lrAll2.hits)) wxDetHits[key] = val;
            } catch (e) {}
          }
          const lr = wxDetHits.lost_rate;
          const agg = wxDetHits.source_aggregate;
          const wxDetMissing = wxDetSpecs.map(s => s.name).filter(m => !wxDetHits[m]);
          if (wxDetMissing.length) {
            wx.missing_apis = [...(wx.missing_apis || []), ...wxDetMissing.map(m => `wx_det:${activeWx[k].objectId}:${m}`)];
            console.error(`[wx-detail-partial] id=${activeWx[k].objectId} missing=${wxDetMissing.join(",")}`);
          }
          const feedId = targetFeedId || activeWx[k].objectId;
          wx.post_details[feedId] = {
            objectId: feedId,
            description: activeWx[k].description,
            createTime: activeWx[k].createTime,
            lost_rate: lr ? prunePayload(lr.data?.data) : null,
            source_aggregate: agg ? prunePayload(agg.data?.data) : null,
          };
        }
      }
    }
    snapshot.platforms.wechat_channels = wx;
    }
  } catch (err) {
    snapshot.platforms.wechat_channels = { status: "error", error: String(err?.message || err) };
  }

  // =========================================================================
  // 平台 3：抖音
  // =========================================================================
  const dyCd = activeCooldown("douyin");
  if (!shouldRun("douyin")) {
    snapshot.platforms.douyin = existingToday?.platforms?.douyin || { status: "skipped" };
  } else if (dyCd) {
    snapshot.platforms.douyin = { status: "cooldown_skipped", error: `风控冷却中（${dyCd.reason || "稍后自动恢复"}），定时任务暂跳过` };
  } else try {
    const dy = { status: "ok", auth_expired: false, account: {}, notices: [], works_manage: [], works_data_list: [], work_details: {}, reused_details: 0 };

    // 3.1 内容管理（抖音会并发发 count=12 全量与 count=1 最新单条预览请求；排除预览响应并按 ID 合并，防晚到单条覆盖全量）
    const isDyFullWorkList = (cap) => !(
      /[?&]count=1(?:&|$)/.test(String(cap?.url || "")) &&
      cap?.data?.has_more === true
    );
    const dyHomeAll = await navWithApis(
      "https://creator.douyin.com/creator-micro/content/manage",
      [
        { name: "user_info", re: /creator\/user\/info/ },
        { name: "work_list", re: /creator\/pc\/work_list/, match: isDyFullWorkList },
      ],
      { waitMs: 12000, settleMin: 2600, settleMax: 4200 }
    );
    let dyUrl = dyHomeAll.url;
    let dyRisk = dyHomeAll.risk;
    let caps = dyHomeAll.caps;
    let ui = dyHomeAll.hits.user_info;
    let wl = dyHomeAll.hits.work_list;
    if (dyRisk) {
      dy.status = "risk_blocked";
      dy.error = `触发验证/风控拦截：${dyRisk}`;
    } else if (/login/i.test(dyUrl)) {
      dy.status = "auth_expired";
      dy.auth_expired = true;
    } else if (!ui && !wl) {
      dy.status = "error";
      dy.error = "未捕获到 creator/user/info 与 creator/pc/work_list（已重试 1 次）";
      console.error(`[dy-empty-miss] url=${dyUrl} caps=${caps.length}`);
    } else {
      if (ui) {
        const info = ui.data?.douyin_user_verify_info || {};
        dy.account.nick_name = info.nick_name || "";
        dy.account.unique_id = info.douyin_unique_id || "";
        dy.account.follower_count = info.follower_count ?? 0;
        dy.account.following_count = info.following_count ?? 0;
      }
      // 合并本次全部 work_list 回包（优先用非预览全量，按 aweme_id 去重保留最新字段），绝不被 count=1 预览截断
      const wlCaps = caps.filter(c => /creator\/pc\/work_list/.test(String(c?.url || "")) && Array.isArray(c?.data?.aweme_list));
      const wlById = new Map();
      const wlOrdered = [...wlCaps.filter(c => !isDyFullWorkList(c)), ...wlCaps.filter(isDyFullWorkList)];
      if (wl && !wlOrdered.includes(wl)) wlOrdered.push(wl);
      for (const c of wlOrdered) {
        for (const it of (c?.data?.aweme_list || [])) {
          const id = String(it?.aweme_id || it?.item_id || "");
          if (id) wlById.set(id, it);
        }
      }
      if (wlOrdered.length > 0) {
        dy.api_ok = { ...(dy.api_ok || {}), work_list: true };
        dy.works_manage = [...wlById.values()]
          .sort((a, b) => Number(b.create_time || 0) - Number(a.create_time || 0))
          .filter(it => !isIgnoredDouyinItem(it.aweme_id || it.item_id, it.create_time))
          .map(it => ({
            item_id: it.aweme_id || it.item_id,
            desc: (it.desc || "").slice(0, 120),
            create_time: it.create_time,
            status: it.status,
            statistics: it.statistics,
            item_status_desc: it.item_status_desc || "",
            punish_info: it.punish_info || null,
          }));
      }
      const n1 = findLastApi(caps, /\/aweme\/v1\/notice\/(\?|$)/);
      const n2 = findLastApi(caps, /\/aweme\/v1\/notice\/multi\//);
      const noticeRaw = [
        ...(n1?.data?.notice_list_v2 || []),
        ...((n2?.data?.notice_lists || []).flatMap(g => g.notice_list_v2 || [])),
      ];
      const seenNid = new Set();
      for (const n of noticeRaw) {
        const id = String(n.nid_str || n.nid || "");
        if (id && !seenNid.has(id)) {
          seenNid.add(id);
          dy.notices.push({
            nid: id,
            create_time: n.create_time,
            title: n.general_notice?.title || "",
            content: n.general_notice?.content || "",
          });
        }
      }

      if (cfg.mode === "full") {
        // 3.3 经营概况（等齐诊断/大盘/粉丝画像与来源接口，缺失则刷新重试并合并）
        await humanWait(1200, 2600);
        const dyOpAll = await navWithApis(
          "https://creator.douyin.com/creator-micro/data-center/operation",
          [
            { name: "author_diagnosis", re: /author_diagnosis/ },
            { name: "dashboard_7d", re: /overview\/dashboard$/ },
            { name: "dashboard_fans_7d", re: /overview\/dashboard\/fans/ },
            { name: "top3", re: /item_contribution_top/ },
            { name: "fans_summary", re: /bff\/data\/fans\/summary\/v2/ },
          ],
          {
            waitMs: 13000,
            settleMin: 2400,
            settleMax: 3800,
            onAfterNav: async () => {
              await p.evaluate(() => {
                for (const el of document.querySelectorAll("*")) {
                  if (el.scrollHeight > el.clientHeight + 100) el.scrollTop = el.scrollHeight;
                }
                window.scrollTo(0, 99999);
              }).catch(() => {});
            },
          }
        );
        const ad = dyOpAll.hits.author_diagnosis;
        const db = dyOpAll.hits.dashboard_7d;
        const dbf = dyOpAll.hits.dashboard_fans_7d;
        const top3 = dyOpAll.hits.top3;
        const fsum = dyOpAll.hits.fans_summary;
        if (ad) dy.account.author_diagnosis = prunePayload(ad.data?.data);
        if (db) dy.account.dashboard_7d = prunePayload(db.data);
        if (dbf) dy.account.dashboard_fans_7d = prunePayload(dbf.data);
        if (top3) dy.account.top3 = prunePayload(top3.data);
        if (fsum) dy.account.fans_summary = prunePayload(fsum.data);
        if (dyOpAll.missing.length) {
          dy.missing_apis = [...(dy.missing_apis || []), ...dyOpAll.missing.map(m => `dy:${m}`)];
        }

        // 3.4 作品数据 · 投稿列表（缺失则刷新重击「投稿列表」重试 1 次）
        await humanWait(1200, 2600);
        const dyPostAll = await navWithApis(
          "https://creator.douyin.com/creator-micro/data-center/content",
          [{ name: "item_list", re: /web\/api\/creator\/item\/list/ }],
          {
            waitMs: 12000,
            settleMin: 2400,
            settleMax: 3800,
            onAfterNav: async () => {
              await humanWait(800, 1600);
              await p.click('text="投稿列表"', { label: "Douyin post list tab" }).catch(() => {});
            },
          }
        );
        const il = dyPostAll.hits.item_list;
        if (!il) {
          dy.missing_apis = [...(dy.missing_apis || []), "dy:works_data_list"];
        }
        if (il) {
          dy.api_ok = { ...(dy.api_ok || {}), works_data_list: true };
          dy.works_data_list = (il.data?.items || [])
            .filter(it => !isIgnoredDouyinItem(it.id || it.item_id_plain || it.item_id, it.create_time))
            .map(it => prunePayload(it));
        }

        // 3.5 对活跃公开作品逐条进入 work-detail（合并 works_data_list 与 works_manage，按时间倒序排除未来定时稿与私密稿，绝不进评论热词与评论管理）
        const nowSec = Math.floor(Date.now() / 1000);
        const dyCandMap = new Map();
        for (const it of [...(dy.works_manage || []), ...(dy.works_data_list || [])]) {
          const id = String(it.id || it.item_id_plain || it.item_id || "");
          if (!id || !/^\d+$/.test(id)) continue;
          const ctRaw = Number(it.create_time || 0);
          const ct = ctRaw > 1e12 ? Math.floor(ctRaw / 1000) : ctRaw;
          const isPrivate = it.is_private === true || it.visibility?.is_private === true || /私密|仅自己可见/.test(String(it.status_desc || it.item_status_desc || ""));
          const isScheduled = (ct > nowSec + 300) || /定时/.test(String(it.item_status_desc || ""));
          if (isIgnoredDouyinItem(id, ct) || isPrivate || isScheduled) continue;
          if (!dyCandMap.has(id) || ct > Number(dyCandMap.get(id).create_time || 0)) {
            dyCandMap.set(id, { id, create_time: ct });
          }
        }
        if ((cfg.activeDays || 7) > 14 && regDyEntries.length) {
          for (const rv of regDyEntries) {
            if (!dyCandMap.has(rv.id) && !isIgnoredDouyinItem(rv.id, rv.create_time)) {
              dyCandMap.set(rv.id, { id: rv.id, create_time: rv.create_time });
            }
          }
        }
        const dyDetailCap = (cfg.activeDays || 7) > 14 ? 40 : 8;
        const activeDy = [...dyCandMap.values()]
          .filter(it => it.create_time === 0 || it.create_time >= cutoffSec)
          .sort((a, b) => Number(b.create_time || 0) - Number(a.create_time || 0))
          .slice(0, dyDetailCap);
        dy.expected_details = activeDy.map(it => String(it.id)).filter(Boolean);

        const reuseDyDet = canReuseDetail("douyin", "1005");
        const prevDyDetails = existingToday?.platforms?.douyin?.work_details || {};
        const mergeDyTrends = (capsList, baseTrend = null) => {
          const out = { status_code: 0, status_msg: "", trend_map: { ...((baseTrend && baseTrend.trend_map) || {}) } };
          let found = Boolean(baseTrend && baseTrend.trend_map && Object.keys(baseTrend.trend_map).length);
          for (const c of capsList || []) {
            if (/metrics_trend/.test(c.url || "") && c.data?.trend_map && typeof c.data.trend_map === "object") {
              for (const [mk, mv] of Object.entries(c.data.trend_map)) {
                out.trend_map[mk] = mv;
                found = true;
              }
            }
          }
          return found ? prunePayload(out) : null;
        };
        const slimDyComments = (raw) => {
          const arr = Array.isArray(raw?.comments) ? raw.comments : [];
          return {
            total: Number(raw?.total ?? arr.length) || 0,
            has_more: Boolean(raw?.has_more),
            items: arr.slice(0, 30).map(c => ({
              cid: String(c?.cid || ""),
              text: String(c?.text || "").slice(0, 300),
              create_time: Number(c?.create_time || 0),
              digg_count: Number(c?.digg_count || 0),
              reply_count: Number(c?.reply_comment_total || 0),
              is_author_digged: Boolean(c?.is_author_digged),
              ip_label: String(c?.ip_label || ""),
              user: String(c?.user?.nickname || c?.user_info?.nickname || "").slice(0, 40),
            })),
          };
        };
        for (const it of activeDy) {
          const itemId = String(it.id || it.item_id_plain || it.item_id);
          const ctRaw = Number(it.create_time || 0);
          const ctMs = ctRaw > 1e12 ? ctRaw : ctRaw * 1000;
          const prevDet = reuseDyDet ? prevDyDetails[itemId] : null;
          if (
            prevDet &&
            ctMs > 0 &&
            (nowMs - ctMs) >= DETAIL_REUSE_MIN_AGE_MS &&
            prevDet.mget &&
            prevDet.play_source &&
            prevDet.metrics_trend?.trend_map?.view_count &&
            prevDet.progress_analysis !== undefined &&
            prevDet.comments !== undefined
          ) {
            dy.work_details[itemId] = prevDet;
            dy.reused_details += 1;
            continue;
          }
          await humanWait(1300, 2600);
          const loadDyDetailOnce = async (isReload = false) => {
            await clearCap();
            if (isReload) {
              await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
              await humanWait(2400, 3800);
            } else {
              await nav(`https://creator.douyin.com/creator-micro/work-management/work-detail/${itemId}?enter_from=content`, randBetween(2400, 3800));
            }
            const riskNow = await detectRiskOrCaptcha();
            if (riskNow) return { risk: riskNow, hits: {}, allCaps: [] };
            const ov = await waitForApis([
              { name: "mget", re: /item\/mget/ },
              { name: "metrics_trend", re: /metrics_trend/ },
              { name: "item_compare", re: /diagnose\/item_compare/ },
            ], 11000);
            const merged = { ...ov.hits };
            await humanWait(900, 1700);
            try {
              await p.click('text="流量分析"', { label: "Douyin traffic tab" });
              const tr = await waitForApis([
                { name: "play_source", re: /item\/play\/source/ },
                { name: "search_keyword", re: /search\/keyword/ },
                { name: "progress_analysis", re: /bff\/data\/progress\/analysis\/v2/ },
                { name: "bullet_analysis", re: /bff\/data\/bullet\/analysis\/v2/ },
              ], 8000);
              for (const [k, v] of Object.entries(tr.hits)) merged[k] = v;
            } catch (e) {}
            await humanWait(850, 1600);
            try {
              await p.click('text="观众分析"', { label: "Douyin audience tab" });
              const au = await waitForApis([
                { name: "portrait", re: /fans\/item\/portrait/ },
                { name: "audience_others", re: /fans\/item\/others/ },
              ], 8000);
              for (const [k, v] of Object.entries(au.hits)) merged[k] = v;
            } catch (e) {}
            await humanWait(750, 1400);
            try {
              await p.click('text="评论管理"', { label: "Douyin comment tab" });
              const cm = await waitForApis([
                { name: "comments", re: /comment\/list\/select/ },
              ], 6500);
              for (const [k, v] of Object.entries(cm.hits)) merged[k] = v;
            } catch (e) {}
            const allCaps = await readCap();
            return { risk: "", hits: merged, allCaps };
          };
          const dyDet1 = await loadDyDetailOnce(false);
          if (dyDet1.risk) {
            dy.status = "risk_blocked";
            dy.error = `单篇详情触发验证拦截：${dyDet1.risk}`;
            break;
          }
          const dyDetHits = { ...dyDet1.hits };
          let mergedTrend = mergeDyTrends(dyDet1.allCaps);
          const dyMust = ["mget", "metrics_trend", "play_source", "portrait"];
          if (dyMust.some(k => !dyDetHits[k]) && !(await detectRiskOrCaptcha())) {
            await humanWait(1800, 3200);
            try {
              const dyDet2 = await loadDyDetailOnce(true);
              if (dyDet2.risk) {
                dy.status = "risk_blocked";
                dy.error = `单篇详情触发验证拦截：${dyDet2.risk}`;
                break;
              }
              for (const [k, v] of Object.entries(dyDet2.hits)) dyDetHits[k] = v;
              mergedTrend = mergeDyTrends(dyDet2.allCaps, mergedTrend);
            } catch (e) {}
          }
          const mg = dyDetHits.mget;
          const ps = dyDetHits.play_source;
          const sk = dyDetHits.search_keyword;
          const pt = dyDetHits.portrait;
          const po = dyDetHits.audience_others;
          const cmp = dyDetHits.item_compare;
          const pa = dyDetHits.progress_analysis;
          const ba = dyDetHits.bullet_analysis;
          const cmt = dyDetHits.comments;
          const dyMiss = dyMust.filter(k => !dyDetHits[k]);
          if (dyMiss.length) {
            dy.missing_apis = [...(dy.missing_apis || []), `dy_det:${itemId}:${dyMiss.join("/")}`];
          }
          dy.work_details[itemId] = {
            item_id: itemId,
            mget: mg ? prunePayload(mg.data?.items?.[0] || mg.data) : null,
            metrics_trend: mergedTrend || (dyDetHits.metrics_trend ? prunePayload(dyDetHits.metrics_trend.data) : null),
            play_source: ps ? prunePayload(ps.data) : null,
            search_keyword: sk ? prunePayload(sk.data) : null,
            portrait: pt ? prunePayload(pt.data) : null,
            audience_others: po ? prunePayload(po.data) : null,
            item_compare: cmp ? prunePayload(cmp.data) : null,
            progress_analysis: pa ? prunePayload(pa.data) : null,
            bullet_analysis: ba ? prunePayload(ba.data) : null,
            comments: cmt ? slimDyComments(cmt.data) : { total: 0, has_more: false, items: [] },
          };
        }
      }
    }
    snapshot.platforms.douyin = dy;
  } catch (err) {
    snapshot.platforms.douyin = { status: "error", error: String(err?.message || err) };
  }

  // =========================================================================
  // 平台 4：B站（严格排除旧稿与仅自己可见历史视频，绝不采评论正文与弹幕正文）
  // =========================================================================
  const biliCd = activeCooldown("bilibili");
  if (!shouldRun("bilibili")) {
    snapshot.platforms.bilibili = existingToday?.platforms?.bilibili || { status: "skipped" };
  } else if (biliCd) {
    snapshot.platforms.bilibili = { status: "cooldown_skipped", error: `风控冷却中（${biliCd.reason || "稍后自动恢复"}），定时任务暂跳过` };
  } else try {
    const bili = { status: "ok", auth_expired: false, account: {}, archives_list: [], work_details: {}, reused_details: 0 };

    // 4.1 首页登录态 + 粉丝大盘 + 账号限流/状态（任一缺失即刷新重试并合并）
    const biliHomeAll = await navWithApis(
      "https://member.bilibili.com/platform/home",
      [
        { name: "nav", re: /\/x\/web-interface\/nav/ },
        { name: "home", re: /\/x\/web\/index\/v2\/home/ },
        { name: "up_status", re: /\/studio\/growup\/web\/up\/status/ },
      ],
      {
        waitMs: 11000,
        settleMin: 2000,
        settleMax: 3400,
        isLoginFn: (u) => /passport\.bilibili\.com|\/login/i.test(String(u || "")),
      }
    );
    let biliUrl = biliHomeAll.url;
    let caps = biliHomeAll.caps;
    let navApi = biliHomeAll.hits.nav;
    let homeApi = biliHomeAll.hits.home;
    let upStatusApi = biliHomeAll.hits.up_status;
    const navData = navApi?.data?.data || {};
    const biliRisk = await detectRiskOrCaptcha();
    if (biliRisk) {
      bili.status = "risk_blocked";
      bili.error = `触发验证/风控拦截：${biliRisk}`;
    } else if (/passport\.bilibili\.com|\/login/i.test(biliUrl) || navData.isLogin === false) {
      bili.status = "auth_expired";
      bili.auth_expired = true;
    } else {
      if (navData.mid || navData.uname) {
        bili.account.nav = { mid: navData.mid, uname: navData.uname, isLogin: navData.isLogin };
      }
      if (homeApi?.data?.data) {
        bili.account.home = prunePayload(homeApi.data.data);
      }
      if (upStatusApi?.data?.data) {
        bili.account.up_status = prunePayload(upStatusApi.data.data);
      }

      // 4.2 稿件管理（过滤掉 start_date 前旧稿 / 忽略清单 / 仅自己可见历史稿；漏捕自动刷新重试 1 次）
      await humanWait(1100, 2200);
      await clearCap();
      await nav("https://member.bilibili.com/platform/upload-manager/article", randBetween(2200, 3600));
      let archRes = await waitForApi(/\/x\/web\/archives/, 12000);
      if (!archRes.hit) {
        await humanWait(1800, 3000);
        try {
          await clearCap();
          await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
          await humanWait(2400, 3800);
          archRes = await waitForApi(/\/x\/web\/archives/, 12000);
        } catch (e) {}
      }
      const archCaps = archRes.caps || [];
      if (!bili.account.nav) {
        const nav2 = findLastApi(archCaps, /\/x\/web-interface\/nav/)?.data?.data || {};
        if (nav2.isLogin === false) {
          bili.status = "auth_expired";
          bili.auth_expired = true;
        } else if (nav2.mid || nav2.uname) {
          bili.account.nav = { mid: nav2.mid, uname: nav2.uname, isLogin: nav2.isLogin };
        }
      }
      if (!bili.account.up_status) {
        const up2 = findLastApi(archCaps, /\/studio\/growup\/web\/up\/status/);
        if (up2?.data?.data) bili.account.up_status = prunePayload(up2.data.data);
      }
      if (!bili.auth_expired && !archRes.hit) {
        bili.status = "error";
        bili.error = "未捕获到 /x/web/archives 稿件列表（已重试 1 次）";
        console.error(`[bili-archives-miss] url=${await p.url()} caps=${archCaps.length} nav=${Boolean(bili.account.nav)} home=${Boolean(bili.account.home)}`);
      }
      if (archRes.hit) bili.api_ok = { ...(bili.api_ok || {}), archives_list: true };
      const rawAudits = archRes.hit?.data?.data?.arc_audits || [];
      bili.archives_list = rawAudits
        .filter(item => {
          const arc = item?.Archive || {};
          return !isIgnoredBiliItem(arc.bvid, arc.ptime, arc);
        })
        .map(item => prunePayload(item));

      if (!bili.auth_expired && bili.status === "ok" && cfg.mode === "full") {
        // 4.3 数据中心总览 + 粉丝分析（缺失任一接口刷新并重击「粉丝分析」合并）
        await humanWait(1200, 2400);
        const biliFanAll = await navWithApis(
          "https://member.bilibili.com/york/data-center-web/dataCenter/video",
          [
            { name: "recent_compare", re: /\/x\/web\/data\/archive_diagnose\/compare/ },
            { name: "fans_stat_num", re: /\/x\/web\/data\/v2\/fans\/stat\/num/ },
            { name: "fans_portrayal", re: /\/x\/web\/data\/v2\/fans\/stat\/portrayal/ },
          ],
          {
            waitMs: 12000,
            settleMin: 2200,
            settleMax: 3600,
            onAfterNav: async () => {
              await waitForApi(/\/x\/web\/data\/archive_diagnose\/compare/, 8000);
              await humanWait(900, 1800);
              await p.click('text="粉丝分析"', { label: "Bili fans analysis tab" }).catch(() => {});
            },
          }
        );
        const fansNum = biliFanAll.hits.fans_stat_num;
        const fansPort = biliFanAll.hits.fans_portrayal;
        const recentCmp = biliFanAll.hits.recent_compare;
        if (fansNum?.data?.data) bili.account.fans_stat_num = prunePayload(fansNum.data.data);
        if (fansPort?.data?.data) bili.account.fans_portrayal = prunePayload(fansPort.data.data);
        if (recentCmp?.data?.data) bili.account.recent_compare = prunePayload(recentCmp.data.data);
        if (biliFanAll.missing.length) {
          bili.missing_apis = [...(bili.missing_apis || []), ...biliFanAll.missing.map(m => `bili:${m}`)];
        }

        // 4.4 对 7 天追踪窗内的有效新稿件逐条进入单稿数据详情（播放总览 / 完播曲线 / 限流 / 转粉）
        const activeBili = bili.archives_list.filter(item => {
          const arc = item?.Archive || {};
          const bvid = String(arc.bvid || "");
          const pt = Number(arc.ptime || 0);
          return bvid && !isIgnoredBiliItem(bvid, pt, arc) && (pt === 0 || pt >= cutoffSec);
        }).slice(0, 7);
        bili.expected_details = activeBili.map(item => String(item?.Archive?.bvid || "")).filter(Boolean);

        const reuseBiliDet = canReuseDetail("bilibili", "1205");
        const prevBiliDetails = existingToday?.platforms?.bilibili?.work_details || {};
        for (const item of activeBili) {
          const arc = item?.Archive || {};
          const bvid = String(arc.bvid || "");
          const aid = arc.aid || null;
          const cid = item?.cid_list?.[0]?.cid || null;
          const ptRaw = Number(arc.ptime || 0);
          const ptMs = ptRaw > 1e12 ? ptRaw : ptRaw * 1000;
          const prevDet = reuseBiliDet ? prevBiliDetails[bvid] : null;
          const prevCmpList = prevDet?.compare?.list || [];
          const prevCmpItem = prevCmpList.find(x => String(x?.bvid || "") === bvid) || {};
          const prevNotReady = prevCmpItem?.stat?.not_ready_field || prevDet?.compare?.stat?.not_ready_field || prevDet?.compare?.not_ready_field || [];
          const prevT1Pending = !prevDet?.compare || prevNotReady.includes("crash_rate") || prevNotReady.includes("full_play_ratio");
          if (prevDet && ptMs > 0 && (nowMs - ptMs) >= DETAIL_REUSE_MIN_AGE_MS && !prevT1Pending) {
            bili.work_details[bvid] = prevDet;
            bili.reused_details += 1;
            continue;
          }
          await humanWait(1200, 2400);
          const biliDetSpecs = [
            { name: "overview", re: /\/x\/web\/data\/archive_diagnose\/overview/ },
            { name: "compare", re: /\/x\/web\/data\/archive_diagnose\/compare/ },
            { name: "play_analyze", re: /\/x\/web\/data\/archive_diagnose\/play_analyze/ },
            { name: "limit", re: /\/x\/web\/data\/archive_diagnose\/limit/ },
            { name: "graph", re: /\/x\/web\/data\/v2\/archive\/analyze\/graph/ },
          ];
          const loadBiliDetailOnce = async (isReload = false) => {
            await clearCap();
            if (isReload) {
              await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
              await humanWait(2400, 3600);
            } else {
              await nav(`https://member.bilibili.com/york/data-center-web/dataCenter/archive/play?tmid=&bvid=${encodeURIComponent(bvid)}&tab=`, randBetween(2200, 3400));
            }
            const base = await waitForApis(biliDetSpecs, 11000);
            const merged = { ...base.hits };
            await humanWait(800, 1700);
            try {
              await p.click('text="转粉分析"', { label: "Bili trans-fans tab" });
              const tf = await waitForApi(/\/x\/web\/data\/archive_diagnose\/trans_fans_analyze/, 8000);
              if (tf.hit) merged.trans_fans = tf.hit;
            } catch (e) {}
            return merged;
          };
          const biliDetHits = await loadBiliDetailOnce(false);
          if (biliDetSpecs.some(s => !biliDetHits[s.name])) {
            await humanWait(1800, 3000);
            try {
              const biliDetHits2 = await loadBiliDetailOnce(true);
              for (const [k, v] of Object.entries(biliDetHits2)) biliDetHits[k] = v;
            } catch (e) {}
          }
          const ovApi = biliDetHits.overview;
          const cmpApi = biliDetHits.compare;
          const paApi = biliDetHits.play_analyze;
          const limApi = biliDetHits.limit;
          const grpApi = biliDetHits.graph;
          const tfApi = biliDetHits.trans_fans;
          const biliDetMiss = biliDetSpecs.map(s => s.name).filter(m => !biliDetHits[m]);
          if (biliDetMiss.length) {
            bili.missing_apis = [...(bili.missing_apis || []), ...biliDetMiss.map(m => `bili_det:${bvid}:${m}`)];
          }
          bili.work_details[bvid] = {
            bvid,
            aid,
            cid,
            overview: ovApi?.data?.data ? prunePayload(ovApi.data.data) : null,
            compare: cmpApi?.data?.data ? prunePayload(cmpApi.data.data) : null,
            play_analyze: paApi?.data?.data ? prunePayload(paApi.data.data) : null,
            limit: limApi?.data?.data ? prunePayload(limApi.data.data) : null,
            graph: grpApi?.data?.data ? prunePayload(grpApi.data.data) : null,
            trans_fans: tfApi?.data?.data ? prunePayload(tfApi.data.data) : null,
          };
        }
      }
    }
    snapshot.platforms.bilibili = bili;
  } catch (err) {
    snapshot.platforms.bilibili = { status: "error", error: String(err?.message || err) };
  }
} finally {
  // 铁律：永远关闭 AI 独立临时 Space（绝不碰用户原有 Space 与标签页）
  try { await task.finish({ keep: [] }); } catch (e) {}
}

// 统一公共契约层：由 collectors/collector_contract.mjs 提供（update_metrics.sh 启动时注入）
// 若单文件直接运行且未注入，则回退最小透传避免崩溃。
const _applyContract = typeof applyPlatformContract === "function"
  ? applyPlatformContract
  : (_pk, pv) => pv;
const _buildFailRows = typeof buildFailureLogRows === "function"
  ? buildFailureLogRows
  : () => [];

for (const [pk, pv] of Object.entries(snapshot.platforms)) {
  if (!shouldRun(pk) || !pv) continue;
  const prevOk = (existingToday && existingToday.platforms && existingToday.platforms[pk] && existingToday.platforms[pk].status === "ok")
    ? existingToday.platforms[pk]
    : null;
  const prevAt = (existingToday && existingToday.collected_at) || "";
  snapshot.platforms[pk] = _applyContract(pk, pv, prevOk, snapshot.mode, prevAt);
}

if (cfg.failureLogPath) {
  const failRows = _buildFailRows(snapshot, {
    trigger: cfg.trigger || "manual",
    shouldRun,
    ts: localTimestamp(new Date()),
  }).map(r => JSON.stringify(r));
  if (failRows.length > 0) {
    try {
      await fs.mkdir(path.dirname(cfg.failureLogPath), { recursive: true });
      await fs.appendFile(cfg.failureLogPath, failRows.join("\n") + "\n", "utf8");
      console.error(`[collect-failures-logged] count=${failRows.length} path=${cfg.failureLogPath}`);
    } catch (e) {
      console.error(`[collect-failures-log-error] ${String(e?.message || e)}`);
    }
  }
}

if (cfg.cooldownPath) {
  try {
    const nextCd = { ...cooldownState };
    for (const [pk, pv] of Object.entries(snapshot.platforms)) {
      if (!shouldRun(pk)) continue;
      if (pv?.status === "risk_blocked") {
        nextCd[pk] = { until: Date.now() + 6 * 3600 * 1000, reason: pv.error || "触发风控拦截", triggered_at: snapshot.collected_at };
      } else if (pv?.status === "ok") {
        delete nextCd[pk];
      }
    }
    await fs.mkdir(path.dirname(cfg.cooldownPath), { recursive: true });
    await fs.writeFile(cfg.cooldownPath, JSON.stringify(nextCd, null, 2) + "\n", "utf8");
  } catch (e) {}
}

const okCount = Object.values(snapshot.platforms).filter(x => x && x.status === "ok").length;
if (okCount === 0) {
  console.error(JSON.stringify({ error: "四端均未采集成功，拒绝写入坏快照以免覆盖历史数据", platforms: Object.fromEntries(Object.entries(snapshot.platforms).map(([k, v]) => [k, { status: v?.status, error: v?.error }])) }, null, 2));
  process.exit(1);
}

await fs.mkdir(path.dirname(cfg.outPath), { recursive: true });
const rawStr = JSON.stringify(snapshot);
const tmpOut = `${cfg.outPath}.tmp`;
if (String(cfg.outPath).endsWith(".gz")) {
  await fs.writeFile(tmpOut, zlib.gzipSync(Buffer.from(rawStr, "utf8"), { level: 9 }));
} else {
  await fs.writeFile(tmpOut, rawStr, "utf8");
}
await fs.rename(tmpOut, cfg.outPath);
const savedBytes = (await fs.stat(cfg.outPath)).size;
console.log(JSON.stringify({
  saved: cfg.outPath,
  raw_bytes: Buffer.byteLength(rawStr, "utf8"),
  saved_bytes: savedBytes,
  mode: snapshot.mode,
  collected_at: snapshot.collected_at,
  summary: {
    xhs: {
      status: snapshot.platforms.xiaohongshu.status,
      notes: snapshot.platforms.xiaohongshu.notes_list?.length || 0,
      details: Object.keys(snapshot.platforms.xiaohongshu.note_details || {}).length,
      reused_details: snapshot.platforms.xiaohongshu.reused_details || 0,
      missing_apis: snapshot.platforms.xiaohongshu.missing_apis?.length || 0,
    },
    wx: {
      status: snapshot.platforms.wechat_channels.status,
      posts: snapshot.platforms.wechat_channels.stat_post_list?.length || snapshot.platforms.wechat_channels.post_list_manage?.length || 0,
      details: Object.keys(snapshot.platforms.wechat_channels.post_details || {}).length,
      reused_details: snapshot.platforms.wechat_channels.reused_details || 0,
      missing_apis: snapshot.platforms.wechat_channels.missing_apis?.length || 0,
    },
    dy: {
      status: snapshot.platforms.douyin.status,
      works: snapshot.platforms.douyin.works_manage?.length || 0,
      details: Object.keys(snapshot.platforms.douyin.work_details || {}).length,
      reused_details: snapshot.platforms.douyin.reused_details || 0,
      missing_apis: snapshot.platforms.douyin.missing_apis?.length || 0,
    },
    bili: {
      status: snapshot.platforms.bilibili.status,
      archives: snapshot.platforms.bilibili.archives_list?.length || 0,
      details: Object.keys(snapshot.platforms.bilibili.work_details || {}).length,
      reused_details: snapshot.platforms.bilibili.reused_details || 0,
      missing_apis: snapshot.platforms.bilibili.missing_apis?.length || 0,
    },
  },
}, null, 2));
