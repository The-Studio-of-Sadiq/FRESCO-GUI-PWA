import {
  FRESCODeckConfig,
  Partition,
  State,
  OpticalPotential,
  PotentialShape,
  BoundState,
  ChannelCoupling,
  AngularDataPoint,
  AngularChannel,
} from '../types/fresco';

// Zero-range (d,p) stripping strength D0 (MeV fm^3/2) and finite-range parameter (fm)
const ZR_D0 = -122.5;
const ZR_FNRNG = 0.746;
const POINT_CHARGE_RC = 0.0001;

const SHAPE_TO_FRESCO: Record<PotentialShape, number> = {
  'woods-saxon': 0,
  'woods-saxon-squared': 1,
  gaussian: 2,
  yukawa: 3,
  exponential: 4,
};

const FRESCO_TO_SHAPE: PotentialShape[] = [
  'woods-saxon',
  'woods-saxon-squared',
  'gaussian',
  'yukawa',
  'exponential',
];

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-',
};

/** FRESCO reads text as plain bytes: map superscripts to ASCII and drop anything else non-ASCII. */
function toAscii(text: string): string {
  return text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, (c) => SUPERSCRIPT_DIGITS[c]).replace(/[^\x20-\x7E]/g, '');
}

/** Nucleus names are CHARACTER*8 in FRESCO and must not contain quotes. */
function nucleusName(name: string): string {
  return toAscii(name).replace(/['"\s]/g, '').slice(0, 8) || 'X';
}

/** Trailing `! comment` labels carry GUI-only names; FRESCO ignores the rest of the line after `/`. */
function label(text: string): string {
  return toAscii(text).replace(/[\n\r]/g, ' ').trim();
}

const AMU_MEV = 931.494;
const HBARC = 197.327;

/**
 * FRESCO stops unless hcm * k < 0.2 in every channel ("Step size HCM is too large ... so STOP!").
 * Returns the requested step, reduced if needed to satisfy that limit.
 */
function stableStepSize(config: FRESCODeckConfig): number {
  const entrance = config.partitions[0];
  if (!entrance) return config.dr;
  const ecmIn = (config.eLab * entrance.target.massNumber) / (entrance.projectile.massNumber + entrance.target.massNumber);
  let kMax = 0;
  for (const p of config.partitions) {
    const mu = ((p.projectile.massNumber * p.target.massNumber) / (p.projectile.massNumber + p.target.massNumber)) * AMU_MEV;
    const ecm = ecmIn + p.qValue;
    if (ecm > 0) kMax = Math.max(kMax, Math.sqrt(2 * mu * ecm) / HBARC);
  }
  const limit = 0.19 / kMax;
  return kMax > 0 && config.dr > limit ? Number(limit.toPrecision(2)) : config.dr;
}

/** Compact number formatting for namelist values. */
function num(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Number(value.toPrecision(10)));
}

/**
 * Transfer couplings grouped by the pair of partitions they connect, in the order the
 * deck lists their &cfp namelists (SFRESCO's `nafrac` counts in this order).
 */
export function groupTransfers(config: FRESCODeckConfig): ChannelCoupling[][] {
  const partitionOf = (stateId: string) => config.states.find((s) => s.id === stateId)?.partitionId ?? '';
  const groups = new Map<string, ChannelCoupling[]>();
  for (const c of config.couplings.filter((x) => x.couplingType === 'transfer-dwba')) {
    const from = partitionOf(c.fromStateId);
    const to = partitionOf(c.toStateId);
    if (!from || !to || from === to) continue;
    const key = `${from}>${to}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()];
}

function statesOfPartition(config: FRESCODeckConfig, partitionId: string): State[] {
  return config.states.filter((s) => s.partitionId === partitionId);
}

/**
 * Generates a FRESCO namelist input deck (`fresco.in`) that the native Fortran
 * FRESCO executable reads on standard input.
 *
 * Radii follow the GUI convention R = r0 * At^(1/3), i.e. `at` = target mass and `ap` = 0.
 * GUI-only data (state/potential names, rmax, lmax) is written as `! comments` after each
 * namelist so that `parseFrescoDeck` can read the deck back without loss.
 */
/** FRESCO kp of the potential at this list position (imported decks keep their own numbers). */
function kpOf(config: FRESCODeckConfig, index: number): number {
  return config.potentials[index]?.kp ?? index + 1;
}

export function generateFrescoDeck(config: FRESCODeckConfig): string {
  const lines: string[] = [];
  const partitions = config.partitions;

  // States grouped by partition, in FRESCO order. A partition without states gets its ground state.
  const partitionStates = partitions.map((p) => {
    const own = statesOfPartition(config, p.id);
    if (own.length > 0) return own;
    const ground: State = {
      id: `${p.id}_gs`,
      partitionId: p.id,
      name: 'Ground State',
      excitationEnergy: 0,
      projectileSpin: p.projectile.spin,
      targetSpin: p.target.spin,
      parity: p.target.parity,
      potentialIndex: 0,
    };
    return [ground];
  });
  const stateLocation = new Map<string, { partition: number; index: number }>();
  partitionStates.forEach((list, pi) =>
    list.forEach((s, si) => stateLocation.set(s.id, { partition: pi + 1, index: si + 1 })),
  );

  const transfers = config.couplings.filter((c) => c.couplingType === 'transfer-dwba');
  const captures = config.couplings.filter((c) => c.couplingType === 'radiative-capture');
  const inelastic = config.couplings.filter((c) => c.couplingType === 'inelastic-multipole');
  const hasFiniteRange = transfers.some((c) => c.transferKind === 7);

  // Card 0: title, Card 1: NAMELIST marker
  lines.push(toAscii(config.title || 'FRESCO Calculation').slice(0, 80));
  lines.push('NAMELIST');

  // &FRESCO: numerics, angles and energy
  const maxSpin = Math.max(
    0,
    ...partitionStates.flat().map((s) => Math.abs(s.projectileSpin) + Math.abs(s.targetSpin)),
  );
  const projectileSpin = partitions[0]?.projectile.spin ?? 0;
  const hcm = config.hcmAsWritten ? config.dr : stableStepSize(config);
  if (hcm !== config.dr) {
    lines.push(`! hcm reduced from ${num(config.dr)} to ${num(hcm)} fm: FRESCO requires hcm * k < 0.2`);
  }
  // Inelastic couplings are solved exactly: FRESCO only includes the first `iblock`
  // channels' couplings (states of the entrance partition come first).
  const autoIblock = inelastic.length > 0 ? partitionStates[0]?.length ?? 0 : 0;
  const iblockPart =
    config.iblock !== undefined
      ? ` iblock=${Math.round(config.iblock)}`
      : autoIblock > 1
        ? ` iblock=${autoIblock}`
        : '';
  const iter = config.iter !== undefined ? Math.max(0, Math.round(config.iter)) : transfers.length > 0 || captures.length > 0 ? 1 : 0;
  const hasRasym = config.rasym !== undefined && config.rasym !== 0;
  const rmatchVal = hasRasym ? -Math.abs(config.rmatch) : config.rmatch;
  const rintpVal = hasFiniteRange ? (config.rintp ?? 0.5) : config.rintp;
  const nlFields: string[] = [];
  if (hasFiniteRange) {
    nlFields.push(`hnl=${num(config.hnl ?? 0.1)}`, `rnl=${num(config.rnl ?? 20)}`, `centre=${num(config.centre ?? 0)}`);
  } else {
    if (config.hnl !== undefined) nlFields.push(`hnl=${num(config.hnl)}`);
    if (config.rnl !== undefined) nlFields.push(`rnl=${num(config.rnl)}`);
    if (config.centre !== undefined) nlFields.push(`centre=${num(config.centre)}`);
  }
  const jumpCount = Math.min(6, config.jump?.length ?? 0);
  const jumpLine =
    jumpCount > 0
      ? `     jbord(1:${jumpCount})=${Array.from({ length: jumpCount }, (_, i) => num(config.jbord?.[i] ?? 0)).join(' ')} jump(1:${jumpCount})=${config.jump!
          .slice(0, jumpCount)
          .map((v) => num(Math.max(1, Math.round(v))))
          .join(' ')}`
      : null;

  const fresco = [
    ` &FRESCO hcm=${num(hcm)} rmatch=${num(rmatchVal)}${rintpVal !== undefined ? ` rintp=${num(rintpVal)}` : ''}${hasRasym ? ` rasym=${num(config.rasym!)}` : ''}`,
    ...(nlFields.length > 0 ? [`     ${nlFields.join(' ')}`] : []),
    `     jtmin=${config.jtmin !== undefined ? num(config.jtmin) : '0.0'} jtmax=${num(config.jtmax ?? config.lmax + maxSpin)} absend=${config.absend !== undefined ? num(config.absend) : '-1'}`,
    ...(jumpLine ? [jumpLine] : []),
    `     thmin=${num(config.angleStart)} thmax=${num(config.angleEnd)} thinc=${num(config.angleStep)}`,
    `     iter=${iter}${iblockPart}${config.pade ? ` pade=${config.pade}` : ''} chans=1 smats=2 xstabl=1 wdisk=1${projectileSpin > 0 ? ' kqmax=1' : ''}`,
    ...(config.frescoExtra?.trim() ? [`     ${config.frescoExtra.trim()}`] : []),
    `     elab(1)=${num(config.eLab)} /   ! rmax=${num(config.rmax)} lmax=${num(config.lmax)}`,
  ];
  lines.push(...fresco, '');

  // &PARTITION / &STATES (an imported list the form cannot express is used as written)
  if (config.rawPartitions !== undefined) lines.push(config.rawPartitions);
  else partitions.forEach((p, pi) => {
    const states = partitionStates[pi];
    lines.push(
      ` &PARTITION namep='${nucleusName(p.projectile.name)}' massp=${num(p.projectile.massNumber)} zp=${num(p.projectile.chargeNumber)}` +
        ` nex=${p.hideCrossSections ? -states.length : states.length} namet='${nucleusName(p.target.name)}' masst=${num(p.target.massNumber)} zt=${num(p.target.chargeNumber)}` +
        ` qval=${num(p.qValue)} /   ! ${label(p.name)}`,
    );
    const gs = states[0];
    const gsEp = gs?.projectileExcitationEnergy ?? 0;
    const gsBandp = gs?.projectileParity ?? p.projectile.parity;
    states.forEach((s, si) => {
      const ep = s.projectileExcitationEnergy ?? 0;
      const bandp = s.projectileParity ?? p.projectile.parity;
      const sameProj = si > 0 && ep === gsEp && s.projectileSpin === gs.projectileSpin && bandp === gsBandp;
      const sameTarg = si > 0 && s.excitationEnergy === gs.excitationEnergy && s.targetSpin === gs.targetSpin && s.parity === gs.parity;
      // Reuse ground state via copyp=1 / copyt=1 when unchanged so couplings stay attached to it.
      const projectile = sameProj ? 'copyp=1' : `jp=${num(s.projectileSpin)} bandp=${bandp} ep=${num(ep)}`;
      const target = !sameProj && sameTarg ? 'copyt=1' : `jt=${num(s.targetSpin)} bandt=${s.parity} et=${num(s.excitationEnergy)}`;
      lines.push(` &STATES ${projectile} cpot=${kpOf(config, s.potentialIndex)} ${target} /   ! ${label(s.name)}`);
    });
  });
  lines.push(' &partition /', '');

  // &POT: combined namelist (plus optional type=4 target SO), or individual cards when deformed
  config.potentials.forEach((pot, idx) => {
    const kp = kpOf(config, idx);
    if (pot.rawCards?.length) {
      // Kept exactly as written in the imported deck (the form cannot express these cards)
      lines.push(...pot.rawCards);
      return;
    }
    // Radius scaling mass: target of the first partition that uses this potential.
    // A potential used only by projectile bound states scales with the projectile; otherwise the lightest target (core).
    const user = partitionStates.findIndex((list) => list.some((s) => s.potentialIndex === idx));
    const bsUsers = config.boundStates.filter((b) => b.potentialIndex === idx);
    const projBoundOnly = user < 0 && bsUsers.length > 0 && bsUsers.every((b) => b.side === 'projectile');
    const at =
      partitions[user]?.target.massNumber ??
      (projBoundOnly
        ? Math.min(...partitions.map((p) => p.projectile.massNumber).filter((m) => m > 0)) || 1
        : Math.min(...partitions.map((p) => p.target.massNumber)));
    const shape = SHAPE_TO_FRESCO[pot.type] ?? 0;
    // Radius masses as written in an imported deck, else the GUI convention (At^1/3).
    const atOut = pot.radiusAt ?? at;
    const apOut = pot.radiusAp ?? 0;
    const radiusSum = Math.cbrt(atOut) + Math.cbrt(apOut);
    // FRESCO only applies `at` (the radius scale) through the Coulomb card, which it omits when rc=0;
    // a point-charge radius keeps the scale without changing the physics.
    const rc = pot.rc > 0 ? pot.rc : POINT_CHARGE_RC;

    // Target (type=11) and projectile (type=10) rotor deformations for inelastic couplings using this potential
    const partUser = partitions[user];
    const targetBetaByMultipole = new Map<number, number>();
    const projBetaByMultipole = new Map<number, number>();
    for (const c of inelastic) {
      const from = config.states.find((s) => s.id === c.fromStateId);
      if (partUser && from?.potentialIndex === idx && c.lambda >= 1 && c.lambda <= 7) {
        if (c.excitationSide === 'projectile') projBetaByMultipole.set(c.lambda, c.beta);
        else targetBetaByMultipole.set(c.lambda, c.beta);
      }
    }

    const vd = pot.Vd ?? 0;
    const vdr = pot.vdr ?? pot.rd;
    const vda = pot.vda ?? pot.ad;
    const vsoi = pot.Vsoi ?? 0;
    const rsoi = pot.rsoi ?? pot.rso;
    const asoi = pot.asoi ?? pot.aso;
    const vtso = pot.VsoTarget ?? 0;
    const rtso = pot.rsoTarget ?? pot.rso;
    const atso = pot.asoTarget ?? pot.aso;
    const vtsoi = pot.VsoiTarget ?? 0;
    const rtsoi = pot.rsoiTarget ?? rtso;
    const atsoi = pot.asoiTarget ?? atso;
    const hasRealSurf = vd !== 0;
    const hasImagSo = vsoi !== 0;
    const hasTargetSo = vtso !== 0 || vtsoi !== 0;
    const shaped = shape ? ` shape=${shape}` : '';
    const targetSoCard = () =>
      ` &pot kp=${kp} type=4${shaped} ${
        vtsoi !== 0
          ? `p(1:7)= ${[vtso, rtso, atso, vtsoi, rtsoi, atsoi, 0].map(num).join(' ')}`
          : `p(1:3)= ${[vtso, rtso, atso].map(num).join(' ')}`
      } /`;

    if (targetBetaByMultipole.size === 0 && projBetaByMultipole.size === 0) {
      const realSurfStr = hasRealSurf ? ` vd=${num(vd)} vdr=${num(vdr)} vda=${num(vda)}` : '';
      const imagSoStr = hasImagSo ? ` vsoi=${num(vsoi)} rsoi=${num(rsoi)} asoi=${num(asoi)}` : '';
      lines.push(
        ` &pot kp=${kp}${shaped} at=${num(atOut)} ap=${num(apOut)} rc=${num(rc)}${pot.ac ? ` ac=${num(pot.ac)}` : ''}` +
          ` v=${num(pot.V0)} rv=${num(pot.r0)} av=${num(pot.a0)}` +
          ` w=${num(pot.W0)} rw=${num(pot.rw)} aw=${num(pot.aw)}` +
          `${realSurfStr} wd=${num(pot.Wd)} wdr=${num(pot.rd)} wda=${num(pot.ad)}` +
          ` vso=${num(pot.Vso)} rso=${num(pot.rso)} aso=${num(pot.aso)}${imagSoStr} /   ! ${label(pot.name)}`,
      );
      if (hasTargetSo) lines.push(targetSoCard());
      return;
    }

    // Deformed potential: individual cards, each type=10/11 deforming the card just before it
    // (FRESCO's combined namelist would deform only the surface term).
    const deformations = (map: Map<number, number>, lengthOf: (lambda: number, beta: number) => number) => {
      const p = [0, 0, 0, 0, 0, 0, 0];
      for (const [lambda, beta] of map) p[lambda - 1] = lengthOf(lambda, beta);
      return `p(1:7)= ${p.map(num).join(' ')}`;
    };
    const target = partUser!.target;
    const projectile = partUser!.projectile;
    const radius = pot.r0 * radiusSum;
    const coulombRadius = (pot.rc || pot.r0) * radiusSum;
    const projRadius = pot.r0 * Math.cbrt(projectile.massNumber);
    const projCoulombRadius = (pot.rc || pot.r0) * Math.cbrt(projectile.massNumber);
    const card = (body: string) => ` &pot kp=${kp} ${body} /`;
    lines.push(`${card(`type=0 p(1:${pot.ac ? 4 : 3})= ${num(atOut)} ${num(apOut)} ${num(rc)}${pot.ac ? ` ${num(pot.ac)}` : ''}`)}   ! ${label(pot.name)}`);
    if (projBetaByMultipole.size > 0 && projectile.chargeNumber > 0) {
      lines.push(
        card(`type=10 ${deformations(projBetaByMultipole, (l, b) => (3 * projectile.chargeNumber * b * Math.pow(projCoulombRadius, l)) / (4 * Math.PI))}`),
      );
    }
    if (targetBetaByMultipole.size > 0 && target.chargeNumber > 0) {
      // Intrinsic Coulomb matrix element of a uniformly charged deformed sphere
      lines.push(
        card(`type=11 ${deformations(targetBetaByMultipole, (l, b) => (3 * target.chargeNumber * b * Math.pow(coulombRadius, l)) / (4 * Math.PI))}`),
      );
    }
    // Nuclear deformation lengths δ = β·R
    const nuclearDeforms: string[] = [];
    if (projBetaByMultipole.size > 0) nuclearDeforms.push(card(`type=10 ${deformations(projBetaByMultipole, (_, b) => b * projRadius)}`));
    if (targetBetaByMultipole.size > 0) nuclearDeforms.push(card(`type=11 ${deformations(targetBetaByMultipole, (_, b) => b * radius)}`));
    if (pot.V0 !== 0 || pot.W0 !== 0) {
      lines.push(card(`type=1${shaped} p(1:7)= ${[pot.V0, pot.r0, pot.a0, pot.W0, pot.rw, pot.aw, 0].map(num).join(' ')}`), ...nuclearDeforms);
    }
    if (hasRealSurf || pot.Wd !== 0) {
      lines.push(
        card(`type=2${shaped} p(1:7)= ${[vd, hasRealSurf ? vdr : 0, hasRealSurf ? vda : 0, pot.Wd, pot.rd, pot.ad, 0].map(num).join(' ')}`),
        ...nuclearDeforms,
      );
    }
    if (pot.Vso !== 0 || hasImagSo) {
      lines.push(
        card(
          `type=3${shaped} ${
            hasImagSo
              ? `p(1:7)= ${[pot.Vso, pot.rso, pot.aso, vsoi, rsoi, asoi, 0].map(num).join(' ')}`
              : `p(1:3)= ${[pot.Vso, pot.rso, pot.aso].map(num).join(' ')}`
          }`,
        ),
      );
    }
    if (hasTargetSo) lines.push(targetSoCard());
  });
  lines.push(' &pot /', '');

  // Imported overlap/coupling section the form cannot express: used exactly as written
  if (config.rawTail !== undefined) {
    lines.push(config.rawTail, '');
    return lines.join('\n');
  }

  // &OVERLAP: single-particle bound states (target side in=2 or projectile side in=1)
  type StateLoc = { partition: number; index: number };
  type PartitionPair = { core: StateLoc; composite: StateLoc };
  const interPairs = [...transfers, ...captures]
    .map((c) => {
      const from = stateLocation.get(c.fromStateId);
      const to = stateLocation.get(c.toStateId);
      if (!from || !to || from.partition === to.partition) return null;
      const fromTarg = partitions[from.partition - 1].target.massNumber;
      const toTarg = partitions[to.partition - 1].target.massNumber;
      const fromProj = partitions[from.partition - 1].projectile.massNumber;
      const toProj = partitions[to.partition - 1].projectile.massNumber;
      const targetPair: PartitionPair = toTarg >= fromTarg ? { core: from, composite: to } : { core: to, composite: from };
      const projPair: PartitionPair = toProj >= fromProj ? { core: from, composite: to } : { core: to, composite: from };
      return { coupling: c, targetPair, projPair };
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);
  const pairByCoupling = new Map(interPairs.map((t) => [t.coupling.id, t]));
  const transferPairs = interPairs.filter((t) => t.coupling.couplingType === 'transfer-dwba');

  // Bound state used by each transfer/capture: the chosen one, else by position
  const boundStateIndex = (coupling: ChannelCoupling, idx: number) => {
    const chosen = config.boundStates.findIndex((b) => b.id === coupling.boundStateId);
    return chosen >= 0 ? chosen : Math.min(idx, config.boundStates.length - 1);
  };

  config.boundStates.forEach((bs, idx) => {
    // Core and composite partitions of the coupling that uses this bound state
    const user =
      interPairs.find((t) => t.coupling.boundStateId === bs.id || t.coupling.projectileBoundStateId === bs.id) ??
      transferPairs.find((t, ti) => boundStateIndex(t.coupling, ti) === idx) ??
      interPairs[0];
    const side = bs.side ?? 'target';
    const pair = side === 'projectile' ? user?.projPair : user?.targetPair;
    const ic1 = pair?.core.partition ?? 1;
    const ic2 = pair?.composite.partition ?? Math.min(2, partitions.length);
    const inVal = side === 'projectile' ? 1 : 2;
    const sn = bs.valenceSpin ?? 0.5;
    lines.push(
      ` &overlap kn1=${idx + 1} ic1=${ic1} ic2=${ic2} in=${inVal} kind=0 nn=${bs.nodes + 1} l=${bs.orbitalL}` +
        ` sn=${num(sn)} j=${num(bs.totalJ)} kbpot=${kpOf(config, bs.potentialIndex)} be=${num(bs.bindingEnergy)}` +
        ` isc=${bs.searchV0 ? 1 : 0} /   ! ${label(bs.name)}`,
    );
  });
  lines.push(' &overlap /', '');

  // Helper to emit deduplicated &cfp lines with negative `in` on the last entry
  const emitCfps = (entries: { inAbs: 1 | 2; ib: number; ia: number; kn: number; a: number }[]) => {
    const seen = new Set<string>();
    const unique = entries.filter((e) => {
      const key = `${e.inAbs}:${e.ib}:${e.ia}:${e.kn}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    unique.forEach((e, ci) => {
      const inSign = ci === unique.length - 1 ? -e.inAbs : e.inAbs;
      lines.push(`   &cfp in=${inSign} ib=${e.ib} ia=${e.ia} kn=${e.kn} a=${num(e.a)} /`);
    });
  };

  // &COUPLING: transfers grouped per partition pair
  for (const group of groupTransfers(config)) {
    const first = pairByCoupling.get(group[0].id);
    if (!first || config.boundStates.length === 0) continue;
    const from = stateLocation.get(first.coupling.fromStateId)!;
    const to = stateLocation.get(first.coupling.toStateId)!;
    const kind = first.coupling.transferKind ?? 5;
    if (kind === 5) {
      lines.push(
        ` &coupling icto=${to.partition} icfrom=${from.partition} kind=5 p1=${num(first.coupling.d0 ?? ZR_D0)} p2=${num(first.coupling.fnrng ?? ZR_FNRNG)} /`,
      );
    } else if (kind === 6) {
      const extra = first.coupling.fnrng !== undefined ? ` ip3=1 p2=${num(first.coupling.fnrng)}` : '';
      lines.push(` &coupling icto=${to.partition} icfrom=${from.partition} kind=6${extra} /`);
    } else {
      const ip1 = first.coupling.postPrior ?? 0;
      const ip2 = first.coupling.remnant ?? 0;
      const ip3 = first.coupling.corePotentialIndex !== undefined ? kpOf(config, first.coupling.corePotentialIndex) : 0;
      lines.push(` &coupling icto=${to.partition} icfrom=${from.partition} kind=7 ip1=${ip1} ip2=${ip2} ip3=${ip3} /`);
    }

    const cfps: { inAbs: 1 | 2; ib: number; ia: number; kn: number; a: number }[] = [];
    group.forEach((coupling) => {
      const t = pairByCoupling.get(coupling.id)!;
      const tPos = transferPairs.indexOf(t);
      const kn = boundStateIndex(coupling, tPos) + 1;
      if ((kind === 6 || kind === 7) && coupling.projectileBoundStateId) {
        const pbsIdx = config.boundStates.findIndex((b) => b.id === coupling.projectileBoundStateId);
        if (pbsIdx >= 0 && pbsIdx + 1 !== kn) {
          const pAmp = (coupling.projectileAmplitudeSign ?? 1) * Math.sqrt(Math.max(0, coupling.projectileSpectroscopicFactor ?? 1));
          cfps.push({ inAbs: 1, ib: t.projPair.composite.index, ia: t.projPair.core.index, kn: pbsIdx + 1, a: pAmp });
        }
      }
      const bs = config.boundStates[kn - 1];
      const inAbs: 1 | 2 = bs?.side === 'projectile' ? 1 : 2;
      const pair = inAbs === 1 ? t.projPair : t.targetPair;
      const amplitude = (coupling.amplitudeSign ?? 1) * Math.sqrt(Math.max(0, coupling.spectroscopicFactor));
      cfps.push({ inAbs, ib: pair.composite.index, ia: pair.core.index, kn, a: amplitude });
    });
    emitCfps(cfps);
  }

  // &COUPLING: radiative capture (kind=2), grouped per partition pair
  const captureGroups = new Map<string, ChannelCoupling[]>();
  for (const c of captures) {
    const t = pairByCoupling.get(c.id);
    if (!t) continue;
    const from = stateLocation.get(c.fromStateId)!;
    const to = stateLocation.get(c.toStateId)!;
    const key = `${from.partition}>${to.partition}`;
    captureGroups.set(key, [...(captureGroups.get(key) ?? []), c]);
  }
  for (const group of captureGroups.values()) {
    if (config.boundStates.length === 0) continue;
    const first = group[0];
    const from = stateLocation.get(first.fromStateId)!;
    const to = stateLocation.get(first.toStateId)!;
    const lambda = Math.max(1, Math.round(first.lambda || 1));
    const ip1 = first.emExactMultipole ? -lambda : lambda;
    const ip2 = first.emMode ?? 1;
    const ip4 = first.emCaptureType ?? 0;
    const gProj = first.gFactorProj !== undefined ? ` p1=${num(first.gFactorProj)}` : '';
    const gTarg = first.gFactorTarg !== undefined ? ` p2=${num(first.gFactorTarg)}` : '';
    lines.push(` &coupling icto=${to.partition} icfrom=${from.partition} kind=2 ip1=${ip1} ip2=${ip2} ip3=0${ip4 !== 0 ? ` ip4=${ip4}` : ''}${gProj}${gTarg} /`);
    const cfps = group.map((c) => {
      const t = pairByCoupling.get(c.id)!;
      const kn = boundStateIndex(c, 0) + 1;
      const amplitude = (c.amplitudeSign ?? 1) * Math.sqrt(Math.max(0, c.spectroscopicFactor));
      return { inAbs: 2 as const, ib: t.targetPair.composite.index, ia: t.targetPair.core.index, kn, a: amplitude };
    });
    emitCfps(cfps);
  }
  lines.push(' &coupling /', '');

  return lines.join('\n');
}

interface NamelistGroup {
  name: string;
  values: Map<string, string[]>;
  comment: string;
  /** Offsets in the text of the '&' and of the terminating '/'. */
  start: number;
  end: number;
}

/** Splits FRESCO namelist input into `&group key=value ... /` records with trailing comments. */
function readNamelistGroups(text: string): NamelistGroup[] {
  const groups: NamelistGroup[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('&', i);
    if (start < 0) break;
    const nameMatch = /^&(\w+)/.exec(text.slice(start));
    if (!nameMatch) {
      i = start + 1;
      continue;
    }

    // Find the terminating '/' outside quotes, dropping `!` comments inside the group
    let j = start + nameMatch[0].length;
    let body = '';
    let quote: string | null = null;
    while (j < text.length) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = null;
        body += ch;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        body += ch;
      } else if (ch === '!') {
        while (j < text.length && text[j] !== '\n') j++;
        continue;
      } else if (ch === '/') {
        break;
      } else {
        body += ch;
      }
      j++;
    }

    const lineEnd = text.indexOf('\n', j);
    const rest = text.slice(j + 1, lineEnd < 0 ? text.length : lineEnd);
    const commentMatch = /^\s*!(.*)$/.exec(rest);

    const values = new Map<string, string[]>();
    const keyPattern = /([a-zA-Z_]\w*(?:\s*\([^)]*\))?)\s*=/g;
    const keys: { key: string; start: number; end: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = keyPattern.exec(body)) !== null) {
      keys.push({ key: m[1].replace(/\s+/g, '').toLowerCase(), start: m.index, end: keyPattern.lastIndex });
    }
    keys.forEach((k, ki) => {
      const raw = body.slice(k.end, ki + 1 < keys.length ? keys[ki + 1].start : body.length);
      const tokens = raw.match(/'[^']*'|"[^"]*"|[^\s,]+/g) || [];
      values.set(k.key, tokens.map((t) => t.replace(/^['"]|['"]$/g, '').trim()));
    });

    groups.push({ name: nameMatch[1].toLowerCase(), values, comment: commentMatch ? commentMatch[1].trim() : '', start, end: j });
    i = j + 1;
  }
  return groups;
}

function nlNumber(group: NamelistGroup, keys: string[], fallback: number): number {
  for (const key of keys) {
    const v = group.values.get(key);
    if (v && v.length > 0) {
      const n = parseFloat(v[0].replace(/[dD]/, 'e'));
      if (!isNaN(n)) return n;
    }
  }
  return fallback;
}

function nlString(group: NamelistGroup, key: string, fallback: string): string {
  const v = group.values.get(key);
  return v && v.length > 0 ? v[0] : fallback;
}

export type PotentialCard = 'coulomb' | 'volume' | 'surface' | 'spinorbit' | 'deformation' | 'other';

/**
 * The potential cards FRESCO builds for potential `kp`, in order. SFRESCO's `pline`
 * counts these cards (1-based). A combined `&pot` namelist is expanded as in FRESCO's
 * frxx0.f: Coulomb, Coulomb deformations (mnep, mnet), volume, surface, nuclear
 * deformations (defp, deft), spin-orbit; terms whose strengths are all zero get no card.
 */
export function potentialCards(deckText: string, kp: number): PotentialCard[] {
  const cards: PotentialCard[] = [];
  const nonZero = (g: NamelistGroup, keys: string[]) => keys.some((k) => Math.abs(nlNumber(g, [k], 0)) > 1e-10);
  const anyArray = (g: NamelistGroup, prefix: string) =>
    [...g.values.entries()].some(([k, v]) => k.startsWith(`${prefix}(`) && v.some((x) => Math.abs(parseFloat(x)) > 1e-10));
  for (const g of readNamelistGroups(deckText)) {
    if (g.name !== 'pot' || g.values.size === 0 || Math.abs(nlNumber(g, ['kp'], 0)) !== kp) continue;
    const params = nlParams(g);
    const combined = !g.values.has('type') && params.every((p) => p === 0);
    if (!combined) {
      const type = Math.abs(nlNumber(g, ['type'], 0));
      cards.push(
        type === 0 ? 'coulomb' : type === 1 ? 'volume' : type === 2 ? 'surface' : type === 3 ? 'spinorbit' : type >= 10 && type <= 13 ? 'deformation' : 'other',
      );
      continue;
    }
    if (nonZero(g, ['rc'])) cards.push('coulomb');
    if (anyArray(g, 'mnep')) cards.push('deformation');
    if (anyArray(g, 'mnet')) cards.push('deformation');
    if (nonZero(g, ['v', 'w'])) cards.push('volume');
    if (nonZero(g, ['vd', 'wd'])) cards.push('surface');
    if (anyArray(g, 'defp')) cards.push('deformation');
    if (anyArray(g, 'deft')) cards.push('deformation');
    if (nonZero(g, ['vso', 'vsoi'])) cards.push('spinorbit');
  }
  return cards;
}

// Combined &pot variables for p1..p6 of each card, with the synonyms FRESCO accepts.
const COMBINED_POT_KEYS: Partial<Record<PotentialCard, string[][]>> = {
  coulomb: [['at'], ['ap'], ['rc'], ['ac']],
  volume: [['v'], ['rv', 'r0', 'vr0'], ['av', 'a'], ['w'], ['rw', 'wr0', 'r0w'], ['aw', 'wa']],
  surface: [['vd'], ['vdr'], ['vda'], ['wd'], ['wdr', 'wdr0'], ['wda', 'awd']],
  spinorbit: [['vso'], ['rso', 'rso0'], ['aso'], ['vsoi'], ['rsoi'], ['asoi']],
};

/** Replaces `key = value` in a namelist group body, or appends it. */
function setNamelistValue(body: string, keys: string[], value: number): string {
  for (const key of keys) {
    const pattern = new RegExp(`(^|[\\s,])(${key})\\s*=\\s*[^\\s,/]+`, 'i');
    if (pattern.test(body)) return body.replace(pattern, `$1$2=${num(value)}`);
  }
  return `${body.replace(/\s+$/, '')} ${keys[0]}=${num(value)} `;
}

/**
 * Sets parameter `col` (p1..p6) of the first `card` of potential `kp` in a FRESCO deck,
 * editing the &pot namelist that defines it (combined or individual form).
 */
export function patchDeckPotential(deck: string, kp: number, card: PotentialCard, col: number, value: number): string {
  for (const g of readNamelistGroups(deck)) {
    if (g.name !== 'pot' || Math.abs(nlNumber(g, ['kp'], 0)) !== kp) continue;
    const groupText = deck.slice(g.start, g.end + 1);
    if (!potentialCards(groupText, kp).includes(card)) continue;
    let body = deck.slice(g.start, g.end);
    const params = nlParams(g);
    const combined = !g.values.has('type') && params.every((p) => p === 0);
    if (combined) {
      const keys = COMBINED_POT_KEYS[card]?.[col - 1];
      if (!keys) return deck;
      body = setNamelistValue(body, keys, value);
    } else {
      const range = body.match(/(^|[\s,])p\s*\(\s*(\d+)\s*:\s*(\d+)\s*\)\s*=\s*((?:[-+\d.eEdD]+[\s,]*)+)/i);
      if (range && col >= Number(range[2]) && col <= Number(range[3])) {
        const nums = range[4].trim().split(/[\s,]+/);
        nums[col - Number(range[2])] = num(value);
        body = body.replace(range[0], `${range[1]}p(${range[2]}:${range[3]})= ${nums.join(' ')} `);
      } else {
        body = setNamelistValue(body, [`p${col}`, `p\\(${col}\\)`], value);
      }
    }
    return deck.slice(0, g.start) + body + deck.slice(g.end);
  }
  return deck;
}

/** Sets the spectroscopic amplitude `a` of the `n`-th &cfp namelist (1-based). */
/** Sets a &FRESCO variable in a deck (the first of `keys` found; added when none is). */
export function patchDeckFresco(deck: string, keys: string[], value: number): string {
  const g = readNamelistGroups(deck).find((x) => x.name === 'fresco');
  if (!g) return deck;
  const body = deck.slice(g.start, g.end);
  for (const key of keys) {
    const pattern = new RegExp(`(^|[\\s,])(${key.replace(/[()]/g, '\\$&')})\\s*=\\s*[^\\s,/]+`, 'i');
    if (pattern.test(body)) return deck.slice(0, g.start) + body.replace(pattern, `$1$2=${num(value)}`) + deck.slice(g.end);
  }
  return `${deck.slice(0, g.end).replace(/\s+$/, '')} ${keys[0]}=${num(value)} ${deck.slice(g.end)}`;
}

/** Reads a &FRESCO number from a deck. */
export function deckFrescoNumber(deck: string, keys: string[], fallback: number): number {
  const g = readNamelistGroups(deck).find((x) => x.name === 'fresco');
  return g ? nlNumber(g, keys, fallback) : fallback;
}

export function patchDeckCfp(deck: string, n: number, amplitude: number): string {
  const g = readNamelistGroups(deck).filter((x) => x.name === 'cfp' && x.values.size > 0)[n - 1];
  if (!g) return deck;
  return deck.slice(0, g.start) + setNamelistValue(deck.slice(g.start, g.end), ['a'], amplitude) + deck.slice(g.end);
}

/** Reads p1..p7 from either `p(1:7)=...`, `p(k)=...` or `p1=...` forms. */
function nlParams(group: NamelistGroup): number[] {
  const p = [0, 0, 0, 0, 0, 0, 0];
  for (const [key, vals] of group.values) {
    const range = /^p\((\d+):(\d+)\)$/.exec(key);
    const single = /^p\((\d+)\)$/.exec(key) || /^p(\d)$/.exec(key);
    const nums = vals.map((v) => parseFloat(v.replace(/[dD]/, 'e')));
    if (range) {
      nums.forEach((n, k) => {
        const idx = parseInt(range[1], 10) - 1 + k;
        if (idx < 7 && !isNaN(n)) p[idx] = n;
      });
    } else if (single) {
      const idx = parseInt(single[1], 10) - 1;
      if (idx >= 0 && idx < 7 && !isNaN(nums[0])) p[idx] = nums[0];
    }
  }
  return p;
}

/** `key=value` pairs written in trailing comments (e.g. `! rmax=35 lmax=40`). */
function commentNumber(comment: string, key: string): number | undefined {
  const m = new RegExp(`\\b${key}\\s*=\\s*([-+0-9.eE]+)`).exec(comment);
  return m ? parseFloat(m[1]) : undefined;
}

/** Reads an integer/float array such as `jbord(1:3)=0 60 200` or `jump=4 5`. */
function nlArray(group: NamelistGroup, name: string, maxLen: number): number[] {
  const arr: number[] = [];
  for (const [key, vals] of group.values) {
    const nums = vals.map((v) => parseFloat(v.replace(/[dD]/, 'e'))).filter((n) => !isNaN(n));
    if (key === name) {
      nums.slice(0, maxLen).forEach((n, i) => {
        arr[i] = n;
      });
    } else {
      const m = new RegExp(`^${name}\\((\\d+)(?::(\\d+))?\\)$`).exec(key);
      if (m) {
        const start = parseInt(m[1], 10) - 1;
        nums.forEach((n, k) => {
          const idx = start + k;
          if (idx >= 0 && idx < maxLen) arr[idx] = n;
        });
      }
    }
  }
  return arr;
}

/** &FRESCO keys the form models (or output switches it sets itself); others pass through as written. */
const FRESCO_MODELLED_KEYS =
  /^(hcm|rmatch|rintp|hnl|rnl|centre|rasym|jtmin|jtmax|absend|thmin|thmax|thinc|iter|iblock|pade|chans|xstabl|wdisk|kqmax|elab|elab\(1\)|(jbord|jump)(\(.*\))?)$/;

const COMBINED_POT_FORM_KEYS = new Set(['kp', 'type', 'shape', 'at', 'ap', 'rc', 'ac', 'v', 'rv', 'av', 'w', 'rw', 'aw', 'vd', 'vdr', 'vda', 'wd', 'wdr', 'wda', 'vso', 'rso', 'aso', 'vsoi', 'rsoi', 'asoi']);

/** Whether the form can represent this &pot card exactly (else the potential keeps its cards as written). */
function potCardExpressible(g: NamelistGroup, typesSeen: Map<number, Set<number>>, shapes: Map<number, Set<number>>): boolean {
  const rawKp = nlNumber(g, ['kp'], 1);
  if (rawKp < 0) return false;
  const kp = rawKp;
  const shape = Math.round(nlNumber(g, ['shape'], 0));
  const keys = [...g.values.keys()];
  const combined = keys.some((k) => COMBINED_POT_FORM_KEYS.has(k) && !['kp', 'type', 'shape'].includes(k));
  if (combined) {
    if (!keys.every((k) => COMBINED_POT_FORM_KEYS.has(k) || /^def[pt]\(\d+\)$/.test(k))) return false;
    if (shape < 0 || shape > 4) return false;
    if (!shapes.has(kp)) shapes.set(kp, new Set());
    shapes.get(kp)!.add(shape);
    return shapes.get(kp)!.size === 1;
  }
  const type = Math.round(nlNumber(g, ['type'], 0));
  if (![0, 1, 2, 3, 4, 10, 11].includes(type)) return false;
  if (!keys.every((k) => ['kp', 'type', 'shape'].includes(k) || /^p(\d|\(\d+(:\d+)?\))$/.test(k))) return false;
  if (type >= 10) return !g.values.has('shape');
  if ((nlParams(g)[6] ?? 0) !== 0) return false; // p7 has no place in the combined card
  if (!typesSeen.has(kp)) typesSeen.set(kp, new Set());
  if (typesSeen.get(kp)!.has(type)) return false; // two cards of the same term
  typesSeen.get(kp)!.add(type);
  if (type === 0) return true;
  // The form writes one combined card, where shape applies to every term (Coulomb included)
  if (shape !== 0) return false;
  if (!shapes.has(kp)) shapes.set(kp, new Set());
  shapes.get(kp)!.add(shape);
  return shapes.get(kp)!.size === 1;
}

/** Whether the &PARTITION / &STATES cards are ones the form writes itself. */
function partitionsExpressible(groups: NamelistGroup[]): boolean {
  for (const g of groups) {
    if (g.values.size === 0) continue;
    const keys = [...g.values.keys()];
    if (g.name === 'partition') {
      if (!keys.every((k) => ['namep', 'massp', 'zp', 'nex', 'pwf', 'namet', 'masst', 'zt', 'qval'].includes(k))) return false;
      if (g.values.has('pwf') && !/^\.?t/i.test(nlString(g, 'pwf', 'T'))) return false;
    } else if (g.name === 'states') {
      if (!keys.every((k) => ['jp', 'copyp', 'ptyp', 'bandp', 'ep', 'cpot', 'jt', 'copyt', 'ptyt', 'bandt', 'et'].includes(k))) return false;
      const copyp = nlNumber(g, ['copyp'], 0);
      const copyt = nlNumber(g, ['copyt'], 0);
      if (copyp > 1 || copyt > 1 || copyp < 0 || copyt < 0) return false;
      if (!copyp && Math.abs(nlNumber(g, ['bandp', 'ptyp'], 1)) !== 1) return false;
      if (!copyt && Math.abs(nlNumber(g, ['bandt', 'ptyt'], 1)) !== 1) return false;
    }
  }
  return true;
}

/** Whether every &overlap, &coupling and &cfp card after the &pot list is one the form writes itself. */
function tailExpressible(groups: NamelistGroup[]): boolean {
  const only = (g: NamelistGroup, keys: string[]) => [...g.values.keys()].every((k) => keys.includes(k));
  const n = (g: NamelistGroup, k: string, d = 0) => nlNumber(g, [k], d);
  let kind = 0;
  for (const g of groups) {
    if (g.values.size === 0) continue; // terminators
    if (g.name === 'overlap') {
      if (!only(g, ['kn1', 'kn2', 'ic1', 'ic2', 'in', 'kind', 'ch1', 'nn', 'l', 'sn', 'j', 'ia', 'ib', 'kbpot', 'krpot', 'be', 'isc', 'ipc', 'nfl', 'nam', 'ampl'])) return false;
      if (n(g, 'kind') !== 0 || ![0, n(g, 'kn1')].includes(n(g, 'kn2')) || n(g, 'krpot') !== 0 || n(g, 'ipc') !== 0 || n(g, 'nfl') !== 0) return false;
      if (n(g, 'ia') !== 0 || n(g, 'ib') !== 0 || ![0, 1].includes(n(g, 'isc', 0)) || (nlString(g, 'ch1', ' ').trim() !== '')) return false;
      if (n(g, 'nam') !== 0 && n(g, 'ampl', 1) !== 1) return false;
    } else if (g.name === 'coupling') {
      kind = n(g, 'kind');
      if (kind === 5 || kind === 6) {
        if (!only(g, ['icto', 'icfrom', 'kind', 'ip1', 'ip2', 'ip3', 'p1', 'p2'])) return false;
      } else if (kind === 7) {
        if (!only(g, ['icto', 'icfrom', 'kind', 'ip1', 'ip2', 'ip3'])) return false;
      } else if (kind === 2) {
        if (!only(g, ['icto', 'icfrom', 'kind', 'ip1', 'ip2', 'ip3', 'ip4', 'p1', 'p2'])) return false;
      } else return false;
    } else if (g.name === 'cfp') {
      if (!only(g, ['in', 'ib', 'ia', 'kn', 'a'])) return false;
    } else return false; // &inel, &scale, &dalitz, &twont, ... are not in the form
  }
  return true;
}

/** A namelist value as it must be written back: numbers and logicals bare, text quoted. */
function namelistToken(v: string): string {
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eEdD][-+]?\d+)?$/.test(v) || /^\.?(t|f|true|false)\.?$/i.test(v) || /^\d+\*/.test(v)) return v;
  return `'${v.replace(/'/g, "''")}'`;
}

