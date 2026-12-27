#!/usr/bin/env python3
"""Article & Text-Platform Approval backend (公众号 + Twitter), synced directly with Obsidian 主线内容/."""
from __future__ import annotations

import datetime
import html as html_lib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

from library import atomic_json, is_relative_to, now

TZ_CST = datetime.timezone(datetime.timedelta(hours=8))

WECHAT_STYLES: Dict[str, Dict[str, Any]] = {
    "zen": {
        "id": "zen",
        "name": "留白禅意",
        "file_tag": "留白禅意(zen-whitespace)",
        "desc": "奇奇常用 · 舒朗留白 + 青灰书卷感",
        "font": "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
        "serif": "'Noto Serif SC', 'Songti SC', Georgia, 'Times New Roman', serif",
        "text": "#525252",
        "heading": "#2B2B2B",
        "accent": "#4A5D52",
        "muted": "#8A8A8A",
        "quote_bg": "#FAFAFA",
        "border": "#E8E8E8",
        "code_bg": "#F5F6F5",
        "font_size": "15px",
        "line_height": "1.9",
    },
    "minimal": {
        "id": "minimal",
        "name": "极简黑白",
        "file_tag": "minimal_极简黑白",
        "desc": "干净利落 · 方法论与深度观点",
        "font": "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', sans-serif",
        "serif": "-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
        "text": "#2B2B2B",
        "heading": "#111111",
        "accent": "#111111",
        "muted": "#737373",
        "quote_bg": "#F5F5F5",
        "border": "#E5E5E5",
        "code_bg": "#F4F4F5",
        "font_size": "16px",
        "line_height": "1.82",
    },
    "medium": {
        "id": "medium",
        "name": "Medium 随笔",
        "file_tag": "medium_随笔",
        "desc": "长文叙事 · 复盘与个人思考",
        "font": "'PingFang SC', -apple-system, BlinkMacSystemFont, sans-serif",
        "serif": "Georgia, 'Songti SC', serif",
        "text": "#292929",
        "heading": "#1A1A1A",
        "accent": "#1A8917",
        "muted": "#757575",
        "quote_bg": "#F9FAF9",
        "border": "#E6E6E6",
        "code_bg": "#F2F4F2",
        "font_size": "16px",
        "line_height": "1.88",
    },
    "stripe": {
        "id": "stripe",
        "name": "Stripe 文档",
        "file_tag": "stripe_文档",
        "desc": "工具教程 · 产品拆解与实操 SOP",
        "font": "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', sans-serif",
        "serif": "-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
        "text": "#3C4257",
        "heading": "#0A2540",
        "accent": "#635BFF",
        "muted": "#697386",
        "quote_bg": "#F7F8FC",
        "border": "#E3E8EE",
        "code_bg": "#F4F6FA",
        "font_size": "15px",
        "line_height": "1.82",
    },
    "ft": {
        "id": "ft",
        "name": "FT 商业分析",
        "file_tag": "ft_商业分析",
        "desc": "商业判断 · 财经与市场拆解",
        "font": "-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
        "serif": "'Songti SC', Georgia, serif",
        "text": "#33302E",
        "heading": "#1A1817",
        "accent": "#990F3D",
        "muted": "#66605C",
        "quote_bg": "#FFF8F0",
        "border": "#E6D9CE",
        "code_bg": "#F7EFE8",
        "font_size": "15.5px",
        "line_height": "1.86",
    },
}


