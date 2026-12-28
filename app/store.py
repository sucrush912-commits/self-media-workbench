#!/usr/bin/env python3
"""Unified SQLite (workbench.db) + readable JSON mirror storage for SelfMediaWorkbench."""
import contextlib
import copy
import datetime
import fcntl
import re
import threading
import uuid
from pathlib import Path

from library import (
    VERSION,
    atomic_json,
    clean,
    extract_hashtags as _shared_extract_hashtags,
    normalize_keyword_key as _shared_normalize_keyword_key,
    now,
    original_title,
    parse_int_metric as _shared_parse_int_metric,
    read_json,
    share_url,
    source_id,
)
import unified_db

VALID_BUILDERS = ("codex", "codebuddy", "workbuddy", "openai_compat", "none")
DEFAULT_SCOPES = ("主账号", "副账号")
VALID_SCOPES = DEFAULT_SCOPES
CREATOR_GROUPS = ("我的实测对标", "AI 工具 / AI 教程", "Vibe Coding", "AIGC")
DEAL_MODES = ("CPE 效果单", "蒲公英报备", "常规商单", "其它合作")
DEAL_STATUSES = ("询盘中", "已接单", "已结款", "未成交")


def normalize_scopes(account_scopes=None, account_scope=None, default=None, allowed_scopes=None):
    allowed = tuple(str(s).strip() for s in (allowed_scopes or ()) if str(s).strip())
    raw = []
    if isinstance(account_scopes, (list, tuple)):
        raw.extend(account_scopes)
    elif isinstance(account_scopes, str) and account_scopes.strip():
        raw.append(account_scopes)
    if account_scope and not raw:
        raw.append(account_scope)
    cleaned = []
    for x in raw:
        v = str(x or "").strip()
        if not v:
            continue
        if allowed and v not in allowed:
            raise ValueError(f"账号归属仅支持：{' / '.join(allowed)}")
        if v not in cleaned:
            cleaned.append(v)
    if not cleaned:
        if default is not None:
            return [default]
        if allowed:
            return [allowed[0]]
        return [DEFAULT_SCOPES[0]]
    if allowed:
        return [s for s in allowed if s in cleaned]
    return cleaned


def _apply_scopes(doc, scopes):
    doc["account_scope"] = scopes[0]
    if len(scopes) > 1:
        doc["account_scopes"] = list(scopes)
    else:
        doc.pop("account_scopes", None)
    return doc

DEFAULT_PROMPT = """你是小红书 AI 自媒体的选题助手。
请完整阅读本次提供的参考素材，结合我的账号方向，扩展我可以制作的选题。

要求：
1. 选题用一句话讲清楚，不写脚本，不输出长分析。
2. 先提炼参考作品的具体问题和吸引点，再换人群、任务、场景、工具领域或结果。
3. 可以借鉴对比、合集、单个技巧、成品展示等模板，不照搬原文，不只换近义词凑数。
4. 起号视频、软件测评／商单样片、工作流与小成品演示均可；以符合我的账号方向为准。
5. 参考标题里的成绩、效果和省时说法不是我的实测，不编经历、合作或数据。
6. 参考素材缺失的口播、图片文字、功能和价格，不得自行补造为事实。
7. 与已有选题去重。同一具体问题不要拆成几条相似的题目。
8. 每个选题保留对应素材 ID。生成后进入待选区，由我决定是否确认。

账号方向、参考原文、已有选题和生成数量由工作台自动附加。"""

def validate_schedule_times(times):
    if not isinstance(times, (list, tuple)):
        raise ValueError("定时时段必须是时间列表")
    cleaned = []
    for item in times:
        m = re.fullmatch(r"\s*([01]?\d|2[0-3]):([0-5]\d)\s*", str(item or ""))
        if not m:
            raise ValueError(f"时间格式无效：{item}（需为 24 小时制 HH:MM，如 10:10）")
        val = f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"
        if val not in cleaned:
            cleaned.append(val)
    if not 1 <= len(cleaned) <= 6:
        raise ValueError("请保留 1—6 个定时时间点")
    return sorted(cleaned)


DEFAULT_FEATURES = {
    "sponsor": False,
    "extra_platforms": False,
    "getnote": False,
    "tikhub": False,
    "feishu": False,
}

DEFAULT_SETTINGS = {
    "brand_name": "自媒体",
    "brand_sub": "工作台",
    "account_name": "",
    "bound_workspace": "",
    "audience": "",
    "direction": "",
    "scopes": list(DEFAULT_SCOPES),
    "features": dict(DEFAULT_FEATURES),
    "setup_completed": False,
    "git_sync_enabled": False,
    "keywords": [],
    "sort_type": "综合",
    "time_filter": "一周内",
    "note_type": "视频笔记",
    "min_likes": 100,
    "max_items": 5,
    "max_calls": 2,
    "tikhub_monthly_limit": 40,
    "topic_count": 5,
    "prompt": DEFAULT_PROMPT,
    "builder": "none",
    "openai_base_url": "",
    "openai_model": "",
    "metrics_schedule_enabled": False,
    "metrics_schedule_times": ["10:10", "22:10"],
    "metrics_schedule_ai_brief": False,
    "publish_schedule_time": "18:30",
    "publish_schedule_jitter": 5,
    "publish_declaration": "personal_opinion",
    "publish_enable_original": True,
    "publish_xhs_ai_note": True,
    "publish_wx_hide_location": True,
    "publish_auto_submit": True,
    "publish_bili_partition": "人工智能",
}

DEFAULT_CONFIG = {
    "schema": "ai-media-workbench/v2",
    "version": VERSION,
    "account_name": "",
    "audience": "",
    "direction": "",
    "formats": [],
    "known_tools": [],
    "accounts": [],
    "tikhub_enabled": False,
    "tikhub_unlocked_until": "",
    "next_bm_seq": 1,
    "next_cr_seq": 1,
    **DEFAULT_SETTINGS,
}

TABLE_FILES = {
    "materials": "cases.json",
    "creators": "creators.json",
    "topics": "topics.json",
    "deals": "deals.json",
    "cocreate": "cocreate.json",
}
REF_CODE_RULES = {
    "materials": ("BM-", "next_bm_seq"),
    "creators": ("CR-", "next_cr_seq"),
}

_MEM_LOCKS = {}
_MEM_LOCKS_GUARD = threading.Lock()
_LOCK_STATE = threading.local()
_TABLE_CACHE = {}
_TABLE_CACHE_LOCK = threading.Lock()


def _root_mem_lock(root_key: str) -> threading.RLock:
    with _MEM_LOCKS_GUARD:
        lk = _MEM_LOCKS.get(root_key)
        if lk is None:
            lk = threading.RLock()
            _MEM_LOCKS[root_key] = lk
        return lk


def normalize_metrics(doc):
    """Unify metrics into a single {likes, saves, comments} dict without top-level duplicates."""
    raw = doc.get("metrics") if isinstance(doc.get("metrics"), dict) else {}
    likes = raw.get("likes", doc.get("likes"))
    saves = raw.get("saves", doc.get("collects"))
    comments = raw.get("comments", doc.get("comments"))
    return {"likes": likes, "saves": saves, "comments": comments}


def compact_material(doc):
    """Strip redundant legacy fields while keeping full UI/API compatibility."""
    out = dict(doc)
    out["metrics"] = normalize_metrics(out)
    for dup in ("likes", "collects", "comments", "batch_ids", "first_batch_id", "title_source", "category"):
        out.pop(dup, None)
    if out.get("original_title_verified") is True:
        out.pop("original_title_verified", None)
    return out


def _infer_benchmark_platform(platform="", item_id="", url=""):
    raw = str(platform or "").strip().lower()
    if raw in ("douyin", "抖音", "dy"):
        return "douyin"
    if raw in ("xiaohongshu", "小红书", "xhs"):
        return "xiaohongshu"
    sid = str(item_id or "").strip()
    if sid.startswith(("dy:", "dy_creator:")):
        return "douyin"
    if sid.startswith(("xhs:", "creator:")):
        return "xiaohongshu"
    u = str(url or "").strip().lower()
    if "douyin.com" in u:
        return "douyin"
    return "xiaohongshu"


_STRUCTURED_KEYS = {
    "笔记ID", "笔记id", "作品ID", "作品id", "视频ID", "视频id",
    "笔记链接", "作品链接", "视频链接",
    "笔记类型", "作品类型", "视频类型",
    "笔记标题", "作品标题",
    "笔记内容", "作品内容", "视频描述",
    "笔记话题", "作品话题", "视频话题",
    "点赞量", "点赞数", "收藏量", "收藏数", "评论量", "评论数", "分享量", "分享数",
    "发布日期", "发布时间", "更新时间", "IP地址", "IP属地",
    "博主ID", "博主id", "作者ID", "达人UID",
    "博主链接", "作者链接", "达人链接",
    "博主昵称", "博主名称", "作者昵称", "达人昵称",
    "作者", "小红书号", "抖音号", "粉丝数", "获赞与收藏", "获赞", "博主简介", "作者简介", "达人简介",
    "图片数量", "笔记封面链接", "作品封面链接", "视频封面链接", "封面链接",
    "笔记图片链接", "作品图片链接", "视频图片链接",
    "笔记视频时长", "笔记视频链接", "视频时长", "视频文件链接",
    "来源关键词", "采集时间", "视频文稿",
}
_FIELD_LINE_RE = re.compile(r"^\s*(" + "|".join(re.escape(k) for k in sorted(_STRUCTURED_KEYS, key=len, reverse=True)) + r")\s*[:：]\s*(.*)$")


