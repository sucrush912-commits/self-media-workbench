#!/usr/bin/env python3
"""Content-only video performance prediction & 72h online calibration engine.

Design principles:
- STRICT content-only inputs: title, cover image, optional body copy, hashtags,
  script/transcript, and video/audio physical signals. NEVER uses follower count,
  account historical average, or target-video platform outcomes.
- STRICT zero-leakage validation:
  1) Walk-Forward Online Learning from zero-shot prior v0 -> v1 -> ... -> vN
  2) Multi-round Leave-One-Out CV (LOO-CV) ratchet (keep a change ONLY if OOS improves)
  3) Separate in-sample reference solely to expose overfitting vs generalization
- Bayesian Log-Space Ridge Regression (pure numpy) so n=3..9 starts stable and
  smoothly adapts as real 72h calibrated samples accumulate.
"""
from __future__ import annotations

import datetime
import fcntl
import json
import math
import os
import re
import sqlite3
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image

_PRED_LOCK = threading.Lock()
_UI_CACHE: Dict[str, Tuple[Any, Dict[str, Any]]] = {}
_UI_CACHE_LOCK = threading.Lock()

try:
    import engines
except Exception:
    engines = None


TZ_CST = datetime.timezone(datetime.timedelta(hours=8))

# ---------------- Constants & Feature Spec ----------------

FEATURE_NAMES: List[str] = [
    "topic_specificity",       # 具体AI工具/编程/工作流 vs 泛职场通用提示词
    "hook_strength_3s",        # 前3秒钩子抓停强度（反差/悬念/痛点/利益承诺）
    "talking_head_dynamic",    # 真人出镜口播+动态演示/手势/弹卡 vs 静止打字字卡
    "save_value_density",      # 可抄可收藏密度（清单/多工具/完整提示词/框架）
    "share_trigger_score",     # 社交转发触发（打工人/薪资/人生重启/年度对比/金句）
    "cover_thumb_stop",        # 封面双列抓停度（大字谜面+主体清晰+高对比+图标）
    "title_hook_clarity",      # 标题好奇心+明确收益+具体搜索词
    "tech_crowd_purity",       # 预期科技数码/AI实操受众纯度
    "pace_sweet_spot",         # 时长与节奏甜点（短快口播12-30s或紧凑45-70s vs 冗长>150s或干撑）
    "visual_motion_norm",      # 真实视频前3秒与正片物理画面变化率归一化
    "speech_energy_norm",      # 真实音轨人声能量起伏归一化
    "has_cta_or_loop",         # 结尾关注钩子或极短循环复看性
    "career_result_punch",     # 强结果/逆袭/具体时间线数字钩子（如0经验/1个月拿Offer/10天上线）
    "tutorial_actionability",  # 手把手保姆级工具实操与可直接跟着落地的步骤完整度
    "tangible_deliverable",    # cheat-on-content v1 TD：具体可交付成品与高搜索工具刚需
    "screen_demo_format",      # 真实MP4横屏录屏演示教程画幅信号（width>height + 实操）
    "visual_cut_rhythm",       # 真实MP4每分钟画面切镜节奏归一化（scene_cuts_per_min）
]

FEATURE_LABELS: Dict[str, str] = {
    "topic_specificity": "具体工具度",
    "hook_strength_3s": "前3s钩子",
    "talking_head_dynamic": "真人口播动效",
    "save_value_density": "收藏干货密度",
    "share_trigger_score": "转发共鸣度",
    "cover_thumb_stop": "封面抓停度",
    "title_hook_clarity": "标题清晰钩子",
    "tech_crowd_purity": "科技人群纯度",
    "pace_sweet_spot": "时长节奏甜点",
    "visual_motion_norm": "物理画面动态",
    "speech_energy_norm": "音轨人声起伏",
    "has_cta_or_loop": "收尾/循环性",
    "career_result_punch": "结果逆袭钩子",
    "tutorial_actionability": "保姆实操度",
    "tangible_deliverable": "可交付成品度(TD)",
    "screen_demo_format": "录屏实操画幅",
    "visual_cut_rhythm": "剪辑切镜节奏",
}

PLATFORMS = ("xhs", "dy", "wx")
PLATFORM_LABELS = {"xhs": "小红书", "dy": "抖音", "wx": "视频号"}

# Target specifications per platform: (key, db_col, mode, clip_min, clip_max, label)
# mode: 'log' uses log1p(y); 'lin' uses raw percentage.
TARGET_SPECS: Dict[str, List[Tuple[str, str, str, float, float, str]]] = {
    "xhs": [
        ("views", "views", "log", 10, 500000, "播放"),
        ("likes", "likes", "log", 0, 50000, "点赞"),
        ("favs", "favs", "log", 0, 50000, "收藏"),
        ("fans", "net_fans", "log", 0, 10000, "涨粉"),
        ("ctr_pct", "ctr_pct", "lin", 0.5, 25.0, "点击率"),
        ("exit2s_pct", "exit2s_pct", "lin", 10.0, 85.0, "2s退出"),
        ("finish5s_pct", "finish5s_pct", "lin", 5.0, 80.0, "5s完播"),
        ("inter_pct", "interaction_rate_pct", "lin", 0.5, 30.0, "互动率"),
    ],
    "dy": [
        ("plays", "views", "log", 20, 1000000, "播放"),
        ("likes", "likes", "log", 0, 100000, "点赞"),
        ("fans", "net_fans", "log", 0, 20000, "涨粉"),
        ("exit2s_pct", "exit2s_pct", "lin", 10.0, 85.0, "2s跳出"),
        ("finish5s_pct", "finish5s_pct", "lin", 5.0, 80.0, "5s完播"),
    ],
    "wx": [
        ("plays", "views", "log", 20, 500000, "播放"),
        ("likes", "likes", "log", 0, 30000, "点赞"),
        ("fans", "net_fans", "log", 0, 10000, "涨粉"),
        ("spread_pct", "social_spread_pct", "lin", 0.0, 18.0, "扩散率"),
        ("comp_pct", "completion_rate_pct", "lin", 0.5, 65.0, "完播率"),
    ],
    "bili": [
        ("plays", "views", "log", 5, 200000, "播放"),
        ("likes", "likes", "log", 0, 20000, "点赞"),
        ("exit3s_pct", "exit3s_pct", "lin", 10.0, 85.0, "3s跳出"),
        ("comp_pct", "completion_rate_pct", "lin", 5.0, 90.0, "完播率"),
    ],
}

# Zero-shot domain priors (v0): STRICTLY derived from general short-video content
# craft BEFORE looking at Videos 1-9 actual numbers.
# Each entry: (intercept, {feature_name: weight}, default_sigma_in_transformed_space)
ZERO_SHOT_PRIORS: Dict[str, Dict[str, Tuple[float, Dict[str, float], float]]] = {
    "xhs": {
        "views": (6.3, {"cover_thumb_stop": 0.9, "hook_strength_3s": 0.8, "save_value_density": 0.6, "topic_specificity": 0.5, "title_hook_clarity": 0.5, "pace_sweet_spot": 0.4}, 1.05),
        "likes": (2.3, {"hook_strength_3s": 0.8, "save_value_density": 0.7, "cover_thumb_stop": 0.6, "talking_head_dynamic": 0.4, "share_trigger_score": 0.5}, 1.10),
        "favs": (2.5, {"save_value_density": 1.1, "topic_specificity": 0.6, "cover_thumb_stop": 0.5, "hook_strength_3s": 0.5}, 1.20),
        "fans": (0.8, {"talking_head_dynamic": 0.6, "save_value_density": 0.5, "has_cta_or_loop": 0.5, "tech_crowd_purity": 0.5, "hook_strength_3s": 0.4}, 0.80),
        "ctr_pct": (3.2, {"cover_thumb_stop": 3.5, "title_hook_clarity": 2.0, "topic_specificity": 1.4, "share_trigger_score": 0.8}, 2.4),
        "exit2s_pct": (52.0, {"hook_strength_3s": -12.0, "talking_head_dynamic": -8.0, "visual_motion_norm": -6.0, "pace_sweet_spot": -5.0}, 9.5),
        "finish5s_pct": (22.0, {"hook_strength_3s": 14.0, "talking_head_dynamic": 8.0, "visual_motion_norm": 6.0, "save_value_density": 5.0}, 10.5),
        "inter_pct": (3.0, {"save_value_density": 3.5, "hook_strength_3s": 2.5, "share_trigger_score": 2.0, "topic_specificity": 1.5}, 3.0),
    },
    "dy": {
        "plays": (6.4, {"hook_strength_3s": 1.2, "talking_head_dynamic": 1.1, "visual_motion_norm": 0.7, "share_trigger_score": 0.8, "pace_sweet_spot": 0.6}, 1.35),
        "likes": (2.4, {"hook_strength_3s": 1.1, "share_trigger_score": 0.9, "talking_head_dynamic": 0.8, "save_value_density": 0.5}, 1.45),
        "fans": (0.9, {"has_cta_or_loop": 0.6, "talking_head_dynamic": 0.5, "share_trigger_score": 0.5, "save_value_density": 0.4}, 0.95),
        "exit2s_pct": (50.0, {"hook_strength_3s": -14.0, "talking_head_dynamic": -10.0, "visual_motion_norm": -8.0}, 11.0),
        "finish5s_pct": (20.0, {"hook_strength_3s": 15.0, "talking_head_dynamic": 10.0, "visual_motion_norm": 7.0}, 11.0),
    },
    "wx": {
        "plays": (5.9, {"share_trigger_score": 1.4, "hook_strength_3s": 0.7, "save_value_density": 0.5, "title_hook_clarity": 0.5, "talking_head_dynamic": 0.3}, 1.15),
        "likes": (1.4, {"share_trigger_score": 1.3, "hook_strength_3s": 0.7, "save_value_density": 0.5, "talking_head_dynamic": 0.4}, 1.25),
        "fans": (0.9, {"share_trigger_score": 0.9, "has_cta_or_loop": 0.5, "talking_head_dynamic": 0.4, "save_value_density": 0.3}, 0.95),
        "spread_pct": (0.6, {"share_trigger_score": 2.6, "save_value_density": 1.0, "hook_strength_3s": 0.8}, 1.7),
        "comp_pct": (6.0, {"pace_sweet_spot": 11.0, "hook_strength_3s": 6.0, "talking_head_dynamic": 4.0}, 8.5),
    },
    "bili": {
        "plays": (4.0, {"tech_crowd_purity": 0.8, "topic_specificity": 0.7, "title_hook_clarity": 0.5, "cover_thumb_stop": 0.4}, 0.85),
        "likes": (0.6, {"save_value_density": 0.6, "topic_specificity": 0.5, "tech_crowd_purity": 0.4}, 0.70),
        "exit3s_pct": (44.0, {"hook_strength_3s": -12.0, "talking_head_dynamic": -7.0, "visual_motion_norm": -5.0}, 12.0),
        "comp_pct": (22.0, {"pace_sweet_spot": 22.0, "talking_head_dynamic": 8.0, "hook_strength_3s": 6.0}, 16.0),
    },
}


# ---------------- Candidate Hypothesis Space for Multi-Round LOO-CV Ratchet ----------------

FEATURE_SUBSETS: Dict[str, List[str]] = {
    "all_12": FEATURE_NAMES[:12],
    "core_8": [
        "topic_specificity", "hook_strength_3s", "talking_head_dynamic",
        "save_value_density", "share_trigger_score", "cover_thumb_stop",
        "title_hook_clarity", "pace_sweet_spot",
    ],
    "visual_core_7": [
        "hook_strength_3s", "talking_head_dynamic", "save_value_density",
        "share_trigger_score", "cover_thumb_stop", "visual_motion_norm",
        "pace_sweet_spot",
    ],
    "minimal_5": [
        "hook_strength_3s", "save_value_density", "share_trigger_score",
        "cover_thumb_stop", "pace_sweet_spot",
    ],
    "growth_6": [
        "hook_strength_3s", "talking_head_dynamic", "save_value_density",
        "share_trigger_score", "cover_thumb_stop", "tech_crowd_purity",
    ],
    "content_13_nn": [f for f in FEATURE_NAMES if f != "pace_sweet_spot"],
    "content_11_clean": [
        "topic_specificity", "hook_strength_3s", "talking_head_dynamic",
        "save_value_density", "share_trigger_score", "cover_thumb_stop",
        "title_hook_clarity", "tech_crowd_purity", "has_cta_or_loop",
        "career_result_punch", "tutorial_actionability",
    ],
    "td_focused_9": [
        "tangible_deliverable", "screen_demo_format", "tutorial_actionability",
        "career_result_punch", "share_trigger_score", "title_hook_clarity",
        "has_cta_or_loop", "tech_crowd_purity", "speech_energy_norm",
    ],
    "v2_td_monotone_11": [
        "tangible_deliverable", "tutorial_actionability", "topic_specificity",
        "save_value_density", "title_hook_clarity", "cover_thumb_stop",
        "career_result_punch", "share_trigger_score", "has_cta_or_loop",
        "speech_energy_norm", "screen_demo_format",
    ],
}

# Candidate platform-aware priors learned strictly from domain logic or public engagement ratios (no episode IDs!)
PRIOR_PROFILES: List[str] = [
    "v0_general", "v0_balanced_low_var", "v0_hook_heavy", "v0_public_pretrained",
    "v1_nn_ridge", "v1_nn_huber", "v1_nn_adaptive", "v1_nn_adaptive_2stage",
    "v2_nn_balanced_2stage", "v2_nn_huber_2stage",
]


# ---------------- Paths & IO ----------------

def now_iso() -> str:
    return datetime.datetime.now(TZ_CST).isoformat(timespec="seconds")


def project_dir_from_root(data_root: Path) -> Path:
    import paths
    return paths.get_workspace(data_root)


