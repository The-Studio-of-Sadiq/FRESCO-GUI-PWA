import { FRESCODeckConfig, OpticalPotential } from '../types/fresco';
import { deckFrescoNumber, patchDeckCfp, patchDeckFresco, patchDeckPotential, potentialCards } from './frescoParser';
import { POTENTIAL_FIT_TERMS } from './sfresco';

// Form edits on a deck the user wrote (or imported) are written into that deck in place, so
// everything else in it stays exactly as written. Only value changes can be patched this way;
// a change to the structure (channels, potentials added or removed, shapes...) returns null and
// the caller has to rebuild the deck from the form.

const SCALAR_KEYS = ['title', 'eLab', 'angleStart', 'angleEnd', 'angleStep', 'dr', 'rmatch', 'lmax', 'rmax', 'jtmax'] as const;
const POTENTIAL_KEYS: (keyof OpticalPotential)[] = [...POTENTIAL_FIT_TERMS.map((t) => t.key), 'rc'];

/** The config with every patchable value blanked: equal skeletons mean only values changed. */
function skeleton(config: FRESCODeckConfig): string {
  const c: Record<string, unknown> = { ...config };
  for (const k of SCALAR_KEYS) delete c[k];
  c.potentials = config.potentials.map((p) => {
    const q: Record<string, unknown> = { ...p };
    for (const k of POTENTIAL_KEYS) delete q[k];
    return q;
  });
  c.couplings = config.couplings.map((x) => ({ ...x, spectroscopicFactor: 0 }));
  return JSON.stringify(c);
}

const kpOf = (config: FRESCODeckConfig, index: number) => config.potentials[index]?.kp ?? index + 1;

/** `deck` with the value edits from `before` to `after` applied, or null if they cannot be applied in place. */
export function patchDeckForEdit(deck: string, before: FRESCODeckConfig, after: FRESCODeckConfig): string | null {
  if (skeleton(before) !== skeleton(after)) return null;
  let d = deck;

  if (after.title !== before.title) {
    const nl = d.indexOf('\n');
    d = `${(after.title || 'FRESCO Calculation').slice(0, 80)}${nl < 0 ? '' : d.slice(nl)}`;
  }
  const fresco: [keyof FRESCODeckConfig, string[]][] = [
    ['eLab', ['elab(1)', 'elab']],
    ['angleStart', ['thmin']],
    ['angleEnd', ['thmax']],
    ['angleStep', ['thinc']],
    ['dr', ['hcm']],
  ];
  for (const [key, names] of fresco) {
    if (after[key] !== before[key]) d = patchDeckFresco(d, names, after[key] as number);
  }
  if (after.rmatch !== before.rmatch) {
    // A negative rmatch selects coupled Coulomb functions: keep the sign as written
    const sign = deckFrescoNumber(d, ['rmatch'], 1) < 0 ? -1 : 1;
    d = patchDeckFresco(d, ['rmatch'], sign * Math.abs(after.rmatch));
  }
  if (after.lmax !== before.lmax) {
    const jtmax = deckFrescoNumber(d, ['jtmax'], before.jtmax ?? before.lmax);
    d = patchDeckFresco(d, ['jtmax'], Math.max(0, jtmax + after.lmax - before.lmax));
  } else if (after.jtmax !== undefined && after.jtmax !== before.jtmax) {
    d = patchDeckFresco(d, ['jtmax'], after.jtmax);
  }

  for (let i = 0; i < after.potentials.length; i++) {
    const a = after.potentials[i];
    const b = before.potentials[i];
    const kp = kpOf(after, i);
    for (const key of POTENTIAL_KEYS) {
      if (a[key] === b[key]) continue;
      const value = a[key] as number;
      if (key === 'rc') {
        if (!potentialCards(d, kp).includes('coulomb')) return null;
        d = patchDeckPotential(d, kp, 'coulomb', 3, value > 0 ? value : 0.0001);
        continue;
      }
      const term = POTENTIAL_FIT_TERMS.find((t) => t.key === key)!;
      // The deck has no such term (e.g. W_D was 0 and omitted): it needs a new card
      if (!potentialCards(d, kp).includes(term.card)) return null;
      d = patchDeckPotential(d, kp, term.card, term.col, value);
    }
  }

  // Spectroscopic factors: &cfp cards in the order the couplings were read from the deck
  const transfers = after.couplings.filter((c) => c.couplingType === 'transfer-dwba');
  const changed = transfers.filter((c) => c.spectroscopicFactor !== before.couplings.find((x) => x.id === c.id)?.spectroscopicFactor);
  if (changed.length > 0) {
    const cfpCount = (d.match(/&cfp\b[^/]*\w[^/]*\//gi) ?? []).length;
    if (after.rawTail !== undefined || transfers.some((c) => c.projectileBoundStateId) || cfpCount !== transfers.length) return null;
    for (const c of changed) {
      const amplitude = (c.amplitudeSign ?? 1) * Math.sqrt(Math.max(0, c.spectroscopicFactor));
      d = patchDeckCfp(d, transfers.indexOf(c) + 1, amplitude);
    }
  }
  return d;
}
