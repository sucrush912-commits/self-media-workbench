#!/usr/bin/env python3
"""Public XHS benchmark feature extractor, 0-cost GetNote sampler, & pre-training layer.

Strictly content-only (NO author follower count / author likes-saves used as features).
Temporary downloaded videos are deleted immediately after extracting objective physical
signals (motion 0-3s, body motion, cuts/min, audio dynamic range, cover contrast/yellow).
"""
from __future__ import annotations

import concurrent.futures
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

import prediction  # noqa: E402
import providers  # noqa: E402


UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def _download_file(url: str, dest: Path, timeout: int = 35, max_bytes: int = 120 * 1024 * 1024) -> bool:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://www.xiaohongshu.com/"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status >= 400:
                return False
            total = 0
            with dest.open("wb") as f:
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        return False
                    f.write(chunk)
        return dest.is_file() and dest.stat().st_size > 2048
    except Exception:
        return False


def _build_local_bench_index(proj_dir: Path) -> List[Tuple[str, str, Path]]:
    out = []
    for mp4 in proj_dir.rglob("对标原片/*.mp4"):
        name = re.sub(r"[\s，。！？!?,~～]+", "", mp4.stem)
        out.append((mp4.stem, name, mp4))
    return out


def _find_local_bench_mp4(proj_dir: Path, author: str, title: str, bench_index: Optional[List[Tuple[str, str, Path]]] = None) -> Optional[Path]:
    a_key = (author or "").strip()[:6]
    t_key = re.sub(r"[\s，。！？!?,~～]+", "", (title or ""))[:10]
    entries = bench_index if bench_index is not None else _build_local_bench_index(proj_dir)
    for stem, norm_name, mp4 in entries:
        if a_key and a_key in stem and (not t_key or t_key[:6] in norm_name):
            return mp4
    return None


def _extract_one_case(
    case: Dict[str, Any],
    proj_dir: Path,
    download_video: bool,
    max_dur_download: float = 600.0,
    bench_index: Optional[List[Tuple[str, str, Path]]] = None,
) -> Dict[str, Any]:
    ref_code = case.get("ref_code") or case.get("id")
    title = str(case.get("title") or "").strip()
    body = str(case.get("content") or "").strip()
    hashtags = list(case.get("hashtags") or [])
    dur_meta = float(case.get("duration_sec") or 0.0)
    scope = str(case.get("account_scope") or "")
    metrics = dict(case.get("metrics") or {})
    likes = int(metrics.get("likes") or 0)
    saves = int(metrics.get("saves") or 0)
    comments = int(metrics.get("comments") or 0)
    shares = int(case.get("share_count") or 0)

    with tempfile.TemporaryDirectory(prefix="qc-pub-") as tmp:
        tmp_p = Path(tmp)
        cov_path = None
        if case.get("cover_url"):
            c_dest = tmp_p / "cover.jpg"
            if _download_file(case["cover_url"], c_dest, timeout=18, max_bytes=10 * 1024 * 1024):
                cov_path = c_dest

        vid_path = None
        vid_mode = "none"
        if download_video:
            local_mp4 = _find_local_bench_mp4(proj_dir, case.get("author") or "", title, bench_index=bench_index)
            if local_mp4:
                vid_path = local_mp4
                vid_mode = "local_reuse"
            elif case.get("video_play_url") and (dur_meta <= 0 or dur_meta <= max_dur_download):
                v_dest = tmp_p / "video.mp4"
                if _download_file(case["video_play_url"], v_dest, timeout=45, max_bytes=100 * 1024 * 1024):
                    vid_path = v_dest
                    vid_mode = "stream_temp_deleted"
                else:
                    vid_mode = "download_failed"
            elif dur_meta > max_dur_download:
                vid_mode = "skipped_long"

        phys = prediction.extract_physical_features(vid_path, cov_path)
        if phys.get("duration_sec", 0.0) <= 0 and dur_meta > 0:
            phys["duration_sec"] = round(dur_meta, 2)

    return {
        "id": case.get("id"),
        "ref_code": ref_code,
        "url": case.get("url") or "",
        "account_scope": scope,
        "title": title,
        "body": body,
        "hashtags": hashtags,
        "author": case.get("author") or "",
        "metrics_public": {
            "likes": likes,
            "saves": saves,
            "comments": comments,
            "shares": shares,
            "save_like_ratio": round(saves / max(1, likes), 4),
            "share_like_ratio": round(shares / max(1, likes), 4),
            "comment_like_ratio": round(comments / max(1, likes), 4),
            "capped_100k": likes >= 100000 or saves >= 100000,
        },
        "video_mode": vid_mode,
        "has_cover": cov_path is not None,
        "physical": phys,
        "transcript": "",
        "transcript_status": "not_requested",
        "extracted_at": prediction.now_iso(),
    }


