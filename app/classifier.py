import hashlib
import json
import math
import re
import tempfile
import threading
from collections import Counter, OrderedDict, defaultdict
from pathlib import Path

import engines
from library import normalize_keyword_key as _shared_normalize_keyword_key
from store import VALID_SCOPES, parse_structured_creator, parse_structured_notes

_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_NUM_UNIT_RE = re.compile(r"\b\d+(?:\.\d+)?[wWkKmM万千百]?\b")
_ASCII_RE = re.compile(r"[a-z0-9][a-z0-9_.+-]{1,30}")
_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff]+")
_FIELD_LINE_RE = re.compile(r"^\s*(?!https?://)([^\n:：]{1,18})\s*[:：]\s*(.*)$", re.IGNORECASE)

_NOISE_KEYS = {
    "笔记id",
    "笔记链接",
    "笔记封面链接",
    "笔记视频链接",
    "笔记视频时长",
    "封面链接",
    "封面",
    "视频链接",
    "视频时长",
    "时长",
    "点赞量",
    "点赞数",
    "点赞",
    "收藏量",
    "收藏数",
    "收藏",
    "评论量",
    "评论数",
    "评论",
    "分享数",
    "分享",
    "发布时间",
    "采集时间",
    "入库时间",
    "数据来源",
    "笔记类型",
    "博主id",
    "博主链接",
    "主页链接",
    "博主蒲公英链接",
    "蒲公英链接",
    "博主头像链接",
    "头像链接",
    "小红书号",
    "红薯号",
    "ip属地",
    "ip地址",
    "地区",
    "博主性别",
    "性别",
    "粉丝数",
    "粉丝",
    "关注数",
    "关注",
    "获赞与收藏",
    "获赞收藏",
    "获赞与收藏数",
    "作品数",
    "笔记数",
}

_HIGH_SIGNAL_KEYS = {
    "笔记标题",
    "标题",
    "博主昵称",
    "博主名称",
    "作者",
    "作者名称",
    "方向",
}

_KEEP_KEYS = _HIGH_SIGNAL_KEYS | {
    "笔记内容",
    "正文",
    "内容",
    "笔记话题",
    "话题",
    "标签",
    "博主简介",
    "简介",
    "风格",
    "备注",
}


def _extract_scopes(raw_scopes, raw_single=None, allowed_scopes=None) -> list:
    allowed = tuple(str(s).strip() for s in (allowed_scopes or VALID_SCOPES) if str(s).strip()) or VALID_SCOPES
    items = []
    if isinstance(raw_scopes, (list, tuple)):
        items.extend(str(x or "").strip() for x in raw_scopes)
    elif isinstance(raw_scopes, str) and raw_scopes.strip():
        items.append(raw_scopes.strip())
    if raw_single and not items:
        items.append(str(raw_single).strip())
    return [s for s in allowed if s in items]


def _clean_fragment(text: str) -> str:
    s = _URL_RE.sub(" ", str(text or ""))
    s = _NUM_UNIT_RE.sub(" ", s)
    return " ".join(s.split())


def extract_clean_fields(raw_text: str, target_hint: str = "") -> dict:
    """Extract clean semantic text and author names from pasted or raw text."""
    text = str(raw_text or "").strip()
    has_url = bool(_URL_RE.search(text))
    if not text:
        return {"text": "", "authors": [], "has_url": False}

    parts = []
    authors = []
    seen_authors = set()

    def add_author(val: str) -> None:
        a = str(val or "").strip()
        if a and a not in seen_authors:
            seen_authors.add(a)
            authors.append(a)

    # First check raw key-value lines so multi-field pastes never leak URLs, IDs, or metrics.
    lines = text.splitlines()
    kv_hits = 0
    for line in lines:
        m = _FIELD_LINE_RE.match(line)
        if not m:
            cleaned = _clean_fragment(line)
            if cleaned:
                parts.append(cleaned)
            continue
        kv_hits += 1
        raw_key = m.group(1).strip()
        key = raw_key.lower().replace(" ", "")
        val = m.group(2).strip()
        if key in _NOISE_KEYS:
            continue
        if key in {"作者", "作者名称", "博主昵称", "博主名称"}:
            add_author(val)
        cleaned_val = _clean_fragment(val)
        if not cleaned_val:
            continue
        if key in _HIGH_SIGNAL_KEYS:
            parts.extend([cleaned_val, cleaned_val])
        elif key in _KEEP_KEYS:
            parts.append(cleaned_val)
        else:
            parts.append(cleaned_val)

    # Supplement with structured parser signals if lines were partially parsed.
    if kv_hits == 0:
        if not target_hint or target_hint == "material":
            try:
                notes = parse_structured_notes(text)
            except Exception:
                notes = []
            for note in notes:
                t = _clean_fragment(note.get("title") or "")
                if t:
                    parts.extend([t, t])
                tags = " ".join(str(x) for x in (note.get("hashtags") or []))
                ct = _clean_fragment(tags)
                if ct:
                    parts.append(ct)
                add_author(note.get("author") or "")
        if not target_hint or target_hint == "creator":
            try:
                crs = parse_structured_creator(text)
            except Exception:
                crs = []
            for cr in crs:
                name = _clean_fragment(cr.get("name") or "")
                bio = _clean_fragment(cr.get("bio") or "")
                if name:
                    parts.extend([name, name])
                    add_author(cr.get("name") or "")
                if bio:
                    parts.append(bio)

    combined = _clean_fragment(" ".join(parts))
    return {"text": combined, "authors": authors, "has_url": has_url}


