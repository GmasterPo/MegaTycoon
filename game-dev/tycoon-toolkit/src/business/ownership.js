/**
 * Building ownership: buying a leased building outright once enough of its
 * productivity stations have been purchased.
 *
 * The default rule is 75% of station types built (configurable), after which
 * the buyout price becomes available, the lease ends permanently and the
 * building stops paying rent.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { purchasedStationCount } from './stations.js';
import { terminateLease, outstanding } from './leases.js';

/**
 * Station ownership progress for a business.
 *
 * @param {Array<object>} stations
 * @param {object} [config]
 * @returns {{purchased: number, total: number, ratio: number, required: number, eligible: boolean, shortfall: number}}
 */
export function stationProgress(stations = [], config = DEFAULT_CONFIG) {
  const total = stations.length;
  const purchased = purchasedStationCount(stations);
  const ratio = total === 0 ? 0 : purchased / total;
  const required = config.ownership.stationRatio;
  return {
    purchased,
    total,
    ratio,
    required,
    eligible: total > 0 && ratio >= required - 1e-9,
    shortfall: Math.max(0, Math.ceil(required * total) - purchased),
  };
}

/** True when the station threshold for a buyout has been reached. */
export function isEligibleForBuyout(stations, config = DEFAULT_CONFIG) {
  return stationProgress(stations, config).eligible;
}

/**
 * Buyout price for a building.
 *
 * price = rentPerPeriod * priceMultiplier * (1 + stationRatio) * tierMultiplier
 * tierMultiplier = 1 + districtTier^priceExponent / 10
 *
 * With defaults that is roughly 12 weeks of rent at full station coverage,
 * and more in later, more valuable districts.
 */
export function buyoutPrice({ lease, stations, districtTier = 1, stationsPurchasedRatio, config = DEFAULT_CONFIG }) {
  const ratio = Number.isFinite(stationsPurchasedRatio) ? stationsPurchasedRatio : stationProgress(stations, config).ratio;
  const rent = Number(lease?.amount ?? 0) || 0;
  const base = rent * config.ownership.priceMultiplier;
  const coverage = 1 + Math.max(0, Math.min(1, ratio));
  const tierMultiplier = config.ownership.useDistrictTier
    ? 1 + Math.max(0, Number(districtTier) || 0) ** config.ownership.priceExponent / 10
    : 1;
  return Math.round(base * coverage * tierMultiplier);
}

/**
 * Full buyout evaluation without changing anything: eligibility, price, and
 * how much rent the purchase would save.
 */
export function evaluateBuyout(building, { now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  const progress = stationProgress(building.stations ?? [], config);
  const price = buyoutPrice({ lease: building.lease, stations: building.stations, districtTier: building.districtTier ?? 1, config });
  return {
    eligible: progress.eligible && !building.owned,
    owned: Boolean(building.owned),
    price,
    progress,
    rentPerPeriod: building.lease?.amount ?? 0,
    weeklySavings: building.lease?.amount ?? 0,
    outstanding: building.owned ? { amount: 0, periods: 0, dueAt: null } : outstanding(building.lease, now),
    reason: building.owned ? 'already-owned' : progress.eligible ? undefined : 'station-threshold-not-met',
  };
}

/**
 * Buy a building outright.
 *
 * On success the lease is terminated (no further billing), `owned` is set and
 * the purchase is timestamped. The wallet is debited only when eligible.
 */
export function purchaseBuilding(building, { wallet, now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  const evaluation = evaluateBuyout(building, { now, config });
  if (building.owned) return { ok: false, reason: 'already-owned', building, wallet, price: 0 };
  if (!evaluation.progress.eligible) {
    return { ok: false, reason: 'station-threshold-not-met', building, wallet, price: evaluation.price, progress: evaluation.progress };
  }
  if (wallet && wallet.balance < evaluation.price) {
    return { ok: false, reason: 'insufficient-funds', building, wallet, price: evaluation.price };
  }

  const settled = terminateLease(building.lease, { now, reason: 'bought-out' });
  const nextBuilding = {
    ...building,
    owned: true,
    purchasedAt: now,
    purchasePrice: evaluation.price,
    lease: settled,
  };

  return {
    ok: true,
    building: nextBuilding,
    wallet: wallet ? { ...wallet, balance: wallet.balance - evaluation.price } : wallet,
    price: evaluation.price,
    leaseEnded: Boolean(building.lease?.active),
    progress: evaluation.progress,
  };
}

/** 'owned' or 'leased', for badges and gating. */
export function ownershipStatus(building) {
  return {
    owned: Boolean(building.owned),
    status: building.owned ? 'owned' : 'leased',
    purchasedAt: building.purchasedAt ?? null,
    leaseActive: Boolean(building.lease?.active),
    rentPerPeriod: building.owned ? 0 : building.lease?.amount ?? 0,
  };
}

/**
 * Rent avoided over `periods` billing cycles after buying the building.
 * Useful for showing a payback estimate in the buyout dialog.
 */
export function projectedLeaseSavings(building, { periods = 52 } = {}) {
  if (building.owned) return 0;
  return (building.lease?.amount ?? 0) * Math.max(0, periods);
}

/** Number of billing periods until the buyout price pays for itself. */
export function paybackPeriods(building, options = {}) {
  const price = buyoutPrice({ lease: building.lease, stations: building.stations, districtTier: building.districtTier ?? 1, config: options.config });
  const rent = building.lease?.amount ?? 0;
  if (rent <= 0) return Infinity;
  return price / rent;
}

/** Buy out several buildings, stopping when the wallet runs out. */
export function purchaseBuildings(buildings = [], { wallet, now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  let currentWallet = wallet;
  const purchased = [];
  const skipped = [];

  const nextBuildings = buildings.map((building) => {
    if (building.owned) return building;
    const result = purchaseBuilding(building, { wallet: currentWallet, now, config });
    if (!result.ok) {
      skipped.push({ id: building.id, reason: result.reason });
      return building;
    }
    currentWallet = result.wallet;
    purchased.push({ id: building.id, price: result.price });
    return result.building;
  });

  return { buildings: nextBuildings, wallet: currentWallet, purchased, skipped };
}
