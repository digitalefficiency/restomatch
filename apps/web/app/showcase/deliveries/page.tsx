import { redirect } from 'next/navigation';

/**
 * Delivery tracking left the demo until the product has such a screen (UNSLOP-02). The address
 * stays alive for old links and leads to the demo's opening page.
 */
export default function ShowcaseDeliveries(): never {
  redirect('/showcase');
}