/**
 * Parses a FRESCO namelist input deck (as written by `generateFrescoDeck`, or a standard
 * FRESCO `.nin` file) into a FRESCODeckConfig.
 */
export function parseFrescoDeck(deckText: string): FRESCODeckConfig {
  const text = deckText.replace(/\r\n?/g, '\n');
  // FRESCO treats a second line starting with C as input for its CDCC front end (cdc.f)
  if (/^\s*[Cc]/.test(text.split('\n')[1] ?? '')) {
    throw new Error('This is CDCC front-end input (line 2 starts with "C"). The form cannot show it, but it runs exactly as written from the Input deck tab.');
  }
  const firstLine = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  let title = firstLine.trim().startsWith('&') ? 'Imported FRESCO Calculation' : firstLine.trim().replace(/^'|'$/g, '');
  if (!title) title = 'Imported FRESCO Calculation';

  let dr = 0.05;
  let rmatch = 20.0;
  let rmax = 30.0;
  let lmax = 40;
  let angleStart = 0.0;
  let angleEnd = 180.0;
  let angleStep = 1.0;
  let eLab = 25.0;
  let parsedIter: number | undefined;
  let parsedIblock: number | undefined;
  let pade: 0 | 1 | 2 | undefined;
  let rintp: number | undefined;
  let hnl: number | undefined;
  let rnl: number | undefined;
  let centre: number | undefined;
  let rasym: number | undefined;
  let jtmin: number | undefined;
  let absend: number | undefined;
  let deckJtmax: number | undefined;
  let deckKqmax: number | undefined;
  const frescoExtras: string[] = [];
  let jbord: number[] | undefined;
  let jump: number[] | undefined;

  const partitions: Partition[] = [];
  const states: State[] = [];
  const potentials: OpticalPotential[] = [];
  const boundStates: BoundState[] = [];
  const couplings: ChannelCoupling[] = [];

  const groups = readNamelistGroups(text);
  const potByKp = new Map<number, OpticalPotential>();
  const potScale = new Map<number, number>();
  const deformations: { kp: number; k: number; length: number; side: 'target' | 'projectile' }[] = [];
  const lastBaseCardType = new Map<number, number>();
  // Cards of each potential as written, and potentials the form cannot express exactly
  const rawPotCards = new Map<number, string[]>();
  const rawOnlyKp = new Set<number>();
  const potTypesSeen = new Map<number, Set<number>>();
  const potShapes = new Map<number, Set<number>>();
  let lastPotKp = 0;
  const overlapsByKn = new Map<number, BoundState>();

  interface PendingCoupling {
    kind: number;
    icto: number;
    icfrom: number;
    ip1: number;
    ip2: number;
    ip3: number;
    ip4: number;
    hasP1: boolean;
    hasP2: boolean;
    p1: number;
    p2: number;
    cfps: { inAbs: 1 | 2; ib: number; ia: number; kn: number; a: number }[];
  }
  let pending: PendingCoupling | null = null;
  const rawCouplingKps: { couplingIndex: number; kp: number }[] = [];

  const blankPotential = (kp: number, name: string): OpticalPotential => ({
    id: `pot${kp}`,
    name: name || `Potential ${kp}`,
    type: 'woods-saxon',
    V0: 0, r0: 1.25, a0: 0.65,
    W0: 0, rw: 1.25, aw: 0.65,
    Wd: 0, rd: 1.25, ad: 0.65,
    Vso: 0, rso: 1.1, aso: 0.65,
    rc: 0,
  });

  const flushPendingCoupling = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    const fromPart = partitions[p.icfrom - 1];
    const toPart = partitions[p.icto - 1];
    if (!fromPart || !toPart) return;
    const fromStates = states.filter((s) => s.partitionId === fromPart.id);
    const toStates = states.filter((s) => s.partitionId === toPart.id);
    const stateAt = (list: State[], idx1: number) => list[idx1 - 1] ?? list[0];

    const resolveFromTo = (inAbs: 1 | 2, ib: number, ia: number) => {
      const fromMass = inAbs === 1 ? fromPart.projectile.massNumber : fromPart.target.massNumber;
      const toMass = inAbs === 1 ? toPart.projectile.massNumber : toPart.target.massNumber;
      const coreIsFrom = toMass >= fromMass;
      const fromIdx = coreIsFrom ? ia : ib;
      const toIdx = coreIsFrom ? ib : ia;
      return { from: stateAt(fromStates, fromIdx), to: stateAt(toStates, toIdx) };
    };

    if (p.kind >= 5 && p.kind <= 7) {
      const transferKind = p.kind as 5 | 6 | 7;
      if (transferKind === 5) {
        for (const cfp of p.cfps) {
          if (cfp.inAbs !== 2) continue;
          const { from, to } = resolveFromTo(2, cfp.ib, cfp.ia);
          if (!from || !to) continue;
          couplings.push({
            id: `c${couplings.length + 1}`,
            fromStateId: from.id,
            toStateId: to.id,
            couplingType: 'transfer-dwba',
            lambda: 0,
            beta: 0,
            spectroscopicFactor: Number((cfp.a * cfp.a).toPrecision(6)),
            boundStateId: `bs${cfp.kn}`,
            transferKind: 5,
            // FRESCO's defaults for absent p1/p2 are 0 (no finite-range correction), not the GUI's (d,p) values
            d0: p.hasP1 ? p.p1 : 0,
            fnrng: p.hasP2 ? p.p2 : 0,
            ...(cfp.a < 0 ? { amplitudeSign: -1 } : {}),
          });
        }
        return;
      }

      // Group CFPs by (fromStateId, toStateId) so projectile (in=1) and target (in=2) overlaps pair onto one coupling
      const byPair = new Map<
        string,
        { from: State; to: State; targ: typeof p.cfps; proj: typeof p.cfps }
      >();
      for (const cfp of p.cfps) {
        const { from, to } = resolveFromTo(cfp.inAbs, cfp.ib, cfp.ia);
        if (!from || !to) continue;
        const key = `${from.id}>${to.id}`;
        let entry = byPair.get(key);
        if (!entry) {
          entry = { from, to, targ: [], proj: [] };
          byPair.set(key, entry);
        }
        if (cfp.inAbs === 1) entry.proj.push(cfp);
        else entry.targ.push(cfp);
      }

      for (const entry of byPair.values()) {
        const count = Math.max(entry.targ.length, entry.proj.length);
        for (let i = 0; i < count; i++) {
          const tCfp = entry.targ[i];
          const pCfp = entry.proj[i];
          const primary = tCfp ?? pCfp;
          const idx = couplings.length;
          const coupling: ChannelCoupling = {
            id: `c${idx + 1}`,
            fromStateId: entry.from.id,
            toStateId: entry.to.id,
            couplingType: 'transfer-dwba',
            lambda: 0,
            beta: 0,
            spectroscopicFactor: Number((primary.a * primary.a).toPrecision(6)),
            boundStateId: `bs${primary.kn}`,
            transferKind,
            ...(primary.a < 0 ? { amplitudeSign: -1 } : {}),
            ...(transferKind === 6 && p.hasP2 ? { fnrng: p.p2 } : {}),
            ...(transferKind === 7
              ? {
                  postPrior: (p.ip1 === 1 ? 1 : 0) as 0 | 1,
                  remnant: (p.ip2 === 1 ? 1 : p.ip2 === -1 ? -1 : 0) as 0 | 1 | -1,
                }
              : {}),
            ...(tCfp && pCfp
              ? {
                  projectileBoundStateId: `bs${pCfp.kn}`,
                  projectileSpectroscopicFactor: Number((pCfp.a * pCfp.a).toPrecision(6)),
                  ...(pCfp.a < 0 ? { projectileAmplitudeSign: -1 as const } : {}),
                }
              : {}),
          };
          couplings.push(coupling);
          if (transferKind === 7 && p.ip3 > 0) {
            rawCouplingKps.push({ couplingIndex: idx, kp: p.ip3 });
          }
        }
      }
    } else if (p.kind === 2) {
      for (const cfp of p.cfps) {
        const { from, to } = resolveFromTo(cfp.inAbs, cfp.ib, cfp.ia);
        if (!from || !to) continue;
        const emMode = ([0, 1, 2, 4, 5].includes(p.ip2) ? p.ip2 : 1) as 0 | 1 | 2 | 4 | 5;
        const emCaptureType = ([0, 1, 2].includes(p.ip4) ? p.ip4 : 0) as 0 | 1 | 2;
        couplings.push({
          id: `c${couplings.length + 1}`,
          fromStateId: from.id,
          toStateId: to.id,
          couplingType: 'radiative-capture',
          lambda: Math.max(1, Math.abs(Math.round(p.ip1)) || 1),
          beta: 0,
          spectroscopicFactor: Number((cfp.a * cfp.a).toPrecision(6)),
          boundStateId: `bs${cfp.kn}`,
          ...(cfp.a < 0 ? { amplitudeSign: -1 } : {}),
          emExactMultipole: p.ip1 < 0,
          emMode,
          emCaptureType,
          ...(p.hasP1 ? { gFactorProj: p.p1 } : {}),
          ...(p.hasP2 ? { gFactorTarg: p.p2 } : {}),
        });
      }
    }
  };

  for (const g of groups) {
    if (g.name === 'fresco') {
      dr = nlNumber(g, ['hcm'], dr);
      const rawRmatch = nlNumber(g, ['rmatch'], rmatch);
      rmatch = Math.abs(rawRmatch);
      angleStart = nlNumber(g, ['thmin'], angleStart);
      angleEnd = nlNumber(g, ['thmax'], angleEnd);
      angleStep = Math.abs(nlNumber(g, ['thinc'], angleStep)) || angleStep;
      eLab = nlNumber(g, ['elab(1)', 'elab'], eLab);
      const jtmax = nlNumber(g, ['jtmax'], lmax);
      lmax = commentNumber(g.comment, 'lmax') ?? Math.floor(jtmax);
      rmax = commentNumber(g.comment, 'rmax') ?? Math.max(rmatch + 10, rmax);
      // FRESCO's own defaults when a key is absent: iter=0, iblock=0, absend=0.1, kqmax=0
      parsedIter = Math.round(nlNumber(g, ['iter'], 0));
      parsedIblock = Math.round(nlNumber(g, ['iblock'], 0));
      deckJtmax = nlNumber(g, ['jtmax'], 0); // FRESCO's default jtmax is 0
      deckKqmax = Math.round(nlNumber(g, ['kqmax'], 0));
      // smats only changes the printed listing; keep the deck's (FRESCO default 0) when it has none
      if (!g.values.has('smats')) frescoExtras.push('smats=0');
      // xstabl also changes which channels FRESCO prints; the GUI reads the listing, so keep the deck's (default 0)
      if (Math.round(nlNumber(g, ['xstabl'], 0)) !== 1) frescoExtras.push(`xstabl=${Math.round(nlNumber(g, ['xstabl'], 0))}`);
      // With QR stabilisation (hort) FRESCO's wdisk=1 output turns the cross sections into NaN: keep the deck's wdisk
      if (nlNumber(g, ['hort'], 0) !== 0) frescoExtras.push(`wdisk=${Math.round(nlNumber(g, ['wdisk'], 0))}`);
      if (!g.values.has('elab(1)') && !g.values.has('elab')) {
        const firstElab = [...g.values.entries()].find(([k]) => /^elab\(1:\d+\)$/.test(k));
        if (firstElab) eLab = parseFloat(firstElab[1][0].replace(/[dD]/, 'e')) || eLab;
      }
      // Everything else in &FRESCO is kept as written (output switches the GUI relies on are not)
      for (const [key, vals] of g.values) {
        // rasym only counts when rmatch < 0 (then the form models it); otherwise keep it as written
        if (FRESCO_MODELLED_KEYS.test(key) && !(key === 'rasym' && rawRmatch >= 0)) continue;
        if (key === 'smats' && nlNumber(g, ['smats'], 2) === 2) continue; // what the generator writes anyway
        frescoExtras.push(`${key}=${vals.map(namelistToken).join(' ')}`);
      }
      if (g.values.has('pade')) {
        const pv = Math.round(nlNumber(g, ['pade'], 0));
        if (pv === 1 || pv === 2) pade = pv;
      }
      if (g.values.has('rintp')) rintp = nlNumber(g, ['rintp'], 0.5);
      if (g.values.has('hnl')) hnl = nlNumber(g, ['hnl'], 0.1);
      if (g.values.has('rnl')) rnl = nlNumber(g, ['rnl'], 4);
      if (g.values.has('centre')) centre = nlNumber(g, ['centre'], 0);
      if (g.values.has('rasym') && rawRmatch < 0) {
        const r = nlNumber(g, ['rasym'], 0);
        if (r !== 0) rasym = r;
      }
      if (g.values.has('jtmin')) {
        const jt = nlNumber(g, ['jtmin'], 0);
        if (jt !== 0) jtmin = jt;
      }
      {
        const ab = nlNumber(g, ['absend'], 0.1);
        if (ab !== -1) absend = ab;
      }
      const parsedJump = nlArray(g, 'jump', 6);
      const parsedJbord = nlArray(g, 'jbord', 6);
      const lastJump = parsedJump.reduce((acc, v, i) => (v > 0 ? i : acc), -1);
      if (lastJump >= 0) {
        jump = Array.from({ length: lastJump + 1 }, (_, i) => Math.max(1, Math.round(parsedJump[i] || 1)));
        jbord = Array.from({ length: lastJump + 1 }, (_, i) => parsedJbord[i] ?? 0);
      }
    } else if (g.name === 'partition' && g.values.size > 0) {
      const pIdx = partitions.length + 1;
      const namep = nlString(g, 'namep', 'p');
      const namet = nlString(g, 'namet', 'T');
      partitions.push({
        id: `p${pIdx}`,
        name: g.comment || `${namep} + ${namet}`,
        projectile: { name: namep, massNumber: nlNumber(g, ['massp'], 1), chargeNumber: nlNumber(g, ['zp'], 0), spin: 0, parity: 1 },
        target: { name: namet, massNumber: nlNumber(g, ['masst'], 1), chargeNumber: nlNumber(g, ['zt'], 0), spin: 0, parity: 1 },
        qValue: nlNumber(g, ['qval'], 0),
        ...(nlNumber(g, ['nex'], 1) < 0 ? { hideCrossSections: true } : {}),
      });
    } else if (g.name === 'states') {
      const partition = partitions[partitions.length - 1];
      if (!partition) continue;
      const own = states.filter((s) => s.partitionId === partition.id);
      const previous = own[own.length - 1];
      const copyp = Math.round(nlNumber(g, ['copyp'], 0));
      const copyt = Math.round(nlNumber(g, ['copyt'], 0));
      const pCopySrc = copyp > 0 ? own[copyp - 1] : undefined;
      const tCopySrc = copyt > 0 ? own[copyt - 1] : undefined;
      const jp = pCopySrc ? pCopySrc.projectileSpin : nlNumber(g, ['jp'], previous?.projectileSpin ?? 0);
      const jt = tCopySrc ? tCopySrc.targetSpin : nlNumber(g, ['jt'], previous?.targetSpin ?? 0);
      const parityP: 1 | -1 = pCopySrc
        ? pCopySrc.projectileParity ?? partition.projectile.parity
        : nlNumber(g, ['bandp', 'ptyp'], 1) < 0
          ? -1
          : 1;
      const parityT: 1 | -1 = tCopySrc ? tCopySrc.parity : nlNumber(g, ['bandt', 'ptyt'], previous?.parity ?? 1) < 0 ? -1 : 1;
      const ep = pCopySrc ? pCopySrc.projectileExcitationEnergy ?? 0 : nlNumber(g, ['ep'], 0);
      const et = tCopySrc ? tCopySrc.excitationEnergy : nlNumber(g, ['et'], 0);
      if (own.length === 0) {
        partition.projectile.spin = jp;
        partition.projectile.parity = parityP;
        partition.target.spin = jt;
        partition.target.parity = parityT;
      }
      states.push({
        id: `s${states.length + 1}`,
        partitionId: partition.id,
        name: g.comment || `State ${own.length + 1}`,
        excitationEnergy: et,
        projectileSpin: jp,
        targetSpin: jt,
        parity: parityT,
        // cpot=0 (FRESCO's default) means the potential numbered like this partition
        potentialIndex: (Math.round(nlNumber(g, ['cpot', 'kp'], 0)) > 0 ? Math.round(nlNumber(g, ['cpot', 'kp'], 0)) : partitions.length) - 1,
        ...(ep !== 0 ? { projectileExcitationEnergy: ep } : {}),
        ...(parityP !== partition.projectile.parity ? { projectileParity: parityP } : {}),
      });
    } else if (g.name === 'step') {
      // &STEP couplings belong to the type 12/13 &pot card just before them
      if (lastPotKp > 0) {
        rawPotCards.get(lastPotKp)?.push(`   ${text.slice(g.start, g.end + 1).trim()}`);
        rawOnlyKp.add(lastPotKp);
      }
    } else if (g.name === 'pot' && g.values.size > 0) {
      const kp = Math.abs(nlNumber(g, ['kp'], 1));
      lastPotKp = kp;
      if (!rawPotCards.has(kp)) rawPotCards.set(kp, []);
      // A negative kp only marks the last card; the generator writes its own '&pot /' terminator
      rawPotCards.get(kp)!.push(` ${text.slice(g.start, g.end + 1).trim().replace(/\bkp\s*=\s*-\s*(\d+)/i, 'kp=$1')}`);
      if (!potCardExpressible(g, potTypesSeen, potShapes)) rawOnlyKp.add(kp);
      let pot = potByKp.get(kp);
      if (!pot) {
        pot = blankPotential(kp, g.comment);
        potByKp.set(kp, pot);
      } else if (g.comment && pot.name === `Potential ${kp}`) {
        pot.name = g.comment;
      }

      const has = (k: string) => g.values.has(k);
      if (has('shape')) {
        const shape = Math.round(nlNumber(g, ['shape'], 0));
        if (shape >= 0 && shape < FRESCO_TO_SHAPE.length) pot.type = FRESCO_TO_SHAPE[shape];
      }

      if (has('at') || has('ap') || has('rc') || has('v') || has('w') || has('vd') || has('wd') || has('vso') || has('vsoi')) {
        // Combined namelist form
        let scale = potScale.get(kp) ?? 1;
        if (has('at') || has('ap')) {
          // Keep the deck's radius masses: radii stay as written (no rescaling to At^1/3)
          pot.radiusAt = nlNumber(g, ['at'], 0);
          pot.radiusAp = nlNumber(g, ['ap'], 0);
          scale = 1;
          potScale.set(kp, scale);
        }
        if (has('ac') && nlNumber(g, ['ac'], 0) !== 0) pot.ac = nlNumber(g, ['ac'], 0);
        if (has('rc')) {
          const rc = nlNumber(g, ['rc'], 0);
          pot.rc = rc <= POINT_CHARGE_RC ? 0 : rc * scale;
        }
        if (has('v')) pot.V0 = nlNumber(g, ['v'], 0);
        if (has('rv')) pot.r0 = nlNumber(g, ['rv'], pot.r0) * scale;
        if (has('av')) pot.a0 = nlNumber(g, ['av'], pot.a0);
        if (has('w')) pot.W0 = nlNumber(g, ['w'], 0);
        if (has('rw')) pot.rw = nlNumber(g, ['rw'], pot.rw) * scale;
        if (has('aw')) pot.aw = nlNumber(g, ['aw'], pot.aw);
        if (has('vd')) {
          const vdVal = nlNumber(g, ['vd'], 0);
          if (vdVal !== 0) {
            pot.Vd = vdVal;
            pot.vdr = nlNumber(g, ['vdr'], pot.rd) * scale;
            pot.vda = nlNumber(g, ['vda'], pot.ad);
          }
        }
        if (has('wd')) pot.Wd = nlNumber(g, ['wd'], 0);
        if (has('wdr')) pot.rd = nlNumber(g, ['wdr'], pot.rd) * scale;
        if (has('wda')) pot.ad = nlNumber(g, ['wda'], pot.ad);
        if (has('vso')) pot.Vso = nlNumber(g, ['vso'], 0);
        if (has('rso')) pot.rso = nlNumber(g, ['rso'], pot.rso) * scale;
        if (has('aso')) pot.aso = nlNumber(g, ['aso'], pot.aso);
        if (has('vsoi')) {
          const vsoiVal = nlNumber(g, ['vsoi'], 0);
          if (vsoiVal !== 0) {
            pot.Vsoi = vsoiVal;
            pot.rsoi = nlNumber(g, ['rsoi'], pot.rso) * scale;
            pot.asoi = nlNumber(g, ['asoi'], pot.aso);
          }
        }
        for (const [key, vals] of g.values) {
          const defT = /^deft\((\d+)\)$/.exec(key);
          if (defT) deformations.push({ kp, k: parseInt(defT[1], 10), length: parseFloat(vals[0]), side: 'target' });
          const defP = /^defp\((\d+)\)$/.exec(key);
          if (defP) deformations.push({ kp, k: parseInt(defP[1], 10), length: parseFloat(vals[0]), side: 'projectile' });
        }
      } else {
        // Individual Card 9/10 form: kp, type, p(1:7)
        const type = Math.abs(nlNumber(g, ['type'], 0));
        const p = nlParams(g);
        const previousBaseType = lastBaseCardType.get(kp);
        if (type <= 9) lastBaseCardType.set(kp, type);
        if (type === 0) {
          // Card 9: radii are multiples of A1^(1/3) + A2^(1/3); keep those masses and the radii as written
          pot.radiusAt = p[0];
          pot.radiusAp = p[1];
          potScale.set(kp, 1);
          pot.rc = p[2] <= POINT_CHARGE_RC ? 0 : p[2];
          if (p[3]) pot.ac = p[3];
        } else {
          const scale = potScale.get(kp) ?? 1;
          if (type === 1) {
            Object.assign(pot, { V0: p[0], r0: p[1] * scale, a0: p[2], W0: p[3], rw: p[4] * scale, aw: p[5] });
          } else if (type === 2) {
            if (p[0] !== 0) Object.assign(pot, { Vd: p[0], vdr: p[1] * scale, vda: p[2] });
            if (p[3] !== 0) Object.assign(pot, { Wd: p[3], rd: p[4] * scale, ad: p[5] });
          } else if (type === 3) {
            if (p[0] !== 0) Object.assign(pot, { Vso: p[0], rso: p[1] * scale, aso: p[2] });
            if (p[3] !== 0) Object.assign(pot, { Vsoi: p[3], rsoi: p[4] * scale, asoi: p[5] });
          } else if (type === 4) {
            if (p[0] !== 0) Object.assign(pot, { VsoTarget: p[0], rsoTarget: p[1] * scale, asoTarget: p[2] });
            if (p[3] !== 0) Object.assign(pot, { VsoiTarget: p[3], rsoiTarget: p[4] * scale, asoiTarget: p[5] });
          } else if ((type === 10 || type === 11) && previousBaseType !== 0) {
            const side = type === 10 ? 'projectile' : 'target';
            // After a nuclear card, p(k) = deformation length for multipole k (after the
            // Coulomb card it is the Coulomb matrix element, which follows from β)
            p.slice(0, 7).forEach((length, i) => {
              if (length !== 0 && !deformations.some((d) => d.kp === kp && d.k === i + 1 && d.side === side)) {
                deformations.push({ kp, k: i + 1, length, side });
              }
            });
          }
        }
      }
    } else if (g.name === 'overlap' && g.values.size > 0) {
      const kn = nlNumber(g, ['kn1'], overlapsByKn.size + 1);
      const ic1 = nlNumber(g, ['ic1'], 1);
      const core = partitions[ic1 - 1];
      const inVal = Math.abs(nlNumber(g, ['in'], 2));
      const side: 'projectile' | 'target' = inVal === 1 ? 'projectile' : 'target';
      const sn = nlNumber(g, ['sn'], 0.5);
      overlapsByKn.set(kn, {
        id: `bs${kn}`,
        name: g.comment || `Bound state ${kn}`,
        coreName: (side === 'projectile' ? core?.projectile.name : core?.target.name) ?? 'core',
        valenceName: 'n',
        bindingEnergy: nlNumber(g, ['be'], 0),
        orbitalL: nlNumber(g, ['l'], 0),
        totalJ: nlNumber(g, ['j'], 0.5),
        nodes: Math.max(0, nlNumber(g, ['nn'], 1) - 1),
        potentialIndex: Math.max(1, nlNumber(g, ['kbpot'], 1)) - 1,
        searchV0: nlNumber(g, ['isc'], 0) !== 0,
        ...(side === 'projectile' ? { side } : {}),
        ...(sn !== 0.5 ? { valenceSpin: sn } : {}),
      });
    } else if (g.name === 'coupling') {
      flushPendingCoupling();
      if (g.values.size > 0) {
        const kind = nlNumber(g, ['kind'], 0);
        if (kind === 2 || (kind >= 5 && kind <= 7)) {
          pending = {
            kind,
            icto: Math.abs(nlNumber(g, ['icto'], 2)),
            icfrom: nlNumber(g, ['icfrom'], 1),
            ip1: nlNumber(g, ['ip1'], 0),
            ip2: nlNumber(g, ['ip2'], kind === 2 ? 1 : 0),
            ip3: nlNumber(g, ['ip3'], 0),
            ip4: nlNumber(g, ['ip4'], 0),
            hasP1: g.values.has('p1'),
            hasP2: g.values.has('p2'),
            p1: nlNumber(g, ['p1'], 0),
            p2: nlNumber(g, ['p2'], 0),
            cfps: [],
          };
        }
      }
    } else if (g.name === 'cfp' && pending) {
      const rawIn = nlNumber(g, ['in'], 2);
      if (rawIn !== 0) {
        pending.cfps.push({
          inAbs: Math.abs(rawIn) === 1 ? 1 : 2,
          ib: nlNumber(g, ['ib'], 1),
          ia: nlNumber(g, ['ia'], 1),
          kn: nlNumber(g, ['kn'], 1),
          a: nlNumber(g, ['a'], 1),
        });
      }
    }
  }
  flushPendingCoupling();

  [...potByKp.keys()].sort((a, b) => a - b).forEach((kp) => {
    const pot = potByKp.get(kp)!;
    pot.id = `pot${kp}`;
    if (kp !== potentials.length + 1) pot.kp = kp; // keep the deck's numbering when it skips numbers
    potentials.push(pot);
  });
  // States, overlaps and core-core potentials refer to potentials by KP; re-index in case KP numbers have gaps.
  const kpOrder = [...potByKp.keys()].sort((a, b) => a - b);
  states.forEach((s) => {
    const idx = kpOrder.indexOf(s.potentialIndex + 1);
    s.potentialIndex = idx >= 0 ? idx : 0;
  });
  [...overlapsByKn.keys()].sort((a, b) => a - b).forEach((kn) => {
    const bs = overlapsByKn.get(kn)!;
    const idx = kpOrder.indexOf(bs.potentialIndex + 1);
    bs.potentialIndex = idx >= 0 ? idx : 0;
    boundStates.push(bs);
  });
  for (const ref of rawCouplingKps) {
    const idx = kpOrder.indexOf(ref.kp);
    if (idx >= 0) couplings[ref.couplingIndex].corePotentialIndex = idx;
  }

  // Target (type=11) and projectile (type=10) deformations become inelastic couplings from the ground state
  for (const d of deformations) {
    const potIndex = kpOrder.indexOf(d.kp);
    const users = states.filter((s) => s.potentialIndex === potIndex);
    const ground = users[0];
    const partition = partitions.find((p) => p.id === ground?.partitionId);
    if (!ground || !partition) continue;
    const isProj = d.side === 'projectile';
    const mass = isProj ? partition.projectile.massNumber : partition.target.massNumber;
    const radius = (potentials[potIndex]?.r0 || 1.2) * Math.cbrt(mass || 1);
    const matchesProj = (s: State) =>
      (s.projectileExcitationEnergy ?? 0) !== (ground.projectileExcitationEnergy ?? 0) ||
      s.projectileSpin !== ground.projectileSpin ||
      (s.projectileParity ?? partition.projectile.parity) !== (ground.projectileParity ?? partition.projectile.parity);
    const matchesTarg = (s: State) =>
      s.excitationEnergy !== ground.excitationEnergy || s.targetSpin !== ground.targetSpin || s.parity !== ground.parity;
    const candidates = users.slice(1).filter((s) => (isProj ? matchesProj(s) : matchesTarg(s)));
    const targets = candidates.length > 0 ? candidates : !isProj ? users.slice(1) : [];
    targets.forEach((excited) => {
      couplings.push({
        id: `c${couplings.length + 1}`,
        fromStateId: ground.id,
        toStateId: excited.id,
        couplingType: 'inelastic-multipole',
        lambda: d.k,
        beta: Number((d.length / radius).toPrecision(6)),
        spectroscopicFactor: 1,
        ...(isProj ? { excitationSide: 'projectile' } : {}),
      });
    });
  }

  // Default fallback if parsing minimal deck
  if (partitions.length === 0) {
    partitions.push({
      id: 'p1',
      name: 'p + 208Pb',
      projectile: { name: 'p', massNumber: 1, chargeNumber: 1, spin: 0.5, parity: 1 },
      target: { name: '208Pb', massNumber: 208, chargeNumber: 82, spin: 0, parity: 1 },
      qValue: 0,
    });
  }

  if (potentials.length === 0) {
    potentials.push({
      id: 'pot1',
      name: 'Default Optical Model',
      type: 'woods-saxon',
      V0: 50.0,
      r0: 1.25,
      a0: 0.65,
      W0: 10.0,
      rw: 1.25,
      aw: 0.65,
      Wd: 5.0,
      rd: 1.25,
      ad: 0.58,
      Vso: 6.0,
      rso: 1.1,
      aso: 0.6,
      rc: 1.25,
    });
  }

  if (states.length === 0) {
    states.push({
      id: 'st1',
      partitionId: partitions[0].id,
      name: 'Ground State 0+',
      excitationEnergy: 0.0,
      projectileSpin: 0.5,
      targetSpin: 0,
      parity: 1,
      potentialIndex: 0,
    });
  }

  const hasTransfersOrCapture = couplings.some((c) => c.couplingType === 'transfer-dwba' || c.couplingType === 'radiative-capture');
  const hasInelastic = couplings.some((c) => c.couplingType === 'inelastic-multipole');
  const firstPartCount = states.filter((s) => s.partitionId === partitions[0].id).length;
  const autoIter = hasTransfersOrCapture ? 1 : 0;
  const autoIblock = hasInelastic && firstPartCount > 1 ? firstPartCount : undefined;

  // An &overlap/&coupling section the form cannot express is kept as written
  // The &pot list ends with an empty &pot or with a card whose kp is negative
  const potEnd = groups.find((g) => g.name === 'pot' && (g.values.size === 0 || nlNumber(g, ['kp'], 1) < 0));
  let rawTail: string | undefined;
  if (potEnd && !tailExpressible(groups.filter((g) => g.start > potEnd.end))) {
    const lineEnd = text.indexOf('\n', potEnd.end);
    rawTail = lineEnd < 0 ? '' : text.slice(lineEnd + 1).replace(/\s+$/, '');
  }

  // A &PARTITION/&STATES list the form cannot express is kept as written (up to its '&partition /')
  let rawPartitions: string | undefined;
  const partGroups = groups.filter((g) => g.name === 'partition' || g.name === 'states');
  const partEnd = groups.find((g) => g.name === 'partition' && g.values.size === 0);
  if (partGroups.length > 0 && partEnd && !partitionsExpressible(partGroups)) {
    const first = partGroups[0];
    const lineStart = text.lastIndexOf('\n', first.start) + 1;
    rawPartitions = text.slice(lineStart, partEnd.start).replace(/\s+$/, '');
  }

  // Potentials the form cannot express keep their cards as written
  for (const kp of rawOnlyKp) {
    const pot = potByKp.get(kp);
    if (pot) pot.rawCards = rawPotCards.get(kp);
  }

  // Radius masses that are just the GUI convention (at = target mass of the user partition, ap = 0) are dropped
  potentials.forEach((pot, idx) => {
    if (pot.radiusAt === undefined) return;
    const userState = states.find((s) => s.potentialIndex === idx);
    const userPartition = partitions.find((p) => p.id === userState?.partitionId);
    if (userPartition && (pot.radiusAp ?? 0) === 0 && pot.radiusAt === userPartition.target.massNumber) {
      delete pot.radiusAt;
      delete pot.radiusAp;
    }
  });
  // jtmax as written, unless it is what the generator would write from lmax
  const maxChannelSpin = Math.max(
    0,
    ...states.map((s) => Math.abs(s.projectileSpin) + Math.abs(s.targetSpin)),
    ...partitions.filter((p) => !states.some((s) => s.partitionId === p.id)).map((p) => Math.abs(p.projectile.spin) + Math.abs(p.target.spin)),
  );
  // A deck's hcm is used as written when the automatic stability reduction would change it
  const hcmChanged = stableStepSize({ title, eLab, rmatch, rmax, dr, lmax, angleStart, angleEnd, angleStep, partitions, states, potentials, boundStates, couplings }) !== dr;
  const keepJtmax = deckJtmax !== undefined && deckJtmax !== lmax + maxChannelSpin;
  if (deckKqmax !== undefined && deckKqmax !== ((partitions[0]?.projectile.spin ?? 0) > 0 ? 1 : 0)) frescoExtras.push(`kqmax=${deckKqmax}`);

  return {
    title,
    eLab,
    rmatch,
    rmax,
    dr,
    lmax,
    angleStart,
    angleEnd,
    angleStep,
    partitions,
    states,
    potentials,
    boundStates,
    couplings,
    ...(parsedIter !== undefined && parsedIter !== autoIter ? { iter: parsedIter } : {}),
    ...(parsedIblock !== undefined && parsedIblock !== (autoIblock ?? 0) ? { iblock: parsedIblock } : {}),
    ...(pade !== undefined ? { pade } : {}),
    ...(rintp !== undefined ? { rintp } : {}),
    ...(hnl !== undefined ? { hnl } : {}),
    ...(rnl !== undefined ? { rnl } : {}),
    ...(centre !== undefined ? { centre } : {}),
    ...(rasym !== undefined ? { rasym } : {}),
    ...(jbord !== undefined ? { jbord } : {}),
    ...(jump !== undefined ? { jump } : {}),
    ...(jtmin !== undefined ? { jtmin } : {}),
    ...(absend !== undefined ? { absend } : {}),
    ...(keepJtmax ? { jtmax: deckJtmax } : {}),
    ...(hcmChanged ? { hcmAsWritten: true } : {}),
    ...(rawTail !== undefined ? { rawTail } : {}),
    ...(rawPartitions !== undefined ? { rawPartitions } : {}),
    ...(frescoExtras.length > 0 ? { frescoExtra: frescoExtras.join(' ') } : {}),
  };
}

