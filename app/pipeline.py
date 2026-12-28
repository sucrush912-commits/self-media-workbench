#!/usr/bin/env python3
"""Production & publish delivery pipeline for SelfMediaWorkbench."""
import datetime
import json
import os
import random
import re
import shutil
import struct
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import classifier
import dissect
import metrics
import paths
from library import CST, original_title

FEISHU_CHAT_ID = os.environ.get("WORKBENCH_FEISHU_CHAT_ID", "").strip()
LARK_CLI = paths.find_bin("lark-cli", "WORKBENCH_LARK_CLI")
PUBLISH_PREFILL_SCRIPT = Path(__file__).resolve().parent / "publish_prefill.mjs"
VERIFY_SCHEDULED_SCRIPT = Path(__file__).resolve().parent / "verify_scheduled.mjs"
PUBLISH_PLATFORMS = (("xhs", "小红书"), ("dy", "抖音"), ("wx", "视频号"), ("bili", "B站"))
VALID_PUBLISH_PLATFORMS = frozenset(k for k, _ in PUBLISH_PLATFORMS)

STAGE_DIRS = {
    "producing": "生产中",
    "ready": "生产中",
    "published": "已发布",
}
VALID_TEMPLATES = ("M1", "M2", "M3", "M4", "M5", "待标注")
EPISODE_RE = re.compile(r"^视频(\d+)-(?:(\d{2}\.\d{2})-)?(.+)$")


def _clean_folder_title(title: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n]+', "", str(title or "")).strip()
    s = re.sub(r"\s+", "", s)
    return s[:28] or "未命名选题"


def _parse_episode_folder(name: str) -> Optional[Tuple[int, str, str]]:
    m = EPISODE_RE.match(name)
    if not m:
        return None
    return int(m.group(1)), m.group(2) or "", m.group(3)


def _cst_today() -> datetime.date:
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()


def _parse_mmdd_near(mmdd: str, ref_date: datetime.date) -> Optional[datetime.date]:
    parts = mmdd.split(".")
    if len(parts) != 2:
        return None
    try:
        month, day = int(parts[0]), int(parts[1])
    except ValueError:
        return None
    cands: List[datetime.date] = []
    for y in (ref_date.year - 1, ref_date.year, ref_date.year + 1):
        try:
            cands.append(datetime.date(y, month, day))
        except ValueError:
            continue
    return min(cands, key=lambda d: abs((d - ref_date).days)) if cands else None


def _normalize_expected_date(raw: Optional[str], default_date: datetime.date) -> datetime.date:
    s = str(raw or "").strip()
    if not s:
        return default_date
    s = s.replace("/", "-").replace(".", "-")
    m_full = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_full:
        try:
            return datetime.date(int(m_full.group(1)), int(m_full.group(2)), int(m_full.group(3)))
        except ValueError as e:
            raise ValueError(f"预计发布日期无效：{raw}") from e
    m_short = re.fullmatch(r"(\d{1,2})-(\d{1,2})", s)
    if m_short:
        d = _parse_mmdd_near(f"{int(m_short.group(1)):02d}.{int(m_short.group(2)):02d}", default_date)
        if d:
            return d
    raise ValueError(f"预计发布日期格式需为 YYYY-MM-DD 或 MM.DD：{raw}")


def default_expected_publish_date(data_root: Path) -> str:
    """Infer next daily expected publish date from existing episodes & registry."""
    today = _cst_today()
    proj = metrics.project_dir(data_root)
    reg_map = _load_registry_map(proj)
    max_date: Optional[datetime.date] = None

    def _consider(d: Optional[datetime.date]) -> None:
        nonlocal max_date
        if d and (max_date is None or d > max_date):
            max_date = d

    for v in reg_map.values():
        pd = str(v.get("publish_date") or "").strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", pd):
            try:
                _consider(datetime.date.fromisoformat(pd))
            except ValueError:
                pass

    for dirname in STAGE_DIRS.values():
        base = proj / dirname
        if not base.is_dir():
            continue
        for entry in base.iterdir():
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            parsed = _parse_episode_folder(entry.name)
            st_meta = _read_status_meta(entry)
            exp = str(st_meta.get("expected_publish_date") or "").strip()
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", exp):
                try:
                    _consider(datetime.date.fromisoformat(exp))
                except ValueError:
                    pass
            elif parsed:
                _consider(_parse_mmdd_near(parsed[1], today))

    if max_date is None:
        return today.isoformat()
    next_d = max(today, max_date + datetime.timedelta(days=1))
    return next_d.isoformat()


