import { sql, type Database } from '@restomatch/db';
import type { IngestKind } from '@restomatch/ingest';

/** AU-10 · the documents that wait for a person, one group per sender, the largest first. */
export interface WaitingGroup {
  kind: IngestKind;
  sender: string;
  /** The supplier the sender is listed for, when it is one. */
  supplierName: string | null;
  supplierNameEn: string | null;
  /** On the list, so it waits only because the e-mail did not pass the sender check. */
  listed: boolean;
  /** The stored documents, oldest first: what one press sends to be read (at most 50 a press). */
  documentIds: string[];
  filenames: string[];
  /** Waiting, stored: may be more than one press takes. */
  waiting: number;
  /** Over the daily limit: nothing was stored, so there is nothing to approve. */
  notStored: number;
  lastAt: string;
}

export const GROUP_PRESS_LIMIT = 50;
const NAMES_SHOWN = 3;

export async function waitingGroups(db: Database, restaurantId: string, on: Record<IngestKind, boolean>): Promise<WaitingGroup[]> {
  const kinds = (['whatsapp', 'email'] as const).filter((k) => on[k]);
  if (kinds.length === 0) return [];
  const rows = (await db.execute(sql`
    select m.kind, m.sender, max(s.name) as supplier_name, max(s.name_en) as supplier_name_en,
           exists (select 1 from ingest_senders a where a.restaurant_id = ${restaurantId}::uuid and a.kind = m.kind and a.sender = m.sender) as listed,
           coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.filename) order by m.received_at, d.created_at, d.id) filter (where d.storage_path is not null), '[]'::jsonb) as docs,
           (count(*) filter (where d.storage_path is null))::int as not_stored,
           max(m.received_at) as last_at
      from ingest_documents d
      join ingest_messages m on m.id = d.message_id and m.restaurant_id = d.restaurant_id
      left join suppliers s on s.id = m.supplier_id and s.restaurant_id = m.restaurant_id
     where d.restaurant_id = ${restaurantId}::uuid and d.status = 'needs_review'
       and m.kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
     group by m.kind, m.sender
  `)) as unknown as Array<Record<string, unknown>>;
  return rows
    .map((r): WaitingGroup => {
      const docs = (r.docs as Array<{ id: string; name: string | null }>) ?? [];
      return {
        kind: r.kind as IngestKind,
        sender: String(r.sender),
        supplierName: (r.supplier_name as string | null) ?? null,
        supplierNameEn: (r.supplier_name_en as string | null) ?? null,
        listed: r.listed === true,
        documentIds: docs.slice(0, GROUP_PRESS_LIMIT).map((d) => d.id),
        filenames: docs.map((d) => d.name).filter((n): n is string => !!n).slice(0, NAMES_SHOWN),
        waiting: docs.length,
        notStored: Number(r.not_stored),
        lastAt: new Date(r.last_at as string | Date).toISOString(),
      };
    })
    .sort((a, b) => b.waiting - a.waiting || b.lastAt.localeCompare(a.lastAt) || a.sender.localeCompare(b.sender));
}
