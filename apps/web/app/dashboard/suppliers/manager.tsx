'use client';

import { TermsPicker } from './terms-picker';
import { TimeField } from './time-field';
import { businessIdProblem, telHref, termsProblem, termsStringOf, termsValueOf } from './terms';
import { waLink } from '@/lib/messageTemplates';
import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { WithOriginal } from '@/lib/i18n/original';
import Link from 'next/link';
import type { DeliverySchedule } from '@restomatch/db';
import { Pencil, Plus, Power, Search, Truck } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  LateError,
  Select,
  Skeleton,
  displayName,
  friendlyError,
  trpcErrorCode,
  useToast,
  useSingleFlight,
} from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatPercent } from '@/lib/i18n/format';
import { components } from '@/lib/i18n/messages/components';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import {
  DAY_KEYS,
  duplicateKindOf,
  emptyForm,
  matchesSupplierFilter,
  parsePaymentTerms,
  toCreateInput,
  validateSupplierForm,
  type Day,
  type FormState,
  type VatChoice,
} from './form-logic';

/**
 * Locally-declared row shape (the fields this manager uses). Avoids deriving
 * from the tRPC AppRouter output type, whose inference becomes too complex for
 * `inferRouterOutputs[...]` indexing as the router grows.
 */
interface Supplier {
  id: string;
  name: string;
  nameEn: string | null;
  businessId: string | null;
  contactEmail: string | null;
  contactWhatsapp: string | null;
  paymentTerms: string | null;
  vatRate: string | null;
  deliverySchedule: DeliverySchedule | null;
  active: boolean;
  sourcePlatform: string | null;
}

