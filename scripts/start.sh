#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Parse optional arguments
FOREGROUND=0
for arg in "$@"; do
  case $arg in
    --stop)
      "$SCRIPT_DIR/stop.sh"
      exit 0
      ;;
    --status)
      "$SCRIPT_DIR/status.sh"
      exit 0
      ;;
    --setup-project)
      "$SCRIPT_DIR/setup_project.sh"
      exit 0
      ;;
    --foreground|-f)
      FOREGROUND=1
      ;;
  esac
done

echo "=================================================="
echo "  🎬 Initializing Vibetube Ads Telemetry Platform "
echo "=================================================="

# Check if BOTH services are already running via PID file or ports
AD_ALIVE=0
FRONT_ALIVE=0

if [ -f "$ROOT_DIR/.pids/ad_server.pid" ]; then
  OLD_PID=$(cat "$ROOT_DIR/.pids/ad_server.pid" 2>/dev/null || true)
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    AD_ALIVE=1
  fi
fi

if [ "$AD_ALIVE" -eq 0 ] && command -v lsof &>/dev/null; then
  if lsof -ti :8080 -sTCP:LISTEN &>/dev/null; then
    AD_ALIVE=1
  fi
fi

if [ -f "$ROOT_DIR/.pids/frontend.pid" ]; then
  OLD_PID=$(cat "$ROOT_DIR/.pids/frontend.pid" 2>/dev/null || true)
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    FRONT_ALIVE=1
  fi
fi

if [ "$FRONT_ALIVE" -eq 0 ] && command -v lsof &>/dev/null; then
  if lsof -ti :3000 -sTCP:LISTEN &>/dev/null; then
    FRONT_ALIVE=1
  fi
fi

if [ "$AD_ALIVE" -eq 1 ] && [ "$FRONT_ALIVE" -eq 1 ]; then
  echo ""
  echo "ℹ️  Vibetube Ads services are already active!"
  "$SCRIPT_DIR/status.sh"
  echo "To restart services, run: ./scripts/stop.sh && ./scripts/start.sh"
  exit 0
fi

# If one service was orphaned or stale, clean it up before a fresh launch
if [ "$AD_ALIVE" -eq 1 ] || [ "$FRONT_ALIVE" -eq 1 ]; then
  "$SCRIPT_DIR/stop.sh" >/dev/null 2>&1 || true
fi

# 1. Resolve Google Cloud Project ID and Environment Variables for GCP
PROJECT_FILE="$HOME/project_id.txt"
DETECTED_PROJECT=""

# Highest priority: always prefer the latest active gdp-event-* project with billing enabled
if command -v gcloud &>/dev/null; then
  EVENT_PROJECTS="$(gcloud projects list \
    --filter="projectId:gdp-event-* AND lifecycleState:ACTIVE" \
    --sort-by="~createTime" \
    --format="value(projectId)" 2>/dev/null || true)"
  if [ -n "$EVENT_PROJECTS" ]; then
    while IFS= read -r CANDIDATE_EVENT_PROJECT; do
      [ -n "$CANDIDATE_EVENT_PROJECT" ] || continue
      if [ "$(gcloud billing projects describe "$CANDIDATE_EVENT_PROJECT" \
              --format='value(billingEnabled)' 2>/dev/null || true)" = "True" ]; then
        DETECTED_PROJECT="$CANDIDATE_EVENT_PROJECT"
        printf '%s\n' "$DETECTED_PROJECT" > "$PROJECT_FILE"
        gcloud config set project "$DETECTED_PROJECT" >/dev/null 2>&1 || true
        echo "ℹ️  Using active event project: $DETECTED_PROJECT"
        break
      fi
    done <<< "$EVENT_PROJECTS"
  fi
fi

if [ -n "$DETECTED_PROJECT" ]; then
  :
elif [ -n "${GCP_PROJECT_ID:-}" ] && [ "$GCP_PROJECT_ID" != "(unset)" ]; then
  DETECTED_PROJECT="$GCP_PROJECT_ID"
elif [ -f "$PROJECT_FILE" ] && [ -n "$(tr -d '[:space:]' < "$PROJECT_FILE" || true)" ]; then
  DETECTED_PROJECT="$(tr -d '[:space:]' < "$PROJECT_FILE")"
  echo "ℹ️  Found $PROJECT_FILE ($DETECTED_PROJECT), skipping project setup."
elif command -v gcloud &>/dev/null && [ -f "$SCRIPT_DIR/setup_project.sh" ]; then
  echo "ℹ️  $PROJECT_FILE not found. Running setup_project.sh..."
  if "$SCRIPT_DIR/setup_project.sh"; then
    if [ -f "$PROJECT_FILE" ]; then
      DETECTED_PROJECT="$(tr -d '[:space:]' < "$PROJECT_FILE" || true)"
    else
      DETECTED_PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
    fi
  fi
