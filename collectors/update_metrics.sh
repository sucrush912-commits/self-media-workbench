#!/bin/bash
# SelfMediaWorkbench · 一键多平台数据采集与 5 层诊断引擎
# 用法：
#   /bin/bash collectors/update_metrics.sh --data-dir <数据与复盘目录> --project-dir <工作区目录> --workbench-data-dir <data目录>
#   可选：--mode auto|full|morning | --only wechat_channels | --skip-collect | --calibrate | --git-sync | --no-git

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT_CODE="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_DIR="${METRICS_DATA_DIR:-}"
PROJECT_DIR="${WORKBENCH_WORKSPACE:-}"
WB_DATA_DIR="${WORKBENCH_DATA_DIR:-}"
PREDICTION_SCRIPT="${WORKBENCH_PREDICTION_SCRIPT:-$REPO_ROOT_CODE/app/prediction.py}"
GIT_REPO_OVERRIDE="${METRICS_GIT_REPO:-}"
EGO_PROFILE="${WORKBENCH_EGO_PROFILE:-Profile 1}"

MODE="auto"
SKIP_COLLECT="false"
GIT_SYNC="false"
[[ "${METRICS_GIT_SYNC:-0}" == "1" ]] && GIT_SYNC="true"
ACTIVE_DAYS=""
ONLY_PLATFORMS="${WORKBENCH_METRICS_PLATFORMS:-}"
NO_CALIBRATE="true"
TRIGGER="${METRICS_TRIGGER:-manual}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-dir)
      DATA_DIR="${2:-}"
      shift 2
      ;;
    --project-dir)
      PROJECT_DIR="${2:-}"
      shift 2
      ;;
    --workbench-data-dir)
      WB_DATA_DIR="${2:-}"
      shift 2
      ;;
    --prediction-script)
      PREDICTION_SCRIPT="${2:-}"
      shift 2
      ;;
    --git-repo)
      GIT_REPO_OVERRIDE="${2:-}"
      shift 2
      ;;
    --mode)
      MODE="${2:-auto}"
      shift 2
      ;;
    --trigger)
      TRIGGER="${2:-manual}"
      shift 2
      ;;
    --skip-collect)
      SKIP_COLLECT="true"
      shift
      ;;
    --no-git)
      GIT_SYNC="false"
      shift
      ;;
    --git-sync)
      GIT_SYNC="true"
      shift
      ;;
    --active-days)
      ACTIVE_DAYS="${2:-}"
      shift 2
      ;;
    --only)
      ONLY_PLATFORMS="${2:-}"
      shift 2
      ;;
    --no-calibrate)
      NO_CALIBRATE="true"
      shift
      ;;
    --calibrate)
      NO_CALIBRATE="false"
      shift
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

# Infer defaults only when invoked inside legacy layout or standalone workspace
if [[ -z "$PROJECT_DIR" && -n "$DATA_DIR" ]]; then
  PROJECT_DIR="$(cd "$DATA_DIR/.." && pwd)"
elif [[ -z "$PROJECT_DIR" ]]; then
  if [[ -d "$REPO_ROOT_CODE/workspace" ]]; then
    PROJECT_DIR="$REPO_ROOT_CODE/workspace"
  elif [[ -d "$SCRIPT_DIR/../snapshots" ]]; then
    PROJECT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
  else
    echo "缺少 --project-dir / --data-dir（或环境变量 WORKBENCH_WORKSPACE）" >&2
    exit 1
  fi
fi
if [[ -z "$DATA_DIR" ]]; then
  if [[ -d "$PROJECT_DIR/数据" ]]; then
    DATA_DIR="$PROJECT_DIR/数据"
  elif [[ -d "$PROJECT_DIR/数据与复盘" ]]; then
    DATA_DIR="$PROJECT_DIR/数据与复盘"
  else
    DATA_DIR="$PROJECT_DIR/数据"
  fi
