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
import type { TorBoxCDNStatus, TorBoxMode } from '@/types';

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

/** The current server's light: its last light checks, by the chooser's own rule. */
function serverTone(s: TorBoxCDNStatus): { tone: LedTone; label: string } {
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

      <div className="space-y-1 text-[11px] text-ink-3">
        {status.problem && <p className="text-amber">{status.problem}</p>}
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
        {status.lastCheck && (status.lastCheck.bad || status.lastCheck.error) && (
          <p className="text-amber">
            Last check {timeAgo(status.lastCheck.at) ?? ''}:{' '}
            {status.lastCheck.error || `${seconds(status.lastCheck.firstByteS)} to start`}
          </p>
        )}
      </div>

      {status.shortlist.length > 0 ? (
        <>
          <div className="hidden max-w-md grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] items-baseline gap-x-2.5 gap-y-0.5 text-[11px] @[17.5rem]:grid @md:gap-x-4">
            <span className="text-ink-4">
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