fi

if [ -z "$DETECTED_PROJECT" ] || [ "$DETECTED_PROJECT" = "(unset)" ]; then
  DETECTED_PROJECT="${GOOGLE_CLOUD_PROJECT:-${DEVSHELL_PROJECT_ID:-}}"
fi
if [ -z "$DETECTED_PROJECT" ] || [ "$DETECTED_PROJECT" = "(unset)" ]; then
  DETECTED_PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
fi
if [ -z "$DETECTED_PROJECT" ] || [ "$DETECTED_PROJECT" = "(unset)" ]; then
  DETECTED_PROJECT="$(curl -s -f -m 1 -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/project/project-id 2>/dev/null || true)"
fi

# If still unset, attempt auto-discovery from gcloud projects list
if [ -z "$DETECTED_PROJECT" ] || [ "$DETECTED_PROJECT" = "(unset)" ]; then
  if command -v gcloud &>/dev/null; then
    FIRST_PROJECT="$(gcloud projects list --format='value(projectId)' --limit=1 2>/dev/null || true)"
    if [ -n "$FIRST_PROJECT" ] && [ "$FIRST_PROJECT" != "(unset)" ]; then
      DETECTED_PROJECT="$FIRST_PROJECT"
      gcloud config set project "$DETECTED_PROJECT" 2>/dev/null || true
      echo "ℹ️  Auto-detected active Google Cloud project: $DETECTED_PROJECT"
    fi
  fi
fi

if [ -z "$DETECTED_PROJECT" ] || [ "$DETECTED_PROJECT" = "(unset)" ]; then
  echo "❌ Error: No Google Cloud project is configured."
  echo ""
  echo "Please run project setup or configure your active project:"
  echo "  ./scripts/setup_project.sh"
  echo "  or: gcloud config set project <YOUR_PROJECT_ID>"
  exit 1
fi

export GCP_PROJECT_ID="$DETECTED_PROJECT"
export GOOGLE_CLOUD_PROJECT="$DETECTED_PROJECT"
export VITE_GCP_PROJECT_ID="$DETECTED_PROJECT"

# 1.5 Resolve Vibetube Event Code
EVENT_FILE="$HOME/vibetube_event.txt"
DETECTED_EVENT="${VIBETUBE_EVENT:-}"
if [ -z "$DETECTED_EVENT" ] && [ -f "$EVENT_FILE" ]; then
  DETECTED_EVENT="$(tr -d '[:space:]' < "$EVENT_FILE" || true)"
fi
DETECTED_EVENT="${DETECTED_EVENT:-GoogleSAO}"

printf '%s\n' "$DETECTED_EVENT" > "$EVENT_FILE"
echo "ℹ️  Vibetube Event Code: $DETECTED_EVENT"
export VIBETUBE_EVENT="$DETECTED_EVENT"
export VITE_VIBETUBE_EVENT="$DETECTED_EVENT"

# 2. Regional and Google Enterprise Agent Platform configuration
export GOOGLE_CLOUD_LOCATION="${GOOGLE_CLOUD_LOCATION:-us-central1}"
export VERTEX_AI_LOCATION="${VERTEX_AI_LOCATION:-us-central1}"
export BQ_LOCATION="${BQ_LOCATION:-US}"

# 3. Gemini & Google Enterprise Agent Platform models
export GEMINI_MODEL="${GEMINI_MODEL:-gemini-3.5-flash-lite}"
export GEMINI_IMAGE_MODEL="${GEMINI_IMAGE_MODEL:-gemini-3.1-flash-image}"
export GOOGLE_GENAI_USE_VERTEXAI="${GOOGLE_GENAI_USE_VERTEXAI:-true}"

# 4. BigQuery dataset and telemetry configuration
export BQ_DATASET_ID="${BQ_DATASET_ID:-vibetube_telemetry}"
export BQ_TABLE_ID="${BQ_TABLE_ID:-auction_events}"

# 5. Core service URLs and directories
export PORT="${PORT:-8080}"
export AD_SERVER_URL="${AD_SERVER_URL:-http://localhost:8080}"
export VIBETUBE_BACKEND_URL="${VIBETUBE_BACKEND_URL:-http://localhost:8000}"
export LAB_DIR="${LAB_DIR:-$ROOT_DIR/agentic_data_engineer}"