def pred_dir(data_root: Path) -> Path:
    import paths
    p = paths.metrics_dir(data_root) / "prediction"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _save_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = path.parent / ".prediction.lock"
    payload = json.dumps(obj, ensure_ascii=False, indent=2)
    with _PRED_LOCK, lock_path.open("a+b") as lfh:
        fcntl.flock(lfh.fileno(), fcntl.LOCK_EX)
        fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
        tmp = Path(tmp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
        finally:
            fcntl.flock(lfh.fileno(), fcntl.LOCK_UN)


def normalize_physical_features(phys: Dict[str, Any]) -> Tuple[float, float]:
    """Single source of truth for fixed-bound physical normalization (zero dataset leakage)."""
    m03 = float(phys.get("motion_0_3s") or 0.0)
    mb = float(phys.get("motion_body") or 0.0)
    cuts = float(phys.get("scene_cuts_per_min") or 0.0)
    dr = float(phys.get("audio_dynamic_range") or 0.0)
    vis_motion_norm = round(min(1.0, max(0.0, (m03 * 7.5 + mb * 5.0 + min(25.0, cuts) / 60.0))), 3)
    speech_energy_norm = round(min(1.0, max(0.0, (dr - 6.0) / 18.0)), 3)
    return vis_motion_norm, speech_energy_norm


# ---------------- Episode Asset & Content Extraction ----------------

def _find_episode_dir(proj_dir: Path, video_id: str) -> Optional[Path]:
    num_m = re.search(r"\d+", str(video_id or ""))
    if not num_m:
        return None
    num = int(num_m.group(0))
    for stage in ("生产中", "已发布"):
        base = proj_dir / stage
        if not base.is_dir():
            continue
        for d in sorted(base.iterdir()):
            if not d.is_dir():
                continue
            dm = re.match(r"^视频0*(\d+)(?:-|$)", d.name)
            if dm and int(dm.group(1)) == num:
                return d
    return None


def _pick_cover_and_video(ep_dir: Path) -> Tuple[Optional[Path], Optional[Path]]:
    mp4s = sorted([f for f in ep_dir.iterdir() if f.is_file() and f.suffix.lower() == ".mp4"])
    covs = sorted([
        f for f in ep_dir.iterdir()
        if f.is_file() and f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
        and ("3x4" in f.name or "3比4" in f.name)
    ])
    if not covs:
        covs = sorted([
            f for f in ep_dir.iterdir()
            if f.is_file() and f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
            and "封面" in f.name
        ])
    return (covs[0] if covs else None), (mp4s[0] if mp4s else None)


def _read_episode_text_bundle(ep_dir: Path) -> Dict[str, Any]:
    title = ""
    body = ""
    hashtags: List[str] = []
    script_text = ""
    plan_text = ""
    # Folder fallback title
    fm = re.match(r"^视频\d+-(?:\d+\.\d+-)?(.+)$", ep_dir.name)
    if fm:
        title = fm.group(1).strip()

    doc_duration_sec = 0.0
    for name in ("发布文案.md", "文案与标题.md", "口播稿.md", "策划方案.md", "立项记录.md"):
        p = ep_dir / name
        if not p.is_file():
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        if doc_duration_sec <= 0:
            dm_sec = re.search(r"(?:成片时长|视频时长|时长|duration_sec)[^0-9\n]{0,16}(?:(\d{1,2}):(\d{2})(?:\.(\d+))?|(\d+(?:\.\d+)?)\s*(?:s|秒))", txt, re.I)
            if dm_sec:
                if dm_sec.group(1) is not None and dm_sec.group(2) is not None:
                    frac = float(f"0.{dm_sec.group(3)}") if dm_sec.group(3) else 0.0
                    doc_duration_sec = round(int(dm_sec.group(1)) * 60 + int(dm_sec.group(2)) + frac, 2)
                elif dm_sec.group(4) is not None:
                    doc_duration_sec = round(float(dm_sec.group(4)), 2)
        if name == "策划方案.md":
            plan_text = txt
        elif name == "口播稿.md":
            # Exclude reference benchmark transcript section so prediction reads only our own script.
            script_text = re.sub(
                r"^##\s*对标原(?:版)?口播稿[^\n]*\n[\s\S]*?(?=^##\s|\Z)",
                "",
                txt,
                flags=re.M,
            )
        elif name in ("发布文案.md", "文案与标题.md"):
            if not script_text:
                script_text = txt
            # Title line
            tm = re.search(r"##\s*(?:1\.\s*)?(?:发布)?标题[^\n]*\n+([^\n#]+)", txt)
            if tm:
                cand = tm.group(1).strip().strip("`")
                if cand:
                    title = cand
            # Hashtags
            for tg in re.findall(r"#([^\s#\[\]【】]+)", txt):
                tag = "#" + tg.strip()
                if tag not in hashtags:
                    hashtags.append(tag)
            # Body copy (if present)
            bm = re.search(r"##\s*(?:\d+\.\s*)?发布正文[^\n]*\n+([\s\S]*?)(?:\n##|\Z)", txt)
            if bm:
                raw_b = bm.group(1).strip()
                raw_b = re.sub(r"（首评[^）]*）", "", raw_b).strip()
                raw_b = re.sub(r"#\S+", "", raw_b).strip()
                if len(raw_b) >= 12 and "不写正文" not in raw_b:
                    body = raw_b

    # Clean script text of markdown boilerplate
    script_clean = re.sub(r"^>.*$", "", script_text, flags=re.M)
    script_clean = re.sub(r"^#+.*$", "", script_clean, flags=re.M).strip()
    return {
        "title": title,
        "body": body,
        "hashtags": hashtags[:12],
        "script_text": script_clean[:3000],
        "plan_excerpt": plan_text[:2000],
        "has_body": bool(body),
        "doc_duration_sec": doc_duration_sec,
    }


def extract_physical_features(video_path: Optional[Path], cover_path: Optional[Path]) -> Dict[str, float]:
    """Compute objective, zero-leakage visual & audio metrics from raw cover and mp4."""
    out: Dict[str, float] = {
        "duration_sec": 0.0,
        "width": 0.0,
        "height": 0.0,
        "motion_0_3s": 0.0,
        "motion_body": 0.0,
        "scene_cuts_per_min": 0.0,
        "audio_rms_mean_db": -60.0,
        "audio_rms_std_db": 0.0,
        "audio_dynamic_range": 0.0,
        "cover_brightness": 0.5,
        "cover_contrast": 0.2,
        "cover_saturation": 0.2,
        "cover_yellow_ratio": 0.0,
        "cover_edge_density": 0.1,
    }
    if cover_path and cover_path.is_file():
        try:
            im = Image.open(cover_path).convert("RGB")
            im.thumbnail((360, 480))
            arr = np.asarray(im, dtype=np.float32) / 255.0
            gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
            out["cover_brightness"] = round(float(gray.mean()), 4)
            out["cover_contrast"] = round(float(gray.std()), 4)
            hsv = np.asarray(im.convert("HSV"), dtype=np.float32) / 255.0
            out["cover_saturation"] = round(float(hsv[:, :, 1].mean()), 4)
            # Yellow accent text (hue ~0.10-0.19, high S & V)
            ymask = (hsv[:, :, 0] >= 0.09) & (hsv[:, :, 0] <= 0.19) & (hsv[:, :, 1] >= 0.45) & (hsv[:, :, 2] >= 0.65)
            out["cover_yellow_ratio"] = round(float(ymask.mean()), 4)
            gx = np.abs(np.diff(gray, axis=1))
            gy = np.abs(np.diff(gray, axis=0))
            edges = (gx[:-1, :] + gy[:, :-1]) > 0.18
            out["cover_edge_density"] = round(float(edges.mean()), 4)
        except Exception:
            pass

    if video_path and video_path.is_file():
        phys_errors: List[str] = []
        # Metadata via ffprobe
        try:
            r = subprocess.run(
                [
                    "ffprobe", "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "stream=width,height",
                    "-show_entries", "format=duration",
                    "-of", "json", str(video_path),
                ],
                capture_output=True, text=True, timeout=20,
            )
            if r.returncode != 0:
                phys_errors.append(f"ffprobe rc={r.returncode}: {(r.stderr or '').strip()[:120]}")
            else:
                j = json.loads(r.stdout or "{}")
                dur = float((j.get("format") or {}).get("duration") or 0.0)
                st = (j.get("streams") or [{}])[0]
                out["duration_sec"] = round(dur, 2)
                out["width"] = float(st.get("width") or 0)
                out["height"] = float(st.get("height") or 0)
        except Exception as exc:
            phys_errors.append(f"ffprobe: {exc}")

        w_src = out.get("width") or 1080.0
        h_src = out.get("height") or 1920.0
        tw = 90
        th = max(2, int(round(tw * (h_src / max(1.0, w_src))) // 2 * 2)) if (w_src > 0 and h_src > 0) else 160

        # Motion & scene changes via downsampled raw grayscale frames (2 fps, first 90s so 1GB+ long videos never timeout)
        try:
            r = subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-i", str(video_path),
                    "-t", "90",
                    "-vf", f"fps=2,scale={tw}:{th},format=gray",
                    "-f", "rawvideo", "-pix_fmt", "gray", "-",
                ],
                capture_output=True, timeout=120,
            )
            if r.returncode != 0:
                phys_errors.append(f"ffmpeg-video rc={r.returncode}: {(r.stderr or b'').decode('utf-8', 'ignore').strip()[:120]}")
            else:
                frame_sz = tw * th
                raw = r.stdout
                n_frames = len(raw) // frame_sz
                if n_frames >= 2:
                    frames = np.frombuffer(raw[: n_frames * frame_sz], dtype=np.uint8).reshape(n_frames, frame_sz).astype(np.float32) / 255.0
                    diffs = np.mean(np.abs(np.diff(frames, axis=0)), axis=1)
                    early = diffs[: min(6, len(diffs))]  # 0-3s at 2 fps
                    out["motion_0_3s"] = round(float(early.mean()), 4)
                    out["motion_body"] = round(float(diffs.mean()), 4)
                    cuts = int(np.sum(diffs > 0.14))
                    scanned_dur = min(out["duration_sec"] or (n_frames / 2.0), n_frames / 2.0)
                    eff_dur = max(1.0, scanned_dur)
                    out["scene_cuts_per_min"] = round(cuts / (eff_dur / 60.0), 2)
                else:
                    phys_errors.append(f"ffmpeg-video produced only {n_frames} frames")
        except Exception as exc:
            phys_errors.append(f"ffmpeg-video: {exc}")

        # Audio dynamic energy (distinguishes flat BGM-only vs human speech envelope)
        try:
            r = subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-i", str(video_path),
                    "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-",
                ],
                capture_output=True, timeout=45,
            )
            if r.returncode != 0:
                phys_errors.append(f"ffmpeg-audio rc={r.returncode}: {(r.stderr or b'').decode('utf-8', 'ignore').strip()[:120]}")
            elif r.stdout:
                samples = np.frombuffer(r.stdout, dtype=np.int16).astype(np.float32) / 32768.0
                win = 1600  # 200ms
                n_w = len(samples) // win
                if n_w >= 5:
                    chunks = samples[: n_w * win].reshape(n_w, win)
                    rms = np.sqrt(np.mean(chunks ** 2, axis=1) + 1e-10)
                    db = 20.0 * np.log10(rms)
                    out["audio_rms_mean_db"] = round(float(db.mean()), 2)
                    out["audio_rms_std_db"] = round(float(db.std()), 2)
                    p90, p10 = float(np.percentile(db, 90)), float(np.percentile(db, 10))
                    out["audio_dynamic_range"] = round(p90 - p10, 2)
        except Exception as exc:
            phys_errors.append(f"ffmpeg-audio: {exc}")

        if phys_errors:
            out["physical_ok"] = False
            out["physical_error"] = " | ".join(phys_errors)[:240]
        else:
            out["physical_ok"] = True

    return out


def compute_pace_sweet_spot(duration_sec: float, speech_energy_norm: float) -> float:
    """Short punchy videos (12-30s) or tight mid-length (40-70s) score higher than static 17s text walls or 170s+."""
    if duration_sec <= 0:
        return 0.5
    if 12.0 <= duration_sec <= 30.0:
        base = 0.90 if speech_energy_norm >= 0.45 else 0.48
    elif 30.0 < duration_sec <= 70.0:
        base = 0.80
    elif 70.0 < duration_sec <= 120.0:
        base = 0.62
    elif duration_sec > 150.0:
        base = 0.34
    else:
        base = 0.52
    return round(base, 3)