fi
if [[ -z "$WB_DATA_DIR" ]]; then
  if [[ -d "$PROJECT_DIR/数据" && -f "$PROJECT_DIR/数据/config.json" ]]; then
    WB_DATA_DIR="$PROJECT_DIR/数据"
  elif [[ -d "$PROJECT_DIR/自媒体工作台/data" ]]; then
    WB_DATA_DIR="$PROJECT_DIR/自媒体工作台/data"
  elif [[ -d "$PROJECT_DIR/data" ]]; then
    WB_DATA_DIR="$PROJECT_DIR/data"
  else
    WB_DATA_DIR="$DATA_DIR"
  fi
fi

SNAPSHOT_DIR="$DATA_DIR/snapshots"
REGISTRY_PATH="$DATA_DIR/video_registry.json"
LEDGER_PATH="$DATA_DIR/实验批台账.md"

if [[ -z "$ACTIVE_DAYS" ]]; then
  ACTIVE_DAYS="$(env -u PYTHONPATH /usr/bin/python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(int(d.get("active_window_days") or 7))' "$REGISTRY_PATH" 2>/dev/null || echo 7)"
fi

TODAY="$(date +%Y-%m-%d)"
NOW_HHMM="$(date +%H%M)"

if [[ "$MODE" == "auto" ]]; then
  if (( 10#$NOW_HHMM >= 1005 )); then
    MODE="full"
  else
    MODE="morning"
  fi
fi

mkdir -p "$SNAPSHOT_DIR" "$WB_DATA_DIR/.ai"
LOCK_DIR="$WB_DATA_DIR/.ai/metrics_collect.lock"
LOCK_ACQUIRED="false"
WX_CONSENT_DIR=""
WX_HELPER_PID=""

cleanup_all() {
  if [[ -n "${WX_HELPER_PID:-}" ]]; then
    kill "$WX_HELPER_PID" 2>/dev/null || true
    wait "$WX_HELPER_PID" 2>/dev/null || true
    WX_HELPER_PID=""
  fi
  if [[ -n "${WX_CONSENT_DIR:-}" && -d "$WX_CONSENT_DIR" ]]; then
    rm -rf "$WX_CONSENT_DIR"
    WX_CONSENT_DIR=""
  fi
  if [[ "$LOCK_ACQUIRED" == "true" ]]; then
    rm -rf "$LOCK_DIR"
    LOCK_ACQUIRED="false"
  fi
}
trap cleanup_all EXIT INT TERM

acquire_collect_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    LOCK_ACQUIRED="true"
    return 0
  fi
  local old_pid=""
  [[ -f "$LOCK_DIR/pid" ]] && old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ -n "$old_pid" && "$old_pid" =~ ^[0-9]+$ ]] && ! kill -0 "$old_pid" 2>/dev/null; then
    rm -rf "$LOCK_DIR"
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      printf '%s\n' "$$" > "$LOCK_DIR/pid"
      LOCK_ACQUIRED="true"
      return 0
    fi
  elif [[ -z "$old_pid" && -d "$LOCK_DIR" ]]; then
    local lock_age
    lock_age=$(( $(date +%s) - $(stat -f %m "$LOCK_DIR" 2>/dev/null || date +%s) ))
    if (( lock_age > 1200 )); then
      rm -rf "$LOCK_DIR"
      if mkdir "$LOCK_DIR" 2>/dev/null; then
        printf '%s\n' "$$" > "$LOCK_DIR/pid"
        LOCK_ACQUIRED="true"
        return 0
      fi
    fi
  fi
  echo "已有另一轮采集正在运行（PID: ${old_pid:-未知}），本次跳过防撞车。" >&2
  exit 75
}
acquire_collect_lock

OUT_PATH="$SNAPSHOT_DIR/${TODAY}.json.gz"

