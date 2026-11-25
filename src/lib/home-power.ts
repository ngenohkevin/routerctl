import type { LedTone } from '@/components/shell/led';
import type {
  PowerCut,
  PowerCutView,
  PowerDelta,
  PowerDeltaSettings,
  PowerEnergyDay,
  PowerEvent,
  PowerSettings,
  PowerStatus,
} from '@/types';
import { clock, dayClock, formatDuration, secondsSince } from '@/lib/power';

/** Problems that stop the switch-off or the detection from working. */
const BLOCKING = new Set(['tv_unreachable', 'plugs_blind', 'auth_rejected', 'mains_stuck_off']);

export function minutesLeft(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 60_000));
}

/** Colour means state: link = mains on, amber = a cut, a test or a problem, fault = a problem that breaks the switch-off, off = can't tell. */
export function homePowerTone(s: PowerStatus | null, failed: boolean): LedTone {
  if (failed || !s) return 'off';
  const problems = s.problems ?? [];
  if (problems.some((p) => BLOCKING.has(p.code)) || deltaOnBattery(s.delta, true)) return 'fault';
  if (s.cut || s.test || problems.length > 0 || deltaOnBattery(s.delta)) return 'amber';
  if (s.mains === 'unknown') return 'off';
  return 'link';
}

export function homePowerPanelTone(s: PowerStatus | null, failed: boolean): 'amber' | 'fault' | undefined {
  const t = homePowerTone(s, failed);
  return t === 'fault' ? 'fault' : t === 'amber' ? 'amber' : undefined;
}

/** What the power is doing, in one line. */
export function homePowerHeadline(s: PowerStatus | null, failed: boolean, now: number = Date.now()): string {
  if (failed) return 'No data from the agent';
  if (!s) return 'Checking the power…';
  if (s.cut && !s.cut.test) {
    const d = formatDuration(secondsSince(s.cut.start, now));
    if (s.cut.cause === 'supply') return `On battery for ${d} · the Delta isn’t getting power`;
    if (s.cut.cause === 'mains_off') return `On battery · the Mains plug was switched off`;
    return `On battery · power cut for ${d}`;
  }
  if (s.test) return `Test cut until ${clock(s.test.ends)}`;
  if (s.guardWaiting) return 'Power back · the guard is reconnecting';
  if (deltaOnBattery(s.delta)) return 'On battery';
  if (s.mains === 'unknown') return s.reason ?? 'Can’t tell: the plugs aren’t answering';
  return 'Mains on';
}

/** What happens to the TV group in this cut. */
export function tvLine(cut: PowerCutView, now: number = Date.now()): string {
  switch (cut.mode) {
    case 'countdown':
      return cut.switchOffAt
        ? `TV group switches off in ${minutesLeft(cut.switchOffAt, now)} min (${clock(cut.switchOffAt)})`
        : 'TV group is switching off';
    case 'until_power':
      return 'TV group stays on until power returns';
    default:
      return cut.tvOffByPi && cut.tvOffAt ? `TV group off since ${clock(cut.tvOffAt)}` : 'TV group was already off';
  }
}

/** The Overview headline's note during a real cut (like batteryNote for the UPS). */
export function homePowerNote(s: PowerStatus | null, now: number = Date.now()): string | null {
  if (!s || s.test) return null;
  const level = deltaLevel(s.delta, s.settings);
  if (s.cut && !s.cut.test) {
    const d = formatDuration(secondsSince(s.cut.start, now));
    const what =
      s.cut.cause === 'supply'
        ? `On battery for ${d}. The house has power, but the Delta isn’t getting it: check the power guard and the Delta’s charging cable.`
        : s.cut.cause === 'mains_off'
          ? `On battery: the Mains plug was switched off ${d} ago; the Pi switches it back on.`
          : `On battery: power cut for ${d}.`;
    return `${what}${level ? ` Delta ${level}.` : ''} ${tvLine(s.cut, now)}.`;
  }
  if (s.guardWaiting) return 'Power is back. The power guard waits about 40 seconds for a steady voltage before passing it to the Delta.';
  if (deltaOnBattery(s.delta)) return `The Delta is on battery${level ? ` (${level})` : ''}. The Pi confirms a power cut after 15 seconds.`;
  return null;
}

