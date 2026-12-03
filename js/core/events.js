/**
 * Shared event ledger. Every crisis transition is appended once with a unique
 * id, which also makes duplicate notifications and payouts auditable.
 */

import { GAME } from '../data/config.js';

export function recordEvent(state, entry) {
  state.crisis = state.crisis ?? {};
  const seq = Math.max(0, Number(state.crisis.eventSeq) || 0) + 1;
  state.crisis.eventSeq = seq;
  const event = {
    id: entry.id ?? `evt-${seq}`,
    seq,
    at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now(),
    type: entry.type ?? 'event',
    businessId: entry.businessId ?? null,
    businessName: entry.businessName ?? null,
    districtId: entry.districtId ?? null,
    amount: Number(entry.amount) || 0,
    currency: entry.currency ?? null,
    outcome: entry.outcome ?? '',
    message: entry.message ?? '',
    severity: entry.severity ?? 'info',
    notify: entry.notify !== false,
    // The incident that caused this row, so a storm and its follow-ups group.
    incidentId: typeof entry.incidentId === 'string'
      ? entry.incidentId
      : typeof entry.eventId === 'string' ? entry.eventId : null,
  };
  state.crisis.history = [...(state.crisis.history ?? []), event].slice(-120);
  return event;
}

/**
 * Collapse a tick's ledger rows into at most one OS alert per incident. A storm
 * that damages several businesses, and the director repairs it then causes, are a
 * single alert; follow-ups are never alerts of their own.
 */
export function incidentAlerts(events = []) {
  const groups = new Map();
  for (const event of events) {
    if (!event || event.notify === false) continue;
    if (event.type !== 'weather-damage' && event.type !== 'kaiju-attack') continue;
    const key = event.incidentId ?? event.id;
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(event);
    else groups.set(key, [event]);
  }
  return [...groups.entries()].map(([id, group]) => {
    const first = group[0];
    const extra = group.length - 1;
    return {
      id,
      type: first.type,
      severity: first.severity,
      at: first.at,
      events: group.length,
      message: extra > 0 ? `${first.message} ${extra + 1} businesses affected.` : first.message,
    };
  });
}

/** Calendar day number relative to the save's creation, 1-based. */
export function gameDayOf(state, at) {
  const dayMs = GAME.dayMs;
  const start = Number(state?.createdAt) || 0;
  return Math.max(1, Math.floor((Number(at) - start) / dayMs) + 1);
}

export function clockLabel(at, dayMs = GAME.dayMs) {
  // In-game wall clock: each calendar day is 24 in-game hours, independent of
  // the real-world timezone. Every crisis panel uses this same clock.
  const phase = ((Number(at) || 0) % dayMs + dayMs) % dayMs;
  const totalMinutes = Math.floor((phase / dayMs) * 24 * 60);
  const hour = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
  const minute = String(totalMinutes % 60).padStart(2, '0');
  return `${hour}:${minute}`;
}
