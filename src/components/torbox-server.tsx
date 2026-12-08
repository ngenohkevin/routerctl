'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dayClock } from '@/lib/power';
import { timeAgo } from '@/components/device-detail-dialog';
import { Led, type LedTone } from '@/components/shell/led';
import { Segmented } from '@/components/shell/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { TorBoxCDNStatus, TorBoxMode, TorBoxPair, TorBoxPathCount } from '@/types';

const MODES: { value: TorBoxMode; label: string }[] = [
  { value: 'watch', label: 'Watch' },
  { value: 'auto', label: 'Auto' },
  { value: 'manual', label: 'Manual' },
];

const MODE_TOAST: Record<TorBoxMode, string> = {
  watch: "Watching only — TorBox's server isn't changed",
  auto: "Automatic — TorBox's server follows the tests",
  manual: 'Manual — TorBox stays on the server it has',
};

/** The current server's light: its last light checks, by the chooser's own
 *  rule (per path it hands out, when the agent reports paths). */
function serverTone(s: TorBoxCDNStatus): { tone: LedTone; label: string } {
  const checks = s.pathChecks ?? [];
  if (checks.length > 0) {
    const worst = checks.reduce((a, b) => (b.badOf4 > a.badOf4 ? b : a));
    const which = checks.length > 1 ? `${worst.label}: ` : '';
    if (s.inTrouble) return { tone: 'fault', label: `Failing: ${which}${worst.badOf4} of the last 4 checks` };
    if (worst.badOf4 > 0 || checks.some((c) => c.bad))
      return { tone: 'amber', label: `${which}${worst.badOf4} of the last 4 checks failed` };
    return { tone: 'link', label: 'Answering well' };
  }
  if (!s.lastCheck) return { tone: 'off', label: 'Not checked yet' };
  if (s.inTrouble)
    return {
      tone: 'fault',
      label: `Failing: ${s.badChecks} of the last 4 checks`,
    };
  if (s.lastCheck.bad || s.badChecks > 0)
    return {
      tone: 'amber',
      label: `${s.badChecks} of the last 4 checks failed`,
    };
  return { tone: 'link', label: 'Answering well' };
}