/** On battery by the Delta's own reading; `low` also needs its low-battery flag. */
export function deltaOnBattery(d: PowerDelta | null | undefined, low = false): boolean {
  return !!d?.available && d.state === 'on_battery' && (!low || !!d.lowBattery);
}

/**
 * The Delta's charge limit (learned by the agent from where it stops charging; typed in on the agent of
 * 2026-10-22) and discharge limit (a setting); the whole battery when the agent sends neither.
 */
export function deltaLimits(
  d: PowerDelta | null | undefined,
  s: Partial<PowerSettings> | null | undefined,
): { ceiling: number; floor: number } {
  return { ceiling: d?.chargeLimit ?? s?.chargeLimit ?? 100, floor: d?.dischargeLimit ?? s?.dischargeLimit ?? 0 };
}

/** The settings form's discharge limit, or why it can't be saved: a whole number in the EcoFlow app's range. */
export function limitsProblem(discharge: string): string | null {
  const whole = /^\d+$/.test(discharge.trim()) && Number(discharge) >= 0 && Number(discharge) <= 30;
  return whole ? null : 'Enter the Delta’s discharge limit: a whole number from 0 to 30.';
}

/** "about 5 h 20 m left", "… left to 10%" with a discharge limit (the agent counts it to there). */
function timeLeft(sec: number, floor: number): string {
  return `about ${formatDuration(sec)} left${floor > 0 ? ` to ${floor}%` : ''}`;
}

/** "97%, about 5 h 20 m left to 10%" on battery, "97%" otherwise; null without a reading. */
function deltaLevel(d: PowerDelta | null | undefined, settings?: Partial<PowerSettings> | null): string | null {
  if (!d?.available || d.charge == null) return null;
  const { floor } = deltaLimits(d, settings);
  return d.state === 'on_battery' && d.runtimeSec != null ? `${d.charge}%, ${timeLeft(d.runtimeSec, floor)}` : `${d.charge}%`;
}

/**
 * The Delta in one line: "On battery · 97% · about 5 h 20 m left to 10% · load 15 W · 35 °C",
 * "On mains · charging 87% → 95% at 300 W · full in about 25 min · load 21 W", "On mains · 95% · load 21 W".
 */
export function deltaLine(d: PowerDelta | null | undefined, settings?: Partial<PowerSettings> | null): string | null {
  if (!d?.available) return null;
  const { ceiling, floor } = deltaLimits(d, settings);
  const pct = d.charge != null ? `${d.charge}%` : null;
  const target = d.charge != null && d.charge < ceiling && ceiling < 100 ? ` → ${ceiling}%` : '';
  const charging = `${pct ? `charging ${pct}${target}` : 'charging'}${d.chargeW != null ? ` at ${d.chargeW} W` : ''}`;
  const parts =
    d.state === 'on_battery'
      ? ['On battery', pct, d.runtimeSec != null ? timeLeft(d.runtimeSec, floor) : null, d.lowBattery ? 'battery low' : null]
      : d.state === 'charging'
        ? ['On mains', charging, d.fullInSec != null ? `full in about ${formatDuration(d.fullInSec)}` : null]
        : ['On mains', pct];
  parts.push(d.outW != null ? `load ${d.outW} W` : d.wattsError ? 'no watts' : null, d.tempC != null ? `${d.tempC} °C` : null);
  parts.push(d.source === 'usb' && d.bluetoothError ? 'over USB' : null);
  return parts.filter(Boolean).join(' · ');
}

