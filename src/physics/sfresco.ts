import { FRESCODeckConfig, OpticalPotential } from '../types/fresco';
import { PotentialCard, groupTransfers, patchDeckCfp, patchDeckPotential, potentialCards } from './frescoParser';

// Chi-square searches with SFRESCO (FRESCO + MINUIT). This module writes the SFRESCO
// search file for a FRESCO deck and reads SFRESCO's output.

export const SEARCH_FILE = 'fit.search';
export const DECK_FILE = 'fit.in';

/** Potential parameters SFRESCO can vary: which card (pline) and column (col = p1..p6) hold them. */
export const POTENTIAL_FIT_TERMS: { key: keyof OpticalPotential; label: string; card: PotentialCard; col: number; unit: string }[] = [
  { key: 'V0', label: 'V', card: 'volume', col: 1, unit: 'MeV' },
  { key: 'r0', label: 'r_V', card: 'volume', col: 2, unit: 'fm' },
  { key: 'a0', label: 'a_V', card: 'volume', col: 3, unit: 'fm' },
  { key: 'W0', label: 'W', card: 'volume', col: 4, unit: 'MeV' },
  { key: 'rw', label: 'r_W', card: 'volume', col: 5, unit: 'fm' },
  { key: 'aw', label: 'a_W', card: 'volume', col: 6, unit: 'fm' },
  { key: 'Wd', label: 'W_D', card: 'surface', col: 4, unit: 'MeV' },
  { key: 'rd', label: 'r_D', card: 'surface', col: 5, unit: 'fm' },
  { key: 'ad', label: 'a_D', card: 'surface', col: 6, unit: 'fm' },
  { key: 'Vso', label: 'V_so', card: 'spinorbit', col: 1, unit: 'MeV' },
  { key: 'rso', label: 'r_so', card: 'spinorbit', col: 2, unit: 'fm' },
  { key: 'aso', label: 'a_so', card: 'spinorbit', col: 3, unit: 'fm' },
];

export type FitParameter =
  | { kind: 'potential'; potentialIndex: number; key: keyof OpticalPotential }
  | { kind: 'deformation'; potentialIndex: number; pline: number; col: number; label: string }
  | { kind: 'spectroscopic'; couplingId: string }
  | { kind: 'normalisation'; dataset: number }
  | { kind: 'rmatrix-energy'; term: number; jtot: number; parity: 1 | -1; energy: number }
  | { kind: 'rmatrix-width'; term: number; channel: number; width: number };

export interface FitVariable {
  param: FitParameter;
  /** Optional strict bounds (MINUIT valmin/valmax). */
  min?: number;
  max?: number;
}

export type DatasetType =
  /** dσ/dΩ (or σ/σ_Ruth, or analysing power T_kq) against angle at one energy */
  | 'angular'
  /** dσ/dΩ against lab energy at one angle */
  | 'excitation'
  /** angle-integrated cross section against lab energy */
  | 'integrated'
  /** phase shift (degrees) against lab energy for one J^π */
  | 'phase';

export type IntegratedQuantity = 'channel' | 'reaction' | 'total' | 'elastic' | 'fusion';

export type AngularScale = -1 | 0 | 1 | 2 | 3;

export interface FitDataset {
  type: DatasetType;
  /** Partition (1-based) and state within it (1-based) of the measured channel. */
  partition: number;
  state: number;
  /** angular: 'absolute' mb/sr (or scaled via iscale), or 'ratio' to Rutherford. */
  quantity: 'absolute' | 'ratio';
  /** angular: tensor rank k (0 = cross section, 1 = T10/iT11, 2 = T20/T21/T22). */
  k?: number;
  /** angular: tensor component q (0..k). */
  q?: number;
  /** angular: SFRESCO iscale (-1 dimensionless, 0 fm²/sr, 1 b/sr, 2 mb/sr, 3 µb/sr). */
  iscale?: AngularScale;
  /** True when data angles and cross sections are in the laboratory frame (lab=T). */
  lab?: boolean;
  /** Lab energy of an angular distribution (MeV). */
  energy?: number;
  /** Centre-of-mass angle of an excitation function (deg). */
  angle?: number;
  integrated?: IntegratedQuantity;
  /** Phase shift: total J, parity and entrance channel number. */
  jtot?: number;
  parity?: 1 | -1;
  channel?: number;
  /** x = angle (angular) or lab energy (others); value; absolute error. */
  points: { x: number; value: number; error: number }[];
}

