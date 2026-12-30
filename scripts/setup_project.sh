#!/usr/bin/env bash
# Vibetube Ads — create a Google Cloud project and put billing on it.
#
# Run this FIRST, before ./scripts/start.sh. It leaves you with:
#   • a project that exists, is billing-linked, and is old enough to serve
#   • that project ID in ~/project_id.txt
#   • that project set as gcloud's active project
#
# Safe to re-run. A second run reuses the project recorded in
# ~/project_id.txt instead of creating another one.
#
# Only prompts interactively when multiple open billing accounts exist (set
# BILLING_ACCOUNT_ID to skip prompting). Every failure exits non-zero with a fix to try.
set -euo pipefail

PROJECT_FILE="$HOME/project_id.txt"
EVENT_FILE="$HOME/vibetube_event.txt"
DETECTED_EVENT="${VIBETUBE_EVENT:-}"
if [ -z "$DETECTED_EVENT" ] && [ -f "$EVENT_FILE" ]; then
    DETECTED_EVENT="$(tr -d '[:space:]' < "$EVENT_FILE" || true)"
fi
DETECTED_EVENT="${DETECTED_EVENT:-GoogleSAO}"
printf '%s\n' "$DETECTED_EVENT" > "$EVENT_FILE"
PREFIX="vibetube-"
CREATE_ATTEMPTS=3      # fresh random ID per attempt; IDs are globally unique
READY_TIMEOUT=120      # seconds to wait for a new project to be serveable
READY_INTERVAL=10      # seconds between readiness probes

say()  { printf '\n\033[1m%s\033[0m\n' "$1"; }
tick() { printf '  ✓ %s\n' "$1"; }
info() { printf '  · %s\n' "$1"; }
warn() { printf '  ! %s\n' "$1" >&2; }

# Print a block of guidance and stop. Never waits for input: this script has
# to survive being run non-interactively.
die() {
    printf '\n\033[1m✗ %s\033[0m\n\n' "$1" >&2
    shift
    for line in "$@"; do printf '%s\n' "$line" >&2; done
    printf '\n' >&2
    exit 1
}

say "Vibetube Ads · project + billing"

# ── 0 · gcloud has to be here ────────────────────────────────────────────────
command -v gcloud >/dev/null 2>&1 || die \
    "gcloud not found." \
    "This script is written for Cloud Shell, where gcloud is preinstalled." \
    "On a laptop, install the Google Cloud SDK first:" \
    "  https://cloud.google.com/sdk/docs/install"

# Auto-select active gcloud account if not already selected
CURRENT_ACCOUNT="$(gcloud config get-value account 2>/dev/null || true)"
if [ -z "$CURRENT_ACCOUNT" ] || [ "$CURRENT_ACCOUNT" = "(unset)" ]; then
    FIRST_ACCOUNT="$(gcloud auth list --format='value(account)' 2>/dev/null | head -1 || true)"
    if [ -n "$FIRST_ACCOUNT" ] && [ "$FIRST_ACCOUNT" != "(unset)" ]; then
        gcloud config set account "$FIRST_ACCOUNT" >/dev/null 2>&1 || true
    fi
fi

