import { routeAccess } from '@/lib/roleLens';
import { notFound, redirect } from 'next/navigation';
import { auth } from '@/auth';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { Breadcrumbs, SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { components } from '@/lib/i18n/messages/components';
import { recipes as recipesNs } from '@/lib/i18n/messages/recipes';
import { RecipeEditor } from '../recipe-editor';
import { buildPreviewInput, newDraft } from '../workbench';

export default async function NewRecipePage({ searchParams }: { searchParams: Promise<{ sub?: string }> }) {
  const { caller, seed, Seeded } = await createPageSeed();
  const { enabled } = await caller.recipes.enabled();
  if (!enabled) notFound();
  // Owner decision I3 via the IA lens: a read-only role (the bookkeeper) reads recipes but never creates one.
  const role = (await auth())?.user?.role;
  if (role && routeAccess(role, '/dashboard/recipes/new') !== 'edit') redirect('/dashboard/recipes');
  const [{ sub }, t, tc] = await Promise.all([searchParams, getT(recipesNs), getT(components)]);
  const isSub = sub === '1';
  const title = isSub ? t('editor.titleNewSub') : t('editor.titleNew');
  const { input } = buildPreviewInput(newDraft(isSub));
  await Promise.allSettled([seed.recipes.subRecipes(), ...(input ? [seed.recipes.preview(input)] : [])]);
  return (
    <div>
      <Breadcrumbs label={tc('breadcrumbs.label')} items={[{ label: t('breadcrumb'), href: '/dashboard/recipes' }, { label: title }]} />
      <SectionHeader level={1} title={title} />
      <Seeded>
        <RecipeEditor startAsSub={isSub} />
      </Seeded>
    </div>
  );
}
