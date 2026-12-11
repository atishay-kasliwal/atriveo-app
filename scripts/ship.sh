#!/usr/bin/env bash
# One command from your Mac to put the current commit into production: no GitHub Actions, no manual paste.
#
#   npm run ship                 test, ship changed files, check the live image has not drifted, build the dashboard and worker
#                                overlays on Oracle, restart them, check they are Up, then deploy the website
#   npm run ship -- --dry-run    print the plan (files, expected hashes, commands) and touch nothing
#   npm run ship -- --rollback   put the previous dashboard and workers back
#   npm run ship -- --init       once: record what is live now (see INIT_* below)
#   Options: --skip-tests  --skip-website  --backfill  --yes (do not stop at the confirmation)
#            --only-scraper  rebuild just the scraper containers (no overlay, no dashboard or worker restart)
#            --restart  recreate the running containers from the current images (picks up changed settings in dashboard.env); ships nothing
#            --check-only  read the live state and run the drift check, then stop (changes nothing)
#            --scraper  (re)build and start the scraper containers from github.com/atishay-kasliwal/job-pipeline (SCRAPER_REF=main)
#
# What it protects against: overwriting a file on the server that someone changed there. Before anything is replaced, each file
# it will overwrite is hashed inside the LIVE image and compared with the hash of that file at the last shipped commit. A
# difference stops the run and prints the files. State (what is live, what was live before) is kept on Oracle in ship-state.env.
set -euo pipefail

HOST="${SHIP_HOST:-ubuntu@129.213.92.151}"
KEY="${SHIP_KEY:-$HOME/.ssh/atriveo_oracle}"
# Every container ship starts keeps at most 2 x 50 MB of logs.
LOG_CAP="--log-opt max-size=50m --log-opt max-file=2"
ROOT_REMOTE="${SHIP_ROOT:-atriveo-production}"           # relative to the remote home
SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20 "$HOST")
# What is live today (the Oct 23 deploy); used only by --init.
INIT_COMMIT="${INIT_COMMIT:-3f309439c}"
INIT_DASH_IMAGE="atriveo-dashboard:fit-3f309439c";    INIT_DASH_START="start-dashboard-fit-3f309439c.sh"
INIT_WORK_IMAGE="atriveo-dashboard:workers-fit-3f309439c"
INIT_WORK_STARTS="start-resume-fast-fit-3f309439c.sh start-compiler-fit-3f309439c.sh"

DRY=0; ROLLBACK=0; INIT=0; TESTS=1; WEBSITE=1; BACKFILL=0; YES=0; SCRAPER=0; CHECK_ONLY=0; ONLY_SCRAPER=0; RESTART=0
SCRAPER_REPO="${SCRAPER_REPO:-https://github.com/atishay-kasliwal/job-pipeline}"; SCRAPER_REF="${SCRAPER_REF:-main}"
for a in "$@"; do case "$a" in
  --dry-run) DRY=1;; --rollback) ROLLBACK=1;; --init) INIT=1;; --skip-tests) TESTS=0;; --skip-website) WEBSITE=0;;
  --backfill) BACKFILL=1;; --scraper) SCRAPER=1;; --check-only) CHECK_ONLY=1;; --restart) RESTART=1;; --only-scraper) ONLY_SCRAPER=1; SCRAPER=1; WEBSITE=0; TESTS=0;; --yes) YES=1;; -h|--help) sed -n '2,14p' "$0"; exit 0;;
  *) echo "unknown option: $a" >&2; exit 2;; esac; done

cd "$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=ship-lib.sh
. scripts/ship-lib.sh
# shellcheck source=require-main.sh
. scripts/require-main.sh
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
run_remote() { if [ "$DRY" = 1 ]; then echo "[dry-run] ssh $HOST: $*"; else "${SSH[@]}" "$@"; fi; }
state() { "${SSH[@]}" "cat $ROOT_REMOTE/ship-state.env"; }

if [ "$INIT" = 1 ]; then
  say "Recording what is live"
  run_remote "cd $ROOT_REMOTE && printf 'DEPLOYED_COMMIT=%s\nDASH_IMAGE=%s\nDASH_START=%s\nWORK_IMAGE=%s\nWORK_STARTS=\"%s\"\nPREV_COMMIT=\nPREV_DASH_START=\nPREV_WORK_STARTS=\"\"\n' '$INIT_COMMIT' '$INIT_DASH_IMAGE' '$INIT_DASH_START' '$INIT_WORK_IMAGE' '$INIT_WORK_STARTS' > ship-state.env && cat ship-state.env"
  exit 0