export function parameterId(p: FitParameter): string {
  switch (p.kind) {
    case 'potential':
      return `pot${p.potentialIndex}:${p.key}`;
    case 'deformation':
      return `def${p.potentialIndex}:${p.pline}:${p.col}`;
    case 'spectroscopic':
      return `S:${p.couplingId}`;
    case 'normalisation':
      return `norm:${p.dataset}`;
    case 'rmatrix-energy':
      return `rmE:${p.term}`;
    case 'rmatrix-width':
      return `rmW:${p.term}:${p.channel}`;
  }
}

/** Where a potential parameter lives in the deck, or why it cannot be varied. */
export function locatePotentialParameter(
  deckText: string,
  potentialIndex: number,
  key: keyof OpticalPotential,
  /** The potential's kp when an imported deck numbers them differently from their list position. */
  deckKp?: number,
): { kp: number; pline: number; col: number; card: PotentialCard } | { error: string } {
  const term = POTENTIAL_FIT_TERMS.find((t) => t.key === key);
  if (!term) return { error: 'not a fittable parameter' };
  const kp = deckKp ?? potentialIndex + 1;
  const pline = potentialCards(deckText, kp).indexOf(term.card) + 1;
  if (pline === 0) {
    const what = term.card === 'surface' ? 'W_D' : term.card === 'spinorbit' ? 'V_so' : 'V or W';
    return { error: `Set a non-zero ${what} first: FRESCO has no ${term.card} term to vary` };
  }
  return { kp, pline, col: term.col, card: term.card };
}

const num = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(10)).toString() : '0');

interface PotNamelistGroup {
  name: string;
  values: Map<string, string[]>;
  start: number;
  end: number;
}

function readDeckNamelistGroups(text: string): PotNamelistGroup[] {
  const groups: PotNamelistGroup[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('&', i);
    if (start < 0) break;
    const nameMatch = /^&(\w+)/.exec(text.slice(start));
    if (!nameMatch) {
      i = start + 1;
      continue;
    }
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
    groups.push({ name: nameMatch[1].toLowerCase(), values, start, end: j });
    i = j + 1;
  }
  return groups;
}

function readPotFloat(group: PotNamelistGroup, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const v = group.values.get(key);
    if (v && v.length > 0) {
      const n = parseFloat(v[0].replace(/[dD]/, 'e'));
      if (!isNaN(n)) return n;
    }
  }
  return fallback;
}

/** Reads a 1..7 array such as `p`, `def`, `defp`, `deft`, `mnep`, `mnet`. */
function readPotArray(group: PotNamelistGroup, prefixes: string[]): number[] {
  const arr = [0, 0, 0, 0, 0, 0, 0];
  for (const [key, vals] of group.values) {
    for (const prefix of prefixes) {
      const range = new RegExp(`^${prefix}\\((\\d+):(\\d+)\\)$`).exec(key);
      const single = new RegExp(`^${prefix}\\((\\d+)\\)$`).exec(key) || new RegExp(`^${prefix}(\\d)$`).exec(key);
      const nums = vals.map((v) => parseFloat(v.replace(/[dD]/, 'e')));
      if (range) {
        nums.forEach((n, k) => {
          const idx = parseInt(range[1], 10) - 1 + k;
          if (idx >= 0 && idx < 7 && !isNaN(n)) arr[idx] = n;
        });
      } else if (single) {
        const idx = parseInt(single[1], 10) - 1;
        if (idx >= 0 && idx < 7 && !isNaN(nums[0])) arr[idx] = nums[0];
      } else if (key === prefix) {
        nums.forEach((n, idx) => {
          if (idx < 7 && !isNaN(n)) arr[idx] = n;
        });
      }
    }
  }
  return arr;
}

