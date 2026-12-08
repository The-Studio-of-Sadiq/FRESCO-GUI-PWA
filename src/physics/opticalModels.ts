import { OpticalPotential } from '../types/fresco';

export interface OpticalParametrization {
  id: string;
  name: string;
  particles: string;
  energyRange: string;
  description: string;
  calculate: (A: number, Z: number, Ap: number, Zp: number, Elab: number) => OpticalPotential;
}

export const OPTICAL_MODEL_LIBRARY: OpticalParametrization[] = [
  {
    id: 'kd2003',
    name: 'Koning-Delaroche (KD 2003)',
    particles: 'Nucleons (p, n)',
    energyRange: '0.001 - 200 MeV',
    description:
      'Global nucleon potential of A.J. Koning and J.P. Delaroche, Nucl. Phys. A 713 (2003) 231, with the parameters of ' +
      "Koning's TALYS (structure/optical/global/kd03): energy-dependent depths around the Fermi energy Ef, the proton Coulomb " +
      'correction, imaginary spin-orbit term and Coulomb radius rC = 1.198 + 0.697 A^-2/3 + 12.994 A^-5/3. ' +
      'For spherical targets, A = 24 - 209. Radii are in units of A_target^1/3.',
    calculate: (A: number, Z: number, Ap: number, Zp: number, Elab: number) => {
      const isProton = Zp === 1 && Ap === 1;
      const eta = isProton ? 1 : -1; // sign of the asymmetry terms
      const alpha = (A - 2 * Z) / A; // (N - Z) / A
      const A13 = Math.pow(A, 1 / 3);

      const v1 = 59.3 + eta * 21.0 * alpha - 0.024 * A;
      const v2 = isProton ? 0.007067 + 4.23e-6 * A : 0.007228 - 1.48e-6 * A;
      const v3 = isProton ? 1.729e-5 + 1.136e-8 * A : 1.994e-5 - 2.0e-8 * A;
      const v4 = 7.0e-9;
      const w1 = isProton ? 14.667 + 0.009629 * A : 12.195 + 0.0167 * A;
      const w2 = 73.55 + 0.0795 * A;
      const d1 = 16.0 + eta * 16.0 * alpha;
      const d2 = 0.018 + 0.003802 / (1 + Math.exp((A - 156.0) / 8.0));
      const d3 = 11.5;
      const vso1 = 5.922 + 0.003 * A;
      const vso2 = 0.004;
      const wso1 = -3.1;
      const wso2 = 160.0;
      const Ef = isProton ? -8.4075 + 0.01378 * A : -11.2814 + 0.02646 * A;
      const rc = isProton ? 1.198 + 0.697 * Math.pow(A, -2 / 3) + 12.994 * Math.pow(A, -5 / 3) : 0;
      const f = Elab - Ef;

      // Real volume, with the Coulomb correction for protons
      const Vc = isProton ? (1.73 / rc) * (Z / A13) : 0;
      const dVc = Vc * v1 * (v2 - 2 * v3 * f + 3 * v4 * f * f);
      const V0 = v1 * (1 - v2 * f + v3 * f * f - v4 * f * f * f) + dVc;
      const r0 = 1.3039 - 0.4054 / A13;
      const a0 = 0.6778 - 1.487e-4 * A;
      // Imaginary volume and surface (surface depth is the peak value, as FRESCO's wd)
      const W0 = (w1 * f * f) / (f * f + w2 * w2);
      const Wd = (d1 * f * f * Math.exp(-d2 * f)) / (f * f + d3 * d3);
      const rd = 1.3424 - 0.01585 * A13;
      const ad = isProton ? 0.5187 + 5.205e-4 * A : 0.5446 - 1.656e-4 * A;
      // Spin-orbit (real and imaginary)
      const Vso = vso1 * Math.exp(-vso2 * f);
      const Wso = (wso1 * f * f) / (f * f + wso2 * wso2);
      const rso = 1.1854 - 0.647 / A13;
      const aso = 0.59;

      return {
        id: `kd2003_${Date.now()}`,
        name: 'Koning-Delaroche 2003',
        type: 'woods-saxon',
        V0,
        r0,
        a0,
        W0,
        rw: r0,
        aw: a0,
        Wd,
        rd,
        ad,
        Vso,
        rso,
        aso,
        Vsoi: Wso,
        rsoi: rso,
        asoi: aso,
        rc,
      };
    },
  },
  {
    id: 'ch89',
    name: 'Chapel Hill 89 (CH89)',
    particles: 'Nucleons (p, n)',
    energyRange: 'p 16 - 65 MeV, n 10 - 26 MeV',
    description:
      'Global nucleon potential of R.L. Varner et al., Phys. Rep. 201 (1991) 57: V = 52.9 +/- 13.1(N-Z)/A - 0.299(E - Ec), ' +
      'R0 = 1.25 A^1/3 - 0.225, a0 = 0.69; Wv = 7.8/(1 + exp((35 - (E - Ec))/16)), Ws = (10 +/- 18(N-Z)/A)/(1 + exp(((E - Ec) - 36)/37)), ' +
      'Rw = 1.33 A^1/3 - 0.42, aw = 0.69; Vso = 5.9, Rso = 1.34 A^1/3 - 1.2, aso = 0.63; Rc = 1.238 A^1/3 + 0.116, Ec = 1.73 Z/Rc ' +
      '(+ for protons, - for neutrons). Fitted for A = 40 - 209. The radii are entered as R/A^1/3 for the chosen target.',
    calculate: (A: number, Z: number, Ap: number, Zp: number, Elab: number) => {
      const isProton = Zp === 1 && Ap === 1;
      const eps = ((isProton ? 1 : -1) * (A - 2 * Z)) / A;
      const A13 = Math.pow(A, 1 / 3);

      const Rc = 1.238 * A13 + 0.116;
      const Ec = isProton ? (1.73 * Z) / Rc : 0;
      const dE = Elab - Ec;

      const V0 = 52.9 + 13.1 * eps - 0.299 * dE;
      const W0 = 7.8 / (1 + Math.exp((35.0 - dE) / 16.0));
      const Wd = (10.0 + 18.0 * eps) / (1 + Math.exp((dE - 36.0) / 37.0));
      // CH89 radii have constant offsets; FRESCO wants multiples of A^1/3
      const r0 = (1.25 * A13 - 0.225) / A13;
      const rw = (1.33 * A13 - 0.42) / A13;
      const rso = (1.34 * A13 - 1.2) / A13;

      return {
        id: `ch89_${Date.now()}`,
        name: 'Chapel Hill 89',
        type: 'woods-saxon',
        V0,
        r0,
        a0: 0.69,
        W0,
        rw,
        aw: 0.69,
        Wd,
        rd: rw,
        ad: 0.69,
        Vso: 5.9,
        rso,
        aso: 0.63,
        rc: isProton ? Rc / A13 : 0,
      };
    },
  },
  {
    id: 'perey_deuteron',
    name: 'Perey-Perey Deuteron',
    particles: 'Deuterons (d)',
    energyRange: '11 - 27 MeV (fitted range)',
    description:
      'Global deuteron potential of C.M. Perey and F.G. Perey, Phys. Rev. 132 (1963) 755, as tabulated in ADNDT 17 (1976) 1: ' +
      'V = 81 - 0.22E + 2Z/A^1/3, rV = 1.15, aV = 0.81; surface WD = 14.4 + 0.24E, rD = 1.34, aD = 0.68; rC = 1.15; no spin-orbit. ' +
      'Radii are in units of A_target^1/3. Fitted for Z >= 12; use with care below 12 MeV.',
    calculate: (A: number, Z: number, _Ap: number, _Zp: number, Elab: number) => {
      const V0 = 81.0 - 0.22 * Elab + (2.0 * Z) / Math.pow(A, 1 / 3);
      const r0 = 1.15;
      const a0 = 0.81;
      // Derivative Woods-Saxon surface term; FRESCO's wd is the peak value, as in Perey-Perey.
      const Wd = 14.4 + 0.24 * Elab;
      const rd = 1.34;
      const ad = 0.68;

      return {
        id: `perey_d_${Date.now()}`,
        name: 'Perey-Perey Deuteron',
        type: 'woods-saxon',
        V0,
        r0,
        a0,
        W0: 0,
        rw: r0,
        aw: a0,
        Wd,
        rd,
        ad,
        Vso: 0,
        rso: r0,
        aso: a0,
        rc: 1.15,
      };
    },
  },
  {
    id: 'heavy_ion_cw',
    name: 'Christensen-Winther Heavy Ion',
    particles: 'Heavy Ions (A > 4)',
    energyRange: 'Near and above the Coulomb barrier (surface region)',
    description:
      'Real ion-ion potential of P.R. Christensen and A. Winther, Phys. Lett. B 65 (1976) 19: ' +
      'V(r) = -50 R1R2/(R1+R2) exp(-(r - R1 - R2)/0.63) MeV, Ri = 1.233 Ai^1/3 - 0.978 Ai^-1/3 fm. ' +
      'Written as a Woods-Saxon with V0 = 50 R1R2/(R1+R2), R = R1 + R2, a = 0.63 fm, which has the same exponential tail ' +
      'but differs inside R. CW is purely real: the imaginary part here (same shape, W = 0.78 V, the São Paulo-potential ' +
      'convention) and the Coulomb radius rC = 1.2 fm (in units of Ap^1/3 + At^1/3) are added choices, not part of CW.',
    calculate: (A: number, _Z: number, Ap: number, _Zp: number, _Elab: number) => {
      const radius = (a: number) => 1.233 * Math.pow(a, 1 / 3) - 0.978 * Math.pow(a, -1 / 3);
      const R1 = radius(Ap);
      const R2 = radius(A);
      const R = R1 + R2;
      const V0 = (50.0 * R1 * R2) / R;
      // FRESCO radii are r x (at^1/3 + ap^1/3); express R = R1 + R2 in those units.
      const r0 = R / (Math.pow(Ap, 1 / 3) + Math.pow(A, 1 / 3));
      const a0 = 0.63;

      return {
        id: `cw_heavy_${Date.now()}`,
        name: 'Christensen-Winther Heavy Ion',
        type: 'woods-saxon',
        V0,
        r0,
        a0,
        W0: 0.78 * V0,
        rw: r0,
        aw: a0,
        Wd: 0,
        rd: r0,
        ad: a0,
        Vso: 0,
        rso: r0,
        aso: a0,
        rc: 1.2,
        radiusAt: A,
        radiusAp: Ap,
      };
    },
  },
];