def heuristic_semantic_features(title: str, body: str, hashtags: List[str], script_text: str, phys: Dict[str, float]) -> Dict[str, float]:
    """Deterministic zero-leakage fallback feature scorer when LLM/manual visual scoring isn't cached yet."""
    text = f"{title} {body} {' '.join(hashtags)} {script_text}".lower()
    tags_s = " ".join(hashtags).lower()

    tool_kw = ["codex", "claude", "deepseek", "gemini", "mcp", "skill", "agent", "cursor", "gamma", "lovable", "lovart", "chatcut", "remotion", "软件", "工具", "插件", "nanobanana", "kling", "seedance", "可灵", "排行榜", "怎么选"]
    generic_kw = ["年终总结", "绩效自评", "新年计划", "打工人", "画大饼", "职场", "写周报"]
    curiosity_kw = ["惊艳", "封神", "别再", "替你", "天花板", "重启人生", "真的该删", "到底", "为什么", "千万别", "第一名"]
    save_kw = ["提示词", "指令", "框架", "第一名", "第二名", "第三名", "步骤", "清单", "1.", "2.", "3.", "七个", "四个", "五个", "7个", "7组", "6组", "建议码住", "直接抄"]
    share_kw = ["薪资", "赚钱", "变现", "副业", "重启人生", "年终总结", "绩效", "天花板", "替你上班", "替你干活", "别用豆包", "别用百度", "豆包", "百度", "打工人", "老实人"]
    cta_kw = ["关注我", "下期", "记得关注", "点赞", "收藏", "评论区"]

    tool_hits = sum(1 for k in tool_kw if k in text)
    gen_hits = sum(1 for k in generic_kw if k in f"{title} {tags_s}".lower())
    cur_hits = sum(1 for k in curiosity_kw if k in text)
    save_hits = sum(1 for k in save_kw if k in text)
    share_hits = sum(1 for k in share_kw if k in text)
    cta_hit = 1.0 if any(k in script_text for k in cta_kw) else 0.0

    dur = phys.get("duration_sec", 20.0)
    vis_m, sp_e = normalize_physical_features(phys)
    talking = 0.85 if (sp_e >= 0.45 and vis_m >= 0.25) else (0.55 if sp_e >= 0.4 else 0.15)
    cov_stop = min(1.0, max(0.15, 0.30 + phys.get("cover_contrast", 0.2) * 1.4 + phys.get("cover_yellow_ratio", 0.0) * 3.0 + (0.12 if phys.get("cover_edge_density", 0.1) > 0.09 else 0.0)))

    result_kw = ["offer", "转行", "1个月", "一个月", "10天", "5个月", "0经验", "零经验", "零基础", "文科生", "三本", "裸辞", "涨薪", "上岸", "跨行"]
    tut_kw = ["保姆", "教程", "从0到1", "部署", "上线", "搭建", "设置", "配置", "手把手", "实操", "安装", "步骤"]
    res_hits = sum(1 for k in result_kw if k in f"{title} {script_text[:600]}".lower())
    tut_hits = sum(1 for k in tut_kw if k in f"{title} {tags_s} {script_text[:600]}".lower())
    tut_score = round(min(1.0, max(0.12, 0.15 + tut_hits * 0.18)), 3)
    res_score = round(min(1.0, max(0.12, 0.16 + res_hits * 0.18)), 3)
    is_landscape = 1.0 if (float(phys.get("width") or 0) > float(phys.get("height") or 0) and float(phys.get("width") or 0) > 0) else 0.0
    screen_demo = round(min(1.0, is_landscape * (0.45 + 0.55 * tut_score)), 3)
    cut_rhythm = round(min(1.0, max(0.0, float(phys.get("scene_cuts_per_min") or 0.0) / 15.0)), 3)
    td_score = round(min(1.0, max(0.10, 0.45 * tut_score + 0.30 * res_score + 0.25 * screen_demo)), 3)

    return {
        "topic_specificity": round(min(1.0, max(0.10, 0.25 + tool_hits * 0.12 - gen_hits * 0.18)), 3),
        "hook_strength_3s": round(min(1.0, max(0.15, 0.25 + cur_hits * 0.12 + vis_m * 0.28 + talking * 0.18)), 3),
        "talking_head_dynamic": round(talking, 3),
        "save_value_density": round(min(1.0, max(0.20, 0.28 + save_hits * 0.11)), 3),
        "share_trigger_score": round(min(1.0, max(0.15, 0.22 + share_hits * 0.14)), 3),
        "cover_thumb_stop": round(cov_stop, 3),
        "title_hook_clarity": round(min(1.0, max(0.20, 0.35 + (0.2 if any(k in title for k in curiosity_kw) else 0) + (0.2 if any(k in title for k in tool_kw) else 0) + (0.1 if re.search(r"\d+", title) else 0))), 3),
        "tech_crowd_purity": round(min(1.0, max(0.10, 0.30 + tool_hits * 0.10 - gen_hits * 0.20)), 3),
        "pace_sweet_spot": compute_pace_sweet_spot(dur, sp_e),
        "visual_motion_norm": round(vis_m, 3),
        "speech_energy_norm": round(sp_e, 3),
        "has_cta_or_loop": round(max(cta_hit * 0.8, 0.85 if 10 <= dur <= 18 and talking >= 0.6 else 0.2), 3),
        "career_result_punch": res_score,
        "tutorial_actionability": tut_score,
        "tangible_deliverable": td_score,
        "screen_demo_format": screen_demo,
        "visual_cut_rhythm": cut_rhythm,
    }


def score_semantic_with_llm(title: str, body: str, hashtags: List[str], script_text: str, phys: Dict[str, float], builder: str = "codebuddy") -> Optional[Dict[str, float]]:
    """Strict content-only LLM feature scoring (no follower count, no account history, no past outcomes)."""
    if engines is None:
        return None
    schema = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "topic_specificity": {"type": "number"},
            "hook_strength_3s": {"type": "number"},
            "talking_head_dynamic": {"type": "number"},
            "save_value_density": {"type": "number"},
            "share_trigger_score": {"type": "number"},
            "cover_thumb_stop": {"type": "number"},
            "title_hook_clarity": {"type": "number"},
            "tech_crowd_purity": {"type": "number"},
            "has_cta_or_loop": {"type": "number"},
            "career_result_punch": {"type": "number"},
            "tutorial_actionability": {"type": "number"},
            "tangible_deliverable": {"type": "number"},
        },
        "required": [
            "topic_specificity", "hook_strength_3s", "talking_head_dynamic",
            "save_value_density", "share_trigger_score", "cover_thumb_stop",
            "title_hook_clarity", "tech_crowd_purity", "has_cta_or_loop",
            "career_result_punch", "tutorial_actionability", "tangible_deliverable",
        ],
    }
    payload = {
        "title": title,
        "body": body or "",
        "hashtags": hashtags or [],
        "script_or_transcript": (script_text or "")[:2500],
        "physical_video_stats": {
            "duration_sec": phys.get("duration_sec"),
            "motion_0_3s": phys.get("motion_0_3s"),
            "motion_body": phys.get("motion_body"),
            "scene_cuts_per_min": phys.get("scene_cuts_per_min"),
            "audio_dynamic_range_db": phys.get("audio_dynamic_range"),
            "cover_contrast": phys.get("cover_contrast"),
            "cover_yellow_ratio": phys.get("cover_yellow_ratio"),
            "cover_edge_density": phys.get("cover_edge_density"),
        },
    }
    prompt = (
        "你是短视频内容特征盲评器。只能依据下方单条视频的纯内容与物理指标打分（0.0 到 1.0），"
        "严禁假设或考虑账号粉丝量、历史数据或作者名气。\n"
        "字段定义：\n"
        "- topic_specificity: 0=泛职场/通用鸡汤, 1=具体AI工具/编程/对比选型/实战工作流\n"
        "- hook_strength_3s: 前3秒反差/痛点/好奇心/利益承诺抓停力\n"
        "- talking_head_dynamic: 0=纯静止字卡无口播, 0.5=弱动态/半静态, 1=真人口播强手势/动态弹卡切换\n"
        "- save_value_density: 可抄提示词/工具榜单/明确框架的可收藏密度\n"
        "- share_trigger_score: 薪资/人生重启/年度对比/争议推荐等触发转发社交币的强度\n"
        "- cover_thumb_stop: 结合对比度/明黄主标/信息密度与标题判断双列信息流抓停度\n"
        "- title_hook_clarity: 标题是否兼顾好奇心、明确收益与具体词清晰度\n"
        "- tech_crowd_purity: 受众是否偏向高纯科技数码/AI工具用户而非泛办公\n"
        "- has_cta_or_loop: 结尾关注引导或极短高密度循环复看性\n"
        "- career_result_punch: 强结果/逆袭/具体时间线数字钩子强度（如0经验/文科/1个月拿Offer/10天上线/5个月路径）\n"
        "- tutorial_actionability: 手把手保姆级工具实操与可直接跟着落地的步骤完整度\n"
        "- tangible_deliverable: 具体可交付成品与高搜索工具实操刚需（0=纯抽象心态道理, 1=录屏保姆级工具部署/成品教程）\n\n"
        "<video_content>\n" + json.dumps(payload, ensure_ascii=False) + "\n</video_content>"
    )
    try:
        with tempfile.TemporaryDirectory(prefix="qc-pred-feat-") as tmp:
            res = engines.run(builder, prompt, schema, Path(tmp), timeout=90)
        return {k: round(float(max(0.0, min(1.0, res[k]))), 3) for k in schema["required"]}
    except Exception:
        return None


