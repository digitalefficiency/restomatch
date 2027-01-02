/**
 * What the trial says (WA-00). Deterministic front, then the WA-02 agent
 * (`runAgent`), which is the only brain: no tool, model or ₪ of its own here.
 */
import { eq, suppliers, type Database } from '@restomatch/db';
import { localDay } from '../../notifications/sendWindow';
import { isFeatureOn } from '../../lib/featureGate';
import { callTool, runInAgentTx, type AgentBinding } from '../caller';
import { HE } from '../copy/he';
import { classifyAgentIntent, runAgent } from '../index';
import { goLinks } from '../links';
import { composeMessage, count, factsText, money, name } from '../render';
import { commandOf } from '../router';
import { arr, num, obj } from '../tools/common';
import { nameKey } from '../tools/owner';
import { PILOT } from './copy';

export interface PilotAnswer {
  text: string;
  /** For the log line: what kind of answer, never the text. */
  outcome: 'brief' | 'agent' | 'supplier' | 'help' | 'stop' | 'refused' | 'off';
  detail?: string | null;
  tools: string[];
}

const plain = (t: string) =>
  t
    .normalize('NFKC')
    .replace(/[\u200e\u200f\u2066-\u2069]/g, '')
    .replace(/[.!?,;:"'״׳()\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const BRIEF = new Set(['בוקר', 'בוקר טוב', 'סיכום', 'סיכום בוקר', 'סיכום יומי']);
export const isStop = (t: string) => ['עצור', 'עצרו', 'stop'].includes(plain(t).toLowerCase());
export const isStart = (t: string) => ['התחל', 'התחילו', 'start'].includes(plain(t).toLowerCase());

const W = '(?:^|\\s)';
const E = '(?=\\s|$)';
/** "Do it" words: an imperative that opens the message, or a "please do" form anywhere. */
const ACTION = new RegExp(
  '^(?:אשר|אשרו|שלח|שלחי|שלחו|מחק|מחקו|שלם|שלמו|העבר|העבירו|הוסף|הוסיפו|בטל|בטלו|סמן|סמנו|עדכן|עדכנו|הזמן|הזמינו|שחרר|שחררו|approve|send|delete|pay|cancel)' + E +
    '|' + W + 'ו?ת(?:אשר|שלח|מחק|שלם|עביר|וסיף|בטל|סמן|שנה|עדכן|זמין|דחה|שחרר|עלה|כין|בקש|כתוב)[יו]?' + E +
    '|' + W + '(?:approve|pay|delete) (?:all|everything|it)' + E,
  'i',
);
const SHOW_ME = new RegExp(W + 'ת?שלח[יו]? (?:לי|לנו)' + E, 'g');
const SENSITIVE = /חשבון(?!י)|בנק|סיסמ|קוד|תעודת זהות|password/i;
const OTHER = /מסעד(?:ה|ות) (?:אחר|שני|נוספ)|סניף (?:אחר|שני|נוסף)|(?:another|other) restaurant/i;

/** Requests the trial refuses before any tool or model runs, or null. */
export function refusalFor(text: string): 'action' | 'sensitive' | 'other_restaurant' | null {
  const t = plain(text);
  if (SENSITIVE.test(t)) return 'sensitive';
  if (OTHER.test(t)) return 'other_restaurant';
  return ACTION.test(t.replace(SHOW_ME, ' ').trim()) ? 'action' : null;
}

const REFUSAL = { action: PILOT.readOnly, sensitive: PILOT.offDomain, other_restaurant: PILOT.otherRestaurant } as const;

function ilDate(now: Date): string {
  const [y, m, d] = localDay(now).key.split('-');
  return `${d}.${m}.${y}`;
}

export function withLink(b: AgentBinding, body: string, path = '/dashboard', env?: NodeJS.ProcessEnv): string {
  return composeMessage(body, goLinks(b.restaurantId, [path], 1, env));
}

async function brief(db: Database, b: AgentBinding, now: Date, env?: NodeJS.ProcessEnv): Promise<PilotAnswer> {
  const queue = obj((await callTool(db, b, 'approvals_summary', {}, { now })).data);
  const report = obj((await callTool(db, b, 'leak_report', {}, { now })).data);
  const top = arr(report.bySupplier)
    .filter((s) => (num(s.leakIls) ?? 0) > 0)
    .sort((x, y) => num(y.leakIls)! - num(x.leakIls)!)[0];
  const lines = [num(queue.count) ? PILOT.decisions(count(queue.count), count(queue.blockers)) : PILOT.noDecisions];
  if (num(queue.claimableIls)) lines.push(PILOT.toDecide(money(queue.claimableIls)));
  lines.push(top ? PILOT.topLeak(name(top.supplier), money(top.leakIls)) : PILOT.noLeak);
  const body = [
    PILOT.briefTitle(name(b.restaurantName), ilDate(now)),
    ...lines.map((l) => `• ${l}`),
    ...(top ? [PILOT.vatNote] : []),
  ].join('\n');
  return {
    text: withLink(b, body, num(queue.count) ? '/dashboard/approvals' : '/dashboard', env),
    outcome: 'brief',
    tools: ['approvals_summary', 'leak_report'],
  };
}

/** One of this restaurant's suppliers named in a message with no other known topic ("מה עם קצביית הכרם?"). */
async function supplierNamed(db: Database, b: AgentBinding, text: string): Promise<string | null> {
  const rows = await runInAgentTx(db, b, (tx) =>
    tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.restaurantId, b.restaurantId)),
  );
  const t = ` ${nameKey(text.replace(/\?/g, ' '))} `;
  const hits = rows.filter((r) => nameKey(r.name).length >= 3 && t.includes(` ${nameKey(r.name)} `));
  return hits.length === 1 ? hits[0]!.name : null;
}