# 早间模式不覆盖同一天已经跑过的 full 完整快照（同时兼容 .json.gz 与旧 .json）
if [[ "$SKIP_COLLECT" == "false" && "$MODE" == "morning" ]]; then
  FULL_CHECK_PATH="$OUT_PATH"
  [[ -f "$FULL_CHECK_PATH" ]] || FULL_CHECK_PATH="$SNAPSHOT_DIR/${TODAY}.json"
  if [[ -f "$FULL_CHECK_PATH" ]]; then
    EXISTING_MODE="$(env -u PYTHONPATH /usr/bin/python3 -c 'import sys,pathlib; sys.path.insert(0,sys.argv[1]); import metrics_store; d=metrics_store.load_json_auto(pathlib.Path(sys.argv[2])); print(d.get("mode",""))' "$SCRIPT_DIR" "$FULL_CHECK_PATH" 2>/dev/null || true)"
    if [[ "$EXISTING_MODE" == "full" ]]; then
      OUT_PATH="$SNAPSHOT_DIR/${TODAY}-morning.json.gz"
    fi
  fi
fi

collect_failed_csv() {
  env -u PYTHONPATH /usr/bin/python3 - "$OUT_PATH" <<'PY'
import gzip, json, pathlib, sys
p = pathlib.Path(sys.argv[1])
try:
    raw = gzip.open(p, "rb").read() if p.suffix == ".gz" else p.read_bytes()
    d = json.loads(raw)
except Exception:
    print("")
    raise SystemExit
plats = d.get("platforms") or {}
bad = [k for k, v in plats.items() if isinstance(v, dict) and v.get("status") in ("incomplete", "error")]
print(",".join(bad))
PY
}

collect_pass() {
  local PASS_ONLY="${1:-}"
  echo ">>> [1/2] 启动 ego lite 旁听采集（模式: $MODE | 窗口: 近 ${ACTIVE_DAYS} 天${PASS_ONLY:+ | 仅重采: $PASS_ONLY}）..."
  WX_CONSENT_DIR="$(mktemp -d /tmp/ai-media-wx-consent.XXXXXX)"

  # 优先调用窄权限原生小工具 WxConsentHelper.app（仅匹配微信 360x260 授权小窗）；若尚未切换系统授权则回退检查当前宿主是否具备辅助功能权限
  HELPER_APP="$WB_DATA_DIR/.ai/WxConsentHelper.app"
  COOLDOWN_PATH="$WB_DATA_DIR/.ai/metrics_collect_cooldown.json"
  FAIL_LOG_PATH="$WB_DATA_DIR/.ai/metrics_failures.jsonl"
  if [[ ! -x "$HELPER_APP/Contents/MacOS/WxConsentHelper" && -x "$SCRIPT_DIR/build_wx_consent_helper.sh" ]]; then
    /bin/bash "$SCRIPT_DIR/build_wx_consent_helper.sh" "$HELPER_APP" >/dev/null 2>&1 || true
  fi
  (
    while [[ -d "$WX_CONSENT_DIR" ]]; do
      if [[ -f "$WX_CONSENT_DIR/req" ]]; then
        MAX_MS="$(cat "$WX_CONSENT_DIR/req" 2>/dev/null || echo 10000)"
        [[ "$MAX_MS" =~ ^[0-9]+$ ]] || MAX_MS=10000
        rm -f "$WX_CONSENT_DIR/req"
        RES_JSON=""
        if [[ -d "$HELPER_APP" && -x "$HELPER_APP/Contents/MacOS/WxConsentHelper" ]]; then
          HELPER_RES="$WX_CONSENT_DIR/helper.json"
          rm -f "$HELPER_RES"
          /usr/bin/open -W -n -g -a "$HELPER_APP" --args "$MAX_MS" "$HELPER_RES" >/dev/null 2>&1 || true
          if [[ -f "$HELPER_RES" ]]; then
            CAND="$(cat "$HELPER_RES" 2>/dev/null || true)"
            if [[ "$CAND" == *'"trusted":true'* || "$CAND" == *'"clicked":true'* ]]; then
              RES_JSON="$CAND"
            fi
          fi
        fi
        if [[ -z "$RES_JSON" ]]; then
          RES_JSON="$(/usr/bin/osascript -l JavaScript - "$MAX_MS" <<'JXA' 2>/dev/null || echo '{"clicked":false}'
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
function run(argv) {
  if (!$.AXIsProcessTrusted()) {
    return JSON.stringify({ clicked: false, trusted: false });
  }
  const maxMs = Math.max(1000, parseInt((argv && argv[0]) || "10000", 10) || 10000);
  function findWin() {
    const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0);
    const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];
    return list.find(w =>
      w.kCGWindowOwnerName === "微信" &&
      (w.kCGWindowLayer || 0) >= 3 &&
      w.kCGWindowBounds &&
      w.kCGWindowBounds.Width >= 320 && w.kCGWindowBounds.Width <= 420 &&
      w.kCGWindowBounds.Height >= 220 && w.kCGWindowBounds.Height <= 320
    );
  }
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const win = findWin();
    if (win) {
      delay(0.3);
      const b = win.kCGWindowBounds;
      const pt = $.CGPointMake(b.X + b.Width * 0.723, b.Y + b.Height * 0.824);
      $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
      delay(0.08);
      $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, pt, $.kCGMouseButtonLeft));
      delay(0.06);
      $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, pt, $.kCGMouseButtonLeft));
      delay(0.8);
      return JSON.stringify({ clicked: true, trusted: true, dismissed: !findWin() });
    }
    delay(0.4);
  }
  return JSON.stringify({ clicked: false, trusted: true });
}
JXA
)"
        fi
        if [[ -n "$RES_JSON" && "$RES_JSON" == *'"clicked":false'* ]]; then
          WX_WINS="$(/usr/bin/osascript -l JavaScript <<'JXA' 2>/dev/null || echo '[]'