export interface DeformationTerm {
  potentialIndex: number;
  kp: number;
  pline: number;
  col: number;
  side: 'projectile' | 'target';
  isCoulomb: boolean;
  context: string;
  value: number;
  label: string;
  groupStart: number;
  groupEnd: number;
  combinedArrayPrefix?: 'mnep' | 'mnet' | 'defp' | 'deft';
}

const CONTEXT_LABEL: Record<number, string> = {
  0: 'Coulomb',
  1: 'Volume',
  2: 'Surface',
  3: 'Spin-orbit',
  4: 'Target SO',
};

/**
 * Lists every non-zero deformation multipole (p(1..7) / def(1..7) on type=10/11 cards,
 * or mnep/mnet/defp/deft on combined &pot cards) with its exact SFRESCO pline and col.
 */
export function listDeformationTerms(deckText: string): DeformationTerm[] {
  const terms: DeformationTerm[] = [];
  const plineByKp = new Map<number, number>();
  const lastBaseTypeByKp = new Map<number, number>();
  const nonZero = (g: PotNamelistGroup, keys: string[]) => keys.some((k) => Math.abs(readPotFloat(g, [k], 0)) > 1e-10);

  const pushCardTerms = (
    kp: number,
    pline: number,
    type: number,
    vals: number[],
    isCoulomb: boolean,
    context: string,
    groupStart: number,
    groupEnd: number,
    combinedArrayPrefix?: DeformationTerm['combinedArrayPrefix'],
  ) => {
    const side = type === 10 ? 'projectile' : 'target';
    for (let col = 1; col <= 7; col++) {
      const value = vals[col - 1];
      if (Math.abs(value) <= 1e-10) continue;
      const prefix = isCoulomb ? `M(E${col})` : `δ_${col}`;
      const label = `${prefix} (${side}, ${context})`;
      terms.push({
        potentialIndex: kp - 1,
        kp,
        pline,
        col,
        side,
        isCoulomb,
        context,
        value,
        label,
        groupStart,
        groupEnd,
        combinedArrayPrefix,
      });
    }
  };

  for (const g of readDeckNamelistGroups(deckText)) {
    if (g.name !== 'pot' || g.values.size === 0) continue;
    const kp = Math.abs(readPotFloat(g, ['kp'], 0));
    if (!kp) continue;
    const params = readPotArray(g, ['p', 'def']);
    const combined = !g.values.has('type') && params.every((p) => p === 0);

    if (!combined) {
      const type = Math.abs(readPotFloat(g, ['type'], 0));
      const pline = (plineByKp.get(kp) ?? 0) + 1;
      plineByKp.set(kp, pline);
      if (type === 10 || type === 11) {
        const baseType = lastBaseTypeByKp.get(kp);
        const isCoulomb = baseType === 0;
        const context = baseType !== undefined ? (CONTEXT_LABEL[baseType] ?? 'Nuclear') : 'Nuclear';
        pushCardTerms(kp, pline, type, params, isCoulomb, context, g.start, g.end);
      } else {
        lastBaseTypeByKp.set(kp, type);
      }
      continue;
    }

    const nextPline = () => {
      const pline = (plineByKp.get(kp) ?? 0) + 1;
      plineByKp.set(kp, pline);
      return pline;
    };
    if (nonZero(g, ['rc'])) {
      nextPline();
      lastBaseTypeByKp.set(kp, 0);
    }
    const mnep = readPotArray(g, ['mnep']);
    if (mnep.some((v) => Math.abs(v) > 1e-10)) {
      pushCardTerms(kp, nextPline(), 10, mnep, true, 'Coulomb', g.start, g.end, 'mnep');
    }
    const mnet = readPotArray(g, ['mnet']);
    if (mnet.some((v) => Math.abs(v) > 1e-10)) {
      pushCardTerms(kp, nextPline(), 11, mnet, true, 'Coulomb', g.start, g.end, 'mnet');
    }
    if (nonZero(g, ['v', 'w'])) {
      nextPline();
      lastBaseTypeByKp.set(kp, 1);
    }
    if (nonZero(g, ['vd', 'wd'])) {
      nextPline();
      lastBaseTypeByKp.set(kp, 2);
    }
    const defp = readPotArray(g, ['defp']);
    if (defp.some((v) => Math.abs(v) > 1e-10)) {
      pushCardTerms(kp, nextPline(), 10, defp, false, 'Nuclear', g.start, g.end, 'defp');
    }
    const deft = readPotArray(g, ['deft']);
    if (deft.some((v) => Math.abs(v) > 1e-10)) {
      pushCardTerms(kp, nextPline(), 11, deft, false, 'Nuclear', g.start, g.end, 'deft');
    }
    if (nonZero(g, ['vso', 'vsoi'])) {
      nextPline();
      lastBaseTypeByKp.set(kp, 3);
    }
  }
  return terms;
}