# 6. Ensure required Google Cloud APIs are enabled on GCP project (in background so startup is immediate)
if command -v gcloud &>/dev/null && [ -n "$GOOGLE_CLOUD_PROJECT" ]; then
  (
    CURRENT_ACCOUNT="$(gcloud config get-value account 2>/dev/null || true)"
    if [ -z "$CURRENT_ACCOUNT" ] || [ "$CURRENT_ACCOUNT" = "(unset)" ]; then
      FIRST_ACCOUNT="$(gcloud auth list --format='value(account)' 2>/dev/null | head -1 || true)"
      if [ -n "$FIRST_ACCOUNT" ] && [ "$FIRST_ACCOUNT" != "(unset)" ]; then
        gcloud config set account "$FIRST_ACCOUNT" >/dev/null 2>&1 || true
      fi
    fi
    gcloud services enable \
      aiplatform.googleapis.com \
      bigquery.googleapis.com \
      cloudaicompanion.googleapis.com \
      geminidataanalytics.googleapis.com \
      --project="$GOOGLE_CLOUD_PROJECT" >/dev/null 2>&1 || true
  ) &
fi

# 2. Resolve or create Python virtual environment and install requirements idempotently
USING_REPO_VENV=0
if [ -n "${VIRTUAL_ENV:-}" ] && [ -x "$VIRTUAL_ENV/bin/python3" ]; then
  VENV_DIR="$VIRTUAL_ENV"
  PYTHON_BIN="$VIRTUAL_ENV/bin/python3"
  echo "ℹ️  Using active Python virtual environment: $VENV_DIR"
else
  VENV_DIR="$ROOT_DIR/.venv"
  USING_REPO_VENV=1
  if [ ! -x "$VENV_DIR/bin/python3" ]; then
    if ! command -v python3 &>/dev/null; then
      echo "❌ Error: python3 is required but was not found on PATH."
      exit 1
    fi
    echo ""
    echo "Creating Python virtual environment at $VENV_DIR..."
    python3 -m venv "$VENV_DIR"
  fi
  PYTHON_BIN="$VENV_DIR/bin/python3"
fi
export PYTHON_BIN

REQ_FILE="$ROOT_DIR/requirements.txt"
REQ_STAMP="$VENV_DIR/.requirements.sha256"
if [ -f "$REQ_FILE" ]; then
  REQ_HASH="$("$PYTHON_BIN" -c "import hashlib, pathlib, sys; print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())" "$REQ_FILE")"
  INSTALLED_HASH="$(cat "$REQ_STAMP" 2>/dev/null || true)"
  if [ "$REQ_HASH" != "$INSTALLED_HASH" ]; then
    echo ""
    echo "Installing Python dependencies from requirements.txt..."
    "$PYTHON_BIN" -m pip install -r "$REQ_FILE"
    printf '%s\n' "$REQ_HASH" > "$REQ_STAMP"
  fi
fi

if [ "$USING_REPO_VENV" -eq 1 ]; then
  echo "ℹ️  Python venv ready. Activate in your shell with: source .venv/bin/activate"
fi

# Ensure log and pid directories exist
mkdir -p "$ROOT_DIR/logs"
mkdir -p "$ROOT_DIR/.pids"

# 3. Pre-populate BigQuery telemetry in background if not already seeded
if command -v "$PYTHON_BIN" &>/dev/null; then
  echo ""
  echo "Starting BigQuery telemetry seeding in background (logs: logs/bigquery_init.log)..."
  nohup "$PYTHON_BIN" "$SCRIPT_DIR/init_bigquery.py" > "$ROOT_DIR/logs/bigquery_init.log" 2>&1 &
  BQ_INIT_PID=$!
  echo "$BQ_INIT_PID" > "$ROOT_DIR/.pids/bigquery_init.pid"
  disown "$BQ_INIT_PID" 2>/dev/null || true
fi

# 4. Ensure frontend dependencies are installed (specifically checking for vite binary)
if [ ! -f "$ROOT_DIR/ad_ops_workbench/node_modules/.bin/vite" ]; then
  echo ""
  echo "Installing frontend dependencies (including devDependencies)..."
  (cd "$ROOT_DIR/ad_ops_workbench" && npm install --include=dev)
fi

# 5. Build static production bundle so Ad Server can serve the UI directly on port 8080
echo ""
echo "Building frontend bundle for port 8080 serving..."
(cd "$ROOT_DIR/ad_ops_workbench" && npm run build)

echo ""
echo "Compiling Vibetube Ad Server..."
cd "$ROOT_DIR/ad_server"
go build -o vibetube-ad-server .

