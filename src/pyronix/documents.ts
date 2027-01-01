/**
 * What a panel says of itself once logged in: JSON documents, all of them at the login and then one for each
 * change. The names of their fields are a letter each, as the app reads them.
 */

/** `blocked` cannot be set now or is not in use; `notReady` can be set only by leaving something out. */
export const AREA_STATES = ['unset', 'set', 'alarm', 'setting', 'blocked', 'notReady', 'cancelled'] as const;
export type AreaState = (typeof AREA_STATES)[number];
export const INPUT_STATES = ['closed', 'open', 'problem'] as const;
export type InputState = (typeof INPUT_STATES)[number];

export interface AlarmArea {
  id: number;
  name: string;
  /** Null: a state this app does not know. */
  state: AreaState | null;
  /** What keeps it from being set, in the panel's words. */
  faults: string[];
  /** What the logged-in user may do with it. */
  canSet: boolean;
  canUnset: boolean;
}

export interface AlarmInput {
  id: number;
  name: string;
  state: InputState | null;
  /** Left out of the alarm until the next time it is unset. */
  omitted: boolean;
  areas: number[];
}

export interface AlarmOutput {
  id: number;
  name: string;
  /**
   * For how many seconds (inferred) it stays on, like a gate's button; null = it stays as it is put. Seen on a PCX 46 V10.00,
   * at rest: `{"T":"Impulsiva","P":3,"S":"0","E":1,"V":"1"}`. So `E` is not "on", as the phone app's code suggests.
   */
  pulseSec: number | null;
}

export interface PanelView {
  firmware: string | null;
  /** The panel is set by levels, one at a time, and not by areas. */
  levels: boolean;
  areas: AlarmArea[];
  inputs: AlarmInput[];
  outputs: AlarmOutput[];
  /** Faults of the whole panel: mains, battery, line. */
  faults: string[];
}

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255;
/** The panel pads its texts with spaces. */
const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 80) : '');
const ids = (v: unknown): number[] => (isRow(v) && Array.isArray(v['R']) ? v['R'].filter(isId) : []);
/** A list of `{ "I": "text" }`, as areas and the whole panel give their faults. */
const reasons = (v: unknown): string[] => rows(v).map((r) => text(r['I'])).filter((t) => t !== '');
const yes = (v: unknown): boolean => v === 1 || v === true;

/** An input has a name and a place. A name never changed from the factory's ("Ingr. 02") says nothing next to a place. */
const inputName = (name: string, place: string): string => (place !== '' && /^\p{L}+\.? ?\d+$/u.test(name) ? place : [name, place].filter((t) => t !== '').join(', '));

/** Keeps the last of each thing the panel says. */
export class PanelRecords {
  private firmware: string | null = null;
  private levels = false;
  private readonly areas = new Map<number, Omit<AlarmArea, 'canSet' | 'canUnset'>>();
  private readonly inputs = new Map<number, AlarmInput>();
  private readonly outputs = new Map<number, AlarmOutput>();
  private faults: string[] = [];
  private canSet: number[] = [];
  private canUnset: number[] = [];
  private userSeen = false;

  /** The user's document comes last: with it, everything has been said once. */
  get complete(): boolean {
    return this.userSeen && this.areas.size > 0;
  }

  take(doc: unknown): void {
    if (!isRow(doc)) return;
    const detail = rows(doc['Detail']).filter((r) => doc['type'] === 'fault' || isId(r['R']));
    switch (doc['type']) {
      case 'panel':
        this.firmware = typeof doc['VersionHi'] === 'number' && typeof doc['VersionLo'] === 'number' ? `${doc['VersionHi']}.${doc['VersionLo']}` : null;
        return;
      case 'area':
        if (typeof doc['SetType'] === 'string') this.levels = doc['SetType'] === 'Level';
        for (const r of detail) {
          const id = r['R'] as number;
          this.areas.set(id, { id, name: text(r['N']) || `Area ${text(r['C']) || id}`, state: AREA_STATES[r['V'] as number] ?? null, faults: isRow(r['Faults']) ? reasons(r['Faults']['List']) : [] });
        }
        return;
      case 'input':
        for (const r of detail) {
          const id = r['R'] as number;
          this.inputs.set(id, { id, name: inputName(text(r['N']), text(r['L'])) || `Ingresso ${id + 1}`, state: INPUT_STATES[r['V'] as number] ?? null, omitted: yes(r['B']), areas: ids(r['A']) });
        }
        return;
      case 'output':
        for (const r of detail) {
          const id = r['R'] as number;
          this.outputs.set(id, { id, name: text(r['N']) || `Uscita ${id + 1}`, pulseSec: typeof r['P'] === 'number' && r['P'] > 0 ? r['P'] : null });
        }
        return;
      case 'fault':
        this.faults = reasons(doc['Detail']);
        return;
      case 'user':
        this.canSet = ids(doc['SetAreas']);
        this.canUnset = ids(doc['UnsetAreas']);
        this.userSeen = true;
    }
  }

  view(): PanelView {
    const inputs = [...this.inputs.values()].sort((a, b) => a.id - b.id);
    // An area that is not in use says "blocked" too, as one with a window open may: only the second has inputs.
    const used = [...this.areas.values()].filter((a) => a.state !== 'blocked' || inputs.some((i) => i.areas.includes(a.id)));
    return {
      firmware: this.firmware,
      levels: this.levels,
      areas: used.sort((a, b) => a.id - b.id).map((a) => ({ ...a, canSet: this.canSet.includes(a.id), canUnset: this.canUnset.includes(a.id) })),
      inputs,
      outputs: [...this.outputs.values()].sort((a, b) => a.id - b.id),
      faults: this.faults,
    };
  }
}