if [ -z "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ]; then
    die "No active gcloud account." \
        "Authenticate, then re-run this script:" \
        "  gcloud auth login"
fi

# ── 1 · prefer the latest active gdp-event-* project, else reuse existing ─────
project_is_usable() {
    local pid="$1"
    gcloud projects describe "$pid" --format='value(projectId)' >/dev/null 2>&1 || return 1
    [ "$(gcloud billing projects describe "$pid" \
            --format='value(billingEnabled)' 2>/dev/null)" = "True" ] || return 1
    return 0
}

enable_required_apis() {
    local pid="$1"
    say "Enabling required Google Cloud APIs"
    info "enabling aiplatform, bigquery, cloudaicompanion, geminidataanalytics..."
    if ! gcloud services enable \
        aiplatform.googleapis.com \
        bigquery.googleapis.com \
        cloudaicompanion.googleapis.com \
        geminidataanalytics.googleapis.com \
        --project="$pid" >/dev/null 2>&1; then
        warn "Could not enable some APIs automatically. Please check your IAM permissions."
    else
        tick "APIs enabled on $pid"
    fi
}

# Highest priority: always check for the latest active gdp-event-* project with
# billing enabled before consulting ~/project_id.txt or active gcloud config.
EVENT_PROJECTS="$(gcloud projects list \
    --filter="projectId:gdp-event-* AND lifecycleState:ACTIVE" \
    --sort-by="~createTime" \
    --format="value(projectId)" 2>/dev/null || true)"
if [ -n "$EVENT_PROJECTS" ]; then
    while IFS= read -r CANDIDATE_EVENT_PROJECT; do
        [ -n "$CANDIDATE_EVENT_PROJECT" ] || continue
        if [ "$(gcloud billing projects describe "$CANDIDATE_EVENT_PROJECT" \
                --format='value(billingEnabled)' 2>/dev/null || true)" = "True" ]; then
            printf '%s\n' "$CANDIDATE_EVENT_PROJECT" > "$PROJECT_FILE"
            gcloud config set project "$CANDIDATE_EVENT_PROJECT" >/dev/null 2>&1
            tick "using event project $CANDIDATE_EVENT_PROJECT (active, billing linked)"
            enable_required_apis "$CANDIDATE_EVENT_PROJECT"
            say "Project ready: $CANDIDATE_EVENT_PROJECT"
            printf '  Next:  ./scripts/start.sh\n\n'
            exit 0
        fi
    done <<< "$EVENT_PROJECTS"
fi

# Fallback: reuse ~/project_id.txt so a hiccup halfway through does not cost a second project.
if [ -f "$PROJECT_FILE" ]; then
    EXISTING="$(tr -d '[:space:]' < "$PROJECT_FILE" || true)"
    if [ -n "$EXISTING" ]; then
        info "Found $PROJECT_FILE → $EXISTING"
        if project_is_usable "$EXISTING"; then
            gcloud config set project "$EXISTING" >/dev/null 2>&1
            tick "reusing $EXISTING (exists, billing linked)"
            enable_required_apis "$EXISTING"
            say "Project ready: $EXISTING"
            printf '  Next:  ./scripts/start.sh\n\n'
            exit 0
        fi
        warn "$EXISTING is missing or has no billing — checking active gcloud project."
    fi
fi

# Check if active gcloud project is already usable before creating a new one
CURRENT_GCLOUD_PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
if [ -n "$CURRENT_GCLOUD_PROJECT" ] && [ "$CURRENT_GCLOUD_PROJECT" != "(unset)" ]; then
    if project_is_usable "$CURRENT_GCLOUD_PROJECT"; then
        printf '%s\n' "$CURRENT_GCLOUD_PROJECT" > "$PROJECT_FILE"
        tick "reusing active project $CURRENT_GCLOUD_PROJECT (exists, billing linked)"
        enable_required_apis "$CURRENT_GCLOUD_PROJECT"
        say "Project ready: $CURRENT_GCLOUD_PROJECT"
        printf '  Next:  ./scripts/start.sh\n\n'
        exit 0
    fi
fi

# ── 2 · pick a billing account ───────────────────────────────────────────────
say "1 · Billing account"

BILLING_LIST="$(gcloud billing accounts list \
    --filter="open=true" \
    --format="value(displayName,name)" 2>/dev/null || true)"

if [ -z "$BILLING_LIST" ]; then
    die "No open billing account on this Google account." \
        "This lab calls Gemini on Vertex AI / Google Enterprise Agent Platform, which needs billing enabled." \
        "" \
        "If you were given a Google Cloud credit for this session, claim it" \
        "first — it takes about a minute and creates the billing account for" \
        "you. Then re-run:" \
        "" \
        "  ./scripts/setup_project.sh" \
        "" \
        "No credit? Any Google Cloud account with billing works, including" \
        "the free trial:" \
        "  https://console.cloud.google.com/freetrial" \
        "" \
        "Already claimed one? Check that gcloud is signed in as the same" \
        "account you claimed it with:" \
        "  gcloud auth list"
fi

OPEN_ACCOUNTS=()
while IFS= read -r line; do
    [ -n "$line" ] && OPEN_ACCOUNTS+=("$line")
done <<< "$BILLING_LIST"

ACCOUNT_LINE=""
if [ -n "${BILLING_ACCOUNT_ID:-}" ]; then
    WANTED_ID="${BILLING_ACCOUNT_ID#billingAccounts/}"
    for line in "${OPEN_ACCOUNTS[@]}"; do
        candidate_name="${line##*$'\t'}"
        candidate_id="${candidate_name#billingAccounts/}"
        if [ "$candidate_id" = "$WANTED_ID" ]; then
            ACCOUNT_LINE="$line"
            break
        fi
    done
    if [ -z "$ACCOUNT_LINE" ]; then
        die "BILLING_ACCOUNT_ID '$BILLING_ACCOUNT_ID' was not found among your open billing accounts." \
            "Run this to see your open billing accounts:" \
            "  gcloud billing accounts list --filter='open=true'"
    fi
    info "using billing account from BILLING_ACCOUNT_ID"
else
    GDP_LINE="$(printf '%s\n' "$BILLING_LIST" \
        | grep -iE '^\[[0-9]{4}-[0-9]{2}-[0-9]{2}\][[:space:]]*GDP[[:space:]]+Credit:' \
        | sort -r | head -1 || true)"

    if [ -n "$GDP_LINE" ]; then
        ACCOUNT_LINE="$GDP_LINE"
        info "using the newest GDP Credit account"
    elif [ "${#OPEN_ACCOUNTS[@]}" -eq 1 ]; then
        ACCOUNT_LINE="${OPEN_ACCOUNTS[0]}"
        info "no GDP Credit account found — using your open billing account"
    else
        ACCOUNT_MENU=()
        for i in "${!OPEN_ACCOUNTS[@]}"; do
            line="${OPEN_ACCOUNTS[$i]}"
            cname="${line##*$'\t'}"
            cid="${cname#billingAccounts/}"
            cdisplay="${line%%$'\t'*}"
            ACCOUNT_MENU+=("  $((i + 1))) ${cdisplay} (${cid})")
        done

        if [ -t 0 ]; then
            info "multiple open billing accounts found — choose one:"
            for item in "${ACCOUNT_MENU[@]}"; do
                printf '%s\n' "$item"
            done
            while true; do
                printf '  Select a billing account [1-%d]: ' "${#OPEN_ACCOUNTS[@]}"
                if ! read -r choice; then
                    die "No billing account selected." \
                        "Re-run and pick a number, or specify one explicitly:" \
                        "  BILLING_ACCOUNT_ID=<ID> ./scripts/setup_project.sh"
                fi
                if [[ "$choice" =~ ^[1-9][0-9]*$ ]] && [ "$choice" -le "${#OPEN_ACCOUNTS[@]}" ]; then
                    ACCOUNT_LINE="${OPEN_ACCOUNTS[$((choice - 1))]}"
                    break
                fi
                warn "Invalid selection '$choice' — enter a number between 1 and ${#OPEN_ACCOUNTS[@]}."
            done
        else
            die "Multiple open billing accounts found and stdin is not interactive." \
                "Available open billing accounts:" \
                "${ACCOUNT_MENU[@]}" \
                "" \
                "Re-run with the billing account ID you want to use:" \
                "  BILLING_ACCOUNT_ID=<ID> ./scripts/setup_project.sh"
        fi
    fi
fi

ACCOUNT_NAME="${ACCOUNT_LINE##*$'\t'}"
ACCOUNT_ID="${ACCOUNT_NAME#billingAccounts/}"
ACCOUNT_DISPLAY="${ACCOUNT_LINE%%$'\t'*}"

if [ -z "$ACCOUNT_ID" ]; then
    die "Could not read a billing account ID out of gcloud's output." \
        "Run this and link the project by hand:" \
        "  gcloud billing accounts list"
fi

tick "billing account: $ACCOUNT_DISPLAY ($ACCOUNT_ID)"

# ── 3 · create the project ───────────────────────────────────────────────────
say "2 · Project"

PROJECT_ID=""
CREATE_ERR=""
for _ in $(seq 1 "$CREATE_ATTEMPTS"); do
    CANDIDATE="${PREFIX}$(printf '%04d' $((RANDOM % 10000)))"
    info "creating $CANDIDATE"
    if CREATE_ERR="$(gcloud projects create "$CANDIDATE" \
            --name="Vibetube Ads" 2>&1)"; then
        PROJECT_ID="$CANDIDATE"
        break
    fi
    warn "$CANDIDATE was refused, trying another ID"
done

if [ -z "$PROJECT_ID" ]; then
    die "Could not create a project." \
        "gcloud said:" \
        "" \
        "$CREATE_ERR" \
        "" \
        "Usual causes: you are at your project quota, or your account is in" \
        "an organization that does not let you create projects." \
        "" \
        "Create one by hand instead — it takes a minute:" \
        "  1. https://console.cloud.google.com/projectcreate" \
        "  2. give it any name, note the PROJECT ID it assigns" \
        "  3. link billing:  Billing → Link a billing account" \
        "  4. tell this lab about it:" \
        "       echo YOUR_PROJECT_ID > ~/project_id.txt" \
        "       gcloud config set project YOUR_PROJECT_ID" \
        "  5. re-run ./scripts/setup_project.sh — it will pick that project up"
fi

tick "created $PROJECT_ID"

# ── 4 · link billing, record, and select ─────────────────────────────────────
if ! LINK_ERR="$(gcloud billing projects link "$PROJECT_ID" \
        --billing-account="$ACCOUNT_ID" 2>&1)"; then
    die "Created $PROJECT_ID but could not link billing to it." \
        "gcloud said:" \
        "" \
        "$LINK_ERR" \
        "" \
        "Link it in the console, then re-run this script (it will reuse the" \
        "project, not make another one):" \
        "  https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT_ID"
fi
tick "billing linked"

printf '%s\n' "$PROJECT_ID" > "$PROJECT_FILE"
gcloud config set project "$PROJECT_ID" >/dev/null 2>&1
tick "recorded in $PROJECT_FILE and set as the active gcloud project"

# ── 5 · wait for the project to actually be allowed to serve ─────────────────
say "3 · Waiting for the project to come up"
info "a brand new project answers 403 for a minute or so — this is normal"

deadline=$(( SECONDS + READY_TIMEOUT ))
ready=0
while [ "$SECONDS" -lt "$deadline" ]; do
    if [ "$(gcloud billing projects describe "$PROJECT_ID" \
                --format='value(billingEnabled)' 2>/dev/null)" = "True" ] \
       && gcloud services list --enabled --project="$PROJECT_ID" \
                --limit=1 --format='value(config.name)' >/dev/null 2>&1; then
        ready=1
        break
    fi
    printf '  · not ready yet, retrying in %ss\n' "$READY_INTERVAL"
    sleep "$READY_INTERVAL"
done

if [ "$ready" -ne 1 ]; then
    die "$PROJECT_ID is created and billing-linked, but still not serving after ${READY_TIMEOUT}s." \
        "Nothing is broken — new projects sometimes take longer than this to" \
        "propagate. Wait a minute, then run:" \
        "" \
        "  ./scripts/setup_project.sh" \
        "" \
        "It will reuse $PROJECT_ID rather than create another project."
fi

tick "$PROJECT_ID is serving"

# ── 6 · enable required Google Cloud APIs ────────────────────────────────────
enable_required_apis "$PROJECT_ID"

say "Project ready: $PROJECT_ID"
printf '  Next:  ./scripts/start.sh\n\n'