/** Locates a deformation parameter (kp, pline, col) on a type=10/11 card in the deck. */
export function locateDeformationParameter(
  deckText: string,
  potentialIndex: number,
  pline: number,
  col: number,
): { kp: number; pline: number; col: number; value: number } | { error: string } {
  const kp = potentialIndex + 1;
  const term = listDeformationTerms(deckText).find((t) => t.kp === kp && t.pline === pline && t.col === col);
  if (!term) return { error: `No deformation term at kp=${kp}, line=${pline}, col=${col}` };
  return { kp: term.kp, pline: term.pline, col: term.col, value: term.value };
}

function patchArrayFieldInGroup(body: string, prefixes: string[], col: number, value: number): string {
  for (const prefix of prefixes) {
    const range = body.match(new RegExp(`(^|[\\s,])${prefix}\\s*\\(\\s*(\\d+)\\s*:\\s*(\\d+)\\s*\\)\\s*=\\s*((?:[-+\\d.eEdD]+[\\s,]*)+)`, 'i'));
    if (range && col >= Number(range[2]) && col <= Number(range[3])) {
      const nums = range[4].trim().split(/[\s,]+/);
      nums[col - Number(range[2])] = num(value);
      return body.replace(range[0], `${range[1]}${prefix}(${range[2]}:${range[3]})= ${nums.join(' ')} `);
    }
    const single = new RegExp(`(^|[\\s,])(${prefix}\\s*\\(\\s*${col}\\s*\\)|${prefix}${col})\\s*=\\s*[^\\s,/]+`, 'i');
    if (single.test(body)) {
      return body.replace(single, `$1$2=${num(value)}`);
    }
  }
  return `${body.replace(/\s+$/, '')} ${prefixes[0]}(${col})=${num(value)} `;
}

function patchDeckDeformation(deck: string, kp: number, pline: number, col: number, value: number): string {
  const term = listDeformationTerms(deck).find((t) => t.kp === kp && t.pline === pline && t.col === col);
  if (!term) return deck;
  const body = deck.slice(term.groupStart, term.groupEnd);
  const prefixes = term.combinedArrayPrefix ? [term.combinedArrayPrefix] : ['p', 'def'];
  const patched = patchArrayFieldInGroup(body, prefixes, col, value);
  return deck.slice(0, term.groupStart) + patched + deck.slice(term.groupEnd);
}

/** Ensures &FRESCO in `deckText` has kqmax >= max tensor rank k requested by datasets. */
export function ensureDeckKqmax(deckText: string, datasets: FitDataset[]): string {
  const maxK = Math.max(0, ...datasets.map((d) => (d.type === 'angular' ? (d.k ?? 0) : 0)));
  if (maxK <= 0) return deckText;
  const groups = readDeckNamelistGroups(deckText);
  const fresco = groups.find((g) => g.name === 'fresco');
  if (!fresco) return deckText;
  const current = readPotFloat(fresco, ['kqmax'], 0);
  if (current >= maxK) return deckText;
  const body = deckText.slice(fresco.start, fresco.end);
  const kqMatch = /(^|[\s,])(kqmax)\s*=\s*[^\s,/]+/i;
  const updated = kqMatch.test(body)
    ? body.replace(kqMatch, `$1$2=${maxK}`)
    : `${body.replace(/\s+$/, '')} kqmax=${maxK} `;
  return deckText.slice(0, fresco.start) + updated + deckText.slice(fresco.end);
}

