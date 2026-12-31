import type { FC } from 'react';

/**
 * @deprecated Draws nothing. This was the green gradient bar; it is gone (UNSLOP-07, item 17 of the
 * report). The export stays while another branch still imports it.
 */
export const FlowBar: FC<{ className?: string }> = () => null;