const seconds = (s: number) => `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;

/** "4 from TorBox storage, 1 from Johannesburg" (most first, as the agent sends them). */
function countsText(paths: TorBoxPathCount[], videos: number): string {
  if (paths.length === 1) return videos === 1 ? `from ${paths[0].label}` : `all from ${paths[0].label}`;
  return paths.map((p) => `${p.count} from ${p.label}`).join(', ');
}

/** A path's short name in a pair's row: its own server, TorBox storage, or
 *  another server's machine. */
function pathShort(path: string, label: string, region: string): string {
  if (path === region) return 'own server';
  if (path.startsWith('store/')) return 'storage';
  return label;
}

/** "own server 0.6 s · storage 1.2 s (Cloudflare Marseille, 125 ms)", plus
 *  "not looked at" / "partly measured". Empty when there's nothing to add
 *  to the row (a server measured on its own machine only). */
function pairPaths(p: TorBoxPair): string {
  const parts: string[] = [];
  const paths = p.paths ?? [];
  if (paths.some((x) => x.path !== p.region)) {
    for (const x of paths) {
      const name = pathShort(x.path, x.label, p.region);
      if (x.missing) {
        parts.push(`${name} not measured yet`);
        continue;
      }
      const notes = [x.city ? `Cloudflare ${x.city}` : '', x.city && x.rttMs > 0 ? `${Math.round(x.rttMs)} ms` : '']
        .filter(Boolean)
        .join(', ');
      parts.push(`${name} ${seconds(x.firstByteS)}${notes ? ` (${notes})` : ''}`);
    }
  }
  if (p.notLooked) parts.push('not looked at');
  else if (p.partial && !paths.some((x) => x.missing)) parts.push('partly measured');
  return parts.join(' · ');
}

const CHANGING: Record<NonNullable<TorBoxCDNStatus['changing']>['kind'], (to: string) => string> = {
  switch: (to) => `Switching to ${to}: waiting for TorBox to take it.`,
  pick: (to) => `Switching to ${to}: waiting for TorBox to take it.`,
  look: (to) => `Looking at what ${to} hands out before switching to it.`,
  return: (to) => `Going back to ${to}: waiting for TorBox to take it.`,
};

/**
 * The TorBox account's CDN server, as the agent's chooser keeps it: which
 * server and since when, why it last switched (or would, in Watch), the
 * best server × line pairs from the last test round, and the TV's measured
 * receive window. Watch | Auto | Manual; in Manual a server can be picked.
 */
export function TorBoxServer({
  status,
  onChange,
  disabled,
}: {
  status: TorBoxCDNStatus;
  onChange: (s: TorBoxCDNStatus) => void;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const light = serverTone(status);
  const lineName = (line?: string) =>
    status.pairs.find((p) => p.line === line)?.lineLabel || (line === status.line ? status.lineLabel : line) || line;

  const post = async (body: { mode: TorBoxMode } | { region: string }, ok: (s: TorBoxCDNStatus) => string) => {
    setBusy(true);
    try {
      const s = await api.setTorBoxCdn(body);
      onChange(s);
      toast.success(ok(s));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't change TorBox's server");
    } finally {
      setBusy(false);
    }
  };

  const since = status.since ? dayClock(status.since) : null;
  const switchedAgo = status.lastSwitch ? timeAgo(status.lastSwitch.at) : null;
  const tv = status.tvNow;
  const tvName = tv ? (tv.path === status.region ? `${tv.label} (own server)` : tv.label) : '';
  const tvNotes = tv
    ? [tv.city ? `Cloudflare ${tv.city}` : '', tv.rttMs ? `${Math.round(tv.rttMs)} ms` : ''].filter(Boolean).join(', ')
    : '';
  const failingPaths = (status.pathChecks ?? []).filter((c) => c.bad || c.error);
  const lastLook = status.looks && status.looks.length > 0 ? status.looks[status.looks.length - 1] : null;

  return (
    // Sized by its own width (@container), not the window's: the card is a
    // narrow column beside the speed test on a laptop, full width on a phone.
    <div className="@container mt-1 space-y-2 border-t border-hairline-soft pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <Led tone={light.tone} live={status.streaming} label={light.label} className="size-1.5" />
          <span className="text-[11px] text-ink-4">Server</span>
          <span className="text-xs font-medium text-ink-2">{status.regionLabel || 'Unknown'}</span>
          {status.serverName && <span className="num font-mono text-[11px] text-ink-4">{status.serverName}</span>}
          {since && <span className="text-[11px] text-ink-4">since {since}</span>}
        </div>
        <Segmented
          value={status.mode}
          options={MODES}
          disabled={disabled || busy}
          onChange={(mode) => post({ mode }, () => MODE_TOAST[mode])}
        />
      </div>

      {(status.profile || tv) && (
        <div className="space-y-0.5 text-[11px] text-ink-3">
          {status.profile && status.profile.videos > 0 && (
            <p>
              <span className="text-ink-4">
                {status.profile.videos === 1 ? 'Your newest video' : `Your ${status.profile.videos} newest videos`}:
              </span>{' '}
              {countsText(status.profile.paths, status.profile.videos)}{' '}
              <span className="text-ink-4">(checked {dayClock(status.profile.at)})</span>
            </p>
          )}
          {tv && (
            <p>
              <span className="text-ink-4">TV now:</span> {tvName}
              {tv.lineLabel ? ` via ${tv.lineLabel}` : ''}
              {tvNotes && <span className="text-ink-4"> ({tvNotes})</span>}
            </p>
          )}
        </div>
      )}

      <div className="space-y-1 text-[11px] text-ink-3">
        {status.problem && <p className="text-amber">{status.problem}</p>}
        {status.changing && (
          <p className="text-air">
            {CHANGING[status.changing.kind]?.(status.changing.toLabel || status.changing.to) ??
              `Changing to ${status.changing.toLabel || status.changing.to}.`}
          </p>
        )}
        {status.mode === 'watch' &&
          (status.wouldSwitch ? (
            <p>
              <span className="font-medium text-air">Would switch:</span> {status.wouldSwitch}
            </p>
          ) : (
            <p>Watching only: the tests run, nothing is switched.</p>
          ))}
        {status.lastSwitch && (
          <p>
            <span className="font-medium text-ink-2">
              Switched from {status.lastSwitch.fromLabel || status.lastSwitch.from}
              {switchedAgo ? ` ${switchedAgo}` : ''}:
            </span>{' '}
            {status.lastSwitch.reason}
          </p>
        )}
        {status.pendingLine && <p>Moves to {lineName(status.pendingLine)} when nothing is streaming from TorBox.</p>}
        {status.pathChecks
          ? failingPaths.map((c) => (
              <p key={c.path} className="text-amber">
                {status.pathChecks!.length > 1 ? `${c.label} check` : 'Last check'} {timeAgo(c.at) ?? ''}:{' '}
                {c.error || `${seconds(c.firstByteS)} to start`}
                {c.badOf4 > 1 ? ` (${c.badOf4} of the last 4 failed)` : ''}
              </p>
            ))
          : status.lastCheck &&
            (status.lastCheck.bad || status.lastCheck.error) && (
              <p className="text-amber">
                Last check {timeAgo(status.lastCheck.at) ?? ''}:{' '}
                {status.lastCheck.error || `${seconds(status.lastCheck.firstByteS)} to start`}
              </p>
            )}
        {lastLook && (
          <p>
            <span className="font-medium text-ink-2">Last look {timeAgo(lastLook.at) ?? ''}:</span>{' '}
            {lastLook.regionLabel || lastLook.region}, {lastLook.outcome}
            {(status.looksToday ?? 0) > 1 ? ` (${status.looksToday} looks today)` : ''}
          </p>
        )}
      </div>

      {status.shortlist.length > 0 ? (
        <>
          <div className="hidden max-w-md grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] items-baseline gap-x-2.5 gap-y-0.5 text-[11px] @[17.5rem]:grid @md:gap-x-4">
            <span className="text-ink-4" title="Each server is scored on what it hands out for your newest videos">
              Shortlist
              {status.lastRound ? ` · ${dayClock(status.lastRound)}` : ''}
            </span>
            <span className="text-ink-4">line</span>
            <span className="text-right text-ink-4">start</span>
            <span className="text-right text-ink-4" title="What one TV connection is estimated to get, in Mbps">
              TV Mbps
            </span>
            <span className="text-right text-ink-4" title="What the Pi measured, in Mbps">
              Pi
            </span>
            {status.shortlist.map((p) => (
              <div key={`${p.region}/${p.line}`} className="contents">
                <span className={cn('flex min-w-0 items-center gap-1.5', p.current ? 'text-ink-2' : 'text-ink-3')}>
                  {p.current ? (
                    <Led tone="link" className="size-1.5" label="In use" />
                  ) : (
                    <span className="size-1.5 shrink-0" aria-hidden />
                  )}
                  <span className="truncate">{p.regionLabel}</span>
                </span>
                <span className="text-ink-3">{p.lineLabel}</span>
                <span className="num text-right font-mono text-ink-2">{seconds(p.firstByteS)}</span>
                <span className="num text-right font-mono text-ink-2">{Math.round(p.tvMbps)}</span>
                <span className="num text-right font-mono text-ink-4">{Math.round(p.piMbps)}</span>
                {pairPaths(p) && <span className="col-span-full pb-0.5 pl-3 text-ink-4">{pairPaths(p)}</span>}
              </div>
            ))}
          </div>
          <div className="space-y-1.5 text-[11px] @[17.5rem]:hidden">
            <p className="text-ink-4">Shortlist{status.lastRound ? ` · ${dayClock(status.lastRound)}` : ''}</p>
            {status.shortlist.map((p) => (
              <div key={`${p.region}/${p.line}`}>
                <p className={cn('flex items-center gap-1.5', p.current ? 'text-ink-2' : 'text-ink-3')}>
                  {p.current ? (
                    <Led tone="link" className="size-1.5" label="In use" />
                  ) : (
                    <span className="size-1.5 shrink-0" aria-hidden />
                  )}
                  {p.regionLabel} <span className="text-ink-4">· {p.lineLabel}</span>
                </p>
                <p className="num pl-3 font-mono text-ink-3" title={`The Pi measured ${Math.round(p.piMbps)} Mbps`}>
                  {seconds(p.firstByteS)} · TV {Math.round(p.tvMbps)} Mbps
                </p>
                {pairPaths(p) && <p className="pl-3 text-ink-4">{pairPaths(p)}</p>}
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="text-[11px] text-ink-4">No test round yet: the first runs when a line is quiet.</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="num text-[11px] text-ink-4">
          TV window <span className="font-mono">{Math.round(status.windowKB)}</span> KB{' '}
          {status.windowReadings >= 5
            ? `(from ${status.windowReadings} refills)`
            : `(assumed; ${status.windowReadings} of 5 refills seen)`}
        </p>
        {status.mode === 'manual' && status.servers.length > 0 && (
          <Select
            value={status.region || undefined}
            disabled={disabled || busy}
            onValueChange={(region) => post({ region }, (s) => `TorBox now uses ${s.regionLabel || region}`)}
          >
            <SelectTrigger
              className="h-7 w-full border-hairline bg-inset text-xs @[17.5rem]:w-[180px]"
              aria-label="TorBox server"
            >
              <SelectValue placeholder="Pick a server" />
            </SelectTrigger>
            <SelectContent>
              {status.servers.map((sv) => (
                <SelectItem key={sv.region} value={sv.region} className="text-xs">
                  {sv.label}
                  {sv.unusableUntil ? ' · failing' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    </div>
  );
}