fi

if [ "$ROLLBACK" = 1 ]; then
  say "Rolling back"
  S="$(state)"; eval "$S"
  [ -n "${PREV_DASH_START:-}" ] || { echo "Nothing to roll back to (no previous deploy recorded)." >&2; exit 1; }
  echo "dashboard -> $PREV_DASH_START   workers -> $PREV_WORK_STARTS"
  [ "$YES" = 1 ] || { read -r -p "Restart the previous dashboard and workers? [y/N] " r; [ "$r" = y ] || exit 1; }
  run_remote "cd $ROOT_REMOTE && ./$PREV_DASH_START && for s in $PREV_WORK_STARTS; do ./\$s; done && sed -i 's/^DEPLOYED_COMMIT=.*/DEPLOYED_COMMIT=$PREV_COMMIT/' ship-state.env && docker ps --format '{{.Names}}  {{.Image}}  {{.Status}}' | grep -E 'dashboard|resume'"
  echo "Rolled back. If the website was deployed for the newer commit, roll it back in Cloudflare Pages (atriveo-apply > Deployments > Rollback), then revert the change on main with a PR."
  exit 0
fi

# Only main goes to production (scripts/require-main.sh). Dry runs, checks and restarts ship nothing, so they may run anywhere.
[ "$DRY" = 1 ] || [ "$CHECK_ONLY" = 1 ] || [ "$RESTART" = 1 ] || [ "$ONLY_SCRAPER" = 1 ] || require_main

if [ "$RESTART" = 1 ]; then
  say "Restarting the containers from the current images (settings in dashboard.env are read again)"
  S="$(state)"; eval "$S"
  [ "$YES" = 1 ] || { read -r -p "Restart the dashboard, workers, health watch and after-scrape loop? [y/N] " r; [ "$r" = y ] || exit 1; }
  run_remote "cd ~/$ROOT_REMOTE && ./$DASH_START && for s in $WORK_STARTS; do ./\$s; done; \
    (docker rm -f atriveo-health >/dev/null 2>&1; docker run -d --name atriveo-health $LOG_CAP --restart unless-stopped --network atriveo-production --user 1001:1001 --env-file /home/ubuntu/atriveo-muse/private/dashboard.env $DASH_IMAGE node /app/scripts/health-watch.mjs --loop 900 >/dev/null && echo 'health watch restarted'); \
    if docker inspect atriveo-after-scrape >/dev/null 2>&1; then docker rm -f atriveo-after-scrape >/dev/null 2>&1; docker run -d --name atriveo-after-scrape $LOG_CAP --restart unless-stopped --network atriveo-production --user 1001:1001 -v /home/ubuntu/$ROOT_REMOTE/files:/home/ubuntu/$ROOT_REMOTE/files:ro -v /home/ubuntu/$ROOT_REMOTE/files/resumes:/Users/atishaykasliwal/Documents/tailored-resumes --env-file /home/ubuntu/atriveo-muse/private/dashboard.env $DASH_IMAGE sh /app/deploy/scraper/after-scrape.sh >/dev/null && echo 'after-scrape loop restarted'; fi; \
    sleep 6; docker ps --format '{{.Names}}  {{.Status}}' | sort | sed 's/^/  /'"
  exit 0
fi

COMMIT="$(git rev-parse --short HEAD)"
say "Commit $COMMIT on $(git branch --show-current)"
[ -z "$(git status --porcelain scripts data/ats src)" ] || { echo "Uncommitted changes in scripts/, data/ats or src: commit them first." >&2; git status --short scripts data/ats src | head; exit 1; }
git fetch -q origin 2>/dev/null || true
git branch -r --contains "$COMMIT" 2>/dev/null | grep -q origin || echo "note: $COMMIT is not on origin yet (push it so the code you ship is also saved)."

if [ "$DRY" = 1 ] && ! "${SSH[@]}" true 2>/dev/null; then
  DEPLOYED="${DEPLOYED_COMMIT:-$INIT_COMMIT}"; echo "[dry-run] no ssh: assuming the live commit is $DEPLOYED"
  DASH_IMAGE="$INIT_DASH_IMAGE"; DASH_START="$INIT_DASH_START"; WORK_IMAGE="$INIT_WORK_IMAGE"; WORK_STARTS="$INIT_WORK_STARTS"
