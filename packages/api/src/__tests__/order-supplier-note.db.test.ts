import { testDbUrl } from '@restomatch/db';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, eq, notificationsOutbox, purchaseOrders, restaurants, suppliers } from '@restomatch/db';
import type { Session } from '../context';
import { appRouter } from '../index';
import { captureSourceRef } from '../orders/captureOrder';
import { loadOrderDocument } from '../orders/document';
import { ordersAutopilotHe } from '../orders/messages';
import { backorderSourceRef, PREPARED_NOTE, preparedSourceRef, supplierNoteOf } from '../orders/prepared';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * The note of an order the SYSTEM drafted is written for the restaurant ("check the supplier did
 * not bill…"). None of it may reach the supplier: e-mail, WhatsApp, PDF, or the text a person
 * sends from their own phone. What a person typed still prints.
 */
const db = createDb(testDbUrl());
let A: Tenant;
const caller = (role: Session['role'] = 'owner') =>
  appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role } });

const FOLLOW_UP = ordersAutopilotHe.backorderNotes('1A2B3C4D');
const BACKORDER_NOTE = [
  FOLLOW_UP,
  ordersAutopilotHe.backorderBilledInFull('עגבניות'),
  ordersAutopilotHe.backorderBilledInPart('מלפפונים'),
  ordersAutopilotHe.backorderInvoiceNotMatched,
].join('\n');
const INTERNAL = /לא נוסף|הוקטנה|מחייבת|לא חייב|הותאמה|בקשת זיכוי|מדריך ההזמנה/;

async function draft(over: { sourceRef?: string; notes: string }) {
  const { poId } = await caller().orders.createDraft({
    supplierId: A.supplierId,
    notes: over.notes,
    lines: [{ productId: A.productId, rawDescription: 'עגבניות', qty: 2, unit: 'kg', unitPriceExpected: 7 }],
  });
  if (over.sourceRef) await db.update(purchaseOrders).set({ sourceRef: over.sourceRef }).where(eq(purchaseOrders.id, poId));
  return poId;
}

/** Every text the supplier can get for this order; `doc.notes` is the one thing the PDF prints as a note. */
async function supplierTexts(poId: string) {
  const preview = await caller().orders.documentPreview({ poId });
  const byHand = await caller().orders.prepareManualSend({ poId });
  const loaded = await loadOrderDocument(db, A.restaurantId, poId, { mode: 'preview', userId: null });
  return { email: preview.emailText, whatsapp: preview.whatsappText, byHand: byHand.text, pdfNote: loaded!.doc.notes };
}

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  await db.update(restaurants).set({ settings: { features: { orderPricesOut: true } } } as never).where(eq(restaurants.id, A.restaurantId));
  await db.update(suppliers).set({ contactEmail: 'orders@supplier.test' }).where(eq(suppliers.id, A.supplierId));
});
afterAll(async () => {
  await resetDb(db);
});

describe("the supplier's copy of an order the system drafted", () => {
  it('backorder: only "השלמה להזמנה #…" in the e-mail, WhatsApp, PDF and by-hand text', async () => {
    const poId = await draft({ sourceRef: backorderSourceRef('gr9'), notes: BACKORDER_NOTE });
    const t = await supplierTexts(poId);
    for (const text of [t.byHand, t.email, t.whatsapp]) {
      expect(text).toContain(`הערות: ${FOLLOW_UP}`);
      expect(text).not.toMatch(INTERNAL);
    }
    expect(t.pdfNote).toBe(FOLLOW_UP);
  });

  it('prepared draft: no note at all', async () => {
    const poId = await draft({ sourceRef: preparedSourceRef(A.supplierId, '2026-11-15'), notes: PREPARED_NOTE });
    const t = await supplierTexts(poId);
    for (const text of [t.byHand, t.email, t.whatsapp]) {
      expect(text).not.toContain('הערות');
      expect(text).not.toMatch(INTERNAL);
    }
    expect(t.pdfNote).toBeNull();
  });

  it('the real send queues the clean text, and the restaurant keeps the full note', async () => {
    const poId = await draft({ sourceRef: backorderSourceRef('gr9'), notes: BACKORDER_NOTE });
    await caller().orders.placeOrder({ poId, channel: 'email' });
    const [row] = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.relatedEntityId, poId));
    expect(row!.body).toContain(FOLLOW_UP);
    expect(row!.body).not.toMatch(INTERNAL);
    const [po] = await db.select({ notes: purchaseOrders.notes }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    expect(po!.notes).toBe(BACKORDER_NOTE);
  });

  it('what a person typed still prints, whatever it says', async () => {
    const typed = 'להשאיר ליד הדלת האחורית\nבדקו שהספק לא חייב';
    const t = await supplierTexts(await draft({ notes: typed }));
    for (const text of [t.email, t.whatsapp, t.byHand]) expect(text).toContain(`הערות: ${typed}`);
    expect(t.pdfNote).toBe(typed);
  });

  it('a backorder note that does not start with the follow-up line prints nothing', () => {
    expect(supplierNoteOf({ sourceRef: 'au:A16b:x', notes: ordersAutopilotHe.backorderInvoiceNotMatched })).toBeNull();
    expect(supplierNoteOf({ sourceRef: 'au:A16b:x', notes: null })).toBeNull();
  });

  it('an order read out of a message never prints that message back to the supplier', async () => {
    const message = 'היי זה דני, תביאו מחר 20 קילו עגבניות. אם אין, נזמין מספק אחר';
    const t = await supplierTexts(await draft({ sourceRef: captureSourceRef(message), notes: message }));
    for (const text of [t.email, t.whatsapp, t.byHand]) {
      expect(text).not.toContain('דני');
      expect(text).not.toContain('הערות:');
    }
    expect(t.pdfNote).toBeNull();
    expect(supplierNoteOf({ sourceRef: 'capture:x', notes: 'הערה' })).toBeNull();
  });
});