def articles_root(data_root: Optional[Path] = None) -> Path:
    env_dir = str(os.environ.get("WORKBENCH_ARTICLES_DIR") or "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    cand = Path("/Users/qiqi/苏打的内容中心/主线内容")
    if cand.is_dir():
        return cand.resolve()
    if data_root:
        fallback = Path(data_root).resolve().parent / "文章"
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback
    return cand


STAGE_FOLDERS: Dict[str, str] = {
    "draft": "02_待发",
    "scheduled": "03_已定时",
    "published": "04_已发布-手工存档",
}

STAGE_STATUS_LABEL: Dict[str, str] = {
    "draft": "待发",
    "scheduled": "已定时",
    "published": "已发布",
}


def _stage_dir(aroot: Path, stage: str) -> Path:
    folder = STAGE_FOLDERS.get(stage)
    if not folder:
        raise ValueError(f"不支持的阶段：{stage}")
    d = aroot / folder
    d.mkdir(parents=True, exist_ok=True)
    return d


def _html_dir(aroot: Path) -> Path:
    d = aroot / "05_公众号预排版"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _cover_dir(aroot: Path) -> Path:
    d = aroot / "06_公众号封面"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _meta_file(data_root: Path) -> Path:
    return Path(data_root).resolve() / ".ai" / "articles_meta.json"


def _load_meta(data_root: Path) -> Dict[str, Any]:
    p = _meta_file(data_root)
    if not p.is_file():
        return {}
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _save_meta(data_root: Path, meta: Dict[str, Any]) -> None:
    p = _meta_file(data_root)
    p.parent.mkdir(parents=True, exist_ok=True)
    atomic_json(p, meta)


CHANNEL_META: Dict[str, Dict[str, str]] = {
    "gzh": {"id": "gzh", "name": "公众号", "badge": "公众号长文"},
    "xhs_dy": {"id": "xhs_dy", "name": "红抖图文", "badge": "小红书·抖音图文"},
    "x": {"id": "x", "name": "Twitter (X)", "badge": "仅发 X"},
}

_TITLE_SUFFIX_RE = re.compile(
    r"[-—_\s]*(?:小红书抖音版|小红书版|抖音版|公众号版|推特版|Twitter版|X版|初稿|草稿|修订版)$",
    flags=re.I,
)
_X_ONLY_KW = ("港卡", "英卡", "美卡", "赴港办卡", "汇丰", "众安", "跨境金融", "twitter", "推特")


def _split_frontmatter(text: str) -> Tuple[str, Dict[str, str], str]:
    s = str(text or "")
    if not s.startswith("---"):
        return "", {}, s
    m = re.match(r"^(---\s*\n(.*?)\n---\s*\n?)", s, flags=re.S)
    if not m:
        return "", {}, s
    raw_fm = m.group(1)
    fm: Dict[str, str] = {}
    for line in m.group(2).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            fm[k.strip()] = v.strip().strip('"').strip("'")
    return raw_fm, fm, s[m.end():]


def _strip_frontmatter(text: str) -> Tuple[Dict[str, str], str]:
    _, fm, body = _split_frontmatter(text)
    return fm, body


def _clean_stem_title(stem: str) -> str:
    s = re.sub(r"^\d{4}-\d{2}-\d{2}-", "", str(stem or "")).strip()
    s = _TITLE_SUFFIX_RE.sub("", s).strip(" -—_")
    return s or str(stem or "未命名文章")


def _extract_title(text: str, stem: str) -> str:
    fm, body = _strip_frontmatter(text)
    for line in body.splitlines():
        ls = line.strip()
        if ls.startswith("# "):
            return _TITLE_SUFFIX_RE.sub("", ls[2:].strip()).strip() or ls[2:].strip()
    if fm.get("title"):
        t = str(fm["title"]).strip()
        if t:
            return _TITLE_SUFFIX_RE.sub("", t).strip() or t
    return _clean_stem_title(stem)


def _infer_channel(stem: str, fm: Dict[str, str], raw: str, meta_channel: str = "") -> str:
    if meta_channel in CHANNEL_META:
        return meta_channel
    stem_l = str(stem or "").lower()
    title_l = _extract_title(raw, stem).lower()
    joined = f"{stem_l} {title_l}"
    # Hard compliance rule: cross-border card/finance tutorials belong strictly to Twitter (X)
    if any(k in joined for k in _X_ONLY_KW):
        return "x"
    if any(k in stem_l for k in ("小红书抖音", "小红书版", "抖音版", "图文版")):
        return "xhs_dy"
    return "gzh"


def _sync_title_and_status_in_md(
    raw_fm: str,
    body: str,
    new_title: Optional[str] = None,
    new_status: Optional[str] = None,
) -> str:
    fm_out = raw_fm
    today_str = datetime.datetime.now(TZ_CST).strftime("%Y-%m-%d")
    if fm_out:
        fm_out = re.sub(r"^(updated:\s*).*$", rf"\g<1>{today_str}", fm_out, flags=re.M)
        if new_title:
            if re.search(r"^title:\s*", fm_out, flags=re.M):
                fm_out = re.sub(r"^(title:\s*).*$", lambda m: f"{m.group(1)}{new_title}", fm_out, count=1, flags=re.M)
        if new_status:
            if re.search(r"^status:\s*", fm_out, flags=re.M):
                fm_out = re.sub(r"^(status:\s*).*$", lambda m: f"{m.group(1)}{new_status}", fm_out, count=1, flags=re.M)

    body_out = body.lstrip("\n")
    if new_title:
        lines = body_out.splitlines()
        h1_idx = -1
        for idx, ln in enumerate(lines):
            if ln.strip().startswith("# "):
                h1_idx = idx
                break
        if h1_idx >= 0:
            lines[h1_idx] = f"# {new_title}"
            body_out = "\n".join(lines)
            if body.endswith("\n"):
                body_out += "\n"
        else:
            body_out = f"# {new_title}\n\n{body_out}"

    if fm_out:
        return fm_out.rstrip("\n") + "\n\n" + body_out.lstrip("\n")
    return body_out


def _derive_x_copy(text: str, title: str) -> str:
    _, body = _strip_frontmatter(text)
    paras = []
    for blk in re.split(r"\n\s*\n", body.strip()):
        b = blk.strip()
        if not b or b.startswith("#") or b.startswith("---") or b.startswith("```"):
            continue
        b = re.sub(r"\*\*([^*]+)\*\*", r"\1", b)
        b = re.sub(r"`([^`]+)`", r"\1", b)
        b = re.sub(r"^>\s*", "", b, flags=re.M)
        b = re.sub(r"\s+", " ", b).strip()
        if b:
            paras.append(b)
        if sum(len(x) for x in paras) >= 240:
            break
    joined = "\n\n".join(paras[:4])
    if len(joined) > 270:
        joined = joined[:268].rstrip() + "…"
    return joined or title


def _inline_md(text: str, st: Dict[str, Any]) -> str:
    escaped = html_lib.escape(text, quote=False)
    # Links [label](url) -> plain text label (per WeChat paste safety)
    escaped = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r"\1", escaped)
    # Inline code
    escaped = re.sub(
        r"`([^`]+)`",
        lambda m: f'<code style="font-family:Menlo,Monaco,Consolas,monospace;font-size:13.5px;background-color:{st["code_bg"]};color:{st["heading"]};padding:2px 5px;border-radius:3px;">{m.group(1)}</code>',
        escaped,
    )
    # Bold
    escaped = re.sub(
        r"\*\*([^*]+)\*\*",
        lambda m: f'<strong style="color:{st["heading"]};font-weight:700;">{m.group(1)}</strong>',
        escaped,
    )
    # Italic
    escaped = re.sub(
        r"(?<!\*)\*([^*]+)\*(?!\*)",
        lambda m: f'<em style="font-style:italic;color:{st["text"]};">{m.group(1)}</em>',
        escaped,
    )
    return escaped