/**
 * Parses `fort.16` XMGrace output file from FRESCO containing columns:
 * Angle (cm), Cross section (mb/sr), Rutherford cross section (mb/sr), Ratio to Rutherford, Ay
 * Handles multi-channel XMGrace datasets (e.g. Partition 1 Excit 1, Partition 1 Excit 2)
 */
export interface Fort16Dataset {
  datasetIndex: number;
  legend: string;
  partition?: number;
  excit?: number;
  points: AngularDataPoint[];
}

export function parseFort16Output(fort16Text: string): AngularDataPoint[] {
  if (!fort16Text) return [];

  const lines = fort16Text.split('\n');
  const datasets: Fort16Dataset[] = [];

  let currentPoints: AngularDataPoint[] = [];
  let currentLegend = '';

  const saveCurrentDataset = () => {
    if (currentPoints.length > 0) {
      let partition = 1;
      let excit = 1;

      const partMatch = currentLegend.match(/Partition\s*=\s*(\d+)/i);
      const excitMatch = currentLegend.match(/Excit\s*=\s*(\d+)/i);
      if (partMatch) partition = parseInt(partMatch[1], 10);
      if (excitMatch) excit = parseInt(excitMatch[1], 10);

      datasets.push({
        datasetIndex: datasets.length,
        legend: currentLegend || `Channel ${datasets.length + 1}`,
        partition,
        excit,
        points: currentPoints,
      });
      currentPoints = [];
      currentLegend = '';
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Filter XMGrace @ directive lines
    if (trimmed.startsWith('@')) {
      if (trimmed.includes('legend')) {
        if (currentPoints.length > 0) {
          saveCurrentDataset();
        }
        const quoteMatch = trimmed.match(/"([^"]+)"/) || trimmed.match(/'([^']+)'/);
        if (quoteMatch) {
          currentLegend = quoteMatch[1] || quoteMatch[2] || '';
        } else {
          const fallbackMatch = trimmed.match(/legend\s+(?:string\s+\d+\s+)?(\S+)/i);
          if (fallbackMatch) {
            currentLegend = fallbackMatch[1] || '';
          }
        }
      }
      continue;
    }

    // XMGrace end-of-set marker
    if (trimmed.startsWith('&')) {
      saveCurrentDataset();
      continue;
    }

    if (trimmed.startsWith('#') || trimmed.startsWith('!') || trimmed.startsWith('$')) {
      continue;
    }

    // Ignore text header lines
    if (/[a-zA-Z]{2,}/.test(trimmed) && !trimmed.includes('e-') && !trimmed.includes('e+') && !trimmed.includes('E-') && !trimmed.includes('E+')) {
      continue;
    }

    const parts = trimmed.split(/\s+/).map(Number);
    if (parts.length >= 2 && parts.every((n) => !isNaN(n))) {
      const angleCm = parts[0];
      const sigmaMb = parts[1];
      const sigmaRutherford = parts.length >= 3 ? parts[2] : 0;
      const ratioRutherford = parts.length >= 4 ? parts[3] : (sigmaRutherford > 0 ? sigmaMb / sigmaRutherford : 1);
      const ay = parts.length >= 5 ? parts[4] : 0;

      if (angleCm >= 0 && angleCm <= 180 && sigmaMb >= 0) {
        // Implicit new dataset block if angle resets/decreases
        if (currentPoints.length > 0 && angleCm <= currentPoints[currentPoints.length - 1].angleCm) {
          saveCurrentDataset();
        }

        currentPoints.push({
          angleCm,
          angleLab: angleCm,
          sigmaMb,
          sigmaRutherford,
          ratioRutherford,
          ay,
        });
      }
    }
  }

  saveCurrentDataset();

  if (datasets.length === 0) return [];

  // Primary dataset selection: Ground state elastic channel (Excit = 1, Partition = 1) or first dataset
  const primaryDataset =
    datasets.find((d) => d.partition === 1 && d.excit === 1) ||
    datasets.find((d) => d.excit === 1) ||
    datasets[0];

  return primaryDataset.points.sort((a, b) => a.angleCm - b.angleCm);
}