else
  S="$(state)" || { echo "No ship-state on the server: run  npm run ship -- --init  once." >&2; exit 1; }
  eval "$S"; DEPLOYED="$DEPLOYED_COMMIT"
fi
git cat-file -e "$DEPLOYED^{commit}" 2>/dev/null || { echo "The live commit $DEPLOYED is not in this repo; fetch it first." >&2; exit 1; }
echo "live now: $DEPLOYED   dashboard $DASH_IMAGE   workers $WORK_IMAGE"
[ "$ONLY_SCRAPER" = 1 ] || [ "$DEPLOYED" != "$COMMIT" ] || { echo "The live commit is already $COMMIT."; [ "$WEBSITE" = 1 ] || exit 0; }

# Files that change on the server: everything under scripts/, data/ats, the resume bank (data/ac-bank) and the approved skills
# inventory (data/skill-inventory.json) that differs between the live commit and this one. The bank ships too (2026-11-16):
# resumes, Fit and the builder read it from the image, and leaving it out kept bank v66 live after v68 was merged.
CHANGED="$(git diff --name-only --diff-filter=ACMR "$DEPLOYED" HEAD -- scripts data/ats data/ac-bank data/skill-inventory.json deploy package.json package-lock.json | grep -v -e '^scripts/ship\.sh$' -e '^scripts/ship-lib\.sh$' -e '^scripts/ats/validate' -e '^scripts/test-' || true)"
SRC_CHANGED="$(git diff --name-only "$DEPLOYED" HEAD -- src public apply-public functions vite.apply.config.ts apply.html | head -1 || true)"
# The bank and the skills inventory also ship by content: every file whose hash in the live image differs from this commit.
# A commit diff alone missed bank changes merged before a ship that left data/ac-bank out (bank v66 stayed live after v68).
if [ "$ONLY_SCRAPER" != 1 ] && "${SSH[@]}" true 2>/dev/null; then
  LIVE_BANK="$("${SSH[@]}" "docker run --rm --entrypoint sh $DASH_IMAGE -c 'cd /app && sha256sum data/ac-bank/* data/skill-inventory.json 2>/dev/null; true'")"
  BANK_STALE="$(git ls-files data/ac-bank data/skill-inventory.json | while read -r f; do h="$(shasum -a 256 "$f" | cut -d' ' -f1)"; printf '%s\n' "$LIVE_BANK" | grep -qx "$h  $f" || echo "$f"; done)"
  # A website-only ship has no server files: grep finds nothing, and with pipefail that must not end the run.
  CHANGED="$(printf '%s\n%s\n' "$CHANGED" "$BANK_STALE" | { grep -v '^$' || true; } | sort -u)"
fi
if [ "$ONLY_SCRAPER" = 1 ]; then CHANGED="$(git ls-files deploy)"; fi
# The scraper step copies loop.sh, Dockerfile.loop and patch_storage.py from the shipped set, so --scraper always ships them, changed or not.
# The after-scrape loop's own scripts go with it (the two LinkedIn ones ran only on the Mac before, so they were never in the image).
if [ "$SCRAPER" = 1 ]; then CHANGED="$(printf '%s\n%s\n%s\n' "$CHANGED" "$(git ls-files deploy/scraper)" "$(git ls-files scripts/linkedin-apply-type.mjs scripts/linkedin-board-match.mjs)" | grep -v '^$' | sort -u)"; fi
# The scoring bundle ships whole whenever anything in it (or the Fit code around it) changes.
if echo "$CHANGED" | grep -q -E '^(data/ats|scripts/ats|scripts/(fit-|job-matching|applications-analytics|resume-queue|tailor-worker))'; then
  CHANGED="$(printf '%s\n%s\n' "$CHANGED" "$(bundle_files)" | grep -v '^$' | sort -u)"
fi
# Dependency manifests must travel together; the dashboard runs Node push delivery.
if echo "$CHANGED" | grep -q -E '^package(-lock)?\.json$'; then
  CHANGED="$(printf '%s\n%s\n' "$CHANGED" 'package.json' 'package-lock.json' | sort -u)"
fi
say "Files to ship ($(echo "$CHANGED" | grep -c . || true))"
echo "$CHANGED" | sed 's/^/  /'
[ -n "$CHANGED" ] || echo "  (no server files changed)"

