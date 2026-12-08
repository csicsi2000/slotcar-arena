import { CAR_COLORS, formatTime, type ResultRow, type SessionType } from '../core/types';
import { esc, hex } from './Panels';
import { pursuitResultText } from '../game/Pursuit';

/** One tab of the end-of-session statistics. */
export interface StatsTab {
  id: string;
  label: string;
  html: string;
}

const colorOf = (r: ResultRow) => hex(CAR_COLORS[r.colorIndex % CAR_COLORS.length]);
const dot = (r: ResultRow) => `<span class="stats-dot" style="background:${colorOf(r)}"></span>`;
const kmh = (ms: number) => `${Math.round(ms * 3.6)} km/h`;

function median(values: number[]): number {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Laps that were not slowed by a pit stop or an off: within 15% of the
 * driver's own median. */
export function cleanLaps(laps: number[]): number[] {
  const m = median(laps);
  return laps.filter((t) => t <= m * 1.15);
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

/** Positions from the grid through every lap line: index 0 is the grid. */
export function positionTrace(r: ResultRow): number[] {
  const laps = r.lapPositions ?? [];
  const start = r.grid ?? laps[0];
  return start === undefined ? [] : [start, ...laps];
}

/** Who led each completed lap (car id), from the recorded lap positions. */
export function lapLeaders(rows: ResultRow[]): number[] {
  const laps = Math.max(0, ...rows.map((r) => r.lapPositions?.length ?? 0));
  const leaders: number[] = [];
  for (let i = 0; i < laps; i++) {
    const leader = rows.find((r) => r.lapPositions?.[i] === 1);
    if (leader) leaders.push(leader.carId);
  }
  return leaders;
}

// ---------- Charts ----------

interface Series {
  row: ResultRow;
  /** y values by x index; NaN leaves a gap. */
  values: number[];
}

interface ChartOptions {
  xLabel: (i: number) => string;
  yTicks: { value: number; label: string }[];
  yMin: number;
  yMax: number;
  /** Larger values drawn higher (lap times) or lower (positions). */
  invert: boolean;
  localId: number;
  endLabel?: (s: Series) => string;
}

const W = 640;
const H = 300;
const PAD = { l: 52, r: 120, t: 14, b: 32 };

function lineChart(series: Series[], o: ChartOptions): string {
  const points = Math.max(1, ...series.map((s) => s.values.length));
  const x = (i: number) => PAD.l + (points <= 1 ? 0 : (i / (points - 1)) * (W - PAD.l - PAD.r));
  const span = o.yMax - o.yMin || 1;
  const y = (v: number) => {
    const f = (Math.min(o.yMax, Math.max(o.yMin, v)) - o.yMin) / span;
    return o.invert ? PAD.t + f * (H - PAD.t - PAD.b) : H - PAD.b - f * (H - PAD.t - PAD.b);
  };
  const grid = o.yTicks.map((t) => `
    <line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(t.value)}" y2="${y(t.value)}" class="stats-grid"/>
    <text x="${PAD.l - 8}" y="${y(t.value) + 4}" text-anchor="end" class="stats-axis">${esc(t.label)}</text>`).join('');
  const every = Math.max(1, Math.ceil(points / 12));
  const xTicks = Array.from({ length: points }, (_, i) => i)
    .filter((i) => i % every === 0 || i === points - 1)
    .map((i) => `<text x="${x(i)}" y="${H - 10}" text-anchor="middle" class="stats-axis">${esc(o.xLabel(i))}</text>`)
    .join('');
  // The local driver is drawn last so their line sits on top.
  const ordered = [...series].sort((a, b) => Number(a.row.carId === o.localId) - Number(b.row.carId === o.localId));
  const lines = ordered.map((s) => {
    const me = s.row.carId === o.localId;
    const color = colorOf(s.row);
    let d = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (!Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    });
    const dots = s.values.length <= 30
      ? s.values.map((v, i) => (Number.isFinite(v)
        ? `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${me ? 3.6 : 2.6}" fill="${color}"/>` : '')).join('')
      : '';
    let label = '';
    const lastIndex = s.values.length - 1 - [...s.values].reverse().findIndex((v) => Number.isFinite(v));
    if (o.endLabel && lastIndex < s.values.length) {
      label = `<text x="${x(lastIndex) + 8}" y="${y(s.values[lastIndex]) + 4}" class="stats-end ${me ? 'me' : ''}" fill="${color}">${esc(o.endLabel(s))}</text>`;
    }
    return `<g class="stats-line ${me ? 'me' : ''}"><path d="${d}" stroke="${color}"/>${dots}${label}</g>`;
  }).join('');
  return `<svg class="stats-chart" viewBox="0 0 ${W} ${H}" role="img" preserveAspectRatio="xMidYMid meet">${grid}${xTicks}${lines}</svg>`;
}

function legend(rows: ResultRow[], localId: number): string {
  return `<div class="stats-legend">${rows.map((r) => `<span class="${r.carId === localId ? 'me' : ''}">${dot(r)}${esc(r.name)}</span>`).join('')}</div>`;
}

// ---------- Tabs ----------

function classification(rows: ResultRow[], type: SessionType, localId: number): string {
  const race = type === 'race';
  const winner = rows[0];
  const showGrid = race && rows.some((r) => r.grid !== undefined);
  const body = rows.map((r) => {
    let gap = '—';
    if (race && r.pursuit) {
      // Pursuit: who caught the car and when, or the ground it gained.
      gap = esc(pursuitResultText(r));
    } else if (race && winner && r !== winner) {
      const down = winner.laps - r.laps;
      gap = r.finished && winner.finished && down <= 0
        ? `+${(r.finishTime - winner.finishTime).toFixed(3)}s`
        : down > 0 ? `+${down} lap${down > 1 ? 's' : ''}` : 'Running';
    } else if (!race && winner && r !== winner && r.bestLap > 0 && winner.bestLap > 0) {
      gap = `+${(r.bestLap - winner.bestLap).toFixed(3)}s`;
    }
    const gained = r.grid !== undefined ? r.grid - r.position : 0;
    const change = !showGrid || r.grid === undefined ? ''
      : gained > 0 ? `<span class="stats-up">▲${gained}</span>` : gained < 0 ? `<span class="stats-down">▼${-gained}</span>` : '<span class="hint">=</span>';
    return `<tr class="${r.carId === localId ? 'me' : ''}">
      <td>P${r.position}</td>
      <td>${dot(r)}${esc(r.name)}</td>
      ${showGrid ? `<td>${r.grid ?? '—'} ${change}</td>` : ''}
      <td>${r.lapTimes.length}</td>
      <td>${formatTime(r.bestLap)}</td>
      <td>${race ? formatTime(r.totalTime) : gap}</td>
      ${race ? `<td>${gap}</td>` : ''}
      <td>${r.pitStops?.length ?? 0}</td>
      <td>${r.penaltyTime > 0 ? `+${r.penaltyTime.toFixed(0)}s` : '—'}</td>
    </tr>`;
  }).join('');
  return `<table class="results-table">
    <thead><tr><th>Pos</th><th>Driver</th>${showGrid ? '<th>Grid</th>' : ''}<th>Laps</th><th>Best lap</th>
      <th>${race ? 'Total' : 'Gap'}</th>${race ? '<th>Gap</th>' : ''}<th>Pits</th><th>Penalty</th></tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

function raceChart(rows: ResultRow[], localId: number): string {
  const n = rows.length;
  const series = rows.map((row) => ({ row, values: positionTrace(row) }));
  const chart = lineChart(series, {
    xLabel: (i) => (i === 0 ? 'Grid' : `L${i}`),
    yTicks: Array.from({ length: n }, (_, i) => ({ value: i + 1, label: `P${i + 1}` })),
    yMin: 1,
    yMax: Math.max(2, n),
    invert: true,
    localId,
    endLabel: (s) => `P${s.row.position} ${s.row.name}`,
  });
  const leaders = lapLeaders(rows);
  let changes = 0;
  for (let i = 1; i < leaders.length; i++) if (leaders[i] !== leaders[i - 1]) changes++;
  return `<p class="hint">Position at the start and at the end of every lap.${leaders.length ? ` Lead changes: <b>${changes}</b>.` : ''}</p>${chart}`;
}

function lapTimesChart(rows: ResultRow[], localId: number): string {
  const timed = rows.filter((r) => r.lapTimes.length);
  const all = timed.flatMap((r) => r.lapTimes);
  const fastest = Math.min(...all);
  // Pit and incident laps would squash the racing laps flat: the scale stops
  // a little above the typical lap and slower laps sit on the top edge.
  const top = Math.max(fastest + 0.5, Math.min(Math.max(...all), median(all) * 1.35));
  const lo = Math.max(0, fastest - (top - fastest) * 0.08);
  const step = niceStep((top - lo) / 5);
  const ticks: { value: number; label: string }[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= top + 1e-9; v += step) ticks.push({ value: v, label: `${v.toFixed(step < 1 ? 1 : 0)}s` });
  const chart = lineChart(timed.map((row) => ({ row, values: [...row.lapTimes] })), {
    xLabel: (i) => `L${i + 1}`,
    yTicks: ticks,
    yMin: lo,
    yMax: top,
    invert: false,
    localId,
    endLabel: (s) => s.row.name,
  });
  const table = timed.map((r) => {
    const clean = cleanLaps(r.lapTimes);
    const avg = clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : 0;
    return `<tr class="${r.carId === localId ? 'me' : ''}"><td>${dot(r)}${esc(r.name)}</td>
      <td>${formatTime(r.bestLap)}</td><td>${formatTime(avg)}</td><td>${clean.length >= 3 ? `±${stdDev(clean).toFixed(2)}s` : '—'}</td>
      <td>${r.topSpeed ? kmh(r.topSpeed) : '—'}</td></tr>`;
  }).join('');
  return `<p class="hint">Lower is faster. Pit-stop and incident laps sit off the top of the scale.</p>${chart}${legend(timed, localId)}
    <table class="results-table"><thead><tr><th>Driver</th><th>Best</th><th>Average*</th><th>Consistency*</th><th>Top speed</th></tr></thead>
    <tbody>${table}</tbody></table>
    <p class="hint">* Racing laps only — laps slowed by a stop or an off are left out.</p>`;
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-6)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function pitStopsTab(rows: ResultRow[], localId: number): string {
  const stops = rows.flatMap((r) => (r.pitStops ?? []).map((t, i) => ({ r, t, n: i + 1 })))
    .sort((a, b) => a.t - b.t);
  const slowest = Math.max(...stops.map((s) => s.t));
  const bars = stops.map((s, i) => `
    <div class="stats-bar-row ${s.r.carId === localId ? 'me' : ''}">
      <span class="stats-bar-name">${i === 0 ? '🏆 ' : ''}${esc(s.r.name)} <span class="hint">stop ${s.n}</span></span>
      <span class="stats-bar"><span style="width:${Math.max(3, (s.t / slowest) * 100).toFixed(1)}%;background:${colorOf(s.r)}"></span></span>
      <b>${s.t.toFixed(2)}s</b>
    </div>`).join('');
  const totals = rows.filter((r) => r.pitStops?.length).map((r) => {
    const total = r.pitStops!.reduce((a, b) => a + b, 0);
    return `<tr class="${r.carId === localId ? 'me' : ''}"><td>${dot(r)}${esc(r.name)}</td><td>${r.pitStops!.length}</td>
      <td>${Math.min(...r.pitStops!).toFixed(2)}s</td><td>${total.toFixed(2)}s</td></tr>`;
  }).join('');
  return `<p class="hint">Time standing in the box, fastest first. Hitting the green on the pit-crew dial is what makes a stop quick.</p>
    <div class="stats-bars">${bars}</div>
    <table class="results-table"><thead><tr><th>Driver</th><th>Stops</th><th>Fastest</th><th>Total in the box</th></tr></thead><tbody>${totals}</tbody></table>`;
}

interface Award { icon: string; title: string; row: ResultRow; value: string }

function records(rows: ResultRow[], type: SessionType): Award[] {
  const awards: Award[] = [];
  const best = <T>(list: T[], score: (t: T) => number): T | undefined =>
    list.reduce<T | undefined>((a, b) => (a === undefined || score(b) < score(a) ? b : a), undefined);

  const lapper = best(rows.filter((r) => r.bestLap > 0), (r) => r.bestLap);
  if (lapper) {
    const lap = lapper.lapTimes.indexOf(lapper.bestLap) + 1;
    awards.push({ icon: '⏱', title: 'Fastest lap', row: lapper, value: `${formatTime(lapper.bestLap)}${lap > 0 ? ` · lap ${lap}` : ''}` });
  }
  const stops = rows.flatMap((r) => (r.pitStops ?? []).map((t) => ({ r, t })));
  const stop = best(stops, (s) => s.t);
  if (stop) awards.push({ icon: '🔧', title: 'Fastest pit stop', row: stop.r, value: `${stop.t.toFixed(2)} s` });
  const speedster = best(rows.filter((r) => (r.topSpeed ?? 0) > 0), (r) => -(r.topSpeed ?? 0));
  if (speedster) awards.push({ icon: '💨', title: 'Top speed', row: speedster, value: kmh(speedster.topSpeed!) });
  if (type === 'race') {
    const climber = best(rows.filter((r) => r.grid !== undefined && r.grid - r.position > 0), (r) => -(r.grid! - r.position));
    if (climber) awards.push({ icon: '📈', title: 'Most places gained', row: climber, value: `P${climber.grid} → P${climber.position} (+${climber.grid! - climber.position})` });
    const leaders = lapLeaders(rows);
    if (leaders.length) {
      const counts = new Map<number, number>();
      for (const id of leaders) counts.set(id, (counts.get(id) ?? 0) + 1);
      const [id, laps] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      const row = rows.find((r) => r.carId === id);
      if (row) awards.push({ icon: '🥇', title: 'Most laps led', row, value: `${laps} of ${leaders.length}` });
    }
  }
  const steady = best(rows.filter((r) => cleanLaps(r.lapTimes).length >= 3), (r) => stdDev(cleanLaps(r.lapTimes)));
  if (steady) awards.push({ icon: '🎯', title: 'Most consistent', row: steady, value: `±${stdDev(cleanLaps(steady.lapTimes)).toFixed(2)} s per lap` });
  const clean = rows.find((r) => r.lapTimes.length > 0 && (r.deslots ?? 0) === 0 && r.penaltyTime === 0);
  if (clean) awards.push({ icon: '🧼', title: 'Cleanest drive', row: clean, value: 'No offs, no penalties' });
  const wild = best(rows.filter((r) => (r.deslots ?? 0) > 0), (r) => -(r.deslots ?? 0));
  if (wild) awards.push({ icon: '🚧', title: "Marshals' favourite", row: wild, value: `${wild.deslots} off${wild.deslots! > 1 ? 's' : ''}` });
  return awards;
}

function recordsTab(rows: ResultRow[], type: SessionType, localId: number): string {
  const cards = records(rows, type).map((a) => `
    <div class="stats-card ${a.row.carId === localId ? 'me' : ''}">
      <div class="stats-card-icon" aria-hidden="true">${a.icon}</div>
      <div class="stats-card-title">${esc(a.title)}</div>
      <div class="stats-card-name">${dot(a.row)}${esc(a.row.name)}</div>
      <div class="stats-card-value">${esc(a.value)}</div>
    </div>`).join('');
  return cards ? `<div class="stats-cards">${cards}</div>` : '<p class="hint">No laps completed — nothing to show yet.</p>';
}

/** The end-of-session tabs that have something to show for these results. */
export function resultTabs(rows: ResultRow[], type: SessionType, localId: number): StatsTab[] {
  const tabs: StatsTab[] = [{ id: 'results', label: 'Results', html: classification(rows, type, localId) }];
  if (type === 'race' && rows.some((r) => positionTrace(r).length > 1)) {
    tabs.push({ id: 'positions', label: 'Race chart', html: raceChart(rows, localId) });
  }
  if (rows.some((r) => r.lapTimes.length)) tabs.push({ id: 'laps', label: 'Lap times', html: lapTimesChart(rows, localId) });
  if (rows.some((r) => r.pitStops?.length)) tabs.push({ id: 'pits', label: 'Pit stops', html: pitStopsTab(rows, localId) });
  tabs.push({ id: 'records', label: 'Records', html: recordsTab(rows, type, localId) });
  return tabs;
}

/** Tab strip + panes; wire it up with bindStatsTabs once it is in the DOM. */
export function statsTabsHtml(tabs: StatsTab[]): string {
  return `<div class="stats-tabs" role="tablist">${tabs.map((t, i) => `
    <button class="stats-tab ${i === 0 ? 'active' : ''}" role="tab" data-stats-tab="${t.id}">${esc(t.label)}</button>`).join('')}</div>
    ${tabs.map((t, i) => `<div class="stats-pane" data-stats-pane="${t.id}" ${i === 0 ? '' : 'hidden'}>${t.html}</div>`).join('')}`;
}

export function bindStatsTabs(root: HTMLElement): void {
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-stats-tab]');
  buttons.forEach((btn) => {
    btn.onclick = () => {
      buttons.forEach((b) => b.classList.toggle('active', b === btn));
      root.querySelectorAll<HTMLElement>('[data-stats-pane]').forEach((p) => {
        p.hidden = p.dataset.statsPane !== btn.dataset.statsTab;
      });
    };
  });
}
