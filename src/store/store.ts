import type { UnixSeconds } from '../analytics/types.ts';
import { metricsOf, type Catalog, type MetricGroup } from '../catalog/types.ts';
import type { RoundResult } from '../acquisition/poller.ts';
import type { Stamp, TimeKeeper } from '../acquisition/time-keeper.ts';
import { syncColumns, transaction, type Db, type WideTable } from './db.ts';

export type EventKind =
  | 'setting_baseline'
  | 'setting_change'
  | 'bus_down'
  | 'cycle'
  | 'anomaly'
  | 'note'
  | 'deploy'
  | 'samples_dropped'
  | 'clock_set'
  | 'restart_test'
  | 'restart_test_done';

interface PendingRow {
  table: WideTable;
  stamp: Stamp;
  values: Record<string, number | null>;
}

export interface PendingEvent {
  kind: EventKind;
  stamp: Stamp;
  endStamp?: Stamp;
  data: unknown;
}

export interface FlushResult {
  rows: number;
  events: number;
  /** Items kept in memory because the clock is not synchronised yet. */
  pending: number;
}

export interface StoreOptions {
  /** Maximum age of unsynchronised readings kept in memory; older ones are dropped. */
  maxPendingSec: number;
}

const TABLE_OF: Partial<Record<MetricGroup, WideTable>> = { process: 'process', counter: 'counters' };

/**
 * Buffers readings in memory and writes them in batches (few writes on the microSD).
 * Parameter changes are written as soon as they are seen. Nothing is written while the clock is
 * not synchronised: those items wait in memory and get their real timestamp once it is.
 */
export class Store {
  private readonly db: Db;
  private readonly timeKeeper: TimeKeeper;
  private readonly columns: Record<WideTable, string[]>;
  private readonly options: StoreOptions;
  private rows: PendingRow[] = [];
  private events: PendingEvent[] = [];
  private readonly lastParams = new Map<string, number>();
  private droppedSinceLastFlush = 0;

  constructor(db: Db, catalog: Catalog, timeKeeper: TimeKeeper, options: StoreOptions) {
    this.db = db;
    this.timeKeeper = timeKeeper;
    this.options = options;
    this.columns = {
      process: metricsOf(catalog, 'process').map(([k]) => k),
      counters: metricsOf(catalog, 'counter').map(([k]) => k),
    };
    syncColumns(db, 'process', this.columns.process);
    syncColumns(db, 'counters', this.columns.counters);
    this.loadLastParams();
  }

  /** Records a round. Returns the parameter events it produced (for notifications). */
  addRound(round: RoundResult): PendingEvent[] {
    const table = TABLE_OF[round.group];
    if (table) {
      this.rows.push({ table, stamp: round.stamp, values: round.values });
      return [];
    }
    return this.trackParameters(round);
  }

  addEvent(kind: EventKind, stamp: Stamp, data: unknown, endStamp?: Stamp): void {
    this.events.push({ kind, stamp, data, ...(endStamp ? { endStamp } : {}) });
  }

  /** Writes whatever can be written: everything when the clock is synchronised, nothing otherwise. */
  flush(): FlushResult {
    this.dropExpired();
    if (!this.timeKeeper.synced()) return { rows: 0, events: 0, pending: this.rows.length + this.events.length };

    if (this.droppedSinceLastFlush > 0) {
      this.addEvent('samples_dropped', this.timeKeeper.stamp(), { count: this.droppedSinceLastFlush, reason: 'clock not synchronised' });
      this.droppedSinceLastFlush = 0;
    }

    const rows = this.rows;
    const events = this.events;
    transaction(this.db, () => {
      for (const table of ['process', 'counters'] as const) {
        const cols = this.columns[table];
        const tableRows = rows.filter((r) => r.table === table);
        if (tableRows.length === 0) continue;
        const sql = `INSERT OR REPLACE INTO ${table} (ts${cols.map((c) => `, "${c}"`).join('')}) VALUES (?${', ?'.repeat(cols.length)})`;
        const insert = this.db.prepare(sql);
        for (const row of tableRows) insert.run(this.unix(row.stamp), ...cols.map((c) => row.values[c] ?? null));
      }
      const insertEvent = this.db.prepare('INSERT INTO events (kind, ts, ts_end, data) VALUES (?, ?, ?, ?)');
      for (const e of events) {
        insertEvent.run(e.kind, this.unix(e.stamp), e.endStamp ? this.unix(e.endStamp) : null, JSON.stringify(e.data));
      }
    });
    this.rows = [];
    this.events = [];
    return { rows: rows.length, events: events.length, pending: 0 };
  }

  /** Rows not yet written to the database (up to one flush interval), so that charts show the latest minutes. */
  pendingRows(table: WideTable): { ts: UnixSeconds; values: Record<string, number | null> }[] {
    if (!this.timeKeeper.synced()) return [];
    return this.rows.filter((r) => r.table === table).map((r) => ({ ts: this.unix(r.stamp), values: r.values }));
  }

  /** Last known value of each parameter (from memory, initialised from the database). */
  currentParameters(): ReadonlyMap<string, number> {
    return this.lastParams;
  }

  private trackParameters(round: RoundResult): PendingEvent[] {
    const produced: PendingEvent[] = [];
    for (const [key, value] of Object.entries(round.values)) {
      if (value === null) continue; // unreadable is not a change
      const previous = this.lastParams.get(key);
      if (previous === value) continue;
      const event: PendingEvent =
        previous === undefined
          ? { kind: 'setting_baseline', stamp: round.stamp, data: { key, value } }
          : { kind: 'setting_change', stamp: round.stamp, data: { key, from: previous, to: value } };
      this.lastParams.set(key, value);
      this.events.push(event);
      produced.push(event);
    }
    // Changes are rare and valuable: write them now rather than at the next periodic flush.
    if (produced.length > 0) this.flush();
    return produced;
  }

  private loadLastParams(): void {
    const latest = this.db
      .prepare(
        `SELECT data FROM events WHERE kind IN ('setting_baseline', 'setting_change') ORDER BY ts, id`,
      )
      .all() as { data: string }[];
    for (const { data } of latest) {
      const d = JSON.parse(data) as { key: string; value?: number; to?: number };
      const value = d.to ?? d.value;
      if (value !== undefined) this.lastParams.set(d.key, value);
    }
  }

  private dropExpired(): void {
    const keep = (stamp: Stamp) => this.timeKeeper.ageSec(stamp) <= this.options.maxPendingSec;
    const before = this.rows.length + this.events.length;
    this.rows = this.rows.filter((r) => keep(r.stamp));
    this.events = this.events.filter((e) => keep(e.stamp));
    this.droppedSinceLastFlush += before - this.rows.length - this.events.length;
  }

  private unix(stamp: Stamp): UnixSeconds {
    const ts = this.timeKeeper.toUnix(stamp);
    if (ts === null) throw new Error('Clock not synchronised');
    return ts;
  }
}
