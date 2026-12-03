/** Should a reader offer to jump to a position another device saved? Pure, for tests. */
export type Place = { spineIndex: number; charOffset: number; at?: number; deviceId?: string };

export function offerResume(
  here: { place: Place | undefined; progress: number },
  there: { place: Place | undefined; progress: number },
  me: string,
  dismissedAt = 0,
): boolean {
  const remote = there.place;
  if (!remote || !remote.deviceId || remote.deviceId === me) return false;
  const at = remote.at || 0;
  if (at <= dismissedAt) return false;
  if (here.place?.at && at <= here.place.at) return false;
  if (!here.place) return true;
  if (remote.spineIndex !== here.place.spineIndex) return true;
  return Math.abs(there.progress - here.progress) > 0.01;
}

export function percentLabel(progress: number): string {
  return `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`;
}