def extract_all_public_features(data_root: Path, workers: int = 4) -> Dict[str, Any]:
    """Download covers for all cases and temporary videos for primary scope only."""
    pdir = prediction.pred_dir(data_root)
    proj_dir = prediction.project_dir_from_root(data_root)
    cases = json.loads((data_root / "cases.json").read_text(encoding="utf-8"))
    out_path = pdir / "public_features.json"
    existing = prediction._load_json(out_path, {})

    results: Dict[str, Any] = dict(existing) if isinstance(existing, dict) else {}
    todo = []
    for c in cases:
        rc = c.get("ref_code") or c.get("id")
        primary_scope = str((json.loads((data_root / "config.json").read_text(encoding="utf-8")).get("scopes") or [""])[0]) if (data_root / "config.json").is_file() else ""
        dl_vid = (not primary_scope) or (c.get("account_scope") == primary_scope)
        prev = results.get(rc)
        if prev and prev.get("has_cover") and (not dl_vid or prev.get("video_mode") in ("local_reuse", "stream_temp_deleted", "skipped_long")):
            continue
        todo.append((c, dl_vid))

    print(f"[public_pretrain] total={len(cases)} todo={len(todo)} workers={workers}", flush=True)
    bench_index = _build_local_bench_index(proj_dir) if any(dl for _, dl in todo) else []
    done_cnt = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(_extract_one_case, c, proj_dir, dl_vid, 600.0, bench_index): (c.get("ref_code") or c.get("id"), dl_vid) for c, dl_vid in todo}
        for fut in concurrent.futures.as_completed(futs):
            rc, dl_vid = futs[fut]
            try:
                doc = fut.result()
                # Preserve existing transcript if re-running
                if rc in results and results[rc].get("transcript"):
                    doc["transcript"] = results[rc]["transcript"]
                    doc["transcript_status"] = results[rc].get("transcript_status", "ok")
                results[rc] = doc
                done_cnt += 1
                if done_cnt % 15 == 0 or done_cnt == len(todo):
                    prediction._save_json(out_path, results)
                p = doc["physical"]
                print(f"  [{done_cnt}/{len(todo)}] {rc} vid={doc['video_mode']} cov={doc['has_cover']} dur={p['duration_sec']}s m03={p['motion_0_3s']} dr={p['audio_dynamic_range']}", flush=True)
            except Exception as e:
                print(f"  ERR {rc}: {e}", flush=True)

    prediction._save_json(out_path, results)
    return results