if [ "$TESTS" = 1 ]; then
  say "Tests"
  if [ "$DRY" = 1 ]; then echo "[dry-run] tsc + fit/store tests"; else
    node --check scripts/tailor-server.mjs
    npx tsc -p tsconfig.app.json --noEmit
    node --test tests/ats/fit.test.mjs tests/review/fitStore.test.mjs tests/review/resumeStore.test.mjs tests/review/resumeRetention.test.mjs tests/review/pageFill.test.mjs
  fi
fi

if [ -n "$CHANGED" ] && [ "$ONLY_SCRAPER" != 1 ]; then
  say "Drift check: every file we will replace must be a version this repo has had (an older one is fine; one found nowhere in git is a server edit)"
  # shellcheck disable=SC2086
  FILES="$(echo $CHANGED)"
  for IMG in "$DASH_IMAGE" "$WORK_IMAGE"; do
    if [ "$DRY" = 1 ]; then echo "[dry-run] $IMG: hash the $(echo "$CHANGED" | wc -l | tr -d ' ') files that exist there and look each up in git history"; continue; fi
    SNIPPET="$(remote_hash_script $FILES)"
    LIVE="$("${SSH[@]}" "docker run --rm --entrypoint sh $IMG -c '$SNIPPET'")" || { echo "Could not read the files in $IMG over ssh." >&2; exit 1; }
    BAD=0
    while read -r hash path; do
      [ -n "$path" ] || continue
      if c="$(known_version "$path" "$hash")"; then
        [ "$c" = "$(git rev-parse HEAD)" ] || { [ "$(git show "HEAD:$path" 2>/dev/null | shasum -a 256 | cut -d' ' -f1)" = "$hash" ] || echo "  $IMG: $path is an older version (from ${c:0:9}); it will be replaced"; }
      else echo "  $IMG: $path matches NO version in git history: it was edited on the server" >&2; BAD=1; fi
    done <<< "$LIVE"
    [ "$BAD" = 0 ] || { echo; echo "STOP: copy the file(s) above out of $IMG, diff them, fold the changes into git, then run again." >&2; exit 1; }
    echo "  $IMG: ok"
  done
fi

if [ "$CHECK_ONLY" = 1 ]; then say "Check only: nothing was changed"; exit 0; fi

if [ "$YES" != 1 ] && [ "$DRY" != 1 ]; then read -r -p "Ship $COMMIT to Oracle and restart the dashboard and workers? [y/N] " r; [ "$r" = y ] || exit 1; fi

if [ "$ONLY_SCRAPER" = 1 ]; then
  say "Shipping the scraper files"
  if [ "$DRY" = 1 ]; then echo "[dry-run] tar deploy/ | ssh: extract to $ROOT_REMOTE/staging/ship-$COMMIT"; else
    COPYFILE_DISABLE=1 tar czf - deploy | "${SSH[@]}" "mkdir -p $ROOT_REMOTE/staging/ship-$COMMIT && tar xzf - -C $ROOT_REMOTE/staging/ship-$COMMIT 2>/dev/null; find $ROOT_REMOTE/staging/ship-$COMMIT -name '._*' -delete"
  fi
  CHANGED=""
