import type { FC } from 'react';

/**
 * @deprecated Draws nothing. This was the fading green line above a title (`direction="leak"`: the red
 * one); both are gone (UNSLOP-07, item 17 of the report). The export stays while another branch still
 * imports it. A sign that is really needed is a dot beside the title: `StatusDot`.
 */
export const FlowAccent: FC<{ direction?: 'flow' | 'leak'; className?: string }> = () => null;