ObjC.import("CoreGraphics");
const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0);
const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];
const hits = list.filter(w => w.kCGWindowOwnerName === "微信").slice(0, 12).map(w => ({
  layer: w.kCGWindowLayer || 0,
  on: Boolean(w.kCGWindowIsOnscreen),
  w: Math.round((w.kCGWindowBounds && w.kCGWindowBounds.Width) || 0),
  h: Math.round((w.kCGWindowBounds && w.kCGWindowBounds.Height) || 0)
}));
JSON.stringify(hits);
JXA
)"
          RES_JSON="$(env -u PYTHONPATH /usr/bin/python3 -c 'import json,sys; d=json.loads(sys.argv[1]); d["wx_windows"]=json.loads(sys.argv[2]); print(json.dumps(d, ensure_ascii=False))' "$RES_JSON" "$WX_WINS" 2>/dev/null || echo "$RES_JSON")"
        fi
        printf '%s\n' "$RES_JSON" > "$WX_CONSENT_DIR/res.tmp"
        mv -f "$WX_CONSENT_DIR/res.tmp" "$WX_CONSENT_DIR/res"
      fi
      sleep 0.25
    done
  ) &
  WX_HELPER_PID=$!

  EXISTING_SNAP=""
  if [[ "$MODE" == "full" || -n "$PASS_ONLY" ]]; then
    if [[ -f "$OUT_PATH" ]]; then
      EXISTING_SNAP="$OUT_PATH"
    elif [[ -f "$SNAPSHOT_DIR/${TODAY}.json" ]]; then
      EXISTING_SNAP="$SNAPSHOT_DIR/${TODAY}.json"
    fi
  fi

  CONFIG_JSON="$(env -u PYTHONPATH /usr/bin/python3 - "$MODE" "$OUT_PATH" "$ACTIVE_DAYS" "$WX_CONSENT_DIR" "$TRIGGER" "$EXISTING_SNAP" "$COOLDOWN_PATH" "$PASS_ONLY" "$FAIL_LOG_PATH" "$EGO_PROFILE" <<'PY'
