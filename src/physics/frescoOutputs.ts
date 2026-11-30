// Descriptions and defensive parsers for FRESCO's auxiliary output files.
// Descriptions are drawn from src/man/outputfiles.txt and src/source/fresco.f.

export const FRESCO_FILE_DESCRIPTIONS: Record<string, string> = {
  'fresco.out': 'Standard output listing (cross sections, diagnostics, summary)',
  'fort.3': 'Local copy of FRESCO input deck',
  'fort.4': 'External potentials / form factors',
  'fort.7': 'Elastic S-matrix elements',
  'fort.13': 'Total cross sections for each Elab and excited state',
  'fort.14': 'Interaction potentials',
  'fort.16': 'Differential cross section tables (XMGrace)',
  'fort.17': 'Output scattering wavefunctions and S-matrix',
  'fort.19': 'Cross sections for plotting',
  'fort.34': 'Output potentials',
  'fort.35': 'Astrophysical S-factors vs Ecm',
  'fort.36': 'Output scattering AMPL amplitudes',
  'fort.37': 'Output scattering FAM amplitudes',
  'fort.38': 'Reaction and outgoing cross sections for each J^pi',
  'fort.39': 'Fusion, reaction and total cross sections for each Ecm',
  'fort.40': 'All cross sections for each Elab',
  'fort.41': 'Source terms at each iteration',
  'fort.42': 'Continuum bin wavefunctions for each E',
  'fort.43': 'Bin phase shifts as functions of k',
  'fort.44': 'Bin phase shifts as functions of E',
  'fort.45': 'Scattering phase shifts as functions of E / J',
  'fort.46': 'Bound-state wavefunctions and Whittaker ratios (ANC)',
  'fort.47': 'Reduced matrix elements',
  'fort.48': 'Miscellaneous FRESCO log file',
  'fort.55': 'Single-particle wavefunctions',
  'fort.56': 'Fusion and total reaction cross sections per J',
  'fort.57': 'Bound-state / CDCC channel summary',
  'fort.58': 'Bound-state and overlap radial wavefunctions u(r)',
  'fort.59': 'Formatted single-particle wavefunctions',
  'fort.60': 'Local copy of FRESCO input',
  'fort.71': 'Elastic phase excitation functions',
  'fort.75': 'Astrophysical S-factors vs Elab',
  'fort.89': 'Energy-dependent channel log',
  'fort.156': 'Fusion cross sections per J^pi',
  'fort.200': 'Channel angular cross section table',
};

export function describeOutputFile(name: string): string | undefined {
  if (FRESCO_FILE_DESCRIPTIONS[name]) return FRESCO_FILE_DESCRIPTIONS[name];
  const m = /^fort\.(\d+)$/.exec(name);
  if (m) {
    const unit = Number(m[1]);
    if (unit >= 201 && unit <= 299) return `Angular cross section table (channel ${unit - 200})`;
  }
  return undefined;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface BoundWavefunctionPoint {
  r: number;
  uReal: number;
  uImag?: number;
  probDensity: number;
}

export interface BoundWavefunction {
  kn: number;
  energy: number;
  l: number;
  j: number;
  label: string;
  isComplex: boolean;
  points: BoundWavefunctionPoint[];
}

const parseFortFloat = (token: string) => parseFloat(token.replace(/[dD]/g, 'e'));
const cleanZero = (n: number) => (n === 0 ? 0 : n);

/**
 * Parses bound-state / overlap radial wavefunctions from fort.58 (written when IPC is odd).
 * Format per frxx5.f:
 *   # KN1,E,l,j,2j+1,N =  kn  E  l  j  2j+1  N
 *   r  u(r)   [or r  Re(u(r))  Im(u(r))]
 *   &
 */
export function parseFort58(text: string): BoundWavefunction[] {
  if (!text.trim()) return [];
  const blocks: BoundWavefunction[] = [];
  let current: BoundWavefunction | null = null;

  const flush = () => {
    if (current && current.points.length >= 2) {
      blocks.push(current);
    }
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('&')) {
      flush();
      continue;
    }
    if (line.startsWith('#')) {
      flush();
      const eqIdx = line.indexOf('=');
      const nums = (eqIdx >= 0 ? line.slice(eqIdx + 1) : line.slice(1))
        .trim()
        .split(/\s+/)
        .map(parseFortFloat)
        .filter(Number.isFinite);
      const kn = nums[0] ?? blocks.length + 1;
      const energy = nums[1] ?? 0;
      const l = nums[2] ?? 0;
      const j = nums[3] ?? 0.5;
      current = {
        kn,
        energy,
        l,
        j,
        label: `kn=${kn} (l=${l}, j=${j}, E=${energy.toFixed(3)} MeV)`,
        isComplex: false,
        points: [],
      };
      continue;
    }

    const parts = line.split(/\s+/).map(parseFortFloat);
    if (parts.length < 2 || !parts.slice(0, 2).every(Number.isFinite)) continue;
    if (!current) {
      const kn = blocks.length + 1;
      current = { kn, energy: 0, l: 0, j: 0.5, label: `Overlap #${kn}`, isComplex: false, points: [] };
    }
    const r = cleanZero(parts[0]);
    const uReal = cleanZero(parts[1]);
    if (parts.length >= 3 && Number.isFinite(parts[2])) {
      const uImag = cleanZero(parts[2]);
      current.isComplex = true;
      current.points.push({ r, uReal, uImag, probDensity: uReal * uReal + uImag * uImag });
    } else {
      current.points.push({ r, uReal, probDensity: uReal * uReal });
    }
  }
  flush();
  return blocks;
}