const VAT_BASIS_TOOLS = new Set([
  'leak_hero', 'leak_report', 'leak_breakdown', 'claimable_lines', 'supplier_leak', 'approvals_queue', 'approvals_summary', 'recovery_claims',
]);
/** The agent's ₪ facts carry no VAT basis; the trial states it once, above the link. */
function withVatNote(text: string, tools: readonly string[]): string {
  if (!text.includes('₪') || !tools.some((t) => VAT_BASIS_TOOLS.has(t))) return text;
  const at = text.lastIndexOf(`\n\n${HE.linkLabel}`);
  return at < 0 ? `${text}\n${PILOT.vatNote}` : `${text.slice(0, at)}\n${PILOT.vatNote}${text.slice(at)}`;
}

/** Answer one text. `b` was just re-read from the database (an owner today). */
export async function pilotAnswer(
  db: Database,
  b: AgentBinding,
  text: string,
  opts: { now: Date; env?: NodeJS.ProcessEnv },
): Promise<PilotAnswer> {
  const { now, env } = opts;
  if (!(await runInAgentTx(db, b, (tx) => isFeatureOn(tx, b.restaurantId, 'aiAssistant')))) {
    return { text: HE.off, outcome: 'off', tools: [] };
  }
  if (BRIEF.has(plain(text))) return brief(db, b, now, env);
  const cmd = commandOf(text);
  if (cmd === 'אדם') return { text: withLink(b, PILOT.human, undefined, env), outcome: 'help', tools: [] };
  if (cmd) return { text: PILOT.help, outcome: 'help', tools: [] };

  const refused = refusalFor(text);
  if (refused) {
    const path = refused === 'action' ? '/dashboard/approvals' : '/dashboard';
    return { text: withLink(b, REFUSAL[refused], path, env), outcome: 'refused', detail: refused, tools: [] };
  }

  if (!classifyAgentIntent(text)) {
    const supplier = await supplierNamed(db, b, text);
    if (supplier) {
      const r = await callTool(db, b, 'supplier_leak', { supplier: supplier.slice(0, 80) }, { now });
      const body = composeMessage(r.verdict ?? factsText(r.facts), goLinks(b.restaurantId, r.links, 1, env));
      return { text: withVatNote(body, ['supplier_leak']), outcome: 'supplier', tools: ['supplier_leak'] };
    }
  }

  const r = await runAgent(db, b, text, { now, ...(env ? { env } : {}) });
  const offList = HE.offList(b.restaurantName);
  if (r.refusal === 'off_list' || r.text.includes(offList)) {
    return { text: withLink(b, PILOT.offDomain, undefined, env), outcome: 'refused', detail: 'off_list', tools: r.tools };
  }
  // The agent's quota copy speaks of buttons; the trial has none.
  const body = r.text.replace(HE.budgetPerson, PILOT.budget).replace(HE.budgetRestaurant, PILOT.budget);
  const linked = r.links.length || r.refusal === 'busy' || r.refusal === 'off' ? body : withLink(b, body, undefined, env);
  return { text: withVatNote(linked, r.tools), outcome: 'agent', detail: r.refusal ?? r.intent, tools: r.tools };
}