import json, sys
only = [x.strip() for x in sys.argv[8].split(",") if x.strip()]
print(json.dumps({
    "mode": sys.argv[1],
    "outPath": sys.argv[2],
    "activeDays": int(sys.argv[3]),
    "profileId": sys.argv[10],
    "wxConsentDir": sys.argv[4],
    "trigger": sys.argv[5],
    "existingSnapPath": sys.argv[6],
    "cooldownPath": sys.argv[7],
    "onlyPlatforms": only,
    "failureLogPath": sys.argv[9],
}, ensure_ascii=False))
PY
)"
  if ! command -v ego-browser >/dev/null 2>&1; then
    echo "错误：未找到 ego-browser 命令。自动采集需要安装 macOS 版 ego lite 并登录各平台创作者后台；若不使用自动采集，可跳过并手动导入数据。" >&2
    exit 127
  fi
  set +e
  {
    printf 'const RUN_CONFIG = %s;\n' "$CONFIG_JSON"
    if [[ -f "$SCRIPT_DIR/collector_contract.mjs" ]]; then
      sed 's/^export //' "$SCRIPT_DIR/collector_contract.mjs"
      printf '\n'
    fi
    cat "$SCRIPT_DIR/collect_metrics.mjs"
  } | ego-browser nodejs
  COLLECT_RC=$?
  set -e
  if [[ "$COLLECT_RC" -ne 0 ]]; then
    env -u PYTHONPATH /usr/bin/python3 - "$FAIL_LOG_PATH" "$TODAY" "$TRIGGER" "$MODE" "$COLLECT_RC" <<'PY' || true
import datetime, json, pathlib, sys
p = pathlib.Path(sys.argv[1])
p.parent.mkdir(parents=True, exist_ok=True)
row = {
    "ts": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    "date": sys.argv[2],
    "trigger": sys.argv[3],
    "mode": sys.argv[4],
    "platform": "all",
    "status": "collector_exit",
    "error": f"collect_metrics.mjs 异常退出（exit={sys.argv[5]}）",
    "missing_fields": [],
    "missing_apis": [],
    "relogin_diag": [],
}
with p.open("a", encoding="utf-8") as f:
    f.write(json.dumps(row, ensure_ascii=False) + "\n")
PY
    exit "$COLLECT_RC"
  fi
  if [[ -n "${WX_HELPER_PID:-}" ]]; then
    kill "$WX_HELPER_PID" 2>/dev/null || true
    wait "$WX_HELPER_PID" 2>/dev/null || true
    WX_HELPER_PID=""
  fi
  if [[ -n "${WX_CONSENT_DIR:-}" && -d "$WX_CONSENT_DIR" ]]; then
    rm -rf "$WX_CONSENT_DIR"
    WX_CONSENT_DIR=""
  fi
}

if [[ "$SKIP_COLLECT" == "false" ]]; then
  collect_pass "$ONLY_PLATFORMS"
  RETRY_CSV="$(collect_failed_csv)"
  if [[ -n "$RETRY_CSV" ]]; then
    echo ">>> [自愈] 本轮有平台未采全（${RETRY_CSV}），5 秒后仅重采这些平台一次..."
    sleep 5
    collect_pass "$RETRY_CSV"
    STILL_CSV="$(collect_failed_csv)"
    if [[ -n "$STILL_CSV" ]]; then
      echo ">>> [自愈] 重采后仍未完整：${STILL_CSV}（失败已落日志，可人工 --only 再试）"
    else
      echo ">>> [自愈] 重采后已全部完整。"
    fi
  fi
else
  # --skip-collect 自动找最新一份快照（优先 .json.gz，兼容 .json）
  if [[ ! -f "$OUT_PATH" ]]; then
    OUT_PATH="$(env -u PYTHONPATH /usr/bin/python3 -c 'import sys,pathlib; sys.path.insert(0,sys.argv[1]); import metrics_store; xs=metrics_store.list_raw_snapshots(pathlib.Path(sys.argv[2])); print(xs[0] if xs else "")' "$SCRIPT_DIR" "$SNAPSHOT_DIR" 2>/dev/null || true)"
  fi
  if [[ -z "$OUT_PATH" || ! -f "$OUT_PATH" ]]; then
    echo "未找到可分析的快照文件。" >&2
    exit 1
  fi
  echo ">>> [1/2] 跳过采集，复用快照: $OUT_PATH"