def render_wechat_html(markdown_text: str, style_id: str = "zen", keep_h1: bool = False) -> Tuple[str, str]:
    """Convert Markdown into flat, inline-styled HTML safe for direct copy-paste into WeChat MP editor."""
    st = WECHAT_STYLES.get(style_id) or WECHAT_STYLES["zen"]
    _, body = _strip_frontmatter(markdown_text)
    lines = body.splitlines()
    title = ""
    h1_seen = False
    out: List[str] = []
    i = 0
    n = len(lines)

    p_style = (
        f"margin:0 0 20px;font-family:{st['font']};font-size:{st['font_size']};"
        f"line-height:{st['line_height']};text-align:justify;color:{st['text']};padding:0 16px;"
    )

    while i < n:
        raw = lines[i]
        s = raw.strip()
        if not s:
            i += 1
            continue

        # Code block
        if s.startswith("```"):
            i += 1
            code_lines = []
            while i < n and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if i < n:
                i += 1
            code_esc = html_lib.escape("\n".join(code_lines))
            out.append(
                f'<pre style="margin:18px 16px;padding:14px 16px;background-color:{st["code_bg"]};'
                f'border:1px solid {st["border"]};border-radius:6px;overflow-x:auto;'
                f'font-family:Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.65;color:{st["heading"]};">'
                f'<code style="font-family:Menlo,Monaco,Consolas,monospace;font-size:13px;color:{st["heading"]};">{code_esc}</code></pre>'
            )
            continue

        # Horizontal rule
        if re.match(r"^[-*_]{3,}$", s):
            out.append(
                f'<section style="padding:0 16px;"><section style="height:1px;background-color:{st["border"]};margin:32px 0;"><br></section></section>'
            )
            i += 1
            continue

        # Headings
        hm = re.match(r"^(#{1,4})\s+(.+)$", s)
        if hm:
            lvl = len(hm.group(1))
            htxt = hm.group(2).strip()
            if lvl == 1 and not h1_seen:
                h1_seen = True
                title = htxt
                if keep_h1:
                    out.append(
                        f'<h1 style="margin:16px 0 22px;padding:0 16px;font-family:{st["serif"]};font-size:22px;'
                        f'font-weight:700;color:{st["heading"]};line-height:1.45;">{_inline_md(htxt, st)}</h1>'
                    )
                i += 1
                continue
            if lvl <= 2:
                out.append(
                    f'<section style="margin:36px 0 20px;padding:0 16px;">'
                    f'<h2 style="font-family:{st["serif"]};font-size:19px;font-weight:700;color:{st["heading"]};'
                    f'margin:0 0 10px;letter-spacing:0.4px;line-height:1.5;">{_inline_md(htxt, st)}</h2>'
                    f'<section style="width:40px;height:2px;background-color:{st["accent"]};"><br></section></section>'
                )
            else:
                out.append(
                    f'<h3 style="margin:26px 0 14px;padding:0 16px;font-family:{st["font"]};font-size:16px;'
                    f'font-weight:700;color:{st["accent"]};line-height:1.65;">{_inline_md(htxt, st)}</h3>'
                )
            i += 1
            continue

        # Blockquote
        if s.startswith(">"):
            q_lines = []
            while i < n and lines[i].strip().startswith(">"):
                q_lines.append(re.sub(r"^>\s?", "", lines[i].strip()))
                i += 1
            q_ps = "".join(
                f'<p style="margin:0 0 8px;font-family:{st["font"]};font-size:14.5px;line-height:1.82;color:{st["text"]};">{_inline_md(ql, st)}</p>'
                for ql in q_lines if ql.strip()
            )
            if q_ps:
                out.append(
                    f'<section style="margin:14px 16px 22px;padding:16px 18px;border-left:2px solid {st["accent"]};background-color:{st["quote_bg"]};">{q_ps}</section>'
                )
            continue

        # Unordered list
        if re.match(r"^[-*•]\s+", s):
            items = []
            while i < n and re.match(r"^[-*•]\s+", lines[i].strip()):
                items.append(re.sub(r"^[-*•]\s+", "", lines[i].strip()))
                i += 1
            li_html = "".join(
                f'<li style="margin:0 0 10px;font-family:{st["font"]};font-size:{st["font_size"]};line-height:{st["line_height"]};color:{st["text"]};">{_inline_md(it, st)}</li>'
                for it in items
            )
            out.append(f'<ul style="margin:0 0 20px;padding:0 16px 0 36px;color:{st["text"]};">{li_html}</ul>')
            continue

        # Ordered list (preserve explicit start number across blank lines)
        om = re.match(r"^(\d+)[.)]\s+", s)
        if om:
            start_num = int(om.group(1))
            items = []
            while i < n and re.match(r"^\d+[.)]\s+", lines[i].strip()):
                items.append(re.sub(r"^\d+[.)]\s+", "", lines[i].strip()))
                i += 1
            li_html = "".join(
                f'<li style="margin:0 0 10px;font-family:{st["font"]};font-size:{st["font_size"]};line-height:{st["line_height"]};color:{st["text"]};">{_inline_md(it, st)}</li>'
                for it in items
            )
            start_attr = f' start="{start_num}"' if start_num != 1 else ""
            out.append(f'<ol{start_attr} style="margin:0 0 20px;padding:0 16px 0 36px;color:{st["text"]};">{li_html}</ol>')
            continue

        # Image placeholder ![alt](...)
        im = re.match(r"^!\[([^\]]*)\]\(([^)]+)\)$", s)
        if im:
            alt = im.group(1).strip() or "配图"
            out.append(
                f'<p style="margin:16px 16px 20px;padding:10px 14px;background-color:{st["quote_bg"]};border:1px dashed {st["border"]};'
                f'font-family:{st["font"]};font-size:13.5px;color:{st["muted"]};text-align:center;">[图片：{html_lib.escape(alt)}]</p>'
            )
            i += 1
            continue

        # Normal paragraph (merge adjacent non-special lines)
        para_lines = [s]
        i += 1
        while i < n:
            nx = lines[i].strip()
            if (
                not nx
                or nx.startswith("#")
                or nx.startswith(">")
                or nx.startswith("```")
                or re.match(r"^[-*•]\s+", nx)
                or re.match(r"^\d+[.)]\s+", nx)
                or re.match(r"^[-*_]{3,}$", nx)
            ):
                break
            para_lines.append(nx)
            i += 1
        joined = " ".join(para_lines).strip()
        out.append(f'<p style="{p_style}">{_inline_md(joined, st)}</p>')

    body_html = (
        f'<section style="max-width:677px;margin:0 auto;background-color:#FFFFFF;'
        f'font-family:{st["font"]};color:{st["text"]};line-height:{st["line_height"]};'
        f'letter-spacing:0.3px;padding:12px 0;">{"".join(out)}</section>'
    )
    return title, body_html


