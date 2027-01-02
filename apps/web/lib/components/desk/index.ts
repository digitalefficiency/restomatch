export { SplitPane } from './SplitPane';
export { Peek } from './Peek';
export { deskKeyOf, isTypingTarget, moveIndex } from './keys';
export type { DeskKey } from './keys';
export { useMediaQuery } from './useMediaQuery';
// DS3-04 · the approvals desk's primitives
export { deskActionOf, deskJumpOf, numLockOff } from './keys';
export type { DeskAction, DeskActionOptions, DeskJump } from './keys';
export { UndoToast } from './UndoToast';
export type { UndoToastProps } from './UndoToast';
export { MatchTable } from './MatchTable';
export type { MatchTableProps, MatchCellView, MatchRow, MatchColumn } from './MatchTable';
export { useActionBarHeight } from './useActionBarHeight';
// UI-13 · a name cut between its words, never inside a number
export { CutName } from './CutName';
export type { CutNameProps } from './CutName';
