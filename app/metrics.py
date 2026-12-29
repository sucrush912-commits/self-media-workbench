#!/usr/bin/env python3
"""Bridge + locked registry helper between SelfMediaWorkbench and metrics workspace."""
import contextlib
import datetime
import fcntl
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import engines
import paths
from library import atomic_json, now, read_json

_DASH_CACHE: Dict[str, Tuple[Any, Dict[str, Any]]] = {}
_DASH_CACHE_LOCK = threading.Lock()
_BRIEF_CACHE: Dict[str, Tuple[Any, List[Dict[str, Any]]]] = {}
_BRIEF_CACHE_LOCK = threading.Lock()

_MSTORE_SCRIPTS = paths.collectors_dir()
if _MSTORE_SCRIPTS.is_dir() and str(_MSTORE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_MSTORE_SCRIPTS))
import metrics_store


@contextlib.contextmanager
def registry_lock(mdir: Path):
    lock_path = mdir / ".video_registry.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_path, "a+", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def save_registry_atomic(reg_path: Path, data: Dict[str, Any]) -> None:
    atomic_json(reg_path, data)


def project_dir(data_root: Path) -> Path:
    """Resolve business workspace directory from workbench data_root or explicit --workspace."""
    return paths.get_workspace(data_root)


def metrics_dir(data_root: Path) -> Path:
    return paths.metrics_dir(data_root)


def collector_script(data_root: Path, name: str = "update_metrics.sh") -> Path:
    return paths.collectors_dir(data_root) / name


def _to_float(val: Any, allow_negative: bool = False) -> Optional[float]:
    if val is None or val == "" or val == "-" or isinstance(val, bool):
        return None
    try:
        v = float(val)
        if not math.isfinite(v):
            return None
        return v if (allow_negative or v >= 0) else None
    except (TypeError, ValueError):
        return None


def _to_int(val: Any, default: int = 0) -> int:
    v = _to_float(val)
    return int(round(v)) if v is not None else default


def _strip_html_tags(text: Any) -> str:
    return re.sub(r"<[^>]+>", "", str(text or "")).strip()


def _fmt_ts_cst(val: Any, fmt: str = "%m-%d %H:%M") -> str:
    fv = _to_float(val)
    if fv is None or fv <= 1e9:
        return ""
    sec = fv / 1000.0 if fv > 1e12 else fv
    try:
        return datetime.datetime.fromtimestamp(sec, tz=_TZ_CST).strftime(fmt)
    except Exception:
        return ""


_XHS_QUOTA_LABELS = {
    "vqa": ("视频画质", ""),
    "clickRate": ("封面点击率", "%"),
    "fullViewRate": ("完播率", "%"),
    "followFromDiscovery": ("发现页涨粉", "人"),
    "noteEngage": ("总互动量", ""),
    "viewTimeAvg": ("平均观看时长", "s"),
    "interactRate": ("互动率", "%"),
    "fullView5sRate": ("5s完播率", "%"),
}

_DY_SOURCE_LABELS = {
    "homepage_hot": "推荐页",
    "search": "搜索",
    "homepage": "个人主页",
    "familiar": "朋友/关注",
    "message": "私信/转发",
    "yumme_vv_all": "精选/西瓜等",
    "fresh": "同城",
    "other": "其他",
}

_DY_CAREER_LABELS = {
    "white_collar": "白领",
    "blue_collar_industry": "工业蓝领",
    "blue_collar_service": "服务蓝领",
    "inhouse_student": "学生",
    "it": "IT/互联网",
    "public_servant": "公务员/事业编",
    "retail": "零售",
    "restaurant": "餐饮",
    "finance": "金融",
    "teacher": "教育/教师",
    "building_worker": "建筑",
    "driver": "司机",
    "not_work": "未工作",
    "medical_staff": "医护",
    "agriculture": "农林牧渔",
    "delivery_man": "骑手/快递",
    "repair_worker": "维修",
}

_DY_ACTIVE_LABELS = {
    "4": "高活跃",
    "3": "中活跃",
    "2": "低活跃",
    "1": "极低活跃",
    "-1": "未知",
}

_DY_REVIEW_LABELS = {
    1: "审核中",
    2: "已过审",
    3: "未通过",
    4: "仅自己可见",
}