export interface PartialJpiPoint {
  j: number;
  plusMb: number | null;
  minusMb: number | null;
  totalMb: number;
}

/**
 * Parses cross sections per J^pi from fort.38 (written when SMATS >= 2).
 * Format per frxx1.f / frxx3.f:
 *   Line 1: ITCM  IF1  IF2
 *   Rows:   J<+|->  L  JIN  SIGJ(0) ... (with optional continuation lines)
 */
export function parseFort38(text: string): PartialJpiPoint[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headerNums = lines[0].trim().split(/\s+/).map(Number);
  if (headerNums.length < 3 || !headerNums.slice(0, 3).every(Number.isInteger)) return [];

  interface JpiRecord {
    j: number;
    parity: '+' | '-';
    values: number[];
  }
  const records: JpiRecord[] = [];
  let current: JpiRecord | null = null;
  const rowPattern = /^\s*([-+]?\d+(?:\.\d*)?|\.\d+)\s*([+-])\s+(\d+)\s+(\d+)\s+(.*)$/;

  for (const line of lines.slice(1)) {
    const m = rowPattern.exec(line);
    if (m) {
      const j = parseFloat(m[1]);
      const parity = m[2] as '+' | '-';
      const vals = m[5].trim().split(/\s+/).map(parseFortFloat).filter(Number.isFinite);
      if (Number.isFinite(j) && vals.length > 0) {
        current = { j, parity, values: vals };
        records.push(current);
      } else {
        current = null;
      }
    } else if (current) {
      const cont = line.trim().split(/\s+/).map(parseFortFloat);
      if (cont.length > 0 && cont.every(Number.isFinite)) {
        current.values.push(...cont);
      }
    }
  }

  if (records.length === 0) return [];
  const byJ = new Map<number, { plus: number | null; minus: number | null }>();
  for (const r of records) {
    const reactionMb = r.values[0];
    if (!Number.isFinite(reactionMb)) continue;
    const entry = byJ.get(r.j) ?? { plus: null, minus: null };
    if (r.parity === '+') entry.plus = (entry.plus ?? 0) + reactionMb;
    else entry.minus = (entry.minus ?? 0) + reactionMb;
    byJ.set(r.j, entry);
  }

  return [...byJ.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([j, v]) => ({
      j,
      plusMb: v.plus,
      minusMb: v.minus,
      totalMb: (v.plus ?? 0) + (v.minus ?? 0),
    }));
}

export interface FusionJPoint {
  j: number;
  fusionMb: number;
  totalMb: number;
  outgoingMb: number;
}

/**
 * Parses fusion and total reaction cross sections per J from fort.56 (written when SMATS >= 1).
 * Format per frxx1.f:
 *   # Fusion cross sections for ELAB=..., ECM=...
 *   J  FUSJ  TOTJ  TOTJ-FUSJ  [CFUSJ...]
 *   &
 */
export function parseFort56(text: string): FusionJPoint[] {
  if (!text.trim()) return [];
  const points: FusionJPoint[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('&')) {
      if (points.length > 0) break;
      continue;
    }
    const nums = line.split(/\s+/).map(parseFortFloat);
    if (nums.length >= 4 && nums.slice(0, 4).every(Number.isFinite)) {
      points.push({
        j: nums[0],
        fusionMb: nums[1],
        totalMb: nums[2],
        outgoingMb: nums[3],
      });
    }
  }
  return points.sort((a, b) => a.j - b.j);
}