/**
 * How the Delta is being read, when it matters. The Pi reads it over Bluetooth first (its USB link drops out and
 * comes back only when the Delta restarts), so only USB standing in, while Bluetooth isn't reading, gets a note.
 */
export function deltaSourceNote(d: PowerDelta | null | undefined): string | null {
  if (!d?.available || d.source !== 'usb' || !d.bluetoothError) return null;
  return `Read over USB: Bluetooth isn’t reading the Delta (${d.bluetoothError}).`;
}

/** "TV group is on and in use", "TV group is on standby", from the Delta's load; plain "on" when the Pi can't tell. */
export function tvStateText(s: PowerStatus | null, on: boolean | null): string {
  if (on === null) return 'TV group is not answering';
  if (!on) {
    if (s?.tvBackOnAt) {
      return new Date(s.tvBackOnAt).getTime() > Date.now()
        ? `TV group is off, back on at ${dayClock(s.tvBackOnAt)}`
        : 'TV group is off, switching it back on';
    }
    return s?.tvKeptOff ? 'TV group is off until you switch it on' : 'TV group is off';
  }
  return s?.tvInUse === true ? 'TV group is on and in use' : s?.tvInUse === false ? 'TV group is on standby' : 'TV group is on';
}

/** During a countdown with nobody watching, before the warning went: why none comes. */
export function warningNote(s: PowerStatus | null, now: number = Date.now()): string | null {
  const cut = s?.cut;
  if (!cut || cut.mode !== 'countdown' || s.tvInUse !== false || cut.warned) return null;
  if (!cut.switchOffAt || new Date(cut.switchOffAt).getTime() <= now) return null;
  return 'Nobody’s watching: the TV group is on standby, so the Pi only sends the 5-minute warning if someone starts watching.';
}

/** A learned estimate, rounded to what it can claim: "40 min", "5 h 20 m", "17 h". */
function roughDuration(sec: number): string {
  if (sec >= 10 * 3600) return `${Math.round(sec / 3600)} h`;
  if (sec >= 3600) return formatDuration(Math.round(sec / 600) * 600);
  return formatDuration(sec);
}

/**
 * How long the network alone lasts, from what the Pi learned in power cuts:
 * after the switch-off during a countdown, if the TV group went off now when
 * it stays on until power returns, from the current charge otherwise. Null
 * with nothing to say (no Delta, or the TV group already off in a cut, where
 * the Delta's own estimate is the network alone).
 */
export function runtimeLine(s: PowerStatus | null, now: number = Date.now()): string | null {
  const r = s?.runtime;
  if (!s || !r) return null;
  const { ceiling, floor } = deltaLimits(s.delta, s.settings);
  const cut = s.cut;
  if (cut) {
    if (cut.mode === 'countdown' && r.afterSwitchOffSec != null && cut.switchOffAt) {
      const end = new Date(cut.switchOffAt).getTime() + r.afterSwitchOffSec * 1000;
      const pct = r.chargeAtSwitchOff != null ? ` (Delta about ${r.chargeAtSwitchOff}%)` : '';
      const off = floor > 0 ? `, when the Delta switches off at ${floor}%` : '';
      return `After the switch-off${pct}, the network alone lasts about ${roughDuration(r.afterSwitchOffSec)}, until about ${dayClock(new Date(end).toISOString(), new Date(now))}${off}.`;
    }
    if (cut.mode === 'until_power' && r.networkNowSec != null) {
      return `With the TV group off, the network alone would last about ${roughDuration(r.networkNowSec)}.`;
    }
    return null;
  }
  if (r.networkFullSec == null) {
    return 'The Pi learns how long the network alone lasts once a power cut runs a few minutes past the TV group’s switch-off.';
  }
  // The agent counts both figures from the charge limit (a full battery) down to the discharge limit.
  const limits = [ceiling < 100 ? `charges to ${ceiling}%` : null, floor > 0 ? `switches off at ${floor}%` : null].filter(Boolean);
  const note = limits.length ? ` The Delta ${limits.join(' and ')}.` : '';
  const charge = s.delta?.available ? s.delta.charge : undefined;
  if (charge != null && (charge <= floor || r.networkNowSec === 0)) {
    return `At ${charge}% the Delta would switch off straight away in a power cut (${roughDuration(r.networkFullSec)} on a full battery).${note}`;
  }
  if (charge != null && charge < ceiling - 1 && r.networkNowSec != null) {
    return `In a long power cut the network alone would last about ${roughDuration(r.networkNowSec)} at ${charge}% (${roughDuration(r.networkFullSec)} on a full battery).${note}`;
  }
  return `In a long power cut the network alone would last about ${roughDuration(r.networkFullSec)} on a full battery.${note}`;
}