def _tokenize(text: str) -> Counter:
    low = str(text or "").lower()
    counts = Counter()
    for tok in _ASCII_RE.findall(low):
        counts[f"a:{tok}"] += 1
    for span in _CJK_SPAN_RE.findall(low):
        n = len(span)
        for i in range(n):
            counts[f"c1:{span[i]}"] += 0.5
            if i + 2 <= n:
                counts[f"c2:{span[i:i + 2]}"] += 1.0
            if i + 3 <= n:
                counts[f"c3:{span[i:i + 3]}"] += 1.0
    return counts


def _row_to_text(row: dict, kind: str) -> str:
    if kind == "creator":
        chunks = [
            row.get("name") or "",
            row.get("name") or "",
            row.get("direction") or "",
            row.get("direction") or "",
            row.get("bio") or "",
            row.get("group") or "",
            row.get("learn") or "",
        ]
    else:
        chunks = [
            row.get("title") or "",
            row.get("title") or "",
            " ".join(row.get("hashtags") or []),
            row.get("content") or "",
            row.get("author") or "",
        ]
    return _clean_fragment(" ".join(str(x) for x in chunks if x))


_CORPUS_CACHE: OrderedDict = OrderedDict()
_CORPUS_CACHE_LOCK = threading.Lock()


def _table_sig(store, table: str):
    try:
        st = store._table_path(table).stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return (0, 0)


def _build_corpus(store, exclude_id: str = "") -> dict:
    allowed = tuple(store.scopes()) if hasattr(store, "scopes") else VALID_SCOPES
    cache_key = (str(store.root), allowed, _table_sig(store, "materials"), _table_sig(store, "creators"), exclude_id)
    with _CORPUS_CACHE_LOCK:
        cached = _CORPUS_CACHE.get(cache_key)
        if cached is not None:
            _CORPUS_CACHE.move_to_end(cache_key)
            return cached
    docs = []
    author_hist = defaultdict(list)

    for row in store.all("materials"):
        if exclude_id and row.get("id") == exclude_id:
            continue
        scopes = _extract_scopes(row.get("account_scopes"), row.get("account_scope"), allowed_scopes=allowed)
        if not scopes:
            continue
        txt = _row_to_text(row, "material")
        toks = _tokenize(txt)
        if not toks:
            continue
        author = str(row.get("author") or "").strip().lower()
        if author and len(scopes) == 1:
            author_hist[author].append((scopes[0], "material"))
        docs.append({
            "kind": "material",
            "title": str(row.get("title") or "").strip(),
            "author": str(row.get("author") or "").strip(),
            "text": txt,
            "scopes": scopes,
            "tokens": toks,
        })

    for row in store.all("creators"):
        if exclude_id and row.get("id") == exclude_id:
            continue
        scopes = _extract_scopes(row.get("account_scopes"), row.get("account_scope"), allowed_scopes=allowed)
        if not scopes:
            continue
        txt = _row_to_text(row, "creator")
        toks = _tokenize(txt)
        if not toks:
            continue
        name = str(row.get("name") or "").strip().lower()
        if name and len(scopes) == 1:
            author_hist[name].append((scopes[0], "creator"))
        docs.append({
            "kind": "creator",
            "title": str(row.get("name") or "").strip(),
            "author": str(row.get("name") or "").strip(),
            "text": txt,
            "scopes": scopes,
            "tokens": toks,
        })

    n_docs = len(docs)
    df = Counter()
    for d in docs:
        for t in d["tokens"]:
            df[t] += 1
    idf = {t: math.log((n_docs + 1.0) / (c + 1.0)) + 1.0 for t, c in df.items()}

    for d in docs:
        vec = {}
        norm_sq = 0.0
        for t, tf in d["tokens"].items():
            w = (1.0 + math.log(tf)) * idf[t]
            vec[t] = w
            norm_sq += w * w
        d["vec"] = vec
        d["norm"] = math.sqrt(norm_sq) or 1.0

    # Strict pure single-scope author consensus (no contradictions allowed).
    clean_author_map = {}
    for author, entries in author_hist.items():
        distinct_scopes = {s for s, _ in entries}
        has_creator = any(k == "creator" for _, k in entries)
        if len(distinct_scopes) == 1 and (len(entries) >= 2 or has_creator):
            clean_author_map[author] = (next(iter(distinct_scopes)), len(entries))

    res = {"docs": docs, "idf": idf, "author_map": clean_author_map}
    with _CORPUS_CACHE_LOCK:
        _CORPUS_CACHE[cache_key] = res
        _CORPUS_CACHE.move_to_end(cache_key)
        while len(_CORPUS_CACHE) > 8:
            _CORPUS_CACHE.popitem(last=False)
    return res