/** The transfer couplings in &cfp order (one &cfp per transfer, as generateFrescoDeck writes them). */
function transferIds(config: FRESCODeckConfig) {
  return groupTransfers(config)
    .flat()
    .map((c) => c.id);
}

/** Starting value of a variable, in SFRESCO's units (spectroscopic: amplitude A = √S). */
export function startingValue(config: FRESCODeckConfig, p: FitParameter, deckText?: string): number {
  switch (p.kind) {
    case 'potential':
      return config.potentials[p.potentialIndex]?.[p.key] as number;
    case 'deformation': {
      if (deckText) {
        const at = locateDeformationParameter(deckText, p.potentialIndex, p.pline, p.col);
        if (!('error' in at)) return at.value;
      }
      return 0;
    }
    case 'spectroscopic':
      return Math.sqrt(Math.max(0, config.couplings.find((c) => c.id === p.couplingId)?.spectroscopicFactor ?? 0));
    case 'normalisation':
      return 1;
    case 'rmatrix-energy':
      return p.energy;
    case 'rmatrix-width':
      return p.width;
  }
}

/** The SFRESCO search file: deck names, one &variable per variable, then the datasets. */
export function buildSearchFile(config: FRESCODeckConfig, deckText: string, variables: FitVariable[], datasets: FitDataset[]): string {
  const lines = [`'${DECK_FILE}' 'fit.out'`, `${variables.length} ${datasets.length}`];
  const bounds = (v: FitVariable) =>
    `${v.min !== undefined ? ` valmin=${num(v.min)}` : ''}${v.max !== undefined ? ` valmax=${num(v.max)}` : ''}`;

  variables.forEach((v, i) => {
    const p = v.param;
    const name = `p${i + 1}`;
    const step = Math.max(Math.abs(startingValue(config, p, deckText)) * 0.01, 0.001);
    if (p.kind === 'potential') {
      const at = locatePotentialParameter(deckText, p.potentialIndex, p.key, config.potentials[p.potentialIndex]?.kp);
      if ('error' in at) throw new Error(at.error);
      lines.push(` &variable kind=1 name='${name}' kp=${at.kp} pline=${at.pline} col=${at.col} step=${num(step)}${bounds(v)} /`);
    } else if (p.kind === 'deformation') {
      const at = locateDeformationParameter(deckText, p.potentialIndex, p.pline, p.col);
      if ('error' in at) throw new Error(at.error);
      lines.push(` &variable kind=1 name='${name}' kp=${at.kp} pline=${at.pline} col=${at.col} step=${num(step)}${bounds(v)} /`);
    } else if (p.kind === 'spectroscopic') {
      const nafrac = transferIds(config).indexOf(p.couplingId) + 1;
      if (nafrac === 0) throw new Error('Unknown transfer coupling');
      lines.push(` &variable kind=2 name='${name}' nafrac=${nafrac} step=0.01${bounds(v)} /`);
    } else if (p.kind === 'normalisation') {
      lines.push(` &variable kind=5 name='${name}' dataset=${p.dataset + 1} datanorm=1.0 step=0.01${bounds(v)} /`);
    } else if (p.kind === 'rmatrix-energy') {
      lines.push(
        ` &variable kind=3 name='${name}' term=${p.term} jtot=${num(p.jtot)} par=${p.parity} energy=${num(p.energy)} step=${num(step)}${bounds(v)} /`,
      );
    } else {
      lines.push(` &variable kind=4 name='${name}' term=${p.term} channel=${p.channel} width=${num(p.width)} step=${num(step)}${bounds(v)} /`);
    }
  });

  for (const d of datasets) {
    // `points=` instead of a closing `&` line: flang's runtime does not skip that line
    // before the next namelist, as gfortran's does.
    const common = `abserr=T lab=${d.lab ? 'T' : 'F'} points=${d.points.length}`;
    if (d.type === 'angular') {
      const k = d.k ?? 0;
      const q = d.q ?? 0;
      if (k > 0) {
        lines.push(
          ` &data type=0 idir=0 iscale=-1 k=${k} q=${q} ic=${d.partition} ia=${d.state} energy=${num(d.energy ?? config.eLab)} ${common} /`,
        );
      } else {
        const ratio = d.quantity === 'ratio';
        const iscale = ratio ? -1 : (d.iscale ?? 2);
        lines.push(
          ` &data type=0 idir=${ratio ? 1 : 0} iscale=${iscale} ic=${d.partition} ia=${d.state} energy=${num(d.energy ?? config.eLab)} ${common} /`,
        );
      }
    } else if (d.type === 'excitation') {
      lines.push(` &data type=2 idir=0 iscale=2 ic=${d.partition} ia=${d.state} angle=${num(d.angle ?? 90)} ${common} /`);
    } else if (d.type === 'integrated') {
      // SFRESCO: ic=0 selects ia = 1 reaction, -2 total, -1 elastic, 0 fusion
      const q = d.integrated ?? 'reaction';
      const [ic, ia] = q === 'channel' ? [d.partition, d.state] : [0, { reaction: 1, total: -2, elastic: -1, fusion: 0 }[q]];
      lines.push(` &data type=3 idir=0 iscale=2 ic=${ic} ia=${ia} ${common} /`);
    } else {
      lines.push(` &data type=4 iscale=-1 jtot=${num(d.jtot ?? 0.5)} par=${d.parity ?? 1} channel=${d.channel ?? 1} ${common} /`);
    }
    for (const pt of d.points) lines.push(` ${num(pt.x)} ${num(pt.value)} ${num(pt.error)}`);
  }
  lines.push('');
  return lines.join('\n');
}

