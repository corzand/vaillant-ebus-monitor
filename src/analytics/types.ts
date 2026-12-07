/** Unix time in seconds, UTC. All timestamps in the app use this unit. */
export type UnixSeconds = number;

export interface Interval {
  start: UnixSeconds;
  end: UnixSeconds;
}
