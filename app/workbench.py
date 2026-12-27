#!/usr/bin/env python3
"""CLI entry for SelfMediaWorkbench (unified workbench.db + JSON backup mirror)."""
import argparse
import json
import os
import re
import sys
from pathlib import Path

from library import VERSION, atomic_json
import paths
from store import Store, initialize
import dissect
import metrics
import pipeline


def _load_dotenv(env_path: Path) -> None:
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


_load_dotenv(paths.REPO_ROOT / ".env")


def _read_manifest(path):
    root = Path(path).expanduser().resolve()
    marker = root / ".workbench.json"
    if marker.exists():
        return root, json.loads(marker.read_text(encoding="utf-8"))
    return root, None


def data_root(path):
    root, meta = _read_manifest(path)
    if meta is not None:
        target = Path(meta["data_root"])
        return (root / target).resolve() if not target.is_absolute() else target.resolve()
    if (root / "config.json").exists():
        return root
    raise ValueError("没有找到内容库；首次请先运行 workbench.py init 或 start.py")


def resolve_workspace(path, explicit_workspace=None):
    if explicit_workspace:
        return Path(explicit_workspace).expanduser().resolve()
    root, meta = _read_manifest(path)
    if meta and meta.get("workspace_dir"):
        ws = Path(meta["workspace_dir"])
        return (root / ws).resolve() if not ws.is_absolute() else ws.resolve()
    return None


def build(root, builder, existing_data=None, workspace=None):
    project = Path(root).expanduser().resolve()
    manifest_path = project / ".workbench.json"
    prior = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else None
    ws_path = Path(workspace).expanduser().resolve() if workspace else (project / "workspace")
    root_data = data_root(project) if prior else Path(existing_data).expanduser().resolve() if existing_data else (ws_path / "data" if workspace else project / "data")
    paths.set_workspace(ws_path if workspace else None)
    initialize(root_data, builder=builder or "none")
    if workspace:
        paths.ensure_workspace_dirs(ws_path)
    store = Store(root_data)
    actual_builder = store.settings()["builder"]
    store.close()
    try:
        relative_data = root_data.relative_to(project).as_posix()
    except ValueError:
        relative_data = str(root_data)
    manifest = {"version": VERSION, "data_root": relative_data, "builder": actual_builder}
    if workspace:
        manifest["workspace_dir"] = str(ws_path)
    atomic_json(manifest_path, manifest)
    return {"created": prior is None, "project": str(project), "data": str(root_data), "workspace": str(ws_path), "builder": actual_builder, "version": VERSION}