def extract_episode_features(data_root: Path, video_id: str, use_llm: bool = False, builder: str = "codebuddy", existing_override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    proj = project_dir_from_root(data_root)
    ep_dir = _find_episode_dir(proj, video_id)
    if not ep_dir:
        raise ValueError(f"未找到期夹：{video_id}")
    cover_p, video_p = _pick_cover_and_video(ep_dir)
    txt = _read_episode_text_bundle(ep_dir)
    phys = extract_physical_features(video_p, cover_p)
    # Preserve cached real MP4 physical metrics if external video storage is temporarily disconnected
    cached_phys = (existing_override or {}).get("physical") if isinstance(existing_override, dict) else None
    if (video_p is None or phys.get("duration_sec", 0.0) <= 0.0) and isinstance(cached_phys, dict) and float(cached_phys.get("duration_sec") or 0.0) > 0.0:
        for k in (
            "duration_sec", "width", "height", "fps", "motion_score",
            "scene_cuts_per_min", "speech_lufs", "speech_silence_ratio",
            "speech_dynamic_range", "opening_lufs", "opening_speech_ratio",
        ):
            if k in cached_phys and cached_phys[k] is not None:
                phys[k] = cached_phys[k]
    if phys.get("duration_sec", 0.0) <= 0.0:
        doc_dur = float(txt.get("doc_duration_sec") or 0.0)
        if doc_dur > 0.0:
            phys["duration_sec"] = round(doc_dur, 2)
        elif txt.get("script_text"):
            cjk_chars = len(re.findall(r"[\u4e00-\u9fffA-Za-z0-9]", txt["script_text"]))
            if cjk_chars >= 40:
                phys["duration_sec"] = round(cjk_chars / 4.2, 1)

    # Shared zero-leakage physical normalization (matches heuristic_semantic_features & public_pretrain)
    vis_motion_norm, speech_energy_norm = normalize_physical_features(phys)
    cut_rhythm_norm = round(min(1.0, max(0.0, float(phys.get("scene_cuts_per_min") or 0.0) / 15.0)), 3)
    is_landscape = 1.0 if (float(phys.get("width") or 0) > float(phys.get("height") or 0) and float(phys.get("width") or 0) > 0) else 0.0

    if existing_override and isinstance(existing_override.get("features"), dict):
        feats = {k: round(float(existing_override["features"].get(k, 0.5)), 3) for k in FEATURE_NAMES}
        feats["visual_motion_norm"] = vis_motion_norm
        feats["speech_energy_norm"] = speech_energy_norm
        feats["visual_cut_rhythm"] = cut_rhythm_norm
        feats["screen_demo_format"] = round(min(1.0, is_landscape * (0.45 + 0.55 * float(feats.get("tutorial_actionability", 0.5)))), 3)
        feats["pace_sweet_spot"] = compute_pace_sweet_spot(phys["duration_sec"], speech_energy_norm)
        source = existing_override.get("source", "blind_visual_semantic")
    else:
        feats = heuristic_semantic_features(txt["title"], txt["body"], txt["hashtags"], txt["script_text"], phys)
        source = "heuristic_physical"
        if use_llm:
            sem = score_semantic_with_llm(txt["title"], txt["body"], txt["hashtags"], txt["script_text"], phys, builder=builder)
            if sem:
                feats.update(sem)
                source = "llm_content_only"
        feats["visual_motion_norm"] = vis_motion_norm
        feats["speech_energy_norm"] = speech_energy_norm
        feats["visual_cut_rhythm"] = cut_rhythm_norm
        feats["screen_demo_format"] = round(min(1.0, is_landscape * (0.45 + 0.55 * float(feats.get("tutorial_actionability", 0.5)))), 3)
        feats["pace_sweet_spot"] = compute_pace_sweet_spot(phys["duration_sec"], feats["speech_energy_norm"])

    return {
        "video_id": video_id,
        "folder_name": ep_dir.name,
        "title": txt["title"],
        "has_body": txt["has_body"],
        "hashtags": txt["hashtags"],
        "cover_file": cover_p.name if cover_p else "",
        "video_file": video_p.name if video_p else "",
        "physical": phys,
        "features": feats,
        "source": source,
        "extracted_at": now_iso(),
    }


# ---------------- Metrics DB Reader (Strictly Used ONLY After Lock / For Training Targets) ----------------

def load_actuals_by_video(data_root: Path, target_hours: float = 72.0) -> Dict[str, Dict[str, Any]]:
    """Load ~72h snapshot and latest snapshot per video/platform from unified workbench.db (or legacy metrics.db)."""
    import paths
    mdir = paths.metrics_dir(data_root)
    db_path = mdir / "workbench.db"
    if not db_path.is_file():
        db_path = mdir / "metrics.db"
    if not db_path.is_file():
        return {}
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT * FROM video_daily_metrics ORDER BY video_id, platform, age_hours ASC").fetchall()
    except sqlite3.OperationalError:
        rows = []
    try:
        frozen_rows = conn.execute(
            "SELECT video_id, publish_date, frozen_at, final_json FROM videos WHERE is_frozen = 1 AND final_json IS NOT NULL"
        ).fetchall()
    except sqlite3.OperationalError:
        frozen_rows = []
    finally:
        conn.close()
    grouped: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for r in rows:
        d = dict(r)
        grouped.setdefault((d["video_id"], d["platform"]), []).append(d)

    reg_path = mdir / "video_registry.json"
    anomaly_map: Dict[Tuple[str, str], str] = {}
    if reg_path.is_file():
        try:
            reg_doc = json.loads(reg_path.read_text(encoding="utf-8"))
            for rv in reg_doc.get("videos") or []:
                rv_id = str(rv.get("id") or "").strip()
                pa = rv.get("platform_anomalies") or {}
                if rv_id and isinstance(pa, dict):
                    for pk, reason in pa.items():
                        if reason:
                            anomaly_map[(rv_id, str(pk))] = str(reason)
        except Exception:
            pass

    out: Dict[str, Dict[str, Any]] = {}
    for (vid, plat), lst in grouped.items():
        if plat not in PLATFORMS:
            continue
        valid_lst = [x for x in lst if (x.get("views") or 0) > 0]
        pick_lst = valid_lst if valid_lst else lst
        r72 = min(pick_lst, key=lambda x: abs(float(x.get("age_hours") or 999.0) - target_hours))
        rlast = pick_lst[-1]
        mj72 = json.loads(r72["metrics_json"]) if r72.get("metrics_json") else {}
        mjlast = json.loads(rlast["metrics_json"]) if rlast.get("metrics_json") else {}

        def _pack(row: Dict[str, Any], mj: Dict[str, Any]) -> Dict[str, Any]:
            if plat == "xhs":
                return {
                    "date": row["date"],
                    "age_hours": float(row.get("age_hours") or 0.0),
                    "views": row.get("views"),
                    "likes": row.get("likes"),
                    "favs": row.get("favs"),
                    "comments": row.get("comments"),
                    "shares": row.get("shares"),
                    "fans": row.get("net_fans"),
                    "ctr_pct": row.get("ctr_pct"),
                    "exit2s_pct": row.get("exit2s_pct"),
                    "finish5s_pct": row.get("finish5s_pct"),
                    "inter_pct": mj.get("interaction_rate_pct"),
                    "imp": mj.get("imp"),
                    "purity_grade": row.get("purity_grade") or "",
                }
            if plat == "dy":
                return {
                    "date": row["date"],
                    "age_hours": float(row.get("age_hours") or 0.0),
                    "plays": row.get("views"),
                    "likes": row.get("likes"),
                    "favs": row.get("favs"),
                    "comments": row.get("comments"),
                    "shares": row.get("shares"),
                    "fans": row.get("net_fans"),
                    "exit2s_pct": row.get("exit2s_pct"),
                    "finish5s_pct": row.get("finish5s_pct"),
                    "comp_pct": row.get("completion_rate_pct"),
                }
            if plat == "wx":
                return {
                    "date": row["date"],
                    "age_hours": float(row.get("age_hours") or 0.0),
                    "plays": row.get("views"),
                    "likes": row.get("likes"),
                    "comments": row.get("comments"),
                    "shares": row.get("shares"),
                    "fans": row.get("net_fans"),
                    "spread_pct": row.get("social_spread_pct"),
                    "comp_pct": row.get("completion_rate_pct"),
                }
            return {
                "date": row["date"],
                "age_hours": float(row.get("age_hours") or 0.0),
                "plays": row.get("views"),
                "likes": row.get("likes"),
                "favs": row.get("favs"),
                "exit3s_pct": row.get("exit3s_pct"),
                "comp_pct": row.get("completion_rate_pct"),
            }

        p72 = _pack(r72, mj72)
        plast = _pack(rlast, mjlast)
        excl_reason = anomaly_map.get((vid, plat), "")
        out.setdefault(vid, {})[plat] = {
            "h72": p72,
            "latest": plast,
            "mature_72h": (False if excl_reason else float(plast.get("age_hours") or 0.0) >= 44.0),
            "is_full_72h": float(p72.get("age_hours") or 0.0) >= 60.0,
            **({"excluded_reason": excl_reason} if excl_reason else {}),
        }

    # Merge terminal 30d frozen snapshots from `videos.final_json` when absent from `video_daily_metrics`
    for fr in frozen_rows:
        vid = str(fr["video_id"] or "").strip()
        if not vid:
            continue
        try:
            fdoc = json.loads(fr["final_json"])
        except Exception:
            continue
        if not isinstance(fdoc, dict):
            continue
        f_age = float(fdoc.get("age_hours") or 720.0)
        f_date = str(fr["frozen_at"] or fr["publish_date"] or "")[:10]
        for plat in PLATFORMS:
            if plat in out.get(vid, {}):
                continue
            pdata = fdoc.get(plat)
            if not isinstance(pdata, dict):
                continue
            if plat == "xhs":
                packed = {
                    "date": f_date,
                    "age_hours": f_age,
                    "views": pdata.get("views"),
                    "likes": pdata.get("likes"),
                    "favs": pdata.get("favs"),
                    "comments": pdata.get("comments"),
                    "shares": pdata.get("shares"),
                    "fans": pdata.get("rise_fans"),
                    "ctr_pct": pdata.get("ctr_pct"),
                    "exit2s_pct": pdata.get("exit2s_pct"),
                    "finish5s_pct": pdata.get("finish5s_pct"),
                    "inter_pct": pdata.get("interaction_rate_pct"),
                    "imp": pdata.get("imp"),
                    "purity_grade": ((pdata.get("portrait") or {}).get("grade")) or "",
                }
            elif plat == "dy":
                packed = {
                    "date": f_date,
                    "age_hours": f_age,
                    "plays": pdata.get("plays"),
                    "likes": pdata.get("likes"),
                    "favs": pdata.get("favs"),
                    "comments": pdata.get("comments"),
                    "shares": pdata.get("shares"),
                    "fans": pdata.get("net_fans"),
                    "exit2s_pct": pdata.get("exit2s_pct"),
                    "finish5s_pct": pdata.get("finish5s_pct"),
                    "comp_pct": pdata.get("completion_rate_pct"),
                }
            elif plat == "wx":
                packed = {
                    "date": f_date,
                    "age_hours": f_age,
                    "plays": pdata.get("plays"),
                    "likes": pdata.get("thumb_like"),
                    "comments": pdata.get("comments"),
                    "shares": pdata.get("forwards"),
                    "fans": pdata.get("follows"),
                    "spread_pct": pdata.get("social_spread_rate_pct"),
                    "comp_pct": pdata.get("completion_rate_pct"),
                }
            else:
                packed = {
                    "date": f_date,
                    "age_hours": f_age,
                    "plays": pdata.get("plays"),
                    "likes": pdata.get("likes"),
                    "favs": pdata.get("favs"),
                    "exit3s_pct": pdata.get("exit3s_pct"),
                    "comp_pct": pdata.get("completion_rate_pct"),
                }
            excl_reason = anomaly_map.get((vid, plat), "")
            out.setdefault(vid, {})[plat] = {
                "h72": packed,
                "latest": packed,
                "mature_72h": (False if excl_reason else f_age >= 44.0),
                "is_full_72h": f_age >= 60.0,
                **({"excluded_reason": excl_reason} if excl_reason else {}),
            }
    return out


# ---------------- Bayesian Log-Space Ridge Model ----------------

def _transform_y(val: float, mode: str) -> float:
    v = max(0.0, float(val))
    return math.log1p(v) if mode == "log" else v


def _inv_transform_y(tval: float, mode: str, cmin: float, cmax: float) -> float:
    raw = math.expm1(max(-2.0, min(16.0, float(tval)))) if mode == "log" else float(tval)
    return float(max(cmin, min(cmax, raw)))


def _make_prior(profile: str = "v0_general", public_priors: Optional[Dict[str, Any]] = None) -> Dict[str, Dict[str, Tuple[float, Dict[str, float], float]]]:
    if profile == "v0_general" or str(profile or "").startswith(("v1_nn", "v2_nn")):
        return ZERO_SHOT_PRIORS
    if profile == "v0_public_pretrained" and public_priors:
        # Transfer follower-agnostic public ratio slopes (save/like, share/like) from ALL 111 public XHS notes
        all_m = (public_priors.get("all_111_meta_5fold") or {})
        save_w = (all_m.get("save_like_ratio") or {}).get("weights") or {}
        share_w = (all_m.get("share_like_ratio") or {}).get("weights") or {}
        def _blend(base_w: Dict[str, float], pub_w: Dict[str, float], boost: float) -> Dict[str, float]:
            nw = dict(base_w)
            max_p = max([abs(v) for v in pub_w.values()] or [1.0]) or 1.0
            for k, pv in pub_w.items():
                nw[k] = round(float(nw.get(k, 0.0)) + (float(pv) / max_p) * boost, 4)
            return nw
        out: Dict[str, Dict[str, Tuple[float, Dict[str, float], float]]] = {}
        for plat, specs in ZERO_SHOT_PRIORS.items():
            out[plat] = {}
            for tkey, (b0, wmap, sig) in specs.items():
                if tkey in ("favs",):
                    out[plat][tkey] = (b0, _blend(wmap, save_w, 0.35), sig)
                elif tkey in ("inter_pct",):
                    out[plat][tkey] = (b0, _blend(wmap, save_w, 0.90), sig)
                elif tkey in ("spread_pct",):
                    out[plat][tkey] = (b0, _blend(wmap, share_w, 0.85), sig)
                elif plat == "wx" and tkey in ("plays", "likes", "fans"):
                    out[plat][tkey] = (b0, _blend(wmap, share_w, 0.25), sig)
                elif plat == "xhs" and tkey in ("views", "likes"):
                    out[plat][tkey] = (b0, _blend(wmap, save_w, 0.18), sig)
                else:
                    out[plat][tkey] = (b0, dict(wmap), sig)
        return out
    scale = 0.72 if profile == "v0_balanced_low_var" else 1.18
    out = {}
    for plat, specs in ZERO_SHOT_PRIORS.items():
        out[plat] = {}
        for tkey, (b0, wmap, sig) in specs.items():
            out[plat][tkey] = (b0, {k: v * scale for k, v in wmap.items()}, sig)
    return out


def fit_target_model(
    samples: List[Tuple[Dict[str, float], float]],
    feat_names: List[str],
    prior_b0: float,
    prior_w: Dict[str, float],
    prior_sigma: float,
    lam: float = 3.0,
    mode: str = "log",
) -> Dict[str, Any]:
    """Closed-form Bayesian Ridge Regression centered on domain prior w0 (pure numpy).

    Solves: min || y - (b0 + X w) ||^2 + lam * || w - w_prior ||^2 + lam_b * (b0 - b_prior)^2
    """
    p = len(feat_names)
    w_prior = np.array([float(prior_w.get(f, 0.0)) for f in feat_names], dtype=np.float64)
    # Weak regularization on intercept so data quickly calibrates baseline level once n >= 2
    lam_b = max(0.35, lam * 0.15)
    theta_prior = np.concatenate(([float(prior_b0)], w_prior))

    # Adjust prior intercept to match centered features (x - 0.5): b_centered = b0 + 0.5 * sum(w_prior)
    b0_centered = float(prior_b0 + 0.5 * float(np.sum(w_prior)))
    if not samples:
        return {
            "b0": round(b0_centered, 5),
            "weights": {f: round(float(w_prior[i]), 5) for i, f in enumerate(feat_names)},
            "prior_b0": round(b0_centered, 5),
            "prior_weights": {f: round(float(w_prior[i]), 5) for i, f in enumerate(feat_names)},
            "sigma": round(float(prior_sigma), 4),
            "n_samples": 0,
            "lam": float(lam),
            "mode": mode,
        }

    # Center feature matrix around 0.5 so intercept represents a mid-quality video
    X = np.array([[1.0] + [float(s[0].get(f, 0.5)) - 0.5 for f in feat_names] for s in samples], dtype=np.float64)
    y = np.array([_transform_y(s[1], mode) for s in samples], dtype=np.float64)
    if not (np.all(np.isfinite(X)) and np.all(np.isfinite(y))):
        raise ValueError("训练样本含 NaN/Inf，已中止拟合")
    X = np.clip(X, -10.0, 10.0)
    y = np.clip(y, -1e6, 1e6)

    theta_p_c = theta_prior.copy()
    theta_p_c[0] = b0_centered

    reg = np.diag([max(float(lam_b), 1e-6)] + [max(float(lam), 1e-6)] * p)
    with np.errstate(divide="ignore", over="ignore", invalid="ignore"):
        A = X.T @ X + reg
        rhs = X.T @ y + reg @ theta_p_c
    if not (np.all(np.isfinite(A)) and np.all(np.isfinite(rhs))):
        theta = theta_p_c.copy()
    else:
        try:
            theta = np.linalg.solve(A, rhs)
        except np.linalg.LinAlgError:
            theta, *_ = np.linalg.lstsq(A, rhs, rcond=None)
        if not np.all(np.isfinite(theta)):
            theta = theta_p_c.copy()

    # Posterior residual std with conservative small-sample shrinkage toward prior_sigma
    with np.errstate(divide="ignore", over="ignore", invalid="ignore"):
        preds = X @ theta
    if not np.all(np.isfinite(preds)):
        preds = np.full_like(y, float(b0_centered))
    resid = y - preds
    n = len(samples)
    if n >= 3:
        emp_sig = float(np.sqrt(np.sum(resid ** 2) / max(1.0, n - 1.5)))
        # Blend empirical residual std with prior_sigma (weight grows with n)
        alpha = min(0.85, n / (n + 5.0))
        sig = (1.0 - alpha) * float(prior_sigma) + alpha * max(0.18 if mode == "log" else 0.8, emp_sig)
    elif n == 2:
        emp_sig = float(np.std(resid))
        sig = 0.72 * float(prior_sigma) + 0.28 * max(0.25 if mode == "log" else 1.0, emp_sig)
    else:
        sig = float(prior_sigma)

    return {
        "b0": round(float(theta[0]), 5),
        "weights": {f: round(float(theta[i + 1]), 5) for i, f in enumerate(feat_names)},
        "prior_b0": round(float(theta_p_c[0]), 5),
        "prior_weights": {f: round(float(w_prior[i]), 5) for i, f in enumerate(feat_names)},
        "sigma": round(float(sig), 4),
        "n_samples": n,
        "lam": float(lam),
        "mode": mode,
    }


def predict_target(tm: Dict[str, Any], features: Dict[str, float], cmin: float, cmax: float) -> Dict[str, Any]:
    b0 = float(tm["b0"])
    weights = tm["weights"]
    mode = tm["mode"]
    sig = float(tm["sigma"])
    # Slightly widen interval for small sample size
    n = int(tm.get("n_samples") or 0)
    z80 = 0.842 * (1.0 + 0.35 / math.sqrt(max(1.0, n + 1.0)))

    mu = b0
    contribs: List[Tuple[str, float]] = []
    for f, w in weights.items():
        x_c = float(features.get(f, 0.5)) - 0.5
        c = float(w) * x_c
        mu += c
        contribs.append((f, c))

    p50 = _inv_transform_y(mu, mode, cmin, cmax)
    p20 = _inv_transform_y(mu - z80 * sig, mode, cmin, cmax)
    p80 = _inv_transform_y(mu + z80 * sig, mode, cmin, cmax)

    if mode == "log":
        p50_r, p20_r, p80_r = int(round(p50)), int(round(p20)), int(round(p80))
    else:
        p50_r, p20_r, p80_r = round(p50, 1), round(p20, 1), round(p80, 1)

    contribs.sort(key=lambda t: abs(t[1]), reverse=True)
    return {
        "p20": p20_r,
        "p50": p50_r,
        "p80": p80_r,
        "mu_t": round(float(mu), 4),
        "sigma_t": round(float(sig), 4),
        "top_factors": [
            {"feature": f, "label": FEATURE_LABELS.get(f, f), "impact": round(float(c), 3)}
            for f, c in contribs[:4] if abs(c) >= 0.03
        ],
    }


def _fit_nn_target_model(
    samples: List[Tuple[Dict[str, float], float]],
    feat_names: List[str],
    prior_b0: float,
    prior_sigma: float,
    lam: float = 3.0,
    mode: str = "log",
    non_negative: bool = True,
    huber_delta: Optional[float] = None,
    raw_y: bool = False,
    stage: str = "direct",
    primary_key: str = "",
) -> Dict[str, Any]:
    """Standardized Non-Negative (optional Huber IRLS) Ridge Regression (zero-centered slopes).

    Eliminates foreign-account prior bias and prevents small-sample collinearity sign-flipping
    on positive content-quality features. Strictly fit inside each CV fold.
    """
    p = len(feat_names)
    n = len(samples)
    if n == 0:
        return {
            "b0": round(float(prior_b0), 5),
            "weights": {f: 0.0 for f in feat_names},
            "prior_b0": round(float(prior_b0), 5),
            "prior_weights": {f: 0.0 for f in feat_names},
            "sigma": round(float(prior_sigma), 4),
            "n_samples": 0,
            "lam": float(lam),
            "mode": mode,
            "stage": stage,
            **({"primary_key": primary_key} if primary_key else {}),
        }

    X_raw = np.array([[float(s[0].get(f, 0.5)) for f in feat_names] for s in samples], dtype=np.float64)
    y = np.array([float(s[1]) if raw_y else _transform_y(s[1], mode) for s in samples], dtype=np.float64)
    if not (np.all(np.isfinite(X_raw)) and np.all(np.isfinite(y))):
        raise ValueError("训练样本含 NaN/Inf，已中止拟合")
    y = np.clip(y, -1e6, 1e6)

    if n < 2:
        b0_val = float(y[0]) if n == 1 else float(prior_b0)
        return {
            "b0": round(b0_val, 5),
            "weights": {f: 0.0 for f in feat_names},
            "prior_b0": round(float(prior_b0), 5),
            "prior_weights": {f: 0.0 for f in feat_names},
            "sigma": round(float(prior_sigma), 4),
            "n_samples": n,
            "lam": float(lam),
            "mode": mode,
            "stage": stage,
            **({"primary_key": primary_key} if primary_key else {}),
        }

    mu = X_raw.mean(axis=0)
    sd = X_raw.std(axis=0)
    sd = np.where(sd < 1e-4, 1.0, sd)
    Xs = np.clip((X_raw - mu) / sd, -10.0, 10.0)

    sw = np.ones(n, dtype=np.float64)
    b0 = float(np.median(y))
    w = np.zeros(p, dtype=np.float64)
    n_outer = 6 if (huber_delta and huber_delta > 0) else 1
    n_cd = 25
    lam_eff = max(float(lam), 1e-4)

    for _ in range(n_outer):
        sw_sum = max(1e-9, float(np.sum(sw)))
        # Center X and y under sample weights so intercept b0 is eliminated analytically during CD
        x_bar = (sw @ Xs) / sw_sum
        y_bar = float(np.dot(sw, y)) / sw_sum
        Xc = Xs - x_bar
        yc = y - y_bar
        Xcw = Xc * sw[:, None]
        G = Xcw.T @ Xc
        c_vec = Xcw.T @ yc
        diag_G = np.diag(G) + lam_eff

        if not non_negative:
            A = G + np.diag(np.full(p, lam_eff))
            try:
                w = np.linalg.solve(A, c_vec)
            except np.linalg.LinAlgError:
                w, *_ = np.linalg.lstsq(A, c_vec, rcond=None)
        else:
            for _ in range(n_cd):
                max_chg = 0.0
                for j in range(p):
                    old_wj = w[j]
                    num = float(c_vec[j] - (np.dot(G[j], w) - G[j, j] * old_wj))
                    wj = num / float(diag_G[j]) if diag_G[j] > 1e-9 else 0.0
                    if wj < 0.0:
                        wj = 0.0
                    chg = abs(wj - old_wj)
                    if chg > max_chg:
                        max_chg = chg
                    w[j] = wj
                if max_chg < 1e-5:
                    break
        b0 = float(y_bar - np.dot(x_bar, w))
        if huber_delta and huber_delta > 0:
            resid_abs = np.abs(y - (b0 + Xs @ w))
            sw = np.where(resid_abs <= huber_delta, 1.0, huber_delta / np.maximum(resid_abs, 1e-6))

    w_orig = w / sd
    b0_orig = float(b0 + np.sum(w_orig * (0.5 - mu)))
    resid = y - (b0 + Xs @ w)
    if n >= 3:
        emp_sig = float(np.sqrt(np.sum(sw * (resid ** 2)) / max(1.0, float(np.sum(sw)) - 1.5)))
        alpha = min(0.85, n / (n + 5.0))
        min_sig = 0.18 if (mode == "log" or raw_y) else 0.8
        sig = (1.0 - alpha) * float(prior_sigma) + alpha * max(min_sig, emp_sig)
    else:
        emp_sig = float(np.std(resid))
        sig = 0.72 * float(prior_sigma) + 0.28 * max(0.25 if (mode == "log" or raw_y) else 1.0, emp_sig)

    return {
        "b0": round(b0_orig, 5),
        "weights": {f: round(float(w_orig[i]), 5) for i, f in enumerate(feat_names)},
        "prior_b0": round(float(prior_b0), 5),
        "prior_weights": {f: 0.0 for f in feat_names},
        "sigma": round(float(sig), 4),
        "n_samples": n,
        "lam": float(lam_eff),
        "mode": mode,
        "stage": stage,
        **({"primary_key": primary_key} if primary_key else {}),
    }


def fit_full_model(
    train_items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]],
    feat_names: List[str],
    lam: float,
    prior_profile: str,
    version: str,
    public_priors: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    priors = _make_prior(prior_profile, public_priors=public_priors)
    is_nn = str(prior_profile or "").startswith(("v1_nn", "v2_nn"))
    use_two_stage = str(prior_profile or "").endswith("_2stage")
    models: Dict[str, Dict[str, Any]] = {}
    for plat in PLATFORMS:
        models[plat] = {}
        prim_key = "views" if plat == "xhs" else "plays"
        for tkey, db_col, mode, cmin, cmax, lbl in TARGET_SPECS[plat]:
            b0, wmap, sig = priors[plat][tkey]
            # Extract mature training pairs for this platform & target
            is_ratio_target = bool(use_two_stage and mode == "log" and tkey in ("likes", "favs", "fans"))
            pairs: List[Tuple[Dict[str, float], float]] = []
            for vid, feats, acts in train_items:
                pinfo = acts.get(plat)
                if not pinfo or not pinfo.get("mature_72h"):
                    continue
                val = (pinfo.get("h72") or {}).get(tkey)
                if val is None:
                    continue
                if is_ratio_target:
                    pv = (pinfo.get("h72") or {}).get(prim_key)
                    if pv is None:
                        continue
                    ratio_y = math.log1p(max(0.0, float(val))) - math.log1p(max(0.0, float(pv)))
                    pairs.append((feats, ratio_y))
                else:
                    pairs.append((feats, float(val)))

            if is_nn:
                # Platform-adaptive regularization & robust loss for v1_nn_* profiles
                plat_lam = float(lam)
                h_delta: Optional[float] = None
                if prior_profile == "v1_nn_huber":
                    h_delta = 0.9 if (mode == "log" or is_ratio_target) else 8.0
                elif prior_profile in ("v1_nn_adaptive", "v1_nn_adaptive_2stage"):
                    if plat == "xhs":
                        plat_lam = float(lam)
                        h_delta = 0.9 if (mode == "log" or is_ratio_target) else 8.0
                    elif plat == "dy":
                        plat_lam = max(float(lam) * 8.0, 25.0)
                        h_delta = None
                    else:
                        plat_lam = max(float(lam) * 8.0, 25.0)
                        h_delta = None
                elif prior_profile == "v2_nn_balanced_2stage":
                    if plat == "xhs":
                        plat_lam = float(lam)
                        h_delta = 0.9 if (mode == "log" or is_ratio_target) else 8.0
                    elif plat == "dy":
                        plat_lam = max(float(lam) * 1.8, 3.5)
                        h_delta = 1.2 if (mode == "log" or is_ratio_target) else 8.0
                    else:
                        plat_lam = max(float(lam) * 6.0, 18.0)
                        h_delta = None
                elif prior_profile == "v2_nn_huber_2stage":
                    if plat == "xhs":
                        plat_lam = float(lam)
                        h_delta = 0.85 if (mode == "log" or is_ratio_target) else 8.0
                    elif plat == "dy":
                        plat_lam = max(float(lam) * 1.2, 2.5)
                        h_delta = 1.0 if (mode == "log" or is_ratio_target) else 8.0
                    else:
                        plat_lam = max(float(lam) * 6.0, 18.0)
                        h_delta = None
                if is_ratio_target:
                    plat_lam = plat_lam * 2.0
                non_neg = (not is_ratio_target) and (tkey not in ("exit2s_pct", "exit3s_pct"))
                prior_b0_eff = -2.8 if is_ratio_target else b0
                prior_sig_eff = 0.55 if is_ratio_target else sig
                models[plat][tkey] = _fit_nn_target_model(
                    pairs, feat_names, prior_b0_eff, prior_sig_eff,
                    lam=plat_lam, mode=mode, non_negative=non_neg,
                    huber_delta=h_delta, raw_y=is_ratio_target,
                    stage="ratio_of_primary" if is_ratio_target else "direct",
                    primary_key=prim_key if is_ratio_target else "",
                )
            else:
                models[plat][tkey] = fit_target_model(pairs, feat_names, b0, wmap, sig, lam=lam, mode=mode)
    return {
        "version": version,
        "updated_at": now_iso(),
        "features": list(feat_names),
        "lam": float(lam),
        "prior_profile": prior_profile,
        "n_train_videos": len(train_items),
        "trained_video_ids": [x[0] for x in train_items],
        "platforms": models,
    }


