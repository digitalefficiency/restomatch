#!/usr/bin/env bash
# A finished build on the sample month, with the server's clock on 30.12.2026, 12:00 in Israel. Nothing is sent.
#   APP_DB_URL=<what provision-rls --print-app-url printed, with this database's name> sample-server.sh <rm_sample…> <port> [clock]
# Run from the root of a checkout in which `pnpm --filter web build` has finished.
set -euo pipefail
D=$1; P=$2; C=${3:-2026-12-30 10:00:00}; PG=${PG:-postgres://postgres:postgres@localhost:5432}
cd apps/web; unset ANTHROPIC_API_KEY SENTRY_DSN REDIS_URL
export DATABASE_URL="$PG/$D" DATABASE_URL_APP="${APP_DB_URL:?}" NODE_ENV=production TZ=UTC NEXT_TELEMETRY_DISABLED=1
export RESEND_API_KEY=re_verify_placeholder EMAIL_FROM=verify@example.invalid CRON_SECRET=verify-placeholder-cron-secret
export SUPABASE_SERVICE_ROLE_KEY=verify-placeholder NEXT_PUBLIC_SUPABASE_URL=https://verify-placeholder.supabase.co NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=verify-placeholder
AUTH_SECRET=$(openssl rand -hex 24); AUTH_ENC_KEY=$(openssl rand -hex 32); export AUTH_SECRET AUTH_ENC_KEY AUTH_URL="http://localhost:$P" APP_URL="http://localhost:$P"
exec env LD_PRELOAD=/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1 FAKETIME="@$C" FAKETIME_DONT_FAKE_MONOTONIC=1 \
  node node_modules/next/dist/bin/next start -p "$P"