export const extensionLabel: Record<string, string> = {
  plus10: '+10 min',
  plus30: '+30 min',
  until_power: 'until power returns',
  off_now: 'off now',
};

export function signalText(rssi: number): string {
  if (rssi >= -60) return 'strong';
  if (rssi >= -70) return 'fair';
  return 'weak';
}

/** The detail lines under a cut in the list. */
export function cutDetail(c: PowerCut): string[] {
  const out: string[] = [];
  if (c.cause === 'supply') out.push('The house had power, but the Delta wasn’t getting it: the power guard, or the Delta’s charging cable.');
  if (c.cause === 'mains_off') out.push('The Mains plug was switched off.');
  if (c.wallW != null) {
    out.push(
      c.chargingW
        ? `Before it: drawing ${c.wallW} W from the wall, ${c.chargingW} W of it charging.`
        : `Before it: drawing ${c.wallW} W from the wall.`,
    );
  }
  if (c.startCharge != null && c.lowestCharge != null) {
    const used = c.startCharge - c.lowestCharge;
    if (!c.end) out.push(used <= 0 ? `Delta at ${c.startCharge}% so far.` : `Delta ${c.startCharge}% → ${c.lowestCharge}% so far.`);
    else if (used <= 0) out.push(`Delta at ${c.startCharge}%, under 1% used.`);
    else out.push(`Delta ${c.startCharge}% → ${c.lowestCharge}%, used ${used}%.`);
  } else if (c.lowestCharge != null) out.push(`Delta down to ${c.lowestCharge}%.`);
  if (c.startApprox) out.push('Start is approximate: it began while the Pi couldn’t see the plugs.');
  if (c.tvOffAtStart) out.push('TV group was already off.');
  for (const e of c.extensions ?? []) out.push(`${clock(e.at)}: ${extensionLabel[e.kind] ?? e.kind}.`);
  if (c.tvOffAt) out.push(`TV group off at ${clock(c.tvOffAt)}.`);
  for (const o of c.overrides ?? []) out.push(`${clock(o)}: TV group turned back on.`);
  if (c.tvRestored) out.push('TV group switched back on when power returned.');
  if (c.ranOut) out.push('The Pi lost power: the battery ran out before mains came back.');
  if (c.source === 'hikvision' && c.lowestBatteryV) {
    out.push(`Hikvision UPS: battery down to ${c.lowestBatteryV.toFixed(1)} V, peak load ${c.peakLoad ?? 0}%.`);
  }
  return out;
}

const SWITCHED: Record<string, string> = { tv_off: 'TV group off', tv_on: 'TV group on', mains_on: 'Mains on', mains_off: 'Mains off' };
const TEST: Record<string, string> = {
  started: 'Test cut started',
  stopped: 'Test cut stopped',
  ended: 'Test cut finished',
  taken_over: 'Test cut ended by a real power cut',
};
const PLUG: Record<string, string> = { restarted: 'Plug restart', firmware: 'Firmware changed', reblocked: 'Router block re-added' };

