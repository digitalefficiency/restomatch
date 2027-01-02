'use client';

import { Fragment } from 'react';
import { useDir } from '@/lib/i18n/client';
import { cn } from '../cn';
import { cutParts, letterDir } from './cut-parts';

export interface CutNameProps {
  name: string;
  /** How many lines the name may take before it is cut at a word. */
  lines: 1 | 2;
  /** The whole name, on as many lines as it needs (the picked row). */
  whole?: boolean;
  className?: string;
}

const CLAMP: Record<CutNameProps['lines'], string> = { 1: 'line-clamp-1', 2: 'line-clamp-2' };

/**
 * A name that may be too long for its place: cut between its words and never inside a number (`cut-parts.ts`). The text
 * is the name itself, so a reader, a search in the page and a copy get all of it. A name that reads the other way (Latin
 * on a Hebrew page) is cut at its own end, and keeps to the page's edge.
 */
export function CutName({ name, lines, whole = false, className }: CutNameProps) {
  const page = useDir();
  const { dir, parts } = cutParts(name, page);
  const turned = dir !== page;
  return (
    <span
      data-cut-name=""
      dir={turned ? dir : undefined}
      className={cn(whole ? 'block' : CLAMP[lines], 'break-words', turned && (page === 'rtl' ? 'text-right' : 'text-left'), className)}
    >
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 ? ' ' : null}
          {/* A part is on one line, except words of the other script longer than the line. */}
          <span className={cn('inline-block max-w-full', part.includes(' ') && (letterDir(part) ?? dir) === dir && 'whitespace-nowrap')}>{part}</span>
        </Fragment>
      ))}
    </span>
  );
}