/**
 * Parses every outgoing channel's angular distribution from FRESCO standard output
 * (fresco.out), in output order: the elastic channel first, then inelastic and transfer
 * channels. Unlike fort.16, which holds only the ratio to Rutherford for charged elastic
 * scattering, stdout always gives absolute cross sections in mb/sr.
 */
export function parseFrescoOutChannels(frescoOutText: string, projectileSpin = 0): AngularChannel[] {
  if (!frescoOutText) return [];

  // One block per outgoing channel:
  //   " CROSS SECTIONS FOR OUTGOING p        & 13C      in state #   1 with spins & parities 0.5  + &  0.5  +;  0"
  //   "    30.00 deg.: X-S =  8044.145719 mb/sr,          & pols = 0. -0.00648"
  //   "+                                         /R =   1.0503E+00"
  //   "                                           Integrated   76.8314 mb, over [   0.000, 120.000] ..."
  // `/R` (ratio to Rutherford) is only printed for charged elastic channels; `pols` only with KQMAX > 0.
  const headerPattern = /CROSS SECTIONS FOR OUTGOING\s+(\S+)\s*&\s*(\S+)\s+in state #\s*(\d+)(?:\s+with spins & parities\s+([\d.]+))?/i;
  const xsPattern = /^\s*([\d.]+)\s*deg\.\s*:\s*X-S\s*=\s*([-\d.E+]+)\s*mb\/sr(?:.*pols\s*=\s*(.*))?/i;
  const ratioPattern = /^\+.*\/R\s*=\s*([-\d.E+]+)/i;
  const integratedPattern = /Integrated\s*([-\d.E+]+)\s*mb/i;

  const channels: AngularChannel[] = [];
  let current: AngularChannel | null = null;
  let spin = projectileSpin;
  for (const line of frescoOutText.split('\n')) {
    const header = line.match(headerPattern);
    if (header) {
      spin = header[4] !== undefined ? parseFloat(header[4]) : channels.length === 0 ? projectileSpin : 0;
      current = { label: `${header[1]} + ${header[2]}, state ${header[3]}`, points: [] };
      channels.push(current);
      continue;
    }
    if (!current) continue;

    const ratio = line.match(ratioPattern);
    if (ratio && current.points.length > 0) {
      const last = current.points[current.points.length - 1];
      last.ratioRutherford = parseFloat(ratio[1]);
      last.sigmaRutherford = last.ratioRutherford > 0 ? last.sigmaMb / last.ratioRutherford : 0;
      continue;
    }

    const integrated = line.match(integratedPattern);
    if (integrated && !isNaN(parseFloat(integrated[1]))) {
      current.integratedMb = parseFloat(integrated[1]);
      continue;
    }

    const match = line.match(xsPattern);
    if (match) {
      const angleCm = parseFloat(match[1]);
      const sigmaMb = parseFloat(match[2]);
      // pols = T10 iT11 (Madison); analysing power of the outgoing projectile from iT11
      const pols = match[3] ? match[3].trim().split(/\s+/).map(Number) : [];
      const iT11 = pols.length >= 2 && !isNaN(pols[1]) ? pols[1] : 0;
      // Ay = <S_y>/s = iT11 * sqrt(2(s+1)/(3s)): sqrt(2) for spin 1/2, 2/sqrt(3) for spin 1
      const ay = spin > 0 ? iT11 * Math.sqrt((2 * (spin + 1)) / (3 * spin)) : 0;
      if (!isNaN(angleCm) && !isNaN(sigmaMb) && angleCm >= 0 && angleCm <= 180 && sigmaMb >= 0) {
        current.points.push({ angleCm, angleLab: angleCm, sigmaMb, sigmaRutherford: 0, ratioRutherford: 1.0, ay });
      }
    }
  }
  return channels
    .filter((c) => c.points.length > 0)
    .map((c) => ({ ...c, points: c.points.sort((a, b) => a.angleCm - b.angleCm) }));
}

