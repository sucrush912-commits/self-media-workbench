// SelfMediaWorkbench · 四端作品列表只读复核脚本（绝不上传、绝不发布、绝不修改任何后台内容）
const cfg = typeof RUN_CONFIG !== "undefined" ? RUN_CONFIG : {};
const PROFILE_ID = cfg.profileId || "Profile 1";
const TITLE = String(cfg.title || "").trim();
const TARGET_PLATFORMS = Array.isArray(cfg.platforms) && cfg.platforms.length
  ? cfg.platforms
  : ["xhs", "dy", "wx", "bili"];

const normText = s => String(s || "").replace(/[\s,，｜|!！?？：:·•\-—_()（）《》“”"'‘’]+/g, "").toLowerCase();
const targetNorm = normText(TITLE);
const targetPrefix = targetNorm.slice(0, 8);

const PLAT_LIST = {
  xhs: {
    label: "小红书",
    url: "https://creator.xiaohongshu.com/new/note-manager",
  },
  dy: {
    label: "抖音",
    url: "https://creator.douyin.com/creator-micro/content/manage",
  },
  wx: {
    label: "视频号",
    url: "https://channels.weixin.qq.com/platform/post/list",
  },
  bili: {
    label: "B站",
    url: "https://member.bilibili.com/platform/upload-manager/article",
  },
};

function parseDateTimeNear(text) {
  const s = String(text || "").replace(/\s+/g, " ");
  let m = s.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?\s+(\d{1,2}:\d{2})/);
  if (m) {
    const p2 = n => String(n).padStart(2, "0");
    return `${m[1]}-${p2(m[2])}-${p2(m[3])} ${m[4]}`;
  }
  return "";
}

function matchInText(rawText) {
  const clean = String(rawText || "").replace(/\s+/g, " ").trim();
  if (!clean || !targetNorm) return { found: false };
  // 按标题附近片段提取定时状态和时间
  const normAll = normText(clean);
  const hitFull = normAll.includes(targetNorm);
  const hitPrefix = !hitFull && targetPrefix.length >= 8 && normAll.includes(targetPrefix);
  if (!hitFull && !hitPrefix) return { found: false };

  // 在原始文本里定位标题片段（允许少量标点/空格差异）
  const probe = TITLE.replace(/\s+/g, "").slice(0, 6);
  const rawCompact = clean;
  let idx = rawCompact.indexOf(probe);
  if (idx < 0) idx = rawCompact.indexOf(TITLE.slice(0, 4));
  const slice = idx >= 0 ? rawCompact.slice(Math.max(0, idx - 20), idx + 160) : rawCompact.slice(0, 200);
  const dt = parseDateTimeNear(slice);
  const isScheduled = /定时发布|定时发表|定时中|将于/.test(slice);
  return {
    found: true,
    scheduled_at: dt,
    is_scheduled: isScheduled,
    snippet: slice.slice(0, 120),
  };
}

async function readPageText(page, plat) {
  if (plat === "wx") {
    return await page.evaluate(() => {
      const parts = [];
      function walk(r) {
        if (!r) return;
        for (const el of r.querySelectorAll("*")) {
          if (el.children.length === 0) {
            const t = (el.textContent || "").trim();
            if (t) parts.push(t);
          }
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      }
      walk(document);
      return parts.join(" ");
    });
  }
  return await page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").trim());
}

const results = [];
let task = null;
try {
  task = await createTaskSpace("ai-media-verify-scheduled", { profileId: PROFILE_ID });
  const page = task.page("p1");
  for (const pk of TARGET_PLATFORMS) {
    const meta = PLAT_LIST[pk];
    if (!meta) continue;
    try {
      await page.goto(meta.url, { timeout: 25000, waitUntil: "domcontentloaded" }).catch(() => {});
      let txt = "";
      for (let i = 0; i < 10; i++) {
        await page.waitForTimeout(1000);
        txt = await readPageText(page, pk).catch(() => "");
        if (/扫码登录|短信登录|请先登录|微信扫一扫/.test(txt.slice(0, 500))) {
          break;
        }
        if (txt.length > 260 && (normText(txt).includes(targetPrefix) || i >= 4)) {
          break;
        }
      }
      if (/扫码登录|短信登录|请先登录|微信扫一扫/.test(txt.slice(0, 500))) {
        results.push({ platform: pk, label: meta.label, found: false, status: "login_required", scheduled_at: "", message: `${meta.label}登录已过期，请先扫码登录` });
        continue;
      }
      const m = matchInText(txt);
      if (m.found && m.is_scheduled && m.scheduled_at) {
        results.push({
          platform: pk,
          label: meta.label,
          found: true,
          status: "scheduled",
          scheduled_at: m.scheduled_at,
          message: `已从后台作品列表核实定时发布（${m.scheduled_at}）`,
        });
      } else if (m.found && m.scheduled_at) {
        results.push({
          platform: pk,
          label: meta.label,
          found: true,
          status: "warning",
          scheduled_at: m.scheduled_at,
          message: `后台列表已找到该作品（${m.scheduled_at}，未见定时字样，请核对是否已发布或审核中）`,
        });
      } else if (m.found) {
        results.push({
          platform: pk,
          label: meta.label,
          found: true,
          status: "warning",
          scheduled_at: "",
          message: `后台已找到该作品，但未识别到明确时间，请打开列表核对`,
        });
      } else {
        results.push({
          platform: pk,
          label: meta.label,
          found: false,
          status: "not_found",
          scheduled_at: "",
          message: `${meta.label}后台列表暂未查到该作品，可继续预填或重试`,
        });
      }
    } catch (e) {
      results.push({
        platform: pk,
        label: meta.label,
        found: false,
        status: "error",
        scheduled_at: "",
        message: `${meta.label}作品列表读取失败，请重试`,
      });
    }
  }
} finally {
  if (task) await task.finish({ keep: [] }).catch(() => {});
}

console.log("VERIFY_RESULT:" + JSON.stringify({ results }));