def main():
    parser = argparse.ArgumentParser(description="SelfMediaWorkbench：启动、查询与维护纯 JSON 内容库")
    parser.add_argument("command", choices=("init", "run", "status", "context", "export", "lookup", "episode-create", "pipeline-status", "approve", "archive", "dissect", "gc-cache", "settings", "configure", "material-add", "topics-import", "topic-update"))
    parser.add_argument("--root", required=True, help="工作台项目文件夹，或数据目录")
    parser.add_argument("--builder", choices=("codex", "codebuddy", "workbuddy", "openai_compat", "none"))
    parser.add_argument("--data-root", help="沿用已有数据目录")
    parser.add_argument("--workspace", help="业务工作区目录（含 生产中/、已发布/、数据/）")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--id", help="素材或账号的编号（如 BM-122 / CR-029）或原始 ID")
    parser.add_argument("--download", action="store_true", help="与 lookup 配合：自动下载对标原视频与封面")
    parser.add_argument("--episode", help="与 lookup --download 配合：落盘到指定期夹 对标原片/ 下")
    parser.add_argument("--title", help="与 episode-create 配合：本期短标题")
    parser.add_argument("--topic-id", help="与 episode-create 配合：关联选题 ID（topic:...）")
    parser.add_argument("--publish-date", help="与 episode-create/archive 配合：发布日期（选填，YYYY-MM-DD 或 MM.DD；新建不传则不写日期）")
    parser.add_argument("--folder", help="与 approve/archive 配合：期夹名称（视频NN-[MM.DD-]标题）")
    parser.add_argument("--template", default="auto", help="与 archive 配合：形态标签 M1–M5 或 auto")
    parser.add_argument("--force", action="store_true", help="跳过近5分钟写入确认（仅无进程占用时有效）")
    args = parser.parse_args()
    store = None
    try:
        ws = resolve_workspace(args.root, args.workspace)
        if ws:
            paths.set_workspace(ws)
        if args.command == "init":
            result = build(args.root, args.builder, args.data_root, workspace=args.workspace)
        elif args.command == "run":
            from server import serve
            target_data = Path(args.data_root).expanduser().resolve() if args.data_root else data_root(args.root)
            serve(target_data, args.port, args.builder, workspace=ws)
            return
        else:
            target_data = Path(args.data_root).expanduser().resolve() if args.data_root else data_root(args.root)
            store = Store(target_data)
            if args.command == "status":
                topics = store.all("topics")
                result = {
                    "data": str(store.root),
                    "materials": len(store.all("materials")),
                    "creators": len(store.all("creators")),
                    "pending": sum(t.get("decision", "pending") == "pending" for t in topics),
                    "confirmed": sum(t.get("decision") == "confirmed" for t in topics),
                    "builder": store.settings()["builder"],
                    "version": VERSION,
                }
            elif args.command == "context":
                result = store.state()
            elif args.command == "export":
                result = {"output": store.export()}
            elif args.command == "lookup":
                if not args.id:
                    raise ValueError("lookup 需要传 --id（如 BM-122、CR-029 或 xhs:...）")
                found = store.resolve_ref(args.id)
                if not found:
                    raise ValueError(f"未找到对标记录：{args.id}")
                kind, item = found
                droot = store.root
                proj_dir = metrics.project_dir(droot)
                cache_dir = droot / ".ai" / "dissect_cache"
                if kind == "material":
                    bms = dissect.scan_local_benchmarks(proj_dir, cache_dir)
                    local_bm = next(
                        (b for b in bms if b.get("material_id") == item.get("id") or (item.get("title") and b.get("title") == item.get("title"))),
                        None,
                    )
                    dl = None
                    if args.download:
                        ep_dir = None
                        if args.episode:
                            ep_key = args.episode.strip()
                            padded = re.sub(r"^视频(\d)$", r"视频0\1", ep_key)
                            for st in ("生产中", "已发布"):
                                base = proj_dir / st
                                if not base.is_dir():
                                    continue
                                for p in base.iterdir():
                                    if p.is_dir() and (p.name in {ep_key, padded} or p.name.startswith((f"{ep_key}-", f"{padded}-"))):
                                        ep_dir = p
                                        break
                                if ep_dir:
                                    break
                            if not ep_dir:
                                raise ValueError(f"未找到指定期夹：{args.episode}")
                        dl = dissect.download_material_media(proj_dir, cache_dir, material=item, episode_dir=ep_dir)
                    result = {
                        "type": "material",
                        "ref_code": item.get("ref_code", ""),
                        "item": item,
                        "local_benchmark": local_bm,
                        **({"download": dl} if dl else {}),
                    }
                else:
                    matched_mats = [
                        {
                            "ref_code": m.get("ref_code", ""),
                            "id": m.get("id", ""),
                            "title": m.get("title", ""),
                            "published_at": m.get("published_at", ""),
                            "likes": (m.get("metrics") or {}).get("likes"),
                            "url": m.get("url", ""),
                        }
                        for m in store.all("materials")
                        if m.get("author") == item.get("name")
                    ]
                    result = {
                        "type": "creator",
                        "ref_code": item.get("ref_code", ""),
                        "item": item,
                        "matched_materials": matched_mats,
                    }
            elif args.command == "episode-create":
                result = pipeline.create_episode_for_store(
                    store.root,
                    store,
                    title=str(args.title or "").strip(),
                    topic_id=str(args.topic_id or "").strip() or None,
                    publish_date=str(args.publish_date or "").strip() or None,
                )
            elif args.command == "pipeline-status":
                pipe = pipeline.scan_pipeline(store.root)
                result = {
                    "next_num": pipe.get("next_num"),
                    "next_publish_date": pipe.get("next_publish_date"),
                    "producing": [{"folder_name": e["folder_name"], "step": e["prod_step"]["label"], "path": e["path"]} for e in pipe.get("producing") or []],
                    "ready": [{"folder_name": e["folder_name"], "step": e["prod_step"]["label"], "path": e["path"]} for e in pipe.get("ready") or []],
                    "published_count": len(pipe.get("published") or []),
                }
            elif args.command == "approve":
                if not args.folder:
                    raise ValueError("approve 需要 --folder <期夹名>")
                result = pipeline.approve_episode(store.root, str(args.folder).strip(), force=bool(args.force))
            elif args.command == "archive":
                if not args.folder:
                    raise ValueError("archive 需要 --folder <期夹名>")
                result = pipeline.archive_published(
                    store.root,
                    str(args.folder).strip(),
                    publish_date=str(args.publish_date or "").strip() or None,
                    template=str(args.template or "auto").strip(),
                    title_override=str(args.title or "").strip() or None,
                    force=bool(args.force),
                )
            elif args.command == "dissect":
                if not args.id:
                    raise ValueError("dissect 需要 --id <bm_id>")
                proj_dir = metrics.project_dir(store.root)
                result = dissect.dissect_benchmark(proj_dir, store.root / ".ai" / "dissect_cache", str(args.id).strip())
            elif args.command == "gc-cache":
                ai_dir = store.root / ".ai"
                removed = []
                # 1. Prune obsolete sheet_*.jpg in dissect_cache
                dcache = ai_dir / "dissect_cache"
                if dcache.is_dir():
                    for sf in sorted(dcache.glob("sheet_*.jpg")):
                        removed.append({"file": str(sf.relative_to(ai_dir)), "bytes": sf.stat().st_size})
                        sf.unlink()
                # 2. Prune orphan standalone benchmarks whose topic no longer exists
                t_refs = {t.get("id") for t in store.all("topics")} | {t.get("bm_id") for t in store.all("topics") if t.get("bm_id")}
                bm_dir = ai_dir / "benchmarks"
                if bm_dir.is_dir():
                    for meta in list(bm_dir.glob("*.json")):
                        try:
                            tid = json.loads(meta.read_text(encoding="utf-8")).get("topic_id") or ""
                        except Exception:
                            tid = ""
                        if tid and tid not in t_refs:
                            for f in bm_dir.glob(meta.stem + ".*"):
                                removed.append({"file": str(f.relative_to(ai_dir)), "bytes": f.stat().st_size})
                                f.unlink()
                # 3. Prune dead paths in wb_meta_sync.json
                ms_path = ai_dir / "wb_meta_sync.json"
                ms_pruned = 0
                if ms_path.is_file():
                    ms = json.loads(ms_path.read_text(encoding="utf-8"))
                    kept = {k: v for k, v in ms.items() if Path(k).exists()}
                    ms_pruned = len(ms) - len(kept)
                    if ms_pruned:
                        atomic_json(ms_path, kept)
                result = {"removed_count": len(removed), "freed_bytes": sum(x["bytes"] for x in removed), "meta_sync_pruned": ms_pruned, "removed": removed}
            else:
                payload = json.load(sys.stdin)
                if args.command == "settings":
                    result = store.update_settings(payload)
                elif args.command == "configure":
                    result = store.configure(payload)
                elif args.command == "material-add":
                    result = store.material(payload, manual=True)
                elif args.command == "topic-update":
                    result = store.decide(args.id, payload)
                else:
                    if not isinstance(payload, list):
                        raise ValueError("请输入一句话选题数组，每条包含 title、references")
                    for t in payload:
                        if not isinstance(t, dict) or not isinstance(t.get("title"), str) or not t["title"].strip() or len(" ".join(t["title"].split())) > 160 or not isinstance(t.get("references"), list) or not t["references"] or any(not store.get("materials", key) for key in t["references"]):
                            raise ValueError("选题需为160字以内的一句话，并引用库中的真实素材ID")
                    added = reused = 0
                    for t in payload:
                        _, created = store.simple_topic(t["title"], t["references"], "conversation")
                        added += int(created)
                        reused += int(not created)
                    result = {"added": added, "reused": reused, "decision": "pending"}
        print(json.dumps({"ok": True, "data": result}, ensure_ascii=False, indent=2))
    except (ValueError, OSError, TypeError, KeyError) as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)
    finally:
        if store:
            store.close()


if __name__ == "__main__":
    main()
