import type { Catalog } from './src/catalog/types.ts';

/**
 * Catalog of the quantities listed in the brief, with the message names found on the real bus
 * (inventory of 14 November 2026: hmu = HMU01 SW 0304, 700 = VRC 700 SW 0209).
 *
 * `verified: true` means the value was compared with the VRC 700 display by the user (the display
 * rounds temperatures to 0.5 °C and the heat curve to 0.1). Metrics whose message is still unknown
 * keep a candidate name and are read as `null` until a source is found.
 * Textual states: unknown texts are discarded and reported in the log, then added here.
 */
export const catalog = {
  // --- process: every 60 s -------------------------------------------------------------
  flowTemp: { group: 'process', label: 'Mandata attuale', unit: '°C', source: { circuit: 'hmu', message: 'FlowTemp' }, range: { min: 0, max: 70 }, verified: true },
  // Status01 = flow, return, ... temperatures and pump state: temp_1 is the return.
  returnTemp: { group: 'process', label: 'Ritorno', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'temp_1' }, range: { min: 0, max: 70 }, verified: false },
  flowSetpoint: { group: 'process', label: 'Mandata nominale (centralina)', unit: '°C', source: { circuit: '700', message: 'Hc1ActualFlowTempDesired' }, range: { min: 0, max: 70 }, verified: true },
  // The heat pump's own target: it follows the 700 request, rounded to 0.5 °C (23.5 -> 24-24.5,
  // 21.5 -> 22). The brief's "corrected flow, about 2 °C above nominal" was the measured flow in the
  // installer menu, i.e. flowTemp. Key kept for the existing column.
  flowCorrected: { group: 'process', label: 'Mandata obiettivo della pompa di calore', unit: '°C', source: { circuit: 'hmu', message: 'TargetFlowTemp' }, range: { min: 0, max: 70 }, verified: false },
  outdoorTemp: { group: 'process', label: 'Temperatura esterna (sonda)', unit: '°C', source: { circuit: '700', message: 'DisplayedOutsideTemp' }, range: { min: -30, max: 50 }, verified: true },
  airInletTemp: { group: 'process', label: 'Aria in ingresso', unit: '°C', source: { circuit: 'hmu', message: 'AirIntakeTemp' }, range: { min: -30, max: 50 }, verified: false },
  // ebusd decodes this HMU (SW 0304) in 1/16 % steps (0.0625 at minimum, 3.5 at start-up): the raw
  // value is the percentage shown by the Live Monitor (brief: 1 % at minimum). Scaled since 15 Nov 2026.
  // ebusd prints two decimals (0.06 for 0.0625), hence the rounding to whole percent.
  compressorModulation: { group: 'process', label: 'Modulazione compressore', unit: '%', source: { circuit: 'hmu', message: 'CurrentCompressorUtil' }, scale: 16, decimals: 0, range: { min: 0, max: 100 }, verified: false },
  electricPower: { group: 'process', label: 'Potenza elettrica', unit: 'kW', source: { circuit: 'hmu', message: 'CurrentConsumedPower' }, range: { min: 0, max: 10 }, verified: false },
  thermalPower: { group: 'process', label: 'Potenza termica', unit: 'kW', source: { circuit: 'hmu', message: 'CurrentYieldPower' }, range: { min: 0, max: 20 }, verified: false },
  // Second field of hmu/State: the day's yield in tenths of kWh, the "resa" on the heat pump module display
  // (resets at midnight). Equal to hmu/YieldHcDay at every reading of 16 Nov 2026 (84 → 8.4 … 98 → 9.8), and
  // fresh every minute, since State is already read for compressorState (one bus request for both).
  yieldToday: { group: 'process', label: 'Resa termica di oggi', unit: 'kWh', source: { circuit: 'hmu', message: 'State', field: 'energy_1' }, scale: 0.1, decimals: 1, range: { min: 0, max: 1000 }, verified: false },
  // State = energy, energy, on/off, state. Seen so far: "ready" (compressor off), "heating".
  compressorState: { group: 'process', label: 'Stato pompa di calore', unit: '', source: { circuit: 'hmu', message: 'State', field: 'state' }, states: { ready: 0, heating: 1, cooling: 2, heating_water: 3, error: 4 }, verified: false },
  // Not found yet.
  // No message reports the heater itself (HMU01 SW0304, VWZIO SW0111): this is the 700's release of the
  // backup heater in SetMode, sent to the heat pump every ~10 s (passive, no bus request). Field name from
  // the ebusd community, not Vaillant. 0 on 14 Nov, consistent with the 700 menu: "Appar. supplem. per" = disabled.
  heaterOn: { group: 'process', label: 'Resistenza elettrica: permesso della centralina (da verificare)', unit: '', source: { circuit: 'hmu', message: 'SetMode', field: 'releasebackup' }, range: { min: 0, max: 1 }, verified: false },
  // First of the five current errors; null when there is none.
  errorCode: { group: 'process', label: 'Codice errore', unit: '', source: { circuit: 'hmu', message: 'Currenterror', field: 'error' }, range: { min: 0, max: 9999 }, verified: false },
  roomTemp: { group: 'process', label: 'Temperatura ambiente (VRC 700, vicino alla porta)', unit: '°C', source: { circuit: '700', message: 'Z1RoomTemp' }, range: { min: 0, max: 40 }, verified: true },
  // Not in the official 700 configuration (only MaxRoomHumidity, a setting): defined at runtime
  // on the Pi by ~/ebus/extra-messages.sh (setup-ebus.sh), register B524 06 00 09 01 07 00.
  roomHumidity: { group: 'process', label: 'Umidità ambiente (VRC 700)', unit: '%', source: { circuit: '700', message: 'RoomHumidity', field: 'humidity' }, range: { min: 0, max: 100 }, verified: true },

  // --- parameters: every 60 s, stored as change events ------------------------------------
  zone1DayTemp: { group: 'parameter', label: 'ZONE 1 temperatura giorno', unit: '°C', source: { circuit: '700', message: 'Z1DayTemp' }, range: { min: 5, max: 30 }, verified: true },
  zone1NightTemp: { group: 'parameter', label: 'ZONE 1 temperatura notte', unit: '°C', source: { circuit: '700', message: 'Z1NightTemp' }, range: { min: 5, max: 30 }, verified: true },
  // The display shows one decimal (0.2); the bus gives the stored value (0.2275).
  heatCurve: { group: 'parameter', label: 'Curva riscaldamento', unit: '', source: { circuit: '700', message: 'Hc1HeatCurve' }, range: { min: 0.1, max: 4 }, verified: true },
  minFlowTemp: { group: 'parameter', label: 'Mandata minima', unit: '°C', source: { circuit: '700', message: 'Hc1MinFlowTempDesired' }, range: { min: 15, max: 90 }, verified: true },
  maxFlowTemp: { group: 'parameter', label: 'Mandata massima', unit: '°C', source: { circuit: '700', message: 'Hc1MaxFlowTempDesired' }, range: { min: 15, max: 90 }, verified: true },
  outdoorShutdownTemp: { group: 'parameter', label: 'Soglia spegnimento esterna (AT)', unit: '°C', source: { circuit: '700', message: 'Hc1SummerTempLimit' }, range: { min: 5, max: 99 }, verified: true },
  // ebusd "opmode" of the 700: off, auto, day, night. Only "day" seen so far.
  operatingMode: { group: 'parameter', label: 'Modo operativo', unit: '', source: { circuit: '700', message: 'Z1OpMode' }, states: { off: 0, auto: 1, day: 2, night: 3 }, verified: false },
  autoOffMode: { group: 'parameter', label: 'Modo autospegnimento', unit: '', source: { circuit: '700', message: 'Hc1AutoOffMode' }, states: { eco: 0, night: 1 }, verified: true },
  // "Attivazione ambiente" of the installer menu: off = Nessuno (read on 6 Dec 2026), modulating = Modulazione.
  roomActivation: { group: 'parameter', label: 'Attivazione ambiente', unit: '', source: { circuit: '700', message: 'Hc1RoomTempSwitchOn' }, states: { off: 0, modulating: 1, thermostat: 2 }, verified: true },
  // Automatic correction of the heating curve: "no" (read on 6 Dec 2026).
  curveAdaptation: { group: 'parameter', label: 'Adattamento automatico della curva', unit: '', source: { circuit: '700', message: 'AdaptHeatCurve' }, states: { no: 0, yes: 1 }, verified: true },

  // --- counters: every 15 min -------------------------------------------------------------
  // Not shown in the VRC 700 menus: they cannot be checked against a display.
  compressorHours: { group: 'counter', label: 'Ore compressore', unit: 'h', source: { circuit: 'hmu', message: 'CompressorHours' }, range: { min: 0, max: 1_000_000 }, verified: false },
  compressorStarts: { group: 'counter', label: 'Avvii compressore', unit: '', source: { circuit: 'hmu', message: 'CompressorStarts' }, range: { min: 0, max: 10_000_000 }, verified: false },
  // Reads 0 after a power cut until the next midnight update (14 Nov), then the right value again.
  // Updated by the controller once a day, just after midnight. 58 kWh on bus and display, 15 Nov 2026.
  electricEnergyMonth: { group: 'counter', label: 'Energia elettrica riscaldamento, mese in corso', unit: 'kWh', source: { circuit: '700', message: 'PrEnergySumHcThisMonth' }, range: { min: 0, max: 100_000 }, verified: true },
  // Running total: it survived the switch-off of 14 November (8596 kWh). Preferred for daily increases.
  electricEnergyTotal: { group: 'counter', label: 'Energia elettrica riscaldamento, totale', unit: 'kWh', source: { circuit: '700', message: 'PrEnergySumHc' }, range: { min: 0, max: 10_000_000 }, verified: false },
  thermalYieldToday: { group: 'counter', label: 'Resa termica del giorno', unit: 'kWh', source: { circuit: 'hmu', message: 'YieldHcDay' }, range: { min: 0, max: 1000 }, verified: false },
  // The heat pump's own lifetime counters (heating and cooling together), 1 kWh resolution: a check on the
  // 700's counter. 16 Nov 2026: +6 kWh electric and +21 kWh yield in 34.5 h, against 4.3 and 22.1 from the
  // power integrals. They do not move during the day (YieldTotal stayed at 47869 from 09:46 to 15:28 while
  // YieldHcDay grew by 1.4 kWh): when they update is still to be seen, probably once a day like the 700's.
  hmuElectricEnergyTotal: { group: 'counter', label: 'Energia elettrica totale (pompa di calore)', unit: 'kWh', source: { circuit: 'hmu', message: 'ConsumptionTotal' }, range: { min: 0, max: 10_000_000 }, verified: false },
  hmuYieldTotal: { group: 'counter', label: 'Resa totale (pompa di calore)', unit: 'kWh', source: { circuit: 'hmu', message: 'YieldTotal' }, range: { min: 0, max: 10_000_000 }, verified: false },
} as const satisfies Catalog;