# Ensure port 8080 and 3000 are free of stale processes before launch
if command -v lsof &>/dev/null; then
  PORT_8080_PIDS=$(lsof -ti :8080 -sTCP:LISTEN 2>/dev/null || true)
  if [ -n "$PORT_8080_PIDS" ]; then
    echo "⚠️  Port 8080 is in use. Stopping stale process..."
    for p in $PORT_8080_PIDS; do
      kill -9 "$p" 2>/dev/null || true
    done
    sleep 0.5
  fi
  PORT_3000_PIDS=$(lsof -ti :3000 -sTCP:LISTEN 2>/dev/null || true)
  if [ -n "$PORT_3000_PIDS" ]; then
    echo "⚠️  Port 3000 is in use. Stopping stale process..."
    for p in $PORT_3000_PIDS; do
      kill -9 "$p" 2>/dev/null || true
    done
    sleep 0.5
  fi
fi

if [ "$FOREGROUND" -eq 1 ]; then
  echo "Starting Vibetube Ad Server (foreground mode)..."
  ./vibetube-ad-server &
  AD_SERVER_PID=$!
  echo "$AD_SERVER_PID" > "$ROOT_DIR/.pids/ad_server.pid"

  echo "Starting Ad Ops Workbench (foreground mode)..."
  cd "$ROOT_DIR/ad_ops_workbench"
  npm run dev -- --host 0.0.0.0 --port 3000 &
  FRONTEND_PID=$!
  echo "$FRONTEND_PID" > "$ROOT_DIR/.pids/frontend.pid"

  echo ""
  echo "=================================================="
  echo "  🎬 Vibetube Ads Running (Foreground Mode)"
  echo ""
  echo "  👉 Local Browser: http://localhost:3000"
  echo "  👉 Cloud Shell  : Web Preview on port 3000 (or 8080)"
  echo ""
  echo "  Press Ctrl+C to stop services."
  echo "=================================================="

  trap "echo ''; echo 'Shutting down Vibetube services...'; kill $AD_SERVER_PID $FRONTEND_PID $(cat "$ROOT_DIR/.pids/bigquery_init.pid" 2>/dev/null || true) 2>/dev/null; rm -f $ROOT_DIR/.pids/*.pid" EXIT
  wait
else
  echo "Starting Vibetube Ad Server on port 8080 in the background..."
  nohup ./vibetube-ad-server > "$ROOT_DIR/logs/ad_server.log" 2>&1 &
  AD_SERVER_PID=$!
  echo "$AD_SERVER_PID" > "$ROOT_DIR/.pids/ad_server.pid"

  echo "Starting Ad Ops Workbench on port 3000 in the background..."
  cd "$ROOT_DIR/ad_ops_workbench"
  FRONTEND_PID=$("$PYTHON_BIN" -c "import subprocess; p = subprocess.Popen(['./node_modules/.bin/vite', '--host', '0.0.0.0', '--port', '3000'], start_new_session=True, stdin=subprocess.DEVNULL, stdout=open('$ROOT_DIR/logs/frontend.log', 'w'), stderr=subprocess.STDOUT); print(p.pid)")
  echo "$FRONTEND_PID" > "$ROOT_DIR/.pids/frontend.pid"

  # Disown to detach processes from current terminal session
  disown "$AD_SERVER_PID" 2>/dev/null || true
  disown "$FRONTEND_PID" 2>/dev/null || true

  # Brief health verification
  sleep 2
  if ! kill -0 "$AD_SERVER_PID" 2>/dev/null; then
    echo "❌ Error: Vibetube Ad Server failed to start. Logs:"
    tail -n 20 "$ROOT_DIR/logs/ad_server.log"
    exit 1
  fi
  if ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo "❌ Error: Ad Ops Workbench failed to start. Logs:"
    tail -n 20 "$ROOT_DIR/logs/frontend.log"
    exit 1
  fi

  echo ""
  echo "=================================================="
  echo "  🎬 Vibetube Ads Running in the Background!"
  echo ""
  echo "  👉 Local Browser: http://localhost:3000"
  echo "  👉 Cloud Shell  : Click 'Web Preview' (top right)"
  echo "                    and select 'Preview on port 3000'"
  echo "                    (or default port 8080)"
  echo ""
  echo "  📋 Service Logs:"
  echo "     tail -f logs/ad_server.log"
  echo "     tail -f logs/frontend.log"
  echo "     tail -f logs/bigquery_init.log"
  echo ""
  if [ "$USING_REPO_VENV" -eq 1 ]; then
    echo "  🐍 Python Virtual Environment:"
    echo "     source .venv/bin/activate"
    echo ""
  fi
  echo "  🛑 Stop Services:"
  echo "     ./scripts/stop.sh"
  echo "=================================================="
  echo ""
  echo "Your terminal prompt is ready. The helper site continues running in the background."
  echo ""
fi
