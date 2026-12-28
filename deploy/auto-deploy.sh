#!/usr/bin/env bash
# Deploys the Makerspace-Ashoka fork's main on this server when it has new commits.
# Started by the deploy job in .github/workflows/sync-upstream.yml. By hand:
#   deploy/auto-deploy.sh --force    deploy again even if nothing is new
set -euo pipefail

# All inside a function, so bash has read the whole file before git replaces it.
main() {
  cd "$(dirname "$(readlink -f "$0")")/.."
  exec 9>/run/lock/pretty-print-deploy.lock
  flock -n 9 || exit 0

  local state=/var/lib/pretty-print-deploy target
  mkdir -p "$state" && chmod 700 "$state"

  git fetch --quiet origin main
  target=$(git rev-parse origin/main)
  if [[ ${1:-} != --force ]]; then
    [[ $target == "$(cat "$state/deployed" 2>/dev/null)" ]] && exit 0
    # A commit that failed is not tried again on every run; the next commit is.
    [[ $target == "$(cat "$state/failed" 2>/dev/null)" ]] && exit 0
  fi

  # A restart would cut off a slice or an upload to a printer. Running prints are fine.
  if [[ -n $(docker compose ps -q --status running db) ]]; then
    local busy until=$((SECONDS + 3600)) said=
    while busy=$(sql "select (select count(*) from plates where status in ('slicing','sending')) + (select count(*) from calibrations where status in ('slicing','sending'))"); [[ $busy != 0 ]]; do
      if ((SECONDS > until)); then
        echo "Not deployed: still $busy slicing or being sent after an hour. Run the workflow again later."
        exit 1
      fi
      [[ $said ]] || echo "Waiting: $busy slicing or being sent to a printer."
      said=1
      sleep 10
    done
  fi

  echo "Deploying ${target:0:7}"
  trap 'echo "$target" > "$state/failed"; echo "FAILED to deploy ${target:0:7}. Fix it, then run deploy/auto-deploy.sh --force"' ERR
  git merge --quiet --ff-only "$target"
  # One image at a time: built together, Docker often loses its build helper halfway
  # (2 of 8 tries on this server; 0 of 16 in turn). Tried again in case it still does.
  local try
  for try in 1 2 3; do
    docker compose build --quiet slicer && docker compose build --quiet app && break
    if ((try == 3)); then false; fi
    echo "The build failed (try $try of 3). Trying again."
    sleep 10
  done

  if [[ -n $(docker compose ps -q --status running db) ]]; then
    mkdir -p backups && chmod 700 backups
    local file="backups/auto-$(date +%Y%m%d-%H%M%S).sql.gz"
    (umask 077; docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' < /dev/null | gzip > "$file.part")
    mv "$file.part" "$file"
    # Keep the newest 10 of these; other files in backups/ are left alone.
    ls -1t backups/auto-*.sql.gz | tail -n +11 | xargs -r rm --
  fi

  docker compose up -d --wait --wait-timeout 300
  echo "$target" > "$state/deployed"
  rm -f "$state/failed"
  trap - ERR
  docker image prune -f > /dev/null
  docker builder prune -f --filter until=168h > /dev/null
  echo "Deployed ${target:0:7}"
}

sql() {
  docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' sh "$1" < /dev/null
}

main "$@"
exit
