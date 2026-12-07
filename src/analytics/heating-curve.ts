/**
 * Vaillant multiMATIC heating curve, as reconstructed by the community and
 * verified against the Vaillant manual and this installation's data (see brief):
 *
 *   flow = 2.55 * (curve * (setpoint - outdoor)) ^ 0.78 + setpoint
 *
 * With "room activation = none", `setpoint` is the ZONE 1 day/night temperature,
 * which acts as the curve offset rather than a room temperature.
 */
export function requiredFlowTemp(curve: number, setpoint: number, outdoor: number): number {
  const delta = setpoint - outdoor;
  // No heating demand when it is as warm outside as the setpoint.
  // Assumption: the controller then asks for the setpoint itself (to be verified on real data).
  if (delta <= 0) return setpoint;
  return 2.55 * Math.pow(curve * delta, 0.78) + setpoint;
}

/** Applies the circuit's minimum/maximum flow temperature limits. */
export function clampFlowTemp(flow: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, flow));
}