def sample_getnote_transcripts(data_root: Path, n_samples: int = 18) -> Dict[str, Any]:
    """Stratified 0-cost GetNote transcript sampling across low/mid/high likes."""
    pdir = prediction.pred_dir(data_root)
    out_path = pdir / "public_features.json"
    store = prediction._load_json(out_path, {})
    ai_items = [
        d for d in store.values()
        if d.get("url") and float((d.get("physical") or {}).get("duration_sec") or 0) <= 600
    ]
    ai_items.sort(key=lambda d: (d.get("metrics_public") or {}).get("likes") or 0)
    if not ai_items:
        return {"sampled": 0, "ok": 0}

    # Stratified pick across entire range (low, mid, high likes)
    idxs = sorted({int(round(i * (len(ai_items) - 1) / max(1, n_samples - 1))) for i in range(n_samples)})
    targets = [ai_items[i] for i in idxs]
    print(f"[getnote] sampling {len(targets)} stratified benchmarks (0-cost)", flush=True)

    ok_cnt = 0
    fail_cnt = 0
    for idx, d in enumerate(targets, 1):
        rc = d["ref_code"]
        if d.get("transcript_status") == "ok" and d.get("transcript"):
            ok_cnt += 1
            print(f"  [{idx}/{len(targets)}] {rc} cached ({len(d['transcript'])} chars)", flush=True)
            continue
        url = d["url"]
        nid = ""
        try:
            p = subprocess.run(["getnote", "save", url, "-o", "json"], capture_output=True, text=True, timeout=65)
            txt = ""
            if p.stdout and p.stdout.strip():
                try:
                    j = json.loads(p.stdout)
                    data = j.get("data") if isinstance(j, dict) else {}
                    note = data.get("note") if isinstance(data, dict) and isinstance(data.get("note"), dict) else data
                    if isinstance(note, dict):
                        nid = str(note.get("note_id") or note.get("id") or "").strip()
                        if p.returncode == 0:
                            txt = str(note.get("original_text") or note.get("transcript") or note.get("source_content") or note.get("content") or "").strip()
                            if not txt and nid:
                                p2 = subprocess.run(["getnote", "note", nid, "-o", "json"], capture_output=True, text=True, timeout=30)
                                if p2.returncode == 0 and p2.stdout.strip():
                                    j2 = json.loads(p2.stdout)
                                    n2 = (j2.get("data") or j2) if isinstance(j2, dict) else {}
                                    if isinstance(n2, dict) and isinstance(n2.get("note"), dict):
                                        n2 = n2["note"]
                                    txt = str(n2.get("original_text") or n2.get("transcript") or n2.get("source_content") or n2.get("content") or "").strip()
                except Exception:
                    txt = ""
            if txt and len(txt) >= 20:
                store[rc]["transcript"] = txt[:6000]
                store[rc]["transcript_status"] = "ok"
                ok_cnt += 1
                print(f"  [{idx}/{len(targets)}] {rc} likes={(d.get('metrics_public') or {}).get('likes')} OK ({len(txt)} chars)", flush=True)
            else:
                store[rc]["transcript_status"] = "empty_or_failed"
                fail_cnt += 1
                err_s = (p.stderr or p.stdout or "").strip().replace("\n", " ")[:120]
                print(f"  [{idx}/{len(targets)}] {rc} EMPTY/FAIL rc={p.returncode} {err_s}", flush=True)
        except Exception as e:
            store[rc]["transcript_status"] = "error"
            fail_cnt += 1
            print(f"  [{idx}/{len(targets)}] {rc} ERR {str(e)[:80]}", flush=True)
        finally:
            if nid:
                deleted, del_err = providers.delete_getnote(nid)
                store[rc]["getnote_deleted"] = deleted
                if not deleted:
                    print(f"  [{idx}/{len(targets)}] {rc} CLEANUP_WARN {nid}: {del_err}", flush=True)
        if idx % 3 == 0 or idx == len(targets):
            prediction._save_json(out_path, store)
        time.sleep(0.6)

    prediction._save_json(out_path, store)
    return {"sampled": len(targets), "ok": ok_cnt, "failed": fail_cnt}


def _compute_public_feature_vector(doc: Dict[str, Any]) -> Dict[str, float]:
    """Compute standardized zero-leakage feature vector using the exact same FEATURE_NAMES as prediction.py."""
    phys = doc.get("physical") or {}
    script = doc.get("transcript") or ""
    feats = prediction.heuristic_semantic_features(
        doc.get("title") or "",
        doc.get("body") or "",
        doc.get("hashtags") or [],
        script,
        phys,
    )
    # Apply shared fixed-bound physical normalization identical to prediction.extract_episode_features
    vis_m, sp_e = prediction.normalize_physical_features(phys)
    feats["visual_motion_norm"] = vis_m
    feats["speech_energy_norm"] = sp_e
    feats["pace_sweet_spot"] = prediction.compute_pace_sweet_spot(float(phys.get("duration_sec") or 0.0), sp_e)
    return feats


def _ridge_5fold(samples: List[Tuple[Dict[str, float], float]], feat_names: List[str], lam: float = 5.0, authors: Optional[List[str]] = None) -> Dict[str, Any]:
    n = len(samples)
    if n < 10:
        return {"n": n, "rho": None, "mae": None, "weights": {}}
    preds = [0.0] * n
    acts = [s[1] for s in samples]
    # Group 5-fold CV by author when available to prevent author leakage across folds.
    if authors and len(authors) == n:
        uniq_a = sorted({(a or f"__anon_{i}") for i, a in enumerate(authors)})
        a_fold = {a: idx % 5 for idx, a in enumerate(uniq_a)}
        folds = [a_fold[a or f"__anon_{i}"] for i, a in enumerate(authors)]
    else:
        folds = [i % 5 for i in range(n)]
    for fold in range(5):
        tr = [samples[i] for i in range(n) if folds[i] != fold]
        va_idx = [i for i in range(n) if folds[i] == fold]
        if not tr or not va_idx:
            continue
        tm = prediction.fit_target_model(tr, feat_names, float(np.mean([x[1] for x in tr])), {}, 0.8, lam=lam, mode="raw")
        for i in va_idx:
            mu = float(tm["b0"])
            for f, w in tm["weights"].items():
                mu += float(w) * (float(samples[i][0].get(f, 0.5)) - 0.5)
            preds[i] = mu
    full_tm = prediction.fit_target_model(samples, feat_names, float(np.mean(acts)), {}, 0.8, lam=lam, mode="raw")
    mae = float(np.mean([abs(p - a) for p, a in zip(preds, acts)]))
    rho = prediction._spearman(preds, acts)
    return {
        "n": n,
        "mae": round(mae, 4),
        "spearman_rho": rho,
        "weights": {k: round(float(v), 4) for k, v in full_tm["weights"].items()},
        "b0": round(float(full_tm["b0"]), 4),
    }


