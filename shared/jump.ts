/**
 * Opening a highlight (from the Vault or the highlights list) is a visit, not a new reading place.
 * While visiting, the saved place stays put until the reader reads on to it or picks "Continue here".
 */
export type JumpEvent = "jump" | "move" | "continue";

/**
 * May the place now on screen become the saved reading position after a highlight jump?
 * - The jump itself never saves.
 * - A later move saves only once it reaches or passes the saved progress, so progress never moves backwards.
 * - "Continue here" saves the place on screen, wherever it is.
 */
export function jumpMaySave(event: JumpEvent, savedProgress: number, hereProgress: number): boolean {
  if (event === "continue") return true;
  if (event === "jump") return false;
  return hereProgress + 0.002 >= savedProgress;
}