def predict_all_platforms(model: Dict[str, Any], features: Dict[str, float]) -> Dict[str, Dict[str, Any]]:
    preds: Dict[str, Dict[str, Any]] = {}
    for plat in PLATFORMS:
        preds[plat] = {}
        for tkey, db_col, mode, cmin, cmax, lbl in TARGET_SPECS[plat]:
            tm = model["platforms"][plat][tkey]
            if tm.get("stage") == "ratio_of_primary":
                prim_k = tm.get("primary_key") or ("views" if plat == "xhs" else "plays")
                prim_pr = preds[plat].get(prim_k)
                if prim_pr is not None:
                    b0 = float(tm["b0"])
                    weights = tm["weights"]
                    sig_r = float(tm["sigma"])
                    n = int(tm.get("n_samples") or 0)
                    z80 = 0.842 * (1.0 + 0.35 / math.sqrt(max(1.0, n + 1.0)))
                    mu_r = b0
                    contribs: List[Tuple[str, float]] = []
                    for f, w in weights.items():
                        c = float(w) * (float(features.get(f, 0.5)) - 0.5)
                        mu_r += c
                        contribs.append((f, c))
                    mu = float(prim_pr["mu_t"]) + mu_r
                    sig = math.hypot(float(prim_pr["sigma_t"]) * 0.7, sig_r)
                    p50 = int(round(_inv_transform_y(mu, "log", cmin, cmax)))
                    p20 = int(round(_inv_transform_y(mu - z80 * sig, "log", cmin, cmax)))
                    p80 = int(round(_inv_transform_y(mu + z80 * sig, "log", cmin, cmax)))
                    contribs.sort(key=lambda t: abs(t[1]), reverse=True)
                    preds[plat][tkey] = {
                        "p20": p20,
                        "p50": p50,
                        "p80": p80,
                        "mu_t": round(mu, 4),
                        "sigma_t": round(sig, 4),
                        "top_factors": [
                            {"feature": f, "label": FEATURE_LABELS.get(f, f), "impact": round(float(c), 3)}
                            for f, c in contribs[:4] if abs(c) >= 0.03
                        ],
                    }
                    continue
            preds[plat][tkey] = predict_target(tm, features, cmin, cmax)
    return preds


# ---------------- Honest Evaluation Metrics ----------------

def _spearman(xs: List[float], ys: List[float]) -> Optional[float]:
    n = len(xs)
    if n < 3:
        return None
    def rank(arr: List[float]) -> List[float]:
        idx = sorted(range(n), key=lambda i: arr[i])
        r = [0.0] * n
        i = 0
        while i < n:
            j = i
            while j + 1 < n and arr[idx[j + 1]] == arr[idx[i]]:
                j += 1
            avg = (i + j) / 2.0 + 1.0
            for k in range(i, j + 1):
                r[idx[k]] = avg
            i = j + 1
        return r
    rx, ry = rank(xs), rank(ys)
    mx, my = sum(rx) / n, sum(ry) / n
    num = sum((rx[i] - mx) * (ry[i] - my) for i in range(n))
    dx = math.sqrt(sum((rx[i] - mx) ** 2 for i in range(n)))
    dy = math.sqrt(sum((ry[i] - my) ** 2 for i in range(n)))
    if dx == 0 or dy == 0:
        return None
    return round(num / (dx * dy), 3)


def _hit_bounds(p50: float, tkey: str) -> Tuple[float, float]:
    """Strict ±30% hit standard; for small fan counts (<=5), allow ±1 fan buffer."""
    p = max(0.0, float(p50))
    lo = p * 0.70
    hi = p * 1.30
    if tkey == "fans" and p <= 5.0:
        lo = min(lo, max(0.0, p - 1.0))
        hi = max(hi, p + 1.0)
    return lo, hi


def _hit_status(p50: float, act: float, tkey: str) -> str:
    lo, hi = _hit_bounds(p50, tkey)
    a = float(act)
    if lo <= a <= hi:
        return "hit"
    return "above" if a > hi else "below"


