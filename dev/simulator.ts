/**
 * Synthetic heat pump for development: plausible values for every catalog metric at any instant.
 * Deliberately simple (not a thermal model): outdoor temperature with a daily cycle, compressor
 * cycling more when it is colder, flow temperature from the real heating-curve formula.
 * The parameters change on `changeAt`, mirroring the retuning of 10 November 2026 in the brief.
 */
import { clampFlowTemp, requiredFlowTemp } from '../src/analytics/heating-curve.ts';
import type { UnixSeconds } from '../src/analytics/types.ts';

const DAY = 86_400;
const CYCLE_SEC = 100 * 60;

export interface SimParams {
  heatCurve: number;
  zone1DayTemp: number;
  zone1NightTemp: number;
  minFlowTemp: number;
  maxFlowTemp: number;
  outdoorShutdownTemp: number;
  operatingMode: number;
  autoOffMode: number;
}

export const OLD_PARAMS: SimParams = { heatCurve: 0.4, zone1DayTemp: 19.5, zone1NightTemp: 19.5, minFlowTemp: 20, maxFlowTemp: 40, outdoorShutdownTemp: 25, operatingMode: 1, autoOffMode: 1 };
export const NEW_PARAMS: SimParams = { heatCurve: 0.2, zone1DayTemp: 17.5, zone1NightTemp: 17.5, minFlowTemp: 20, maxFlowTemp: 35, outdoorShutdownTemp: 16, operatingMode: 1, autoOffMode: 1 };

/** Deterministic noise in [-1, 1]. */
const noise = (t: number, salt: number) => Math.sin(t * 12.9898 + salt * 78.233) % 1;

export function outdoorTemp(t: UnixSeconds): number {
  const localHour = ((t + 3600) % DAY) / 3600;
  return 10 + 4 * Math.sin((2 * Math.PI * (localHour - 9)) / 24) + 1.5 * Math.sin(t / (3 * DAY)) + 0.2 * noise(t, 1);
}

export function paramsAt(t: UnixSeconds, changeAt: UnixSeconds): SimParams {
  return t < changeAt ? OLD_PARAMS : NEW_PARAMS;
}

/** Fraction of each 100-minute cycle with the compressor running. */
function duty(outdoor: number, p: SimParams): number {
  if (outdoor > p.outdoorShutdownTemp) return 0;
  return Math.min(1, Math.max(0.15, ((18 - outdoor) / 10) * (p.heatCurve / 0.3)));
}

export function processValues(t: UnixSeconds, p: SimParams): Record<string, number> {
  const outdoor = outdoorTemp(t);
  const setpoint = clampFlowTemp(requiredFlowTemp(p.heatCurve, p.zone1DayTemp, outdoor), p.minFlowTemp, p.maxFlowTemp);
  const corrected = setpoint + 2;
  const running = (t % CYCLE_SEC) / CYCLE_SEC < duty(outdoor, p);
  const base = {
    flowSetpoint: round(setpoint),
    flowCorrected: round(corrected),
    outdoorTemp: round(outdoor),
    airInletTemp: round(outdoor - 0.5 + 0.3 * noise(t, 2)),
    roomTemp: round(21 - 0.5 + 0.3 * Math.sin(t / DAY) + 0.1 * noise(t, 3)),
    roomHumidity: Math.round(55 + 5 * Math.sin(t / (2 * DAY))),
    heaterOn: 0,
    errorCode: 0,
  };
  if (!running) {
    const flow = 23 + 0.3 * noise(t, 4);
    return { ...base, compressorState: 0, compressorModulation: 0, electricPower: 0, thermalPower: 0, flowTemp: round(flow), returnTemp: round(flow - 0.5) };
  }
  const modulation = Math.min(60, Math.max(1, 1 + (corrected - 24) * 4));
  const electric = 0.3 + 0.02 * modulation;
  const cop = Math.min(7, Math.max(2.5, 6.5 - 0.15 * (corrected - 22) + 0.08 * (outdoor - 7)));
  const thermal = electric * cop;
  const flow = corrected - 0.5 + 0.3 * noise(t, 5);
  return {
    ...base,
    compressorState: 1,
    compressorModulation: Math.round(modulation),
    electricPower: round(electric, 2),
    thermalPower: round(thermal, 2),
    flowTemp: round(flow),
    returnTemp: round(flow - 2 * thermal),
  };
}

/** Counters starting from the values read on the display on 12 November 2026 (brief). */
export function counterValues(t: UnixSeconds, origin: UnixSeconds): Record<string, number> {
  const days = (t - origin) / DAY;
  const localMidnight = t - ((t + 3600) % DAY);
  return {
    compressorHours: Math.floor(13_173 + days * 8),
    compressorStarts: Math.floor(7_555 + (t - origin) / CYCLE_SEC),
    electricEnergyMonth: Math.floor(48 + days * 2.5),
    thermalYieldToday: round(((t - localMidnight) / DAY) * 12),
  };
}

function round(v: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