fi
if [ -n "$CHANGED" ]; then
  say "Shipping"
  if [ "$DRY" = 1 ]; then echo "[dry-run] tar the files above | ssh: extract to $ROOT_REMOTE/staging/ship-$COMMIT"; else
    # shellcheck disable=SC2086
    COPYFILE_DISABLE=1 tar czf - $CHANGED | "${SSH[@]}" "mkdir -p $ROOT_REMOTE/staging/ship-$COMMIT && tar xzf - -C $ROOT_REMOTE/staging/ship-$COMMIT 2>/dev/null; find $ROOT_REMOTE/staging/ship-$COMMIT -name '._*' -delete"
  fi
  NEW_DASH_IMAGE="atriveo-dashboard:ship-$COMMIT"; NEW_WORK_IMAGE="atriveo-dashboard:workers-ship-$COMMIT"
  NEW_DASH_START="start-dashboard-ship-$COMMIT.sh"
  NEW_WORK_STARTS=""
  for s in $WORK_STARTS; do
    kind="$(echo "$s" | sed -E -e 's/^start-//' -e 's/-(fit|ship)-[0-9a-f]+\.sh$//' -e 's/-[a-z0-9]+-[0-9a-f]{9}\.sh$//')"
    NEW_WORK_STARTS="$NEW_WORK_STARTS start-$kind-ship-$COMMIT.sh"
  done
  NEW_WORK_STARTS="${NEW_WORK_STARTS# }"

  say "Building overlays and start scripts"
  # Each container's log is capped (2 x 50 MB): an uncapped one filled the disk on Nov 2 and took Mongo down with it.
  DASH_DEPS=""
  if echo "$CHANGED" | grep -q '^package.json$'; then
    DASH_DEPS='USER 0\nCOPY package.json package-lock.json /app/\nWORKDIR /app\nRUN npm ci --ignore-scripts\nUSER 1001:1001\n'
  fi
  # Each ship adds layers on top of the last one; past ~100 the overlay mount fails ("mount options is too long", Dec 10).
  # When an image has grown FLAT_AFTER layers past its first image, the new one is built flat instead: the first image,
  # then the whole /app of the running one copied in one layer. A flattened image must keep the old one's settings
  # (user, workdir, env, command) and its non-root files in /app, or the ship stops before anything is switched.
  FLAT_AFTER=30
  # The image to flatten onto: $2 (its first image) when the box still has it, or else the shallowest image on the box
  # that $1 was built on (its layers start $1's). Housekeeping prunes old tags (fit-3f309439c went, Dec 10); any older
  # ship image in the chain works, because every ship only adds files under /app (npm's cache in /root/.npm aside).
  BASE_OF="base_of() { if docker image inspect \$2 >/dev/null 2>&1; then echo \$2; return; fi; A=\$(docker image inspect -f '{{range .RootFS.Layers}}{{.}} {{end}}' \$1); best=; bn=999999; for i in \$(docker images --format '{{.Repository}}:{{.Tag}}' \${1%%:*} | grep -v '<none>'); do [ \"\$i\" = \"\$1\" ] && continue; m=\$(docker image inspect -f '{{range .RootFS.Layers}}{{.}} {{end}}' \$i 2>/dev/null); [ -n \"\$m\" ] || continue; case \"\$A\" in \"\$m\"*) n=\$(docker image inspect -f '{{len .RootFS.Layers}}' \$i); [ \$n -lt \$bn ] && { bn=\$n; best=\$i; };; esac; done; echo \$best; }"
  # $1 running image, $2 its first image, $3 Dockerfile; prints the FROM lines for it into the Dockerfile.
  FROM_OF="$BASE_OF; from_of() { L=\$(docker image inspect -f '{{len .RootFS.Layers}}' \$1); F=\$(base_of \$1 \$2); B=0; [ -n \"\$F\" ] && B=\$(docker image inspect -f '{{len .RootFS.Layers}}' \$F); if [ \"\$B\" -gt 0 ] && [ \$((L-B)) -gt $FLAT_AFTER ]; then echo \"flattening \$1 (\$L layers) onto \$F (\$B layers)\" >&2; printf 'FROM %s AS prev\nFROM %s\nCOPY --from=prev /app /app\n' \$1 \$F > \$3; touch \$3.flat; else printf 'FROM %s\n' \$1 > \$3; rm -f \$3.flat; fi; }"
  SAME_AS="same_as() { [ -e \$3.flat ] || return 0; c() { docker image inspect -f '{{json .Config.User}}{{json .Config.WorkingDir}}{{json .Config.Env}}{{json .Config.Cmd}}{{json .Config.Entrypoint}}' \$1; }; o() { docker run --rm --entrypoint sh \$1 -c 'find /app ! -user 0 2>/dev/null | wc -l'; }; [ \"\$(c \$1)\" = \"\$(c \$2)\" ] || { echo \"flattened \$2 has other settings than \$1: not shipping\" >&2; return 1; }; [ \"\$(o \$1)\" = \"\$(o \$2)\" ] || { echo \"flattened \$2 owns /app files differently from \$1: not shipping\" >&2; return 1; }; echo \"flattened \$2: same settings and owners as \$1\" >&2; }"
  OVERLAY="$FROM_OF; $SAME_AS; cd $ROOT_REMOTE/staging/ship-$COMMIT && mkdir -p scripts data deploy && from_of $DASH_IMAGE $INIT_DASH_IMAGE Dockerfile.dash && printf 'COPY scripts /app/scripts\nCOPY data /app/data\nCOPY deploy /app/deploy\n%b' '$DASH_DEPS' >> Dockerfile.dash && docker build -q -f Dockerfile.dash -t $NEW_DASH_IMAGE . && same_as $DASH_IMAGE $NEW_DASH_IMAGE Dockerfile.dash \
    && from_of $WORK_IMAGE $INIT_WORK_IMAGE Dockerfile.work && printf 'COPY scripts /app/scripts\nCOPY data /app/data\n' >> Dockerfile.work && docker build -q -f Dockerfile.work -t $NEW_WORK_IMAGE . && same_as $WORK_IMAGE $NEW_WORK_IMAGE Dockerfile.work \
    && cd ~/$ROOT_REMOTE && sed -e 's#$DASH_IMAGE#$NEW_DASH_IMAGE#' -e '/max-size=/!s#docker run -d #docker run -d $LOG_CAP #' $DASH_START > $NEW_DASH_START && chmod +x $NEW_DASH_START"
  i=0; for old in $WORK_STARTS; do i=$((i+1)); new="$(echo "$NEW_WORK_STARTS" | cut -d' ' -f$i)"; OVERLAY="$OVERLAY && sed -e 's#$WORK_IMAGE#$NEW_WORK_IMAGE#' -e '/max-size=/!s#docker run -d #docker run -d $LOG_CAP #' $old > $new && chmod +x $new"; done
  run_remote "$OVERLAY"
  # The overlays only add files; a layer copying only the changed files keeps everything else as it was.

  say "Restarting"
  run_remote "cd ~/$ROOT_REMOTE && ./$NEW_DASH_START && for s in $NEW_WORK_STARTS; do ./\$s; done; sleep 6; docker ps --format '{{.Names}}  {{.Image}}  {{.Status}}' | grep -E 'dashboard|resume'"
  # The health watch (alerts when scraping or the resume queue stops) runs from the same image, with the dashboard's settings.
  run_remote "docker rm -f atriveo-health >/dev/null 2>&1; docker run -d --name atriveo-health $LOG_CAP --restart unless-stopped --network atriveo-production --user 1001:1001 --env-file /home/ubuntu/atriveo-muse/private/dashboard.env $NEW_DASH_IMAGE node /app/scripts/health-watch.mjs --loop 900 >/dev/null && echo 'health watch started'"
  say "Health"
  if [ "$DRY" != 1 ]; then
    BAD="$("${SSH[@]}" "docker ps --format '{{.Names}} {{.Status}}' | grep -E 'dashboard|resume|health' | grep -v ' Up ' || true; docker ps -a --filter status=restarting --format '{{.Names}} restarting' | grep -E 'dashboard|resume' || true")"
    if [ -n "$BAD" ]; then echo "$BAD" >&2; echo "A container is not Up. Rolling back." >&2; "$0" --rollback --yes || true; exit 1; fi
    echo "  dashboard and workers are Up."
    say "Housekeeping (the disk filled up on Nov 2: build cache and old images are cleared after every good ship)"
    # Kept: this ship's images, the previous ones (for --rollback) and any image a container still uses. Build cache younger than
    # three days stays, so ships close together are still quick.
    # A flatbase-* tag is never removed (only ship-* tags are): it keeps an image to flatten onto (from_of) for good. The first
    # good ship without one tags the image base_of finds for the new image, or the new image itself when there is none.
    "${SSH[@]}" "$BASE_OF; fb() { docker image inspect \$2 >/dev/null 2>&1 && return 0; b=\$(base_of \$1 \$3); docker tag \${b:-\$1} \$2 && echo \"  kept \${b:-\$1} as \$2, the image a deep one is flattened onto\"; }; \
      fb $NEW_DASH_IMAGE atriveo-dashboard:flatbase-dash $INIT_DASH_IMAGE; fb $NEW_WORK_IMAGE atriveo-dashboard:flatbase-workers $INIT_WORK_IMAGE" || echo "  flatbase tags failed (the ship itself is fine)"
    "${SSH[@]}" "keep=\" $NEW_DASH_IMAGE $NEW_WORK_IMAGE $DASH_IMAGE $WORK_IMAGE \$(docker ps -a --format '{{.Image}}' | tr '\n' ' ') \"; \
      for img in \$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^atriveo-dashboard:(workers-)?ship-'); do case \"\$keep\" in *\" \$img \"*) ;; *) docker rmi \"\$img\" >/dev/null 2>&1 && echo \"  removed \$img\";; esac; done; \
      docker builder prune -f --filter until=72h >/dev/null; docker image prune -f >/dev/null; df -h / | tail -1 | awk '{print \"  disk: \" \$5 \" used, \" \$4 \" free\"}'" || echo "  housekeeping failed (the ship itself is fine)"
    "${SSH[@]}" "cd $ROOT_REMOTE && sed -i -e 's/^PREV_COMMIT=.*/PREV_COMMIT=$DEPLOYED/' -e 's/^PREV_DASH_START=.*/PREV_DASH_START=$DASH_START/' -e 's/^PREV_WORK_STARTS=.*/PREV_WORK_STARTS=\"$WORK_STARTS\"/' -e 's/^DEPLOYED_COMMIT=.*/DEPLOYED_COMMIT=$COMMIT/' -e 's#^DASH_IMAGE=.*#DASH_IMAGE=$NEW_DASH_IMAGE#' -e 's/^DASH_START=.*/DASH_START=$NEW_DASH_START/' -e 's#^WORK_IMAGE=.*#WORK_IMAGE=$NEW_WORK_IMAGE#' -e 's/^WORK_STARTS=.*/WORK_STARTS=\"$NEW_WORK_STARTS\"/' ship-state.env && cat ship-state.env"
  fi
