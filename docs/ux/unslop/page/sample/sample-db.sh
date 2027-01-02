#!/usr/bin/env bash
# A local database with the public site's sample month.
#   TEMPLATE=<local database after migrate and provision-rls> sample-db.sh <rm_sample…> [YYYY-MM-DD]
# Run from the root of a checkout that holds seed-sample-month.ts under apps/worker/scripts/. About a minute and a half.
set -euo pipefail
D=$1; T=${2:-2026-12-30}; PG=${PG:-postgres://postgres:postgres@localhost:5432}
case "$D" in rm_sample*) ;; *) echo "only databases named rm_sample*"; exit 1;; esac
case "$PG" in *@localhost:*|*@127.0.0.1:*) ;; *) echo "only a local server"; exit 1;; esac
psql "$PG/postgres" -qAt -c "drop database if exists $D with (force)" -c "create database $D template ${TEMPLATE:?}"
export DATABASE_URL="$PG/$D" DEMO_TODAY=$T
pnpm --silent --filter @restomatch/db seed
faketime -f "@$T 08:00:00" pnpm --silent --filter @restomatch/worker exec tsx scripts/seed-sample-month.ts