export function eventText(e: PowerEvent): string {
  switch (e.kind) {
    case 'switch':
      return `${SWITCHED[e.detail] ?? e.detail}${e.note ? ` (${e.note})` : ''}${e.ok ? '' : ', failed'}`;
    case 'test':
      return TEST[e.detail] ?? `Test: ${e.detail}`;
    case 'settings':
      return `Settings changed: ${e.note ?? ''}`.trim();
    case 'plug':
      return `${PLUG[e.detail] ?? e.detail}${e.note ? `: ${e.note}` : ''}${e.ok ? '' : ', failed'}`;
    case 'delta':
      return e.detail === 'setting' ? `Delta setting: ${e.note ?? ''}`.trim() : (e.note ?? e.detail);
    default:
      return e.note ?? e.detail;
  }
}

/** The Delta's own problems (faults, heat, settings, unreadable): shown on the Delta panel, not under the plugs. */
export function isDeltaProblem(code: string): boolean {
  return code.startsWith('delta_');
}

/** A timeout from the EcoFlow app: 0 is Never. */
export function timeoutText(min: number | undefined): string {
  if (min == null) return '—';
  if (min === 0) return 'Never';
  if (min >= 60 && min % 60 === 0) return `${min / 60} h`;
  return `${min} min`;
}

/** How the Delta charges from the wall. The custom speed caps it only in custom mode. */
export function chargingText(s: PowerDeltaSettings | undefined): string | null {
  switch (s?.chargeMode) {
    case 'custom':
      return s.chargeMaxW ? `Charges from the wall at up to ${s.chargeMaxW} W (custom speed).` : 'Charges from the wall at a custom speed.';
    case 'optimal':
      return 'Battery-optimal charging: the Delta picks its own speed from the wall.';
    case 'silent':
      return 'Silent charging: slower, with less fan noise.';
    case 'unknown':
      return 'A charging mode the Pi doesn’t know (newer firmware?).';
  }
  return null;
}

export interface EnergyTotal {
  loadWh: number;
  wallWh: number;
  batteryWh: number;
  chargedWh: number;
  tvInUseSec: number;
  measuredSec: number;
  days: number; // how many days had any reading
}

/** YYYY-MM-DD in local time. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBefore(today: Date, n: number): string {
  const d = new Date(today);
  d.setDate(d.getDate() - n);
  return localDate(d);
}

function sumDays(days: PowerEnergyDay[], keep: (date: string) => boolean): EnergyTotal | null {
  const picked = days.filter((d) => keep(d.date) && d.measuredSec > 0);
  if (picked.length === 0) return null;
  const t: EnergyTotal = { loadWh: 0, wallWh: 0, batteryWh: 0, chargedWh: 0, tvInUseSec: 0, measuredSec: 0, days: picked.length };
  for (const d of picked) {
    t.loadWh += d.loadWh;
    t.wallWh += d.wallWh;
    t.batteryWh += d.batteryWh;
    t.chargedWh += d.chargedWh;
    t.tvInUseSec += d.tvInUseSec;
    t.measuredSec += d.measuredSec;
  }
  return t;
}

/** Today, yesterday, and the last 7 and 30 days (today included); null where nothing was measured. */
export function energyTotals(days: PowerEnergyDay[], today: Date = new Date()) {
  const t = localDate(today);
  const y = daysBefore(today, 1);
  const w = daysBefore(today, 7);
  const m = daysBefore(today, 30);
  return {
    today: sumDays(days, (d) => d === t),
    yesterday: sumDays(days, (d) => d === y),
    week: sumDays(days, (d) => d > w && d <= t),
    month: sumDays(days, (d) => d > m && d <= t),
  };
}

/** "0.52 kWh". */
export function kwh(wh: number): string {
  return `${(wh / 1000).toFixed(2)} kWh`;
}

/** The cost of wh from the wall, or null without a price. */
export function costText(wh: number, tariffKSh: number | undefined): string | null {
  if (!tariffKSh) return null;
  const v = (wh / 1000) * tariffKSh;
  return `KSh ${v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString()}`;
}