fi

if [ "$SCRAPER" = 1 ]; then
  say "Scraper containers (job-pipeline@$SCRAPER_REF, and the after-scrape loop on the new dashboard image)"
  [ -n "${NEW_DASH_IMAGE:-}" ] || NEW_DASH_IMAGE="$DASH_IMAGE"
  STAGE="~/$ROOT_REMOTE/staging"
  run_remote "set -e; cd $STAGE && rm -rf scraper-src && git clone -q --depth 1 --branch $SCRAPER_REF $SCRAPER_REPO scraper-src && cd scraper-src \
    && JPSHA=\$(git rev-parse --short HEAD) && cp $STAGE/ship-$COMMIT/deploy/scraper/loop.sh ./loop.sh && cp $STAGE/ship-$COMMIT/deploy/scraper/Dockerfile.loop ./Dockerfile.loop && cp $STAGE/ship-$COMMIT/deploy/scraper/patch_storage.py ./patch_storage.py \
    && docker build -q -f Dockerfile.loop -t job-pipeline-scraper:\$JPSHA . \
    && (docker rm -f atriveo-scraper >/dev/null 2>&1 || true) \
    && docker run -d --name atriveo-scraper $LOG_CAP --restart unless-stopped --memory 1500m --cpus 1 --network atriveo-production --env-file /home/ubuntu/atriveo-muse/private/dashboard.env job-pipeline-scraper:\$JPSHA >/dev/null \
    && (docker rm -f atriveo-after-scrape >/dev/null 2>&1 || true) \
    && docker run -d --name atriveo-after-scrape $LOG_CAP --restart unless-stopped --network atriveo-production --user 1001:1001 -v /home/ubuntu/$ROOT_REMOTE/files:/home/ubuntu/$ROOT_REMOTE/files:ro -v /home/ubuntu/$ROOT_REMOTE/files/resumes:/Users/atishaykasliwal/Documents/tailored-resumes --env-file /home/ubuntu/atriveo-muse/private/dashboard.env $NEW_DASH_IMAGE sh /app/deploy/scraper/after-scrape.sh >/dev/null \
    && sleep 5 && docker ps --format '{{.Names}}  {{.Image}}  {{.Status}}' | grep -E 'scraper|after-scrape' && docker logs --tail 5 atriveo-scraper"
fi

if [ "$BACKFILL" = 1 ]; then say "Saving Fit on recent jobs"; run_remote "docker exec atriveo-dashboard node /app/scripts/fit-backfill.mjs --days 14 | tail -3"; fi

if [ "$WEBSITE" = 1 ] && { [ -n "$SRC_CHANGED" ] || [ "$DEPLOYED" = "$COMMIT" ]; }; then
  say "Website (after the backend, so the new pages find the fields they read)"
  if [ "$DRY" = 1 ]; then echo "[dry-run] npm run deploy:apply"; else npm run deploy:apply; fi
fi

say "Done: $COMMIT"