def _parse_duration_sec(val):
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        return round(float(val), 2) if val >= 0 else None
    s = str(val).strip()
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        return round(float(s), 2)
    m = re.fullmatch(r"(\d+):(\d{1,2}):(\d{1,2})", s)
    if m:
        return round(int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)), 2)
    m2 = re.fullmatch(r"(?:(\d+)\s*小时)?(?:(\d+)\s*分)?(?:(\d+)\s*秒)?", s)
    if m2 and any(g is not None for g in m2.groups()):
        return round(int(m2.group(1) or 0) * 3600 + int(m2.group(2) or 0) * 60 + int(m2.group(3) or 0), 2)
    return None


def _parse_int_metric(val):
    return _shared_parse_int_metric(val)


def _parse_published_time(val):
    s = " ".join(str(val or "").split()).strip()
    if not s:
        return ""
    m = re.match(r"^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?", s)
    if not m:
        return ""
    if m.group(2):
        sec = m.group(3) or "00"
        return f"{m.group(1)}T{m.group(2)}:{sec}+08:00"
    return m.group(1)


def _extract_hashtags(topic_str, content_str):
    if topic_str and str(topic_str).strip():
        parts = [x.strip() for x in re.split(r"[,，、\n]+", str(topic_str)) if x.strip()]
        cleaned, seen = [], set()
        for p in parts:
            t = re.sub(r"\[话题\]#?$", "", p.lstrip("#")).strip()
            if t and t.lower() not in seen:
                seen.add(t.lower())
                cleaned.append("#" + t[:28])
        return cleaned[:15]
    return _shared_extract_hashtags(content_str, limit=15)