/** SFRESCO commands: report, minimise with MIGRAD, report again, list theory vs data. */
export const FIT_COMMANDS = [SEARCH_FILE, 'q', 'show', 'min', 'migrad', 'end', 'q', 'show', 'exit', ''].join('\n');

/** SFRESCO commands for a χ² scan of variable `index` (1-based) with the others fixed. */
export function scanCommands(index: number, from: number, to: number, step: number): string {
  return [SEARCH_FILE, `scan ${index} ${num(from)} ${num(to)} ${num(step)}`, 'exit', ''].join('\n');
}

export interface DatasetComparison {
  /** x = angle or lab energy, as in the dataset. */
  rows: { x: number; datum: number; error: number; theory: number }[];
}

export interface FitResult {
  initialChi2PerPoint: number | null;
  finalChi2PerPoint: number | null;
  converged: boolean;
  status: string;
  /** Fitted values and MINUIT errors, in variable order. */
  values: { value: number; error: number }[];
  /** Data and theory at the data points, per dataset, from SFRESCO's `show` before and after the search. */
  before: DatasetComparison[];
  comparison: DatasetComparison[];
}

/** Every `show` listing in the output: per dataset, rows "x datum error theory chi". */
function parseShows(stdout: string): DatasetComparison[][] {
  return stdout
    .split('sfresco> ')
    .filter((chunk) => /^\s*\n\s*Dataset\s+\d+\s*<=>/.test(chunk))
    .map((chunk) =>
      chunk
        .split(/\n\s*Dataset\s+\d+\s*<=>/)
        .slice(1)
        .map((block) => {
          const rows: DatasetComparison['rows'] = [];
          for (const line of block.split('\n').slice(2)) {
            const nums = line.trim().split(/\s+/).map(Number);
            if (nums.length >= 4 && nums.slice(0, 4).every((n) => !isNaN(n))) rows.push({ x: nums[0], datum: nums[1], error: nums[2], theory: nums[3] });
            else if (rows.length > 0) break;
          }
          return { rows };
        }),
    );
}