def train_public_priors(data_root: Path) -> Dict[str, Any]:
    """Train follower-agnostic public engagement pre-training layer (5-fold CV)."""
    pdir = prediction.pred_dir(data_root)
    store = prediction._load_json(pdir / "public_features.json", {})
    if not store:
        raise ValueError("public_features.json 为空，请先提取公域特征")

    # Save computed vectors back into public_features.json for inspection/reuse
    ai_docs = []
    all_docs = []
    for rc, d in sorted(store.items()):
        fv = _compute_public_feature_vector(d)
        d["features"] = fv
        all_docs.append(d)
        primary_scope = str((json.loads((data_root / "config.json").read_text(encoding="utf-8")).get("scopes") or [""])[0]) if (data_root / "config.json").is_file() else ""
        if (not primary_scope) or d.get("account_scope") == primary_scope:
            ai_docs.append(d)
    prediction._save_json(pdir / "public_features.json", store)

    # Feature sets: full 12 for primary scope (with video signals); metadata-only subset for all
    full_feats = prediction.FEATURE_NAMES
    meta_feats = [f for f in full_feats if f not in ("visual_motion_norm", "speech_energy_norm")]

    targets = {
        "log_likes": lambda m: math.log1p(max(0, int(m.get("likes") or 0))),
        "save_like_ratio": lambda m: math.log1p(max(0.0, float(m.get("save_like_ratio") or 0.0))),
        "share_like_ratio": lambda m: math.log1p(max(0.0, float(m.get("share_like_ratio") or 0.0))),
        "comment_like_ratio": lambda m: math.log1p(max(0.0, float(m.get("comment_like_ratio") or 0.0))),
    }

    ai_results = {}
    ai_video_docs = [d for d in ai_docs if d.get("video_mode") in ("local_reuse", "stream_temp_deleted") and not d.get("capped_100k")]
    for tk, fn in targets.items():
        pts = [(d["features"], fn(d["metrics_public"])) for d in ai_video_docs]
        ai_results[tk] = _ridge_5fold(pts, full_feats, lam=8.0, authors=[str(d.get("author") or "") for d in ai_video_docs])

    all_results = {}
    all_fit_docs = [d for d in all_docs if not d.get("capped_100k")]
    for tk, fn in targets.items():
        pts = [(d["features"], fn(d["metrics_public"])) for d in all_fit_docs]
        all_results[tk] = _ridge_5fold(pts, meta_feats, lam=10.0, authors=[str(d.get("author") or "") for d in all_fit_docs])

    out = {
        "generated_at": prediction.now_iso(),
        "counts": {
            "total_public": len(all_docs),
            "primary_scope_total": len(ai_docs),
            "primary_scope_with_video": len(ai_video_docs),
            "transcripts_ok": sum(1 for d in ai_docs if d.get("transcript_status") == "ok"),
        },
        "primary_scope_5fold": ai_results,
        "all_111_meta_5fold": all_results,
        "note": "仅作内容相对强弱/收藏率/转发率/评论率预训练，因样本多为高赞爆款（幸存者偏差），不可直接替代小号绝对播放基准",
    }
    prediction._save_json(pdir / "public_priors.json", out)
    return out


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description="公域对标特征提取与预训练先验")
    ap.add_argument("mode", nargs="?", default="all", choices=("features", "transcripts", "train", "all"))
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent / "workspace" / "data"))
    args = ap.parse_args()
    root = Path(args.root).resolve()
    mode = args.mode
    if mode in ("features", "all"):
        extract_all_public_features(root, workers=4)
    if mode in ("transcripts", "all"):
        res_t = sample_getnote_transcripts(root, n_samples=18)
        print("[getnote summary]", res_t, flush=True)
    if mode in ("train", "all"):
        res_p = train_public_priors(root)
        print("[public_priors summary]", json.dumps(res_p["counts"], ensure_ascii=False), flush=True)
        for k, v in res_p["primary_scope_5fold"].items():
            print(f"  AI-5fold {k:18s}: n={v['n']} rho={v['spearman_rho']} mae={v['mae']}", flush=True)
        for k, v in res_p["all_111_meta_5fold"].items():
            print(f"  ALL111   {k:18s}: n={v['n']} rho={v['spearman_rho']} mae={v['mae']}", flush=True)
