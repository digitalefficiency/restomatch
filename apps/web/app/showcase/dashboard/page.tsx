import { SAMPLE_CAUGHT_THIS_MONTH_ILS, ShowcaseEndCard } from '../_components/ShowcaseEndCard';
import { SampleOwnerHome } from './_components/SampleOwnerHome';

/** The demo's home: the product's owner home on one sample month, and the way to a check of your own. */
export default function DashboardPage() {
  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
      <SampleOwnerHome />
      <ShowcaseEndCard kind="dashboard" amountIls={SAMPLE_CAUGHT_THIS_MONTH_ILS} />
    </main>
  );
}