def _vectorize_query(text: str, idf: dict) -> tuple:
    toks = _tokenize(text)
    vec = {}
    norm_sq = 0.0
    for t, tf in toks.items():
        if t not in idf:
            continue
        w = (1.0 + math.log(tf)) * idf[t]
        vec[t] = w
        norm_sq += w * w
    return vec, math.sqrt(norm_sq) or 0.0, len(toks)


def _rank_neighbors(corpus: dict, query_text: str, kind_filter: str = "") -> tuple:
    qvec, qnorm, n_raw_tokens = _vectorize_query(query_text, corpus["idf"])
    if not qvec or qnorm <= 0.0:
        return [], n_raw_tokens
    docs = corpus["docs"]
    if kind_filter in ("material", "creator"):
        same = [d for d in docs if d["kind"] == kind_filter]
        if len(same) >= 5:
            docs = same
    scored = []
    for d in docs:
        dot = 0.0
        dvec = d["vec"]
        for t, qw in qvec.items():
            dw = dvec.get(t)
            if dw:
                dot += qw * dw
        if dot <= 0.0:
            continue
        sim = dot / (qnorm * d["norm"])
        scored.append((sim, d))
    scored.sort(key=lambda x: x[0], reverse=True)
    return scored, n_raw_tokens


def classify_local(store, text: str, target_hint: str = "", exclude_id: str = "") -> dict:
    """Data-driven TF-IDF k-NN + clean author consensus classifier (no hardcoded keywords)."""
    extracted = extract_clean_fields(text, target_hint=target_hint)
    clean_text = extracted["text"]
    if len(clean_text.strip()) < 2:
        return {
            "scopes": [],
            "confidence": 0.0,
            "top_sim": 0.0,
            "uncertain": True,
            "method": "local",
            "reason": "仅含链接或无有效文本，请手动勾选或点 AI 判别" if extracted["has_url"] else "",
        }

    corpus = _build_corpus(store, exclude_id=exclude_id)
    if not corpus["docs"]:
        return {
            "scopes": [],
            "confidence": 0.0,
            "top_sim": 0.0,
            "uncertain": True,
            "method": "local",
            "reason": "本地参考库为空，请手动勾选或点 AI 判别",
        }

    ranked, n_raw_tokens = _rank_neighbors(corpus, clean_text, kind_filter=target_hint)
    if n_raw_tokens < 3 or not ranked:
        return {
            "scopes": [],
            "confidence": 0.0,
            "top_sim": 0.0,
            "uncertain": True,
            "method": "local",
            "reason": "有效关键词过少，请手动勾选或点 AI 判别",
        }

    allowed = tuple(store.scopes()) if hasattr(store, "scopes") else VALID_SCOPES
    top_k = [(sim, d) for sim, d in ranked[:9] if sim >= 0.04]
    top_sim = top_k[0][0] if top_k else 0.0
    scores = {s: 0.0 for s in allowed}
    for sim, d in top_k:
        weight = (sim * sim) / max(1, len(d["scopes"]))
        for sc in d["scopes"]:
            if sc in scores:
                scores[sc] += weight

    # Author consensus acts as a mild prior only when text does not strongly contradict it.
    author_matched = None
    for a in extracted["authors"]:
        hit = corpus["author_map"].get(a.lower())
        if hit:
            ascope, acount = hit
            if ascope not in scores:
                continue
            raw_total = sum(scores.values())
            other_total = raw_total - scores[ascope]
            other_share = (other_total / raw_total) if raw_total > 0 else 0.0
            if other_share < 0.72:
                scores[ascope] += 0.25
                author_matched = (a, ascope, acount)
                break

    total = sum(scores.values())
    if total <= 0.0 or (top_sim < 0.14 and not author_matched):
        return {
            "scopes": [],
            "confidence": 0.0,
            "top_sim": round(top_sim, 3),
            "uncertain": True,
            "method": "local",
            "reason": "与现有库相似度较低，建议点「AI 判别」或手动勾选",
        }

    best_scope, best_score = max(scores.items(), key=lambda kv: kv[1])
    conf = best_score / total
    top_doc = top_k[0][1]
    top_title = top_doc["title"][:16] + ("…" if len(top_doc["title"]) > 16 else "")

    # Exact/near duplicate labeled with multiple scopes keeps multi-selection.
    if len(top_doc["scopes"]) >= 2 and top_sim >= 0.55:
        return {
            "scopes": list(top_doc["scopes"]),
            "confidence": round(min(0.99, top_sim), 3),
            "top_sim": round(top_sim, 3),
            "uncertain": False,
            "method": "local",
            "reason": f"高度匹配多分组参考「{top_title}」",
        }

    if conf >= 0.72 and (top_sim >= 0.14 or author_matched):
        pct = int(round(conf * 100))
        if author_matched and top_sim < 0.14:
            reason = f"同作者「{author_matched[0]}」历史{author_matched[2]}条归属 {best_scope}"
        else:
            reason = f"本地参考「{top_title}」({pct}%)"
        return {
            "scopes": [best_scope],
            "confidence": round(conf, 3),
            "top_sim": round(top_sim, 3),
            "uncertain": False,
            "method": "local",
            "reason": reason,
        }

    return {
        "scopes": [],
        "confidence": round(conf, 3),
        "top_sim": round(top_sim, 3),
        "uncertain": True,
        "method": "local",
        "reason": f"把握不足（偏好均衡），建议点「AI 判别」或自选",
    }