fi

echo ">>> [2/2] 运行5层诊断分析、更新台账与永久时序库..."
METRICS_DATA_DIR="$DATA_DIR" WORKBENCH_WORKSPACE="$PROJECT_DIR" WORKBENCH_DATA_DIR="$WB_DATA_DIR" \
  env -u PYTHONPATH /usr/bin/python3 "$SCRIPT_DIR/analyze_metrics.py" \
  --snapshot "$OUT_PATH" \
  --registry "$REGISTRY_PATH" \
  --ledger "$LEDGER_PATH" \
  --snapshot-dir "$SNAPSHOT_DIR"

env -u PYTHONPATH /usr/bin/python3 "$SCRIPT_DIR/metrics_store.py" verify --dir "$DATA_DIR" >/dev/null

if [[ "$NO_CALIBRATE" == "false" && -f "$PREDICTION_SCRIPT" ]]; then
  echo ">>> [预测进化] 校验新视频与 72h 实测，自动优化预测模型..."
  env -u PYTHONPATH /usr/bin/python3 "$PREDICTION_SCRIPT" calibrate --root "$WB_DATA_DIR" || true
fi

if [[ "$GIT_SYNC" == "true" ]]; then
  TARGET_GIT_ROOT="${GIT_REPO_OVERRIDE:-}"
  if [[ -z "$TARGET_GIT_ROOT" ]]; then
    TARGET_GIT_ROOT="$(git -C "$DATA_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
  fi
  # Guardrail: never commit user metrics into the code repository itself
  if [[ -n "$TARGET_GIT_ROOT" && -d "$TARGET_GIT_ROOT/.git" && "$(cd "$TARGET_GIT_ROOT" && pwd)" != "$REPO_ROOT_CODE" ]]; then
    REL_DATA_PATH="$(env -u PYTHONPATH /usr/bin/python3 -c 'import os,sys; print(os.path.relpath(os.path.realpath(sys.argv[1]), os.path.realpath(sys.argv[2])))' "$DATA_DIR" "$TARGET_GIT_ROOT" 2>/dev/null || true)"
    if [[ -n "$REL_DATA_PATH" && "$REL_DATA_PATH" != ..* ]]; then
      for _ in 1 2 3 4 5 6; do
        [[ ! -e "$TARGET_GIT_ROOT/.git/index.lock" ]] && break
        sleep 0.5
      done
      git -C "$TARGET_GIT_ROOT" add -- "$REL_DATA_PATH" >/dev/null 2>&1 || true
      if ! git -C "$TARGET_GIT_ROOT" diff --cached --quiet -- "$REL_DATA_PATH" 2>/dev/null; then
        git -C "$TARGET_GIT_ROOT" commit --only -m "chore(metrics): 采集多平台数据并归档 (${TODAY})" -- "$REL_DATA_PATH" >/dev/null 2>&1 || true
      fi
      if ! GIT_TERMINAL_PROMPT=0 env -u PYTHONPATH /usr/bin/python3 -c 'import subprocess,sys; sys.exit(subprocess.call(sys.argv[1:], timeout=30))' git -C "$TARGET_GIT_ROOT" push origin HEAD:main >/dev/null 2>&1; then
        echo ">>> [提示] 本次数据已入本地 SQLite 与压缩快照，远端推送暂未连通。"
      else
        echo ">>> [永存同步] 已同步本地 SQLite 时序库与 Git 远端备份。"
      fi
    fi
  else
    echo ">>> [跳过 Git] 目标目录未绑定独立业务数据仓库，仅保存在本地。"
  fi
fi