def _eval_records(records: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Compute honest error metrics across predictions vs actuals (±30% hit standard)."""
    summary: Dict[str, Any] = {}
    all_log_err: List[float] = []
    all_hit_band: List[int] = []
    all_smape: List[float] = []

    for plat in PLATFORMS:
        primary_key = "views" if plat == "xhs" else "plays"
        p_errs: List[float] = []
        p_log_errs: List[float] = []
        p_hits: List[int] = []
        p_within_2x: List[int] = []
        p_preds: List[float] = []
        p_acts: List[float] = []
        for rec in records:
            pr = ((rec.get("predictions") or {}).get(plat) or {}).get(primary_key)
            ac = ((rec.get("actuals") or {}).get(plat) or {}).get(primary_key)
            if not pr or ac is None:
                continue
            p50 = float(pr["p50"])
            act = float(ac)
            le = abs(math.log1p(max(0.0, p50)) - math.log1p(max(0.0, act)))
            sm = abs(p50 - act) / ((abs(p50) + abs(act)) / 2.0 + 1e-6)
            hit = 1 if _hit_status(p50, act, primary_key) == "hit" else 0
            w2x = 1 if (max(0.0, act) + 1.0) / (max(0.0, p50) + 1.0) <= 2.0 and (max(0.0, p50) + 1.0) / (max(0.0, act) + 1.0) <= 2.0 else 0
            p_errs.append(sm)
            p_log_errs.append(le)
            p_hits.append(hit)
            p_within_2x.append(w2x)
            p_preds.append(p50)
            p_acts.append(act)
            if plat == "xhs":
                all_log_err.append(le)
                all_hit_band.append(hit)
                all_smape.append(sm)
        if p_acts:
            summary[plat] = {
                "n": len(p_acts),
                "mdape_pct": round(float(np.median(p_errs)) * 100, 1),
                "log_mae": round(float(np.mean(p_log_errs)), 3),
                "band_hit_pct": round(float(np.mean(p_hits)) * 100, 1),
                "within_2x_pct": round(float(np.mean(p_within_2x)) * 100, 1),
                "spearman_rho": _spearman(p_preds, p_acts),
                "acc_score": round(max(0.0, 100.0 - float(np.median(p_errs)) * 100), 1),
            }
    # Compute detailed stats (including ±30% hit & mdape) for core & secondary targets
    def _sub_stats(plat_key: str, tkey: str) -> Dict[str, Any]:
        ps, acs, hits, errs, log_es = [], [], [], [], []
        is_log = any(tk == tkey and mode == "log" for tk, _, mode, _, _, _ in TARGET_SPECS.get(plat_key, []))
        for rec in records:
            pr = ((rec.get("predictions") or {}).get(plat_key) or {}).get(tkey)
            ac = ((rec.get("actuals") or {}).get(plat_key) or {}).get(tkey)
            if pr and ac is not None:
                p50 = float(pr["p50"])
                act = float(ac)
                ps.append(p50)
                acs.append(act)
                hits.append(1 if _hit_status(p50, act, tkey) == "hit" else 0)
                errs.append(abs(p50 - act) / ((abs(p50) + abs(act)) / 2.0 + 1e-6))
                if is_log:
                    log_es.append(abs(math.log1p(max(0.0, p50)) - math.log1p(max(0.0, act))))
        if not ps:
            return {"n": 0, "mae": None, "rho": None, "band_hit_pct": None, "mdape_pct": None, "log_mae": None}
        return {
            "n": len(ps),
            "mae": round(float(np.mean([abs(p - a) for p, a in zip(ps, acs)])), 2),
            "rho": _spearman(ps, acs),
            "band_hit_pct": round(float(np.mean(hits)) * 100, 1),
            "mdape_pct": round(float(np.median(errs)) * 100, 1),
            "log_mae": round(float(np.mean(log_es)), 3) if log_es else None,
        }

    sub_metrics: Dict[str, Dict[str, Any]] = {}
    for pk, tks in (
        ("xhs", ("views", "likes", "favs", "fans", "ctr_pct", "exit2s_pct", "finish5s_pct", "inter_pct")),
        ("wx", ("plays", "likes", "fans", "spread_pct", "comp_pct")),
        ("dy", ("plays", "likes", "fans", "exit2s_pct", "finish5s_pct")),
        ("bili", ("plays", "likes", "exit3s_pct", "comp_pct")),
    ):
        sub_metrics[pk] = {tk: _sub_stats(pk, tk) for tk in tks}

    for pk in ("xhs", "wx", "dy", "bili"):
        if pk in summary:
            lk = sub_metrics[pk]["likes"]
            summary[pk]["likes_band_hit_pct"] = lk["band_hit_pct"]
            summary[pk]["likes_mdape_pct"] = lk["mdape_pct"]
            summary[pk]["likes_mae"] = lk["mae"]
            summary[pk]["likes_rho"] = lk["rho"]
            if "fans" in sub_metrics[pk]:
                fn = sub_metrics[pk]["fans"]
                summary[pk]["fans_band_hit_pct"] = fn["band_hit_pct"]
                summary[pk]["fans_mae"] = fn["mae"]
                summary[pk]["fans_rho"] = fn["rho"]
    if "xhs" in summary:
        summary["xhs"]["ctr_mae_pp"] = sub_metrics["xhs"]["ctr_pct"]["mae"]
        summary["xhs"]["ctr_rho"] = sub_metrics["xhs"]["ctr_pct"]["rho"]
        summary["xhs"]["inter_mae_pp"] = sub_metrics["xhs"]["inter_pct"]["mae"]
        summary["xhs"]["inter_rho"] = sub_metrics["xhs"]["inter_pct"]["rho"]
        summary["xhs"]["finish5s_mae_pp"] = sub_metrics["xhs"]["finish5s_pct"]["mae"]
        summary["xhs"]["finish5s_rho"] = sub_metrics["xhs"]["finish5s_pct"]["rho"]
    if "wx" in summary:
        summary["wx"]["spread_rho"] = sub_metrics["wx"]["spread_pct"]["rho"]

    overall = {
        "xhs_n": len(all_log_err),
        "xhs_log_mae": round(float(np.mean(all_log_err)), 3) if all_log_err else None,
        "xhs_mdape_pct": round(float(np.median(all_smape)) * 100, 1) if all_smape else None,
        "xhs_band_hit_pct": round(float(np.mean(all_hit_band)) * 100, 1) if all_hit_band else None,
    }
    return {"by_platform": summary, "sub_metrics": sub_metrics, "overall": overall}


def _composite_oos_loss(eval_res: Dict[str, Any]) -> float:
    """Weighted OOS loss focused directly on boss's 3 core metrics: 播放数 / 点赞数 / 涨粉数."""
    sm = eval_res.get("sub_metrics") or {}
    specs = [
        ("xhs", "views", 0.25),
        ("xhs", "likes", 0.16),
        ("xhs", "fans", 0.14),
        ("wx", "plays", 0.10),
        ("wx", "likes", 0.06),
        ("wx", "fans", 0.07),
        ("dy", "plays", 0.08),
        ("dy", "likes", 0.04),
        ("dy", "fans", 0.04),
        ("bili", "plays", 0.04),
        ("bili", "likes", 0.02),
    ]
    terms: List[Tuple[float, float]] = []
    for plat, tk, w in specs:
        lm = ((sm.get(plat) or {}).get(tk) or {}).get("log_mae")
        if lm is not None:
            terms.append((w, float(lm)))
    den = sum(w for w, _ in terms)
    return round(sum(w * v for w, v in terms) / den, 4) if den > 0 else 9.99


# ---------------- Multi-Track Training & Evolution Ratchet ----------------

def _video_num(vid: str) -> int:
    m = re.search(r"\d+", str(vid or ""))
    return int(m.group(0)) if m else 0


def run_walk_forward(items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]], feat_names: List[str], lam: float, prior_profile: str, public_priors: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Track A: Zero-shot v0 -> predict视频1 blind -> reveal -> update v1 -> ... -> 视频N."""
    ordered = sorted(items, key=lambda x: _video_num(x[0]))
    steps: List[Dict[str, Any]] = []
    seen: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]] = []
    for idx, (vid, feats, acts) in enumerate(ordered):
        ver = f"v{idx}"
        mdl = fit_full_model(seen, feat_names, lam=lam, prior_profile=prior_profile, version=ver, public_priors=public_priors)
        preds = predict_all_platforms(mdl, feats)
        actuals_pack = {
            plat: (acts[plat]["h72"] if acts.get(plat) and acts[plat].get("mature_72h") else None)
            for plat in PLATFORMS
        }
        actuals_pack = {k: v for k, v in actuals_pack.items() if v is not None}
        steps.append({
            "video_id": vid,
            "model_version": ver,
            "trained_on": [x[0] for x in seen],
            "predictions": preds,
            "actuals": actuals_pack,
            "has_mature_xhs": bool((acts.get("xhs") or {}).get("mature_72h")),
        })
        seen.append((vid, feats, acts))
    metrics_out = _eval_records(steps)
    return {"steps": steps, "metrics": metrics_out, "oos_loss": _composite_oos_loss(metrics_out)}


def run_loo_cv(items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]], feat_names: List[str], lam: float, prior_profile: str, public_priors: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Track B: Strict Leave-One-Out CV. Predict each video using ONLY the other N-1 videos."""
    ordered = sorted(items, key=lambda x: _video_num(x[0]))
    records: List[Dict[str, Any]] = []
    for i, (vid, feats, acts) in enumerate(ordered):
        train_split = [x for j, x in enumerate(ordered) if j != i]
        mdl = fit_full_model(train_split, feat_names, lam=lam, prior_profile=prior_profile, version="loo", public_priors=public_priors)
        preds = predict_all_platforms(mdl, feats)
        actuals_pack = {
            plat: (acts[plat]["h72"] if acts.get(plat) and acts[plat].get("mature_72h") else None)
            for plat in PLATFORMS
        }
        actuals_pack = {k: v for k, v in actuals_pack.items() if v is not None}
        records.append({
            "video_id": vid,
            "model_version": f"LOO-{len(train_split)}",
            "trained_on": [x[0] for x in train_split],
            "predictions": preds,
            "actuals": actuals_pack,
        })
    metrics_out = _eval_records(records)
    return {"records": records, "metrics": metrics_out, "oos_loss": _composite_oos_loss(metrics_out)}