def _compute_benchmarks(videos: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Compute historical averages (and sample counts) across all / active / same-template videos."""
    def _calc(subset: List[Dict[str, Any]]) -> Dict[str, Any]:
        def _avg_for(plat: str, getter) -> Optional[Dict[str, Any]]:
            vals: List[float] = []
            for v in subset:
                p = v.get(plat)
                if not isinstance(p, dict):
                    continue
                val = getter(p)
                fv = _to_float(val, allow_negative=True)
                if fv is not None:
                    vals.append(fv)
            if not vals:
                return None
            return {"avg": round(sum(vals) / len(vals), 2), "n": len(vals)}

        def _dy_inter_rate(p: Dict[str, Any]) -> Optional[float]:
            pl = _to_float(p.get("plays"))
            if not pl or pl <= 0:
                return None
            tot = sum(_to_float(p.get(k)) or 0.0 for k in ("likes", "favs", "comments", "shares"))
            return round(tot / pl * 100.0, 2)

        def _bili_inter_rate(p: Dict[str, Any]) -> Optional[float]:
            ir = _to_float(p.get("interact_rate_pct"))
            if ir is not None:
                return ir
            pl = _to_float(p.get("plays"))
            if not pl or pl <= 0:
                return None
            tot = sum(_to_float(p.get(k)) or 0.0 for k in ("likes", "favs", "coins", "comments", "shares"))
            return round(tot / pl * 100.0, 2)

        return {
            "count": len(subset),
            "xhs": {
                k: _avg_for("xhs", fn)
                for k, fn in {
                    "imp": lambda p: p.get("imp"),
                    "views": lambda p: p.get("views"),
                    "ctr_pct": lambda p: p.get("ctr_pct"),
                    "exit2s_pct": lambda p: p.get("exit2s_pct"),
                    "finish5s_pct": lambda p: p.get("finish5s_pct"),
                    "full_view_rate_pct": lambda p: (p.get("extra") or {}).get("full_view_rate_pct") if (p.get("extra") or {}).get("full_view_rate_pct") is not None else p.get("finish_rate_pct"),
                    "avg_sec": lambda p: p.get("avg_sec"),
                    "likes": lambda p: p.get("likes"),
                    "favs": lambda p: p.get("favs"),
                    "comments": lambda p: p.get("comments"),
                    "shares": lambda p: p.get("shares"),
                    "rise_fans": lambda p: p.get("rise_fans"),
                    "interaction_rate_pct": lambda p: p.get("interaction_rate_pct"),
                    "share_rate_pct": lambda p: p.get("share_rate_pct"),
                    "fav_like_ratio": lambda p: p.get("fav_like_ratio"),
                    "quality_score": lambda p: p.get("quality_score"),
                }.items()
            },
            "dy": {
                k: _avg_for("dy", fn)
                for k, fn in {
                    "plays": lambda p: p.get("plays"),
                    "exit2s_pct": lambda p: p.get("exit2s_pct"),
                    "finish5s_pct": lambda p: p.get("finish5s_pct"),
                    "completion_rate_pct": lambda p: p.get("completion_rate_pct"),
                    "avg_sec": lambda p: p.get("avg_sec"),
                    "likes": lambda p: p.get("likes"),
                    "favs": lambda p: p.get("favs"),
                    "comments": lambda p: p.get("comments"),
                    "shares": lambda p: p.get("shares"),
                    "net_fans": lambda p: p.get("net_fans"),
                    "interaction_rate_pct": _dy_inter_rate,
                }.items()
            },
            "wx": {
                k: _avg_for("wx", fn)
                for k, fn in {
                    "plays": lambda p: p.get("plays"),
                    "completion_rate_pct": lambda p: p.get("completion_rate_pct"),
                    "avg_sec": lambda p: p.get("avg_sec"),
                    "thumb_like": lambda p: p.get("thumb_like"),
                    "recommend_heart": lambda p: p.get("recommend_heart"),
                    "forwards": lambda p: p.get("forwards"),
                    "comments": lambda p: p.get("comments"),
                    "follows": lambda p: p.get("follows"),
                    "forward_rate_pct": lambda p: p.get("forward_rate_pct"),
                    "social_spread_rate_pct": lambda p: p.get("social_spread_rate_pct"),
                }.items()
            },
            "bili": {
                k: _avg_for("bili", fn)
                for k, fn in {
                    "plays": lambda p: p.get("plays"),
                    "ctr_pct": lambda p: p.get("ctr_pct"),
                    "exit3s_pct": lambda p: p.get("exit3s_pct"),
                    "completion_rate_pct": lambda p: p.get("completion_rate_pct"),
                    "avg_sec": lambda p: p.get("avg_sec"),
                    "likes": lambda p: p.get("likes"),
                    "favs": lambda p: p.get("favs"),
                    "coins": lambda p: p.get("coins"),
                    "shares": lambda p: p.get("shares"),
                    "comments": lambda p: p.get("comments"),
                    "net_fans": lambda p: p.get("net_fans"),
                    "interact_rate_pct": _bili_inter_rate,
                }.items()
            },
        }

    pub_vids = [v for v in videos if not v.get("pending_collect")]
    active_vids = [v for v in pub_vids if not v.get("stat_frozen")]
    by_tpl: Dict[str, Any] = {}
    tpls = sorted({str(v.get("template") or "").strip() for v in pub_vids if v.get("template") and v.get("template") != "待标注"})
    for tpl in tpls:
        by_tpl[tpl] = _calc([v for v in pub_vids if v.get("template") == tpl])
    return {
        "all": _calc(pub_vids),
        "active": _calc(active_vids),
        "by_template": by_tpl,
    }


def _build_video_diagnosis(v: Dict[str, Any], bm_all: Dict[str, Any]) -> Dict[str, Any]:
    """Rule-based, evidence-grounded per-video diagnosis: good / issues / next_actions."""
    if v.get("pending_collect"):
        return {
            "score_status": "pending",
            "score_label": "待采",
            "summary_line": "已发布，等待下次后台数据采集后生成诊断结论。",
            "good": [],
            "issues": [],
            "next_actions": ["等下次采集完成后重点核对前 2 秒流失与封面点击率。"],
        }

    xr = v.get("xhs") or {}
    dr = v.get("dy") or {}
    wr = v.get("wx") or {}
    br = v.get("bili") or {}
    risk_flags = [str(x) for x in (v.get("risk_flags") or []) if x]

    def _avg(plat: str, key: str) -> Optional[float]:
        node = ((bm_all.get(plat) or {}).get(key)) or {}
        return _to_float(node.get("avg"), allow_negative=True)

    good: List[str] = []
    issues: List[str] = []
    actions: List[str] = []
    pts = 0

    if risk_flags:
        issues.append(f"风控/状态提示：{'、'.join(risk_flags)}")
        actions.append("先核查并处理风控/形态问题，不拿内容漏斗误判选题。")

    # XHS funnel checks
    if xr:
        xv = _to_float(xr.get("views"))
        xv_avg = _avg("xhs", "views")
        if xv is not None and xv_avg:
            ratio = (xv - xv_avg) / xv_avg * 100.0
            if ratio >= 20:
                good.append(f"小红书观看 {int(xv)}，高于均值 {xv_avg:.0f}（+{ratio:.0f}%）")
                pts += 1
            elif ratio <= -25:
                issues.append(f"小红书观看 {int(xv)}，低于均值 {xv_avg:.0f}（{ratio:.0f}%）")
                pts -= 1

        ctr = _to_float(xr.get("ctr_pct"))
        ctr_avg = _avg("xhs", "ctr_pct")
        ctr_med = _to_float(xr.get("ctr_median"))
        if ctr is not None:
            if ctr < 3.5:
                parts = [f"小红书封面点击 {ctr}%（<3.5% 红线）"]
                if ctr_avg is not None:
                    parts.append(f"均值 {ctr_avg}%")
                if ctr_med is not None:
                    parts.append(f"同类中位 {ctr_med}%")
                issues.append("，".join(parts))
                actions.append("封面增强痛点对比或结果反差，标题保留可搜的具体工具/场景词（双列流量互动率高）。")
                pts -= 1
            elif ctr_med is not None and ctr >= ctr_med:
                good.append(f"小红书封面点击 {ctr}%，跑赢同类中位 {ctr_med}%")
                pts += 1
            elif ctr_avg is not None and ctr >= ctr_avg + 0.5:
                good.append(f"小红书封面点击 {ctr}%，高于均值 {ctr_avg}%")
                pts += 1

        d5 = _to_float(((xr.get("trend") or {}).get("deltas") or {}).get("5", {}).get("delta"), allow_negative=True)
        if d5 is not None:
            if d5 >= 5:
                good.append(f"小红书 Δ5s 留存 +{d5}%，跑赢同类基准")
                pts += 1
            elif d5 <= -10:
                issues.append(f"小红书 Δ5s 留存 {d5}%，明显落后同类")
                pts -= 1

        exit2 = _to_float(xr.get("exit2s_pct"))
        exit2_avg = _avg("xhs", "exit2s_pct")
        max_drop_span = (xr.get("trend") or {}).get("max_drop_span")
        max_drop_pt = _to_float((xr.get("trend") or {}).get("max_drop_pt"))
        if exit2 is not None and exit2 >= 42:
            avg_txt = f"（均 {exit2_avg}%）" if exit2_avg is not None else ""
            drop_txt = f"，最大流失 {max_drop_span}（-{max_drop_pt:.0f}%）" if max_drop_span and max_drop_pt is not None else ""
            issues.append(f"小红书 2s 退出率偏高 {exit2}%{avg_txt}{drop_txt}")
            actions.append("前 2 秒直接抛成品画面/冲突数据＋口播首句钩子，避免静止打字或慢铺垫。")
            pts -= 1
        elif exit2 is not None and exit2_avg is not None and exit2 <= exit2_avg - 5:
            good.append(f"小红书 2s 退出率 {exit2}%，优于均值 {exit2_avg}%（低 {exit2_avg - exit2:.1f}%）")
            pts += 1
        elif max_drop_span and max_drop_pt is not None and max_drop_pt >= 20:
            issues.append(f"小红书最大单秒流失 {max_drop_span}（-{max_drop_pt:.0f}%）")
            actions.append(f"回看成片 {max_drop_span} 处镜头，补节奏切镜或信息增量，压住开头骤降。")

        ir = _to_float(xr.get("interaction_rate_pct"))
        ir_avg = _avg("xhs", "interaction_rate_pct")
        if ir is not None and ir_avg is not None:
            if ir >= ir_avg + 1.5:
                good.append(f"小红书互动率 {ir}%，高于均值 {ir_avg}%（超 {round(xr.get('interaction_beat_pct') or 0)}% 同类）")
                pts += 1
            elif ir <= ir_avg - 2.0:
                issues.append(f"小红书互动率 {ir}%，低于均值 {ir_avg}%")
                actions.append("结尾给可直接抄走/复用的清单或提问锚点，拉升收藏与评论。")

        rf = _to_float(xr.get("rise_fans"))
        rf_avg = _avg("xhs", "rise_fans")
        if rf is not None and rf_avg is not None:
            if rf >= max(5, rf_avg * 1.5):
                good.append(f"小红书涨粉 {int(rf)}，高于均值 {rf_avg:.1f}")
                pts += 1
            elif rf == 0 and (xv or 0) >= 300:
                issues.append(f"小红书观看 {int(xv)} 但涨粉 0")
                actions.append("口播收口补一句自然主页/关注引导（不放正文与首评），承接高观看人群。")

    # DY checks
    if dr:
        dp = _to_float(dr.get("plays"))
        dp_avg = _avg("dy", "plays")
        if dp is not None and dp_avg:
            ratio = (dp - dp_avg) / dp_avg * 100.0
            if ratio >= 30:
                good.append(f"抖音播放 {int(dp)}，高于均值 {dp_avg:.0f}（+{ratio:.0f}%）")
                pts += 1
            elif ratio <= -40:
                issues.append(f"抖音播放 {int(dp)}，低于均值 {dp_avg:.0f}（{ratio:.0f}%）")
        d_e2 = _to_float(dr.get("exit2s_pct"))
        d_e2_avg = _avg("dy", "exit2s_pct")
        if d_e2 is not None and d_e2_avg is not None and d_e2 >= d_e2_avg + 5:
            issues.append(f"抖音 2s 跳出 {d_e2}%，差于均值 {d_e2_avg}%")
        elif d_e2 is not None and d_e2_avg is not None and d_e2 <= d_e2_avg - 5:
            good.append(f"抖音 2s 跳出 {d_e2}%，优于均值 {d_e2_avg}%")
        if (dr.get("punish_info") or {}).get("reason"):
            issues.append(f"抖音处罚/限流：{dr['punish_info']['reason']}")

    # WX checks
    if wr:
        wp = _to_float(wr.get("plays"))
        wp_avg = _avg("wx", "plays")
        if wp is not None and wp_avg:
            ratio = (wp - wp_avg) / wp_avg * 100.0
            if ratio >= 30:
                good.append(f"视频号播放 {int(wp)}，高于均值 {wp_avg:.0f}（+{ratio:.0f}%）")
                pts += 1
            elif ratio <= -40:
                issues.append(f"视频号播放 {int(wp)}，低于均值 {wp_avg:.0f}（{ratio:.0f}%）")
        w_fwd = _to_float(wr.get("forwards"))
        w_fwd_avg = _avg("wx", "forwards")
        if w_fwd is not None and w_fwd_avg is not None and w_fwd >= max(20, w_fwd_avg * 1.5):
            good.append(f"视频号转发 {int(w_fwd)}（小红心 {wr.get('recommend_heart', 0)}），高于均值 {w_fwd_avg:.1f}")
            pts += 1
        w_fol = _to_float(wr.get("follows"))
        w_fol_avg = _avg("wx", "follows")
        if w_fol is not None and w_fol_avg is not None and w_fol >= max(15, w_fol_avg * 1.5):
            good.append(f"视频号涨粉 {int(w_fol)}，高于均值 {w_fol_avg:.1f}")

    # BILI checks
    if br:
        if br.get("limit_state"):
            issues.append(f"B站限流提示：{br.get('limit_reason') or '触发限制'}")
        not_ready = br.get("not_ready_fields") or []
        if "crash_rate" in not_ready or "full_play_ratio" in not_ready:
            issues.append("B站 T+1 深度指标未出全（通常 12:00 后齐备）")

    # Add existing action_hint if helpful and non-duplicate (skip when risk flag already owns action)
    hint = str(v.get("action_hint") or "").strip()
    if hint and not risk_flags and all(hint not in a for a in actions):
        actions.append(hint)

    # Deduplicate keeping order
    def _dedup(items: List[str]) -> List[str]:
        out, seen = [], set()
        for it in items:
            t = it.strip()
            if t and t not in seen:
                seen.add(t)
                out.append(t)
        return out

    good = _dedup(good)[:4]
    issues = _dedup(issues)[:4]
    actions = _dedup(actions)[:3]

    if risk_flags or (br.get("limit_state")):
        score_status = "risk"
        if risk_flags and all("小红书" in rf for rf in risk_flags) and not br.get("limit_state"):
            score_label = "红书限流"
        elif risk_flags and all("抖音" in rf for rf in risk_flags) and not br.get("limit_state"):
            score_label = "抖音风控"
        elif br.get("limit_state") and not risk_flags:
            score_label = "B站限流"
        else:
            score_label = "风控"
    elif pts >= 2:
        score_status, score_label = "win", "跑赢"
    elif pts <= -2:
        score_status, score_label = "weak", "偏弱"
    else:
        score_status, score_label = "mid", "持平"

    quad = str(v.get("quadrant") or "").strip()
    if score_status == "risk":
        if score_label == "红书限流" and risk_flags:
            summary_line = f"{risk_flags[0]}（抖音/视频号数据不受影响）。"
        else:
            summary_line = "先处理风控/状态异常，再评估内容漏斗。"
    elif score_status == "win":
        summary_line = f"核心指标跑赢均值，可复打同母题（{quad or '正向验证'}）。"
    elif score_status == "weak":
        summary_line = "多项核心指标低于均值，重点修开头留存与封面点击。"
    else:
        summary_line = "整体接近往期均值，按短板项单点调优。"

    return {
        "score_status": score_status,
        "score_label": score_label,
        "summary_line": summary_line,
        "good": good,
        "issues": issues,
        "next_actions": actions,
    }


def _extract_gender_summary(gender_rows: Any) -> Optional[Dict[str, Any]]:
    """Summarize gender distribution rows into {female_pct, male_pct, other_pct, label}."""
    if not isinstance(gender_rows, list) or not gender_rows:
        return None
    fem = male = other = 0.0
    for it in gender_rows:
        if not isinstance(it, dict):
            continue
        lbl = str(it.get("label") or it.get("title") or "").strip().lower()
        val = _to_float(it.get("pct") if it.get("pct") is not None else it.get("value"))
        if val is None:
            continue
        if "女" in lbl or lbl == "female":
            fem += val
        elif "男" in lbl or lbl == "male":
            male += val
        else:
            other += val
    if fem <= 0 and male <= 0:
        return None
    f_r = round(fem, 1)
    m_r = round(male, 1)
    o_r = round(other, 1) if other > 0 else 0.0
    lbl = f"女 {f_r:g}% · 男 {m_r:g}%"
    if o_r >= 1.0:
        lbl += f" · 未知 {o_r:g}%"
    return {"female_pct": f_r, "male_pct": m_r, "other_pct": o_r, "label": lbl}


def _extract_age_summary(age_rows: Any) -> Optional[Dict[str, Any]]:
    """Return top age brackets sorted by share descending for table/header badges."""
    if not isinstance(age_rows, list) or not age_rows:
        return None
    items: List[Dict[str, Any]] = []
    for it in age_rows:
        if not isinstance(it, dict):
            continue
        lbl = str(it.get("label") or it.get("title") or it.get("key") or "").strip()
        val = _to_float(it.get("pct") if it.get("pct") is not None else it.get("value"))
        if not lbl or lbl == "未知" or val is None or val <= 0:
            continue
        items.append({"label": lbl, "pct": round(val, 1)})
    if not items:
        return None
    items.sort(key=lambda x: x["pct"], reverse=True)
    top = items[:3]
    short_parts = [f"{x['label']} {round(x['pct'])}%" for x in top[:2]]
    full_parts = [f"{x['label']} {x['pct']:g}%" for x in top]
    return {
        "top": top,
        "short": " · ".join(short_parts),
        "label": " · ".join(full_parts),
    }


def _merge_detail_maps(base: Dict[str, Any], older: Dict[str, Any]) -> Dict[str, Any]:
    """Merge per-video detail dicts: newest snapshot wins, older backfills missing videos and missing sub-keys."""
    out = dict(base or {})
    for vid, odet in (older or {}).items():
        k = str(vid)
        if not isinstance(odet, dict):
            continue
        cur = out.get(k)
        if not isinstance(cur, dict):
            out[k] = odet
            continue
        merged = dict(cur)
        for sk, sv in odet.items():
            if sv is None:
                continue
            cv = merged.get(sk)
            if cv is None or (isinstance(cv, dict) and not cv) or (isinstance(cv, list) and not cv):
                merged[sk] = sv
            elif sk == "metrics_trend" and isinstance(cv, dict) and isinstance(sv, dict):
                ctm = dict(cv.get("trend_map") or {})
                stm = sv.get("trend_map") or {}
                for mk, mv in stm.items():
                    if mk not in ctm or not ctm.get(mk):
                        ctm[mk] = mv
                merged[sk] = {**cv, "trend_map": ctm}
            elif sk == "comments" and isinstance(cv, dict) and isinstance(sv, dict):
                if not (cv.get("items") or []) and (sv.get("items") or []):
                    merged[sk] = sv
        out[k] = merged
    return out


def _enrich_from_raw_snapshot(analysis: Dict[str, Any], snap_dir: Path, videos: List[Dict[str, Any]]) -> None:
    """Read-only backfill of granular XHS/DY/WX/BILI metrics from raw YYYY-MM-DD.json[.gz] (merged across history)."""
    date_str = str(analysis.get("date") or "").strip()
    if not date_str:
        return
    raw_path = metrics_store.find_raw_snapshot_for_date(snap_dir, date_str)
    if not raw_path or not raw_path.is_file():
        return
    try:
        raw = metrics_store.load_json_auto(raw_path)
    except Exception:
        return
    plats = raw.get("platforms") or {}
    acc = analysis.setdefault("account_summary", {})

    # Backfill older snapshots' per-video details & account portraits so morning/7d runs never lose history
    xhs_hist_details = dict((plats.get("xiaohongshu") or {}).get("note_details") or {})
    dy_hist_details = dict((plats.get("douyin") or {}).get("work_details") or {})
    wx_hist_details = dict((plats.get("wechat_channels") or {}).get("post_details") or {})
    xhs_acc_raw = dict((plats.get("xiaohongshu") or {}).get("account") or {})
    dy_acc_raw = dict((plats.get("douyin") or {}).get("account") or {})
    wx_acc_raw = dict((plats.get("wechat_channels") or {}).get("account") or {})
    try:
        all_raw_snaps = sorted(
            [p for p in snap_dir.iterdir() if p.is_file() and re.match(r"^\d{4}-\d{2}-\d{2}\.json(?:\.gz)?$", p.name) and p != raw_path],
            key=lambda p: p.name,
            reverse=True,
        )[:12]
        for older_p in all_raw_snaps:
            try:
                oraw = metrics_store.load_json_auto(older_p)
                oplats = oraw.get("platforms") or {}
                xhs_hist_details = _merge_detail_maps(xhs_hist_details, (oplats.get("xiaohongshu") or {}).get("note_details") or {})
                dy_hist_details = _merge_detail_maps(dy_hist_details, (oplats.get("douyin") or {}).get("work_details") or {})
                wx_hist_details = _merge_detail_maps(wx_hist_details, (oplats.get("wechat_channels") or {}).get("post_details") or {})
                ox_acc = (oplats.get("xiaohongshu") or {}).get("account") or {}
                for k in ("fans_portrait", "fans_source"):
                    if not xhs_acc_raw.get(k) and ox_acc.get(k):
                        xhs_acc_raw[k] = ox_acc[k]
                od_acc = (oplats.get("douyin") or {}).get("account") or {}
                if not dy_acc_raw.get("fans_summary") and od_acc.get("fans_summary"):
                    dy_acc_raw["fans_summary"] = od_acc["fans_summary"]
                ow_acc = (oplats.get("wechat_channels") or {}).get("account") or {}
                if not wx_acc_raw.get("fans_trend") and ow_acc.get("fans_trend"):
                    wx_acc_raw["fans_trend"] = ow_acc["fans_trend"]
            except Exception:
                continue
    except Exception:
        pass

    xhs_raw0 = plats.get("xiaohongshu") or {}
    if xhs_raw0.get("status") == "ok" or xhs_hist_details:
        xn_map = {str(n.get("id") or ""): n for n in (xhs_raw0.get("notes_list") or []) if isinstance(n, dict)}
        xp_map = {str(p.get("id") or ""): p for p in (xhs_raw0.get("posted_status") or []) if isinstance(p, dict)}
        xd_map = {str(k): v for k, v in xhs_hist_details.items() if isinstance(v, dict)}
        for v in videos:
            xr = v.get("xhs")
            xid = str((v.get("platform_ids") or {}).get("xhs") or "").strip()
            if not isinstance(xr, dict) or not xid:
                continue
            nl_it = xn_map.get(xid) or {}
            ps_it = xp_map.get(xid) or {}
            nd_it = xd_map.get(xid) or {}
            bd_it = nd_it.get("base") or {}
            if xr.get("rise_fans") is None:
                rf = _to_float(nl_it.get("increase_fans_count"))
                if rf is None or rf < 0:
                    rf = _to_float(bd_it.get("rise_fans_count"))
                if rf is not None and rf >= 0:
                    xr["rise_fans"] = int(round(rf))

            # Full XHS extra fields for 作品数据 detail view
            if nd_it or nl_it or ps_it:
                dur = ((ps_it.get("video_info") or {}).get("duration")) or ((nd_it.get("trend") or {}).get("max_sec"))
                full_view_pct = _to_float(bd_it.get("full_view_rate"))
                if full_view_pct is None:
                    full_view_pct = _to_float(xr.get("finish_rate_pct"))
                fans_vs_all = [
                    {"label": "封面点击率", "all": _to_float(bd_it.get("cover_click_rate")), "fans": _to_float(bd_it.get("cover_click_rate_with_fans")), "unit": "%"},
                    {"label": "2s 退出率", "all": _to_float(bd_it.get("exit_view2s_rate")), "fans": _to_float(bd_it.get("exit_view2s_rate_with_fans")), "unit": "%", "lower_better": True},
                    {"label": "5s 完播率", "all": _to_float(bd_it.get("finish5s_rate")), "fans": _to_float(bd_it.get("finish5s_rate_with_fans")), "unit": "%"},
                    {"label": "完整完播率", "all": _to_float(bd_it.get("full_view_rate")), "fans": _to_float(bd_it.get("full_view_rate_with_fans")), "unit": "%"},
                    {"label": "平均时长", "all": _to_float(bd_it.get("view_time_avg_with_double")) or _to_float(bd_it.get("view_time_avg")), "fans": _to_float(bd_it.get("view_time_avg_with_fans")), "unit": "s"},
                    {"label": "互动率", "all": _to_float(bd_it.get("interaction_rate")), "fans": _to_float(bd_it.get("interaction_rate_with_fans")), "unit": "%"},
                ]
                fans_share = {
                    "imp_pct": _to_float(bd_it.get("impl_count_rate_with_fans")),
                    "view_pct": _to_float(bd_it.get("view_rate_with_fans")),
                    "like_pct": _to_float(bd_it.get("like_rate_with_fans")),
                    "collect_pct": _to_float(bd_it.get("collect_rate_with_fans")),
                    "comment_pct": _to_float(bd_it.get("comment_rate_with_fans")),
                    "share_pct": _to_float(bd_it.get("share_rate_with_fans")),
                }
                analyse_items = []
                for a in (bd_it.get("analyse_infos") or []):
                    if not isinstance(a, dict):
                        continue
                    q = str(a.get("quota") or "")
                    lbl, unit = _XHS_QUOTA_LABELS.get(q, (q, ""))
                    cnt = _to_float(a.get("count"))
                    med = _to_float(a.get("median"))
                    if unit == "%":
                        if cnt is not None:
                            cnt = round(cnt * 100.0, 2)
                        if med is not None:
                            med = round(med * 100.0, 2)
                    elif unit == "s":
                        if cnt is not None:
                            cnt = round(cnt, 1)
                        if med is not None:
                            med = round(med, 1)
                    elif cnt is not None:
                        cnt = round(cnt, 2) if q == "vqa" else int(round(cnt))
                    analyse_items.append({
                        "quota": q,
                        "label": lbl,
                        "unit": unit,
                        "value": cnt,
                        "median": med,
                        "beat_pct": round((_to_float(a.get("scale")) or 0.0) * 100.0, 1),
                        "display": a.get("special_display_v2") or a.get("special_display") or "",
                        "summary": str(a.get("summary") or ""),
                    })
                sources_full = []
                for sr in ((nd_it.get("source") or {}).get("source") or []):
                    if not isinstance(sr, dict):
                        continue
                    inf = sr.get("info") or {}
                    sources_full.append({
                        "title": sr.get("title") or "",
                        "view_pct": _to_float(sr.get("value_with_double")) if sr.get("value_with_double") is not None else _to_float(sr.get("value")),
                        "imp_count": _to_int(inf.get("imp_count"), 0) if inf.get("imp_count") is not None else None,
                        "imp_rate": _to_float(inf.get("imp_rate")),
                        "view_count": _to_int(inf.get("view_count"), 0) if inf.get("view_count") is not None else None,
                        "click_rate": _to_float(inf.get("click_rate")),
                        "view_time_avg": _to_float(inf.get("view_time_avg")),
                        "interaction_count": _to_int(inf.get("interaction_count"), 0) if inf.get("interaction_count") is not None else None,
                        "interaction_rate": _to_float(inf.get("interaction_rate")),
                        "like_count": _to_int(inf.get("like_count"), 0) if inf.get("like_count") is not None else None,
                        "collect_count": _to_int(inf.get("collect_count"), 0) if inf.get("collect_count") is not None else None,
                        "comment_count": _to_int(inf.get("comment_count"), 0) if inf.get("comment_count") is not None else None,
                    })
                sources_full.sort(key=lambda x: x.get("view_pct") or 0.0, reverse=True)
                pr = nd_it.get("portrait") or {}
                portrait_full = {
                    k: [{"label": str(it.get("title") or ""), "pct": _to_float(it.get("value")) or 0.0} for it in (pr.get(k) or []) if isinstance(it, dict)]
                    for k in ("gender", "age", "city", "interest")
                }
                # Daily series
                day_d = bd_it.get("day") or {}
                def _day_map(lst_name: str) -> Dict[str, Any]:
                    out_m: Dict[str, Any] = {}
                    for it in (day_d.get(lst_name) or []):
                        if not isinstance(it, dict):
                            continue
                        dk = _fmt_ts_cst(it.get("date"), "%m-%d")
                        if dk:
                            out_m[dk] = it.get("count_with_double") if it.get("count_with_double") is not None else it.get("count")
                    return out_m
                d_imp = _day_map("imp_list")
                d_view = _day_map("view_list")
                d_ctr = _day_map("cover_click_rate_list")
                d_f5 = _day_map("finish5s_list")
                d_e2 = _day_map("exit_view2s_list")
                d_int = _day_map("interact_list")
                d_rf = _day_map("rise_fans_list")
                d_lk = _day_map("like_list")
                d_fv = _day_map("collect_list")
                d_cm = _day_map("comment_list")
                d_sh = _day_map("share_list")
                d_vt = _day_map("view_time_list")
                d_fl = _day_map("finish_list")
                day_keys = sorted(set(d_imp) | set(d_view) | set(d_int) | set(d_rf))
                daily_series = [
                    {
                        "date": dk,
                        "imp": _to_int(d_imp.get(dk)) if dk in d_imp else None,
                        "views": _to_int(d_view.get(dk)) if dk in d_view else None,
                        "ctr_pct": _to_float(d_ctr.get(dk)),
                        "exit2s_pct": _to_float(d_e2.get(dk)),
                        "finish5s_pct": _to_float(d_f5.get(dk)),
                        "full_view_pct": _to_float(d_fl.get(dk)),
                        "avg_sec": _to_float(d_vt.get(dk)),
                        "interact_rate_pct": _to_float(d_int.get(dk)),
                        "rise_fans": _to_int(d_rf.get(dk)) if dk in d_rf else None,
                        "likes": _to_int(d_lk.get(dk)) if dk in d_lk else None,
                        "favs": _to_int(d_fv.get(dk)) if dk in d_fv else None,
                        "comments": _to_int(d_cm.get(dk)) if dk in d_cm else None,
                        "shares": _to_int(d_sh.get(dk)) if dk in d_sh else None,
                    }
                    for dk in day_keys
                ]
                # Hourly series (views)
                hour_d = bd_it.get("hour") or {}
                hourly_views = []
                for it in (hour_d.get("view_list") or []):
                    if not isinstance(it, dict):
                        continue
                    tk = _fmt_ts_cst(it.get("date"), "%m-%d %H:%M")
                    if tk:
                        hourly_views.append({"time": tk, "views": _to_int(it.get("count_with_double") if it.get("count_with_double") is not None else it.get("count"), 0)})
                nz_idx = [i for i, p in enumerate(hourly_views) if p["views"] > 0]
                if nz_idx:
                    hourly_views = hourly_views[max(0, nz_idx[0]):nz_idx[-1] + 1][-48:]
                else:
                    hourly_views = []
                note_tags = [str(t.get("name") or "").strip() for t in ((bd_it.get("note_info") or {}).get("tags") or []) if isinstance(t, dict) and t.get("name")]
                xr["extra"] = {
                    "duration_sec": _to_int(dur) if dur else None,
                    "danmaku": _to_int(bd_it.get("danmaku_count"), _to_int(nl_it.get("danmaku_count"), 0)),
                    "quotes": _to_int(bd_it.get("quote_count"), 0),
                    "play60s": _to_int(bd_it.get("play60s_count"), 0),
                    "full_view_rate_pct": full_view_pct,
                    "note_post_days": _to_int(bd_it.get("note_post_days")) if bd_it.get("note_post_days") is not None else None,
                    "data_updated_at": _fmt_ts_cst(bd_it.get("data_last_update_time")),
                    "trend_summary": _strip_html_tags((nd_it.get("trend") or {}).get("summary")),
                    "note_tags": note_tags,
                    "hourly_views": hourly_views,
                    "fans_vs_all": [r for r in fans_vs_all if r["all"] is not None or r["fans"] is not None],
                    "fans_share": fans_share,
                    "analyse_infos": analyse_items,
                    "sources_full": sources_full,
                    "portrait_full": portrait_full,
                    "gender_summary": _extract_gender_summary(portrait_full.get("gender")),
                    "age_summary": _extract_age_summary(portrait_full.get("age")),
                    "daily_series": daily_series,
                    "diag5_text": {k: _strip_html_tags(val).replace("笔记诊断\n", "").replace("\n", " · ") for k, val in (nd_it.get("diag5_text") or {}).items()},
                }
                if xr["extra"]["gender_summary"]:
                    xr["gender_summary"] = xr["extra"]["gender_summary"]
                if xr["extra"]["age_summary"]:
                    xr["age_summary"] = xr["extra"]["age_summary"]
        # Account-level XHS fans portrait & fans source
        xhs_acc = acc.setdefault("xhs", {})
        xfp = xhs_acc_raw.get("fans_portrait") or {}
        if isinstance(xfp, dict) and any(xfp.get(k) for k in ("gender", "age", "city", "interest")):
            def _xhs_p_list(arr):
                return [{"label": str(it.get("title") or ""), "pct": _to_float(it.get("value")) or 0.0} for it in (arr or []) if isinstance(it, dict) and it.get("title")]
            x_gender = _xhs_p_list(xfp.get("gender"))
            x_age = sorted(_xhs_p_list(xfp.get("age")), key=lambda x: x["pct"], reverse=True)
            xhs_acc["fans_portrait"] = {
                "gender": x_gender,
                "gender_summary": _extract_gender_summary(x_gender),
                "age": x_age,
                "city": _xhs_p_list(xfp.get("city"))[:8],
                "interest": _xhs_p_list(xfp.get("interest"))[:8],
            }
        xfsrc = xhs_acc_raw.get("fans_source")
        if isinstance(xfsrc, list) and xfsrc:
            raw_vals = [(str(it.get("title") or ""), _to_float(it.get("value")) or 0.0) for it in xfsrc if isinstance(it, dict) and it.get("title")]
            s_tot = sum(v for _, v in raw_vals) or 100.0
            xhs_acc["fans_source"] = sorted(
                [{"label": lbl, "pct": round(val * 100.0 / s_tot, 1) if s_tot != 100.0 else round(val, 1), "raw": val} for lbl, val in raw_vals if val > 0],
                key=lambda x: x["pct"],
                reverse=True,
            )

    dy_raw = plats.get("douyin") or {}
    if dy_raw.get("status") == "ok" or dy_hist_details:
        wd_map = {str(k): v for k, v in dy_hist_details.items() if isinstance(v, dict)}
        for v in videos:
            dy_rep = v.get("dy")
            did = str((v.get("platform_ids") or {}).get("dy") or "").strip()
            if not isinstance(dy_rep, dict) or not did or did not in wd_map:
                continue
            mm = ((wd_map[did].get("mget") or {}).get("metrics")) or {}
            if dy_rep.get("favs") is None:
                dy_rep["favs"] = _to_int(mm.get("favorite_count"), 0)
            if dy_rep.get("exit2s_pct") is None:
                b2 = _to_float(mm.get("bounce_rate_2s"))
                if b2 is not None:
                    dy_rep["exit2s_pct"] = round(b2 * 100, 1)
            if dy_rep.get("finish5s_pct") is None:
                f5 = _to_float(mm.get("completion_rate_5s"))
                if f5 is not None:
                    dy_rep["finish5s_pct"] = round(f5 * 100, 1)
            if dy_rep.get("completion_rate_pct") is None:
                cr = _to_float(mm.get("completion_rate"))
                if cr is not None:
                    dy_rep["completion_rate_pct"] = round(cr * 100, 1)
            if dy_rep.get("avg_sec") is None:
                av = _to_float(mm.get("avg_view_second"))
                if av is not None:
                    dy_rep["avg_sec"] = round(av, 1)
            if dy_rep.get("net_fans") is None:
                sub = _to_int(mm.get("subscribe_count"), 0)
                unsub = _to_int(mm.get("unsubscribe_count"), 0)
                dy_rep["net_fans"] = sub - unsub
            # Full DY extra fields
            mget = wd_map[did].get("mget") or {}
            dur_ms = _to_float(((mget.get("video_info") or {}).get("duration")))
            rev_code = (mget.get("review") or {}).get("status")
            ps_rows = []
            for ps in ((wd_map[did].get("play_source") or {}).get("play_source") or []):
                if not isinstance(ps, dict):
                    continue
                pk = str(ps.get("key") or "")
                val_pct = round((_to_float(ps.get("value")) or 0.0) * 100.0, 2)
                hdiff = _to_float(ps.get("history_difference"), allow_negative=True)
                ps_rows.append({
                    "key": pk,
                    "label": _DY_SOURCE_LABELS.get(pk, pk),
                    "pct": val_pct,
                    "history_diff_pct": round(hdiff * 100.0, 2) if hdiff is not None else None,
                })
            ps_rows.sort(key=lambda x: x["pct"], reverse=True)
            sk_raw = wd_map[did].get("search_keyword") or {}
            search_kw = {
                "from": [{"kw": x.get("keyword") or "", "pct": round((_to_float(x.get("percent")) or 0.0) * 100.0, 1)} for x in (sk_raw.get("show_from") or []) if isinstance(x, dict)],
                "inspire": [{"kw": x.get("keyword") or "", "pct": round((_to_float(x.get("percent")) or 0.0) * 100.0, 1)} for x in (sk_raw.get("inspire_search") or []) if isinstance(x, dict)],
            }
            tmap = (wd_map[did].get("metrics_trend") or {}).get("trend_map") or {}
            vc_dict = tmap.get("view_count") or {}
            trend_raw = vc_dict.get("0") or next((v for v in vc_dict.values() if isinstance(v, list) and v), [])
            hourly_views = []
            for pt_item in trend_raw:
                if not isinstance(pt_item, dict):
                    continue
                dt = str(pt_item.get("date_time") or "")
                lbl = dt[5:16] if len(dt) >= 16 else dt
                hourly_views.append({"time": lbl, "views": _to_int(pt_item.get("value"), 0)})
            non_zero_idx = [i for i, p in enumerate(hourly_views) if p["views"] > 0]
            if non_zero_idx:
                hourly_views = hourly_views[max(0, non_zero_idx[0] - 1):non_zero_idx[-1] + 1][-48:]
            else:
                hourly_views = []
            sc_dict = tmap.get("subscribe_count") or {}
            sub_trend_raw = sc_dict.get("0") or next((v for v in sc_dict.values() if isinstance(v, list) and v), [])
            hourly_fans = []
            for pt_item in sub_trend_raw:
                if not isinstance(pt_item, dict):
                    continue
                dt = str(pt_item.get("date_time") or "")
                lbl = dt[5:16] if len(dt) >= 16 else dt
                hourly_fans.append({"time": lbl, "fans": _to_int(pt_item.get("value"), 0)})
            nz_f = [i for i, p in enumerate(hourly_fans) if p["fans"] > 0]
            hourly_fans = hourly_fans[max(0, nz_f[0] - 1):nz_f[-1] + 1][-48:] if nz_f else []

            # Official item_compare diagnosis (vs previous 10 works) + category labels
            cmp_raw = wd_map[did].get("item_compare") or {}
            cmp_item_meta = cmp_raw.get("item") or {}
            cat_labels = [
                str(lbl.get("Name") or "").strip()
                for lbl in (cmp_item_meta.get("first_label"), cmp_item_meta.get("second_label"))
                if isinstance(lbl, dict) and str(lbl.get("Name") or "").strip()
            ]
            compare_rows = []
            for cm in (cmp_raw.get("metrics") or []):
                if not isinstance(cm, dict) or not cm.get("name_desc"):
                    continue
                mtype = _to_int(cm.get("metric_type"), 0)
                sv = _to_float(cm.get("self_value"))
                cv = _to_float(cm.get("compare_value"))
                dv = _to_float(cm.get("diff_value"), allow_negative=True)
                unit = "%" if mtype == 0 else ("s" if mtype == 2 else "")
                if unit == "%":
                    sv = round(sv * 100.0, 2) if sv is not None else None
                    cv = round(cv * 100.0, 2) if cv is not None else None
                    dv = round(dv * 100.0, 2) if dv is not None else None
                elif unit == "s":
                    sv = round(sv, 1) if sv is not None else None
                    cv = round(cv, 1) if cv is not None else None
                    dv = round(dv, 1) if dv is not None else None
                compare_rows.append({
                    "name": str(cm.get("name") or ""),
                    "label": str(cm.get("name_desc") or ""),
                    "unit": unit,
                    "self_val": sv,
                    "compare_val": cv,
                    "diff_val": dv,
                    "affect_type": _to_int(cm.get("affect_type"), 0),
                    "suggestion": str(cm.get("suggestion") or "").strip(),
                })
            # Progress analysis (rewind/fast-forward hotspots & retention points)
            prog_raw = wd_map[did].get("progress_analysis") or {}
            def _prog_pts(arr):
                out_p = []
                for it in (arr or []):
                    if not isinstance(it, dict):
                        continue
                    sec = _to_float(it.get("key"))
                    val = _to_float(it.get("value"))
                    if sec is not None and val is not None:
                        out_p.append({"sec": round(sec, 1), "pct": round(val * 100.0, 2)})
                return out_p
            progress_info = {
                "jump_backward": _prog_pts(prog_raw.get("jump_backward")),
                "jump_forward": _prog_pts(prog_raw.get("jump_forward")),
                "retention": _prog_pts(prog_raw.get("retention") or prog_raw.get("play_retention") or prog_raw.get("current_item")),
            }
            # Comments list
            cmt_raw = wd_map[did].get("comments") or {}
            cmt_items = []
            for ci in (cmt_raw.get("items") or []):
                if not isinstance(ci, dict) or not str(ci.get("text") or "").strip():
                    continue
                cmt_items.append({
                    "cid": str(ci.get("cid") or ""),
                    "user": str(ci.get("user") or "匿名用户"),
                    "text": str(ci.get("text") or "").strip(),
                    "digg_count": _to_int(ci.get("digg_count"), 0),
                    "reply_count": _to_int(ci.get("reply_count"), 0),
                    "time": _fmt_ts_cst(ci.get("create_time"), "%m-%d %H:%M"),
                    "ip_label": str(ci.get("ip_label") or ""),
                    "is_author_digged": bool(ci.get("is_author_digged")),
                })
            comments_info = {
                "total": _to_int(cmt_raw.get("total"), len(cmt_items)),
                "items": cmt_items,
            }
            dp = wd_map[did].get("portrait") or {}
            def _dy_ratio(arr, lbl_map=None, tgi_arr=None):
                tgi_map = {}
                for ti in (tgi_arr or []):
                    if isinstance(ti, dict) and ti.get("key") is not None:
                        tv = _to_float(ti.get("value"))
                        if tv is not None:
                            tgi_map[str(ti.get("key"))] = int(round(tv))
                out_l = []
                for it in (arr or []):
                    if not isinstance(it, dict):
                        continue
                    k = str(it.get("key") or "")
                    row = {"label": (lbl_map or {}).get(k, k), "pct": round((_to_float(it.get("value")) or 0.0) * 100.0, 1)}
                    if k in tgi_map:
                        row["tgi"] = tgi_map[k]
                    out_l.append(row)
                return sorted(out_l, key=lambda x: x["pct"], reverse=True)
            dy_portrait = {
                "gender": _dy_ratio((dp.get("gender") or {}).get("ratio_list"), {"male": "男性", "female": "女性"}, (dp.get("gender") or {}).get("tgi_list")),
                "age": _dy_ratio((dp.get("age") or {}).get("ratio_list"), None, (dp.get("age") or {}).get("tgi_list")),
                "city_level": _dy_ratio((dp.get("city_level") or {}).get("ratio_list"), None, (dp.get("city_level") or {}).get("tgi_list")),
                "province": _dy_ratio((dp.get("province") or {}).get("ratio_list"))[:8],
                "career": _dy_ratio(dp.get("career"), _DY_CAREER_LABELS)[:8],
                "active": _dy_ratio(dp.get("active"), _DY_ACTIVE_LABELS),
                "new_user": _dy_ratio(dp.get("new_user")),
            }
            ao = wd_map[did].get("audience_others") or {}
            topics_pref = [str(t.get("cha_name") or "") for t in (ao.get("audience_prefer_topic") or []) if isinstance(t, dict) and t.get("cha_name")][:10]
            aud_pref = []
            for pf_it in (((ao.get("audience_preference") or {}).get("total_data") or {}).get("ratio_data") or [])[:12]:
                if not isinstance(pf_it, dict) or not pf_it.get("key"):
                    continue
                sub = [str(st.get("key") or "") for st in (pf_it.get("second_tag_data") or []) if isinstance(st, dict) and st.get("key")][:2]
                aud_pref.append({
                    "label": str(pf_it.get("key")),
                    "sub": "/".join(sub),
                    "pct": round((_to_float(pf_it.get("value")) or 0.0) * 100.0, 1),
                })
            aud_search_kws = [
                {"kw": str(sk.get("keywords") or ""), "cnt": _to_int(sk.get("query_cnt_7d"), 0)}
                for sk in (ao.get("audience_search_most_keywords") or [])
                if isinstance(sk, dict) and sk.get("keywords")
            ][:10]
            dy_rep["extra"] = {
                "duration_sec": round(dur_ms / 1000.0, 1) if dur_ms else None,
                "cover_show": _to_int(mm.get("cover_show"), 0),
                "avg_view_proportion_pct": round((_to_float(mm.get("avg_view_proportion")) or 0.0) * 100.0, 1) if mm.get("avg_view_proportion") is not None else None,
                "like_rate_pct": round((_to_float(mm.get("like_rate")) or 0.0) * 100.0, 2) if mm.get("like_rate") is not None else None,
                "favorite_rate_pct": round((_to_float(mm.get("favorite_rate")) or 0.0) * 100.0, 2) if mm.get("favorite_rate") is not None else None,
                "comment_rate_pct": round((_to_float(mm.get("comment_rate")) or 0.0) * 100.0, 2) if mm.get("comment_rate") is not None else None,
                "share_rate_pct": round((_to_float(mm.get("share_rate")) or 0.0) * 100.0, 2) if mm.get("share_rate") is not None else None,
                "dislike_count": _to_int(mm.get("dislike_count"), 0),
                "dislike_rate_pct": round((_to_float(mm.get("dislike_rate")) or 0.0) * 100.0, 3) if mm.get("dislike_rate") is not None else None,
                "download_count": _to_int(mm.get("download_count"), 0),
                "danmaku_count": _to_int(mm.get("danmaku_count"), 0),
                "homepage_visit_count": _to_int(mm.get("homepage_visit_count"), 0),
                "fan_view_proportion_pct": round((_to_float(mm.get("fan_view_proportion")) or 0.0) * 100.0, 2) if mm.get("fan_view_proportion") is not None else None,
                "subscribe_count": _to_int(mm.get("subscribe_count"), 0),
                "unsubscribe_count": _to_int(mm.get("unsubscribe_count"), 0),
                "subscribe_rate_pct": round((_to_float(mm.get("subscribe_rate")) or 0.0) * 100.0, 3) if mm.get("subscribe_rate") is not None else None,
                "review_status": _DY_REVIEW_LABELS.get(rev_code, str(rev_code) if rev_code is not None else ""),
                "sources": ps_rows,
                "search_keywords": search_kw,
                "hourly_views": hourly_views,
                "hourly_fans": hourly_fans,
                "category_labels": cat_labels,
                "compare_hour": _to_int(cmp_raw.get("compare_hour")) if cmp_raw.get("compare_hour") is not None else None,
                "item_compare": compare_rows,
                "progress_analysis": progress_info,
                "comments": comments_info,
                "portrait_full": dy_portrait,
                "gender_summary": _extract_gender_summary(dy_portrait.get("gender")),
                "age_summary": _extract_age_summary(dy_portrait.get("age")),
                "audience_topics": topics_pref,
                "audience_prefs": aud_pref,
                "audience_search_kws": aud_search_kws,
            }
            if dy_rep["extra"]["gender_summary"]:
                dy_rep["gender_summary"] = dy_rep["extra"]["gender_summary"]
            if dy_rep["extra"]["age_summary"]:
                dy_rep["age_summary"] = dy_rep["extra"]["age_summary"]
        dy_acc = acc.setdefault("dy", {})
        if dy_acc.get("rise_fans_7d") is None:
            metrics_list = (dy_acc_raw.get("dashboard_fans_7d") or {}).get("metrics") or (dy_acc_raw.get("dashboard_7d") or {}).get("metrics") or []
            net_7d = next(
                (_to_int(m.get("metric_value"), 0) for m in metrics_list if m.get("english_metric_name") == "net_fans_cnt"),
                None,
            )
            if net_7d is not None:
                dy_acc["rise_fans_7d"] = net_7d
        # Account-level Douyin fans portrait & fans source from fans/summary/v2
        dy_fsum = dy_acc_raw.get("fans_summary") or {}
        if isinstance(dy_fsum, dict) and dy_fsum.get("gender_distribution"):
            def _dy_fs_list(arr, lbl_map=None):
                out_l = []
                for it in (arr or []):
                    if not isinstance(it, dict):
                        continue
                    raw_lbl = str(it.get("label") or "")
                    lbl = (lbl_map or {}).get(raw_lbl, raw_lbl)
                    val = _to_float(it.get("count"))
                    if lbl and val is not None:
                        out_l.append({"label": lbl, "pct": round(val, 1)})
                return sorted(out_l, key=lambda x: x["pct"], reverse=True)
            d_gender = _dy_fs_list(dy_fsum.get("gender_distribution"), {"male": "男性", "female": "女性"})
            d_kws = [
                {"kw": str(x.get("name") or ""), "val": _to_int(x.get("value"), 0)}
                for x in ((dy_fsum.get("fans_portrait") or {}).get("like_item_keyword") or [])[:12]
                if isinstance(x, dict) and x.get("name")
            ]
            dy_acc["fans_portrait"] = {
                "gender": d_gender,
                "gender_summary": _extract_gender_summary(d_gender),
                "age": _dy_fs_list(dy_fsum.get("age_distribution")),
                "city": _dy_fs_list(dy_fsum.get("city_distribution"))[:8],
                "interest": _dy_fs_list(dy_fsum.get("fans_interest_distribution"))[:8],
                "device": _dy_fs_list(dy_fsum.get("device_brand_distribution"))[:6],
                "active": _dy_fs_list(dy_fsum.get("active_levels")),
                "keywords": d_kws,
            }
            fl_raw = (dy_fsum.get("fans_portrait") or {}).get("from_label") or []
            fl_tot = sum(_to_int(x.get("count"), 0) for x in fl_raw if isinstance(x, dict)) or 1
            dy_sources = sorted(
                [{"label": str(x.get("name") or ""), "count": _to_int(x.get("count"), 0),
                  "pct": round(_to_int(x.get("count"), 0) * 100.0 / fl_tot, 1)}
                 for x in fl_raw if isinstance(x, dict) and x.get("name") and _to_int(x.get("count"), 0) > 0],
                key=lambda x: x["count"],
                reverse=True,
            )
            if dy_sources:
                dy_acc["fans_source"] = dy_sources

    wx_raw = plats.get("wechat_channels") or {}
    if wx_raw.get("status") == "ok" or wx_hist_details or wx_acc_raw:
        wx_acc = acc.setdefault("wx", {})
        td = (wx_acc_raw.get("all_post_total_7d") or {}).get("totalData") or {}
        if td.get("follow") and wx_acc.get("rise_fans_7d") is None:
            wx_acc["rise_fans_7d"] = sum(_to_int(x, 0) for x in (td.get("follow") or []))
        ft_tabs_acc = (wx_acc_raw.get("fans_trend") or {}).get("fansDataByTabtype") or []
        if ft_tabs_acc:
            wx_fsrcs = []
            for it in ft_tabs_acc:
                if not isinstance(it, dict):
                    continue
                tot_arr = it.get("total") or []
                cnt = _to_int(tot_arr[-1], 0) if tot_arr else 0
                if cnt > 0:
                    wx_fsrcs.append({"label": str(it.get("tabTypeName") or "其他"), "count": cnt})
            w_tot_f = sum(x["count"] for x in wx_fsrcs) or 1
            for x in wx_fsrcs:
                x["pct"] = round(x["count"] * 100.0 / w_tot_f, 1)
            wx_fsrcs.sort(key=lambda x: x["count"], reverse=True)
            if wx_fsrcs:
                wx_acc["fans_source"] = wx_fsrcs
        if not wx_acc.get("fans_portrait"):
            wx_acc["fans_portrait_note"] = "视频号需 ≥100 粉后开放官方性别/年龄画像"
        wx_pd_map = {str(k): val for k, val in wx_hist_details.items() if isinstance(val, dict)}
        for v in videos:
            w_rep = v.get("wx")
            wid = str((v.get("platform_ids") or {}).get("wx") or "").strip()
            if not isinstance(w_rep, dict) or not wid or wid not in wx_pd_map:
                continue
            wpd = wx_pd_map[wid]
            sa = wpd.get("source_aggregate") or {}
            feed_tabs = ((sa.get("feedData") or [{}])[0].get("dataByTabtype") or []) if sa.get("feedData") else []
            wx_srcs = []
            tot_b = 0
            for tab_it in feed_tabs:
                if not isinstance(tab_it, dict):
                    continue
                dd = tab_it.get("data") or {}
                br_sum = sum(_to_int(x, 0) for x in (dd.get("browse") or []))
                tot_b += br_sum
                wx_srcs.append({
                    "name": str(tab_it.get("tabTypeName") or ""),
                    "browse": br_sum,
                    "heart_like": sum(_to_int(x, 0) for x in (dd.get("like") or [])),
                    "thumb_like": sum(_to_int(x, 0) for x in (dd.get("fav") or [])),
                    "forward": sum(_to_int(x, 0) for x in (dd.get("forward") or [])),
                    "comment": sum(_to_int(x, 0) for x in (dd.get("comment") or [])),
                    "follow": sum(_to_int(x, 0) for x in (dd.get("follow") or [])),
                })
            for s in wx_srcs:
                s["pct"] = round(s["browse"] / tot_b * 100.0, 1) if tot_b > 0 else 0.0
            wx_srcs.sort(key=lambda x: x["browse"], reverse=True)
            # Parse fans vs non-fans split from dataByFanstype
            fans_split = []
            for fi, fobj in enumerate(sa.get("dataByFanstype") or []):
                if not isinstance(fobj, dict):
                    continue
                ft_tabs = fobj.get("dataByTabtype") or []
                all_tab = next((t for t in ft_tabs if isinstance(t, dict) and t.get("tabType") == 999), ft_tabs[0] if ft_tabs else None)
                if not isinstance(all_tab, dict):
                    continue
                fdd = all_tab.get("data") or {}
                ft_code = fobj.get("fansType")
                ft_name = str(fobj.get("fansTypeName") or ({0: "非粉丝", 1: "粉丝", 2: "全部"}.get(ft_code) if ft_code is not None else ("粉丝" if fi == 1 else "非粉丝")))
                fans_split.append({
                    "label": ft_name,
                    "browse": sum(_to_int(x, 0) for x in (fdd.get("browse") or [])),
                    "heart_like": sum(_to_int(x, 0) for x in (fdd.get("like") or [])),
                    "thumb_like": sum(_to_int(x, 0) for x in (fdd.get("fav") or [])),
                    "forward": sum(_to_int(x, 0) for x in (fdd.get("forward") or [])),
                    "comment": sum(_to_int(x, 0) for x in (fdd.get("comment") or [])),
                    "follow": sum(_to_int(x, 0) for x in (fdd.get("posFollow") or fdd.get("follow") or [])),
                    "unfollow": sum(_to_int(x, 0) for x in (fdd.get("negFollow") or [])),
                    "danmaku": sum(_to_int(x, 0) for x in (fdd.get("bulletComment") or [])),
                })
            lr = wpd.get("lost_rate") or {}
            wx_curve = []
            for l_it in (lr.get("items") or []):
                if not isinstance(l_it, dict):
                    continue
                sec = _to_int(l_it.get("sec"), _to_int(l_it.get("second"), -1))
                rv = _to_float(l_it.get("retainRate") if l_it.get("retainRate") is not None else l_it.get("retention"))
                if sec >= 0 and rv is not None:
                    wx_curve.append({"sec": sec, "pct": round(rv * 100.0 if rv <= 1.0 else rv, 1)})
            w_rep["extra"] = {
                "video_len": _to_int(lr.get("videoLen")) if lr.get("videoLen") is not None else None,
                "max_lost_sec": _to_int(lr.get("maxLostRateSec")) if lr.get("maxLostRateSec") is not None else None,
                "total_browse": tot_b,
                "sources": wx_srcs,
                "fans_split": fans_split,
                "retention_curve": wx_curve,
            }

    bili_raw = plats.get("bilibili") or {}
    if bili_raw.get("status") == "ok":
        bwd_map = {str(k): v for k, v in (bili_raw.get("work_details") or {}).items()}
        b_arch = {
            str(((a.get("Archive") or {}).get("bvid") or "")): a
            for a in (bili_raw.get("archives_list") or [])
            if isinstance(a, dict)
        }
        for v in videos:
            b_rep = v.get("bili")
            bid = str((v.get("platform_ids") or {}).get("bili") or "").strip()
            if not isinstance(b_rep, dict) or not bid or bid not in bwd_map:
                continue
            bd = bwd_map[bid]
            cmp_d = bd.get("compare") or {}
            cmp_list = [x for x in (cmp_d.get("list") or []) if isinstance(x, dict)]
            cmp_item = next((x for x in cmp_list if str(x.get("bvid") or "") == bid), {})
            cmp_st = cmp_item.get("stat") or cmp_d.get("stat") or {}
            not_ready = {str(f) for f in (cmp_st.get("not_ready_field") or cmp_d.get("not_ready_field") or [])}
            t1_pending = ("crash_rate" in not_ready) or ("full_play_ratio" in not_ready)
            ov_st = (bd.get("overview") or {}).get("stat") or {}
            ptf = (bd.get("trans_fans") or {}).get("play_trans_fan") or {}
            if b_rep.get("coins") is None:
                bst = (b_arch.get(bid) or {}).get("stat") or {}
                b_rep["coins"] = _to_int(bst.get("coin"), _to_int(ov_st.get("coin"), _to_int(cmp_st.get("coin"), 0)))
            if b_rep.get("ctr_pct") is None and "tm_rate" not in not_ready:
                tm = _to_float(cmp_st.get("tm_rate"))
                if tm is not None and not (tm == 0 and t1_pending):
                    b_rep["ctr_pct"] = round(tm / 100.0, 2)
            if b_rep.get("exit3s_pct") is None and "crash_rate" not in not_ready:
                cr3 = _to_float(cmp_st.get("crash_rate"))
                if cr3 is not None:
                    b_rep["exit3s_pct"] = round(cr3 / 100.0, 1)
            if b_rep.get("completion_rate_pct") is None and "full_play_ratio" not in not_ready:
                fpr = _to_float(cmp_st.get("full_play_ratio"))
                if fpr is not None:
                    b_rep["completion_rate_pct"] = round(fpr / 100.0, 1)
            if b_rep.get("avg_sec") is None and "avg_play_time_int" not in not_ready:
                avb = _to_float(cmp_st.get("avg_play_time_int")) or _to_float(ov_st.get("play_avg_duration"))
                if avb is not None and avb > 0:
                    b_rep["avg_sec"] = round(avb, 1)
            if b_rep.get("net_fans") is None and (ptf or ov_st):
                b_rep["net_fans"] = _to_int(ptf.get("total_new_attention_cnt"), _to_int(ov_st.get("fan"), 0)) - _to_int(ov_st.get("unfollow"), 0)
            # Full Bili extra fields
            arch_meta = (b_arch.get(bid) or {}).get("Archive") or {}
            pa = bd.get("play_analyze") or {}
            gi = pa.get("guest_interact") or {}
            imp_idea = pa.get("improve_idea") or {}
            gr = bd.get("graph") or {}
            qi = gr.get("quit_info") or {}
            dur_s = _to_int(arch_meta.get("duration"), _to_int(qi.get("duration"), 0)) or None
            def _bp(val: Any) -> Optional[float]:
                fv = _to_float(val, allow_negative=True)
                return round(fv / 100.0, 2) if fv is not None else None
            peer_curve = []
            for p_it in (gr.get("peer_viewer_quit") or []):
                if not isinstance(p_it, dict):
                    continue
                sk = _to_int(p_it.get("duration_key"), 0)
                if dur_s and sk > dur_s + 3:
                    continue
                nv = _bp(p_it.get("num"))
                if nv is not None:
                    peer_curve.append({"sec": sk, "rate_pct": max(0.0, min(100.0, nv))})
            ov_dev = (bd.get("overview") or {}).get("play_proportion") or None
            ov_aud = (bd.get("overview") or {}).get("audience_proportion") or None
            b_rep["extra"] = {
                "duration_sec": dur_s,
                "tag": arch_meta.get("tag") or "",
                "recent_tags": imp_idea.get("recent_create_tags") or "",
                "guest_suggestion": gi.get("suggestion") or gi.get("tip") or "",
                "peer_curve": peer_curve,
                "quit_info": {
                    "avg_play_progress": _to_float(qi.get("avg_play_progress")),
                    "pass_peer_pct": _bp(qi.get("pass_peer")),
                    "full_play_pct": _bp(qi.get("full_play_ratio")),
                    "full_play_avg_pct": _bp(qi.get("full_play_ratio_avg")),
                    "full_play_med_pct": _bp(qi.get("full_play_ratio_medium")),
                } if qi else None,
                "compare_breakdown": [
                    {"label": "封标点击率", "all": _bp(cmp_st.get("tm_rate")), "med": _bp(cmp_st.get("tm_rate_med")), "fans": _bp(cmp_st.get("tm_fan_rate")), "fans_med": _bp(cmp_st.get("tm_fan_simi_rate_med")), "viewer": _bp(cmp_st.get("tm_viewer_rate")), "viewer_med": _bp(cmp_st.get("tm_viewer_simi_rate_med")), "pass_pct": _bp(cmp_st.get("tm_pass_rate")), "star": _to_int(cmp_st.get("tm_star")) if cmp_st.get("tm_star") is not None else None, "ready": "tm_rate" not in not_ready},
                    {"label": "3s 跳出率", "all": _bp(cmp_st.get("crash_rate")), "med": _bp(cmp_st.get("crash_rate_med")), "fans": _bp(cmp_st.get("crash_fan_rate")), "fans_med": _bp(cmp_st.get("crash_fan_simi_rate_med")), "viewer": _bp(cmp_st.get("crash_viewer_rate")), "viewer_med": _bp(cmp_st.get("crash_viewer_simi_rate_med")), "p50": _bp(cmp_st.get("crash_p50")), "pass_pct": _bp(gi.get("crash_pass_rate")), "star": _to_int(gi.get("crash_star")) if gi.get("crash_star") is not None else None, "ready": "crash_rate" not in not_ready, "lower_better": True},
                    {"label": "互动率", "all": _bp(cmp_st.get("interact_rate")), "med": _bp(cmp_st.get("interact_rate_med")), "fans": _bp(cmp_st.get("interact_fan_rate")), "fans_med": _bp(cmp_st.get("interact_fan_simi_rate_med")), "viewer": _bp(cmp_st.get("interact_viewer_rate")), "viewer_med": _bp(cmp_st.get("interact_viewer_simi_rate_med")), "p50": _bp(cmp_st.get("interact_p50")), "pass_pct": _bp(gi.get("interact_pass_rate")), "star": _to_int(gi.get("interact_star")) if gi.get("interact_star") is not None else None, "ready": "interact_rate" not in not_ready},
                    {"label": "播转粉率", "all": _bp(cmp_st.get("play_trans_fan_rate")), "med": _bp(cmp_st.get("play_trans_fan_rate_med")), "fans": None, "fans_med": None, "viewer": None, "viewer_med": None, "p50": _bp(cmp_st.get("play_trans_fan_p50")), "pass_pct": _bp(ptf.get("total_play_trans_fan_pass_per")), "star": _to_int(gi.get("play_trans_fan_star")) if gi.get("play_trans_fan_star") is not None else None, "ready": "play_trans_fan_rate" not in not_ready},
                    {"label": "完播率", "all": _bp(cmp_st.get("full_play_ratio")), "med": _bp(qi.get("full_play_ratio_medium")), "fans": None, "fans_med": None, "viewer": None, "viewer_med": None, "pass_pct": _bp(qi.get("pass_peer")), "star": _to_int(qi.get("pass_star")) if qi.get("pass_star") is not None else None, "ready": "full_play_ratio" not in not_ready},
                ],
                "danmu_info": gr.get("danmu_info") or None,
                "audience_proportion": ov_aud,
                "device_proportion": ov_dev,
            }

    # Backfill exact publish timestamp (publish_ts / publish_time) from raw platform lists
    tz8 = datetime.timezone(datetime.timedelta(hours=8))
    xhs_raw = plats.get("xiaohongshu") or {}
    xhs_notes = {str(n.get("id") or ""): n for n in (xhs_raw.get("notes_list") or []) if isinstance(n, dict)}
    dy_works = {str(w.get("item_id") or ""): w for w in (dy_raw.get("works_manage") or []) if isinstance(w, dict)}
    wx_posts = {str(p.get("objectId") or ""): p for p in (wx_raw.get("stat_post_list") or wx_raw.get("post_list_manage") or []) if isinstance(p, dict)}
    bili_arcs = {str(((a.get("Archive") or {}).get("bvid") or "")): (a.get("Archive") or {}) for a in (bili_raw.get("archives_list") or []) if isinstance(a, dict)}
    for v in videos:
        if v.get("publish_ts"):
            continue
        pids = v.get("platform_ids") or {}
        ts_sec = None
        xid = str(pids.get("xhs") or "").strip()
        if xid and xid in xhs_notes and xhs_notes[xid].get("post_time"):
            pt = float(xhs_notes[xid]["post_time"])
            ts_sec = pt / 1000.0 if pt > 1e12 else pt
        if ts_sec is None:
            did = str(pids.get("dy") or "").strip()
            if did and did in dy_works and dy_works[did].get("create_time"):
                ct = float(dy_works[did]["create_time"])
                ts_sec = ct / 1000.0 if ct > 1e12 else ct
        if ts_sec is None:
            wid = str(pids.get("wx") or "").strip()
            if wid and wid in wx_posts and wx_posts[wid].get("createTime"):
                wt = float(wx_posts[wid]["createTime"])
                ts_sec = wt / 1000.0 if wt > 1e12 else wt
        if ts_sec is None:
            bid = str(pids.get("bili") or "").strip()
            if bid and bid in bili_arcs and bili_arcs[bid].get("ptime"):
                bt = float(bili_arcs[bid]["ptime"])
                ts_sec = bt / 1000.0 if bt > 1e12 else bt
        if ts_sec is not None and ts_sec > 1e9:
            v["publish_ts"] = int(round(ts_sec))
            v["publish_time"] = datetime.datetime.fromtimestamp(ts_sec, tz=tz8).strftime("%m/%d %H:%M")


def _compute_fan_goal(xhs_fans: int, wx_fans: int, dy_fans: int, bili_fans: int) -> Dict[str, Any]:
    milestones = [1000, 5000, 10000, 50000, 100000]
    stage_names = ["蒲公英启航", "商单进阶", "万粉破圈", "头部达人", "十万大号"]
    stage_idx = len(milestones)
    target = milestones[-1]
    prev_target = 0
    for idx, t in enumerate(milestones):
        if xhs_fans < t:
            stage_idx = idx + 1
            target = t
            prev_target = milestones[idx - 1] if idx > 0 else 0
            break
    pct_of_target = min(100.0, round(xhs_fans / target * 100.0, 1)) if target > 0 else 100.0
    return {
        "total_fans": xhs_fans + wx_fans + dy_fans + bili_fans,
        "xhs_fans": xhs_fans,
        "wx_fans": wx_fans,
        "dy_fans": dy_fans,
        "bili_fans": bili_fans,
        "milestones": milestones,
        "xhs_stage": stage_idx,
        "xhs_total_stages": len(milestones),
        "xhs_stage_name": stage_names[stage_idx - 1],
        "xhs_prev_target": prev_target,
        "xhs_target": target,
        "xhs_pct": pct_of_target,
        "xhs_remaining": max(0, target - xhs_fans),
    }


def _weighted_pct(pairs: List[tuple]) -> Optional[float]:
    tot_w = sum(w for w, v in pairs if w > 0 and v is not None)
    if tot_w <= 0:
        return None
    return round(sum(w * v for w, v in pairs if w > 0 and v is not None) / tot_w, 1)


def _build_platform_stats(videos: List[Dict[str, Any]], acc: Dict[str, Any], fg: Dict[str, Any]) -> Dict[str, Any]:
    xa = acc.get("xhs") or {}
    wa = acc.get("wx") or {}
    da = acc.get("dy") or {}
    ba = acc.get("bili") or {}

    # Xiaohongshu
    x_vids = [v for v in videos if isinstance(v.get("xhs"), dict)]
    x_plays = sum(int(v["xhs"].get("views") or 0) for v in x_vids)
    x_sum_lf = sum(int(v["xhs"].get("likes") or 0) + int(v["xhs"].get("favs") or 0) for v in x_vids)
    x_lf = int(xa.get("faved_and_liked")) if xa.get("faved_and_liked") is not None else x_sum_lf
    x_exit2s = _weighted_pct([(int(v["xhs"].get("views") or 0), _to_float(v["xhs"].get("exit2s_pct"))) for v in x_vids])
    x_ctr_avg = _weighted_pct([(int(v["xhs"].get("imp") or 0), _to_float(v["xhs"].get("ctr_pct"))) for v in x_vids])
    x_fin5s = _weighted_pct([(int(v["xhs"].get("views") or 0), _to_float(v["xhs"].get("finish5s_pct"))) for v in x_vids])

    # Douyin
    d_vids = [v for v in videos if isinstance(v.get("dy"), dict)]
    d_plays = sum(int(v["dy"].get("plays") or 0) for v in d_vids)
    d_lf = sum(int(v["dy"].get("likes") or 0) + int(v["dy"].get("favs") or 0) for v in d_vids)
    d_exit2s = _weighted_pct([(int(v["dy"].get("plays") or 0), _to_float(v["dy"].get("exit2s_pct"))) for v in d_vids])
    d_fin5s = _weighted_pct([(int(v["dy"].get("plays") or 0), _to_float(v["dy"].get("finish5s_pct"))) for v in d_vids])
    d_rec_pairs = []
    for v in d_vids:
        pl = int(v["dy"].get("plays") or 0)
        rc = _to_float(v["dy"].get("rec_source_pct"))
        if rc is None:
            ps_list = ((v["dy"].get("play_source") or {}).get("play_source")) or []
            hot = next((x.get("value") for x in ps_list if isinstance(x, dict) and x.get("key") == "homepage_hot"), None)
            if isinstance(hot, (int, float)):
                rc = round(hot * 100, 1)
        d_rec_pairs.append((pl, rc))
    d_rec_pct = _weighted_pct(d_rec_pairs)
    d_rise = da.get("rise_fans_7d")
    if d_rise is None and d_vids:
        recent_dy = [int(v["dy"].get("net_fans") or 0) for v in d_vids if isinstance(v.get("age_hours"), (int, float)) and v["age_hours"] <= 168]
        d_rise = sum(recent_dy) if recent_dy else fg.get("dy_fans")

    # WeChat Channels
    w_vids = [v for v in videos if isinstance(v.get("wx"), dict)]
    w_plays = sum(int(v["wx"].get("plays") or 0) for v in w_vids)
    w_hearts = sum(int(v["wx"].get("recommend_heart") or 0) for v in w_vids)
    w_thumbs = sum(int(v["wx"].get("thumb_like") or 0) for v in w_vids)
    w_forwards = sum(int(v["wx"].get("forwards") or 0) for v in w_vids)
    w_lf = w_hearts + w_thumbs
    w_spread = round((w_forwards + w_hearts) / w_plays * 100, 2) if w_plays > 0 else None
    w_early_pairs = []
    for v in w_vids:
        det = v["wx"].get("detail") or {}
        esec = det.get("early_sec")
        eret = _to_float(det.get("early_retain_pct"))
        if isinstance(esec, (int, float)) and esec <= 5 and eret is not None:
            w_early_pairs.append((int(v["wx"].get("plays") or 0), round(100.0 - eret, 1)))
    w_early_exit = _weighted_pct(w_early_pairs)
    w_recent_follows = sum(int(v["wx"].get("follows") or 0) for v in w_vids if isinstance(v.get("age_hours"), (int, float)) and v["age_hours"] <= 168)
    w_api_rise = wa.get("rise_fans_7d")
    w_rise = max(int(w_api_rise), w_recent_follows) if w_api_rise is not None else w_recent_follows

    # Bilibili
    b_vids = [v for v in videos if isinstance(v.get("bili"), dict)]
    b_plays = sum(int(v["bili"].get("plays") or 0) for v in b_vids) if b_vids else None
    b_lf = sum(int(v["bili"].get("likes") or 0) + int(v["bili"].get("favs") or 0) for v in b_vids) if b_vids else None
    b_coins = sum(int(v["bili"].get("coins") or 0) for v in b_vids) if b_vids else None
    b_exit3s = _weighted_pct([(int(v["bili"].get("plays") or 0), _to_float(v["bili"].get("exit3s_pct"))) for v in b_vids])
    b_comp = _weighted_pct([(int(v["bili"].get("plays") or 0), _to_float(v["bili"].get("completion_rate_pct"))) for v in b_vids])
    b_ctr = _weighted_pct([(int(v["bili"].get("plays") or 0), _to_float(v["bili"].get("ctr_pct"))) for v in b_vids])

    return {
        "xhs": {
            "fans": fg["xhs_fans"],
            "rise_7d": xa.get("rise_fans_7d"),
            "total_plays": x_plays,
            "total_likes_favs": x_lf,
            "exit2s_pct": x_exit2s,
            "works_count": len(x_vids),
            "avg_ctr_pct": x_ctr_avg,
            "finish5s_pct": x_fin5s,
            "stale": bool(xa.get("stale")),
            "stale_from": xa.get("stale_from") or "",
            "status": xa.get("status") or "ok",
        },
        "dy": {
            "fans": fg["dy_fans"],
            "rise_7d": d_rise,
            "total_plays": d_plays,
            "total_likes_favs": d_lf,
            "exit2s_pct": d_exit2s,
            "works_count": len(d_vids),
            "rec_pct": d_rec_pct,
            "finish5s_pct": d_fin5s,
            "stale": bool(da.get("stale")),
            "stale_from": da.get("stale_from") or "",
            "status": da.get("status") or "ok",
        },
        "wx": {
            "fans": fg["wx_fans"],
            "rise_7d": w_rise,
            "total_plays": w_plays,
            "total_likes_favs": w_lf,
            "forwards": w_forwards,
            "exit2s_pct": None,
            "early_exit_pct": w_early_exit,
            "early_exit_label": "3-5s退",
            "works_count": len(w_vids),
            "social_spread_pct": w_spread,
            "stale": bool(wa.get("stale")),
            "stale_from": wa.get("stale_from") or "",
            "status": wa.get("status") or "ok",
        },
        "bili": {
            "fans": fg["bili_fans"],
            "raw_fans": ba.get("raw_fans") if ba else None,
            "fans_offset": ba.get("fans_offset") if ba else None,
            "rise_7d": ba.get("rise_fans_7d") if ba else None,
            "total_plays": b_plays,
            "total_likes_favs": b_lf,
            "coins": b_coins,
            "exit2s_pct": None,
            "exit3s_pct": b_exit3s,
            "early_exit_pct": b_exit3s,
            "early_exit_label": "3s跳出",
            "avg_ctr_pct": b_ctr,
            "completion_rate_pct": b_comp,
            "works_count": len(b_vids),
            "stale": bool(ba.get("stale")),
            "stale_from": ba.get("stale_from") or "",
            "status": ba.get("status") or "ok",
        },
    }


def _strip_md(text: str) -> str:
    s = re.sub(r"`([^`]+)`", r"\1", text or "")
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    return s.strip()


def _parse_directives(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {"updated_at": None, "items": []}
    raw = path.read_text(encoding="utf-8")
    updated = None
    m_hdr = re.search(r"自动生成\s*·\s*([0-9\-:\s]+)\)", raw)
    if m_hdr:
        updated = m_hdr.group(1).strip()
    items: List[Dict[str, Any]] = []
    for line in raw.splitlines():
        m = re.match(r"^\s*(\d+)\.\s+\*\*(.+?)\*\*[：:]\s*(.+)$", line)
        if not m:
            continue
        idx = int(m.group(1))
        title = m.group(2).strip()
        body = m.group(3).strip()
        level = "info"
        if "🔴" in body or "红灯" in body or "禁排" in body:
            level = "red"
        elif "🟡" in body or "预警" in body or "短板" in body or "手术靶点" in title:
            level = "orange"
        elif "🟢" in body or "标杆" in title:
            level = "green"
        # Split observation vs action on directive arrow (skip 1s→2s / 0→3s spans)
        parts = re.split(r"(?<![\ds])\s*→\s*", body, maxsplit=1)
        clean_sum = re.sub(r"^[🔴🟡🟢]\s*", "", _strip_md(parts[0])).strip()
        items.append({
            "index": idx,
            "title": title,
            "level": level,
            "summary": clean_sum,
            "action": _strip_md(parts[1]) if len(parts) > 1 else "",
            "raw": _strip_md(body),
        })
    return {"updated_at": updated, "items": items}


def _parse_ledger(path: Path) -> Dict[str, Any]:
    """Parse template win-rate table and per-video manual review column from 实验批台账.md."""
    templates: List[Dict[str, str]] = []
    reviews: Dict[str, Dict[str, str]] = {}
    if not path.is_file():
        return {"templates": templates, "reviews": reviews}
    lines = path.read_text(encoding="utf-8").splitlines()
    section = ""
    for line in lines:
        if line.startswith("## 一、"):
            section = "templates"
            continue
        if line.startswith("## 二、"):
            section = "videos"
            continue
        if line.startswith("## "):
            section = ""
            continue
        if not line.strip().startswith("|") or re.match(r"^\|[\s:\-|]+\|$", line.strip()):
            continue
        cols = [c.strip() for c in line.strip().strip("|").split("|")]
        if section == "templates" and len(cols) >= 7:
            code = _strip_md(cols[0])
            if re.match(r"^[TM]\d+$", code):
                templates.append({
                    "code": code,
                    "name": _strip_md(cols[1]),
                    "count": _strip_md(cols[2]),
                    "passed": _strip_md(cols[3]),
                    "avg": _strip_md(cols[4]),
                    "inquiries": _strip_md(cols[5]),
                    "status": _strip_md(cols[6]),
                })
        elif section == "videos" and len(cols) >= 9:
            vid = _strip_md(cols[0])
            if vid.startswith("视频") or vid.startswith("图文"):
                reviews[vid] = {
                    "date": _strip_md(cols[1]),
                    "eval_result": _strip_md(cols[5]),
                    "boss_prediction": _strip_md(cols[6]),
                    "review_note": _strip_md(cols[8]),
                }
    return {"templates": templates, "reviews": reviews}


def _latest_analysis(snap_dir: Path) -> Optional[Dict[str, Any]]:
    files = metrics_store.list_analysis_files(snap_dir)
    if not files:
        return None
    try:
        data = metrics_store.load_json_auto(files[0])
        data = metrics_store.hydrate_analysis(snap_dir.parent, data)
        data["_snapshot_file"] = files[0].name
        data["_history_dates"] = [f.name.replace(".analysis.json", "") for f in files[:14]]
        return data
    except Exception:
        return None


def load_history_series(project_dir_or_root: Path, days: int = 30) -> List[Dict[str, Any]]:
    mdir = metrics_dir(project_dir_or_root)
    return metrics_store.query_history(mdir, limit_days=days)


def _fans_net_start(mdir: Path) -> Optional[str]:
    try:
        return json.loads((mdir / "video_registry.json").read_text(encoding="utf-8")).get("fans_net_start_date")
    except Exception:
        return None


def load_fans_net(project_dir_or_root: Path, days: int = 30) -> List[Dict[str, Any]]:
    mdir = metrics_dir(project_dir_or_root)
    return metrics_store.query_fans_net(mdir, limit_days=days, start_date=_fans_net_start(mdir))


def load_fan_growth(project_dir_or_root: Path, dash: Dict[str, Any]) -> Dict[str, Any]:
    mdir = metrics_dir(project_dir_or_root)
    fg = (dash or {}).get("fan_goal") or {}
    today = str((dash or {}).get("date") or "")
    if not today:
        return {"today": 0, "d7": 0, "d30": 0, "by_platform": {}}
    current = {"xhs": fg.get("xhs_fans"), "wx": fg.get("wx_fans"), "dy": fg.get("dy_fans"), "bili": fg.get("bili_fans")}
    return metrics_store.compute_fan_growth(mdir, current, today, _fans_net_start(mdir))


def load_video_timeseries(project_dir_or_root: Path, video_id: str) -> List[Dict[str, Any]]:
    mdir = metrics_dir(project_dir_or_root)
    return metrics_store.query_video_timeseries(mdir, video_id)


def load_overview_series(project_dir_or_root: Path, dash: Dict[str, Any], days: int = 30) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
    mdir = metrics_dir(project_dir_or_root)
    start_d = _fans_net_start(mdir)
    fg = (dash or {}).get("fan_goal") or {}
    today = str((dash or {}).get("date") or "")
    current = {"xhs": fg.get("xhs_fans"), "wx": fg.get("wx_fans"), "dy": fg.get("dy_fans"), "bili": fg.get("bili_fans")}
    if hasattr(metrics_store, "query_overview_bundle"):
        history, fans_net, growth = metrics_store.query_overview_bundle(mdir, current, today, limit_days=days, start_date=start_d)
    else:
        history = load_history_series(project_dir_or_root, days=days)
        fans_net = load_fans_net(project_dir_or_root, days=days)
        growth = load_fan_growth(project_dir_or_root, dash)
    # Merge GZH 30-day daily net fans from social_platforms.json into fans_net so the 30d net fan chart displays 公众号 instead of B站
    sp = (dash or {}).get("social_platforms") or {}
    gzh_series = ((sp.get("gzh") or {}).get("fans_series_30d") or [])
    if gzh_series:
        gzh_by_date = {str(x.get("date") or ""): int(x.get("net") or 0) for x in gzh_series if x.get("date")}
        by_dt = {r["date"]: r for r in fans_net if r.get("date")}
        for dt, net_v in gzh_by_date.items():
            if start_d and dt < start_d:
                continue
            if dt in by_dt:
                by_dt[dt]["gzh"] = net_v
                by_dt[dt]["total"] = sum(int(by_dt[dt].get(p) or 0) for p in ("xhs", "dy", "wx", "gzh"))
    return history, fans_net, growth


def _estimate_pending_age_hours(reg: Dict[str, Any], now_cst: datetime.datetime) -> Optional[float]:
    pub_date = str(reg.get("publish_date") or "").strip()
    archived_at = str(reg.get("archived_at") or "").strip()
    if archived_at:
        try:
            arch_dt = datetime.datetime.fromisoformat(archived_at)
            if arch_dt.tzinfo is None:
                arch_dt = arch_dt.replace(tzinfo=_TZ_CST)
            else:
                arch_dt = arch_dt.astimezone(_TZ_CST)
            if not pub_date or arch_dt.strftime("%Y-%m-%d") == pub_date:
                return max(0.0, round((now_cst - arch_dt).total_seconds() / 3600.0, 1))
        except Exception:
            pass
    if pub_date:
        try:
            pub_d = datetime.date.fromisoformat(pub_date)
            return float(max(0, (now_cst.date() - pub_d).days * 24))
        except Exception:
            pass
    return None


def _pending_video_from_registry(
    reg: Dict[str, Any],
    rev: Dict[str, str],
    now_cst: datetime.datetime,
    window_days: int,
) -> Dict[str, Any]:
    pids = reg.get("platform_ids") or {}
    return {
        "id": reg.get("id"),
        "publish_date": reg.get("publish_date"),
        "title": reg.get("title"),
        "template": reg.get("template") or "待标注",
        "benchmark": reg.get("benchmark") or "待标注",
        "topic_category": reg.get("topic_category") or "待标注",
        "age_hours": _estimate_pending_age_hours(reg, now_cst),
        "stat_window_days": window_days,
        "stat_frozen": False,
        "window_closed": False,
        "pending_collect": True,
        "archived_at": reg.get("archived_at") or "",
        "risk_flags": [],
        "xhs": None,
        "wx": None,
        "dy": None,
        "bili": None,
        "quadrant": "待采集",
        "action_hint": "已发布，待下次工作台采集同步四端数据",
        "format": reg.get("format") or "",
        "eval_result": reg.get("eval_result") or rev.get("eval_result") or "",
        "boss_prediction": reg.get("boss_prediction") or rev.get("boss_prediction") or "",
        "notes": reg.get("notes") or "",
        "review_note": rev.get("review_note") or "",
        "platform_ids": pids,
        "published_platforms": reg.get("published_platforms") or [k for k, val in pids.items() if val],
    }


def upsert_ledger_row(
    ledger_path: Path,
    vid: str,
    mm_dd_dash: str,
    tpl: str,
    plat_cn: str,
    title: str,
    dest_name: str,
    today_cst: str,
    real_data_text: str = "待下次采集回填",
) -> None:
    """Update existing row or append a new row for `vid` inside Section 2 of 实验批台账.md."""
    if not ledger_path.is_file():
        return
    raw_text = ledger_path.read_text(encoding="utf-8")
    raw_text = re.sub(r"(?m)^updated:\s*\d{4}-\d{2}-\d{2}$", f"updated: {today_cst}", raw_text, count=1)
    lines = raw_text.splitlines()
    out_lines: List[str] = []
    in_sec2 = False
    last_tbl_idx: Optional[int] = None
    found = False
    safe_title = str(title or "").replace("|", "｜").strip()
    desc_cell = f"{safe_title}（`已发布/{dest_name}/`）" if dest_name else safe_title

    for line in lines:
        if line.startswith("## 二、"):
            in_sec2 = True
        elif line.startswith("## ") and in_sec2:
            in_sec2 = False

        m = re.match(r"^\|\s*\*\*(视频\d+)\*\*\s*\|", line)
        if m and m.group(1) == vid:
            found = True
            cols = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cols) >= 9 and cols[1] in ("待填", "待发", "—", ""):
                cols[1] = mm_dd_dash
                cols[2] = tpl
                cols[3] = f"视频（{plat_cn}）"
                cols[4] = desc_cell
                cols[7] = real_data_text
                line = "| " + " | ".join(cols) + " |"
        out_lines.append(line)
        if in_sec2 and line.strip().startswith("|"):
            last_tbl_idx = len(out_lines) - 1

    if not found and last_tbl_idx is not None:
        new_row = f"| **{vid}** | {mm_dd_dash} | {tpl} | 视频（{plat_cn}） | {desc_cell} | — | — | {real_data_text} | — |"
        out_lines.insert(last_tbl_idx + 1, new_row)

    ltmp = ledger_path.with_suffix(".md.tmp")
    ltmp.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    ltmp.replace(ledger_path)


def sync_registry_db(mdir: Path, registry: Dict[str, Any]) -> None:
    """Keep SQLite `videos` metadata synced right after registry edits without re-collecting."""
    try:
        dbp = metrics_store.db_path_for(mdir)
        if not dbp.is_file() or dbp.stat().st_size == 0:
            metrics_store.rebuild_db(mdir)
            return
        with metrics_store.storage_lock(mdir):
            conn = metrics_store.open_db(dbp)
            try:
                with conn:
                    metrics_store._sync_registry_videos(conn, registry)
                conn.commit()
            finally:
                conn.close()
    except Exception:
        pass


def _stat_sig(p: Optional[Path]):
    if not p:
        return (0, 0)
    try:
        st = p.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return (0, 0)


def load_dashboard(data_root: Path) -> Dict[str, Any]:
    mdir = metrics_dir(data_root)
    snap_dir = mdir / "snapshots"
    reg_path = mdir / "video_registry.json"
    ledger_path = mdir / "实验批台账.md"
    directive_path = mdir / "当前生产指令.md"
    script_path = collector_script(data_root, "update_metrics.sh")
    pub_dir = project_dir(data_root) / "已发布"

    latest_ana_files = sorted(snap_dir.glob("*.analysis.json"), reverse=True)[:1] if snap_dir.is_dir() else []
    latest_ana_path = latest_ana_files[0] if latest_ana_files else None
    raw_match_path = metrics_store.find_raw_snapshot_for_date(snap_dir, latest_ana_path.name[:10]) if latest_ana_path else None
    cache_sig = (
        _stat_sig(latest_ana_path),
        _stat_sig(raw_match_path),
        _stat_sig(reg_path),
        _stat_sig(ledger_path),
        _stat_sig(directive_path),
        _stat_sig(pub_dir),
        _stat_sig(script_path),
        datetime.datetime.now(_TZ_CST).strftime("%Y-%m-%d %H"),
    )
    cache_key = str(mdir)
    with _DASH_CACHE_LOCK:
        cached = _DASH_CACHE.get(cache_key)
        if cached and cached[0] == cache_sig:
            return cached[1]

    analysis = _latest_analysis(snap_dir)
    registry = {"videos": []}
    if reg_path.is_file():
        try:
            registry = json.loads(reg_path.read_text(encoding="utf-8"))
        except Exception:
            registry = {"videos": []}
    reg_list = [v for v in (registry.get("videos") or []) if isinstance(v, dict) and v.get("id")]
    reg_map = {v.get("id"): v for v in reg_list}
    directives = _parse_directives(directive_path)
    ledger = _parse_ledger(ledger_path)
    now_cst = datetime.datetime.now(_TZ_CST)
    window_days = int(registry.get("active_window_days") or (analysis or {}).get("active_window_days") or 7)

    videos: List[Dict[str, Any]] = []
    seen_ids = set()
    if analysis:
        for v in analysis.get("videos") or []:
            vid = v.get("id")
            if not vid:
                continue
            seen_ids.add(vid)
            reg = reg_map.get(vid, {})
            rev = ledger["reviews"].get(vid, {})
            merged = dict(v)
            for _rk in ("template", "benchmark", "topic_category"):
                _rv = reg.get(_rk)
                if _rv and _rv != "待标注":
                    merged[_rk] = _rv
                elif not merged.get(_rk):
                    merged[_rk] = _rv or "待标注"
            merged["format"] = reg.get("format") or ""
            merged["eval_result"] = reg.get("eval_result") or rev.get("eval_result") or ""
            merged["boss_prediction"] = reg.get("boss_prediction") or rev.get("boss_prediction") or ""
            merged["notes"] = reg.get("notes") or ""
            merged["review_note"] = rev.get("review_note") or ""
            pids = reg.get("platform_ids") or {}
            merged["platform_ids"] = pids
            merged["published_platforms"] = reg.get("published_platforms") or [k for k, val in pids.items() if val]
            merged["archived_at"] = reg.get("archived_at") or ""
            merged["pending_collect"] = not any(isinstance(merged.get(p), dict) for p in ("xhs", "wx", "dy", "bili"))
            videos.append(merged)

    # 无论当日快照是否已先跑过，video_registry.json 中新登记的已发布作品都立即进入大屏与作品数据
    for reg in reg_list:
        vid = reg.get("id")
        if not vid or vid in seen_ids:
            continue
        seen_ids.add(vid)
        rev = ledger["reviews"].get(vid, {})
        videos.append(_pending_video_from_registry(reg, rev, now_cst, window_days))

    # 兜底：若本地 已发布/ 目录存在尚未登记进 registry 的视频期夹，同样立即联动展示
    if pub_dir.is_dir():
        today_d = now_cst.date()
        for entry in pub_dir.iterdir():
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            m_ep = re.match(r"^视频(\d+)-(\d{2})\.(\d{2})-(.+)$", entry.name)
            if not m_ep:
                continue
            vid = f"视频{int(m_ep.group(1))}"
            if vid in seen_ids:
                continue
            seen_ids.add(vid)
            mm, dd = int(m_ep.group(2)), int(m_ep.group(3))
            pub_date = ""
            for yr in (today_d.year, today_d.year - 1, today_d.year + 1):
                try:
                    cand = datetime.date(yr, mm, dd)
                    if (cand - today_d).days <= 180 and (today_d - cand).days <= 365:
                        pub_date = cand.isoformat()
                        break
                except ValueError:
                    continue
            if not pub_date:
                pub_date = f"{today_d.year}-{m_ep.group(2)}-{m_ep.group(3)}"
            rev = ledger["reviews"].get(vid, {})
            videos.append(_pending_video_from_registry(
                {
                    "id": vid,
                    "publish_date": pub_date,
                    "title": m_ep.group(4),
                    "published_platforms": [],
                    "platform_ids": {},
                },
                rev,
                now_cst,
                window_days,
            ))

    # Show newest video first for daily decision making while preserving index order
    def _vid_num(v: Dict[str, Any]) -> int:
        m = re.search(r"(\d+)$", str(v.get("id") or ""))
        return int(m.group(1)) if m else 0

    videos.sort(key=_vid_num, reverse=True)
    if analysis:
        _enrich_from_raw_snapshot(analysis, snap_dir, videos)

    benchmarks = _compute_benchmarks(videos)
    bm_all = benchmarks.get("all") or {}
    for v in videos:
        v["diagnosis"] = _build_video_diagnosis(v, bm_all)

    acc_sum = dict((analysis or {}).get("account_summary") or {})
    social_data: Dict[str, Any] = {}
    social_path = mdir / "social_platforms.json"
    if social_path.is_file():
        try:
            social_data = json.loads(social_path.read_text(encoding="utf-8")) or {}
        except Exception:
            social_data = {}
    gzh_info = social_data.get("gzh") if isinstance(social_data.get("gzh"), dict) else {}
    x_info = social_data.get("x") if isinstance(social_data.get("x"), dict) else {}
    gzh_fans = int(gzh_info.get("fans") or 0)
    x_fans = int(x_info.get("fans") or 0)
    if gzh_info:
        gzh_fp = gzh_info.get("fans_portrait") if isinstance(gzh_info.get("fans_portrait"), dict) else None
        if gzh_fp and gzh_fp.get("gender") and not gzh_fp.get("gender_summary"):
            gzh_fp = {**gzh_fp, "gender_summary": _extract_gender_summary(gzh_fp.get("gender"))}
        acc_sum["gzh"] = {
            "status": gzh_info.get("status") or "ok",
            "fans": gzh_fans,
            "delta_30d": gzh_info.get("delta_30d") or 0,
            "delta_7d": gzh_info.get("delta_7d") or 0,
            "total_posts": gzh_info.get("total_posts") or len(gzh_info.get("items") or []),
            "account_name": gzh_info.get("account_name") or "",
            "fans_portrait": gzh_fp,
            "fans_source": gzh_info.get("fans_source") or [],
            "fans_source_note": gzh_info.get("fans_source_note") or "",
        }
    if x_info:
        acc_sum["x"] = {
            "status": x_info.get("status") or "ok",
            "fans": x_fans,
            "total_posts": x_info.get("total_posts") or len(x_info.get("items") or []),
            "account_name": x_info.get("account_name") or "",
        }

    xhs_fans = int(acc_sum.get("xhs", {}).get("fans") or 0)
    wx_fans = int(acc_sum.get("wx", {}).get("fans") or 0)
    dy_fans = int(acc_sum.get("dy", {}).get("fans") or 0)
    bili_fans = int(acc_sum.get("bili", {}).get("fans") or 0)
    fan_goal = _compute_fan_goal(xhs_fans, wx_fans, dy_fans, bili_fans)
    fan_goal["gzh_fans"] = gzh_fans
    fan_goal["x_fans"] = x_fans
    fan_goal["total_fans"] = xhs_fans + wx_fans + dy_fans + gzh_fans + x_fans
    platform_stats = _build_platform_stats(videos, acc_sum, fan_goal)
    platform_stats["gzh"] = {
        "fans": gzh_fans,
        "delta_30d": int(gzh_info.get("delta_30d") or 0),
        "delta_7d": int(gzh_info.get("delta_7d") or 0),
        "posts": int(gzh_info.get("total_posts") or len(gzh_info.get("items") or [])),
        "status": gzh_info.get("status") or "ok",
    }
    platform_stats["x"] = {
        "fans": x_fans,
        "posts": int(x_info.get("total_posts") or len(x_info.get("items") or [])),
        "status": x_info.get("status") or "ok",
    }
    platform_health = {
        pk: {
            "status": (acc_sum.get(pk) or {}).get("status") or "ok",
            "error": (acc_sum.get(pk) or {}).get("error") or "",
            "stale": bool((acc_sum.get(pk) or {}).get("stale")),
            "stale_from": (acc_sum.get(pk) or {}).get("stale_from") or "",
        }
        for pk in ("xhs", "wx", "dy", "bili", "gzh", "x")
    }

    result = {
        "available": bool(analysis or videos),
        "script_ready": script_path.is_file(),
        "date": analysis.get("date") if analysis else None,
        "collected_at": analysis.get("collected_at") if analysis else None,
        "mode": analysis.get("mode") if analysis else None,
        "snapshot_file": analysis.get("_snapshot_file") if analysis else None,
        "history_dates": analysis.get("_history_dates", []) if analysis else [],
        "account_summary": acc_sum,
        "platform_health": platform_health,
        "fan_goal": fan_goal,
        "platform_stats": platform_stats,
        "social_platforms": social_data,
        "alerts": analysis.get("alerts", []) if analysis else [],
        "directives": directives,
        "benchmarks": benchmarks,
        "videos": videos,
        "templates": ledger["templates"],
        "batch_goal": {"done": len(videos), "target": 10},
    }
    with _DASH_CACHE_LOCK:
        _DASH_CACHE[cache_key] = (cache_sig, result)
    return result


def save_prediction(data_root: Path, video_id: str, prediction: str) -> Dict[str, Any]:
    """Update boss_prediction in video_registry.json and corresponding row in 实验批台账.md."""
    vid = (video_id or "").strip()
    text = " ".join((prediction or "").split()).strip()
    if not vid:
        raise ValueError("缺少作品编号")
    if not text or len(text) > 300:
        raise ValueError("预测需为 1—300 字的一句话")
    mdir = metrics_dir(data_root)
    reg_path = mdir / "video_registry.json"
    if not reg_path.is_file():
        raise ValueError("未找到 video_registry.json")
    with registry_lock(mdir):
        reg = json.loads(reg_path.read_text(encoding="utf-8"))
        target = next((v for v in reg.get("videos", []) if v.get("id") == vid), None)
        if not target:
            raise ValueError(f"作品 {vid} 不在台账注册表中")
        target["boss_prediction"] = text
        save_registry_atomic(reg_path, reg)
        sync_registry_db(mdir, reg)

    ledger_path = mdir / "实验批台账.md"
    if ledger_path.is_file():
        with registry_lock(mdir):
            lines = ledger_path.read_text(encoding="utf-8").splitlines()
            out = []
            safe_cell = text.replace("|", "｜")
            in_sec2 = False
            for line in lines:
                if line.startswith("## 二、"):
                    in_sec2 = True
                elif line.startswith("## "):
                    in_sec2 = False
                if in_sec2:
                    m = re.match(r"^\|\s*\*\*((?:视频|图文)\d+)\*\*\s*\|", line)
                    if m and m.group(1) == vid:
                        cols = [c.strip() for c in line.strip().strip("|").split("|")]
                        if len(cols) >= 9:
                            cols[6] = safe_cell
                            line = "| " + " | ".join(cols) + " |"
                out.append(line)
            fd, tmp_name = tempfile.mkstemp(prefix=".ledger.", suffix=".tmp", dir=str(ledger_path.parent))
            ltmp = Path(tmp_name)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as lfh:
                    lfh.write("\n".join(out) + "\n")
                ltmp.replace(ledger_path)
            except Exception:
                ltmp.unlink(missing_ok=True)
                raise

    return {"id": vid, "boss_prediction": text}


_VALID_ONLY_KEYS = {"xhs", "xiaohongshu", "wx", "wechat_channels", "dy", "douyin", "bili", "bilibili"}


def normalize_only_platforms(raw: Any) -> List[str]:
    if not raw:
        return []
    items = raw.split(",") if isinstance(raw, str) else list(raw) if isinstance(raw, (list, tuple)) else []
    alias = {"xhs": "xiaohongshu", "wx": "wechat_channels", "dy": "douyin", "bili": "bilibili"}
    out: List[str] = []
    for it in items:
        k = str(it or "").strip().lower()
        if not k:
            continue
        if k not in _VALID_ONLY_KEYS:
            raise ValueError(f"不支持的平台参数：{k}")
        canon = alias.get(k, k)
        if canon not in out:
            out.append(canon)
    return out


def run_refresh(
    data_root: Path,
    mode: str = "auto",
    skip_collect: bool = False,
    progress_cb=None,
    trigger: str = "manual",
    only: Any = None,
    no_calibrate: bool = False,
) -> Dict[str, Any]:
    """Execute collectors/update_metrics.sh with explicit workspace/data paths and stream progress."""
    import signal

    proj = project_dir(data_root)
    mdir = metrics_dir(data_root)
    script_path = collector_script(data_root, "update_metrics.sh")
    if not script_path.is_file():
        raise ValueError("未找到数据采集脚本 update_metrics.sh")
    cmd = [
        "/bin/bash",
        str(script_path),
        "--data-dir", str(mdir),
        "--project-dir", str(proj),
        "--workbench-data-dir", str(Path(data_root).resolve()),
        "--prediction-script", str(paths.APP_DIR / "prediction.py"),
        "--trigger", "schedule" if trigger == "schedule" else "manual",
    ]
    # Git sync is opt-in (off by default for open-source users)
    git_sync_flag = os.environ.get("WORKBENCH_GIT_SYNC", "").strip().lower() in ("1", "true", "yes")
    if not git_sync_flag:
        cfg_file = Path(data_root).resolve() / "config.json"
        if cfg_file.is_file():
            try:
                cfg_obj = json.loads(cfg_file.read_text(encoding="utf-8"))
                git_sync_flag = bool(cfg_obj.get("git_sync_enabled"))
            except Exception:
                git_sync_flag = False
    if git_sync_flag:
        cmd.append("--git-sync")
    else:
        cmd.append("--no-git")
    if mode in ("full", "morning"):
        cmd.extend(["--mode", mode])
    if skip_collect:
        cmd.append("--skip-collect")
    only_list = normalize_only_platforms(only)
    if only_list:
        cmd.extend(["--only", ",".join(only_list)])
    if no_calibrate:
        cmd.append("--no-calibrate")

    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    extra_bins = [str(Path.home() / ".local" / "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
    cur_path = env.get("PATH", "")
    parts = [x for x in extra_bins + cur_path.split(":") if x]
    env["PATH"] = ":".join(dict.fromkeys(parts))

    if progress_cb:
        if skip_collect:
            progress_cb("正在重算 5 层诊断快照…")
        elif only_list:
            progress_cb(f"正在定向补采（{', '.join(only_list)}）…")
        else:
            progress_cb("正在启动 ego lite 旁听采集四端数据…")

    proc = subprocess.Popen(
        cmd,
        cwd=str(project_dir(data_root)),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        start_new_session=True,
    )
    output_lines: List[str] = []
    timed_out = threading.Event()

    def _kill_group() -> None:
        timed_out.set()
        try:
            pgid = os.getpgid(proc.pid)
            os.killpg(pgid, signal.SIGTERM)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass

    timer = threading.Timer(900, _kill_group)
    timer.daemon = True
    timer.start()
    assert proc.stdout is not None
    try:
        for raw_line in proc.stdout:
            line = raw_line.rstrip()
            if line:
                output_lines.append(line)
                if progress_cb:
                    if "[1/2]" in line:
                        progress_cb(line.replace(">>>", "").strip()[:80])
                    elif "[2/2]" in line:
                        progress_cb(line.replace(">>>", "").strip()[:80])
        code = proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        _kill_group()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                proc.kill()
    finally:
        timer.cancel()
    if timed_out.is_set():
        raise ValueError("四端数据刷新超时（>900秒），已清理采集进程组，请检查 ego lite 登录状态")

    if code != 0:
        if code == 75:
            raise ValueError("后台已有采集任务运行中（锁占用），请稍后再试")
        tail = " | ".join(output_lines[-4:]) if output_lines else f"退出码 {code}"
        raise ValueError(f"数据刷新失败：{tail[:240]}")

    dash = load_dashboard(data_root)
    return {
        "status": "success",
        "collected_at": dash.get("collected_at"),
        "mode": dash.get("mode"),
        "videos": len(dash.get("videos") or []),
        "alerts": len(dash.get("alerts") or []),
        "summary": "\n".join(output_lines[-16:]),
    }


_TZ_CST = datetime.timezone(datetime.timedelta(hours=8))
_STATE_LOCK = threading.Lock()

BRIEF_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "highlights": {"type": "array", "items": {"type": "string"}},
        "action": {"type": "string"},
        "level": {"type": "string", "enum": ["green", "blue", "orange", "red"]},
    },
    "required": ["title", "summary", "highlights", "action", "level"],
}


def _wb_data_dir(data_root: Path) -> Path:
    p = Path(data_root).resolve()
    if (p / "data").is_dir() and (p / "data" / "config.json").is_file():
        return p / "data"
    return p


def _schedule_state_path(data_root: Path) -> Path:
    return _wb_data_dir(data_root) / ".ai" / "metrics_schedule_state.json"


def _briefings_path(data_root: Path) -> Path:
    return _wb_data_dir(data_root) / ".ai" / "metrics_briefings.json"


def normalize_schedule_times(raw: Any) -> List[str]:
    if not isinstance(raw, (list, tuple)):
        return ["10:10", "22:10"]
    out: List[str] = []
    for item in raw:
        m = re.fullmatch(r"\s*([01]?\d|2[0-3]):([0-5]\d)\s*", str(item or ""))
        if m:
            t = f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"
            if t not in out:
                out.append(t)
    return sorted(out) or ["10:10", "22:10"]


def load_schedule_state(data_root: Path) -> Dict[str, Any]:
    path = _schedule_state_path(data_root)
    with _STATE_LOCK:
        doc = read_json(path, default={})
        if not isinstance(doc, dict):
            doc = {}
        doc.setdefault("triggered_slots", [])
        return doc


def save_schedule_state(data_root: Path, patch: Dict[str, Any]) -> Dict[str, Any]:
    path = _schedule_state_path(data_root)
    with _STATE_LOCK:
        doc = read_json(path, default={})
        if not isinstance(doc, dict):
            doc = {}
        doc.update(patch)
        slots = [str(x) for x in (doc.get("triggered_slots") or []) if x]
        doc["triggered_slots"] = slots[-24:]
        atomic_json(path, doc)
        return doc


def claim_schedule_slot(
    data_root: Path,
    slot_key: str,
    now_dt: Optional[datetime.datetime] = None,
    max_attempts: int = 3,
    retry_backoff_sec: int = 600,
) -> bool:
    """Atomically claim a schedule slot, allowing bounded retries after failures."""
    cur = now_dt or datetime.datetime.now(_TZ_CST)
    if cur.tzinfo is None:
        cur = cur.replace(tzinfo=_TZ_CST)
    path = _schedule_state_path(data_root)
    with _STATE_LOCK:
        doc = read_json(path, default={})
        if not isinstance(doc, dict):
            doc = {}
        slots = [str(x) for x in (doc.get("triggered_slots") or []) if x]
        attempts = doc.get("slot_attempts")
        if not isinstance(attempts, dict):
            attempts = {}
        entry = attempts.get(slot_key)
        # Legacy triggered slot without attempt tracking: treat as already handled
        if slot_key in slots and not isinstance(entry, dict):
            return False
        if isinstance(entry, dict):
            st = str(entry.get("status") or "")
            cnt = _to_int(entry.get("count"), 0)
            if st == "success" or cnt >= max_attempts:
                return False
            last_iso = str(entry.get("last_attempt_at") or "")
            if last_iso:
                try:
                    last_dt = datetime.datetime.fromisoformat(last_iso)
                    if last_dt.tzinfo is None:
                        last_dt = last_dt.replace(tzinfo=_TZ_CST)
                    elapsed = (cur - last_dt).total_seconds()
                    if st == "running" and elapsed < 1080:
                        return False
                    if st == "failed" and elapsed < retry_backoff_sec:
                        return False
                except Exception:
                    pass
            cnt += 1
        else:
            cnt = 1
        attempts[slot_key] = {
            "count": cnt,
            "status": "running",
            "last_attempt_at": cur.isoformat(),
            "error": "",
        }
        # Keep only newest 24 attempt records
        if len(attempts) > 24:
            for old_k in sorted(attempts.keys())[:-24]:
                attempts.pop(old_k, None)
        if slot_key not in slots:
            slots.append(slot_key)
        doc["slot_attempts"] = attempts
        doc["triggered_slots"] = slots[-24:]
        atomic_json(path, doc)
        return True


def finish_schedule_slot(data_root: Path, slot_key: str, ok: bool, error: str = "") -> None:
    if not slot_key:
        return
    path = _schedule_state_path(data_root)
    with _STATE_LOCK:
        doc = read_json(path, default={})
        if not isinstance(doc, dict):
            doc = {}
        attempts = doc.get("slot_attempts")
        if not isinstance(attempts, dict):
            attempts = {}
        entry = attempts.get(slot_key) if isinstance(attempts.get(slot_key), dict) else {"count": 1}
        entry["status"] = "success" if ok else "failed"
        entry["error"] = "" if ok else str(error or "")[:240]
        entry["finished_at"] = datetime.datetime.now(_TZ_CST).isoformat()
        attempts[slot_key] = entry
        doc["slot_attempts"] = attempts
        slots = [str(x) for x in (doc.get("triggered_slots") or []) if x]
        if slot_key not in slots:
            slots.append(slot_key)
        doc["triggered_slots"] = slots[-24:]
        atomic_json(path, doc)


def next_schedule_run(enabled: bool, times: List[str], now_dt: Optional[datetime.datetime] = None) -> Optional[Dict[str, str]]:
    if not enabled:
        return None
    cur = now_dt or datetime.datetime.now(_TZ_CST)
    if cur.tzinfo is None:
        cur = cur.replace(tzinfo=_TZ_CST)
    norm = normalize_schedule_times(times)
    candidates: List[datetime.datetime] = []
    for day_offset in (0, 1):
        day = (cur + datetime.timedelta(days=day_offset)).date()
        for t in norm:
            hh, mm = map(int, t.split(":"))
            dt = datetime.datetime(day.year, day.month, day.day, hh, mm, tzinfo=_TZ_CST)
            if dt > cur:
                candidates.append(dt)
    if not candidates:
        return None
    nxt = min(candidates)
    day_lbl = "今天" if nxt.date() == cur.date() else "明天"
    return {
        "date": nxt.strftime("%Y-%m-%d"),
        "time": nxt.strftime("%H:%M"),
        "label": f"{day_lbl} {nxt.strftime('%H:%M')}",
        "iso": nxt.isoformat(timespec="seconds"),
    }


def load_briefings(data_root: Path, limit: int = 14, include_snapshot: bool = False) -> List[Dict[str, Any]]:
    path = _briefings_path(data_root)
    sig = _stat_sig(path)
    cache_key = str(path)
    with _BRIEF_CACHE_LOCK:
        cached = _BRIEF_CACHE.get(cache_key)
        if cached and cached[0] == sig:
            items = cached[1]
        else:
            with _STATE_LOCK:
                raw = read_json(path, default=[])
            items = raw if isinstance(raw, list) else []
            _BRIEF_CACHE[cache_key] = (sig, items)
    sliced = items[:limit]
    if include_snapshot:
        return sliced
    slimmed: List[Dict[str, Any]] = []
    for item in sliced:
        if not isinstance(item, dict):
            continue
        out = dict(item)
        st = out.get("stats")
        if isinstance(st, dict) and ("snapshot" in st or "per_video_views" in st or "comparison" in st):
            out["stats"] = {k: v for k, v in st.items() if k not in ("snapshot", "per_video_views", "comparison")}
        slimmed.append(out)
    return slimmed


def _video_total_views(v: Dict[str, Any]) -> int:
    return (
        _to_int((v.get("xhs") or {}).get("views"), 0)
        + _to_int((v.get("dy") or {}).get("plays"), 0)
        + _to_int((v.get("wx") or {}).get("plays"), 0)
        + _to_int((v.get("bili") or {}).get("plays"), 0)
    )


_PLAT_ORDER = (
    ("xhs", "小红书", "views"),
    ("dy", "抖音", "plays"),
    ("wx", "视频号", "plays"),
    ("bili", "B站", "plays"),
)

_METRIC_DEFS = (
    ("ctr_pct", "点击率", "%", True),
    ("exit2s_pct", "2s跳出", "%", False),
    ("exit3s_pct", "3s跳出", "%", False),
    ("finish5s_pct", "5s完播", "%", True),
    ("completion_rate_pct", "完播率", "%", True),
    ("avg_sec", "均播", "s", True),
    ("social_spread_rate_pct", "扩散率", "%", True),
)


def _round_opt(val: Any, digits: int = 2) -> Optional[float]:
    num = _to_float(val, allow_negative=True)
    if num is None:
        return None
    return round(num, digits)


def _short_ts(ts: str) -> str:
    s = str(ts or "").strip()
    m = re.match(r"^\d{4}-(\d{2}-\d{2})\s+(\d{2}:\d{2})", s)
    if m:
        return f"{m.group(1)} {m.group(2)}"
    m2 = re.match(r"^\d{4}-(\d{2}-\d{2})$", s)
    if m2:
        return m2.group(1)
    return s


def _median_opt(vals: List[float]) -> Optional[float]:
    if len(vals) < 2:
        return None
    s = sorted(vals)
    mid = len(s) // 2
    if len(s) % 2 == 1:
        return round(s[mid], 2)
    return round((s[mid - 1] + s[mid]) / 2.0, 2)


def _extract_video_plat_metrics(pk: str, pd: Any, play_fld: str) -> Optional[Dict[str, Any]]:
    if not isinstance(pd, dict):
        return None
    if pk == "wx":
        likes = _to_int(pd.get("thumb_like"), 0) + _to_int(pd.get("recommend_heart"), 0)
        shares = _to_int(pd.get("forwards"), 0)
        favs = 0
        rise_fans = _to_int(pd.get("follows"), 0)
        coins = 0
    else:
        likes = _to_int(pd.get("likes"), 0)
        shares = _to_int(pd.get("shares"), 0)
        favs = _to_int(pd.get("favs"), 0)
        rise_fans = _to_int(pd.get("rise_fans"), 0)
        coins = _to_int(pd.get("coins"), 0)
    comments = _to_int(pd.get("comments"), 0)
    play_val = pd.get(play_fld)
    has_val = play_val is not None or any(
        pd.get(k) is not None for k in ("ctr_pct", "exit2s_pct", "exit3s_pct", "finish5s_pct", "completion_rate_pct", "avg_sec")
    )
    if not has_val:
        return None
    out: Dict[str, Any] = {
        "plays": _to_int(play_val, 0) if play_val is not None else None,
        "likes": likes,
        "favs": favs,
        "comments": comments,
        "shares": shares,
        "rise_fans": rise_fans,
        "coins": coins,
        "stale": bool(pd.get("stale")),
    }
    for mk, _, _, _ in _METRIC_DEFS:
        mv = _round_opt(pd.get(mk), 2)
        if mv is not None:
            out[mk] = mv
    return out


def _extract_brief_snapshot(
    dash: Dict[str, Any],
    videos_override: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    fg = dash.get("fan_goal") or {}
    acct = dash.get("account_summary") or {}
    plat_health = dash.get("platform_health") or {}
    fans_by_plat = {
        "xhs": _to_int(fg.get("xhs_fans") if fg else (acct.get("xhs") or {}).get("fans"), 0),
        "dy": _to_int(fg.get("dy_fans") if fg else (acct.get("dy") or {}).get("fans"), 0),
        "wx": _to_int(fg.get("wx_fans") if fg else (acct.get("wx") or {}).get("fans"), 0),
        "bili": _to_int(fg.get("bili_fans") if fg else (acct.get("bili") or {}).get("fans"), 0),
    }
    total_fans = _to_int(fg.get("total_fans"), sum(fans_by_plat.values())) if fg else sum(fans_by_plat.values())
    plat_stale = {
        pk: bool((plat_health.get(pk) or {}).get("stale") or ((plat_health.get(pk) or {}).get("status") in ("error", "auth_required", "blocked", "skipped")))
        for pk, _, _ in _PLAT_ORDER
    }

    src_videos = videos_override if videos_override is not None else (dash.get("videos") or [])
    v_map: Dict[str, Dict[str, Any]] = {}
    plat_plays = {pk: 0 for pk, _, _ in _PLAT_ORDER}
    for v in src_videos:
        vid = str(v.get("id") or "").strip()
        if not vid:
            continue
        plats: Dict[str, Dict[str, Any]] = {}
        tot = 0
        for pk, _, play_fld in _PLAT_ORDER:
            pm = _extract_video_plat_metrics(pk, v.get(pk), play_fld)
            if pm is not None:
                plats[pk] = pm
                pnum = _to_int(pm.get("plays"), 0)
                tot += pnum
                plat_plays[pk] += pnum
        v_map[vid] = {
            "id": vid,
            "title": str(v.get("title") or "")[:36],
            "publish_date": str(v.get("publish_date") or ""),
            "age_hours": _round_opt(v.get("age_hours"), 1),
            "pending_collect": bool(v.get("pending_collect")),
            "quadrant": str(v.get("quadrant") or ""),
            "total_plays": tot,
            "risk_flags": list(v.get("risk_flags") or []),
            "platforms": plats,
        }
    return {
        "date": str(dash.get("date") or "").strip(),
        "collected_at": str(dash.get("collected_at") or "").strip(),
        "total_fans": total_fans,
        "fans_by_platform": fans_by_plat,
        "plat_stale": plat_stale,
        "plat_plays": plat_plays,
        "total_plays": sum(plat_plays.values()),
        "videos": v_map,
    }


def _load_daily_history_rows(mdir: Path) -> List[Dict[str, Any]]:
    path = mdir / "daily_history.jsonl"
    if not path.is_file():
        return []
    rows: List[Dict[str, Any]] = []
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            if isinstance(obj, dict) and obj.get("date"):
                rows.append(obj)
    except Exception:
        return []
    rows.sort(key=lambda r: str(r.get("date") or ""))
    return rows


def _fmt_diff_val(val: float, unit: str) -> str:
    if unit == "s":
        return f"{val:+.1f}s"
    return f"{val:+.1f}pp"


def _compute_briefing_comparison(
    cur_snap: Dict[str, Any],
    prev_run_snap: Optional[Dict[str, Any]],
    prev_run_legacy: Optional[Dict[str, Any]],
    prev_day_snap: Optional[Dict[str, Any]],
    daily_rows: List[Dict[str, Any]],
    auth_issues: List[str],
    stale_platforms: List[str],
) -> Dict[str, Any]:
    cur_date = cur_snap.get("date") or ""

    # Historical daily averages strictly before current date
    prev_rows = [r for r in daily_rows if cur_date and str(r.get("date") or "") < cur_date]
    prev_rows = prev_rows[-8:]
    hist_day_fan_deltas: List[float] = []
    hist_day_play_deltas: List[float] = []
    for idx in range(1, len(prev_rows)):
        pr, cr = prev_rows[idx - 1], prev_rows[idx]
        hist_day_fan_deltas.append(float(_to_int(cr.get("total_fans"), 0) - _to_int(pr.get("total_fans"), 0)))
        hist_day_play_deltas.append(float(_to_int(cr.get("total_views"), 0) - _to_int(pr.get("total_views"), 0)))
    avg_daily_fans = round(sum(hist_day_fan_deltas) / len(hist_day_fan_deltas), 1) if hist_day_fan_deltas else None
    avg_daily_plays = round(sum(hist_day_play_deltas) / len(hist_day_play_deltas)) if hist_day_play_deltas else None

    # Baseline metadata
    base_run_info: Optional[Dict[str, Any]] = None
    if prev_run_snap:
        ts = prev_run_snap.get("collected_at") or prev_run_snap.get("date") or ""
        base_run_info = {"collected_at": ts, "label": f"较上次 {_short_ts(ts)}" if ts else "较上次采集", "full_metrics": True}
    elif prev_run_legacy:
        ts = str(prev_run_legacy.get("collected_at") or prev_run_legacy.get("date") or "")
        base_run_info = {"collected_at": ts, "label": f"较上次 {_short_ts(ts)}" if ts else "较上次采集", "full_metrics": False}

    base_day_info: Optional[Dict[str, Any]] = None
    if prev_day_snap:
        dt = prev_day_snap.get("date") or ""
        ts = prev_day_snap.get("collected_at") or dt
        base_day_info = {"date": dt, "collected_at": ts, "label": f"较前日 {_short_ts(dt)}" if dt else "较前日快照"}

    same_baseline = bool(
        base_run_info and base_day_info
        and base_run_info.get("collected_at")
        and base_run_info.get("collected_at") == base_day_info.get("collected_at")
    )

    # Comparable fan deltas
    cur_fans_by_p = cur_snap.get("fans_by_platform") or {}
    cur_stale_by_p = cur_snap.get("plat_stale") or {}
    fans_plat_rows: List[Dict[str, Any]] = []
    fans_run_sum = 0
    fans_run_ok = 0
    fans_day_sum = 0
    fans_day_ok = 0
    for pk, pn, _ in _PLAT_ORDER:
        cf = _to_int(cur_fans_by_p.get(pk), 0)
        is_stale = bool(cur_stale_by_p.get(pk))
        d_run = None
        d_day = None
        if not is_stale and prev_run_snap and pk in (prev_run_snap.get("fans_by_platform") or {}):
            if not (prev_run_snap.get("plat_stale") or {}).get(pk):
                d_run = cf - _to_int(prev_run_snap["fans_by_platform"].get(pk), 0)
                fans_run_sum += d_run
                fans_run_ok += 1
        if not is_stale and prev_day_snap and pk in (prev_day_snap.get("fans_by_platform") or {}):
            if not (prev_day_snap.get("plat_stale") or {}).get(pk):
                d_day = cf - _to_int(prev_day_snap["fans_by_platform"].get(pk), 0)
                fans_day_sum += d_day
                fans_day_ok += 1
        fans_plat_rows.append({"key": pk, "name": pn, "current": cf, "delta_run": d_run, "delta_day": d_day, "stale": is_stale})

    total_fans = _to_int(cur_snap.get("total_fans"), 0)
    fans_delta_run: Optional[int] = None
    if prev_run_snap and fans_run_ok > 0:
        fans_delta_run = fans_run_sum
    elif prev_run_legacy and (prev_run_legacy.get("stats") or {}).get("total_fans") is not None and not stale_platforms:
        fans_delta_run = total_fans - _to_int((prev_run_legacy.get("stats") or {}).get("total_fans"), 0)
    fans_delta_day: Optional[int] = fans_day_sum if (prev_day_snap and fans_day_ok > 0) else None

    # Comparable play deltas (apples-to-apples across non-stale platforms)
    def _calc_video_plat_delta(
        pk: str,
        cv: Dict[str, Any],
        pv: Optional[Dict[str, Any]],
        base_stale: bool,
    ) -> Tuple[Optional[int], str]:
        cm = (cv.get("platforms") or {}).get(pk)
        if not cm:
            return None, "none"
        if cm.get("stale") or cur_stale_by_p.get(pk):
            return None, "stale"
        c_plays = cm.get("plays")
        if c_plays is None:
            return None, "none"
        pm = ((pv or {}).get("platforms") or {}).get(pk) if pv else None
        if not pm:
            return c_plays, "new"
        if base_stale or pm.get("stale"):
            return None, "base_stale"
        p_plays = pm.get("plays")
        if p_plays is None:
            return c_plays, "new"
        return _to_int(c_plays, 0) - _to_int(p_plays, 0), "ok"

    # Historical video benchmarks (median of other non-pending videos with real values)
    cur_vmap = cur_snap.get("videos") or {}
    all_vids_list = list(cur_vmap.values())

    def _peer_medians(exclude_id: str) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        for pk, _, _ in _PLAT_ORDER:
            peers = [
                v["platforms"][pk]
                for v in all_vids_list
                if v["id"] != exclude_id and not v.get("pending_collect") and pk in v["platforms"] and not v["platforms"][pk].get("stale")
            ]
            p_med: Dict[str, float] = {}
            pv = [float(x["plays"]) for x in peers if x.get("plays") is not None]
            m_plays = _median_opt(pv)
            if m_plays is not None:
                p_med["plays"] = m_plays
            for mk, _, _, _ in _METRIC_DEFS:
                mvals = [float(x[mk]) for x in peers if x.get(mk) is not None]
                mv = _median_opt(mvals)
                if mv is not None:
                    p_med[mk] = mv
            if p_med:
                out[pk] = p_med
        return out

    # Account-level play deltas per platform
    plat_play_run = {pk: 0 for pk, _, _ in _PLAT_ORDER}
    plat_play_run_has = {pk: False for pk, _, _ in _PLAT_ORDER}
    plat_play_day = {pk: 0 for pk, _, _ in _PLAT_ORDER}
    plat_play_day_has = {pk: False for pk, _, _ in _PLAT_ORDER}

    video_diffs: List[Dict[str, Any]] = []
    unchanged_ids: List[str] = []
    legacy_views_map = ((prev_run_legacy.get("stats") or {}).get("per_video_views") or {}) if prev_run_legacy else {}

    for v in all_vids_list:
        vid = v["id"]
        has_any_plat = bool(v.get("platforms"))
        if v.get("pending_collect") and not has_any_plat:
            video_diffs.append({
                "id": vid,
                "title": v["title"],
                "age_hours": v["age_hours"],
                "status": "pending",
                "total_plays": 0,
                "delta_run": None,
                "delta_day": None,
                "platform_deltas": [],
                "metric_deltas": [],
                "interaction_delta": 0,
                "interaction_note": "",
                "vs_history": [],
                "stale_platforms": [],
            })
            continue

        pv_run = (prev_run_snap.get("videos") or {}).get(vid) if prev_run_snap else None
        pv_day = (prev_day_snap.get("videos") or {}).get(vid) if prev_day_snap else None
        plat_rows: List[Dict[str, Any]] = []
        v_stale_plats: List[str] = []
        run_sum = 0
        run_cmp = 0
        day_sum = 0
        day_cmp = 0
        inter_delta_map = {"赞": 0, "藏": 0, "评": 0, "转": 0, "涨粉": 0, "币": 0}
        inter_has = False
        metric_deltas: List[str] = []
        vs_history: List[str] = []
        peers_med = _peer_medians(vid)
        has_new_plat = False

        for pk, pn, _ in _PLAT_ORDER:
            cm = (v.get("platforms") or {}).get(pk)
            if not cm:
                continue
            if prev_run_snap is not None:
                dr, sr = _calc_video_plat_delta(
                    pk, v, pv_run, bool(prev_run_snap.get("plat_stale", {}).get(pk))
                )
            else:
                dr, sr = (None, "stale") if (cm.get("stale") or cur_stale_by_p.get(pk)) else (None, "none")
            if prev_day_snap is not None:
                dd, sd = _calc_video_plat_delta(
                    pk, v, pv_day, bool(prev_day_snap.get("plat_stale", {}).get(pk))
                )
            else:
                dd, sd = (None, "stale") if (cm.get("stale") or cur_stale_by_p.get(pk)) else (None, "none")
            if sr == "stale" or sd == "stale":
                v_stale_plats.append(pn)
            if prev_run_snap is not None and sr == "ok" and dr is not None:
                run_sum += dr
                run_cmp += 1
                plat_play_run[pk] += dr
                plat_play_run_has[pk] = True
            if prev_day_snap is not None and sd == "ok" and dd is not None:
                day_sum += dd
                day_cmp += 1
                plat_play_day[pk] += dd
                plat_play_day_has[pk] = True
            if sd == "new" and sr in ("new", "none"):
                has_new_plat = True

            plat_state = "stale" if (sr == "stale" or sd == "stale") else ("new" if (sr == "new" or (prev_run_snap is None and sd == "new")) else "ok")
            plat_rows.append({
                "key": pk,
                "name": pn,
                "plays": cm.get("plays"),
                "delta_run": dr if (prev_run_snap is not None and sr == "ok") else None,
                "delta_day": dd if (prev_day_snap is not None and sd == "ok") else None,
                "state": plat_state,
            })

            # Interaction & rate metric changes (prefer prev_run_snap; fallback prev_day_snap)
            base_pm = None
            base_tag = ""
            if prev_run_snap and sr == "ok":
                base_pm = ((pv_run or {}).get("platforms") or {}).get(pk)
                base_tag = "较上次"
            elif prev_day_snap and sd == "ok":
                base_pm = ((pv_day or {}).get("platforms") or {}).get(pk)
                base_tag = "较前日"
            if base_pm and not cm.get("stale") and not base_pm.get("stale"):
                for fld, lbl in (("likes", "赞"), ("favs", "藏"), ("comments", "评"), ("shares", "转"), ("rise_fans", "涨粉"), ("coins", "币")):
                    dv = _to_int(cm.get(fld), 0) - _to_int(base_pm.get(fld), 0)
                    if dv != 0:
                        inter_delta_map[lbl] += dv
                        inter_has = True
                for mk, mlbl, munit, _ in _METRIC_DEFS:
                    cv_m = _to_float(cm.get(mk))
                    bv_m = _to_float(base_pm.get(mk))
                    if cv_m is not None and bv_m is not None:
                        diff_m = round(cv_m - bv_m, 2)
                        if abs(diff_m) >= 0.2:
                            metric_deltas.append(f"{pn}{mlbl}{bv_m:g}→{cv_m:g}{munit}({base_tag}{_fmt_diff_val(diff_m, munit)})")

            # Horizontal comparison vs peer median (highest-signal indicators only)
            pmed = peers_med.get(pk) or {}
            if not cm.get("stale") and pmed:
                if pk == "xhs" and cm.get("ctr_pct") is not None and pmed.get("ctr_pct") is not None:
                    diff_h = round(float(cm["ctr_pct"]) - float(pmed["ctr_pct"]), 1)
                    if abs(diff_h) >= 0.3:
                        vs_history.append(f"小红书点击率{cm['ctr_pct']:g}%({diff_h:+.1f}pp vs 往期中位{pmed['ctr_pct']:g}%)")
                if pk == "xhs" and cm.get("exit2s_pct") is not None and pmed.get("exit2s_pct") is not None:
                    diff_h = round(float(cm["exit2s_pct"]) - float(pmed["exit2s_pct"]), 1)
                    if abs(diff_h) >= 2.0:
                        vs_history.append(f"小红书2s跳出{cm['exit2s_pct']:g}%({diff_h:+.1f}pp vs 往期中位{pmed['exit2s_pct']:g}%)")
                if pk in ("dy", "bili") and cm.get("plays") is not None and pmed.get("plays") and isinstance(v.get("age_hours"), (int, float)) and v["age_hours"] >= 24:
                    ratio = float(cm["plays"]) / float(pmed["plays"])
                    if ratio >= 1.5 or ratio <= 0.5:
                        vs_history.append(f"{pn}播放{cm['plays']}({'约为' if ratio >= 1.5 else '仅为'}往期中位{round(pmed['plays'])})")
                if pk == "wx" and cm.get("social_spread_rate_pct") is not None and pmed.get("social_spread_rate_pct") is not None:
                    diff_h = round(float(cm["social_spread_rate_pct"]) - float(pmed["social_spread_rate_pct"]), 1)
                    if abs(diff_h) >= 0.5:
                        vs_history.append(f"视频号扩散{cm['social_spread_rate_pct']:g}%({diff_h:+.1f}pp vs 往期中位{pmed['social_spread_rate_pct']:g}%)")

        # Fallback delta_run from legacy briefing per_video_views when full snapshot absent
        delta_run: Optional[int] = run_sum if (prev_run_snap and run_cmp > 0) else None
        if delta_run is None and not prev_run_snap and vid in legacy_views_map and not v_stale_plats:
            delta_run = _to_int(v.get("total_plays"), 0) - _to_int(legacy_views_map.get(vid), 0)
        delta_day: Optional[int] = day_sum if (prev_day_snap and day_cmp > 0) else None

        inter_parts = [f"{k}{val:+d}" for k, val in inter_delta_map.items() if val != 0]
        inter_total = sum(inter_delta_map.values())
        any_change = (
            (delta_run is not None and delta_run != 0)
            or (delta_run is None and delta_day is not None and delta_day != 0)
            or inter_has
            or bool(metric_deltas)
            or has_new_plat
            or bool(v_stale_plats)
        )
        if not any_change and (prev_run_snap or prev_run_legacy or prev_day_snap):
            unchanged_ids.append(vid)
            continue

        status = "stale" if (v_stale_plats and not (delta_run or inter_has)) else ("new" if has_new_plat and not pv_day and not pv_run else "changed")
        video_diffs.append({
            "id": vid,
            "title": v["title"],
            "age_hours": v["age_hours"],
            "status": status,
            "total_plays": v["total_plays"],
            "delta_run": delta_run,
            "delta_day": delta_day,
            "platform_deltas": plat_rows,
            "metric_deltas": metric_deltas[:6],
            "interaction_delta": inter_total,
            "interaction_note": "、".join(inter_parts[:4]),
            "vs_history": vs_history[:3],
            "stale_platforms": v_stale_plats,
        })

    def _sort_key(item: Dict[str, Any]) -> Tuple[int, int]:
        if item["status"] == "pending":
            return (0, 0)
        if item["status"] == "new":
            return (1, -_to_int(item.get("total_plays"), 0))
        d = item.get("delta_run") if item.get("delta_run") is not None else item.get("delta_day")
        return (2, -abs(_to_int(d, 0)))

    video_diffs.sort(key=_sort_key)

    cur_plays_by_p = cur_snap.get("plat_plays") or {}
    plays_plat_rows: List[Dict[str, Any]] = []
    for pk, pn, _ in _PLAT_ORDER:
        plays_plat_rows.append({
            "key": pk,
            "name": pn,
            "current": _to_int(cur_plays_by_p.get(pk), 0),
            "delta_run": plat_play_run[pk] if plat_play_run_has[pk] else None,
            "delta_day": plat_play_day[pk] if plat_play_day_has[pk] else None,
            "stale": bool(cur_stale_by_p.get(pk)),
        })

    total_plays_delta_run: Optional[int] = None
    if any(plat_play_run_has.values()):
        total_plays_delta_run = sum(plat_play_run.values())
    elif prev_run_legacy and legacy_views_map and not stale_platforms:
        cur_sum = sum(_to_int((cur_vmap.get(vid) or {}).get("total_plays"), 0) for vid in legacy_views_map if vid in cur_vmap)
        prev_sum = sum(_to_int(legacy_views_map.get(vid), 0) for vid in legacy_views_map if vid in cur_vmap)
        total_plays_delta_run = cur_sum - prev_sum

    total_plays_delta_day: Optional[int] = sum(plat_play_day.values()) if any(plat_play_day_has.values()) else None

    return {
        "baseline_run": base_run_info,
        "baseline_day": base_day_info,
        "same_baseline": same_baseline,
        "fans": {
            "total": total_fans,
            "delta_run": fans_delta_run,
            "delta_day": fans_delta_day,
            "by_platform": fans_plat_rows,
        },
        "plays": {
            "total": _to_int(cur_snap.get("total_plays"), 0),
            "delta_run": total_plays_delta_run,
            "delta_day": total_plays_delta_day,
            "avg_daily_prev": avg_daily_plays,
            "by_platform": plays_plat_rows,
        },
        "history_context": {
            "days_count": len(hist_day_play_deltas),
            "avg_daily_fans": avg_daily_fans,
            "avg_daily_plays": avg_daily_plays,
        },
        "videos": video_diffs,
        "unchanged_ids": unchanged_ids,
        "unchanged_count": len(unchanged_ids),
        "changed_count": sum(1 for x in video_diffs if x["status"] in ("changed", "new")),
        "auth_issues": auth_issues,
        "stale_platforms": stale_platforms,
    }


def _fallback_briefing(ctx: Dict[str, Any], ai_note: str = "") -> Dict[str, Any]:
    cmp_d = ctx.get("comparison") or {}
    fg = ctx.get("fan_growth") or {}
    fans_c = cmp_d.get("fans") or {}
    plays_c = cmp_d.get("plays") or {}
    base_run = cmp_d.get("baseline_run") or {}
    base_day = cmp_d.get("baseline_day") or {}
    same_base = bool(cmp_d.get("same_baseline"))
    hc = cmp_d.get("history_context") or {}
    tot_fans = fans_c.get("total", ctx.get("total_fans", 0))
    f_d_run = fans_c.get("delta_run")
    f_d_day = fans_c.get("delta_day")
    p_d_run = plays_c.get("delta_run")
    p_d_day = plays_c.get("delta_day")
    auth_issues = ctx.get("auth_issues") or []
    stale_plats = ctx.get("stale_platforms") or []
    vids = cmp_d.get("videos") or []

    level = "blue"
    if auth_issues or stale_plats:
        level = "red"
    elif (p_d_run is not None and p_d_run < 0) or (f_d_run is not None and f_d_run < 0):
        level = "orange"
    elif (f_d_run and f_d_run > 0) or (p_d_run and p_d_run > 0) or (p_d_day and p_d_day > 0):
        level = "green"

    primary_p_lbl = f"较前日{p_d_day:+d}" if p_d_day is not None else "暂无前日基准"
    primary_f_lbl = f"粉{f_d_day:+d}" if f_d_day is not None else f"今日粉{fg.get('today', 0):+d}"
    top_chg = next((v for v in vids if v.get("status") == "changed" and v.get("delta_day") is not None), None)
    if auth_issues or stale_plats:
        bad = "、".join(stale_plats or auth_issues[:2])
        title = f"{bad}沿用缓存，{primary_p_lbl}播放"
    elif top_chg:
        td = top_chg["delta_day"]
        title = f"{primary_p_lbl}播放/{primary_f_lbl}，{top_chg['id']}变化最突出({td:+d})"
    else:
        title = f"全盘{primary_p_lbl}播放，{primary_f_lbl}"

    highlights: List[str] = []
    plat_parts: List[str] = []
    for pr in plays_c.get("by_platform") or []:
        if pr.get("stale"):
            plat_parts.append(f"{pr['name']}沿用缓存")
        elif pr.get("delta_day") not in (None, 0):
            plat_parts.append(f"{pr['name']}{pr['delta_day']:+d}")
    cmp_ref = base_day.get("label") or "较前日"
    highlights.append(f"总盘{cmp_ref}：播放{'、'.join(plat_parts) if plat_parts else primary_p_lbl}，粉丝{tot_fans}({primary_f_lbl})。")

    for v in vids[:3]:
        if v["status"] == "pending":
            highlights.append(f"{v['id']} 待首次采集。")
            continue
        if v.get("delta_day") in (None, 0) and not v.get("interaction_note") and not v.get("metric_deltas"):
            continue
        dt_parts: List[str] = []
        if v.get("delta_day") not in (None, 0):
            dt_parts.append(f"{v['delta_day']:+d}")
        p_parts: List[str] = []
        for p in v.get("platform_deltas") or []:
            if p["state"] == "stale":
                p_parts.append(f"{p['name']}沿用缓存")
            elif p["state"] == "new":
                p_parts.append(f"{p['name']}新入库")
            else:
                dv = p.get("delta_day")
                if dv not in (None, 0):
                    p_parts.append(f"{p['name']}{dv:+d}")
        p_txt = "、".join(p_parts)
        i_txt = f"，互动{v['interaction_note']}" if v.get("interaction_note") else ""
        m_txt = f"，{'；'.join(v['metric_deltas'][:1])}" if v.get("metric_deltas") else ""
        highlights.append(f"{v['id']} {'/'.join(dt_parts) or '变动'}{('：' + p_txt) if p_txt else ''}{i_txt}{m_txt}。")

    action = (
        f"先补登/复采{'、'.join(stale_plats or auth_issues)}，确认缺失端真实增量。" if (auth_issues or stale_plats)
        else (f"重点跟进{top_chg['id']}当前增速，对照往期差距决定下一期调整项。" if top_chg else "本次较往期变动很小，按节拍观察下批采集即可。")
    )
    summary_parts = [highlights[0].rstrip("。")]
    if top_chg:
        td_s = top_chg["delta_day"]
        summary_parts.append(f"{top_chg['id']} 播放{top_chg['total_plays']}({td_s:+d})领跑较前日增量")
    elif len(highlights) > 1:
        summary_parts.append(highlights[1].rstrip("。"))
    summary = "；".join(summary_parts) + "。"
    return {
        "title": title[:32],
        "summary": summary[:140],
        "highlights": highlights[:5],
        "action": action[:100],
        "level": level,
        "generator": "fallback",
        "ai_note": ai_note,
    }


def generate_briefing(
    data_root: Path,
    trigger: str = "manual",
    slot: Optional[str] = None,
    builder: str = "codebuddy",
    service_sink=None,
) -> Dict[str, Any]:
    """Generate a diff-focused data briefing comparing this collection against prior runs and history."""
    mdir = metrics_dir(data_root)
    snap_dir = mdir / "snapshots"
    dash = load_dashboard(data_root)
    fan_growth = load_fan_growth(data_root, dash)
    fg = dash.get("fan_goal") or {}
    alerts = [str(a) for a in (dash.get("alerts") or []) if str(a).strip()]
    date_str = str(dash.get("date") or "").strip()
    collected_at = str(dash.get("collected_at") or "").strip()

    cur_snap = _extract_brief_snapshot(dash)

    # Prior-day snapshot: pick newest analysis file strictly earlier than current date
    prev_day_snap: Optional[Dict[str, Any]] = None
    for af in metrics_store.list_analysis_files(snap_dir):
        m_dt = re.match(r"^(\d{4}-\d{2}-\d{2})\.analysis\.json$", af.name)
        if not m_dt:
            continue
        f_date = m_dt.group(1)
        if cur_snap["date"] and f_date >= cur_snap["date"]:
            continue
        try:
            prev_a = metrics_store.load_json_auto(af)
            prev_a = metrics_store.hydrate_analysis(mdir, prev_a)
            prev_acct = prev_a.get("account_summary") or {}
            prev_dash_like = {
                "date": prev_a.get("date") or f_date,
                "collected_at": prev_a.get("collected_at") or f_date,
                "account_summary": prev_acct,
                "fan_goal": {
                    "xhs_fans": _to_int((prev_acct.get("xhs") or {}).get("fans"), 0),
                    "dy_fans": _to_int((prev_acct.get("dy") or {}).get("fans"), 0),
                    "wx_fans": _to_int((prev_acct.get("wx") or {}).get("fans"), 0),
                    "bili_fans": _to_int((prev_acct.get("bili") or {}).get("fans"), 0),
                    "total_fans": sum(_to_int((prev_acct.get(k) or {}).get("fans"), 0) for k, _, _ in _PLAT_ORDER),
                },
                "platform_health": {
                    k: {
                        "stale": bool((prev_acct.get(k) or {}).get("stale")) or ((prev_acct.get(k) or {}).get("status") in ("error", "auth_required")),
                        "status": (prev_acct.get(k) or {}).get("status") or "ok",
                    }
                    for k, _, _ in _PLAT_ORDER
                },
            }
            prev_day_snap = _extract_brief_snapshot(prev_dash_like, videos_override=(prev_a.get("videos") or []))
            break
        except Exception:
            continue

    # Keep prev_run disabled: briefing compares strictly against previous day (较前日)
    prev_run_snap: Optional[Dict[str, Any]] = None
    prev_run_legacy: Optional[Dict[str, Any]] = None

    auth_issues: List[str] = []
    if date_str:
        raw_path = metrics_store.find_raw_snapshot_for_date(snap_dir, date_str)
        if raw_path and raw_path.is_file():
            try:
                raw = metrics_store.load_json_auto(raw_path)
                plats = raw.get("platforms") or {}
                for pk, pn in (("xiaohongshu", "小红书"), ("douyin", "抖音"), ("wechat_channels", "视频号"), ("bilibili", "B站")):
                    st = (plats.get(pk) or {}).get("status")
                    if st and st != "ok":
                        auth_issues.append(f"{pn}({st})")
            except Exception:
                pass

    plat_health = dash.get("platform_health") or {}
    stale_platforms = [
        pn for pk, pn, _ in _PLAT_ORDER
        if (plat_health.get(pk) or {}).get("stale") or ((plat_health.get(pk) or {}).get("status") in ("error", "auth_required", "blocked", "skipped"))
    ]

    daily_rows = _load_daily_history_rows(mdir)
    comparison = _compute_briefing_comparison(
        cur_snap=cur_snap,
        prev_run_snap=prev_run_snap,
        prev_run_legacy=prev_run_legacy,
        prev_day_snap=prev_day_snap,
        daily_rows=daily_rows,
        auth_issues=auth_issues,
        stale_platforms=stale_platforms,
    )

    ctx = {
        "collected_at": collected_at,
        "trigger": f"定时 {slot}" if trigger == "schedule" and slot else ("定时自动采集" if trigger == "schedule" else "手动采集"),
        "total_fans": fg.get("total_fans", 0),
        "fan_growth": fan_growth,
        "auth_issues": auth_issues,
        "stale_platforms": stale_platforms,
        "alerts": alerts[:3],
        "comparison": comparison,
    }

    # Compact AI context strictly comparing against previous day (较前日)
    ai_plats = []
    p_fan_map = {x["key"]: x for x in (comparison.get("fans") or {}).get("by_platform") or []}
    for pr in (comparison.get("plays") or {}).get("by_platform") or []:
        fp = p_fan_map.get(pr["key"]) or {}
        row: Dict[str, Any] = {"平台": pr["name"]}
        if pr.get("stale"):
            row["状态"] = "沿用缓存"
        else:
            if pr.get("delta_day") is not None:
                row["播放_较前日"] = pr["delta_day"]
            if fp.get("delta_day") is not None:
                row["粉_较前日"] = fp["delta_day"]
        ai_plats.append(row)

    ai_vids = []
    for v in (comparison.get("videos") or [])[:6]:
        if v["status"] == "pending":
            ai_vids.append({"id": v["id"], "状态": "已发布待首次采集"})
            continue
        vr: Dict[str, Any] = {"id": v["id"], "总播放": v["total_plays"]}
        if v.get("age_hours") is not None:
            vr["上线h"] = v["age_hours"]
        if v.get("delta_day") is not None:
            vr["较前日"] = v["delta_day"]
        pd_compact = []
        for p in v.get("platform_deltas") or []:
            if p["state"] == "stale":
                pd_compact.append(f"{p['name']}:沿用缓存")
            elif p["state"] == "new":
                pd_compact.append(f"{p['name']}:首次入库({p.get('plays')})")
            else:
                dv = p.get("delta_day")
                if dv not in (None, 0):
                    pd_compact.append(f"{p['name']}:{dv:+d}")
        if pd_compact:
            vr["分端变化"] = pd_compact
        if v.get("interaction_note"):
            vr["互动变化"] = v["interaction_note"]
        if v.get("metric_deltas"):
            vr["指标变化"] = v["metric_deltas"][:4]
        if v.get("vs_history"):
            vr["往期对比"] = v["vs_history"][:2]
        ai_vids.append(vr)

    # Compact 7-day window plan: active (still collecting) vs frozen (stopped)
    _dash_vids = (load_dashboard(data_root).get("videos") or [])
    _active_plan = [
        f"{v.get('id')}(剩余{max(0, round(168 - float(v.get('age_hours') or 0)))}h)"
        for v in _dash_vids
        if not v.get("stat_frozen") and float(v.get("age_hours") or 0) < 168
    ]
    _frozen_ids = [str(v.get("id")) for v in _dash_vids if v.get("stat_frozen")]

    ai_ctx = {
        "采集时间": collected_at,
        "触发": ctx["trigger"],
        "基准": {"前日": (comparison.get("baseline_day") or {}).get("label")},
        "总粉": (comparison.get("fans") or {}).get("total", 0),
        "总粉_较前日": (comparison.get("fans") or {}).get("delta_day"),
        "总播_较前日": (comparison.get("plays") or {}).get("delta_day"),
        "四端变化": [
            r for r in ai_plats
            if r.get("状态") == "沿用缓存" or (r.get("播放_较前日") not in (None, 0)) or (r.get("粉_较前日") not in (None, 0))
        ],
        "变动作品": [
            v for v in ai_vids
            if v.get("状态") == "已发布待首次采集" or v.get("较前日") not in (None, 0) or v.get("分端变化") or v.get("互动变化")
        ],
        "7天采集规划": {
            "追踪中": _active_plan,
            "已满7天停采数": len(_frozen_ids),
        },
        "异常": {"auth_issues": auth_issues, "stale_platforms": stale_platforms},
    }

    prompt = (
        "你是自媒体工作台的数据运营助手。只需要看「今日 vs 前日（较前日）有变化的内容」，简短扼要，不要写长。\n"
        "严格只依据下方 JSON 中已算好的真实差值生成简报：\n"
        "1. 只汇报有变化的指标和作品，**没有变化的平台/作品/指标一律不写**（不要列「无变化/0增量/未变化红线」）。\n"
        "2. 绝不编造或心算不在 JSON 中的数字；沿用缓存/null 不可当成 0 或下降。\n"
        "3. 平台名统一中文并按「小红书、抖音、视频号、B站」顺序；若无异常就不要提异常。\n"
        "4. 字段要求（务必短！）：title（≤16字，直说核心变化或异常）；summary（≤65字，只写较前日非零总播/总粉变化＋最明显作品）；"
        "highlights（最多3条短句：①有变化的四端与主力作品 ②明显的指标升降或真实异常 ③7天追踪规划一句带过「追踪中X条 / 已停采Y条」）；"
        "action（1句≤40字）；level（异常red/明显回落orange/正向green/平稳blue）。\n\n"
        f"对比 JSON：\n{json.dumps(ai_ctx, ensure_ascii=False)}"
    )

    ai_payload: Dict[str, Any]
    try:
        info = engines.availability(builder)
        prov = info.get("provider") or builder
        lbl = info.get("label") or "CodeBuddy CLI"
        with tempfile.TemporaryDirectory(prefix="ai-media-brief-") as tmpdir:
            res = engines.run(builder, prompt, BRIEF_SCHEMA, Path(tmpdir), timeout=90)
        ai_payload = {
            "title": str(res.get("title") or "").strip()[:36],
            "summary": str(res.get("summary") or "").strip()[:160],
            "highlights": [str(x).strip() for x in (res.get("highlights") or []) if str(x).strip()][:5],
            "action": str(res.get("action") or "").strip()[:120],
            "level": res.get("level") if res.get("level") in ("green", "blue", "orange", "red") else "blue",
            "generator": prov,
            "generator_label": lbl,
            "ai_note": "",
        }
        if not ai_payload["title"] or not ai_payload["summary"]:
            raise ValueError("模型未返回完整简报标题或摘要")
        if service_sink:
            service_sink("ai:connection", {"status": "success", "provider": prov, "label": lbl, "message": "数据简报生成正常", "checked_at": now()})
    except Exception as exc:
        ai_payload = _fallback_briefing(ctx, ai_note=engines.safe_error(str(exc)))
        ai_payload["generator_label"] = "规则汇总"

    per_video_views = {vid: _to_int(v.get("total_plays"), 0) for vid, v in (cur_snap.get("videos") or {}).items()}

    entry = {
        "id": "brief:" + uuid.uuid4().hex[:12],
        "created_at": now(),
        "collected_at": collected_at,
        "date": date_str,
        "trigger": trigger,
        "slot": slot or "",
        "trigger_label": ctx["trigger"],
        **ai_payload,
        "stats": {
            "total_fans": cur_snap.get("total_fans", 0),
            "today_growth": fan_growth.get("today", 0),
            "d7_growth": fan_growth.get("d7", 0),
            "alerts_count": len(alerts),
            "auth_issues": auth_issues,
            "per_video_views": per_video_views,
            "comparison": comparison,
            "snapshot": cur_snap,
        },
    }

    bpath = _briefings_path(data_root)
    with _STATE_LOCK:
        prev = read_json(bpath, default=[])
        if not isinstance(prev, list):
            prev = []
        updated = [entry] + prev[:29]
        atomic_json(bpath, updated)
    return entry
