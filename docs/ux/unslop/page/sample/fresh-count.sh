#!/usr/bin/env bash
# Forget a started count, so that the next picture starts from an untouched delivery: fresh-count.sh <database> <order id>
set -e; export PGPASSWORD=postgres
psql -q -h localhost -U postgres -d "$1" -v ON_ERROR_STOP=1 <<SQL
begin;
delete from gr_lines where gr_id in (select id from goods_receipts where po_id = '$2' and status = 'pending');
delete from goods_receipts where po_id = '$2' and status = 'pending';
commit;
SQL