def _extract_json_obj(raw: str) -> dict:
    txt = str(raw or "").strip()
    if not txt:
        raise ValueError("AI 未返回内容")
    # Strip optional markdown code fences cleanly.
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", txt, flags=re.DOTALL | re.IGNORECASE)
    if fenced:
        txt = fenced.group(1).strip()
    else:
        brace = re.search(r"\{.*\}", txt, flags=re.DOTALL)
        if brace:
            txt = brace.group(0).strip()
    data = json.loads(txt)
    if not isinstance(data, dict):
        raise ValueError("AI 返回格式非 JSON 对象")
    return data


def _has_local_engine(builder: str = "codebuddy") -> bool:
    try:
        engines.resolve(builder or "codebuddy")
        return True
    except ValueError:
        return False


def _run_json_engine(prompt: str, schema: dict, builder: str = "codebuddy", timeout: int = 25) -> dict:
    with tempfile.TemporaryDirectory(prefix="ai-media-cls-") as tmpdir:
        return engines.run(builder or "codebuddy", prompt, schema, Path(tmpdir), timeout=timeout)


_SCOPE_SCHEMA = {
    "type": "object",
    "properties": {
        "scopes": {"type": "array", "items": {"type": "string", "enum": list(VALID_SCOPES)}, "minItems": 1, "maxItems": 2},
        "reason": {"type": "string"},
    },
    "required": ["scopes", "reason"],
    "additionalProperties": False,
}

_TEMPLATE_SCHEMA = {
    "type": "object",
    "properties": {
        "template": {"type": "string", "enum": ["M1", "M2", "M3", "M4", "M5"]},
        "reason": {"type": "string"},
    },
    "required": ["template", "reason"],
    "additionalProperties": False,
}