/** Supplier setup CRUD — list, filter, create, soft-deactivate. */
/** `canEdit` false (roles that can't write suppliers): no add / deactivate controls — the server refuses them anyway. */
export function SupplierManager({ canEdit = true }: { canEdit?: boolean } = {}) {
  const t = useT(suppliersNs);
  const tc = useT(components);
  const toast = useToast();
  const once = useSingleFlight();
  const utils = trpc.useUtils();
  const list = trpc.suppliers.list.useQuery({ includeInactive: true });
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  // Reactivation refused for a duplicate ח.פ. — ask, then retry with allowDuplicate.
  const [reactivate, setReactivate] = useState<Supplier | null>(null);

  const invalidate = () => utils.suppliers.list.invalidate();
  const create = trpc.suppliers.create.useMutation({
    onSuccess: (row) => {
      setCreating(false);
      toast.success(t('manager.created', { name: row.name }));
      void invalidate();
    },
  });
  const setActive = trpc.suppliers.setActive.useMutation({
    onSuccess: (row) => {
      toast.success(t(row.active ? 'manager.activated' : 'manager.deactivated', { name: row.name }));
      void invalidate();
    },
    onError: (e, vars) => {
      const s = suppliersList().find((x) => x.id === vars.supplierId);
      if (vars.active && !vars.allowDuplicate && duplicateKindOf(trpcErrorCode(e)) === 'businessId' && s) {
        setReactivate(s);
        return;
      }
      toast.error(friendlyError(e, tc));
    },
    onSettled: () => setTogglingId(null),
  });
  const suppliersList = () => (list.data ?? []) as Supplier[];

  const suppliers = useMemo(() => (list.data ?? []) as Supplier[], [list.data]);
  const visible = useMemo(
    () => suppliers.filter((s) => matchesSupplierFilter(s, filter)),
    [suppliers, filter],
  );

  if (list.isLoading) {
    return (
      <div role="status" aria-label={t('manager.loading')} className="space-y-3">
        <Skeleton delayed className="mb-5 h-9" />
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} delayed className="h-28 rounded-card" />
        ))}
      </div>
    );
  }
  if (list.isLoadingError) {
    return <LateError message={t('manager.loadError')} error={list.error} retry={list.refetch} />;
  }

  const activeCount = suppliers.filter((s) => s.active).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm tabular-nums text-muted">
          {activeCount === suppliers.length
            ? t('manager.count', { count: suppliers.length })
            : t('manager.countActive', { active: activeCount, count: suppliers.length })}
        </p>
        <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
          {suppliers.length > 5 ? (
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('manager.filterPlaceholder')}
                aria-label={t('manager.filterLabel')}
                className="ps-9 text-sm"
              />
            </div>
          ) : null}
          {canEdit && !creating && (
            <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" /> {t('manager.add')}
            </Button>
          )}
        </div>
      </div>

      {creating && (
        <SupplierForm
          title={t('form.newTitle')}
          initial={emptyForm}
          submitting={create.isPending}
          error={create.error ? friendlyError(create.error, tc) : null}
          duplicate={duplicateKindOf(trpcErrorCode(create.error))}
          onCancel={() => {
            create.reset();
            setCreating(false);
          }}
          onSubmit={(form, allowDuplicate) =>
            once(() =>
              create.mutateAsync({ ...toCreateInput(form), ...(allowDuplicate ? { allowDuplicate: true } : {}) }),
            )
          }
        />
      )}

      {suppliers.length === 0 && !creating ? (
        <EmptyState
          kind="first-use"
          icon={<Truck />}
          title={t('manager.emptyTitle')}
          description={t('manager.emptyBody')}
          action={
            canEdit ? (
              <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" /> {t('manager.add')}
              </Button>
            ) : null
          }
        />
      ) : visible.length === 0 && suppliers.length > 0 ? (
        <EmptyState
          kind="no-results"
          title={t('manager.noMatch')}
          action={
            <Button variant="secondary" size="sm" onClick={() => setFilter('')}>
              {tc('ds.emptyState.clearFilters')}
            </Button>
          }
        />
      ) : (
        <ul className="space-y-3">
          {visible.map((s) => (
            <li key={s.id}>
              <SupplierRow
                supplier={s}
                canEdit={canEdit}
                onToggleActive={() => {
                  setTogglingId(s.id);
                  setActive.mutate({ supplierId: s.id, active: !s.active });
                }}
                toggling={togglingId === s.id}
              />
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={reactivate !== null}
        danger={false}
        title={t('duplicate.reactivateTitle')}
        body={reactivate ? <p>{t('duplicate.reactivateBody', { name: reactivate.name })}</p> : null}
        confirmLabel={t('duplicate.reactivateConfirm')}
        cancelLabel={t('duplicate.keep')}
        loading={setActive.isPending}
        onConfirm={() => {
          if (!reactivate) return;
          setTogglingId(reactivate.id);
          setActive.mutate({ supplierId: reactivate.id, active: true, allowDuplicate: true });
          setReactivate(null);
        }}
        onClose={() => setReactivate(null)}
      />
    </div>
  );
}

function SupplierRow({
  supplier,
  onToggleActive,
  canEdit = true,
  toggling,
}: {
  supplier: Supplier;
  onToggleActive: () => void;
  canEdit?: boolean;
  toggling: boolean;
}) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const name = displayName(supplier.name, supplier.nameEn, locale);
  const days = DAY_KEYS.filter((d) => supplier.deliverySchedule?.[d]?.length);
  // English shows the common Israeli shorthands translated; free text as written.
  const termsLabel = (raw: string): string => {
    const p = locale === 'he' ? null : parsePaymentTerms(raw);
    if (!p) return raw;
    if (p.kind === 'cash') return t('manager.termsCash');
    return p.days ? t('manager.termsEomPlus', { days: p.days }) : t('manager.termsEom');
  };
  return (
    <Card as="article" elevated className={supplier.active ? '' : 'opacity-70'}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/dashboard/suppliers/${supplier.id}`}
              className="truncate rounded text-base font-semibold text-ink underline-offset-4 hover:text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              {name.primary}
            </Link>
            {name.secondary ? (
              <span className="text-sm text-subtle" lang="he">
                {name.secondary}
              </span>
            ) : null}
            {!supplier.active && <Badge tone="neutral">{t('manager.inactive')}</Badge>}
            {supplier.sourcePlatform && <Badge tone="info">{supplier.sourcePlatform}</Badge>}
          </div>
          <p className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs text-subtle">
            {supplier.businessId && (
              <span className="tabular-nums">{t('manager.businessId', { id: supplier.businessId })}</span>
            )}
            {supplier.contactEmail && (
              <a href={`mailto:${supplier.contactEmail}`} dir="ltr" className="underline-offset-2 hover:text-primary hover:underline">
                {supplier.contactEmail}
              </a>
            )}
            {supplier.contactWhatsapp && (
              <span className="inline-flex items-center gap-2">
                <a
                  href={waLink(supplier.contactWhatsapp, '')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline-offset-2 hover:text-primary hover:underline"
                >
                  {t('form.whatsapp')}{' '}
                  <bdi dir="ltr" className="tabular-nums">
                    {supplier.contactWhatsapp}
                  </bdi>
                </a>
                <a href={telHref(supplier.contactWhatsapp)} className="underline-offset-2 hover:text-primary hover:underline">
                  {t('overview.call')}
                </a>
              </span>
            )}
            {supplier.paymentTerms && (
              <span>
                <WithOriginal
                  text={t('manager.paymentTerms', { terms: termsLabel(supplier.paymentTerms) })}
                  value={termsLabel(supplier.paymentTerms)}
                />
              </span>
            )}
            <span className="tabular-nums" data-testid="supplier-vat">
              {supplier.vatRate === null
                ? t('manager.vatDefault')
                : t('manager.vat', { rate: formatPercent(Number(supplier.vatRate), locale, 2) })}
            </span>
            {days.length > 0 ? (
              <span>
                {t('manager.delivery', {
                  days: days
                    .map((d) => `${t(`days.${d}`)} ${supplier.deliverySchedule![d]![0]}`)
                    .join(' · '),
                })}
              </span>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href={`/dashboard/suppliers/${supplier.id}`}
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink transition-all hover:border-primary/40 hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            {canEdit ? <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> : null}{' '}
            {canEdit ? t('manager.edit') : t('manager.view')}
          </Link>
          {canEdit ? (
            <Button variant="ghost" size="sm" loading={toggling} onClick={onToggleActive}>
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              {supplier.active ? t('manager.deactivate') : t('manager.activate')}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** Canonical supplier form — used for "new supplier" and the details tab. */
export function SupplierForm({
  title,
  initial,
  submitting,
  error,
  duplicate = null,
  onCancel,
  onSubmit,
  cancelLabel,
  storedVatRate = null,
}: {
  title: string;
  initial: FormState;
  submitting: boolean;
  error: string | null;
  /** The server refused a duplicate ח.פ. / name: show why and offer "save anyway". */
  duplicate?: 'businessId' | 'name' | null;
  onCancel: () => void;
  onSubmit: (form: FormState, allowDuplicate?: boolean) => void;
  cancelLabel?: string;
  /** The stored rate when it is neither 0% nor 18% (kept unless changed). */
  storedVatRate?: string | null;
}) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const [form, setForm] = useState<FormState>(initial);
  const [touched, setTouched] = useState(false);
  const errors = validateSupplierForm(form);
  // W2-11 · structured terms + the ח״פ check digit (an unchanged legacy ח״פ never blocks Save).
  const [terms, setTerms] = useState(() => termsValueOf(initial.paymentTerms));
  const bizErr = form.businessId !== initial.businessId ? businessIdProblem(form.businessId) : null;
  const blocked = errors.length > 0 || bizErr !== null || termsProblem(terms) !== null;
  // Dirty guard: leaving the page with unsaved edits asks first (beforeunload).
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const set =
    (k: Exclude<keyof FormState, 'schedule' | 'vatRate'>) => (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggleDay = (day: Day) => () =>
    setForm((f) => {
      const next = { ...f.schedule };
      if (next[day] !== undefined) delete next[day];
      else next[day] = '08:00';
      return { ...f, schedule: next };
    });
  const setDayTime = (day: Day) => (v: string) =>
    setForm((f) => ({ ...f, schedule: { ...f.schedule, [day]: v } }));
  const showErr = (k: 'nameRequired' | 'emailInvalid') => touched && errors.includes(k);

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const fields = e.currentTarget;
        // Drawn first: a field is marked as wrong only once the form was submitted.
        flushSync(() => setTouched(true));
        if (blocked) fields.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
        else onSubmit(form);
      }}
    >
    <Card elevated>
      <h3 className="mb-4 text-base font-semibold text-ink">{title}</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('form.name')} htmlFor="sup-name">
          <Input
            id="sup-name"
            value={form.name}
            onChange={set('name')}
            required
            maxLength={200}
            placeholder={t('form.namePlaceholder')}
            aria-invalid={showErr('nameRequired') || undefined}
          />
          {showErr('nameRequired') ? (
            <p className="mt-1 text-xs text-danger">{t('form.nameRequired')}</p>
          ) : null}
        </Field>
        <Field label={t('form.nameEn')} htmlFor="sup-name-en" hint={t('form.nameEnHint')}>
          <Input
            id="sup-name-en"
            value={form.nameEn}
            onChange={set('nameEn')}
            maxLength={200}
            dir="ltr"
            lang="en"
            placeholder={t('form.nameEnPlaceholder')}
            aria-describedby="sup-name-en-hint"
          />
        </Field>
        <Field label={t('form.businessId')} htmlFor="sup-biz">
          <Input
            id="sup-biz"
            value={form.businessId}
            onChange={set('businessId')}
            maxLength={11}
            inputMode="numeric"
            dir="ltr"
            placeholder="514…"
            aria-invalid={bizErr ? true : undefined}
            aria-describedby={bizErr ? 'sup-biz-err' : undefined}
          />
          {bizErr ? (
            <p id="sup-biz-err" className="mt-1 text-xs text-danger">
              {t(`bizId.${bizErr}`)}
            </p>
          ) : null}
        </Field>
        <Field label={t('form.email')} htmlFor="sup-email">
          <Input
            id="sup-email"
            type="email"
            value={form.contactEmail}
            onChange={set('contactEmail')}
            maxLength={200}
            dir="ltr"
            placeholder="orders@supplier.co.il"
            aria-invalid={showErr('emailInvalid') || undefined}
          />
          {showErr('emailInvalid') ? (
            <p className="mt-1 text-xs text-danger">{t('form.emailInvalid')}</p>
          ) : null}
        </Field>
        <Field label={t('form.whatsapp')} htmlFor="sup-wa">
          <Input
            id="sup-wa"
            type="tel"
            value={form.contactWhatsapp}
            onChange={set('contactWhatsapp')}
            maxLength={32}
            dir="ltr"
            placeholder="+9725…"
          />
        </Field>
        <Field label={t('form.paymentTerms')} htmlFor="sup-terms">
          <TermsPicker
            value={terms}
            showProblem={touched}
            onChange={(v) => {
              setTerms(v);
              setForm((f) => ({ ...f, paymentTerms: termsStringOf(v) }));
            }}
          />
        </Field>
        <Field label={t('form.vatRate')} htmlFor="sup-vat" hint={t('form.vatHint')}>
          <Select
            id="sup-vat"
            value={form.vatRate}
            onChange={(e) => setForm((f) => ({ ...f, vatRate: e.target.value as VatChoice }))}
            aria-describedby="sup-vat-hint"
          >
            <option value="0.18">{t('form.vatStandard')}</option>
            <option value="0">{t('form.vatProduce')}</option>
            <option value="default">{t('form.vatDefault')}</option>
            {initial.vatRate === 'other' && storedVatRate != null ? (
              <option value="other">{t('form.vatOther', { rate: formatPercent(Number(storedVatRate), locale, 2) })}</option>
            ) : null}
          </Select>
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-medium text-ink">{t('form.deliveryTitle')}</legend>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {DAY_KEYS.map((d) => {
              const active = form.schedule[d] !== undefined;
              return (
                <div
                  key={d}
                  className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                    active ? 'border-primary/40 bg-primary/5' : 'border-line'
                  }`}
                >
                  <input
                    id={`sup-day-${d}`}
                    type="checkbox"
                    checked={active}
                    onChange={toggleDay(d)}
                    className="h-4 w-4 accent-primary"
                  />
                  <label htmlFor={`sup-day-${d}`} className="flex min-h-11 min-w-0 flex-1 items-center truncate text-ink">
                    {t(`days.${d}`)}
                  </label>
                  {active ? (
                    <TimeField
                      id={`sup-day-time-${d}`}
                      label={t(`days.${d}`)}
                      value={form.schedule[d] ?? ''}
                      onChange={setDayTime(d)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-subtle">{t('form.deliveryHint')}</p>
        </fieldset>
      </div>
      {duplicate ? (
        <div
          role="alert"
          className={`mt-3 rounded-xl border p-3 text-sm ${
            duplicate === 'businessId' ? 'border-danger/40 bg-danger/5' : 'border-warn/40 bg-warn/5'
          }`}
        >
          <p className={`font-semibold ${duplicate === 'businessId' ? 'text-danger' : 'text-warn'}`}>
            {t(duplicate === 'businessId' ? 'duplicate.businessIdTitle' : 'duplicate.nameTitle')}
          </p>
          <p className="mt-1 text-ink">
            {t(duplicate === 'businessId' ? 'duplicate.businessIdBody' : 'duplicate.nameBody')}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-2"
            loading={submitting}
            onClick={() => onSubmit(form, true)}
          >
            {t('duplicate.saveAnyway')}
          </Button>
        </div>
      ) : error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="sticky bottom-0 z-10 -mx-4 mt-4 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3 sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
        {dirty ? (
          <span className="w-full text-xs text-muted sm:w-auto" data-testid="supplier-form-dirty">
            {t('form.unsaved')}
          </span>
        ) : null}
        <Button type="submit" variant="primary" size="sm" loading={submitting}>
          {t('form.save')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setForm(initial);
            setTouched(false);
            onCancel();
          }}
        >
          {cancelLabel ?? t('form.cancel')}
        </Button>
      </div>
    </Card>
    </form>
  );
}
