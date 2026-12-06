/**
 * H-11 slice b: the server nulls every `…Ils` figure of the leak hero / summary
 * for a role without ₪ (receiver, chef: G-07 strip), and the tRPC type now says
 * so. Owner, manager and bookkeeper always get every figure.
 *
 * `heroWithMoney` hands a screen the hero with its ₪ present, or `null` when it
 * is a stripped copy, so the screen renders nothing for that role instead of ₪0.
 * `leakPct` keeps its own type: it is legitimately null (no spend) for anyone.
 */
type WithIls<H> = { [K in keyof H]: K extends `${string}Ils` ? NonNullable<H[K]> : H[K] };

export function heroWithMoney<H extends object>(hero: H): WithIls<H> | null {
  for (const [key, value] of Object.entries(hero)) {
    if (key.endsWith('Ils') && value === null) return null;
  }
  return hero as WithIls<H>;
}