def _read_image_size(path: Path) -> Optional[Tuple[int, int]]:
    """Read (width, height) from PNG/JPEG/WebP file headers without external deps."""
    try:
        with path.open("rb") as fh:
            data = fh.read(65536)
    except OSError:
        return None
    if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    if len(data) >= 30 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = 1 + int.from_bytes(data[24:27], "little")
            h = 1 + int.from_bytes(data[27:30], "little")
            return (w, h)
        if chunk == b"VP8L" and len(data) >= 25:
            b = int.from_bytes(data[21:25], "little")
            return ((b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1)
        if chunk == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
            w, h = struct.unpack("<HH", data[26:30])
            return (w & 0x3FFF, h & 0x3FFF)
    if len(data) >= 4 and data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return (w, h)
            if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            if i + 4 >= len(data):
                break
            seg_len = struct.unpack(">H", data[i + 2:i + 4])[0]
            if seg_len < 2:
                break
            i += 2 + seg_len
    return None


def _classify_cover_ratio(p: Path) -> Optional[str]:
    n = p.name.lower()
    if any(k in n for k in ("16x9", "16×9", "16_9", "16比9")):
        return "16x9"
    if any(k in n for k in ("4x3", "4×3", "4_3", "4比3")):
        return "4x3"
    if any(k in n for k in ("3x4", "3×4", "3_4", "3比4", "竖版", "竖屏")):
        return "3x4"
    dims = _read_image_size(p)
    if dims and dims[0] > 0 and dims[1] > 0:
        r = dims[0] / dims[1]
        if r >= 1.55:
            return "16x9"
        if 1.15 <= r <= 1.55:
            return "4x3"
        if r <= 0.9:
            return "3x4"
    if "封面" in p.name:
        return "3x4"
    return None


def _extract_cover_options_from_md(txt: str) -> List[str]:
    """Extract all cover copy options (1./2./3. choices or single bullet block) from 策划方案.md."""
    m_sec = re.search(r"(?:^|\n)##\s*[^\n]*封面[^\n]*\n+([\s\S]*?)(?=\n##\s|\n---|\Z)", txt)
    scope = m_sec.group(1) if m_sec else txt
    m_copy = re.search(r"(?:^|\n)[ \t]*[-*]?\s*\*?\*?文案[^\n]*[：:][^\n]*\n+((?:[ \t]+[-*\d].*\n?)+)", scope)
    if not m_copy:
        return []
    item_lines = [ln.strip() for ln in m_copy.group(1).splitlines() if ln.strip()]
    if not item_lines:
        return []
    if re.match(r"^\d+\.", item_lines[0]):
        opts: List[str] = []
        for ln in item_lines:
            if not re.match(r"^\d+\.", ln):
                continue
            m_main = re.search(r"[：:]\s*(.+)$", ln)
            raw = m_main.group(1) if m_main else ln
            bt = [s.strip() for s in re.findall(r"`([^`]+)`", raw) if s.strip()]
            text = "\n".join(bt) if bt else re.sub(r"\*+", "", raw).strip()
            if text:
                opts.append(text)
        return opts
    out_lines: List[str] = []
    for ln in item_lines:
        body = re.sub(r"^\s*[-*]\s*", "", ln).strip()
        bt = [s.strip() for s in re.findall(r"`([^`]+)`", body) if s.strip()]
        if bt:
            out_lines.extend(bt)
        else:
            cleaned = re.sub(r"（[^）]*）|\([^)]*\)|\*+", "", body).strip()
            if cleaned:
                out_lines.append(cleaned)
    return ["\n".join(out_lines)] if out_lines else []


def _extract_cover_title_from_md(txt: str) -> str:
    """Extract editable cover headline copy from 策划方案.md (canonical block first, then first option)."""
    m_canon = re.search(
        r"(?:^|\n)[ \t]*[-*]?\s*\*?\*?封面文案[^\n]*[：:][^\n]*\n+((?:[ \t]*>[^\n]*(?:\n|$))+)",
        txt,
    )
    if m_canon:
        lines = [re.sub(r"^\s*>\s?", "", ln).strip().strip("`") for ln in m_canon.group(1).splitlines()]
        lines = [ln for ln in lines if ln]
        if lines:
            return "\n".join(lines)
    opts = _extract_cover_options_from_md(txt)
    return opts[0] if opts else ""


def _extract_publish_meta(folder: Path) -> Dict[str, Any]:
    """Extract publish title, optional body text, hashtags, cover_title, and cover_options from episode docs."""
    title = ""
    body = ""
    hashtags = ""
    cover_title = ""
    cover_options: List[str] = []
    plan_file = ""
    for candidate in ("策划方案.md", "文案与标题.md", "发布文案.md", "立项记录.md"):
        p = folder / candidate
        if not p.is_file():
            continue
        plan_file = candidate
        txt = p.read_text(encoding="utf-8", errors="ignore")
        if not cover_options:
            cover_options = _extract_cover_options_from_md(txt)
        if not cover_title:
            cover_title = _extract_cover_title_from_md(txt)

        m_title = re.search(r"发布标题[^\n]*\n+\s*>\s*`?([^`\n]+)`?", txt)
        if not m_title:
            m_title = re.search(r"(?:^|\n)\s*[-*]?\s*\*?\*?(?:发布标题|小红书标题|主标题)\*?\*?[：:]\s*`?([^`\n]+)`?", txt)
        if not m_title:
            m_title = re.search(r"(?:^|\n)##\s*(?:\d+\.\s*)?(?:发布)?标题[^\n]*\n+(?:>\s*)?([^\n#]+)", txt)
        if m_title:
            title = m_title.group(1).strip().strip("`")

        # Body extraction (supports single-line or multi-line blockquote, or ## 正文 section)
        m_body_bq = re.search(
            r"(?:^|\n)[ \t]*[-*]?\s*\*?\*?发布正文\*?\*?[：:][^\n]*\n+((?:[ \t]*>[^\n]*(?:\n|$))+)",
            txt,
        )
        if m_body_bq:
            bq_lines = [re.sub(r"^\s*>\s?", "", ln) for ln in m_body_bq.group(1).splitlines()]
            raw_b = "\n".join(bq_lines).strip()
            plain_b = re.sub(r"\*+", "", raw_b).strip()
            if plain_b.startswith(("留空", "无正文")):
                body = ""
            else:
                body = re.sub(r"\*+", "", bq_lines[0]).strip() if len(bq_lines) == 1 else raw_b
        else:
            m_body_sec = re.search(r"(?:^|\n)##\s*(?:\d+\.\s*)?(?:发布)?正文[^\n]*\n+([\s\S]*?)(?=\n##\s|$)", txt)
            if m_body_sec:
                kept = []
                for ln in m_body_sec.group(1).splitlines():
                    s = ln.strip()
                    if s.startswith("（首评") or s.startswith("(首评") or s.startswith("> 留空") or s.startswith("留空"):
                        continue
                    if s.startswith("#") and s.count("#") >= 2:
                        continue
                    kept.append(ln.rstrip())
                body = "\n".join(kept).strip()

        m_tags = re.search(r"话题[^\n]*\n+\s*>\s*`?(#[^`\n]+)`?", txt)
        if not m_tags:
            m_tags = re.search(r"(?:^|\n)\s*[-*]?\s*\*?\*?(?:发布话题|话题|标签)\*?\*?[：:]\s*`?(#[^`\n]+)`?", txt)
        if not m_tags:
            m_tags = re.search(r"(?:^|\n)(#\S+(?:\s+#\S+)+)\s*$", txt, re.M)
        if m_tags:
            hashtags = m_tags.group(1).strip().strip("`")
        if title or hashtags or body:
            break
    return {"title": title, "body": body, "hashtags": hashtags, "cover_title": cover_title, "cover_options": cover_options, "plan_file": plan_file}


def _meta_sync_record_path(data_root: Path) -> Path:
    return data_root / ".ai" / "wb_meta_sync.json"


def _record_meta_sync(data_root: Path, file_path: Path) -> None:
    mtime = file_path.stat().st_mtime
    rec_path = _meta_sync_record_path(data_root)
    rec_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        cur = json.loads(rec_path.read_text(encoding="utf-8")) if rec_path.is_file() else {}
    except Exception:
        cur = {}
    cur[str(file_path.resolve())] = mtime
    tmp = rec_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(rec_path)
    # 同步记在期夹内部 .workbench_status.json，在 生产中/ 内切状态并在归档至 已发布/ 后保留记录
    folder = file_path.parent
    st = _read_status_meta(folder)
    synced = st.setdefault("synced_files", {})
    synced[file_path.name] = mtime
    _write_status_meta(folder, st)


def _is_workbench_meta_sync(data_root: Optional[Path], file_path: Path) -> bool:
    try:
        mtime = file_path.stat().st_mtime
    except OSError:
        return False
    st = _read_status_meta(file_path.parent)
    synced = st.get("synced_files") if isinstance(st.get("synced_files"), dict) else {}
    rec_local = synced.get(file_path.name)
    if rec_local is not None and abs(float(rec_local) - mtime) < 0.01:
        return True
    if not data_root:
        return False
    rec_path = _meta_sync_record_path(data_root)
    if not rec_path.is_file():
        return False
    try:
        cur = json.loads(rec_path.read_text(encoding="utf-8"))
        recorded_mtime = cur.get(str(file_path.resolve()))
        return recorded_mtime is not None and abs(float(recorded_mtime) - mtime) < 0.01
    except Exception:
        return False


def _format_bq_val(text: str, empty_placeholder: str) -> str:
    clean_t = str(text or "").strip()
    if not clean_t:
        return f"  > {empty_placeholder}"
    return "\n".join(f"  > {ln}" for ln in clean_t.splitlines())


def _apply_cover_title_to_markdown(txt: str, cover_title: str) -> str:
    """Persist editable cover headline copy into the ## 封面 section (preserving fallback choices)."""
    clean_lines = [ln.strip() for ln in str(cover_title or "").splitlines() if ln.strip()]
    block_body = _format_bq_val("\n".join(clean_lines), "待定")
    new_block = f"- **封面文案（工作台定稿）**：\n{block_body}\n"

    p_canon = re.compile(r"(?:^|\n)([ \t]*[-*]?\s*\*?\*?封面文案[^\n]*[：:][^\n]*\n+)((?:[ \t]*>[^\n]*(?:\n|$))+)")
    m_c = p_canon.search(txt)
    if m_c:
        return txt[:m_c.start(1)] + new_block + txt[m_c.end(2):]

    p_sec = re.compile(r"((?:^|\n)##\s*[^\n]*封面[^\n]*\n+)")
    m_s = p_sec.search(txt)
    if m_s:
        return txt[:m_s.end(1)] + new_block + "\n" + txt[m_s.end(1):]

    sep = "\n\n---\n\n" if txt.strip() else ""
    return txt.rstrip() + sep + "## 封面设计方案\n\n" + new_block


def _apply_publish_meta_to_markdown(txt: str, pub_title: str, pub_body: str, pub_tags: str, cover_title: Optional[str] = None) -> str:
    """Update publish title/body/hashtags in-place across episode Markdown formats."""
    out = txt
    title_val = f"`{pub_title}`" if pub_title and "`" not in pub_title else pub_title
    tags_val = f"`{pub_tags}`" if pub_tags and "`" not in pub_tags else (pub_tags or "留空")
    body_bq = _format_bq_val(pub_body, "**留空（不写正文）**")

    # 1. Title
    title_done = False
    p_title_bq = re.compile(r"([ \t]*[-*]?\s*\*?\*?发布标题[^\n]*\n+)([ \t]*>\s*[^\n]+)")
    if p_title_bq.search(out):
        out = p_title_bq.sub(lambda m: f"{m.group(1)}  > {title_val}", out, count=1)
        title_done = True
    else:
        p_title_inline = re.compile(r"((?:^|\n)[ \t]*[-*]?\s*\*?\*?(?:发布标题|小红书标题|主标题)\*?\*?[：:][ \t]*)([^\n]+)")
        if p_title_inline.search(out):
            out = p_title_inline.sub(lambda m: f"{m.group(1)}{title_val}", out, count=1)
            title_done = True
        else:
            p_title_sec = re.compile(r"((?:^|\n)##\s*(?:\d+\.\s*)?(?:发布)?标题[^\n]*\n+)([^\n#]+)")
            if p_title_sec.search(out):
                out = p_title_sec.sub(lambda m: f"{m.group(1)}{pub_title}", out, count=1)
                title_done = True

    # 2. Body
    body_done = False
    p_body_bq = re.compile(r"((?:^|\n)[ \t]*[-*]?\s*\*?\*?发布正文\*?\*?[：:][^\n]*\n+)((?:[ \t]*>[^\n]*(?:\n|$))+)")
    m_pbq = p_body_bq.search(out)
    if m_pbq:
        cur_bq_plain = re.sub(r"\*+", "", re.sub(r"^\s*>\s?", "", m_pbq.group(2), flags=re.M)).strip()
        if not pub_body and cur_bq_plain.startswith(("留空", "无正文")):
            body_done = True
        else:
            out = p_body_bq.sub(lambda m: f"{m.group(1)}{body_bq}\n", out, count=1)
            body_done = True
    else:
        p_body_sec = re.compile(r"((?:^|\n)##\s*(?:\d+\.\s*)?(?:发布)?正文[^\n]*\n+)([\s\S]*?)(?=\n##\s|$)")
        m_sec = p_body_sec.search(out)
        if m_sec:
            trailing = []
            for ln in m_sec.group(2).splitlines():
                s = ln.strip()
                if (s.startswith("#") and s.count("#") >= 2) or s.startswith("（首评") or s.startswith("(首评"):
                    trailing.append(ln)
            parts = []
            if pub_body:
                parts.append(pub_body)
            if trailing:
                parts.append("\n".join(trailing))
            rep = ("\n\n".join(parts).rstrip() + "\n") if parts else ""
            out = out[:m_sec.start(2)] + rep + out[m_sec.end(2):]
            body_done = True

    # 3. Hashtags
    tags_done = False
    p_tags_bq = re.compile(r"((?:^|\n)[ \t]*[-*]?\s*\*?\*?(?:发布)?话题[^\n]*\n+)([ \t]*>\s*[^\n]+)")
    if p_tags_bq.search(out):
        out = p_tags_bq.sub(lambda m: f"{m.group(1)}  > {tags_val}", out, count=1)
        tags_done = True
    else:
        p_tags_inline = re.compile(r"((?:^|\n)[ \t]*[-*]?\s*\*?\*?(?:发布话题|话题|标签)\*?\*?[：:][ \t]*)(`?#[^`\n]+`?)")
        if p_tags_inline.search(out):
            out = p_tags_inline.sub(lambda m: f"{m.group(1)}{tags_val}", out, count=1)
            tags_done = True
        else:
            p_tags_sec = re.compile(r"((?:^|\n)##\s*(?:\d+\.\s*)?(?:发布)?话题[^\n]*\n+)([^\n#][^\n]*|#[^\n]+)")
            if p_tags_sec.search(out):
                out = p_tags_sec.sub(lambda m: f"{m.group(1)}{pub_tags}", out, count=1)
                tags_done = True
            else:
                p_tags_line = re.compile(r"((?:^|\n))(#[^\s#]+(?:[ \t]+#[^\s#]+)*)([ \t]*)(?=\n|$)")
                if p_tags_line.search(out):
                    out = p_tags_line.sub(lambda m: f"{m.group(1)}{pub_tags}{m.group(3)}", out, count=1)
                    tags_done = True

    missing = []
    if not title_done:
        missing.append(f"- **发布标题**：\n  > {title_val}")
    if not body_done and pub_body:
        missing.append(f"- **发布正文**：\n{body_bq}")
    if not tags_done and pub_tags:
        missing.append(f"- **话题**：\n  > {tags_val}")
    if missing:
        block = "\n".join(missing)
        if re.search(r"(?:^|\n)##\s*发布配置", out):
            out = out.rstrip() + "\n" + block + "\n"
        else:
            sep = "\n\n---\n\n" if out.strip() else ""
            header = "## 发布配置（工作台同步）\n\n"
            out = out.rstrip() + sep + header + block + "\n"
    if cover_title is not None:
        out = _apply_cover_title_to_markdown(out, cover_title)
    return out


def save_publish_meta(
    data_root: Path,
    stage: str,
    folder_name: str,
    title: str,
    body: str = "",
    hashtags: str = "",
    cover_title: Optional[str] = None,
    confirm_cover: Optional[bool] = None,
) -> Dict[str, Any]:
    """Persist edited publish title/body/hashtags back into the local episode doc."""
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    pub_title = str(title or "").strip()
    pub_body = str(body or "").strip()
    pub_tags = str(hashtags or "").strip()
    if not pub_title:
        raise ValueError("发布标题不能为空")

    target_file: Optional[Path] = None
    for candidate in ("策划方案.md", "文案与标题.md", "发布文案.md", "立项记录.md"):
        p = folder / candidate
        if not p.is_file():
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        if re.search(r"(发布标题|发布正文|##\s*(?:\d+\.\s*)?(?:发布)?(?:标题|正文|话题)|话题[^\n]*\n+\s*>)", txt):
            target_file = p
            break
    if target_file is None:
        for candidate in ("策划方案.md", "文案与标题.md", "发布文案.md"):
            p = folder / candidate
            if p.is_file():
                target_file = p
                break
    if target_file is None:
        target_file = folder / "发布文案.md"

    existing_txt = target_file.read_text(encoding="utf-8", errors="ignore") if target_file.is_file() else f"# {folder.name}\n"
    updated_txt = _apply_publish_meta_to_markdown(existing_txt, pub_title, pub_body, pub_tags, cover_title=cover_title)
    tmp = target_file.with_suffix(".md.tmp")
    tmp.write_text(updated_txt, encoding="utf-8")
    tmp.replace(target_file)
    _record_meta_sync(data_root, target_file)

    cover_confirmed_val: Optional[bool] = None
    if confirm_cover is not None:
        st_meta = _read_status_meta(folder)
        st_meta["cover_confirmed"] = bool(confirm_cover)
        if confirm_cover:
            st_meta["cover_confirmed_at"] = datetime.datetime.now(CST).isoformat(timespec="seconds")
        _write_status_meta(folder, st_meta)
        cover_confirmed_val = bool(confirm_cover)

    if stage == "published":
        parsed = _parse_episode_folder(folder.name)
        if parsed:
            vid = f"视频{parsed[0]}"
            proj = metrics.project_dir(data_root)
            mdir = metrics.metrics_dir(data_root)
            reg_path = mdir / "video_registry.json"
            if reg_path.is_file():
                with metrics.registry_lock(mdir):
                    reg = json.loads(reg_path.read_text(encoding="utf-8"))
                    existing = next((v for v in reg.get("videos", []) if v.get("id") == vid), None)
                    if existing and existing.get("title") != pub_title:
                        existing["title"] = pub_title
                        metrics.save_registry_atomic(reg_path, reg)
                        metrics.sync_registry_db(mdir, reg)

    verified = _extract_publish_meta(folder)
    return {
        "ok": True,
        "plan_file": target_file.name,
        "publish_title": verified["title"] or pub_title,
        "publish_body": verified["body"],
        "hashtags": verified["hashtags"],
        "cover_title": verified["cover_title"] if cover_title is None else (verified["cover_title"] or str(cover_title).strip()),
        "cover_confirmed": cover_confirmed_val if cover_confirmed_val is not None else bool(_read_status_meta(folder).get("cover_confirmed")),
    }


def _find_episode_assets(folder: Path) -> Dict[str, Any]:
    """Find top-level exported MP4 and 3:4 / 4:3 / 16:9 cover images inside an episode folder."""
    mp4s = sorted(
        [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() == ".mp4"],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    imgs = sorted(
        [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")],
        key=lambda p: (0 if "封面" in p.name else 1, -p.stat().st_mtime),
    )
    covers: Dict[str, Optional[Dict[str, Any]]] = {"3x4": None, "4x3": None, "16x9": None}
    fallback_cover = None
    for cp in imgs:
        st = cp.stat()
        info = {"name": cp.name, "size_kb": round(st.st_size / 1024, 1), "mtime": int(st.st_mtime)}
        if fallback_cover is None:
            fallback_cover = info
        ratio = _classify_cover_ratio(cp)
        if ratio and covers[ratio] is None:
            covers[ratio] = info

    video_info = None
    if mp4s:
        vp = mp4s[0]
        size = vp.stat().st_size
        video_info = {
            "name": vp.name,
            "size_bytes": size,
            "size_mb": round(size / (1024 * 1024), 1),
        }
    cover_info = covers["3x4"] or covers["16x9"] or covers["4x3"] or fallback_cover
    def _has_real_files(sub_name: str) -> bool:
        d = folder / sub_name
        return d.is_dir() and any(p for p in d.iterdir() if not p.name.startswith("."))

    return {
        "video": video_info,
        "cover": cover_info,
        "covers": covers,
        "has_benchmark": _has_real_files("对标原片"),
        "has_footage": _has_real_files("拍摄素材"),
        "has_materials": _has_real_files("素材"),
        "has_plan": (folder / "策划方案.md").is_file(),
        "has_script": (folder / "口播稿.md").is_file(),
    }


STATUS_META_NAME = ".workbench_status.json"


def _read_status_meta(folder: Path) -> Dict[str, Any]:
    """期夹内的隐藏状态标记：approved_at / prefill_at / scheduled_publish_at 等，随期夹一起移动。"""
    f = folder / STATUS_META_NAME
    if not f.is_file():
        return {}
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_status_meta(folder: Path, meta: Dict[str, Any]) -> None:
    f = folder / STATUS_META_NAME
    tmp = f.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(f)


def _now_iso_cst() -> str:
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).isoformat(timespec="seconds")


def _load_registry_map(proj_dir: Path) -> Dict[str, Dict[str, Any]]:
    import paths
    mdir = paths.metrics_dir(proj_dir)
    reg_path = mdir / "video_registry.json"
    if not reg_path.is_file():
        return {}
    try:
        reg = json.loads(reg_path.read_text(encoding="utf-8"))
        return {v.get("id"): v for v in (reg.get("videos") or []) if v.get("id")}
    except Exception:
        return {}


def scan_pipeline(data_root: Path) -> Dict[str, Any]:
    """Read local 生产中 / 已发布 folders as live single source of truth."""
    proj = metrics.project_dir(data_root)
    reg_map = _load_registry_map(proj)
    out: Dict[str, List[Dict[str, Any]]] = {"producing": [], "ready": [], "published": []}
    max_num = 0
    for vid in reg_map:
        m = re.search(r"(\d+)$", str(vid))
        if m:
            max_num = max(max_num, int(m.group(1)))

    scan_buckets: List[Tuple[str, Path, bool]] = []
    prod_base = proj / "生产中"
    if prod_base.is_dir():
        for entry in sorted(prod_base.iterdir(), key=lambda p: p.name, reverse=True):
            if entry.is_dir() and not entry.name.startswith("."):
                pm = _read_status_meta(entry)
                pstage = str(pm.get("stage") or "producing")
                if pstage not in ("producing", "ready"):
                    pstage = "producing"
                scan_buckets.append((pstage, entry, True))
    pub_base = proj / "已发布"
    if pub_base.is_dir():
        for entry in sorted(pub_base.iterdir(), key=lambda p: p.name, reverse=True):
            if entry.is_dir() and not entry.name.startswith("."):
                scan_buckets.append(("published", entry, False))

    for stage, entry, _in_prod in scan_buckets:
            dirname = "已发布" if stage == "published" else "生产中"
            parsed = _parse_episode_folder(entry.name)
            if parsed:
                num, date_str, short_title = parsed
                vid = f"视频{num}"
                max_num = max(max_num, num)
            else:
                num, date_str, short_title, vid = 0, "", entry.name, entry.name
            assets = _find_episode_assets(entry)
            pub_meta = _extract_publish_meta(entry)
            reg = reg_map.get(vid) or {}
            pids = reg.get("platform_ids") or {}
            st_meta = _read_status_meta(entry)
            prefill_at = st_meta.get("prefill_at") or ""
            prefill_platforms = st_meta.get("prefill_platforms") if isinstance(st_meta.get("prefill_platforms"), dict) else {}
            scheduled_publish_at = str(st_meta.get("scheduled_publish_at") or "")
            scheduled_platforms = list(st_meta.get("scheduled_platforms") or [])
            auto_archive_enabled = bool(st_meta.get("auto_archive_enabled"))
            auto_archive_last_error = str(st_meta.get("auto_archive_last_error") or "")
            if stage == "published":
                step_key, step_label = "published", "已发布"
            elif scheduled_publish_at and auto_archive_enabled:
                step_key, step_label = "scheduled", "定时待发布"
            elif stage == "ready":
                if prefill_at:
                    step_key, step_label = "wait_publish", "已预填待发布"
                else:
                    step_key, step_label = "ready", "待确认已发"
            else:
                if assets["video"] and assets["cover"]:
                    step_key, step_label = "wait_approve", "待审批定时"
                elif assets["has_footage"]:
                    step_key, step_label = "editing", "剪辑制作中"
                elif assets["has_plan"]:
                    step_key, step_label = "wait_shoot", "待实拍传飞书"
                else:
                    step_key, step_label = "wait_plan", "待出策划案"
            out[stage].append({
                "stage": stage,
                "stage_label": dirname,
                "folder_name": entry.name,
                "path": str(entry),
                "video_id": vid,
                "num": num,
                "date_str": date_str,
                "short_title": short_title,
                "publish_title": pub_meta["title"] or reg.get("title") or short_title,
                "publish_body": pub_meta["body"],
                "hashtags": pub_meta["hashtags"],
                "cover_title": pub_meta["cover_title"],
                "cover_options": pub_meta["cover_options"],
                "cover_confirmed": bool(st_meta.get("cover_confirmed")),
                "plan_file": pub_meta["plan_file"],
                "template": reg.get("template") or "",
                "publish_date": reg.get("publish_date") or st_meta.get("expected_publish_date") or "",
                "published_platforms": reg.get("published_platforms") or [],
                "platform_ids": pids,
                "assets": assets,
                "prod_step": {"key": step_key, "label": step_label},
                "approved_at": st_meta.get("approved_at") or "",
                "prefill_at": prefill_at,
                "prefill_count": int(st_meta.get("prefill_count") or 0),
                "prefill_platforms": prefill_platforms,
                "scheduled_publish_at": scheduled_publish_at,
                "scheduled_platforms": scheduled_platforms,
                "platform_schedules": st_meta.get("platform_schedules") if isinstance(st_meta.get("platform_schedules"), dict) else {},
                "auto_archive_enabled": auto_archive_enabled,
                "auto_archive_last_error": auto_archive_last_error,
                "pulled_feishu_msg_ids": st_meta.get("pulled_feishu_msg_ids") or [],
                "can_delete": bool(stage == "producing" and not scheduled_publish_at and not prefill_at and _is_empty_episode_dir(entry)),
            })
    for _st_key in out:
        out[_st_key].sort(key=lambda x: (x["num"], x["folder_name"]), reverse=True)

    max_d = None
    today_d = datetime.datetime.now(CST).date()
    for st_list in (out["producing"], out["ready"], out["published"]):
        for ep in st_list:
            pd = str(ep.get("publish_date") or "").strip()
            if re.match(r"^\d{4}-\d{2}-\d{2}$", pd):
                try:
                    d_obj = datetime.date.fromisoformat(pd)
                    max_d = d_obj if (max_d is None or d_obj > max_d) else max_d
                except ValueError:
                    pass
            elif ep.get("date_str"):
                d_obj = _parse_mmdd_near(ep["date_str"], today_d)
                if d_obj:
                    max_d = d_obj if (max_d is None or d_obj > max_d) else max_d
    next_pub = today_d.isoformat() if max_d is None else max(today_d, max_d + datetime.timedelta(days=1)).isoformat()

    return {
        "producing": out["producing"],
        "ready": out["ready"],
        "published": out["published"],
        "next_num": max_num + 1,
        "next_publish_date": next_pub,
    }


_SCAFFOLD_SUBDIRS = {"对标原片", "拍摄素材", "素材"}
_SCAFFOLD_FILES = {"立项记录.md"}


def _is_empty_episode_dir(folder: Path) -> bool:
    """Return True only when an episode folder contains solely auto-created scaffold files and empty subdirs."""
    if not folder.is_dir():
        return False
    for item in folder.iterdir():
        if item.name.startswith("."):
            continue
        if item.is_file():
            if item.name not in _SCAFFOLD_FILES:
                return False
            continue
        if item.is_dir():
            if item.name not in _SCAFFOLD_SUBDIRS:
                return False
            for child in item.rglob("*"):
                if child.name.startswith("."):
                    continue
                return False
            continue
        return False
    return True


def delete_empty_episode(data_root: Path, stage: str, folder_name: str) -> Dict[str, Any]:
    """Safely delete a newly created empty episode folder under 生产中/."""
    if stage != "producing":
        raise ValueError("仅支持删除「生产中」中尚未放入内容的空排期")
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    st_meta = _read_status_meta(folder)
    if st_meta.get("scheduled_publish_at") or st_meta.get("prefill_at"):
        raise ValueError("该排期已有发布记录，不允许直接删除")
    if not _is_empty_episode_dir(folder):
        raise ValueError("该排期内已有内容，不允许直接删除")
    shutil.rmtree(folder)
    return {"ok": True, "folder_name": folder.name}


def _resolve_episode_dir(data_root: Path, stage: str, folder_name: str) -> Path:
    if stage not in STAGE_DIRS:
        raise ValueError("不支持的目录阶段")
    name = str(folder_name or "").strip()
    if not name or "/" in name or "\\" in name or name in (".", ".."):
        raise ValueError("非法的期夹名称")
    proj = metrics.project_dir(data_root)
    base = (proj / STAGE_DIRS[stage]).resolve()
    target = (base / name).resolve()
    if target.parent == base and target.is_dir():
        if stage in ("producing", "ready"):
            st_meta = _read_status_meta(target)
            cur_stage = str(st_meta.get("stage") or "producing")
            if cur_stage not in ("producing", "ready"):
                cur_stage = "producing"
            if cur_stage == stage:
                return target
        else:
            return target
    raise ValueError(f"未找到期夹：{STAGE_DIRS[stage]}/{name}")


def create_episode(
    data_root: Path,
    title: str,
    topic_id: Optional[str] = None,
    references: Optional[List[Dict[str, str]]] = None,
    analysis: Optional[Dict[str, Any]] = None,
    dissect_report: Optional[Dict[str, Any]] = None,
    notes: str = "",
    publish_date: Optional[str] = None,
) -> Dict[str, Any]:
    """Create a new episode folder under 生产中/; omit MM.DD until publish date is decided."""
    clean_title = _clean_folder_title(title)
    if not clean_title:
        raise ValueError("请填写选题标题")
    state = scan_pipeline(data_root)
    num = state["next_num"]
    raw_pub = str(publish_date or "").strip()
    if raw_pub:
        default_pub = datetime.date.fromisoformat(state.get("next_publish_date") or _cst_today().isoformat())
        pub_d: Optional[datetime.date] = _normalize_expected_date(raw_pub, default_pub)
        folder_name = f"视频{num:02d}-{pub_d.month:02d}.{pub_d.day:02d}-{clean_title}"
    else:
        pub_d = None
        folder_name = f"视频{num:02d}-{clean_title}"
    proj = metrics.project_dir(data_root)
    target = (proj / "生产中") / folder_name
    if target.exists():
        raise ValueError(f"期夹已存在：{folder_name}")
    for sub in ("对标原片", "拍摄素材", "素材"):
        (target / sub).mkdir(parents=True, exist_ok=True)
    _write_status_meta(target, {"stage": "producing"})

    ref_lines = []
    for r in (references or []):
        rt = r.get("title") or r.get("id") or ""
        ru = r.get("url") or ""
        ra = r.get("author") or ""
        ref_lines.append(f"- {rt}" + (f"（{ra}）" if ra else "") + (f"：{ru}" if ru else ""))
    ref_block = "\n".join(ref_lines) if ref_lines else "- （待补对标链接与原片至 `对标原片/`）"
    today_iso = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d")

    extra_sections = []
    if isinstance(analysis, dict) and analysis:
        a_lines = ["## 选题初筛研判"]
        if analysis.get("topic_essence"):
            a_lines.append(f"- **母题定性**：{analysis['topic_essence']}")
        if analysis.get("fit_verdict") or analysis.get("fit_reason"):
            a_lines.append(f"- **适配结论**：{analysis.get('fit_verdict', '')}｜{analysis.get('fit_reason', '')}")
        if analysis.get("audience_risk"):
            a_lines.append(f"- **风险提示**：{analysis['audience_risk']}")
        extra_sections.append("\n".join(a_lines))
    if isinstance(dissect_report, dict) and dissect_report:
        d_lines = ["## 对标拆解复刻锚点（封面 / 标题 / 前3秒）"]
        anchors = dissect_report.get("replication_anchors") or {}
        if anchors.get("cover"):
            d_lines.append(f"- **封面复刻点**：{anchors['cover']}")
        if anchors.get("title"):
            d_lines.append(f"- **标题复刻点**：{anchors['title']}")
        if anchors.get("hook_3s"):
            d_lines.append(f"- **前3秒钩子**：{anchors['hook_3s']}")
        if dissect_report.get("hook_quote"):
            d_lines.append(f"- **原版开头参考**：{dissect_report['hook_quote']}")
        segs = dissect_report.get("structure_segments") or []
        if segs:
            d_lines.append("- **全片结构骨架**：")
            for seg in segs:
                if isinstance(seg, dict):
                    d_lines.append(f"  - `{seg.get('span', '')}` **{seg.get('part', '')}**：{seg.get('detail', '')}")
        pits = dissect_report.get("pitfalls") or []
        if pits:
            d_lines.append("- **避坑提醒**：" + "；".join(str(x) for x in pits))
        if dissect_report.get("script_notes"):
            d_lines.append(f"- **策划与口播备忘**：{dissect_report['script_notes']}")
        extra_sections.append("\n".join(d_lines))
    if notes and notes.strip():
        extra_sections.append(f"## 老板备注\n\n{notes.strip()}")

    extra_block = ("\n\n" + "\n\n".join(extra_sections)) if extra_sections else ""
    pub_iso = pub_d.isoformat() if pub_d else ""
    note_text = (
        f"# 视频{num} 立项记录｜{title.strip()}\n\n"
        f"- **立项日期**：{today_iso}\n"
        f"- **发布日期**：{pub_iso or '待定（定发后写入）'}\n"
        f"- **选题来源**：{topic_id or '手动立项'}\n"
        f"- **形态与策划说明**：起号阶段优先复刻对标爆款（封面、标题、前 3 秒钩子三要素对齐），按复杂度自适应策划粒度。\n\n"
        f"## 参考对标\n\n{ref_block}{extra_block}\n"
    )
    (target / "立项记录.md").write_text(note_text, encoding="utf-8")
    if pub_iso:
        _write_status_meta(target, {"expected_publish_date": pub_iso})
    return {
        "video_id": f"视频{num}",
        "num": num,
        "folder_name": folder_name,
        "expected_publish_date": pub_iso,
        "stage": "producing",
        "path": str(target),
    }


def create_episode_for_store(
    data_root: Path,
    store: Any,
    title: str = "",
    topic_id: Optional[str] = None,
    publish_date: Optional[str] = None,
) -> Dict[str, Any]:
    """Single entry point to create an episode folder from UI or CLI using expected publish date."""
    proj_dir = metrics.project_dir(data_root)
    dissect_cache_dir = data_root / ".ai" / "dissect_cache"
    clean_topic_id = str(topic_id or "").strip() or None
    refs = []
    t_row = store.get("topics", clean_topic_id) if clean_topic_id else None
    if clean_topic_id and not t_row:
        raise ValueError(f"未找到选题：{clean_topic_id}")
    final_title = str(title or "").strip()
    if t_row:
        final_title = final_title or t_row.get("title", "")
        for mid in (t_row.get("references") or []):
            m = store.get("materials", mid)
            if m:
                refs.append({
                    "id": m["id"],
                    "title": original_title(m) or m.get("title") or "",
                    "author": m.get("author") or "",
                    "url": m.get("url") or "",
                })
    created = create_episode(
        data_root,
        final_title,
        topic_id=clean_topic_id,
        references=refs,
        analysis=(t_row or {}).get("analysis"),
        dissect_report=(t_row or {}).get("dissect_report"),
        notes=(t_row or {}).get("notes") or "",
        publish_date=publish_date,
    )
    if clean_topic_id and t_row:
        promoted_bm_id = dissect.promote_benchmark_to_episode(
            proj_dir, dissect_cache_dir, t_row, created["folder_name"],
            ep_stage_dir="生产中", author_hint=(refs[0].get("author") if refs else ""),
        )
        patch = {"decision": "confirmed", "need_dissect": True, "episode_id": created.get("video_id", "")}
        if promoted_bm_id:
            patch["bm_id"] = promoted_bm_id
        store.decide(clean_topic_id, patch)
    return created


def reveal_in_finder(data_root: Path, stage: str, folder_name: str) -> Dict[str, Any]:
    target = _resolve_episode_dir(data_root, stage, folder_name)
    subprocess.run(["/usr/bin/open", str(target)], check=False, timeout=5)
    return {"ok": True, "path": str(target)}


class RecentWriteNeedsConfirm(ValueError):
    """未检测到进程占用，但期夹内存在近 5 分钟修改文件，需用户明确确认才可移夹。"""


def _check_safety_before_move(folder: Path, data_root: Optional[Path] = None, force_recent: bool = False) -> None:
    """Guardrail: 进程/ChatCut 占用永远硬拦截；近 5 分钟修改默认拦截，仅在无进程占用且 force_recent=True 时放行。"""
    lock_blockers: List[str] = []
    try:
        res = subprocess.run(["/usr/sbin/lsof", "+D", str(folder)], capture_output=True, text=True, timeout=4)
        if res.returncode == 0 and res.stdout.strip():
            my_pid = str(os.getpid())  # 工作台自身为播放预览而打开的文件不算占用
            lines = [ln for ln in res.stdout.splitlines()[1:] if ln.strip() and (ln.split() + ["", ""])[1] != my_pid]
            chatcut_hits = [ln.split()[0] for ln in lines if "chatcut" in ln.lower()]
            if chatcut_hits:
                lock_blockers.append("检测到 ChatCut 正在占用该期夹素材，请先关闭该工程后再操作")
            elif lines:
                procs = sorted({ln.split()[0] for ln in lines})
                lock_blockers.append(f"检测到进程正在占用期夹内文件（{', '.join(procs[:3])}），请稍后再试")
    except subprocess.TimeoutExpired:
        lock_blockers.append("文件占用检测超时（lsof 未及时返回），请稍后再试")
    except Exception:
        pass
    if lock_blockers:
        raise ValueError("安全闸门已拦截移夹：" + "；".join(lock_blockers))

    if force_recent:
        return

    now_ts = time.time()
    recent_files: List[str] = []
    for root, _, files in os.walk(folder):
        for fn in files:
            if fn.startswith("."):
                continue
            p = Path(root) / fn
            if _is_workbench_meta_sync(data_root, p):
                continue
            try:
                age = now_ts - p.stat().st_mtime
                if age < 300:
                    recent_files.append(f"{p.relative_to(folder)}（{int(age)}秒前修改）")
            except OSError:
                pass
    if recent_files:
        raise RecentWriteNeedsConfirm("安全闸门提醒：近 5 分钟有活跃写入：" + "、".join(recent_files[:3]))


CHATCUT_PROJECTS_ROOT = Path.home() / "Library" / "Application Support" / "ChatCut" / "projects"


def sync_chatcut_paths(
    old_dir: Path,
    new_dir: Path,
    chatcut_projects_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """Rewrite ChatCut asset JSON `path` references when an episode directory is moved/renamed."""
    root = chatcut_projects_root or CHATCUT_PROJECTS_ROOT
    result: Dict[str, Any] = {
        "updated_projects": 0,
        "updated_files": 0,
        "projects": [],
        "skipped": [],
        "errors": [],
    }
    if not root.is_dir():
        return result

    old_bases: List[str] = []
    raw_old = os.path.normpath(os.path.abspath(str(old_dir)))
    old_bases.append(raw_old)
    try:
        resolved_old = str(old_dir.parent.resolve() / old_dir.name)
        if resolved_old not in old_bases:
            old_bases.append(resolved_old)
    except Exception:
        pass
    new_base = os.path.normpath(os.path.abspath(str(new_dir)))
    old_name_hint = old_dir.name

    for pdir in sorted(root.iterdir()):
        assets_dir = pdir / "project.chatcutproject" / "assets"
        if not assets_dir.is_dir():
            continue
        proj_updated = 0
        for meta_file in sorted(assets_dir.rglob("*.json")):
            try:
                raw = meta_file.read_text(encoding="utf-8")
                if old_name_hint not in raw:
                    continue
                data = json.loads(raw)
            except Exception as exc:
                result["errors"].append(f"{pdir.name}/{meta_file.name}: {exc}")
                continue
            if not isinstance(data, dict):
                continue
            old_path = data.get("path")
            if not isinstance(old_path, str):
                continue
            matched_base = next(
                (b for b in old_bases if old_path == b or old_path.startswith(b + "/")),
                None,
            )
            if not matched_base:
                continue
            new_path = new_base + old_path[len(matched_base):]
            if not os.path.exists(new_path):
                result["skipped"].append(f"{pdir.name}/{meta_file.name}")
                continue
            try:
                had_nl = raw.endswith("\n")
                old_json_str = json.dumps(old_path, ensure_ascii=False)
                new_json_str = json.dumps(new_path, ensure_ascii=False)
                if raw.count(old_json_str) == 1:
                    new_raw = raw.replace(old_json_str, new_json_str, 1)
                else:
                    data["path"] = new_path
                    new_raw = json.dumps(data, ensure_ascii=False, indent=2) + ("\n" if had_nl else "")
                if json.loads(new_raw).get("path") != new_path:
                    raise ValueError("JSON path rewrite verification failed")
                fd, tmp_name = tempfile.mkstemp(prefix=".relink_", dir=str(meta_file.parent))
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as tfp:
                        tfp.write(new_raw)
                    os.replace(tmp_name, meta_file)
                except Exception:
                    if os.path.exists(tmp_name):
                        os.unlink(tmp_name)
                    raise
                proj_updated += 1
                result["updated_files"] += 1
            except Exception as exc:
                result["errors"].append(f"{pdir.name}/{meta_file.name}: {exc}")
        if proj_updated:
            result["updated_projects"] += 1
            result["projects"].append({"project_id": pdir.name, "updated_files": proj_updated})
    return result


def _read_episode_template_context(ep_dir: Path) -> str:
    """Read concise excerpts from episode docs to feed automatic template classification."""
    chunks: List[str] = []
    for fname in ("策划方案.md", "口播稿.md", "立项记录.md"):
        fp = ep_dir / fname
        if not fp.is_file():
            continue
        try:
            txt = fp.read_text(encoding="utf-8", errors="ignore").strip()
        except OSError:
            continue
        if txt:
            chunks.append(f"[{fname}]\n{txt[:700]}")
    return "\n\n".join(chunks)[:1800]


def archive_published(
    data_root: Path,
    folder_name: str,
    publish_date: Optional[str] = None,
    platforms: Optional[List[str]] = None,
    template: str = "auto",
    title_override: Optional[str] = None,
    force: bool = False,
) -> Dict[str, Any]:
    """Single safe move from 生产中/ -> 已发布/ + locked video_registry.json registration (NO metrics collect)."""
    src = _resolve_episode_dir(data_root, "ready", folder_name)
    _check_safety_before_move(src, data_root=data_root, force_recent=force)

    today_cst = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d")
    pub_date = str(publish_date or today_cst).strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", pub_date):
        raise ValueError("发布日期格式需为 YYYY-MM-DD")

    raw_tpl = str(template or "auto").strip()
    want_auto = raw_tpl in ("", "auto", "待标注")
    tpl = "待标注" if want_auto else raw_tpl
    if not want_auto and tpl not in VALID_TEMPLATES:
        tpl = "待标注"
        want_auto = True

    plats = [p for p in (platforms or ["xhs", "wx", "dy", "bili"]) if p in ("xhs", "wx", "dy", "bili")]
    if not plats:
        plats = ["xhs"]

    parsed = _parse_episode_folder(src.name)
    if not parsed:
        raise ValueError("目录名不符合 视频NN-[MM.DD-]<标题> 规范，请先整理目录名")
    num, old_mmdd, short_title = parsed
    pub_meta = _extract_publish_meta(src)
    final_title = (title_override or pub_meta["title"] or short_title).strip()
    final_slug = _clean_folder_title(final_title)
    new_mmdd = f"{pub_date[5:7]}.{pub_date[8:10]}"
    dest_name = f"视频{num:02d}-{new_mmdd}-{final_slug}"
    proj = metrics.project_dir(data_root)
    dest_base = proj / "已发布"
    dest_base.mkdir(parents=True, exist_ok=True)
    dest = dest_base / dest_name
    if dest.exists():
        raise ValueError(f"已发布目录中已存在同名期夹：{dest_name}")

    # Classify template BEFORE moving the folder so LLM failure never leaves half-moved state.
    template_reason = ""
    if want_auto:
        ai_res = classifier.classify_template_ai(
            title=final_title,
            body=pub_meta.get("body", ""),
            hashtags=pub_meta.get("hashtags", ""),
            script_text=_read_episode_template_context(src),
            cwd=str(data_root),
        )
        detected = str(ai_res.get("template") or "待标注").strip()
        if detected in VALID_TEMPLATES:
            tpl = detected
        template_reason = str(ai_res.get("reason") or "").strip()

    shutil.move(str(src), str(dest))
    chatcut_sync = sync_chatcut_paths(src, dest)
    try:
        dissect.migrate_dir_cache_keys(data_root / ".ai" / "dissect_cache", src, dest)
    except Exception:
        pass
    archived_at = _now_iso_cst()
    st_meta = _read_status_meta(dest)
    st_meta["stage"] = "published"
    st_meta["archived_at"] = archived_at
    st_meta["published_platforms"] = plats
    st_meta["publish_date"] = pub_date
    _write_status_meta(dest, st_meta)

    vid = f"视频{num}"
    mdir = metrics.metrics_dir(data_root)
    reg_path = mdir / "video_registry.json"
    with metrics.registry_lock(mdir):
        reg = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.is_file() else {"schema_version": 1, "videos": []}
        videos = reg.setdefault("videos", [])
        existing = next((v for v in videos if v.get("id") == vid), None)
        note_txt = f"工作台确认已发归档（{pub_date}，{','.join(plats)}），待下次采集自动绑定 ID"
        if existing:
            existing["publish_date"] = pub_date
            if final_title:
                existing["title"] = final_title
            if tpl != "待标注":
                existing["template"] = tpl
            existing["published_platforms"] = plats
            existing["archived_at"] = archived_at
            pids = existing.setdefault("platform_ids", {})
            for pk in ("xhs", "wx", "dy", "bili"):
                pids.setdefault(pk, None)
            if not existing.get("notes"):
                existing["notes"] = note_txt
        else:
            videos.append({
                "id": vid,
                "publish_date": pub_date,
                "title": final_title,
                "template": tpl,
                "benchmark": "待标注",
                "topic_category": "待标注",
                "format": "待标注",
                "eval_result": "待补",
                "boss_prediction": "",
                "published_platforms": plats,
                "archived_at": archived_at,
                "platform_ids": {"xhs": None, "wx": None, "dy": None, "bili": None},
                "notes": note_txt,
            })
        reg["updated_at"] = today_cst
        metrics.save_registry_atomic(reg_path, reg)

    metrics.sync_registry_db(mdir, reg)

    # 同步刷新 实验批台账.md（已有行原地更新，未预留行自动追加到第 2 节表尾）
    ledger_path = mdir / "实验批台账.md"
    mm_dd_dash = pub_date[5:]
    plat_cn = "四端" if len(plats) >= 4 else f"{len(plats)}端"
    metrics.upsert_ledger_row(
        ledger_path,
        vid=vid,
        mm_dd_dash=mm_dd_dash,
        tpl=tpl,
        plat_cn=plat_cn,
        title=final_title,
        dest_name=dest_name,
        today_cst=today_cst,
        real_data_text="待下次采集回填",
    )

    return {
        "ok": True,
        "video_id": vid,
        "from": f"生产中/{folder_name}",
        "to": f"已发布/{dest_name}",
        "publish_date": pub_date,
        "platforms": plats,
        "template": tpl,
        "template_reason": template_reason,
        "chatcut_sync": chatcut_sync,
        "chatcut_hint": (
            f"已自动更新 {chatcut_sync['updated_projects']} 个 ChatCut 工程共 {chatcut_sync['updated_files']} 处路径"
            + (f"（跳过 {len(chatcut_sync['skipped'])} 处，异常 {len(chatcut_sync['errors'])} 处）" if (chatcut_sync["skipped"] or chatcut_sync["errors"]) else "")
            if chatcut_sync["updated_files"] or chatcut_sync["errors"] or chatcut_sync["skipped"]
            else "未检出指向原目录的 ChatCut 工程路径（无须更新）"
        ),
    }


def _run_lark(args: List[str], cwd: Path, timeout: int = 180) -> Dict[str, Any]:
    if not Path(LARK_CLI).is_file():
        raise ValueError("未找到本机 lark-cli，请检查安装状态")
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    env["LARK_CLI_NO_PROXY"] = "1"
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
        env.pop(k, None)
    res = subprocess.run([LARK_CLI] + args, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout)
    raw = (res.stdout or "").strip()
    err = (res.stderr or "").strip()
    data = None
    # Parse JSON object from stdout first, then stderr using O(n) raw_decode scan.
    decoder = json.JSONDecoder()
    for stream in (raw, err):
        if not stream:
            continue
        idx = stream.find("{")
        while idx != -1:
            try:
                cand, _ = decoder.raw_decode(stream, idx)
                if isinstance(cand, dict) and ("ok" in cand or "data" in cand or "error" in cand):
                    data = cand
                    break
            except Exception:
                pass
            idx = stream.find("{", idx + 1)
        if data is not None:
            break
    if res.returncode != 0 or (isinstance(data, dict) and data.get("ok") is False):
        msg = ""
        if isinstance(data, dict):
            eobj = data.get("error")
            if isinstance(eobj, dict):
                parts = [eobj.get("message") or "", eobj.get("hint") or ""]
                msg = "；".join(p.strip() for p in parts if isinstance(p, str) and p.strip()) or str(eobj)
            elif eobj:
                msg = str(eobj)
            elif data.get("message"):
                msg = str(data.get("message"))
        fallback = " ".join((err or raw).split())[:300]
        raise ValueError(f"飞书命令失败：{msg or fallback}")
    return data if isinstance(data, dict) else {"ok": True, "raw": raw}


def _find_bin(name: str, fallback: str) -> str:
    if Path(fallback).is_file() and os.access(fallback, os.X_OK):
        return fallback
    found = shutil.which(name)
    return found or ""


def _probe_video_duration(video_path: Path) -> Optional[float]:
    ffprobe = _find_bin("ffprobe", "/opt/homebrew/bin/ffprobe")
    if not ffprobe:
        return None
    try:
        res = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)],
            capture_output=True, text=True, timeout=15,
        )
        val = (res.stdout or "").strip()
        if res.returncode == 0 and val:
            return round(float(val), 2)
    except Exception:
        pass
    return None