def parse_structured_notes(text):
    """Parse one or more structured note blocks (e.g. copied from 社媒助手) into lightweight dicts."""
    blocks = []
    cur = {}
    last_key = None
    _id_keys = ("笔记ID", "笔记id", "作品ID", "作品id", "视频ID", "视频id")
    _url_keys = ("笔记链接", "作品链接", "视频链接")
    _title_keys = ("笔记标题", "作品标题")
    for raw_line in str(text or "").splitlines():
        m = _FIELD_LINE_RE.match(raw_line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            has_id_or_url = any(k in cur for k in (*_id_keys, *_url_keys))
            if (
                (key in _id_keys and has_id_or_url)
                or (key in _url_keys and any(k in cur for k in _url_keys))
                or (key in _title_keys and any(k in cur for k in _title_keys) and has_id_or_url)
            ):
                blocks.append(cur)
                cur = {}
            cur[key] = val
            last_key = key
        elif last_key is not None:
            stripped = raw_line.strip()
            if not stripped:
                continue
            if re.fullmatch(r"[-=*_—]{3,}", stripped):
                last_key = None
                continue
            if last_key in (*_id_keys, *_url_keys, "博主链接", "作者链接", "达人链接", "笔记封面链接", "作品封面链接", "视频封面链接", "封面链接", "笔记视频链接", "视频文件链接"):
                continue
            cur[last_key] = (cur.get(last_key, "") + "\n" + stripped).strip()
    if cur:
        blocks.append(cur)

    items = []
    for b in blocks:
        raw_nid = (b.get("笔记ID") or b.get("笔记id") or b.get("作品ID") or b.get("作品id") or b.get("视频ID") or b.get("视频id") or "").strip()
        raw_url = (b.get("笔记链接") or b.get("作品链接") or b.get("视频链接") or "").strip()
        is_dy_hint = (
            raw_nid.lower().startswith("dy:")
            or bool(re.fullmatch(r"\d{10,25}", raw_nid))
            or ("douyin.com" in raw_url.lower())
            or any(k in b for k in ("作品ID", "作品链接", "视频ID", "视频描述", "抖音号"))
        )
        nid = ""
        if is_dy_hint:
            clean_dy = re.sub(r"^dy:", "", raw_nid, flags=re.IGNORECASE).strip()
            if re.fullmatch(r"\d{10,25}", clean_dy):
                nid = clean_dy
        elif raw_nid and re.fullmatch(r"(?:xhs:)?[0-9a-fA-F]{24}", raw_nid, flags=re.IGNORECASE):
            nid = re.sub(r"^xhs:", "", raw_nid, flags=re.IGNORECASE).lower()

        url = ""
        if raw_url:
            try:
                url = share_url(raw_url)
            except ValueError:
                url = ""
        if not url and nid:
            url = f"https://www.douyin.com/video/{nid}" if is_dy_hint else ("https://www.xiaohongshu.com/explore/" + nid.lower())
        if not url:
            continue
        plat = "douyin" if (is_dy_hint or "douyin.com" in url.lower()) else "xiaohongshu"
        if nid:
            key = f"dy:{nid}" if plat == "douyin" else f"xhs:{nid.lower()}"
        else:
            key = source_id(url)
        title = " ".join((b.get("笔记标题") or b.get("作品标题") or "").split()).strip()[:200]
        author = " ".join((b.get("博主昵称") or b.get("博主名称") or b.get("作者昵称") or b.get("达人昵称") or b.get("作者") or "").split()).strip()[:80]
        cover = (b.get("笔记封面链接") or b.get("作品封面链接") or b.get("视频封面链接") or b.get("封面链接") or "").strip()
        if cover and not cover.startswith(("http://", "https://")):
            cover = ""
        content_raw = b.get("笔记内容") or b.get("作品内容") or b.get("视频描述") or ""
        hashtags = _extract_hashtags(b.get("笔记话题") or b.get("作品话题") or b.get("视频话题") or "", content_raw)
        metrics = {
            "likes": _parse_int_metric(b.get("点赞量") if "点赞量" in b else b.get("点赞数")),
            "saves": _parse_int_metric(b.get("收藏量") if "收藏量" in b else b.get("收藏数")),
            "comments": _parse_int_metric(b.get("评论量") if "评论量" in b else b.get("评论数")),
        }
        pub = _parse_published_time(b.get("发布时间", ""))
        author_fans = _parse_int_metric(b.get("粉丝数"))
        author_url = (b.get("博主链接") or b.get("作者链接") or b.get("达人链接") or "").strip()
        if author_url and not author_url.startswith(("http://", "https://")):
            author_url = ""
        share_count = _parse_int_metric(b.get("分享量") if "分享量" in b else b.get("分享数"))
        author_uid = (b.get("博主ID") or b.get("博主id") or b.get("作者ID") or b.get("达人UID") or "").strip()[:120]
        author_xhs_id = (b.get("小红书号") or b.get("抖音号") or "").strip()[:60]
        author_inter = _parse_int_metric(b.get("获赞与收藏") if "获赞与收藏" in b else b.get("获赞"))
        author_bio = (b.get("博主简介") or b.get("作者简介") or b.get("达人简介") or "").strip()[:500]
        note_type = (b.get("笔记类型") or b.get("作品类型") or b.get("视频类型") or "").strip()[:16]
        content = content_raw.strip()
        upd_time = _parse_published_time(b.get("更新时间", ""))
        cap_raw = (b.get("采集时间") or "").strip()
        captured_at = _parse_published_time(cap_raw) or cap_raw[:32]
        create_date = (b.get("发布日期") or "").strip()[:40]
        ip_loc = (b.get("IP地址") or b.get("IP属地") or "").strip()[:40]
        img_count = _parse_int_metric(b.get("图片数量"))
        raw_img_urls = [u.strip() for u in (b.get("笔记图片链接") or b.get("作品图片链接") or b.get("视频图片链接") or "").splitlines() if u.strip().startswith(("http://", "https://"))]
        dur_raw = (b.get("笔记视频时长") or b.get("视频时长") or "").strip()
        dur_sec = _parse_duration_sec(dur_raw)
        video_play_url = (b.get("笔记视频链接") or b.get("视频文件链接") or (b.get("视频链接") if plat == "xiaohongshu" else "") or "").strip()
        if video_play_url and not video_play_url.startswith(("http://", "https://")):
            video_play_url = ""
        video_transcript = (b.get("视频文稿") or "").strip()
        kw_raw = (b.get("来源关键词") or "").strip()
        search_keywords = [x.strip() for x in re.split(r"[,，、\n]+", kw_raw) if x.strip()][:10] if kw_raw else []
        rec = {
            "id": key,
            "platform": plat,
            "url": url,
            "title": title,
            "author": author,
            "cover_url": cover,
            "hashtags": hashtags,
            "metrics": metrics,
            "source": "个人收集",
        }
        if nid:
            rec["note_id"] = nid if plat == "douyin" else nid.lower()
        if note_type:
            rec["note_type"] = note_type
        if content:
            rec["content"] = content
        if share_count is not None:
            rec["share_count"] = share_count
        if pub:
            rec["published_at"] = pub
        if upd_time:
            rec["note_updated_at"] = upd_time
        if create_date:
            rec["create_date"] = create_date
        if ip_loc:
            rec["ip_location"] = ip_loc
        if author_fans is not None:
            rec["author_fans"] = author_fans
            rec["fans_captured_at"] = (captured_at[:10] if captured_at else now()[:10])
        if author_url:
            rec["author_url"] = author_url
        if author_uid:
            rec["author_uid"] = author_uid
        if author_xhs_id:
            rec["author_xhs_id"] = author_xhs_id
        if author_inter is not None:
            rec["author_likes_saves"] = author_inter
        if author_bio:
            rec["author_bio"] = author_bio
        if img_count is not None:
            rec["image_count"] = img_count
        if raw_img_urls:
            rec["image_urls"] = raw_img_urls
        if dur_sec is not None:
            rec["duration_sec"] = dur_sec
        if dur_raw:
            rec["duration_text"] = dur_raw[:32]
        if video_play_url:
            rec["video_play_url"] = video_play_url
        if video_transcript:
            rec["video_transcript"] = video_transcript
        if search_keywords:
            rec["search_keywords"] = search_keywords
        if captured_at:
            rec["captured_at"] = captured_at
        items.append(rec)
    return items


_CREATOR_KEYS = {
    "博主名称", "博主昵称", "作者昵称", "达人昵称", "名称", "昵称", "用户名", "账号名称",
    "小红书号", "红薯号", "抖音号", "博主ID", "博主id", "作者sec_uid", "达人加密UID", "达人UID", "账号ID",
    "IP属地", "IP地址", "属地", "IP",
    "简介", "个人简介", "博主简介", "作者简介", "达人简介", "签名", "个性签名",
    "性别", "博主性别", "达人性别", "地区", "所在地区", "城市",
    "关注", "关注数",
    "粉丝", "粉丝数",
    "获赞与收藏", "获赞收藏", "获赞", "赞藏数", "点赞与收藏", "获赞与收藏数",
    "笔记数", "作品数", "作品总数", "作品数量", "发布作品数",
    "头像", "头像链接", "博主头像链接", "作者头像链接", "达人头像链接", "封面链接",
    "主页链接", "博主链接", "作者链接", "达人链接", "主页",
    "博主蒲公英链接", "蒲公英链接", "蒲公英",
    "采集时间", "更新时间", "入库时间",
    "内容方向", "方向", "借鉴点", "分组",
    "职业标签", "地区标签", "生日标签", "学校标签", "来源关键词",
}
_CREATOR_MULTILINE_KEYS = {"简介", "个人简介", "博主简介", "作者简介", "达人简介", "签名", "个性签名", "内容方向", "方向", "借鉴点"}
_CREATOR_LINE_RE = re.compile(r"^\s*(" + "|".join(re.escape(k) for k in sorted(_CREATOR_KEYS, key=len, reverse=True)) + r")\s*[:：]\s*(.*)$")


def parse_structured_creator(text):
    """Parse structured profile block(s) (e.g. from 社媒助手) or a plain creator name into profile dict."""
    raw = str(text or "").strip()
    if not raw:
        return []
    blocks = []
    cur = {}
    last_key = None
    for raw_line in raw.splitlines():
        m = _CREATOR_LINE_RE.match(raw_line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if (key in ("博主名称", "博主昵称", "名称", "昵称", "用户名", "账号名称") and any(
                k in cur for k in ("博主名称", "博主昵称", "名称", "昵称", "用户名", "账号名称")
            )) or (key in ("博主ID", "博主id") and any(k in cur for k in ("博主ID", "博主id", "博主链接"))):
                blocks.append(cur)
                cur = {}
            cur[key] = val
            last_key = key
        elif last_key in _CREATOR_MULTILINE_KEYS:
            stripped = raw_line.strip()
            if stripped and not re.match(r"^[^\s:：]{1,18}\s*[:：]\s*\S", stripped):
                cur[last_key] = (cur.get(last_key, "") + "\n" + stripped).strip()
            else:
                last_key = None
    if cur:
        blocks.append(cur)

    if not blocks:
        lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
        if lines:
            first_url = next((ln for ln in lines if ln.startswith(("http://", "https://"))), "")
            name_line = next((ln for ln in lines if not ln.startswith(("http://", "https://"))), "")
            if name_line:
                return [{"name": name_line[:80], "profile_url": first_url}]
        return []

    def _first(b, *keys):
        for k in keys:
            if b.get(k):
                return b[k].strip()
        return ""

    def _clean_url(u):
        u = (u or "").strip()
        if u and u.startswith(("www.xiaohongshu.com", "pgy.xiaohongshu.com", "www.douyin.com", "sns-")):
            u = "https://" + u
        return u if u.startswith(("http://", "https://")) else ""

    out = []
    for b in blocks:
        name = " ".join(_first(b, "博主名称", "博主昵称", "作者昵称", "达人昵称", "名称", "昵称", "用户名", "账号名称").split())[:80]
        sec_uid = _first(b, "作者sec_uid", "达人加密UID")[:120]
        douyin_uid = _first(b, "达人UID")[:60]
        profile_url = _clean_url(_first(b, "主页链接", "博主链接", "作者链接", "达人链接", "主页"))
        plat = _infer_benchmark_platform(
            "douyin" if (sec_uid or "抖音号" in b or "douyin.com" in profile_url.lower()) else "",
            "",
            profile_url,
        )
        platform_uid = (sec_uid if plat == "douyin" else "") or _first(b, "博主ID", "博主id", "账号ID")[:120]
        xhs_id = _first(b, "小红书号", "红薯号", "抖音号")[:60]
        ip_loc = _first(b, "IP属地", "IP地址", "属地", "IP")[:40]
        bio = _first(b, "简介", "个人简介", "博主简介", "作者简介", "达人简介", "签名", "个性签名")[:500]
        gender = _first(b, "性别", "博主性别", "达人性别")[:16]
        region = _first(b, "地区", "所在地区", "城市")[:40]
        cover_url = _clean_url(_first(b, "头像", "头像链接", "博主头像链接", "作者头像链接", "达人头像链接", "封面链接"))
        pgy_url = "" if plat == "douyin" else _clean_url(_first(b, "博主蒲公英链接", "蒲公英链接", "蒲公英"))
        cap_raw = _first(b, "采集时间", "更新时间", "入库时间")
        captured_at = _parse_published_time(cap_raw) or cap_raw[:32]
        if not name and (xhs_id or platform_uid):
            name = xhs_id or platform_uid
        if not name:
            continue
        rec = {
            "platform": plat,
            "name": name,
            "platform_uid": platform_uid,
            "xhs_id": xhs_id,
            "ip_location": ip_loc,
            "bio": bio,
            "gender": gender,
            "region": region,
            "following_count": _parse_int_metric(_first(b, "关注", "关注数")),
            "fans_count": _parse_int_metric(_first(b, "粉丝", "粉丝数")),
            "likes_saves_count": _parse_int_metric(_first(b, "获赞与收藏", "获赞收藏", "获赞", "赞藏数", "点赞与收藏", "获赞与收藏数")),
            "notes_count": _parse_int_metric(_first(b, "笔记数", "作品数", "作品总数", "作品数量", "发布作品数")),
            "profile_url": profile_url,
            "cover_url": cover_url,
            "pgy_url": pgy_url,
            "captured_at": captured_at,
            "direction": _first(b, "内容方向", "方向")[:300],
            "learn": _first(b, "借鉴点")[:400],
            "group": _first(b, "分组") or "AI 工具 / AI 教程",
            "profession_tag": _first(b, "职业标签")[:60],
            "location_tag": _first(b, "地区标签")[:60],
            "birthday_tag": _first(b, "生日标签")[:60],
            "college_tag": _first(b, "学校标签")[:80],
        }
        if sec_uid:
            rec["sec_uid"] = sec_uid
        if douyin_uid:
            rec["douyin_uid"] = douyin_uid
        kw_raw = _first(b, "来源关键词")
        if kw_raw:
            rec["search_keywords"] = [x.strip() for x in re.split(r"[,，、\n]+", kw_raw) if x.strip()][:10]
        if rec["location_tag"] and not rec["region"]:
            rec["region"] = rec["location_tag"]
        out.append(rec)
    return out


def initialize(root, builder=None):
    root = Path(root).expanduser().resolve()
    cfg_path = root / "config.json"
    if cfg_path.exists():
        return {"root": str(root), "created": False}
    root.mkdir(parents=True, exist_ok=True)
    cfg = dict(DEFAULT_CONFIG)
    if builder:
        cfg["builder"] = builder
    atomic_json(cfg_path, cfg)
    for filename in TABLE_FILES.values():
        p = root / filename
        if not p.exists():
            atomic_json(p, [])
    return {"root": str(root), "created": True}


class Store:
    """Thread-safe, process-safe store backed by unified SQLite (workbench.db) with JSON backup mirrors."""

    def __init__(self, root, recover=False, service_sink=None):
        self.root = Path(root).expanduser().resolve()
        self.config_path = self.root / "config.json"
        self.db_path = unified_db.db_path_for(self.root)
        if not self.config_path.exists() and not self.db_path.exists():
            raise ValueError("这里还没有内容库，请先运行 workbench.py init")
        self._service_sink = service_sink
        self._local_services = {}
        try:
            unified_db.migrate_json_if_needed(self.root, TABLE_FILES)
        except Exception:
            pass
        if not self.config_path.exists() and unified_db.read_kv(self.root, "config") is None:
            raise ValueError("这里还没有内容库，请先运行 workbench.py init")

    def close(self):
        pass

    @contextlib.contextmanager
    def _locked(self):
        root_key = str(self.root)
        depths = getattr(_LOCK_STATE, "depths", None)
        if depths is None:
            depths = {}
            _LOCK_STATE.depths = depths
        depth = depths.get(root_key, 0)
        if depth > 0:
            depths[root_key] = depth + 1
            try:
                yield
            finally:
                depths[root_key] = depth
            return
        lock_dir = self.root / ".ai"
        lock_dir.mkdir(parents=True, exist_ok=True)
        lock_path = lock_dir / "store.lock"
        with _root_mem_lock(root_key):
            with lock_path.open("a+b") as fh:
                fcntl.flock(fh, fcntl.LOCK_EX)
                depths[root_key] = 1
                try:
                    yield
                finally:
                    depths[root_key] = 0
                    fcntl.flock(fh, fcntl.LOCK_UN)

    def _table_path(self, table):
        if table not in TABLE_FILES:
            raise ValueError("未知数据区：" + str(table))
        return self.root / TABLE_FILES[table]

    def _assign_missing_ref_codes(self, table, items, persist=True):
        if table not in REF_CODE_RULES or not isinstance(items, list):
            return False
        prefix, seq_key = REF_CODE_RULES[table]
        pat = re.compile(rf"^{re.escape(prefix)}(\d+)$")
        seen = set()
        need_idxs = []
        max_num = 0
        for idx, it in enumerate(items):
            if not isinstance(it, dict):
                continue
            rc = str(it.get("ref_code") or "").strip().upper()
            m = pat.fullmatch(rc)
            if not m or rc in seen:
                need_idxs.append(idx)
            else:
                it["ref_code"] = rc
                seen.add(rc)
                max_num = max(max_num, int(m.group(1)))
        if not need_idxs:
            return False
        cfg = read_json(self.config_path, default={})
        if not isinstance(cfg, dict):
            cfg = {}
        try:
            cfg_seq = int(cfg.get(seq_key) or 1)
        except (TypeError, ValueError):
            cfg_seq = 1
        seq = max(1, cfg_seq, max_num + 1)

        def _sort_key(idx):
            it = items[idx]
            ts = str(it.get("created_at") or it.get("captured_at") or it.get("published_at") or it.get("updated_at") or "")
            return (ts or "9999", str(it.get("id") or ""), idx)

        for idx in sorted(need_idxs, key=_sort_key):
            code = f"{prefix}{seq:03d}"
            while code in seen:
                seq += 1
                code = f"{prefix}{seq:03d}"
            items[idx]["ref_code"] = code
            seen.add(code)
            seq += 1
        cfg[seq_key] = seq
        atomic_json(self.config_path, cfg)
        if persist:
            self._write_table(table, items)
        return True

    def _read_table(self, table, ensure_ref_codes=False):
        if table not in TABLE_FILES:
            raise ValueError("未知数据区：" + str(table))
        items = unified_db.read_table(self.root, table)
        if not items:
            # Fallback auto-heal from JSON backup if DB table is empty
            path = self._table_path(table)
            data = read_json(path, default=[])
            if isinstance(data, list) and data:
                items = data
                unified_db.write_table(self.root, table, items)
        if ensure_ref_codes and table in REF_CODE_RULES and items:
            self._assign_missing_ref_codes(table, items, persist=True)
        return items

    def _write_table(self, table, rows):
        unified_db.write_table(self.root, table, rows)
        path = self._table_path(table)
        atomic_json(path, rows)
        cache_key = (str(self.root), table)
        try:
            st = path.stat()
            sig = (st.st_mtime_ns, st.st_size)
            with _TABLE_CACHE_LOCK:
                _TABLE_CACHE[cache_key] = (sig, copy.deepcopy(rows))
        except OSError:
            with _TABLE_CACHE_LOCK:
                _TABLE_CACHE.pop(cache_key, None)

    def mutate(self, table, fn):
        """Run fn(items) -> (new_items, result) atomically under the root lock."""
        with self._locked():
            items = self._read_table(table)
            next_items, result = fn(items)
            if next_items is not None:
                if table in REF_CODE_RULES:
                    self._assign_missing_ref_codes(table, next_items, persist=False)
                self._write_table(table, next_items)
            return result

    def all(self, table):
        with self._locked():
            return self._read_table(table)

    def rows(self, table):
        return self.all(table)

    def get(self, table, key):
        for item in self.all(table):
            if item.get("id") == key:
                return item
        return None

    def resolve_ref(self, ref):
        raw = str(ref or "").strip()
        if not raw:
            return None
        up = raw.upper()
        m_bm = re.fullmatch(r"BM[-_]?(\d+)", up)
        m_cr = re.fullmatch(r"CR[-_]?(\d+)", up)
        bm_target = f"BM-{int(m_bm.group(1)):03d}" if m_bm else ""
        cr_target = f"CR-{int(m_cr.group(1)):03d}" if m_cr else ""
        for item in self.all("materials"):
            if item.get("id") == raw or (bm_target and str(item.get("ref_code") or "").upper() == bm_target) or item.get("note_id") == raw:
                return ("material", item)
        for item in self.all("creators"):
            if item.get("id") == raw or (cr_target and str(item.get("ref_code") or "").upper() == cr_target) or item.get("platform_uid") == raw or item.get("xhs_id") == raw:
                return ("creator", item)
        return None

    def row(self, table, key):
        return self.get(table, key)

    def put(self, table, key, doc):
        entry = compact_material(doc) if table == "materials" else dict(doc)
        entry["id"] = key
        with self._locked():
            items = self._read_table(table)
            for idx, existing in enumerate(items):
                if existing.get("id") == key:
                    if existing.get("ref_code") and not entry.get("ref_code"):
                        entry["ref_code"] = existing["ref_code"]
                    items[idx] = entry
                    self._assign_missing_ref_codes(table, items, persist=False)
                    self._write_table(table, items)
                    return entry
            items.append(entry)
            self._assign_missing_ref_codes(table, items, persist=False)
            self._write_table(table, items)
            return entry

    def save_row(self, table, doc):
        return self.put(table, doc["id"], doc)

    def delete_row(self, table, key):
        with self._locked():
            items = [x for x in self._read_table(table) if x.get("id") != key]
            self._write_table(table, items)

    def delete_rows(self, table, keys):
        target = set(keys)
        with self._locked():
            items = self._read_table(table)
            kept = [x for x in items if x.get("id") not in target]
            removed = [x.get("id") for x in items if x.get("id") in target]
            if removed:
                self._write_table(table, kept)
            return removed

    def record_service(self, name, info):
        self._local_services[name] = info
        if self._service_sink is not None:
            self._service_sink(name, info)

    def services(self):
        return {name: self._local_services.get(name, {"status": "未测试"}) for name in ("getnote", "tikhub")}

    def _read_raw_config(self):
        cfg = unified_db.read_kv(self.root, "config", default=None)
        if isinstance(cfg, dict):
            return cfg
        return read_json(self.config_path, default={})

    def _save_raw_config(self, cfg):
        unified_db.write_kv(self.root, "config", cfg)
        atomic_json(self.config_path, cfg)

    def config(self):
        with self._locked():
            data = self._read_raw_config()
            return {**DEFAULT_CONFIG, **data}

    def scopes(self):
        sc = self.config().get("scopes")
        if isinstance(sc, list):
            cleaned = [str(x).strip() for x in sc if str(x).strip()]
            if cleaned:
                return cleaned
        return list(DEFAULT_SCOPES)

    def default_scope(self):
        return self.scopes()[0]

    def _ledger_path(self):
        return self.root / "tikhub_ledger.json"

    def _read_ledger(self):
        data = unified_db.read_kv(self.root, "tikhub_ledger", default=None)
        if not isinstance(data, dict):
            data = read_json(self._ledger_path(), default={})
        if not isinstance(data, dict):
            data = {}
        data.setdefault("months", {})
        data.setdefault("recent", [])
        return data

    def _save_ledger(self, ledger):
        unified_db.write_kv(self.root, "tikhub_ledger", ledger)
        atomic_json(self._ledger_path(), ledger)

    def _current_month(self):
        return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m")

    def _parse_unlock_until(self, until_raw: str):
        if not until_raw:
            return None
        try:
            dt_val = datetime.datetime.fromisoformat(until_raw.replace("Z", "+00:00"))
            if dt_val.tzinfo is None:
                dt_val = dt_val.replace(tzinfo=datetime.timezone.utc)
            return dt_val
        except (ValueError, TypeError):
            return None

    def tikhub_status(self):
        with self._locked():
            raw_cfg = self._read_raw_config()
            cfg = {**DEFAULT_CONFIG, **raw_cfg}
            ledger = self._read_ledger()
            month = self._current_month()
            month_used = int((ledger.get("months") or {}).get(month, 0))
            monthly_limit = max(1, int(cfg.get("tikhub_monthly_limit") or 40))
            until_raw = str(cfg.get("tikhub_unlocked_until") or "").strip()
            now_dt = datetime.datetime.now(datetime.timezone.utc)
            unlocked = False
            remaining_sec = 0
            if until_raw:
                until_dt = self._parse_unlock_until(until_raw)
                if until_dt is not None:
                    diff = int((until_dt - now_dt).total_seconds())
                    if diff > 0:
                        unlocked = True
                        remaining_sec = diff
            return {
                "unlocked": unlocked and month_used < monthly_limit,
                "manual_unlocked": unlocked,
                "unlocked_until": until_raw if unlocked else "",
                "remaining_minutes": (remaining_sec + 59) // 60 if unlocked else 0,
                "month": month,
                "month_used": month_used,
                "monthly_limit": monthly_limit,
                "month_remaining": max(0, monthly_limit - month_used),
                "recent": list(ledger.get("recent") or [])[:8],
            }

    def reserve_tikhub_call(self, endpoint, note=""):
        """Atomically verify unlock & monthly limit, then increment usage ledger."""
        with self._locked():
            raw_cfg = self._read_raw_config()
            cfg = {**DEFAULT_CONFIG, **raw_cfg}
            until_raw = str(cfg.get("tikhub_unlocked_until") or "").strip()
            until_dt = self._parse_unlock_until(until_raw)
            now_dt = datetime.datetime.now(datetime.timezone.utc)
            unlocked = bool(until_dt is not None and (until_dt - now_dt).total_seconds() > 0)
            if not unlocked:
                if raw_cfg.get("tikhub_enabled") or until_raw:
                    raw_cfg["tikhub_enabled"] = False
                    raw_cfg["tikhub_unlocked_until"] = ""
                    self._save_raw_config(raw_cfg)
                raise ValueError("tikhub_disabled：TikHub 默认关闭省用，请先在设置页点击「临时解锁（30 分钟自动关闭）」")
            ledger = self._read_ledger()
            month = self._current_month()
            months = ledger.setdefault("months", {})
            used = int(months.get(month, 0))
            monthly_limit = max(1, int(cfg.get("tikhub_monthly_limit") or 40))
            if used >= monthly_limit:
                raise ValueError(f"monthly_limit：本月 TikHub 调用已达上限（{used}/{monthly_limit}），已拦截防误烧")
            months[month] = used + 1
            recent = ledger.setdefault("recent", [])
            recent.insert(0, {"at": now(), "month": month, "endpoint": str(endpoint), "note": str(note)[:120]})
            ledger["recent"] = recent[:30]
            self._save_ledger(ledger)
            return months[month]

    def unlock_tikhub(self, minutes=30):
        mins = max(5, min(60, int(minutes or 30)))
        until = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=mins)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        with self._locked():
            cfg = self._read_raw_config()
            cfg["tikhub_enabled"] = True
            cfg["tikhub_unlocked_until"] = until
            self._save_raw_config(cfg)
        return self.tikhub_status()

    def lock_tikhub(self):
        with self._locked():
            cfg = self._read_raw_config()
            cfg["tikhub_enabled"] = False
            cfg["tikhub_unlocked_until"] = ""
            self._save_raw_config(cfg)
        return self.tikhub_status()

    def record_tikhub_call(self, endpoint, note=""):
        with self._locked():
            ledger = self._read_ledger()
            month = self._current_month()
            months = ledger.setdefault("months", {})
            months[month] = int(months.get(month, 0)) + 1
            recent = ledger.setdefault("recent", [])
            recent.insert(0, {"at": now(), "month": month, "endpoint": str(endpoint), "note": str(note)[:120]})
            ledger["recent"] = recent[:30]
            atomic_json(self._ledger_path(), ledger)
            return months[month]

    def settings(self):
        cfg = self.config()
        return {k: cfg.get(k, DEFAULT_SETTINGS[k]) for k in DEFAULT_SETTINGS}

    def configure(self, patch):
        allowed = {"brand_name", "brand_sub", "account_name", "bound_workspace", "audience", "direction", "formats", "known_tools", "keywords", "accounts", "scopes", "features", "setup_completed", "git_sync_enabled", "min_likes", "max_calls", "tikhub_enabled", "builder", "openai_base_url", "openai_model"}
        if set(patch) - allowed:
            raise ValueError("配置包含不支持的字段；凭证请用专用配置命令保存")
        if "max_calls" in patch and (type(patch["max_calls"]) is not int or not 1 <= patch["max_calls"] <= 10):
            raise ValueError("工作台每批 TikHub 上限应为 1—10 次")
        if "min_likes" in patch and (type(patch["min_likes"]) is not int or patch["min_likes"] < 0):
            raise ValueError("点赞下限必须为非负整数")
        if "tikhub_enabled" in patch and type(patch["tikhub_enabled"]) is not bool:
            raise ValueError("TikHub 开关应为布尔值")
        if "builder" in patch and patch["builder"] not in VALID_BUILDERS:
            raise ValueError("不支持的模型引擎：" + str(patch["builder"]))
        with self._locked():
            cfg = self.config()
            cfg.update(patch)
            self._save_raw_config(cfg)
            return cfg

    def update_settings(self, patch):
        if set(patch) - set(DEFAULT_SETTINGS):
            raise ValueError("设置中有未知字段")
        with self._locked():
            cfg = self.config()
            d = {**self.settings(), **patch}
            if d["builder"] not in VALID_BUILDERS:
                raise ValueError("不支持的模型引擎：" + str(d["builder"]))
            for key, upper in (("max_items", 10), ("max_calls", 10), ("topic_count", 10), ("tikhub_monthly_limit", 500)):
                if type(d[key]) is not int or not 1 <= d[key] <= upper:
                    raise ValueError("数量需在 1—" + str(upper) + " 之间")
            if type(d["min_likes"]) is not int or d["min_likes"] < 0:
                raise ValueError("点赞下限必须为非负整数")
            if d["sort_type"] not in ("综合", "最新", "最多点赞", "最多评论", "最多收藏") or d["time_filter"] not in ("不限", "一天内", "一周内", "半年内") or d["note_type"] not in ("不限", "视频笔记", "普通笔记"):
                raise ValueError("不支持的筛选条件")
            if not isinstance(d["keywords"], list) or len(d["keywords"]) > 10 or any(not isinstance(x, str) or len(x) > 60 for x in d["keywords"]):
                raise ValueError("最多保存10个关键词，每个60字以内")
            if not isinstance(d["prompt"], str) or not d["prompt"].strip() or len(d["prompt"]) > 16000:
                raise ValueError("提示词不能为空，最多16000字")
            if type(d["metrics_schedule_enabled"]) is not bool or type(d["metrics_schedule_ai_brief"]) is not bool:
                raise ValueError("定时采集开关应为布尔值")
            if "scopes" in d:
                if not isinstance(d["scopes"], list) or not (1 <= len(d["scopes"]) <= 4):
                    raise ValueError("scopes 需为 1—4 个账号标签")
                d["scopes"] = [str(s).strip() for s in d["scopes"] if str(s).strip()]
            if "features" in d and isinstance(d["features"], dict):
                base_f = dict(DEFAULT_FEATURES)
                for k in DEFAULT_FEATURES:
                    base_f[k] = bool(d["features"].get(k, False))
                d["features"] = base_f
            d["setup_completed"] = bool(d.get("setup_completed", False))
            d["git_sync_enabled"] = bool(d.get("git_sync_enabled", False))
            d["metrics_schedule_times"] = validate_schedule_times(d["metrics_schedule_times"])
            pst = str(d.get("publish_schedule_time") or "18:30").strip()
            if not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", pst):
                raise ValueError("定时发布时间格式应为 HH:MM（00:00—23:59）")
            d["publish_schedule_time"] = pst
            psj = d.get("publish_schedule_jitter", 5)
            if type(psj) is not int or not (0 <= psj <= 30):
                raise ValueError("定时发布随机波动需为 0—30 的整数分钟")
            d["publish_schedule_jitter"] = psj
            pdecl = str(d.get("publish_declaration") or "personal_opinion").strip()
            if pdecl not in ("personal_opinion", "ai_generated", "none"):
                raise ValueError("不支持的内容声明类型")
            d["publish_declaration"] = pdecl
            for bkey in ("publish_enable_original", "publish_xhs_ai_note", "publish_wx_hide_location", "publish_auto_submit"):
                d[bkey] = bool(d.get(bkey, DEFAULT_SETTINGS[bkey]))
            d["publish_bili_partition"] = str(d.get("publish_bili_partition") or "人工智能").strip()[:24] or "人工智能"
            cfg.update(d)
            self._save_raw_config(cfg)
            return d

    def material(self, record, manual=False):
        raw_url = str(record.get("url") or "").strip()
        raw_nid = str(record.get("note_id") or "").strip()
        plat = _infer_benchmark_platform(record.get("platform"), raw_nid or record.get("id") or "", raw_url)
        key = source_id(raw_url)
        if raw_nid:
            if plat == "douyin":
                clean_dy = re.sub(r"^dy:", "", raw_nid, flags=re.IGNORECASE).strip()
                if not re.fullmatch(r"\d{10,25}", clean_dy):
                    raise ValueError("抖音作品 ID 无效")
                key = "dy:" + clean_dy
            else:
                clean_xhs = re.sub(r"^xhs:", "", raw_nid, flags=re.IGNORECASE).strip()
                if not re.fullmatch(r"[0-9a-fA-F]{24}", clean_xhs):
                    raise ValueError("小红书笔记 ID 无效")
                key = "xhs:" + clean_xhs.lower()
        def _apply(items):
            old_idx = next((i for i, x in enumerate(items) if x.get("id") == key), None)
            old = dict(items[old_idx]) if old_idx is not None else {}
            doc = dict(old)
            protected = {"account_scope", "account_scopes"}
            for k, v in record.items():
                if k in ("id", "created_at", "updated_at"):
                    continue
                if k == "title" and not manual and original_title(old) and not record.get("title"):
                    continue
                if not manual and (k in protected and (old.get("account_scope") or old.get("account_scopes")) or k == "source_content" and old.get(k)):
                    continue
                if k == "issues" and isinstance(v, list):
                    doc[k] = v
                    continue
                if k == "metrics" and isinstance(v, dict):
                    merged_m = normalize_metrics(old)
                    for mk, mv in v.items():
                        if mv is not None:
                            merged_m[mk] = mv
                    doc["metrics"] = merged_m
                    continue
                if v is not None and v != "" and v != [] and v != {}:
                    doc[k] = v
            doc["platform"] = _infer_benchmark_platform(doc.get("platform"), key, doc.get("url") or raw_url)
            doc.update(id=key, created_at=old.get("created_at", now()), updated_at=now())
            if manual and record.get("title"):
                doc.pop("original_title_verified", None)
            elif record.get("title_source") == "getnote":
                doc["getnote_title"] = record.get("title", "")
                doc["title"] = old.get("title", "") if original_title(old) else ""
                if not original_title(old):
                    doc["original_title_verified"] = False
            if record.get("getnote_deleted") is True:
                doc.pop("getnote_id", None)
            doc.setdefault("account_scope", self.default_scope())
            doc.setdefault("source", "个人收集")
            doc.setdefault("starred", False)
            doc.setdefault("is_starter", False)
            entry = compact_material(doc)
            if old_idx is not None:
                if items[old_idx].get("ref_code") and not entry.get("ref_code"):
                    entry["ref_code"] = items[old_idx]["ref_code"]
                items[old_idx] = entry
            else:
                items.append(entry)
            return items, entry
        return self.mutate("materials", _apply)

    def update_material(self, key, patch):
        def _apply(items):
            idx = next((i for i, x in enumerate(items) if x.get("id") == key), None)
            if idx is None:
                raise ValueError("素材不存在")
            m = dict(items[idx])
            if "url" in patch:
                m["url"] = share_url(patch["url"])
            if "title" in patch:
                t = " ".join(str(patch["title"]).split()).strip()
                if not t or len(t) > 200:
                    raise ValueError("标题不能为空且不超过200字")
                m["title"] = t
                m.pop("original_title_verified", None)
            if "author" in patch:
                m["author"] = str(patch["author"]).strip()[:80]
            if "cover_url" in patch:
                cu = str(patch["cover_url"]).strip()
                if cu and not cu.startswith(("http://", "https://")):
                    raise ValueError("封面链接需以 http:// 或 https:// 开头")
                m["cover_url"] = cu
            if "account_scopes" in patch or "account_scope" in patch:
                scopes = normalize_scopes(patch.get("account_scopes"), patch.get("account_scope"), default=self.default_scope())
                _apply_scopes(m, scopes)
            if "hashtags" in patch:
                raw_tags = patch["hashtags"]
                if isinstance(raw_tags, str):
                    parts = [x.strip() for x in raw_tags.replace("，", " ").replace(",", " ").split() if x.strip()]
                elif isinstance(raw_tags, list):
                    parts = [str(x).strip() for x in raw_tags if str(x).strip()]
                else:
                    raise ValueError("话题格式不正确")
                cleaned, seen = [], set()
                for p in parts:
                    t = p.lstrip("#").strip()
                    if t and t.lower() not in seen:
                        seen.add(t.lower())
                        cleaned.append("#" + t[:28])
                m["hashtags"] = cleaned[:15]
            if "starred" in patch:
                m["starred"] = bool(patch["starred"])
            if "for_study" in patch:
                if bool(patch["for_study"]):
                    m["for_study"] = True
                    m.setdefault("study_added_at", now())
                else:
                    m.pop("for_study", None)
                    m.pop("study_added_at", None)
            if "is_starter" in patch:
                m["is_starter"] = bool(patch["is_starter"])
            if "is_ad_sample" in patch:
                m["is_ad_sample"] = bool(patch["is_ad_sample"])
            if "brand_name" in patch:
                m["brand_name"] = str(patch["brand_name"] or "").strip()[:60]
            if "author_fans" in patch:
                raw_f = patch["author_fans"]
                if raw_f in (None, ""):
                    m.pop("author_fans", None)
                    m.pop("fans_captured_at", None)
                else:
                    parsed_f = _parse_int_metric(raw_f) if isinstance(raw_f, str) else max(0, int(raw_f))
                    if parsed_f is not None:
                        m["author_fans"] = parsed_f
                        m.setdefault("fans_captured_at", now()[:10])
            if "metrics" in patch and isinstance(patch["metrics"], dict):
                cur = normalize_metrics(m)
                for k in ("likes", "saves", "comments"):
                    if k in patch["metrics"]:
                        v = patch["metrics"][k]
                        cur[k] = None if v in (None, "") else max(0, int(v))
                m["metrics"] = cur
            m["updated_at"] = now()
            entry = compact_material(m)
            items[idx] = entry
            return items, entry
        return self.mutate("materials", _apply)

    def import_structured_notes(self, text, account_scope=None, is_starter=False, is_ad_sample=False, brand_name="", account_scopes=None):
        parsed = parse_structured_notes(text)
        if not parsed:
            raise ValueError("未识别到有效的笔记信息（至少需要包含「笔记链接」或「笔记ID」）")
        scopes = normalize_scopes(account_scopes, account_scope, default=self.default_scope())
        starter = bool(is_starter)
        ad_sample = bool(is_ad_sample)
        brand = str(brand_name or "").strip()[:60]
        added = updated = 0
        saved = []
        with self._locked():
            items = self._read_table("materials")
            index = {x.get("id"): i for i, x in enumerate(items)}
            ts = now()
            for rec in parsed:
                key = rec["id"]
                if key in index:
                    old = dict(items[index[key]])
                    merged = dict(old)
                    merged["url"] = rec["url"]
                    if rec.get("title"):
                        merged["title"] = rec["title"]
                    if rec.get("author"):
                        merged["author"] = rec["author"]
                    if rec.get("cover_url"):
                        merged["cover_url"] = rec["cover_url"]
                    if rec.get("hashtags"):
                        merged["hashtags"] = rec["hashtags"]
                    if rec.get("published_at"):
                        merged["published_at"] = rec["published_at"]
                    if rec.get("author_fans") is not None:
                        merged["author_fans"] = rec["author_fans"]
                        merged["fans_captured_at"] = rec.get("fans_captured_at") or ts[:10]
                    if rec.get("author_url"):
                        merged["author_url"] = rec["author_url"]
                    for extra_k in (
                        "note_id", "note_type", "content", "share_count", "note_updated_at",
                        "create_date", "ip_location", "author_uid", "author_xhs_id",
                        "author_likes_saves", "author_bio", "image_count", "image_urls",
                        "duration_sec", "duration_text", "video_play_url",
                        "video_transcript", "search_keywords", "captured_at",
                    ):
                        if rec.get(extra_k) not in (None, "", []):
                            merged[extra_k] = rec[extra_k]
                    cur_m = normalize_metrics(old)
                    for mk, mv in rec["metrics"].items():
                        if mv is not None:
                            cur_m[mk] = mv
                    merged["metrics"] = cur_m
                    _apply_scopes(merged, scopes)
                    if starter:
                        merged["is_starter"] = True
                    if ad_sample:
                        merged["is_ad_sample"] = True
                    if brand:
                        merged["brand_name"] = brand
                    merged["updated_at"] = ts
                    entry = compact_material(merged)
                    items[index[key]] = entry
                    updated += 1
                    saved.append(entry)
                else:
                    entry = compact_material(_apply_scopes({
                        **rec,
                        "starred": False,
                        "is_starter": starter,
                        "is_ad_sample": ad_sample,
                        **({"brand_name": brand} if brand else {}),
                        "created_at": ts,
                        "updated_at": ts,
                    }, scopes))
                    items.append(entry)
                    index[key] = len(items) - 1
                    added += 1
                    saved.append(entry)
            self._assign_missing_ref_codes("materials", items, persist=False)
            self._write_table("materials", items)
        return {"added": added, "updated": updated, "total": len(saved), "items": saved}

    def _build_creator_doc(self, payload, existing=None):
        name = " ".join(str(payload.get("name", "")).split()).strip()
        if not name or len(name) > 80:
            raise ValueError("请填写对标账号名称（80字以内）")
        plat = _infer_benchmark_platform(
            payload.get("platform") or (existing or {}).get("platform") or "",
            payload.get("id") or (existing or {}).get("id") or "",
            payload.get("profile_url") or (existing or {}).get("profile_url") or "",
        )
        prefix = "dy_creator:" if plat == "douyin" else "creator:"
        raw_cid = str(payload.get("id") or (existing or {}).get("id") or "").strip()
        if not raw_cid:
            uid_seed = str(payload.get("sec_uid") or payload.get("platform_uid") or "").strip()
            raw_cid = f"{prefix}{uid_seed}" if uid_seed else (prefix + uuid.uuid4().hex[:12])
        cid = raw_cid
        grp = str(payload.get("group") or (existing or {}).get("group") or "AI 工具 / AI 教程").strip()
        if grp not in CREATOR_GROUPS:
            grp = "AI 工具 / AI 教程"
        scopes = self.scopes()
        default_sc = scopes[1] if (grp == "AIGC" and len(scopes) > 1) else scopes[0]
        scopes = normalize_scopes(payload.get("account_scopes"), payload.get("account_scope"), default=default_sc)
        if "profile_url" in payload and payload.get("profile_url") is not None:
            profile_url = str(payload.get("profile_url") or "").strip()
        else:
            profile_url = str((existing or {}).get("profile_url") or "").strip()
        if profile_url and not profile_url.startswith(("http://", "https://")):
            raise ValueError("主页链接需以 http:// 或 https:// 开头")
        if "cover_url" in payload and payload.get("cover_url") is not None:
            cover_url = str(payload.get("cover_url") or "").strip()
        else:
            cover_url = str((existing or {}).get("cover_url") or "").strip()
        if cover_url and not cover_url.startswith(("http://", "https://")):
            raise ValueError("头像/封面链接需以 http:// 或 https:// 开头")
        raw_works = payload.get("works") if "works" in payload else (existing or {}).get("works")
        works = []
        if isinstance(raw_works, list):
            for w in raw_works[:5]:
                if isinstance(w, dict) and (w.get("title") or w.get("url")):
                    works.append({"title": str(w.get("title", "")).strip()[:160], "url": str(w.get("url", "")).strip()})
        direction = str(payload["direction"] if "direction" in payload and payload["direction"] is not None else ((existing or {}).get("direction") or "")).strip()[:300]
        learn = str(payload["learn"] if "learn" in payload and payload["learn"] is not None else ((existing or {}).get("learn") or "")).strip()[:400]
        doc = _apply_scopes({
            "id": cid,
            "platform": plat,
            "name": name,
            "group": grp,
            "direction": direction,
            "learn": learn,
            "profile_url": profile_url,
            "cover_url": cover_url,
            "works": works,
            "starred": bool(payload.get("starred", existing.get("starred", False) if existing else False)),
            "source": str(payload.get("source") or (existing or {}).get("source") or "手动添加"),
            "updated_at": now(),
        }, scopes)
        if existing and existing.get("ref_code"):
            doc["ref_code"] = existing["ref_code"]
        for txt_key, lim in (
            ("platform_uid", 120), ("sec_uid", 120), ("douyin_uid", 60), ("xhs_id", 60), ("ip_location", 40),
            ("gender", 16), ("region", 40), ("bio", 500),
            ("pgy_url", 400), ("captured_at", 40),
            ("profession_tag", 60), ("location_tag", 60),
            ("birthday_tag", 60), ("college_tag", 80),
        ):
            val = payload.get(txt_key)
            if val is None and existing:
                val = existing.get(txt_key)
            if val:
                if txt_key == "pgy_url" and plat == "douyin":
                    continue
                doc[txt_key] = str(val).strip()[:lim]
        raw_kws = payload.get("search_keywords")
        if raw_kws is None and existing:
            raw_kws = existing.get("search_keywords")
        if isinstance(raw_kws, list) and raw_kws:
            doc["search_keywords"] = [str(x).strip() for x in raw_kws if str(x).strip()][:10]
        for num_key in ("following_count", "fans_count", "likes_saves_count", "notes_count"):
            val = payload.get(num_key)
            if val is None and existing:
                val = existing.get(num_key)
            if isinstance(val, str):
                val = _parse_int_metric(val)
            if isinstance(val, (int, float)) and val >= 0:
                doc[num_key] = int(round(val))
        return doc

    def save_creator(self, payload):
        cid = str(payload.get("id") or "").strip()
        def _apply(items):
            idx = next((i for i, x in enumerate(items) if x.get("id") == cid), None) if cid else None
            existing = items[idx] if idx is not None else None
            doc = self._build_creator_doc(payload, existing=existing)
            if idx is not None:
                items[idx] = doc
            else:
                items.append(doc)
            return items, doc
        return self.mutate("creators", _apply)

    def save_deal(self, payload):
        brand = " ".join(str(payload.get("brand", "")).split()).strip()
        if not brand or len(brand) > 80:
            raise ValueError("请填写品牌或媒介名称（80字以内）")
        did = str(payload.get("id") or "").strip()
        def _apply(items):
            idx = next((i for i, x in enumerate(items) if x.get("id") == did), None) if did else None
            existing = items[idx] if idx is not None else None
            deal_id = did or ("deal:" + uuid.uuid4().hex[:12])
            mode = str(payload.get("mode") or (existing or {}).get("mode") or DEAL_MODES[0]).strip()
            if mode not in DEAL_MODES:
                mode = DEAL_MODES[0]
            status = str(payload.get("status") or (existing or {}).get("status") or DEAL_STATUSES[0]).strip()
            if status not in DEAL_STATUSES:
                status = DEAL_STATUSES[0]
            date_str = str(payload.get("date") or (existing or {}).get("date") or "").strip()[:10]
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
                tz8 = datetime.timezone(datetime.timedelta(hours=8))
                date_str = datetime.datetime.now(tz8).strftime("%Y-%m-%d")

            def _money(key):
                raw = payload.get(key)
                if raw is None or raw == "":
                    return float((existing or {}).get(key) or 0) if existing and payload.get(key) is None else 0.0
                try:
                    v = float(raw)
                except (TypeError, ValueError):
                    raise ValueError("金额需填写有效数字")
                if v < 0:
                    raise ValueError("金额不能为负数")
                return round(v, 2)

            quote = _money("quote")
            net = _money("net")
            platform = str(payload.get("platform") or (existing or {}).get("platform") or "小红书").strip()[:40]
            note = str(payload["note"] if "note" in payload and payload["note"] is not None else ((existing or {}).get("note") or "")).strip()[:300]
            stamp = now()
            doc = {
                "id": deal_id,
                "date": date_str,
                "brand": brand,
                "platform": platform or "小红书",
                "mode": mode,
                "status": status,
                "quote": int(quote) if quote == int(quote) else quote,
                "net": int(net) if net == int(net) else net,
                "note": note,
                "created_at": (existing or {}).get("created_at") or stamp,
                "updated_at": stamp,
            }
            if idx is not None:
                items[idx] = doc
            else:
                items.append(doc)
            return items, doc
        return self.mutate("deals", _apply)

    def import_structured_creator(self, text, account_scope=None, account_scopes=None):
        parsed = parse_structured_creator(text)
        if not parsed:
            raise ValueError("未识别到有效的博主信息（请至少包含博主名称）")
        scopes = normalize_scopes(account_scopes, account_scope, default=self.default_scope())
        def _apply(items):
            added = updated = 0
            saved = []
            for rec in parsed:
                rplat = _infer_benchmark_platform(rec.get("platform"), "", rec.get("profile_url"))
                match_idx = None
                for i, cur in enumerate(items):
                    cplat = _infer_benchmark_platform(cur.get("platform"), cur.get("id"), cur.get("profile_url"))
                    if cplat != rplat:
                        continue
                    if (
                        (rec.get("platform_uid") and cur.get("platform_uid") == rec["platform_uid"])
                        or (rec.get("xhs_id") and cur.get("xhs_id") == rec["xhs_id"])
                        or (rec.get("profile_url") and cur.get("profile_url") == rec["profile_url"])
                        or clean(cur.get("name", "")) == clean(rec["name"])
                    ):
                        match_idx = i
                        break
                match = items[match_idx] if match_idx is not None else None
                payload = dict(match or {}, **rec, account_scope=scopes[0], source="个人收集")
                if len(scopes) > 1:
                    payload["account_scopes"] = list(scopes)
                else:
                    payload.pop("account_scopes", None)
                if match:
                    for k in ("direction", "learn", "cover_url", "profile_url", "pgy_url", "captured_at", "bio", "platform_uid", "xhs_id", "ip_location", "gender", "region"):
                        if not rec.get(k) and match.get(k):
                            payload[k] = match[k]
                    updated += 1
                else:
                    added += 1
                doc = self._build_creator_doc(payload, existing=match)
                if match_idx is not None:
                    items[match_idx] = doc
                else:
                    items.append(doc)
                saved.append(doc)
            return items, {"added": added, "updated": updated, "total": len(saved), "items": saved}
        return self.mutate("creators", _apply)

    def update_creator_scope(self, cid, scope="", scopes=None):
        norm = normalize_scopes(scopes, scope, default=self.default_scope())
        with self._locked():
            items = self._read_table("creators")
            for idx, existing in enumerate(items):
                if existing.get("id") == cid:
                    cr = dict(existing)
                    _apply_scopes(cr, norm)
                    cr["updated_at"] = now()
                    items[idx] = cr
                    self._write_table("creators", items)
                    return cr
            raise ValueError("对标账号不存在")

    def simple_topic(self, title, references, origin="manual", keyword=""):
        title = " ".join(str(title).split()).strip()
        if not title or len(title) > 160:
            raise ValueError("选题用一句话，最多160字")
        kw = " ".join(str(keyword or "").split()).strip()[:80]
        refs = list(dict.fromkeys(references))
        with self._locked():
            mat_ids = {m.get("id") for m in self._read_table("materials")}
            if not refs or any(r not in mat_ids for r in refs):
                raise ValueError("请选择真实参考素材")
            items = self._read_table("topics")
            t_key = clean(title)
            for idx, t in enumerate(items):
                if clean(t["title"]) == t_key:
                    nxt = dict(t)
                    nxt["references"] = list(dict.fromkeys(nxt.get("references", []) + refs))
                    if kw:
                        nxt["keyword"] = kw
                        nxt["updated_at"] = now()
                    items[idx] = nxt
                    self._write_table("topics", items)
                    return nxt, False
            t = {"id": "topic:" + uuid.uuid4().hex[:14], "title": title, "keyword": kw, "references": refs, "decision": "pending", "origin": origin, "created_at": now(), "updated_at": now()}
            items.append(t)
            self._write_table("topics", items)
            return t, True

    def create_keyword_topic(self, keyword, account_scope=None, category=None):
        kw = " ".join(str(keyword or "").split()).strip()[:80]
        if not kw:
            raise ValueError("请填写选题关键词")
        scopes = self.scopes()
        scope = account_scope if account_scope in scopes else scopes[0]
        cat = str(category or "").strip()[:30]
        kw_key = kw.lower()
        def _apply(items):
            for t in items:
                if t.get("references"):
                    continue
                existing_kws = t.get("keywords") or ([t["keyword"]] if t.get("keyword") else [])
                if any(str(x or "").strip().lower() == kw_key for x in existing_kws):
                    return None, (t, False)
            t = {
                "id": "topic:" + uuid.uuid4().hex[:14],
                "title": kw,
                "keyword": kw,
                "keywords": [kw],
                "references": [],
                "account_scope": scope,
                "account_scopes": [scope],
                "decision": "pending",
                "origin": "manual_keyword",
                "created_at": now(),
                "updated_at": now(),
            }
            if cat:
                t["topic_category"] = cat
            items.append(t)
            return items, (t, True)
        return self.mutate("topics", _apply)

    def remove_material_from_topics(self, material_id):
        mid = str(material_id or "").strip()
        if not mid:
            raise ValueError("缺少素材ID")
        deleted_topics = []
        updated_topic_ids = []
        with self._locked():
            items = self._read_table("topics")
            kept = []
            changed = False
            for tp in items:
                refs = list(tp.get("references") or [])
                if mid not in refs:
                    kept.append(tp)
                    continue
                changed = True
                rem = [r for r in refs if r != mid]
                if rem:
                    tp_next = dict(tp)
                    tp_next["references"] = rem
                    tp_next["updated_at"] = now()
                    kept.append(tp_next)
                    updated_topic_ids.append(tp["id"])
                else:
                    deleted_topics.append(tp)
            if changed:
                self._write_table("topics", kept)
        return {"deleted_topics": deleted_topics, "updated_topic_ids": updated_topic_ids}

    def decide(self, key, patch):
        allowed = {"title", "keyword", "keywords", "canonical_keyword", "canonical_keywords", "used_keywords", "first_frame_url", "decision", "need_dissect", "episode_id", "bm_id", "analysis", "dissect_report", "notes", "account_scope", "account_scopes"}
        if set(patch) - allowed:
            raise ValueError("不支持的选题更新字段")
        raw_patch = dict(patch)

        def _clean_kw_list(raw):
            if not isinstance(raw, list):
                return []
            out = []
            seen = set()
            for item in raw:
                val = " ".join(str(item or "").split()).strip()[:80]
                k_low = val.lower()
                if val and k_low not in seen:
                    seen.add(k_low)
                    out.append(val)
                if len(out) >= 20:
                    break
            return out

        def _apply(items):
            idx = next((i for i, x in enumerate(items) if x.get("id") == key), None)
            if idx is None:
                raise ValueError("选题不存在")
            t = dict(items[idx])
            p = dict(raw_patch)
            if "account_scopes" in p or "account_scope" in p:
                scopes = normalize_scopes(p.pop("account_scopes", None), p.pop("account_scope", None), default=self.default_scope())
                _apply_scopes(t, scopes)
            if "keywords" in p:
                kws = _clean_kw_list(p["keywords"])
                p["keywords"] = kws
                p["keyword"] = kws[0] if kws else ""
            elif "keyword" in p:
                kw_val = " ".join(str(p["keyword"] or "").split()).strip()[:80]
                p["keyword"] = kw_val
                existing_kws = t.get("keywords") or []
                if len(existing_kws) <= 1:
                    p["keywords"] = [kw_val] if kw_val else []
            if "canonical_keyword" in p:
                p["canonical_keyword"] = " ".join(str(p["canonical_keyword"] or "").split()).strip()[:80]
            if "canonical_keywords" in p:
                ck = p["canonical_keywords"]
                if ck is None:
                    p["canonical_keywords"] = {}
                elif isinstance(ck, dict):
                    p["canonical_keywords"] = {
                        " ".join(str(k or "").split()).strip()[:80]: " ".join(str(v or "").split()).strip()[:80]
                        for k, v in ck.items()
                        if str(k or "").strip() and str(v or "").strip()
                    }
                else:
                    raise ValueError("归类关键词映射格式无效")
            if "used_keywords" in p:
                p["used_keywords"] = _clean_kw_list(p["used_keywords"])
            if "first_frame_url" in p:
                p["first_frame_url"] = str(p["first_frame_url"] or "").strip()[:300]
            if "bm_id" in p:
                p["bm_id"] = str(p["bm_id"] or "").strip()[:40]
            if "episode_id" in p:
                p["episode_id"] = str(p["episode_id"] or "").strip()[:30]
            if "decision" in p and p["decision"] not in ("pending", "dissecting", "confirmed"):
                raise ValueError("只支持选题库、拆解队列或已立项状态")
            if "need_dissect" in p:
                p["need_dissect"] = bool(p["need_dissect"])
            if "notes" in p:
                p["notes"] = str(p["notes"] or "").strip()[:2000]
            if "analysis" in p and p["analysis"] is not None and not isinstance(p["analysis"], dict):
                raise ValueError("选题分析格式无效")
            if "dissect_report" in p and p["dissect_report"] is not None and not isinstance(p["dissect_report"], dict):
                raise ValueError("拆解复刻卡格式无效")
            if "title" in p:
                title = " ".join(str(p["title"]).split())
                if not title or len(title) > 160:
                    raise ValueError("选题需为160字以内的一句话")
                if any(x["id"] != key and clean(x["title"]) == clean(title) for x in items):
                    raise ValueError("该选题已存在")
                p["title"] = title
            t.update(p, updated_at=now())
            items[idx] = t
            return items, t

        return self.mutate("topics", _apply)

    def apply_keyword_groups(self, groups):
        if not isinstance(groups, list):
            raise ValueError("归类参数格式无效")

        mapping = {}
        applied = 0
        for g in groups:
            if not isinstance(g, dict):
                continue
            canonical = " ".join(str(g.get("canonical") or "").split()).strip()[:80]
            kws = g.get("keywords") or []
            if not canonical or not isinstance(kws, list):
                continue
            hit_any = False
            for raw_k in kws:
                nk = _shared_normalize_keyword_key(raw_k)
                if nk:
                    mapping[nk] = canonical
                    hit_any = True
            if hit_any:
                applied += 1

        ts = now()
        def _apply(items):
            updated = 0
            for idx, orig in enumerate(items):
                t = dict(orig)
                raw_kws = t.get("keywords") or []
                if not raw_kws:
                    rk0 = " ".join(str(t.get("keyword") or "").split()).strip()
                    raw_kws = [rk0] if rk0 else []
                if not raw_kws:
                    continue
                ck_map = dict(t.get("canonical_keywords") or {})
                changed = False
                for raw_kw in raw_kws:
                    rw = " ".join(str(raw_kw or "").split()).strip()
                    nk = _shared_normalize_keyword_key(rw)
                    if not nk or nk not in mapping:
                        continue
                    target = mapping[nk]
                    if target == rw:
                        if rw in ck_map:
                            ck_map.pop(rw, None)
                            changed = True
                    elif ck_map.get(rw) != target:
                        ck_map[rw] = target
                        changed = True
                first_raw = " ".join(str(raw_kws[0] or "").split()).strip()
                new_first_canon = ck_map.get(first_raw, "")
                if changed or str(t.get("canonical_keyword") or "").strip() != new_first_canon:
                    t["canonical_keywords"] = ck_map
                    t["canonical_keyword"] = new_first_canon
                    t["updated_at"] = ts
                    items[idx] = t
                    updated += 1
            return (items if updated else None), {"updated": updated, "groups_applied": applied}

        return self.mutate("topics", _apply)

    def delete_keyword_group(self, keywords, delete_topics=False):
        if not isinstance(keywords, list):
            raise ValueError("关键词参数格式无效")
        target_nks = {
            _shared_normalize_keyword_key(k)
            for k in keywords
            if _shared_normalize_keyword_key(k)
        }
        if not target_nks:
            raise ValueError("缺少要删除的关键词")

        ts = now()
        def _apply(items):
            kept = []
            deleted_topics = []
            updated_count = 0
            for orig in items:
                raw_kws = list(orig.get("keywords") or [])
                if not raw_kws:
                    rk0 = " ".join(str(orig.get("keyword") or "").split()).strip()
                    raw_kws = [rk0] if rk0 else []
                matched = any(_shared_normalize_keyword_key(k) in target_nks for k in raw_kws)
                if not matched:
                    kept.append(orig)
                    continue

                is_locked = bool(orig.get("episode_id")) or orig.get("decision") == "confirmed"
                has_refs = bool(orig.get("references"))
                rem_kws = [k for k in raw_kws if _shared_normalize_keyword_key(k) not in target_nks]
                used_set = {
                    _shared_normalize_keyword_key(k)
                    for k in (orig.get("used_keywords") or [])
                    if _shared_normalize_keyword_key(k)
                }
                # Already-used keywords tied to scheduled/published episodes are preserved.
                if is_locked and any(_shared_normalize_keyword_key(k) in used_set for k in raw_kws if _shared_normalize_keyword_key(k) in target_nks):
                    kept.append(orig)
                    continue

                if delete_topics and not is_locked:
                    deleted_topics.append(orig)
                    continue

                if not has_refs and not is_locked and not rem_kws:
                    deleted_topics.append(orig)
                    continue

                t = dict(orig)
                ck_map = dict(t.get("canonical_keywords") or {})
                ck_map = {
                    k: v for k, v in ck_map.items()
                    if _shared_normalize_keyword_key(k) not in target_nks
                }
                t["keywords"] = rem_kws
                t["keyword"] = rem_kws[0] if rem_kws else ""
                t["canonical_keywords"] = ck_map
                t["canonical_keyword"] = ck_map.get(rem_kws[0], "") if rem_kws else ""
                t["updated_at"] = ts
                kept.append(t)
                updated_count += 1

            changed = bool(deleted_topics) or updated_count > 0
            return (kept if changed else None), {
                "deleted_topics": deleted_topics,
                "updated": updated_count,
            }

        return self.mutate("topics", _apply)

    def state(self, tasks=None, services=None, include_tikhub=True):
        with self._locked():
            cfg = self.config()
            settings = {k: cfg.get(k, DEFAULT_SETTINGS[k]) for k in DEFAULT_SETTINGS}
            deals = sorted(
                self._read_table("deals"),
                key=lambda x: (str(x.get("date") or ""), str(x.get("updated_at") or "")),
                reverse=True,
            )
            cocreate = sorted(
                self._read_table("cocreate"),
                key=lambda x: (str(x.get("updated_at") or ""), str(x.get("created_at") or "")),
                reverse=True,
            )
            payload = {
                "materials": self._read_table("materials"),
                "creators": self._read_table("creators"),
                "topics": self._read_table("topics"),
                "deals": deals,
                "cocreate": cocreate,
                "batches": [],
                "tasks": list(tasks or [])[:20],
                "settings": settings,
                "config": cfg,
                "services": services if services is not None else self.services(),
            }
            if include_tikhub:
                payload["tikhub_guard"] = self.tikhub_status()
            return payload

    def export(self):
        return str(self.root)
