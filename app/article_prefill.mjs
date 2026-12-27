const fs = require("fs");

(async () => {
  const inPath = process.env.ARTICLE_PREFILL_INPUT;
  const cfg = JSON.parse(fs.readFileSync(inPath, "utf-8"));
  const plats = Array.isArray(cfg.platforms) && cfg.platforms.length ? cfg.platforms : ["gzh"];
  const results = [];

  const spaces = await listTaskSpaces();
  let ts = spaces.find(s => s.name === "wb-article-publish");
  if (ts) ts = await useTaskSpace(ts.id);
  else ts = await createTaskSpace("wb-article-publish");

  if (plats.includes("gzh")) {
    try {
      const p = await ts.newPage();
      await p.goto("https://mp.weixin.qq.com/", { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
      await p.waitForTimeout(2800);
      const url = await p.url();
      const mTok = url.match(/[?&]token=(\d+)/);
      if (!mTok) {
        results.push({ platform: "gzh", label: "公众号", status: "auth_expired", message: "公众号未登录，已打开登录页，扫码后点「重新预填」" });
      } else {
        const tok = mTok[1];
        await p.goto(`https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&createType=0&token=${tok}&lang=zh_CN`, {
          waitUntil: "domcontentloaded",
          timeout: 25000,
        }).catch(() => {});
        await p.waitForTimeout(3500);
        const filled = await p.evaluate(({ title, html }) => {
          let titleOk = false, bodyOk = false;
          const titleEl = document.querySelector('#title, textarea[placeholder*="标题"], input[placeholder*="标题"]');
          if (titleEl) {
            titleEl.focus();
            titleEl.value = title;
            titleEl.dispatchEvent(new Event("input", { bubbles: true }));
            titleEl.dispatchEvent(new Event("change", { bubbles: true }));
            titleOk = true;
          }
          const ed = document.querySelector('.ProseMirror, [contenteditable="true"].edui-body-container, #edui1_iframeholder iframe');
          if (ed) {
            if (ed.tagName === "IFRAME" && ed.contentDocument?.body) {
              ed.contentDocument.body.innerHTML = html;
              bodyOk = true;
            } else if (ed.isContentEditable) {
              ed.focus();
              ed.innerHTML = html;
              ed.dispatchEvent(new Event("input", { bubbles: true }));
              bodyOk = true;
            }
          }
          return { titleOk, bodyOk };
        }, { title: cfg.title || "", html: cfg.html || "" });
        results.push({
          platform: "gzh",
          label: "公众号",
          status: "ok",
          message: filled.titleOk && filled.bodyOk
            ? `已打开公众号编辑页并填入标题与排版正文${cfg.scheduled_at ? `（计划定时 ${cfg.scheduled_at}，请在后台核对封面并点定时群发）` : "（请核对封面后定时/发布）"}`
            : "已打开公众号新建图文页（如正文未自动填入，点工作台「一键复制微信 HTML」直接粘贴即可）",
        });
      }
    } catch (e) {
      results.push({ platform: "gzh", label: "公众号", status: "error", message: String(e?.message || e) });
    }
  }

  if (plats.includes("x")) {
    try {
      const p = await ts.newPage();
      const txt = encodeURIComponent(String(cfg.x_copy || cfg.title || "").slice(0, 1200));
      await p.goto(`https://x.com/intent/post?text=${txt}`, { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
      await p.waitForTimeout(3000);
      results.push({
        platform: "x",
        label: "Twitter",
        status: "ok",
        message: `已打开 Twitter 发帖框并预填正文${cfg.scheduled_at ? `（计划 ${cfg.scheduled_at}，可在右下角日历图标设定时）` : "（未自动发送，请核对后发布）"}`,
      });
    } catch (e) {
      results.push({ platform: "x", label: "Twitter", status: "error", message: String(e?.message || e) });
    }
  }

  console.log("PREFILL_JSON:" + JSON.stringify({ ok: true, results }));
})();