def ensure_4x3_cover(
    data_root: Path,
    folder_name: str,
    cover_16x9_path: Optional[Path],
    cover_4x3_path: Optional[Path] = None,
) -> Optional[Path]:
    """Return an existing 4:3 cover or crop 16:9 centered 4:3 into data/.ai/tmp_covers (never edits originals)."""
    if cover_4x3_path and cover_4x3_path.is_file():
        return cover_4x3_path
    if not cover_16x9_path or not cover_16x9_path.is_file():
        return None
    dims = _read_image_size(cover_16x9_path)
    if not dims or dims[0] <= 0 or dims[1] <= 0:
        return cover_16x9_path
    w, h = dims
    ratio = w / float(h)
    if 1.28 <= ratio <= 1.38:
        return cover_16x9_path
    ffmpeg = _find_bin("ffmpeg", "/opt/homebrew/bin/ffmpeg")
    if not ffmpeg:
        return cover_16x9_path
    parsed = _parse_episode_folder(folder_name)
    slug = f"视频{parsed[0]}" if parsed else re.sub(r"[^\w-]+", "_", folder_name)[:24]
    out_dir = data_root / ".ai" / "tmp_covers"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{slug}-4x3.png"
    src_mtime = cover_16x9_path.stat().st_mtime
    if out_path.is_file() and out_path.stat().st_mtime >= src_mtime:
        return out_path
    if ratio > (4.0 / 3.0):
        cw = max(2, int(round(h * 4.0 / 3.0)))
        cw -= cw % 2
        x = max(0, (w - cw) // 2)
        vf = f"crop={cw}:{h}:{x}:0"
    else:
        ch = max(2, int(round(w * 3.0 / 4.0)))
        ch -= ch % 2
        y = max(0, (h - ch) // 2)
        vf = f"crop={w}:{ch}:0:{y}"
    tmp_path = out_dir / f".{slug}-4x3.{os.getpid()}.png"
    try:
        res = subprocess.run(
            [ffmpeg, "-y", "-i", str(cover_16x9_path), "-vf", vf, "-frames:v", "1", str(tmp_path)],
            capture_output=True, text=True, timeout=30,
        )
        if res.returncode != 0 or not tmp_path.is_file():
            return cover_16x9_path
        tmp_path.replace(out_path)
        return out_path
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        return cover_16x9_path


def _split_hashtags(raw: str) -> List[str]:
    tags: List[str] = []
    seen = set()
    for tok in re.findall(r"#([^\s#,，、]+)", str(raw or "")):
        clean = tok.strip()
        if clean and clean not in seen:
            seen.add(clean)
            tags.append(clean)
    return tags


def compute_platform_schedules(
    schedule_at: str,
    jitter: int = 0,
    platform_schedules: Optional[Dict[str, str]] = None,
    platforms: Optional[List[str]] = None,
) -> Dict[str, str]:
    """Compute per-platform scheduled timestamps (YYYY-MM-DD HH:MM) with optional random jitter."""
    out: Dict[str, str] = {}
    targets = [p for p in (platforms or [k for k, _ in PUBLISH_PLATFORMS]) if p in VALID_PUBLISH_PLATFORMS]
    provided = platform_schedules if isinstance(platform_schedules, dict) else {}
    dt_re = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$")

    def _fmt_dt(dt_obj: datetime.datetime, plat: str) -> str:
        if plat == "bili":
            dt_obj = dt_obj.replace(minute=(dt_obj.minute // 5) * 5, second=0, microsecond=0)
        return dt_obj.strftime("%Y-%m-%d %H:%M")

    def _clamp_dy(dt_obj: datetime.datetime, jitter_mins: int) -> datetime.datetime:
        min_dy = (datetime.datetime.now(CST).replace(tzinfo=None) + datetime.timedelta(minutes=125)).replace(second=0, microsecond=0)
        if dt_obj < min_dy:
            extra = random.randint(0, min(jitter_mins, 5)) if jitter_mins > 0 else 0
            return min_dy + datetime.timedelta(minutes=extra)
        return dt_obj

    base_clean = str(schedule_at or "").replace("T", " ").strip()[:16]
    m_base = dt_re.match(base_clean)
    base_dt: Optional[datetime.datetime] = None
    if m_base:
        try:
            base_dt = datetime.datetime(
                int(m_base.group(1)), int(m_base.group(2)), int(m_base.group(3)),
                int(m_base.group(4)), int(m_base.group(5)),
            )
        except ValueError:
            base_dt = None

    j = max(0, min(30, int(jitter or 0)))
    default_offsets = {"xhs": 2, "dy": -1, "wx": -1, "bili": -5}
    used_mins = set()
    for p in targets:
        raw_ov = str(provided.get(p) or "").replace("T", " ").strip()[:16]
        m_ov = dt_re.match(raw_ov)
        if m_ov:
            try:
                ov_dt = datetime.datetime(
                    int(m_ov.group(1)), int(m_ov.group(2)), int(m_ov.group(3)),
                    int(m_ov.group(4)), int(m_ov.group(5)),
                )
                if p == "dy":
                    ov_dt = _clamp_dy(ov_dt, j)
                out[p] = _fmt_dt(ov_dt, p)
                used_mins.add(out[p])
                continue
            except ValueError:
                pass
        if not base_dt:
            continue
        if j > 0:
            pick = base_dt + datetime.timedelta(minutes=random.randint(-j, j))
            # Best-effort stagger if two platforms collide on the same minute
            for _ in range(8):
                cand_dt = _clamp_dy(pick, j) if p == "dy" else pick
                cand = _fmt_dt(cand_dt, p)
                if cand not in used_mins:
                    pick = cand_dt
                    break
                pick = base_dt + datetime.timedelta(minutes=random.randint(-j, j))
            if p == "dy":
                pick = _clamp_dy(pick, j)
            out[p] = _fmt_dt(pick, p)
        else:
            pick = base_dt + datetime.timedelta(minutes=default_offsets.get(p, 0))
            if p == "dy":
                pick = _clamp_dy(pick, 0)
            out[p] = _fmt_dt(pick, p)
        used_mins.add(out[p])
    return out


def verify_scheduled_platforms(
    data_root: Path,
    stage: str,
    folder_name: str,
    title: str = "",
    platforms: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Read-only check of creator content-manage lists to sync manually scheduled statuses."""
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    meta_pub = _extract_publish_meta(folder)
    check_title = str(title or meta_pub.get("title") or "").strip()
    if not check_title:
        raise ValueError("缺少作品标题，无法在后台列表检索")
    ego_bin = paths.find_bin("ego-browser", "WORKBENCH_EGO_BIN")
    if not ego_bin:
        raise ValueError("未找到本机 ego-browser 命令")
    if not VERIFY_SCHEDULED_SCRIPT.is_file():
        raise ValueError(f"缺少复核脚本：{VERIFY_SCHEDULED_SCRIPT.name}")
    target_plats = [p for p in (platforms or [k for k, _ in PUBLISH_PLATFORMS]) if p in VALID_PUBLISH_PLATFORMS]
    if not target_plats:
        raise ValueError("请至少选择 1 个平台")
    cfg = {
        "profileId": "Profile 1",
        "title": check_title,
        "platforms": target_plats,
    }
    src = VERIFY_SCHEDULED_SCRIPT.read_text(encoding="utf-8")
    payload = f"const RUN_CONFIG = {json.dumps(cfg, ensure_ascii=False)};\n{src}"
    proc = subprocess.run([ego_bin, "nodejs"], input=payload, text=True, capture_output=True, timeout=90)
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    marker = "VERIFY_RESULT:"
    pos = combined.rfind(marker)
    if pos == -1:
        tail = " ".join(combined.split())[-240:]
        raise ValueError(f"复核脚本异常退出：{tail}")
    parsed, _ = json.JSONDecoder().raw_decode(combined, pos + len(marker))
    rows = parsed.get("results") or []

    # 仅把后台明确找到已定时的平台更新为 scheduled，绝不清空或覆盖未查出的端
    ts_iso = _now_iso_cst()
    st_meta = _read_status_meta(folder)
    pf_map = dict(st_meta.get("prefill_platforms") or {})
    max_dt = _parse_cst_datetime(str(st_meta.get("scheduled_publish_at") or ""))
    sched_plats = set(st_meta.get("scheduled_platforms") or [])
    synced_cnt = 0
    for r in rows:
        pk = str(r.get("platform") or "").strip()
        if not pk:
            continue
        if r.get("status") == "scheduled":
            sched_str = str(r.get("scheduled_at") or "").strip()
            pf_map[pk] = {
                **(pf_map.get(pk) or {}),
                "platform": pk,
                "label": str(r.get("label") or pk),
                "status": "scheduled",
                "scheduled_at": sched_str,
                "warnings": [],
                "message": str(r.get("message") or f"已从后台核实定时（{sched_str}）"),
                "updated_at": ts_iso,
            }
            synced_cnt += 1
            if sched_str:
                dt = _parse_cst_datetime(sched_str)
                if dt and (max_dt is None or dt > max_dt):
                    max_dt = dt
            sched_plats.add(pk)
    rename_info: Dict[str, Any] = {"renamed": False}
    if synced_cnt > 0:
        st_meta["prefill_platforms"] = pf_map
        st_meta["stage"] = "ready"
        st_meta.setdefault("approved_at", ts_iso)
        if max_dt:
            st_meta["scheduled_publish_at"] = max_dt.isoformat(timespec="seconds")
        st_meta["scheduled_platforms"] = [p for p in ("xhs", "dy", "wx", "bili") if p in sched_plats]
        st_meta["auto_archive_enabled"] = True
        st_meta["auto_archive_last_error"] = ""
        _write_status_meta(folder, st_meta)
        if max_dt:
            try:
                folder, rename_info = _rename_episode_to_final(
                    data_root, folder, publish_date=max_dt.strftime("%Y-%m-%d"),
                )
            except Exception as exc:
                rename_info = {"renamed": False, "error": str(exc)[:240]}
    return {
        "ok": True,
        "synced_count": synced_cnt,
        "folder_name": folder.name,
        "rename": rename_info,
        "results": rows,
        "prefill_platforms": pf_map,
        "scheduled_publish_at": str(st_meta.get("scheduled_publish_at") or ""),
    }


def prefill_publish_pages(
    data_root: Path,
    stage: str,
    folder_name: str,
    title: str,
    hashtags: str,
    body: str = "",
    platforms: Optional[List[str]] = None,
    force_replace: bool = False,
    declaration: str = "personal_opinion",
    xhs_ai_note: bool = True,
    enable_original: bool = True,
    wx_hide_location: bool = True,
    bili_partition: str = "人工智能",
    bili_desc: str = "",
    schedule_at: str = "",
    schedule_jitter: int = 0,
    platform_schedules: Optional[Dict[str, str]] = None,
    auto_submit: bool = False,
    skip_scheduled: bool = True,
    progress_cb=None,
    force: bool = False,
) -> Dict[str, Any]:
    """Prefill 4 creator publish pages via ego-browser Profile 1 (NEVER publishes, NEVER closes tabs)."""
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    if stage == "producing":
        _check_safety_before_move(folder, data_root=data_root, force_recent=force)
    assets = _find_episode_assets(folder)
    if not assets["video"]:
        raise ValueError("期夹根目录未找到导出的成片 .mp4，请先在 ChatCut 导出默认原画")
    covers = assets.get("covers") or {}
    cov_34 = folder / covers["3x4"]["name"] if covers.get("3x4") else None
    cov_169 = folder / covers["16x9"]["name"] if covers.get("16x9") else None
    cov_43_orig = folder / covers["4x3"]["name"] if covers.get("4x3") else None
    if not any(p and p.is_file() for p in (cov_34, cov_169, cov_43_orig)):
        if assets.get("cover"):
            cov_34 = folder / assets["cover"]["name"]
        else:
            raise ValueError("期夹根目录未找到封面图，请先补齐封面")

    pub_title = str(title or "").strip()
    pub_body = str(body or "").strip()
    pub_tags = _split_hashtags(hashtags)
    if not pub_title:
        raise ValueError("发布标题不能为空")

    target_plats = [p for p in (platforms or [k for k, _ in PUBLISH_PLATFORMS]) if p in VALID_PUBLISH_PLATFORMS]
    if not target_plats:
        raise ValueError("请至少选择 1 个目标平台")
    skipped_results: List[Dict[str, Any]] = []
    if skip_scheduled:
        st_meta = _read_status_meta(folder)
        prev_pf = st_meta.get("prefill_platforms") if isinstance(st_meta.get("prefill_platforms"), dict) else {}
        label_map = dict(PUBLISH_PLATFORMS)
        remain_plats: List[str] = []
        for p in target_plats:
            rec = prev_pf.get(p) if isinstance(prev_pf.get(p), dict) else {}
            if rec.get("status") == "scheduled":
                skipped_results.append({
                    **rec,
                    "platform": p,
                    "label": str(rec.get("label") or label_map.get(p, p)),
                    "status": "scheduled",
                })
            else:
                remain_plats.append(p)
        target_plats = remain_plats
        if not target_plats:
            return {
                "status": "success",
                "folder": folder_name,
                "platforms": [],
                "skipped_scheduled": True,
                "results": skipped_results,
            }

    ego_bin = paths.find_bin("ego-browser", "WORKBENCH_EGO_BIN")
    if not ego_bin:
        raise ValueError("未找到本机 ego-browser 命令，请确认 ego lite 已安装（或改用复制发布包手动发布）")
    if not PUBLISH_PREFILL_SCRIPT.is_file():
        raise ValueError(f"缺少预填脚本：{PUBLISH_PREFILL_SCRIPT.name}")

    video_path = folder / assets["video"]["name"]
    cov_43 = ensure_4x3_cover(data_root, folder_name, cov_169, cov_43_orig) if "dy" in target_plats else cov_43_orig
    if progress_cb:
        progress_cb("正在准备素材与检查已开标签页…", 8)

    ai_dir = data_root / ".ai"
    ai_dir.mkdir(parents=True, exist_ok=True)
    prog_fd, prog_name = tempfile.mkstemp(prefix="prefill_prog_", suffix=".jsonl", dir=str(ai_dir))
    os.close(prog_fd)
    prog_path = Path(prog_name)

    clean_sched_at = str(schedule_at or "").replace("T", " ").strip()[:16]
    resolved_scheds = compute_platform_schedules(
        clean_sched_at,
        jitter=int(schedule_jitter or 0),
        platform_schedules=platform_schedules,
        platforms=target_plats,
    ) if clean_sched_at else {}
    cfg = {
        "platforms": target_plats,
        "profileId": "Profile 1",
        "videoPath": str(video_path),
        "videoDuration": _probe_video_duration(video_path),
        "cover3x4Path": str(cov_34) if cov_34 and cov_34.is_file() else "",
        "cover16x9Path": str(cov_169) if cov_169 and cov_169.is_file() else "",
        "cover4x3Path": str(cov_43) if cov_43 and cov_43.is_file() else "",
        "title": pub_title,
        "body": pub_body,
        "tags": pub_tags,
        "forceReplace": bool(force_replace),
        "declaration": str(declaration or "personal_opinion").strip(),
        "xhsAiNote": bool(xhs_ai_note),
        "enableOriginal": bool(enable_original),
        "wxHideLocation": bool(wx_hide_location),
        "biliPartition": str(bili_partition or "人工智能").strip(),
        "biliDesc": str(bili_desc or "").strip(),
        "scheduleAt": clean_sched_at,
        "scheduleJitter": max(0, min(30, int(schedule_jitter or 0))),
        "platformSchedules": resolved_scheds,
        "autoSubmit": bool(auto_submit),
        "progressPath": str(prog_path),
    }
    script_src = PUBLISH_PREFILL_SCRIPT.read_text(encoding="utf-8")
    payload_src = f"const RUN_CONFIG = {json.dumps(cfg, ensure_ascii=False)};\n{script_src}"

    seen_lines = 0
    proc = None
    try:
        proc = subprocess.Popen(
            [ego_bin, "nodejs"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        assert proc.stdin is not None
        proc.stdin.write(payload_src)
        proc.stdin.close()

        while proc.poll() is None:
            if progress_cb and prog_path.is_file():
                try:
                    lines = prog_path.read_text(encoding="utf-8", errors="ignore").splitlines()
                    if len(lines) > seen_lines:
                        for ln in lines[seen_lines:]:
                            try:
                                ev = json.loads(ln)
                                if ev.get("msg"):
                                    progress_cb(str(ev["msg"]), int(ev.get("pct") or 10))
                            except Exception:
                                pass
                        seen_lines = len(lines)
                except OSError:
                    pass
            time.sleep(0.35)

        stdout = proc.stdout.read() if proc.stdout else ""
        stderr = proc.stderr.read() if proc.stderr else ""
        if progress_cb and prog_path.is_file():
            try:
                lines = prog_path.read_text(encoding="utf-8", errors="ignore").splitlines()
                for ln in lines[seen_lines:]:
                    try:
                        ev = json.loads(ln)
                        if ev.get("msg"):
                            progress_cb(str(ev["msg"]), int(ev.get("pct") or 95))
                    except Exception:
                        pass
            except OSError:
                pass
    finally:
        if proc is not None:
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
        try:
            prog_path.unlink(missing_ok=True)
        except OSError:
            pass

    parsed_res = None
    marker = "PREFILL_RESULT:"
    combined = (stdout or "") + "\n" + (stderr or "")
    pos = combined.rfind(marker)
    if pos != -1:
        try:
            obj, _ = json.JSONDecoder().raw_decode(combined, pos + len(marker))
            if isinstance(obj, dict):
                parsed_res = obj
        except Exception:
            pass
    if parsed_res is None:
        tail = " ".join(((stderr or "") + " " + (stdout or "")).split())[-300:]
        raise ValueError(f"四端预填脚本异常退出（rc={proc.returncode if proc else -1}）：{tail}")
    if not isinstance(parsed_res.get("results"), list):
        raise ValueError(f"四端预填返回格式异常：{str(parsed_res)[:200]}")

    results = skipped_results + parsed_res["results"]
    statuses = [r.get("status") for r in results]
    if all(s in ("scheduled", "ok", "warning") for s in statuses):
        overall = "success"
    elif any(s in ("scheduled", "ok", "warning") for s in statuses):
        overall = "partial"
    else:
        overall = "partial" if any(s in ("draft_exists", "login_required") for s in statuses) else "failed"
    return {
        "status": overall,
        "folder": folder_name,
        "platforms": target_plats,
        "results": results,
    }


def _parse_cst_datetime(raw: str) -> Optional[datetime.datetime]:
    s = str(raw or "").strip().replace("T", " ")
    if not s:
        return None
    cst = datetime.timezone(datetime.timedelta(hours=8))
    try:
        dt = datetime.datetime.fromisoformat(s.replace(" ", "T"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=cst)
        return dt.astimezone(cst)
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.datetime.strptime(s, fmt).replace(tzinfo=cst)
        except ValueError:
            pass
    return None


def _rename_episode_to_final(
    data_root: Optional[Path],
    folder: Path,
    publish_date: Optional[str] = None,
    title_override: Optional[str] = None,
    check_locks: bool = True,
) -> Tuple[Path, Dict[str, Any]]:
    """在「生产中/」内将期夹即时重命名为 视频NN-MM.DD-<最终标题>，并重联 ChatCut 与拆解缓存。"""
    parsed = _parse_episode_folder(folder.name)
    if not parsed:
        return folder, {"renamed": False, "updated_projects": 0, "updated_files": 0}
    num, old_mmdd, short_title = parsed
    pub_meta = _extract_publish_meta(folder)
    final_title = (title_override or pub_meta["title"] or short_title).strip()
    final_slug = _clean_folder_title(final_title)
    if publish_date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", publish_date):
        new_mmdd = f"{publish_date[5:7]}.{publish_date[8:10]}"
    else:
        new_mmdd = old_mmdd
    target_name = f"视频{num:02d}-{new_mmdd}-{final_slug}" if new_mmdd else f"视频{num:02d}-{final_slug}"
    if target_name == folder.name:
        return folder, {"renamed": False, "updated_projects": 0, "updated_files": 0}
    if check_locks:
        _check_safety_before_move(folder, data_root=data_root, force_recent=True)
    dest = folder.parent / target_name
    if dest.exists():
        raise ValueError(f"同级目录已存在同名期夹：{target_name}")
    old_name = folder.name
    shutil.move(str(folder), str(dest))
    chatcut_sync = sync_chatcut_paths(folder, dest)
    if data_root is not None:
        try:
            dissect.migrate_dir_cache_keys(data_root / ".ai" / "dissect_cache", folder, dest)
        except Exception:
            pass
    info = dict(chatcut_sync)
    info.update({"renamed": True, "from_name": old_name, "to_name": dest.name})
    return dest, info


def mark_scheduled_publish(
    data_root: Path,
    stage: str,
    folder_name: str,
    scheduled_at: str,
    platforms: List[str],
    per_platform: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Mark an episode ready with a scheduled publish timestamp and rename folder immediately."""
    dt = _parse_cst_datetime(scheduled_at)
    if not dt:
        raise ValueError(f"定时时间格式无效：{scheduled_at}")
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    meta = _read_status_meta(folder)
    iso = dt.isoformat(timespec="seconds")
    meta["stage"] = "ready"
    meta.setdefault("approved_at", _now_iso_cst())
    meta["scheduled_publish_at"] = iso
    meta["scheduled_platforms"] = [p for p in platforms if p in VALID_PUBLISH_PLATFORMS] or ["xhs", "dy", "wx", "bili"]
    meta["auto_archive_enabled"] = True
    meta["auto_archive_last_error"] = ""
    if per_platform:
        pf = meta.get("prefill_platforms") if isinstance(meta.get("prefill_platforms"), dict) else {}
        for pk, t_str in per_platform.items():
            if pk in pf and isinstance(pf[pk], dict):
                pf[pk]["status"] = "scheduled"
                pf[pk]["scheduled_at"] = t_str
        meta["prefill_platforms"] = pf
    _write_status_meta(folder, meta)
    try:
        folder, rename_info = _rename_episode_to_final(
            data_root, folder, publish_date=dt.strftime("%Y-%m-%d"),
        )
    except Exception as exc:
        rename_info = {"renamed": False, "error": str(exc)[:240]}
    return {
        "stage": "ready",
        "folder_name": folder.name,
        "scheduled_publish_at": iso,
        "scheduled_platforms": meta["scheduled_platforms"],
        "auto_archive_enabled": True,
        "rename": rename_info,
    }


def auto_archive_due_episodes(data_root: Path) -> List[Dict[str, Any]]:
    """Automatically archive episodes under 生产中/ once their scheduled_publish_at has arrived."""
    proj = metrics.project_dir(data_root)
    prod_base = proj / "生产中"
    if not prod_base.is_dir():
        return []
    now_dt = datetime.datetime.now(CST)
    archived: List[Dict[str, Any]] = []
    for entry in sorted(prod_base.iterdir(), key=lambda p: p.name):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        meta = _read_status_meta(entry)
        if not meta.get("auto_archive_enabled"):
            continue
        raw_sched = str(meta.get("scheduled_publish_at") or "").strip()
        sched_dt = _parse_cst_datetime(raw_sched)
        if not sched_dt or now_dt < sched_dt:
            continue
        # Ensure stage is ready before invoking archive_published
        if str(meta.get("stage") or "producing") != "ready":
            meta["stage"] = "ready"
            meta.setdefault("approved_at", _now_iso_cst())
            _write_status_meta(entry, meta)
        plats = [p for p in (meta.get("scheduled_platforms") or ["xhs", "dy", "wx", "bili"]) if p in VALID_PUBLISH_PLATFORMS]
        try:
            res = archive_published(
                data_root,
                folder_name=entry.name,
                publish_date=sched_dt.strftime("%Y-%m-%d"),
                platforms=plats or ["xhs", "dy", "wx", "bili"],
                template="auto",
                force=False,
            )
            archived.append(res)
        except RecentWriteNeedsConfirm:
            # Active write within 5 minutes — silently retry next scheduler tick
            continue
        except Exception as exc:
            err_msg = str(exc)[:240]
            if meta.get("auto_archive_last_error") != err_msg:
                meta["auto_archive_last_error"] = err_msg
                _write_status_meta(entry, meta)
    return archived


def finalize_prefill(
    data_root: Path,
    stage: str,
    folder_name: str,
    prefill_result: Dict[str, Any],
) -> Dict[str, Any]:
    """Record per-platform prefill/scheduled outcomes inside .workbench_status.json."""
    folder = _resolve_episode_dir(data_root, stage, folder_name)
    ts_iso = _now_iso_cst()
    meta = _read_status_meta(folder)
    prev_plats = meta.get("prefill_platforms") if isinstance(meta.get("prefill_platforms"), dict) else {}
    merged = dict(prev_plats)
    max_sched_dt: Optional[datetime.datetime] = _parse_cst_datetime(str(meta.get("scheduled_publish_at") or ""))
    sched_plats = set(meta.get("scheduled_platforms") or [])
    for r in (prefill_result.get("results") or []):
        pk = str(r.get("platform") or "").strip()
        if not pk:
            continue
        st_val = str(r.get("status") or "error")
        sched_str = str(r.get("scheduled_at") or "").strip()
        merged[pk] = {
            "platform": pk,
            "label": str(r.get("label") or pk),
            "status": st_val,
            "reused_tab": bool(r.get("reused_tab")),
            "video_reused": bool(r.get("video_reused")),
            "account": str(r.get("account") or ""),
            "warnings": list(r.get("warnings") or []),
            "message": str(r.get("message") or ""),
            "scheduled_at": sched_str,
            "updated_at": ts_iso,
        }
        if st_val == "scheduled" and sched_str:
            dt = _parse_cst_datetime(sched_str)
            if dt and (max_sched_dt is None or dt > max_sched_dt):
                max_sched_dt = dt
            sched_plats.add(pk)
    meta["prefill_at"] = ts_iso
    meta["prefill_count"] = int(meta.get("prefill_count") or 0) + 1
    meta["prefill_platforms"] = merged
    rename_info: Dict[str, Any] = {"renamed": False}
    if max_sched_dt and sched_plats:
        meta["stage"] = "ready"
        meta.setdefault("approved_at", ts_iso)
        meta["scheduled_publish_at"] = max_sched_dt.isoformat(timespec="seconds")
        meta["scheduled_platforms"] = [p for p in ("xhs", "dy", "wx", "bili") if p in sched_plats]
        meta["auto_archive_enabled"] = True
        meta["auto_archive_last_error"] = ""
    _write_status_meta(folder, meta)
    if max_sched_dt and sched_plats:
        try:
            folder, rename_info = _rename_episode_to_final(
                data_root, folder, publish_date=max_sched_dt.strftime("%Y-%m-%d"),
            )
        except Exception as exc:
            rename_info = {"renamed": False, "error": str(exc)[:240]}
    return {
        "stage": str(meta.get("stage") or stage),
        "folder_name": folder.name,
        "prefill_at": ts_iso,
        "prefill_platforms": merged,
        "scheduled_publish_at": str(meta.get("scheduled_publish_at") or ""),
        "scheduled_platforms": list(meta.get("scheduled_platforms") or []),
        "auto_archive_enabled": bool(meta.get("auto_archive_enabled")),
        "rename": rename_info,
    }


def approve_episode(
    data_root: Path,
    folder_name: str,
    force: bool = False,
) -> Dict[str, Any]:
    """审核通过：在「生产中/」原地切换状态为 ready，同步最终标题目录名并记录 approved_at。"""
    folder = _resolve_episode_dir(data_root, "producing", folder_name)
    _check_safety_before_move(folder, data_root=data_root, force_recent=force)
    dest = folder
    ts_iso = _now_iso_cst()
    meta = _read_status_meta(dest)
    meta["stage"] = "ready"
    meta["approved_at"] = ts_iso
    _write_status_meta(dest, meta)
    sched_dt = _parse_cst_datetime(str(meta.get("scheduled_publish_at") or ""))
    dest, chatcut_sync = _rename_episode_to_final(
        data_root,
        dest,
        publish_date=sched_dt.strftime("%Y-%m-%d") if sched_dt else None,
        check_locks=False,
    )
    return {
        "moved_to_ready": True,
        "stage": "ready",
        "folder_name": dest.name,
        "approved_at": ts_iso,
        "chatcut_sync": chatcut_sync,
    }


def _collect_all_pushed_msg_ids(data_root: Path) -> set:
    proj = metrics.project_dir(data_root)
    ids = set()
    for dirname in STAGE_DIRS.values():
        base = proj / dirname
        if not base.is_dir():
            continue
        for entry in base.iterdir():
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            meta = _read_status_meta(entry)
            for mid in (meta.get("pushed_feishu_msg_ids") or []):
                if mid:
                    ids.add(str(mid))
    return ids


def _parse_feishu_media_msg(m: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if m.get("deleted"):
        return None
    mtype = str(m.get("msg_type") or "").strip().lower()
    if mtype not in ("image", "file", "media"):
        return None
    mid = str(m.get("message_id") or "").strip()
    if not mid:
        return None
    raw_content = m.get("content")
    text = json.dumps(raw_content, ensure_ascii=False) if isinstance(raw_content, dict) else str(raw_content or "")
    file_key = ""
    filename = ""
    res_type = "image" if mtype == "image" else "file"

    if mtype == "image":
        m_img = re.search(r"(img_[A-Za-z0-9_-]+)", text)
        if m_img:
            file_key = m_img.group(1)
            filename = f"{file_key}.jpg"
    else:
        m_file = re.search(r'<file\b[^>]*key="([^"]+)"[^>]*name="([^"]*)"', text)
        if not m_file:
            m_file = re.search(r'<media\b[^>]*key="([^"]+)"[^>]*name="([^"]*)"', text)
        if m_file:
            file_key = m_file.group(1).strip()
            filename = m_file.group(2).strip()
        else:
            m_fk = re.search(r"(file_[A-Za-z0-9_-]+)", text)
            if m_fk:
                file_key = m_fk.group(1)
            m_nm = re.search(r'"file_name"\s*:\s*"([^"]+)"', text)
            if m_nm:
                filename = m_nm.group(1).strip()
    if not file_key:
        return None
    if not filename:
        filename = f"{file_key}{'.jpg' if res_type == 'image' else '.mp4'}"
    return {
        "message_id": mid,
        "msg_type": mtype,
        "resource_type": res_type,
        "file_key": file_key,
        "filename": filename,
        "create_time": str(m.get("create_time") or ""),
    }


def list_feishu_media(
    data_root: Path,
    stage: str = "",
    folder_name: str = "",
    limit: int = 35,
) -> Dict[str, Any]:
    """列出指定飞书会话近期图片与文件消息，供一键拉入本期拍摄素材目录。"""
    if not FEISHU_CHAT_ID:
        raise ValueError("未配置 WORKBENCH_FEISHU_CHAT_ID，飞书拉素材功能默认关闭")
    proj = metrics.project_dir(data_root)
    pulled_ids = set()
    if stage and folder_name:
        ep_dir = _resolve_episode_dir(data_root, stage, folder_name)
        st = _read_status_meta(ep_dir)
        pulled_ids = {str(x) for x in (st.get("pulled_feishu_msg_ids") or []) if x}
    pushed_ids = _collect_all_pushed_msg_ids(data_root)

    res = _run_lark(
        [
            "im", "+chat-messages-list",
            "--as", "user",
            "--chat-id", FEISHU_CHAT_ID,
            "--no-reactions",
            "--order", "desc",
            "--page-size", str(max(10, min(50, limit))),
        ],
        cwd=proj,
        timeout=25,
    )
    msgs = ((res.get("data") or {}).get("messages") or []) if isinstance(res, dict) else []
    items = []
    for m in msgs:
        parsed = _parse_feishu_media_msg(m)
        if not parsed:
            continue
        mid = parsed["message_id"]
        if mid in pushed_ids:
            continue
        parsed["already_pulled"] = mid in pulled_ids
        items.append(parsed)
    return {"ok": True, "items": items}


def pull_feishu_media(
    data_root: Path,
    stage: str,
    folder_name: str,
    items: List[Dict[str, str]],
) -> Dict[str, Any]:
    """从飞书下载所选原画素材或直拍封面至本期「拍摄素材/」，绝不覆盖既有文件。"""
    if not items or not isinstance(items, list):
        raise ValueError("请选择至少 1 个飞书素材")
    ep_dir = _resolve_episode_dir(data_root, stage, folder_name)
    footage_dir = ep_dir / "拍摄素材"
    footage_dir.mkdir(parents=True, exist_ok=True)

    downloaded = []
    st = _read_status_meta(ep_dir)
    pulled_ids = list(st.get("pulled_feishu_msg_ids") or [])

    for it in items:
        mid = str(it.get("message_id") or "").strip()
        fkey = str(it.get("file_key") or "").strip()
        rtype = "image" if str(it.get("resource_type") or "") == "image" else "file"
        raw_name = Path(str(it.get("filename") or f"{fkey}{'.jpg' if rtype == 'image' else '.mp4'}")).name
        safe_name = re.sub(r'[\\/:*?"<>|\r\n]+', "_", raw_name).strip() or f"{fkey}.bin"
        if rtype == "image" and not Path(safe_name).suffix:
            safe_name += ".jpg"
        if not mid or not fkey:
            continue
        dest = footage_dir / safe_name
        if dest.exists():
            stem, suf = dest.stem, dest.suffix
            idx = 2
            while (footage_dir / f"{stem}_{idx}{suf}").exists():
                idx += 1
            dest = footage_dir / f"{stem}_{idx}{suf}"

        _run_lark(
            [
                "im", "+messages-resources-download",
                "--as", "user",
                "--message-id", mid,
                "--file-key", fkey,
                "--type", rtype,
                "--output", str(dest),
            ],
            cwd=footage_dir,
            timeout=180,
        )
        if not dest.is_file():
            # Fallback only when lark-cli created a newer file with the exact stem and an expected media extension
            cands = [
                p for p in footage_dir.glob(f"{dest.stem}.*")
                if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".m4v", ".wav", ".mp3", ".m4a")
                and p.stat().st_mtime >= time.time() - 180
            ]
            cands.sort(key=lambda p: p.stat().st_mtime, reverse=True)
            if not cands:
                raise ValueError(f"下载未生成目标文件：{safe_name}")
            actual = cands[0]
        else:
            actual = dest
        downloaded.append({"message_id": mid, "filename": actual.name, "size_kb": round(actual.stat().st_size / 1024, 1) if actual.is_file() else 0})
        if mid not in pulled_ids:
            pulled_ids.append(mid)
        st["pulled_feishu_msg_ids"] = pulled_ids[-100:]
        _write_status_meta(ep_dir, st)

    return {"ok": True, "count": len(downloaded), "downloaded": downloaded, "footage_dir": str(footage_dir)}