export function parseSfrescoOutput(stdout: string, nVariables: number): FitResult {
  const chi2 = [...stdout.matchAll(/Total ChiSq\/N\s*=\s*([-\d.Ee+]+)/g)].map((m) => parseFloat(m[1]));
  // "Var   1=p1         value     1.181406, step   0.0100, error   0.0004" (last listing wins)
  const values: FitResult['values'] = [];
  for (const m of stdout.matchAll(/Var\s+(\d+)=\S*\s+value\s+([-\d.Ee+]+), step\s+[-\d.Ee+]+, error\s+([-\d.Ee+*]+)/g)) {
    values[parseInt(m[1], 10) - 1] = { value: parseFloat(m[2]), error: parseFloat(m[3]) || 0 };
  }

  const migrad = [...stdout.matchAll(/MIGRAD (MINIMIZATION HAS CONVERGED|TERMINATED WITHOUT CONVERGENCE|FAILS[^\n]*)/g)].map((m) => m[1]);
  const lastStatus = migrad[migrad.length - 1] ?? '';
  const converged = /CONVERGED/.test(lastStatus) && !/WITHOUT/.test(lastStatus);

  const shows = parseShows(stdout);

  return {
    initialChi2PerPoint: chi2.length ? chi2[0] : null,
    finalChi2PerPoint: chi2.length ? chi2[chi2.length - 1] : null,
    converged,
    status: lastStatus ? `MIGRAD ${lastStatus.toLowerCase()}` : values.length === nVariables ? 'Search finished' : 'Search did not finish',
    values: values.slice(0, nVariables),
    before: shows.length > 1 ? shows[0] : [],
    comparison: shows.length ? shows[shows.length - 1] : [],
  };
}

/** "Variable   1:V =   40.00    : ChiSq/N =222341.249 from ..." */
export function parseSfrescoScan(stdout: string): { value: number; chi2PerPoint: number }[] {
  return [...stdout.matchAll(/Variable\s+\d+:\S*\s*=\s*([-\d.Ee+]+)\s*:\s*ChiSq\/N\s*=\s*([-\d.Ee+]+)/g)].map((m) => ({
    value: parseFloat(m[1]),
    chi2PerPoint: parseFloat(m[2]),
  }));
}

/** The setup with fitted values put back (spectroscopic amplitude A -> factor S = A²). */
export function applyFitValues(config: FRESCODeckConfig, variables: FitVariable[], values: { value: number }[]): FRESCODeckConfig {
  let potentials = config.potentials;
  let couplings = config.couplings;
  variables.forEach(({ param: p }, i) => {
    const v = values[i]?.value;
    if (v === undefined || !Number.isFinite(v)) return;
    if (p.kind === 'potential') {
      potentials = potentials.map((pot, idx) => (idx === p.potentialIndex ? { ...pot, [p.key]: Number(v.toPrecision(6)) } : pot));
    } else if (p.kind === 'spectroscopic') {
      couplings = couplings.map((c) => (c.id === p.couplingId ? { ...c, spectroscopicFactor: Number((v * v).toPrecision(6)) } : c));
    }
  });
  return { ...config, potentials, couplings };
}

/** A deck written by hand, with the fitted potential values and spectroscopic amplitudes put in. */
export function applyFitValuesToDeck(deckText: string, config: FRESCODeckConfig, variables: FitVariable[], values: { value: number }[]): string {
  let deck = deckText;
  const transfers = transferIds(config);
  variables.forEach(({ param: p }, i) => {
    const v = values[i]?.value;
    if (v === undefined || !Number.isFinite(v)) return;
    if (p.kind === 'potential') {
      const at = locatePotentialParameter(deck, p.potentialIndex, p.key, config.potentials[p.potentialIndex]?.kp);
      if (!('error' in at)) deck = patchDeckPotential(deck, at.kp, at.card, at.col, Number(v.toPrecision(6)));
    } else if (p.kind === 'deformation') {
      deck = patchDeckDeformation(deck, p.potentialIndex + 1, p.pline, p.col, Number(v.toPrecision(6)));
    } else if (p.kind === 'spectroscopic') {
      deck = patchDeckCfp(deck, transfers.indexOf(p.couplingId) + 1, Number(v.toPrecision(6)));
    }
  });
  return deck;
}