/**
 * Parses the elastic angular distribution from FRESCO standard output (fresco.out).
 */
export function parseFrescoOutCrossSections(frescoOutText: string, projectileSpin = 0): AngularDataPoint[] {
  if (!frescoOutText) return [];

  const elastic = parseFrescoOutChannels(frescoOutText, projectileSpin)[0];
  if (elastic && elastic.points.length >= 2) {
    return elastic.points;
  }

  const lines = frescoOutText.split('\n');

  // Pattern 2: Strict Tabular FRESCO Parser
  // Requires explicit table headers specifying BOTH an angle descriptor (THETA, ANGLE, DEG) AND a cross-section descriptor (SIGMA, X-S, CROSS, RUTH, MB/SR).
  // Strictly validates that candidate angle values strictly monotonically increase (angle_i > angle_{i-1}).
  let currentBlock: AngularDataPoint[] = [];
  let bestBlock: AngularDataPoint[] = [];
  let inAngleTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const upper = line.toUpperCase();

    // Trigger table mode ONLY if header contains both ANGLE descriptor and SIGMA/CROSS SECTION descriptor
    const hasAngleHeader = upper.includes('ANGLE') || upper.includes('THETA') || upper.includes('DEG');
    const hasSigmaHeader =
      upper.includes('SIGMA') || upper.includes('X-S') || upper.includes('CROSS SECTION') || upper.includes('RUTH') || upper.includes('MB/SR');

    if (hasAngleHeader && hasSigmaHeader) {
      inAngleTable = true;
      if (currentBlock.length > bestBlock.length) {
        bestBlock = currentBlock;
      }
      currentBlock = [];
      continue;
    }

    if (inAngleTable) {
      const trimmed = line.trim();

      // End table block on empty line, dashed line, or new section header
      if (!trimmed || trimmed.startsWith('---') || trimmed.startsWith('===') || upper.includes('SECTION') || upper.includes('STATE #') || upper.includes('FRESCO')) {
        if (currentBlock.length > bestBlock.length) {
          bestBlock = currentBlock;
        }
        currentBlock = [];
        inAngleTable = false;
        continue;
      }

      // Ignore text header rows within table block
      if (/[a-zA-Z]{3,}/.test(trimmed) && !trimmed.includes('E-') && !trimmed.includes('E+')) {
        continue;
      }

      const parts = trimmed.split(/\s+/).map(Number);
      if (parts.length >= 2 && parts.every((n) => !isNaN(n))) {
        const angleCm = parts[0];
        const sigmaMb = parts[1];

        const lastAngle = currentBlock.length > 0 ? currentBlock[currentBlock.length - 1].angleCm : -1;

        // Monotonic increase check & angle boundary check
        if (angleCm >= 0 && angleCm <= 180 && angleCm > lastAngle && sigmaMb >= 0) {
          const ratioRutherford = parts.length >= 3 ? parts[2] : 1;
          const sigmaRutherford = parts.length >= 4 ? parts[3] : (ratioRutherford > 0 ? sigmaMb / ratioRutherford : 0);
          const ay = parts.length >= 5 ? parts[4] : 0;

          currentBlock.push({
            angleCm,
            angleLab: angleCm,
            sigmaMb,
            sigmaRutherford,
            ratioRutherford,
            ay,
          });
        } else {
          // Angle was not strictly increasing or out of bounds -> end this table block
          if (currentBlock.length > bestBlock.length) {
            bestBlock = currentBlock;
          }
          currentBlock = [];
          inAngleTable = false;
        }
      } else {
        if (currentBlock.length > bestBlock.length) {
          bestBlock = currentBlock;
        }
        currentBlock = [];
        inAngleTable = false;
      }
    }
  }

  if (currentBlock.length > bestBlock.length) {
    bestBlock = currentBlock;
  }

  if (bestBlock.length >= 2) {
    return bestBlock.sort((a, b) => a.angleCm - b.angleCm);
  }

  return [];
}

