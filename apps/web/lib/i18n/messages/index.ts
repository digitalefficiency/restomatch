/**
 * Registry of every message namespace. Import a namespace directly from its
 * folder in components (keeps client bundles small); this barrel exists for
 * the parity test and tooling. Add a new namespace here when you create one.
 */
import { common } from './common';
import { admin } from './admin';
import { approvals } from './approvals';
import { auth } from './auth';
import { catalog } from './catalog';
import { chain } from './chain';
import { components } from './components';
import { contracts } from './contracts';
import { supplierConfirm } from './supplierConfirm';
import { dockPrice } from './dockPrice';
import { emails } from './emails';
import { accounting } from './accounting';
import { ingest } from './ingest';
import { integrations } from './integrations';
import { invoices } from './invoices';
import { landing } from './landing';
import { leaks } from './leaks';
import { marketing } from './marketing';
import { nav } from './nav';
import { navShell } from './nav/shell';
import { onboarding } from './onboarding';
import { orders } from './orders';
import { overview } from './overview';
import { payRun } from './payRun';
import { products } from './products';
import { receiving } from './receiving';
import { receivingDelivery } from './receiving/delivery';
import { walkIn } from './walkIn';
import { deliveryNote } from './deliveryNote';
import { leakProof } from './leakProof';
import { recovery } from './recovery';
import { reports } from './reports';
import { receiverLangs } from './receiverLangs';
import { ask } from './ask';
import { recipes } from './recipes';
import { inventory } from './inventory';
import { scans } from './scans';
import { settings } from './settings';
import { showcase } from './showcase';
import { suppliers } from './suppliers';
import { team } from './team';
import { views } from './views';
import { leakCheck } from './leakCheck';
import { growth } from './growth';
import { vat } from './vat';
import { explain } from './explain';
import { automations } from './automations';
import { missingDocs } from './missingDocs';

export const ALL_NAMESPACES = [
  common,
  admin,
  approvals,
  auth,
  catalog,
  chain,
  components,
  contracts,
  supplierConfirm,
  dockPrice,
  emails,
  accounting,
  ingest,
  integrations,
  invoices,
  landing,
  leaks,
  marketing,
  nav,
  navShell,
  onboarding,
  orders,
  overview,
  payRun,
  products,
  receiving,
  receivingDelivery,
  leakProof,
  recovery,
  reports,
  receiverLangs,
  ask,
  recipes,
  inventory,
  scans,
  settings,
  showcase,
  suppliers,
  team,
  views,
  leakCheck,
  growth,
  vat,
  explain,
  automations,
  missingDocs,
  walkIn,
  deliveryNote,
] as const;

export { common, admin, approvals, auth, catalog, chain, components, contracts, supplierConfirm, dockPrice, emails, accounting, ingest, integrations, invoices, landing, leakProof, leaks, marketing, nav, onboarding, orders, overview, products, receiving, receivingDelivery, recovery, receiverLangs, ask, recipes, inventory, scans, settings, showcase, suppliers, team, views, leakCheck, growth, vat, explain };