def run_in_sample(items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]], feat_names: List[str], lam: float, prior_profile: str, public_priors: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Track C: In-sample fit (EXPLICITLY labeled as overfitting ceiling, NEVER true accuracy)."""
    ordered = sorted(items, key=lambda x: _video_num(x[0]))
    mdl = fit_full_model(ordered, feat_names, lam=lam, prior_profile=prior_profile, version="in-sample", public_priors=public_priors)
    records = []
    for vid, feats, acts in ordered:
        preds = predict_all_platforms(mdl, feats)
        actuals_pack = {
            plat: (acts[plat]["h72"] if acts.get(plat) and acts[plat].get("mature_72h") else None)
            for plat in PLATFORMS
        }
        actuals_pack = {k: v for k, v in actuals_pack.items() if v is not None}
        records.append({"video_id": vid, "predictions": preds, "actuals": actuals_pack})
    metrics_out = _eval_records(records)
    return {"metrics": metrics_out, "in_sample_loss": _composite_oos_loss(metrics_out)}


def _next_version(prev_ver: str, bump_kind: str = "patch", mature_xhs_cnt: int = 0) -> str:
    """3-part semantic model version: vMAJOR.MINOR.PATCH.
    - patch: daily 72h gentle incremental fit (locked subset/lam) -> v16.0.0 -> v16.0.1
    - minor: full R1-R12 re-screen (auto n>=20 or manual) -> v16.0.1 -> v16.1.0
    - major: architecture/feature-space change -> v16.1.0 -> v17.0.0
    """
    m = re.match(r"^v(\d+)(?:\.(\d+))?(?:\.(\d+))?$", str(prev_ver or "").strip())
    if m:
        major = int(m.group(1))
        if m.group(3) is not None:
            minor, patch = int(m.group(2)), int(m.group(3))
        else:
            # Legacy 2-part (v16.1) or 1-part (v16)
            minor, patch = 0, (int(m.group(2)) if m.group(2) is not None else 0)
    else:
        major, minor, patch = max(1, mature_xhs_cnt), 0, 0
    if bump_kind == "patch":
        return f"v{major}.{minor}.{patch + 1}"
    if bump_kind == "minor":
        return f"v{major}.{minor + 1}.0"
    return f"v{major + 1}.0.0"


def _save_model_snapshot(pdir: Path, model: Dict[str, Any], keep: int = 20) -> Optional[Path]:
    ver = str(model.get("version") or "").strip()
    if not ver or not model.get("platforms"):
        return None
    hdir = pdir / "history"
    hdir.mkdir(parents=True, exist_ok=True)
    snap_p = hdir / f"model_{ver}.json"
    _save_json(snap_p, model)
    snaps = sorted(hdir.glob("model_v*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old_p in snaps[keep:]:
        try:
            old_p.unlink()
        except OSError:
            pass
    return snap_p


def run_incremental_training(data_root: Path) -> Dict[str, Any]:
    """Gentle 72h incremental fit: LOCKS subset, lam, and prior_profile (NO R1-R12 sweep!).

    Bumps patch version (v15 -> v15.1), archives previous model_state into prediction/history/,
    skips any platform excluded via video_registry.json `platform_anomalies`, and NEVER overwrites
    locked pre-publish predictions.
    """
    pdir = pred_dir(data_root)
    prev_model = _load_json(pdir / "model_state.json", {})
    if not prev_model.get("platforms"):
        return run_full_training_experiment(data_root, bump_version=False, refresh_prospective=False)

    feat_store = _load_json(pdir / "features.json", {})
    pub_priors = _load_json(pdir / "public_priors.json", {})
    actuals_all = load_actuals_by_video(data_root, target_hours=72.0)

    train_items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]] = []
    for vid, fdoc in sorted(feat_store.items(), key=lambda kv: _video_num(kv[0])):
        acts = actuals_all.get(vid) or {}
        if any((acts.get(p) or {}).get("mature_72h") for p in PLATFORMS):
            train_items.append((vid, fdoc["features"], acts))

    sname = str(prev_model.get("selected_subset") or "visual_core_7")
    fnames = list(prev_model.get("features") or FEATURE_SUBSETS.get(sname) or FEATURE_NAMES)
    lam = float(prev_model.get("lam") or 3.0)
    pprof = str(prev_model.get("prior_profile") or "v0_general")
    prev_ver = str(prev_model.get("version") or "v0")
    mature_xhs_cnt = sum(1 for _, _, a in train_items if (a.get("xhs") or {}).get("mature_72h"))

    _save_model_snapshot(pdir, prev_model)
    ver = _next_version(prev_ver, bump_kind="patch", mature_xhs_cnt=mature_xhs_cnt)

    final_model = fit_full_model(train_items, fnames, lam, pprof, version=ver, public_priors=pub_priors)
    final_model["selected_subset"] = sname
    final_model["train_mode"] = "incremental_72h"
    final_model["prev_version"] = prev_ver
    final_model["calibrated_data_sig"] = _mature_data_sig(actuals_all)
    final_model["metrics_summary"] = {
        **(prev_model.get("metrics_summary") or {}),
        "calibrated_xhs_count": mature_xhs_cnt,
        "mature_video_count": len(train_items),
        "incremental_from": prev_ver,
    }
    _save_json(pdir / "model_state.json", final_model)
    return {"model": final_model, "report": {"winner": {"subset": sname, "features": fnames, "lam": lam, "prior_profile": pprof}}}


def run_full_training_experiment(data_root: Path, bump_version: bool = False, refresh_prospective: bool = False) -> Dict[str, Any]:
    """Run all 3 tracks + multi-round LOO-CV ratchet, save model_state/training_report/predictions."""
    pdir = pred_dir(data_root)
    feat_store = _load_json(pdir / "features.json", {})
    pub_priors = _load_json(pdir / "public_priors.json", {})
    actuals_all = load_actuals_by_video(data_root, target_hours=72.0)

    # Mature training pool: videos with at least one mature platform (~>=44h)
    train_items: List[Tuple[str, Dict[str, float], Dict[str, Dict[str, Any]]]] = []
    for vid, fdoc in sorted(feat_store.items(), key=lambda kv: _video_num(kv[0])):
        acts = actuals_all.get(vid) or {}
        if any((acts.get(p) or {}).get("mature_72h") for p in PLATFORMS):
            train_items.append((vid, fdoc["features"], acts))

    # Multi-round LOO-CV Ratchet (KEEP only if OOS loss improves!)
    candidates = [
        ("R1", "all_12", 5.0, "v0_general", "零样本先验基线(12特征)"),
        ("R2", "all_12", 2.5, "v0_general", "适度拟合(12特征·λ=2.5)"),
        ("R3", "core_8", 3.5, "v0_general", "精简8核心特征(λ=3.5)"),
        ("R4", "visual_core_7", 3.0, "v0_general", "视觉+钩子7特征(λ=3.0)"),
        ("R5", "minimal_5", 2.5, "v0_balanced_low_var", "极简5特征+低方差先验"),
        ("R6", "growth_6", 3.0, "v0_hook_heavy", "高纯增长6特征+强钩子先验"),
        ("R7", "content_13_nn", 3.0, "v1_nn_ridge", "非负标准化13特征(λ=3.0)"),
        ("R8", "content_11_clean", 3.0, "v1_nn_ridge", "非负去冗余11特征(λ=3.0)"),
        ("R9", "content_11_clean", 3.0, "v1_nn_huber", "非负Huber抗离群11特征(λ=3.0)"),
        ("R10", "content_13_nn", 2.5, "v1_nn_adaptive", "平台自适应非负13特征(λ=2.5)"),
        ("R11", "content_11_clean", 3.0, "v1_nn_adaptive", "平台自适应非负11特征(λ=3.0)"),
        ("R12", "content_13_nn", 2.5, "v1_nn_adaptive_2stage", "平台自适应+两阶段转化13特征(λ=2.5)"),
        ("R13", "content_11_clean", 3.0, "v1_nn_adaptive_2stage", "平台自适应+两阶段转化11特征(λ=3.0)"),
        ("R14", "td_focused_9", 2.0, "v1_nn_adaptive_2stage", "MP4物理+TD核心9特征自适应两阶段(λ=2.0)"),
        ("R15", "td_focused_9", 1.5, "v1_nn_adaptive_2stage", "MP4物理+TD核心9特征自适应两阶段(λ=1.5)"),
        ("R16", "td_focused_9", 2.5, "v2_nn_balanced_2stage", "MP4物理+TD核心9特征均衡两阶段(λ=2.5)"),
        ("R17", "td_focused_9", 1.5, "v2_nn_huber_2stage", "MP4物理+TD核心9特征Huber两阶段(λ=1.5)"),
        ("R18", "v2_td_monotone_11", 3.0, "v1_nn_adaptive_2stage", "MP4物理+TD单调11特征两阶段(λ=3.0)"),
    ]
    # Also test regularization sweep around best subset
    rounds: List[Dict[str, Any]] = []
    best_cfg: Optional[Tuple[str, List[str], float, str, float]] = None
    best_eval: Optional[Tuple[Dict[str, Any], Dict[str, Any]]] = None
    best_loss = 999.0

    def _eval_and_record(rid, sname, fnames, lam_v, pprof, desc, use_pub=False):
        nonlocal best_cfg, best_eval, best_loss
        pp = pub_priors if use_pub else None
        loo_r = run_loo_cv(train_items, fnames, lam_v, pprof, public_priors=pp)
        wf_r = run_walk_forward(train_items, fnames, lam_v, pprof, public_priors=pp)
        loss = loo_r["oos_loss"]
        keep = loss < best_loss - 1e-4
        if keep:
            best_loss = loss
            best_cfg = (sname, fnames, lam_v, pprof, loss)
            best_eval = (loo_r, wf_r)
        rounds.append({
            "round": rid,
            "subset": sname,
            "n_features": len(fnames),
            "lam": lam_v,
            "prior_profile": pprof,
            "desc": desc,
            "verdict": "KEEP" if keep else "DISCARD",
            "loo_loss": loss,
            "wf_loss": wf_r["oos_loss"],
            "loo_xhs_mdape": (loo_r["metrics"]["by_platform"].get("xhs") or {}).get("mdape_pct"),
            "loo_xhs_band": (loo_r["metrics"]["by_platform"].get("xhs") or {}).get("band_hit_pct"),
            "loo_xhs_rho": (loo_r["metrics"]["by_platform"].get("xhs") or {}).get("spearman_rho"),
            "wf_xhs_mdape": (wf_r["metrics"]["by_platform"].get("xhs") or {}).get("mdape_pct"),
            "wf_xhs_band": (wf_r["metrics"]["by_platform"].get("xhs") or {}).get("band_hit_pct"),
            "wf_xhs_rho": (wf_r["metrics"]["by_platform"].get("xhs") or {}).get("spearman_rho"),
        })

    for rid, sname, lam, pprof, desc in candidates:
        _eval_and_record(rid, sname, FEATURE_SUBSETS[sname], lam, pprof, desc, use_pub=False)

    assert best_cfg is not None
    b_sname, b_fnames, b_lam, b_prof, _ = best_cfg
    next_r = len(candidates) + 1
    for idx, lam_try in enumerate((1.2, 2.5, 4.0), start=next_r):
        _eval_and_record(f"R{idx}", b_sname, b_fnames, lam_try, b_prof, f"{b_sname}正则细扫(λ={lam_try})", use_pub=False)

    b_sname, b_fnames, b_lam, b_prof, _ = best_cfg
    extra_trials = []
    if pub_priors:
        extra_trials.append((f"R{next_r + 3}", "all_12", FEATURE_SUBSETS["all_12"], 2.5, "v0_public_pretrained", "公域预训练(12特征·λ=2.5)", True))
    for rid, tsname, tfnames, tlam, tprof, tdesc, use_p in extra_trials:
        _eval_and_record(rid, tsname, tfnames, tlam, tprof, tdesc, use_pub=use_p)

    win_sname, win_fnames, win_lam, win_prof, win_loss = best_cfg
    assert best_eval is not None
    final_loo, final_wf = best_eval
    final_ins = run_in_sample(train_items, win_fnames, win_lam, win_prof, public_priors=pub_priors)

    # Version numbering: 3-part semver (minor bump on full re-screen; explicit major for architecture changes)
    prev_model = _load_json(pdir / "model_state.json", {})
    prev_ver = str(prev_model.get("version") or "")
    mature_xhs_cnt = sum(1 for _, _, a in train_items if (a.get("xhs") or {}).get("mature_72h"))
    if prev_model.get("platforms"):
        _save_model_snapshot(pdir, prev_model)
    if bump_version and prev_ver:
        ver = _next_version(prev_ver, bump_kind="minor", mature_xhs_cnt=mature_xhs_cnt)
    else:
        ver = f"v{mature_xhs_cnt}.0.0"

    final_model = fit_full_model(train_items, win_fnames, win_lam, win_prof, version=ver, public_priors=pub_priors)
    final_model["selected_subset"] = win_sname
    final_model["train_mode"] = "full_rescreen"
    if prev_ver:
        final_model["prev_version"] = prev_ver
    final_model["calibrated_data_sig"] = _mature_data_sig(actuals_all)
    final_model["metrics_summary"] = {
        "walk_forward": final_wf["metrics"],
        "loo_cv": final_loo["metrics"],
        "in_sample_ref": final_ins["metrics"],
        "loo_loss": final_loo["oos_loss"],
        "wf_loss": final_wf["oos_loss"],
        "in_sample_loss": final_ins["in_sample_loss"],
        "calibrated_xhs_count": mature_xhs_cnt,
        "mature_video_count": len(train_items),
        "rounds_count": len(rounds),
    }

    report = {
        "generated_at": now_iso(),
        "model_version": ver,
        "winner": {"subset": win_sname, "features": win_fnames, "lam": win_lam, "prior_profile": win_prof, "loo_loss": win_loss},
        "rounds": rounds,
        "walk_forward": final_wf,
        "loo_cv": final_loo,
        "in_sample": final_ins,
    }

    # Rebuild predictions.json:
    # - Already published mature videos store TRUE LOO-CV blind prediction (zero leakage!) + walk-forward snapshot
    # - Prospective/unpublished or immature videos (<44h) keep locked live prediction from final_model
    existing_preds = _load_json(pdir / "predictions.json", {})
    loo_map = {r["video_id"]: r for r in final_loo["records"]}
    wf_map = {r["video_id"]: r for r in final_wf["steps"]}
    new_preds: Dict[str, Any] = {}

    for vid, fdoc in sorted(feat_store.items(), key=lambda kv: _video_num(kv[0])):
        acts = actuals_all.get(vid) or {}
        has_any_mature = any((acts.get(p) or {}).get("mature_72h") for p in PLATFORMS)
        old = existing_preds.get(vid) or {}
        if has_any_mature and vid in loo_map:
            # Backtest display uses strict LOO out-of-sample prediction (never seen!)
            pred_obj = loo_map[vid]["predictions"]
            wf_obj = (wf_map.get(vid) or {}).get("predictions")
            cmp_res = compare_prediction_to_actual(pred_obj, acts)
            new_preds[vid] = {
                "video_id": vid,
                "mode": "oos_loo_backtest",
                "model_version": f"{ver}·LOO",
                "wf_version": (wf_map.get(vid) or {}).get("model_version", ""),
                "locked_at": old.get("locked_at") or now_iso(),
                "calibrated_at": now_iso(),
                "feature_source": fdoc.get("source", ""),
                "predictions": pred_obj,
                "wf_predictions": wf_obj,
                "comparison": cmp_res,
                "actual_summary": _actual_summary(acts),
                "calibrated": True,
            }
        else:
            # Prospective blind prediction (e.g. 视频9 XHS at 22h, 视频10 待发布)
            # Keep already-locked pre-publish prediction intact unless refresh_prospective=True
            if old.get("mode") == "prospective_locked" and old.get("predictions") and not refresh_prospective:
                pred_obj = old["predictions"]
                locked_at = old.get("locked_at") or now_iso()
                mver = old.get("model_version") or ver
            else:
                pred_obj = predict_all_platforms(final_model, fdoc["features"])
                locked_at = now_iso()
                mver = ver
            cmp_res = compare_prediction_to_actual(pred_obj, acts) if acts else {}
            new_preds[vid] = {
                "video_id": vid,
                "mode": "prospective_locked",
                "model_version": mver,
                "locked_at": locked_at,
                "calibrated_at": None,
                "feature_source": fdoc.get("source", ""),
                "predictions": pred_obj,
                "comparison": cmp_res,
                "actual_summary": _actual_summary(acts),
                "calibrated": False,
            }

    _save_json(pdir / "model_state.json", final_model)
    _save_json(pdir / "training_report.json", report)
    _save_json(pdir / "predictions.json", new_preds)
    return {"model": final_model, "report": report, "predictions": new_preds}


def _actual_summary(acts: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    out = {}
    for plat in PLATFORMS:
        pi = acts.get(plat)
        if not pi:
            continue
        row = pi.get("h72") if pi.get("mature_72h") else pi.get("latest")
        if not row:
            continue
        out[plat] = {
            **row,
            "mature_72h": bool(pi.get("mature_72h")),
        }
    return out


def compare_prediction_to_actual(preds: Dict[str, Dict[str, Any]], acts: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for plat in PLATFORMS:
        pi = acts.get(plat)
        if not pi:
            continue
        row = pi.get("h72") if pi.get("mature_72h") else pi.get("latest")
        if not row:
            continue
        mature = bool(pi.get("mature_72h"))
        p_out: Dict[str, Any] = {"mature_72h": mature, "age_hours": round(float(row.get("age_hours") or 0.0), 1), "metrics": {}}
        for tkey, _, mode, _, _, _ in TARGET_SPECS[plat]:
            pr = (preds.get(plat) or {}).get(tkey)
            ac = row.get(tkey)
            if not pr or ac is None:
                continue
            p20, p50, p80 = float(pr["p20"]), float(pr["p50"]), float(pr["p80"])
            act = float(ac)
            if not mature:
                status = "observing"
            else:
                status = _hit_status(p50, act, tkey)
            err_pct = round((p50 - act) / max(1.0, act) * 100, 1) if mode == "log" else round(p50 - act, 1)
            p_out["metrics"][tkey] = {
                "actual": int(act) if mode == "log" else round(act, 1),
                "p50": pr["p50"],
                "p20": pr["p20"],
                "p80": pr["p80"],
                "status": status,
                "diff": err_pct,
                "mode": mode,
            }
        out[plat] = p_out
    return out


# ---------------- Live API Operations ----------------

def predict_episode(
    data_root: Path,
    video_id: str,
    force: bool = False,
    use_llm: bool = True,
    builder: str = "codebuddy",
    overwrite_backtest: bool = False,
) -> Dict[str, Any]:
    """Generate and lock a content-only prediction for one episode."""
    pdir = pred_dir(data_root)
    feat_store = _load_json(pdir / "features.json", {})
    preds_store = _load_json(pdir / "predictions.json", {})
    model = _load_json(pdir / "model_state.json", {})

    if not model or not model.get("platforms"):
        raise ValueError("尚未初始化预测模型，请先运行训练")

    existing_p = preds_store.get(video_id)
    if existing_p and (existing_p.get("calibrated") or existing_p.get("mode") == "oos_loo_backtest") and not overwrite_backtest:
        return existing_p
    if existing_p and existing_p.get("mode") == "prospective_locked" and not force:
        return existing_p

    existing_f = feat_store.get(video_id)
    if not existing_f or force:
        preserve_blind = bool(existing_f and existing_f.get("source") == "blind_visual_semantic" and not overwrite_backtest)
        fdoc = extract_episode_features(
            data_root, video_id,
            use_llm=(use_llm and not preserve_blind),
            builder=builder,
            existing_override=existing_f if preserve_blind else None,
        )
        feat_store[video_id] = fdoc
        _save_json(pdir / "features.json", feat_store)
    else:
        fdoc = existing_f

    pred_obj = predict_all_platforms(model, fdoc["features"])
    acts = load_actuals_by_video(data_root, 72.0).get(video_id) or {}
    entry = {
        "video_id": video_id,
        "mode": "prospective_locked",
        "model_version": model.get("version", "v0"),
        "locked_at": now_iso(),
        "calibrated_at": None,
        "feature_source": fdoc.get("source", ""),
        "predictions": pred_obj,
        "comparison": compare_prediction_to_actual(pred_obj, acts) if acts else {},
        "actual_summary": _actual_summary(acts),
        "calibrated": False,
    }
    preds_store[video_id] = entry
    _save_json(pdir / "predictions.json", preds_store)
    return entry


def _mature_data_sig(actuals_all: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    """Deterministic fingerprint of mature (~>=44h) video metrics used for training."""
    sig: Dict[str, Any] = {}
    for vid in sorted(actuals_all.keys(), key=_video_num):
        acts = actuals_all[vid] or {}
        psig = {}
        for plat in PLATFORMS:
            pi = acts.get(plat)
            if not pi or not pi.get("mature_72h"):
                continue
            r = pi.get("h72") or {}
            spec_keys = [s[0] for s in TARGET_SPECS.get(plat, [])]
            psig[plat] = [r.get("date")] + [r.get(k) for k in spec_keys]
        if psig:
            sig[vid] = psig
    return sig


def auto_calibrate_from_metrics(data_root: Path) -> Dict[str, Any]:
    """Triggered on every metrics refresh (UI schedule, manual collect, or CLI script).

    1. Auto-extracts content-only features for any mature video missing from features.json.
    2. Refreshes live observations (刚发 Xh) for all observing episodes.
    3. Re-runs the full 12-round ratchet whenever any new video matures OR any
       mature video's ~72h snapshot updates (e.g. 46h -> 70h), keeping pre-publish
       locked predictions untouched for audit integrity.
    """
    pdir = pred_dir(data_root)
    preds_store = _load_json(pdir / "predictions.json", {})
    feat_store = _load_json(pdir / "features.json", {})
    prev_model = _load_json(pdir / "model_state.json", {})

    actuals_all = load_actuals_by_video(data_root, target_hours=72.0)
    if not actuals_all:
        return {"status": "skipped", "reason": "no actuals in workbench.db"}
    # Ensure every mature video in workbench.db has content-only features extracted
    newly_featured: List[str] = []
    for vid, acts in sorted(actuals_all.items(), key=lambda kv: _video_num(kv[0])):
        if any((acts.get(p) or {}).get("mature_72h") for p in PLATFORMS) and vid not in feat_store:
            try:
                feat_store[vid] = extract_episode_features(data_root, vid, use_llm=True)
                newly_featured.append(vid)
            except Exception:
                pass
    if newly_featured:
        _save_json(pdir / "features.json", feat_store)

    # Refresh live observation comparisons for existing predictions (write only if changed)
    updated_obs = 0
    obs_changed = False
    for vid, entry in list(preds_store.items()):
        acts = actuals_all.get(vid) or {}
        if not acts:
            continue
        new_sum = _actual_summary(acts)
        new_cmp = compare_prediction_to_actual(entry["predictions"], acts)
        if entry.get("actual_summary") != new_sum or entry.get("comparison") != new_cmp:
            entry["actual_summary"] = new_sum
            entry["comparison"] = new_cmp
            obs_changed = True
        updated_obs += 1
    if preds_store and obs_changed:
        _save_json(pdir / "predictions.json", preds_store)

    cur_sig = _mature_data_sig(actuals_all)
    prev_sig = prev_model.get("calibrated_data_sig")
    # Strict 72h gate for automatic next-day iteration (excludes platform_anomalies automatically)
    ready_72h_vids = sorted(
        {
            vid for vid, acts in actuals_all.items()
            if any(
                (acts.get(p) or {}).get("mature_72h")
                and float(((acts.get(p) or {}).get("latest") or {}).get("age_hours") or 0.0) >= 72.0
                for p in PLATFORMS
            )
        },
        key=_video_num,
    )
    prev_trained = set(prev_model.get("trained_video_ids") or [])
    newly_72h_vids = [v for v in ready_72h_vids if v not in prev_trained]
    changed_vids = sorted(
        {v for v in set(cur_sig) | set(prev_sig or {}) if cur_sig.get(v) != (prev_sig or {}).get(v)},
        key=_video_num,
    )
    # Also trigger if a previously trained video got a newly matured non-anomalous platform past 72h
    new_plat_72h = []
    for vid in ready_72h_vids:
        cur_ps = set((cur_sig.get(vid) or {}).keys())
        prev_ps = set(((prev_sig or {}).get(vid) or {}).keys())
        if cur_ps - prev_ps:
            new_plat_72h.append(vid)

    should_train = (not prev_model.get("platforms")) or bool(newly_72h_vids) or bool(new_plat_72h)
    if should_train:
        n_ready = len(ready_72h_vids)
        if prev_model.get("platforms") and n_ready < 20:
            res = run_incremental_training(data_root)
            tmode = "incremental_72h"
        else:
            res = run_full_training_experiment(data_root, bump_version=bool(prev_model.get("platforms")), refresh_prospective=False)
            tmode = "full_rescreen"
        return {
            "status": "calibrated",
            "train_mode": tmode,
            "newly_72h_videos": newly_72h_vids,
            "new_plat_72h_videos": new_plat_72h,
            "changed_videos": changed_vids,
            "newly_featured": newly_featured,
            "new_version": res["model"]["version"],
            "winner": res["report"]["winner"]["subset"],
            "updated_obs": updated_obs,
        }
    return {"status": "up_to_date", "changed_videos": [], "newly_72h_videos": [], "updated_obs": updated_obs}


def _file_sig(path: Path):
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return (0, 0)


def _compact_predictions(preds: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for vid, entry in preds.items():
        if not isinstance(entry, dict):
            continue
        slim_preds: Dict[str, Any] = {}
        for plat, targets in (entry.get("predictions") or {}).items():
            if not isinstance(targets, dict):
                continue
            sp: Dict[str, Any] = {}
            for mkey, mv in targets.items():
                if not isinstance(mv, dict):
                    continue
                item = {"p20": mv.get("p20"), "p50": mv.get("p50"), "p80": mv.get("p80")}
                if plat == "xhs" and mkey == "views" and mv.get("top_factors"):
                    item["top_factors"] = mv["top_factors"]
                sp[mkey] = item
            slim_preds[plat] = sp
        slim_cmp: Dict[str, Any] = {}
        for plat, cv in (entry.get("comparison") or {}).items():
            if not isinstance(cv, dict):
                continue
            sm: Dict[str, Any] = {}
            for mkey, mval in (cv.get("metrics") or {}).items():
                if isinstance(mval, dict):
                    sm[mkey] = {"actual": mval.get("actual"), "status": mval.get("status")}
            slim_cmp[plat] = {
                "mature_72h": cv.get("mature_72h"),
                "age_hours": cv.get("age_hours"),
                "metrics": sm,
            }
        out[vid] = {
            "mode": entry.get("mode", ""),
            "model_version": entry.get("model_version", ""),
            "locked_at": entry.get("locked_at"),
            "feature_source": entry.get("feature_source", ""),
            "calibrated": bool(entry.get("calibrated")),
            "predictions": slim_preds,
            "comparison": slim_cmp,
        }
    return out


def _compact_metrics_summary(ms: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k in ("loo_loss", "wf_loss"):
        if k in ms:
            out[k] = ms[k]
    for sec in ("walk_forward", "loo_cv"):
        sv = ms.get(sec)
        if isinstance(sv, dict):
            out[sec] = {k: v for k, v in sv.items() if k != "sub_metrics"}
    return out


def _compact_public_pretrain(pub: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not pub or not pub.get("counts"):
        return None
    m5 = pub.get("all_111_meta_5fold") or {}
    slim_m5 = {}
    for rk in ("save_like_ratio", "share_like_ratio", "comment_like_ratio"):
        rv = m5.get(rk)
        if isinstance(rv, dict):
            slim_m5[rk] = {"n": rv.get("n"), "spearman_rho": rv.get("spearman_rho")}
    return {"counts": pub["counts"], "all_111_meta_5fold": slim_m5}


def _compact_rounds(rounds: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    keep = ("round", "subset", "lam", "prior_profile", "verdict", "loo_loss", "loo_xhs_mdape", "loo_xhs_band", "wf_loss")
    return [{k: r[k] for k in keep if k in r} for r in (rounds or []) if isinstance(r, dict)]


def get_ui_payload(data_root: Path, compact: bool = True) -> Dict[str, Any]:
    import paths
    pdir = pred_dir(data_root)
    db_path = paths.metrics_dir(data_root) / "workbench.db"
    if not db_path.is_file():
        db_path = paths.metrics_dir(data_root) / "metrics.db"
    sig = (
        compact,
        _file_sig(pdir / "model_state.json"),
        _file_sig(pdir / "predictions.json"),
        _file_sig(pdir / "features.json"),
        _file_sig(pdir / "training_report.json"),
        _file_sig(pdir / "public_priors.json"),
        _file_sig(db_path),
    )
    cache_key = str(pdir)
    with _UI_CACHE_LOCK:
        cached = _UI_CACHE.get(cache_key)
        if cached and cached[0] == sig:
            return cached[1]

    model = _load_json(pdir / "model_state.json", {})
    preds = _load_json(pdir / "predictions.json", {})
    feats = _load_json(pdir / "features.json", {})
    report = _load_json(pdir / "training_report.json", {})
    pub_priors = _load_json(pdir / "public_priors.json", {})
    if preds:
        actuals_all = load_actuals_by_video(data_root, 72.0)
        for vid, entry in preds.items():
            if not entry.get("calibrated") and vid in actuals_all:
                entry["actual_summary"] = _actual_summary(actuals_all[vid])
                entry["comparison"] = compare_prediction_to_actual(entry["predictions"], actuals_all[vid])
    weight_rows = []
    if model.get("platforms"):
        plats = model.get("platforms") or {}
        xhs_v = ((plats.get("xhs") or {}).get("views") or {}).get("weights") or {}
        xhs_ctr = ((plats.get("xhs") or {}).get("ctr_pct") or {}).get("weights") or {}
        wx_p = ((plats.get("wx") or {}).get("plays") or {}).get("weights") or {}
        dy_p = ((plats.get("dy") or {}).get("plays") or {}).get("weights") or {}
        for f in model.get("features") or []:
            weight_rows.append({
                "feature": f,
                "label": FEATURE_LABELS.get(f, f),
                "xhs_views": xhs_v.get(f, 0.0),
                "xhs_ctr": xhs_ctr.get(f, 0.0),
                "dy_plays": dy_p.get(f, 0.0),
                "wx_plays": wx_p.get(f, 0.0),
            })
        weight_rows.sort(key=lambda r: abs(r["xhs_views"]), reverse=True)

    ms = model.get("metrics_summary") or {}
    payload: Dict[str, Any] = {
        "ready": bool(model.get("platforms")),
        "model": {
            "version": model.get("version", "—"),
            "updated_at": model.get("updated_at", ""),
            "selected_subset": model.get("selected_subset", ""),
            "n_features": len(model.get("features") or []),
            "lam": model.get("lam"),
            "prior_profile": model.get("prior_profile", ""),
            "n_train_videos": model.get("n_train_videos", 0),
            "metrics_summary": _compact_metrics_summary(ms) if compact else ms,
            "weight_rows": weight_rows,
        },
        "rounds": _compact_rounds(report.get("rounds") or []) if compact else (report.get("rounds") or []),
        "public_pretrain": _compact_public_pretrain(pub_priors) if compact else (pub_priors if pub_priors.get("counts") else None),
        "predictions": _compact_predictions(preds) if compact else preds,
        "features": {
            vid: {
                "title": d.get("title", ""),
                "source": d.get("source", ""),
                "has_body": d.get("has_body", False),
                "physical": ({"duration_sec": (d.get("physical") or {}).get("duration_sec")} if compact else (d.get("physical") or {})),
                "features": d.get("features") or {},
            }
            for vid, d in feats.items()
        },
        "feature_labels": FEATURE_LABELS,
    }
    if not compact:
        payload["walk_forward_steps"] = (report.get("walk_forward") or {}).get("steps") or []
    with _UI_CACHE_LOCK:
        _UI_CACHE[cache_key] = (sig, payload)
    return payload


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description="内容预测与自动校准 CLI")
    ap.add_argument("action", choices=("calibrate", "retrain", "predict"))
    ap.add_argument("--root", required=True, help="统一数据目录（如 <workspace>/数据）")
    ap.add_argument("--video-id", default="", help="视频编号（如 视频11）")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--refresh-prospective", action="store_true")
    args = ap.parse_args()
    root_p = Path(args.root).resolve()
    if args.action == "calibrate":
        out = auto_calibrate_from_metrics(root_p)
    elif args.action == "retrain":
        res = run_full_training_experiment(root_p, bump_version=True, refresh_prospective=args.refresh_prospective)
        out = {"status": "retrained", "version": res["model"]["version"], "winner": res["report"]["winner"]["subset"]}
    else:
        out = predict_episode(root_p, args.video_id, force=args.force, use_llm=True)
    print(json.dumps(out, ensure_ascii=False))
