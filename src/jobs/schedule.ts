/**
 * Wall-clock scheduling. Times are in the process time zone: the container sets TZ=Europe/Rome.
 * Each function returns a cancel function.
 */

function scheduleNext(next: (now: Date) => Date, fn: () => void): () => void {
  let timer: NodeJS.Timeout;
  const arm = () => {
    const now = new Date();
    timer = setTimeout(() => {
      fn();
      arm();
    }, Math.max(1000, next(now).getTime() - now.getTime()));
  };
  arm();
  return () => clearTimeout(timer);
}

/** Every `seconds`, from now: for looks too frequent to be worth aligning to the clock. */
export function everySeconds(seconds: number, fn: () => void): () => void {
  const timer = setInterval(fn, seconds * 1000);
  return () => clearInterval(timer);
}

/** Every hour at the given minute. */
export function hourlyAt(minute: number, fn: () => void): () => void {
  return scheduleNext((now) => {
    const next = new Date(now);
    next.setMinutes(minute, 0, 0);
    if (next <= now) next.setHours(next.getHours() + 1);
    return next;
  }, fn);
}

/** Every day at the given local time (DST changes handled by the Date arithmetic). */
export function dailyAt(hour: number, minute: number, fn: () => void): () => void {
  return scheduleNext((now) => {
    const next = new Date(now);
    next.setHours(hour, minute, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next;
  }, fn);
}

/** Every week on `weekday` (0 = Sunday … 6 = Saturday) at the given local time. */
export function weeklyAt(weekday: number, hour: number, minute: number, fn: () => void): () => void {
  return scheduleNext((now) => nextWeekly(now, weekday, hour, minute), fn);
}

/** Next occurrence of `weekday` at hh:mm local time, strictly after `now`. */
export function nextWeekly(now: Date, weekday: number, hour: number, minute: number): Date {
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  next.setDate(next.getDate() + ((weekday - next.getDay() + 7) % 7));
  if (next <= now) next.setDate(next.getDate() + 7);
  return next;
}

/** Every `minutes` minutes, aligned on the hour plus `offset` (e.g. every 15 minutes at :02, :17, …). */
export function everyMinutes(minutes: number, offset: number, fn: () => void): () => void {
  return scheduleNext((now) => {
    const next = new Date(now);
    next.setSeconds(0, 0);
    const m = next.getMinutes();
    const slot = Math.floor((m - offset) / minutes) * minutes + offset + minutes;
    next.setMinutes(slot);
    if (next <= now) next.setMinutes(next.getMinutes() + minutes);
    return next;
  }, fn);
}
