export type Standing = {
  rank: number;
  name: string;
  points: number;
  predictions: number;
  correct: number;
};
export type Board = {
  matchId: string;
  round: number;
  version: number;
  entries: Standing[];
  more: boolean;
  me?: Standing | null;
};
export function newer(
  next: Pick<Board, 'round' | 'version'>,
  current?: Pick<Board, 'round' | 'version'>,
) {
  return (
    !current ||
    next.round > current.round ||
    (next.round === current.round && next.version > current.version)
  );
}