def _match_cover_for_stem(stem: str, covers: List[str]) -> str:
    clean_stem = re.sub(r"^\d{4}-\d{2}-\d{2}-", "", stem).lower()
    date_prefix = stem[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", stem) else ""
    # Prefer 2.35:1 公众号封面 (not 3比4竖封面) matching keywords or date
    scored: List[Tuple[int, str]] = []
    for c in covers:
        cl = c.lower()
        score = 0
        if "公众号封面" in c and not c.startswith("3比4"):
            score += 2
        if date_prefix and date_prefix in c:
            score += 6
        for kw in ("年终信", "一封信", "年度复盘", "11月复盘", "25岁", "港卡", "deepseek"):
            if kw in clean_stem and kw in cl:
                score += 10
        if score >= 6:
            scored.append((score, c))
    scored.sort(key=lambda x: (-x[0], x[1]))
    return scored[0][1] if scored else ""


def _match_html_for_stem(stem: str, htmls: List[str]) -> str:
    date_prefix = stem[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", stem) else ""
    for hf in htmls:
        if hf.endswith("_预览.html"):
            continue
        if stem in hf or (date_prefix and date_prefix in hf):
            return hf
    return ""


def list_articles(data_root: Path) -> Dict[str, Any]:
    aroot = articles_root(data_root)
    cdir = _cover_dir(aroot)
    hdir = _html_dir(aroot)
    meta_all = _load_meta(data_root)

    covers = sorted(
        [p.name for p in cdir.iterdir() if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")],
        key=lambda name: (cdir / name).stat().st_mtime,
        reverse=True,
    )
    htmls = sorted(
        [p.name for p in hdir.iterdir() if p.is_file() and p.suffix.lower() == ".html"],
        key=lambda name: (hdir / name).stat().st_mtime,
        reverse=True,
    )

    def _scan(stage: str) -> List[Dict[str, Any]]:
        sdir = _stage_dir(aroot, stage)
        rows = []
        for p in sorted(sdir.glob("*.md"), key=lambda x: x.stat().st_mtime, reverse=True):
            if p.name.startswith("_") or p.name.startswith("."):
                continue
            try:
                raw = p.read_text(encoding="utf-8")
            except OSError:
                continue
            aid = f"{stage}:{p.name}"
            m = meta_all.get(aid) or {}
            fm, body = _strip_frontmatter(raw)
            title = str(m.get("title") or _extract_title(raw, p.stem))
            channel = _infer_channel(p.stem, fm, raw, str(m.get("channel") or ""))
            cov = str(m.get("cover_name") or "").strip()
            if not cov or not (cdir / cov).is_file():
                cov = _match_cover_for_stem(p.stem, covers)
            hfile = str(m.get("html_file") or "").strip()
            if not hfile or not (hdir / hfile).is_file():
                hfile = _match_html_for_stem(p.stem, htmls)
            words = len(re.sub(r"\s+", "", body))
            mtime_str = datetime.datetime.fromtimestamp(p.stat().st_mtime, tz=TZ_CST).strftime("%Y-%m-%d %H:%M")
            rows.append({
                "id": aid,
                "stage": stage,
                "folder": STAGE_FOLDERS.get(stage, "02_待发"),
                "stage_label": STAGE_STATUS_LABEL.get(stage, "待发"),
                "filename": p.name,
                "stem": p.stem,
                "title": title,
                "channel": channel,
                "channel_label": CHANNEL_META.get(channel, CHANNEL_META["gzh"])["name"],
                "word_count": words,
                "updated_at": mtime_str,
                "cover_name": cov,
                "cover_url": f"/api/media/article-cover/{cov}" if cov else "",
                "html_file": hfile,
                "style": str(m.get("style") or "zen"),
                "scheduled_at": str(m.get("scheduled_at") or ""),
                "scheduled_platforms": m.get("scheduled_platforms") or [],
            })
        return rows

    return {
        "root": str(aroot),
        "drafts": _scan("draft"),
        "scheduled": _scan("scheduled"),
        "published": _scan("published"),
        "channels": list(CHANNEL_META.values()),
        "covers": [{"name": c, "url": f"/api/media/article-cover/{c}"} for c in covers],
        "styles": [{"id": s["id"], "name": s["name"], "desc": s["desc"]} for s in WECHAT_STYLES.values()],
    }


def _resolve_md(data_root: Path, stage: str, filename: str) -> Path:
    if "/" in filename or "\\" in filename or filename in ("", ".", "..") or not filename.endswith(".md"):
        raise ValueError("非法文章文件名")
    sdir = _stage_dir(articles_root(data_root), stage)
    target = (sdir / filename).resolve()
    if not is_relative_to(target, sdir.resolve()):
        raise ValueError("路径越界")
    return target


def read_article(data_root: Path, stage: str, filename: str, style: Optional[str] = None) -> Dict[str, Any]:
    target = _resolve_md(data_root, stage, filename)
    if not target.is_file():
        raise FileNotFoundError("未找到文章文件")
    raw = target.read_text(encoding="utf-8")
    aroot = articles_root(data_root)
    cdir = _cover_dir(aroot)
    meta_all = _load_meta(data_root)
    aid = f"{stage}:{filename}"
    m = meta_all.get(aid) or {}
    raw_fm, fm, body = _split_frontmatter(raw)
    use_style = style or str(m.get("style") or "zen")
    if use_style not in WECHAT_STYLES:
        use_style = "zen"
    h1_title, html_body = render_wechat_html(raw, style_id=use_style)
    title = str(m.get("title") or _extract_title(raw, target.stem) or h1_title)
    channel = _infer_channel(target.stem, fm, raw, str(m.get("channel") or ""))
    covers = [p.name for p in cdir.iterdir() if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")]
    cov = str(m.get("cover_name") or "").strip()
    if not cov or not (cdir / cov).is_file():
        cov = _match_cover_for_stem(target.stem, covers)
    # Never force-stuff article prose into Twitter sync copy; default empty unless explicitly saved
    x_copy = str(m.get("x_copy") or "").strip()
    summary = str(m.get("summary") or "").strip()
    return {
        "id": aid,
        "stage": stage,
        "folder": STAGE_FOLDERS.get(stage, "02_待发"),
        "stage_label": STAGE_STATUS_LABEL.get(stage, "待发"),
        "filename": filename,
        "stem": target.stem,
        "path": str(target),
        "title": title,
        "channel": channel,
        "channel_label": CHANNEL_META.get(channel, CHANNEL_META["gzh"])["name"],
        "has_frontmatter": bool(raw_fm),
        "content": body.lstrip("\n"),
        "word_count": len(re.sub(r"\s+", "", body)),
        "style": use_style,
        "html": html_body,
        "html_file": str(m.get("html_file") or ""),
        "cover_name": cov,
        "cover_url": f"/api/media/article-cover/{cov}" if cov else "",
        "summary": summary,
        "x_copy": x_copy,
        "x_copy_suggested": _derive_x_copy(raw, title),
        "scheduled_at": str(m.get("scheduled_at") or ""),
        "scheduled_platforms": m.get("scheduled_platforms") or [],
    }


def save_article(
    data_root: Path,
    stage: str,
    filename: str,
    content: Optional[str] = None,
    title: Optional[str] = None,
    channel: Optional[str] = None,
    style: Optional[str] = None,
    cover_name: Optional[str] = None,
    summary: Optional[str] = None,
    x_copy: Optional[str] = None,
    scheduled_at: Optional[str] = None,
    scheduled_platforms: Optional[List[str]] = None,
    export_html: bool = False,
) -> Dict[str, Any]:
    target = _resolve_md(data_root, stage, filename)
    if not target.is_file():
        raise FileNotFoundError("未找到文章文件")
    old_raw = target.read_text(encoding="utf-8")
    old_fm_raw, _, old_body = _split_frontmatter(old_raw)
    clean_title = str(title).strip() if title is not None else None
    should_write_md = content is not None or bool(clean_title)
    if should_write_md:
        if content is not None:
            cand_raw = str(content)
            if cand_raw.lstrip().startswith("---"):
                cur_fm, _, cur_body = _split_frontmatter(cand_raw)
            else:
                cur_fm, cur_body = old_fm_raw, cand_raw
        else:
            cur_fm, cur_body = old_fm_raw, old_body
        new_text = _sync_title_and_status_in_md(
            cur_fm,
            cur_body,
            new_title=clean_title or None,
            new_status=STAGE_STATUS_LABEL.get(stage),
        )
        tmp = target.with_suffix(".md.tmp")
        tmp.write_text(new_text, encoding="utf-8")
        tmp.replace(target)
    raw = target.read_text(encoding="utf-8")
    meta_all = _load_meta(data_root)
    aid = f"{stage}:{filename}"
    m = dict(meta_all.get(aid) or {})
    if clean_title is not None:
        m["title"] = clean_title
    if channel is not None and channel in CHANNEL_META:
        m["channel"] = channel
    if style is not None and style in WECHAT_STYLES:
        m["style"] = style
    if cover_name is not None:
        m["cover_name"] = str(cover_name).strip()
    if summary is not None:
        m["summary"] = str(summary)
    if x_copy is not None:
        m["x_copy"] = str(x_copy)
    if scheduled_at is not None:
        m["scheduled_at"] = str(scheduled_at).strip()
    if scheduled_platforms is not None:
        m["scheduled_platforms"] = [str(p) for p in scheduled_platforms if p in ("gzh", "x")]

    use_style = str(m.get("style") or "zen")
    _, html_body = render_wechat_html(raw, style_id=use_style)
    if export_html:
        st_cfg = WECHAT_STYLES.get(use_style) or WECHAT_STYLES["zen"]
        hdir = _html_dir(articles_root(data_root))
        hname = f"{target.stem}_排版_{st_cfg['file_tag']}.html"
        hpath = hdir / hname
        full_doc = (
            f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{html_lib.escape(m.get("title") or _extract_title(raw, target.stem))}</title></head>'
            f'<body style="margin:0;padding:24px 16px;background-color:#FFFFFF;">{html_body}</body></html>'
        )
        htmp = hpath.with_suffix(".html.tmp")
        htmp.write_text(full_doc, encoding="utf-8")
        htmp.replace(hpath)
        m["html_file"] = hname

    m["updated_at"] = now()
    meta_all[aid] = m
    _save_meta(data_root, meta_all)
    return read_article(data_root, stage, filename, style=use_style)


def create_article(data_root: Path, title: str, initial_body: str = "", channel: str = "gzh") -> Dict[str, Any]:
    clean_title = str(title or "").strip()
    if not clean_title:
        raise ValueError("文章标题不能为空")
    ch = channel if channel in ("gzh", "x", "xhs_dy") else "gzh"
    today = datetime.datetime.now(TZ_CST).strftime("%Y-%m-%d")
    safe = re.sub(r'[\\/:*?"<>|\r\n]+', "-", clean_title).strip(".- ")[:48] or "新文章"
    sdir = _stage_dir(articles_root(data_root), "draft")
    fname = f"{today}-{safe}.md"
    idx = 2
    while (sdir / fname).exists():
        fname = f"{today}-{safe}-{idx}.md"
        idx += 1
    plat_tag = {"gzh": "公众号", "x": "Twitter", "xhs_dy": "小红书抖音图文"}[ch]
    body = initial_body.strip() if initial_body else ""
    md = (
        f"---\n"
        f"title: {clean_title}\n"
        f"platform:\n  - {plat_tag}\n"
        f"created: {today}\n"
        f"status: 待发\n"
        f"---\n\n"
        f"# {clean_title}\n\n{body}\n"
    )
    (sdir / fname).write_text(md, encoding="utf-8")
    meta_all = _load_meta(data_root)
    aid = f"draft:{fname}"
    meta_all[aid] = {
        "title": clean_title,
        "channel": ch,
        "style": "zen",
        "x_copy": "",
        "updated_at": now(),
    }
    _save_meta(data_root, meta_all)
    return read_article(data_root, "draft", fname)


def move_article_stage(
    data_root: Path,
    from_stage: str,
    filename: str,
    to_stage: str,
    scheduled_at: Optional[str] = None,
    scheduled_platforms: Optional[List[str]] = None,
) -> Dict[str, Any]:
    if to_stage not in STAGE_FOLDERS:
        raise ValueError(f"不支持的目标状态：{to_stage}")
    src = _resolve_md(data_root, from_stage, filename)
    if not src.is_file():
        raise FileNotFoundError(f"未找到文章：{filename}")
    if from_stage == to_stage:
        return save_article(
            data_root,
            from_stage,
            filename,
            scheduled_at=scheduled_at,
            scheduled_platforms=scheduled_platforms,
        )

    # Sync frontmatter status before moving
    raw = src.read_text(encoding="utf-8")
    raw_fm, _, body = _split_frontmatter(raw)
    if raw_fm:
        updated_raw = _sync_title_and_status_in_md(raw_fm, body, new_status=STAGE_STATUS_LABEL[to_stage])
        src.write_text(updated_raw, encoding="utf-8")

    dest_dir = _stage_dir(articles_root(data_root), to_stage)
    dest = dest_dir / src.name
    if dest.exists():
        dest = dest_dir / f"{src.stem}-{datetime.datetime.now(TZ_CST).strftime('%H%M')}.md"
    shutil.move(str(src), str(dest))

    meta_all = _load_meta(data_root)
    old_id = f"{from_stage}:{filename}"
    new_id = f"{to_stage}:{dest.name}"
    m = dict(meta_all.pop(old_id, {}) or {})
    if scheduled_at is not None:
        m["scheduled_at"] = str(scheduled_at).strip()
    elif to_stage == "draft":
        m["scheduled_at"] = ""
    if scheduled_platforms is not None:
        m["scheduled_platforms"] = [str(p) for p in scheduled_platforms if p in ("gzh", "x")]
    if to_stage == "published":
        m["archived_at"] = now()
    m["updated_at"] = now()
    meta_all[new_id] = m
    _save_meta(data_root, meta_all)

    if to_stage == "published":
        return {"ok": True, "filename": dest.name, "stage": "published", "folder": STAGE_FOLDERS["published"], "id": new_id}
    return read_article(data_root, to_stage, dest.name)


def archive_article(data_root: Path, filename: str, stage: str = "draft") -> Dict[str, Any]:
    use_stage = stage if stage in ("draft", "scheduled") else "draft"
    return move_article_stage(data_root, use_stage, filename, "published")


def _pick_cjk_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    candidates = [
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
    ] if bold else [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
    ]
    for fp in candidates:
        if os.path.isfile(fp):
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def generate_article_cover(
    data_root: Path,
    stage: str,
    filename: str,
    headline: str,
    subline: str = "",
    ratio: str = "gzh",
    theme: str = "zen",
) -> Dict[str, Any]:
    """Generate a clean minimalist editorial cover (2.35:1 公众号横封 or 3:4 竖封) directly into 06_公众号封面/."""
    target = _resolve_md(data_root, stage, filename)
    if not target.is_file():
        raise FileNotFoundError("未找到文章文件")
    text = str(headline or "").strip() or _extract_title(target.read_text(encoding="utf-8"), target.stem)
    sub = str(subline or "").strip()
    is_vert = ratio == "3x4"
    W, H = (900, 1200) if is_vert else (900, 383)

    palettes = {
        "zen": ("#FAF9F5", "#242926", "#4A5D52", "#7C857F"),
        "dark": ("#15181C", "#F8FAFC", "#E2B857", "#94A3B8"),
        "warm": ("#FBF6EE", "#231F20", "#B45309", "#78716C"),
    }
    bg_hex, fg_hex, acc_hex, mut_hex = palettes.get(theme, palettes["zen"])

    img = Image.new("RGB", (W, H), bg_hex)
    draw = ImageDraw.Draw(img)

    # Subtle frame + left sage accent bar
    pad = 54 if not is_vert else 72
    draw.rectangle([pad, pad, pad + 6, pad + (46 if not is_vert else 64)], fill=acc_hex)
    tag_font = _pick_cjk_font(22 if not is_vert else 28, bold=False)
    today_tag = f"奇奇向前冲 · {datetime.datetime.now(TZ_CST).strftime('%Y.%m.%d')}"
    draw.text((pad + 22, pad + (8 if not is_vert else 14)), today_tag, fill=mut_hex, font=tag_font)

    # Wrap headline cleanly (2 lines optimal)
    max_chars = 13 if not is_vert else 10
    lines: List[str] = []
    buf = ""
    for ch in text:
        if ch in "\r\n":
            if buf:
                lines.append(buf)
                buf = ""
            continue
        buf += ch
        if len(buf) >= max_chars:
            lines.append(buf)
            buf = ""
    if buf:
        lines.append(buf)
    lines = lines[:3] if is_vert else lines[:2]

    fsize = (56 if len(lines) <= 2 else 46) if not is_vert else (68 if len(lines) <= 2 else 58)
    hfont = _pick_cjk_font(fsize, bold=True)
    y_cur = (138 if len(lines) == 2 else 164) if not is_vert else 360
    line_step = int(fsize * 1.38)
    for ln in lines:
        draw.text((pad, y_cur), ln, fill=fg_hex, font=hfont)
        y_cur += line_step

    if sub:
        sfont = _pick_cjk_font(24 if not is_vert else 32, bold=False)
        draw.text((pad, y_cur + (14 if not is_vert else 28)), sub[:28], fill=acc_hex, font=sfont)

    # Subtle bottom rule
    draw.rectangle([pad, H - 34, W - pad, H - 32], fill=acc_hex)

    cdir = _cover_dir(articles_root(data_root))
    safe = re.sub(r'[\\/:*?"<>|\r\n]+', "-", target.stem)[:38]
    prefix = "3比4竖封面-" if is_vert else ""
    suffix = "" if is_vert else "-公众号封面"
    cname = f"{prefix}{safe}{suffix}.png"
    out_path = cdir / cname
    img.save(str(out_path), format="PNG", optimize=True)

    return save_article(data_root, stage, filename, cover_name=cname)


def resolve_cover_path(data_root: Path, cover_name: str) -> Path:
    if "/" in cover_name or "\\" in cover_name or cover_name in ("", ".", ".."):
        raise FileNotFoundError("invalid cover")
    cdir = _cover_dir(articles_root(data_root)).resolve()
    target = (cdir / cover_name).resolve()
    if not is_relative_to(target, cdir) or not target.is_file():
        raise FileNotFoundError("cover not found")
    return target


def prefill_article_browser(
    data_root: Path,
    stage: str,
    filename: str,
    platforms: List[str],
    scheduled_at: str = "",
) -> Dict[str, Any]:
    """Save schedule, move file into 03_已定时/ when scheduled, & open WeChat MP / X composer via ego-browser."""
    art = save_article(
        data_root,
        stage,
        filename,
        scheduled_at=scheduled_at,
        scheduled_platforms=platforms,
        export_html=True,
    )
    if scheduled_at and stage == "draft":
        art = move_article_stage(
            data_root,
            "draft",
            filename,
            "scheduled",
            scheduled_at=scheduled_at,
            scheduled_platforms=platforms,
        )
    script = Path(__file__).parent / "article_prefill.mjs"
    if not script.is_file():
        raise RuntimeError("缺少 app/article_prefill.mjs")
    payload = {
        "title": art["title"],
        "html": art["html"],
        "x_copy": art["x_copy"],
        "platforms": platforms,
        "scheduled_at": scheduled_at,
        "cover_path": str(resolve_cover_path(data_root, art["cover_name"])) if art.get("cover_name") else "",
    }
    tmp_in = Path(data_root).resolve() / ".ai" / "article_prefill_input.json"
    tmp_in.parent.mkdir(parents=True, exist_ok=True)
    tmp_in.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    # Run via ego-browser nodejs
    js_wrapper = f'process.env.ARTICLE_PREFILL_INPUT = {json.dumps(str(tmp_in))};\n' + script.read_text(encoding="utf-8")
    proc = subprocess.run(
        ["ego-browser", "nodejs"],
        input=js_wrapper,
        text=True,
        capture_output=True,
        timeout=65,
    )
    out = (proc.stdout or "") + "\n" + (proc.stderr or "")
    res_obj = {"ok": proc.returncode == 0, "results": [], "raw": out[-1200:]}
    for line in out.splitlines():
        if line.startswith("PREFILL_JSON:"):
            try:
                res_obj = json.loads(line[len("PREFILL_JSON:"):])
            except Exception:
                pass
    return res_obj