_KW_CLUSTER_SCHEMA = {
    "type": "object",
    "properties": {
        "groups": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "canonical": {"type": "string"},
                    "format": {"type": "string"},
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "reason": {"type": "string"},
                },
                "required": ["canonical", "keywords"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["groups"],
    "additionalProperties": False,
}


def classify_ai(store, text: str, target_hint: str = "", timeout: int = 25) -> dict:
    """On-demand semantic classification via local AI CLI using config direction & retrieved examples."""
    extracted = extract_clean_fields(text, target_hint=target_hint)
    clean_text = extracted["text"]
    if len(clean_text.strip()) < 2:
        return {
            "scopes": [],
            "confidence": 0.0,
            "uncertain": True,
            "method": "ai",
            "reason": "仅含链接或无有效语义文本，无法凭空判别，请手动勾选" if extracted["has_url"] else "内容为空",
        }

    cfg = store.config()
    settings = store.settings()
    builder = str(settings.get("builder") or "codebuddy").strip().lower()
    direction = str(cfg.get("direction") or "").strip()

    corpus = _build_corpus(store)
    ranked, _ = _rank_neighbors(corpus, clean_text, kind_filter=target_hint) if corpus["docs"] else ([], 0)
    examples = []
    for sim, d in ranked[:6]:
        examples.append(f"- [{' + '.join(d['scopes'])}] {d['text'][:90]}")
    examples_block = "\n".join(examples) if examples else "（暂无参考样本）"

    scopes_list = store.scopes() if hasattr(store, "scopes") else ["主账号", "副账号"]
    scopes_json_ex = json.dumps([scopes_list[0]], ensure_ascii=False)
    scopes_opts = "、".join(json.dumps([s], ensure_ascii=False) for s in scopes_list)
    if len(scopes_list) >= 2:
        scopes_opts += "、" + json.dumps(scopes_list[:2], ensure_ascii=False)
    prompt = (
        "你是自媒体工作台的选题归属判别器。请严格依据账号定位与本地参考样本，判断待入库内容应归属哪一个或同时归属两个账号。\n\n"
        f"【账号定位】\n{direction}\n"
        "- 若内容明确横跨两类定位且两号受众都直接适用，可同时返回两个账号。\n\n"
        f"【本地最相似参考样本】\n{examples_block}\n\n"
        f"【待判别内容（{'对标账号' if target_hint == 'creator' else '爆款素材'}）】\n{clean_text[:1200]}\n\n"
        '请只输出一个合法 JSON 对象，不要 markdown 代码块或额外解释，格式严格如下：\n'
        f'{{"scopes": {scopes_json_ex}, "reason": "18字以内的中文判断依据"}}\n'
        f'其中 scopes 只能从 {scopes_opts} 中选择。'
    )

    scope_schema = {
        "type": "object",
        "properties": {
            "scopes": {"type": "array", "items": {"type": "string", "enum": list(scopes_list)}, "minItems": 1, "maxItems": 2},
            "reason": {"type": "string"},
        },
        "required": ["scopes", "reason"],
        "additionalProperties": False,
    }
    try:
        parsed = _run_json_engine(prompt, scope_schema, builder=builder, timeout=timeout)
    except Exception as exc:
        safe = engines.safe_error(str(exc))
        return {
            "scopes": [],
            "confidence": 0.0,
            "uncertain": True,
            "method": "ai",
            "called": True,
            "error": safe,
            "reason": f"AI 调用失败：{safe[:48]}",
        }

    scopes = _extract_scopes(parsed.get("scopes"), allowed_scopes=scopes_list)
    reason = str(parsed.get("reason") or "").strip()[:36]
    if not scopes:
        return {
            "scopes": [],
            "confidence": 0.0,
            "uncertain": True,
            "method": "ai",
            "called": True,
            "reason": reason or "AI 建议由人工确认归属",
        }

    return {
        "scopes": scopes,
        "confidence": 0.92,
        "uncertain": False,
        "method": "ai",
        "called": True,
        "reason": f"AI：{reason}" if reason else f"AI 判别为 {' + '.join(scopes)}",
    }


TEMPLATE_LABELS = {
    "M1": "M1 · 极简实拍＋字卡",
    "M2": "M2 · 真人快口播＋功能微剧场",
    "M3": "M3 · 真人拆解＋贴图/原帖白卡",
    "M4": "M4 · 真人录屏实操／商单样片",
    "M5": "M5 · AI 小成品／工作流快讲",
}


def classify_template_ai(
    title: str,
    body: str = "",
    hashtags: str = "",
    script_text: str = "",
    cwd: str = "",
    timeout: int = 35,
) -> dict:
    """Auto-classify episode format/template (M1-M5) via CodeBuddy CLI."""
    t = str(title or "").strip()
    b = str(body or "").strip()
    tags = str(hashtags or "").strip()
    sc = str(script_text or "").strip()
    if not any((t, b, sc)):
        return {
            "template": "待标注",
            "reason": "缺少标题与内容上下文",
            "method": "ai",
        }

    if not _has_local_engine("codebuddy"):
        return {
            "template": "待标注",
            "reason": "未找到本机 codebuddy CLI",
            "method": "ai",
            "error": "codebuddy not found",
        }

    defs = "\n".join(f"- {k}：{v.split(' · ', 1)[1]}" for k, v in TEMPLATE_LABELS.items())
    prompt = (
        "你是自媒体工作台的内容形态归因分类器。\n"
        "请根据这期视频的标题、文案和口播/策划摘录，将其归入最符合的 1 个形态标签：\n"
        f"{defs}\n\n"
        "判断参考：\n"
        "- M1（极简实拍＋字卡）：固定机位实拍底片＋常驻字卡或居中白卡＋纯器乐 BGM（无口播）。\n"
        "- M2（真人快口播＋功能微剧场）：15–35 秒真人出镜快口播＋三区单焦点/动态机制演示。\n"
        "- M3（真人拆解＋贴图/原帖白卡）：45–120 秒真人出镜讲解＋多张原帖/资料白卡弹入收卡节奏。\n"
        "- M4（真人录屏实操／商单样片）：45–120 秒成果前置＋真实软件操作录屏＋口播讲解。\n"
        "- M5（AI 小成品／工作流快讲）：35–50 秒酷炫/实用小成品、工具盘点或工作流快讲＋大白话拆思路。\n\n"
        f"【标题】\n{t[:200]}\n\n"
        f"【发布文案】\n{b[:600]}\n\n"
        f"【话题标签】\n{tags[:200]}\n\n"
        f"【口播/策划摘录】\n{sc[:1600]}\n\n"
        '请只输出一个合法 JSON 对象，不要 markdown 代码块或额外解释，格式严格如下：\n'
        '{"template": "M5", "reason": "18字以内的中文判断依据"}\n'
        '其中 template 只能是 "M1"、"M2"、"M3"、"M4"、"M5" 之一。'
    )

    try:
        parsed = _run_json_engine(prompt, _TEMPLATE_SCHEMA, builder="codebuddy", timeout=timeout)
    except Exception as exc:
        safe = engines.safe_error(str(exc))
        return {
            "template": "待标注",
            "reason": f"CodeBuddy CLI 调用失败：{safe[:60]}",
            "method": "ai",
            "error": safe,
        }

    tpl = str(parsed.get("template") or "").strip().upper()
    reason = str(parsed.get("reason") or "").strip()[:40]
    if tpl not in TEMPLATE_LABELS:
        return {
            "template": "待标注",
            "reason": reason or "AI 返回标签不在 M1-M5 范围内",
            "method": "ai",
        }
    return {
        "template": tpl,
        "reason": reason or f"识别为 {TEMPLATE_LABELS[tpl]}",
        "method": "ai",
    }


def normalize_keyword_key(s: str) -> str:
    """大小写、空格、标点及竖线归一化，用于即时合并字面重复的选题关键词。"""
    return _shared_normalize_keyword_key(s)


_CANON_CASE_TERMS = [
    ("chatgpt", "ChatGPT"),
    ("deepseek", "DeepSeek"),
    ("notebooklm", "NotebookLM"),
    ("openai", "OpenAI"),
    ("claude", "Claude"),
    ("gemini", "Gemini"),
    ("codex", "Codex"),
    ("cursor", "Cursor"),
    ("obsidian", "Obsidian"),
    ("agent", "Agent"),
    ("skill", "Skill"),
    ("token", "Token"),
    ("prompt", "Prompt"),
    ("aigc", "AIGC"),
    ("api", "API"),
    ("cli", "CLI"),
    ("llm", "LLM"),
    ("gpt", "GPT"),
    ("mcp", "MCP"),
    ("pdf", "PDF"),
    ("ppt", "PPT"),
    ("sop", "SOP"),
    ("roi", "ROI"),
    ("kpi", "KPI"),
    ("okr", "OKR"),
    ("app", "App"),
    ("ai", "AI"),
]


def normalize_keyword_casing(s: str) -> str:
    """统一常见英文缩写与术语大小写（如 ai->AI、agent->Agent、token->Token）。"""
    text = " ".join(str(s or "").split()).strip()
    if not text:
        return ""
    for low, proper in _CANON_CASE_TERMS:
        text = re.sub(rf"(?<![a-zA-Z]){re.escape(low)}(?![a-zA-Z])", proper, text, flags=re.IGNORECASE)
    return text


_KW_CLUSTER_CACHE: OrderedDict = OrderedDict()
_KW_CLUSTER_CACHE_LOCK = threading.Lock()
_KW_CLUSTER_CACHE_MAX = 16


def cluster_topic_keywords(topics: list, cwd: str = "", timeout: int = 45, force: bool = False) -> dict:
    """使用两层策略归类选题关键词：先按归一化键去重，再调用 CodeBuddy CLI 做语义归类。"""
    raw_counts = Counter()
    raw_titles = defaultdict(list)
    for t in topics or []:
        if not isinstance(t, dict):
            continue
        kws_list = t.get("keywords") or []
        if not isinstance(kws_list, list) or not kws_list:
            kw0 = " ".join(str(t.get("keyword") or "").split()).strip()
            kws_list = [kw0] if kw0 else []
        title = str(t.get("title") or "").strip()
        seen_t = set()
        for raw_item in kws_list:
            kw = " ".join(str(raw_item or "").split()).strip()
            if not kw or kw in seen_t:
                continue
            seen_t.add(kw)
            raw_counts[kw] += 1
            if title and len(raw_titles[kw]) < 2 and title not in raw_titles[kw]:
                raw_titles[kw].append(title[:36])

    if not raw_counts:
        return {"groups": [], "unmatched": [], "total_keywords": 0, "provider": "rule"}

    # 第一层：字面归一化桶（大小写/空格/标点）
    norm_buckets = defaultdict(list)
    for kw in raw_counts:
        norm_buckets[normalize_keyword_key(kw)].append(kw)

    def _pick_canonical(kws):
        return sorted(kws, key=lambda k: (-raw_counts[k], len(k), k))[0]

    bucket_items = []
    for nk, kws in norm_buckets.items():
        if not nk:
            continue
        rep = _pick_canonical(kws)
        total_cnt = sum(raw_counts[k] for k in kws)
        sample_titles = []
        for k in kws:
            for st in raw_titles[k]:
                if st not in sample_titles and len(sample_titles) < 2:
                    sample_titles.append(st)
        bucket_items.append({
            "norm": nk,
            "rep": rep,
            "keywords": sorted(kws, key=lambda k: (-raw_counts[k], k)),
            "count": total_cnt,
            "samples": sample_titles,
        })

    # 若归一化后 <= 1 桶，直接返回
    if len(bucket_items) <= 1:
        groups = []
        for b in bucket_items:
            if len(b["keywords"]) >= 2:
                groups.append({
                    "canonical": normalize_keyword_casing(b["rep"]),
                    "keywords": b["keywords"],
                    "counts": {k: raw_counts[k] for k in b["keywords"]},
                    "total_count": b["count"],
                    "reason": "大小写或标点一致",
                    "source": "rule",
                })
        return {
            "groups": groups,
            "unmatched": [] if groups else [b["rep"] for b in bucket_items],
            "total_keywords": len(raw_counts),
            "provider": "rule",
        }

    # 基于当前关键词集合做缓存签名（关键词未变化时秒回）
    sig_src = json.dumps(
        sorted((k, raw_counts[k]) for k in raw_counts),
        ensure_ascii=False,
        separators=(",", ":"),
    )
    cache_key = hashlib.sha1(sig_src.encode("utf-8")).hexdigest()
    if not force:
        with _KW_CLUSTER_CACHE_LOCK:
            cached_val = _KW_CLUSTER_CACHE.get(cache_key)
            if cached_val is not None:
                _KW_CLUSTER_CACHE.move_to_end(cache_key)
                cached_res = dict(cached_val)
                cached_res["cached"] = True
                return cached_res

    # 第二层：CodeBuddy CLI 语义归类（精简列表加快响应）
    payload_lines = [
        f"{idx}. {b['rep']} ({b['count']})"
        for idx, b in enumerate(sorted(bucket_items, key=lambda x: (-x["count"], x["rep"])), 1)
    ]

    prompt = (
        "只合并【主题相同 且 视频形式/切口相同】的选题关键词。\n"
        "规则：\n"
        "1. 合并后的标准词必须保留完整的【主题+视频形式】描述，严禁省略形式词！\n"
        "   例：“AI工具盘点·一句话介绍+演示”与“AI工具盘点·一句话介绍+演示画面”→ 标准词写“AI工具盘点·一句话介绍+演示”，绝不能缩成“AI工具盘点”。\n"
        "2. 形式不同绝不合并（如盘点≠排序、惊艳提示词≠写提示词的方法、泛概念≠垂直专题）。\n"
        "3. 只输出>=2个关键词的组，keywords必须原样照抄输入文本。\n"
        "4. 仅输出JSON：\n"
        '{"groups":[{"canonical":"主题·形式(完整保留形式)","format":"形式","keywords":["词1","词2"],"reason":"<=8字"}]}\n\n'
        + "\n".join(payload_lines)
    )

    ai_groups = []
    provider = "codebuddy"
    error_msg = ""
    if _has_local_engine("codebuddy"):
        try:
            parsed = _run_json_engine(prompt, _KW_CLUSTER_SCHEMA, builder="codebuddy", timeout=timeout)
            raw_ai_groups = parsed.get("groups") if isinstance(parsed, dict) else []
            if isinstance(raw_ai_groups, list):
                ai_groups = raw_ai_groups
        except Exception as exc:
            error_msg = engines.safe_error(str(exc))[:180]
            provider = "rule"
    else:
        error_msg = "未找到本机 codebuddy CLI"
        provider = "rule"

    bucket_by_norm = {b["norm"]: b for b in bucket_items}
    used_norms = set()
    final_groups = []

    for g in ai_groups:
        if not isinstance(g, dict):
            continue
        raw_kws = g.get("keywords") or []
        if not isinstance(raw_kws, list):
            continue
        matched_norms = []
        for rk in raw_kws:
            nk = normalize_keyword_key(rk)
            if nk in bucket_by_norm and nk not in used_norms and nk not in matched_norms:
                matched_norms.append(nk)
        if not matched_norms:
            continue
        expanded = []
        for nk in matched_norms:
            used_norms.add(nk)
            expanded.extend(bucket_by_norm[nk]["keywords"])
        # 保留原始去重顺序
        uniq_expanded = []
        for k in expanded:
            if k not in uniq_expanded:
                uniq_expanded.append(k)
        if len(uniq_expanded) < 2:
            used_norms.difference_update(matched_norms)
            continue
        canonical = normalize_keyword_casing(str(g.get("canonical") or "")[:80] or _pick_canonical(uniq_expanded))
        fmt = " ".join(str(g.get("format") or "").split()).strip()[:12]
        reason = str(g.get("reason") or "").strip()[:20] or "同主题同形式"
        final_groups.append({
            "canonical": canonical,
            "format": fmt,
            "keywords": uniq_expanded,
            "counts": {k: raw_counts[k] for k in uniq_expanded},
            "total_count": sum(raw_counts[k] for k in uniq_expanded),
            "reason": reason,
            "source": "ai",
        })

    # 补充：未进入 AI 组但本身在第一层归一化桶里有 >= 2 个变体的（如大小写差异）
    unmatched = []
    for b in bucket_items:
        if b["norm"] in used_norms:
            continue
        if len(b["keywords"]) >= 2:
            final_groups.append({
                "canonical": normalize_keyword_casing(b["rep"]),
                "keywords": b["keywords"],
                "counts": {k: raw_counts[k] for k in b["keywords"]},
                "total_count": b["count"],
                "reason": "大小写或标点一致",
                "source": "rule",
            })
        else:
            unmatched.append(b["rep"])

    final_groups.sort(key=lambda x: (-x["total_count"], -len(x["keywords"]), x["canonical"]))
    res = {
        "groups": final_groups,
        "unmatched": unmatched,
        "total_keywords": len(raw_counts),
        "provider": provider,
    }
    if error_msg:
        res["warning"] = error_msg
    else:
        with _KW_CLUSTER_CACHE_LOCK:
            _KW_CLUSTER_CACHE[cache_key] = dict(res)
            _KW_CLUSTER_CACHE.move_to_end(cache_key)
            while len(_KW_CLUSTER_CACHE) > _KW_CLUSTER_CACHE_MAX:
                _KW_CLUSTER_CACHE.popitem(last=False)
    res["cached"] = False
    return res
