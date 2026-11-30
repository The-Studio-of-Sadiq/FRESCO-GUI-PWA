export interface Nucleus {
  name: string;
  massNumber: number; // A
  chargeNumber: number; // Z
  spin: number; // J
  parity: 1 | -1;
}

export interface Partition {
  id: string;
  name: string;
  projectile: Nucleus;
  target: Nucleus;
  qValue: number; // MeV
  /** FRESCO nex < 0: cross sections for this partition are not printed (imported decks). */
  hideCrossSections?: boolean;
}

export interface State {
  id: string;
  partitionId: string;
  name: string;
  excitationEnergy: number; // MeV
  projectileSpin: number;
  targetSpin: number;
  parity: 1 | -1;
  potentialIndex: number;
  /** Projectile excitation energy (MeV, FRESCO ep); defaults to 0. */
  projectileExcitationEnergy?: number;
  /** Projectile parity (FRESCO bandp); defaults to partition projectile parity. */
  projectileParity?: 1 | -1;
}

export type PotentialShape = 'woods-saxon' | 'woods-saxon-squared' | 'gaussian' | 'yukawa' | 'exponential';

export interface OpticalPotential {
  id: string;
  name: string;
  type: PotentialShape;
  V0: number; // Real volume depth (MeV)
  r0: number; // Real radius parameter (fm)
  a0: number; // Real diffuseness (fm)
  W0: number; // Imaginary volume depth (MeV)
  rw: number; // Imaginary volume radius (fm)
  aw: number; // Imaginary volume diffuseness (fm)
  Wd: number; // Imaginary surface derivative depth (MeV)
  rd: number; // Imaginary surface radius (fm)
  ad: number; // Imaginary surface diffuseness (fm)
  Vso: number; // Real spin-orbit depth (MeV)
  rso: number; // Spin-orbit radius (fm)
  aso: number; // Spin-orbit diffuseness (fm)
  rc: number; // Coulomb radius parameter (fm)
  /**
   * Radius masses from an imported deck (FRESCO at/ap, Card 9 p1/p2): every radius of this
   * potential is r × (at^1/3 + ap^1/3). Unset: at = target mass, ap = 0 (radii in units of At^1/3).
   */
  radiusAt?: number;
  radiusAp?: number;
  /** Coulomb charge-distribution diffuseness (fm, FRESCO ac), from an imported deck. */
  ac?: number;
  /**
   * &pot (and &step) cards from an imported deck that the form cannot express (other types or shapes,
   * itt, &step couplings...). When set, the deck uses these cards exactly as written for this potential.
   */
  rawCards?: string[];
  /** FRESCO kp number from an imported deck (decks may skip numbers); unset: position in the list + 1. */
  kp?: number;
  /** Real surface derivative depth (MeV, FRESCO vd / type=2 p1). */
  Vd?: number;
  /** Real surface radius parameter (fm, FRESCO vdr / type=2 p2). */
  vdr?: number;
  /** Real surface diffuseness (fm, FRESCO vda / type=2 p3). */
  vda?: number;
  /** Imaginary projectile spin-orbit depth (MeV, FRESCO vsoi / type=3 p4). */
  Vsoi?: number;
  /** Imaginary projectile spin-orbit radius (fm, FRESCO rsoi / type=3 p5). */
  rsoi?: number;
  /** Imaginary projectile spin-orbit diffuseness (fm, FRESCO asoi / type=3 p6). */
  asoi?: number;
  /** Real target spin-orbit depth (MeV, FRESCO type=4 p1). */
  VsoTarget?: number;
  /** Real target spin-orbit radius (fm, FRESCO type=4 p2). */
  rsoTarget?: number;
  /** Real target spin-orbit diffuseness (fm, FRESCO type=4 p3). */
  asoTarget?: number;
  /** Imaginary target spin-orbit depth (MeV, FRESCO type=4 p4). */
  VsoiTarget?: number;
  /** Imaginary target spin-orbit radius (fm, FRESCO type=4 p5). */
  rsoiTarget?: number;
  /** Imaginary target spin-orbit diffuseness (fm, FRESCO type=4 p6). */
  asoiTarget?: number;
}

export interface BoundState {
  id: string;
  name: string;
  coreName: string;
  valenceName: string;
  bindingEnergy: number; // MeV
  orbitalL: number; // 0=s, 1=p, 2=d, 3=f...
  totalJ: number;
  nodes: number;
  potentialIndex: number;
  searchV0: boolean;
  /** Which nucleus holds the overlap: target (in=2, default) or projectile (in=1). */
  side?: 'target' | 'projectile';
  /** Intrinsic spin of the bound particle/cluster (FRESCO sn, default 0.5). */
  valenceSpin?: number;
}

export interface ChannelCoupling {
  id: string;
  fromStateId: string;
  toStateId: string;
  couplingType: 'inelastic-multipole' | 'transfer-dwba' | 'reorientation' | 'radiative-capture';
  lambda: number; // Multipolarity L=2, 3...
  beta: number; // Deformation parameter beta_L
  spectroscopicFactor: number; // Spectroscopic factor S
  /** Transfers & capture: the bound state (overlap) carrying the transferred/captured particle. */
  boundStateId?: string;
  /** Transfers: FRESCO kind 5 (zero-range), 6 (LEA), or 7 (finite-range). Defaults to 5. */
  transferKind?: 5 | 6 | 7;
  /** Zero-range coupling constant D0 (MeV fm^3/2, kind=5 p1). Defaults to -122.5. */
  d0?: number;
  /** Finite-range effective radius (fm, kind=5/6 p2). Defaults to 0.746 for kind=5. */
  fnrng?: number;
  /** Finite-range transfer (kind=7): ip1 = 0 (post, default) or 1 (prior). */
  postPrior?: 0 | 1;
  /** Finite-range transfer (kind=7): ip2 = 0 (none), 1 (full real), -1 (full complex). */
  remnant?: 0 | 1 | -1;
  /** Finite-range transfer (kind=7): 0-based potential index for core-core remnant (ip3=idx+1); undefined -> ip3=0 auto. */
  corePotentialIndex?: number;
  /** Sign of spectroscopic amplitude in &cfp (`a = sign * sqrt(S)`). Defaults to 1. */
  amplitudeSign?: 1 | -1;
  /** Second bound state (projectile side, in=1) for kind=7 or kind=6 transfers. */
  projectileBoundStateId?: string;
  /** Spectroscopic factor for the projectile bound state (default 1). */
  projectileSpectroscopicFactor?: number;
  /** Sign of spectroscopic amplitude for the projectile bound state (default 1). */
  projectileAmplitudeSign?: 1 | -1;
  /** Inelastic couplings: which nucleus is deformed (type=11 target [default] or type=10 projectile). */
  excitationSide?: 'target' | 'projectile';
  /** Radiative capture (kind=2): if true, ip1 = -lambda (single multipole); else +lambda. */
  emExactMultipole?: boolean;
  /** Radiative capture (kind=2): ip2 = 0 (E+M), 1 (E only, default), 2 (M only), 4 (E+M+Siegert), 5 (E+Siegert). */
  emMode?: 0 | 1 | 2 | 4 | 5;
  /** Radiative capture (kind=2): ip4 = 0 (direct, default), 1 (semi-direct), 2 (direct+semi-direct). */
  emCaptureType?: 0 | 1 | 2;
  /** Radiative capture (kind=2): projectile g-factor (p1). */
  gFactorProj?: number;
  /** Radiative capture (kind=2): target g-factor (p2). */
  gFactorTarg?: number;
}

export interface FRESCODeckConfig {
  title: string;
  eLab: number; // Beam energy in Lab frame (MeV)
  rmatch: number; // Matching radius (fm)
  rmax: number; // Maximum radius (fm)
  dr: number; // Step size (fm)
  lmax: number; // Max partial wave L
  angleStart: number;
  angleEnd: number;
  angleStep: number;
  partitions: Partition[];
  states: State[];
  potentials: OpticalPotential[];
  boundStates: BoundState[];
  couplings: ChannelCoupling[];
  /** Number of iterations (FRESCO iter); undefined -> auto (1 for transfers/capture, 0 otherwise). */
  iter?: number;
  /** Number of blocked channels (FRESCO iblock); undefined -> auto. */
  iblock?: number;
  /** Pade acceleration (0 = none, 1 = epsilon, 2 = N/D). */
  pade?: 0 | 1 | 2;
  /** Non-local kernel radial step (fm, FRESCO rintp). */
  rintp?: number;
  /** Non-local kernel non-locality step (fm, FRESCO hnl). */
  hnl?: number;
  /** Non-local kernel range (fm, FRESCO rnl). */
  rnl?: number;
  /** Non-local kernel centre (fm, FRESCO centre). */
  centre?: number;
  /** Long-range Coulomb asymptotic radius (fm, or < 0 for -theta_min deg); sets negative rmatch. */
  rasym?: number;
  /** J-total step boundaries (up to 6 values, FRESCO jbord). */
  jbord?: number[];
  /** J-total step sizes (up to 6 values, FRESCO jump). */
  jump?: number[];
  /**
   * Imported decks whose &overlap / &coupling / &cfp section the form cannot express exactly: that
   * section (everything after the &pot list) is used as written. Bound states and couplings are shown
   * read-only until the user converts them to form-managed ones.
   */
  rawTail?: string;
  /** Imported decks whose &PARTITION/&STATES list the form cannot express exactly: used as written. */
  rawPartitions?: string;
  /** Imported decks: use hcm (dr) exactly as written, without the automatic hcm*k < 0.2 reduction. */
  hcmAsWritten?: boolean;
  /** Maximum total J from an imported deck (FRESCO jtmax); unset: lmax + largest channel spin. */
  jtmax?: number;
  /** &FRESCO settings from an imported deck that the form does not model, kept as written. */
  frescoExtra?: string;
  /** Minimum total angular momentum J (FRESCO jtmin). */
  jtmin?: number;
  /** Absorption cutoff threshold (mb, FRESCO absend). */
  absend?: number;
}

export interface AngularDataPoint {
  angleCm: number;
  angleLab: number;
  sigmaMb: number;
  sigmaRutherford: number;
  ratioRutherford: number;
  ay: number; // Vector analyzing power A_y
}

export interface RadialPotentialPoint {
  r: number;
  vReal: number;
  wVol: number;
  wSurf: number;
  vCoulomb: number;
  vSpinOrbit: number;
  vTotalReal: number;
  vTotalImag: number;
}

export interface WavefunctionPoint {
  r: number;
  uReal: number;
  uImag: number;
  probDensity: number;
}

export interface RadialWavefunction {
  l: number;
  /** Total angular momentum of the channel, j = l + s (FRESCO runs). */
  j?: number;
  stateName: string;
  points: WavefunctionPoint[];
}

export interface SMatrixElement {
  l: number;
  /** j = l + s for particles with spin (FRESCO runs). */
  j?: number;
  eta: number; // Transmission coefficient |S_L|
  phaseShiftDeg: number; // Phase shift delta_L in degrees
  reS: number;
  imS: number;
  partialCrossSectionMb: number;
}

export interface SimulationSummary {
  totalReactionCrossSection: number; // mb
  totalElasticCrossSection: number; // mb
  rutherfordRadius: number; // fm
  grazingL: number;
  quarterPointAngle: number; // deg
  executionTimeMs: number;
  engineUsed?: 'Native Fortran (gfortran)' | 'Fortran FRESCO (WebAssembly)' | 'TypeScript High-Speed Physics Engine';
  exitCode?: number | null;
}

/** Angular distribution of one outgoing channel (elastic, inelastic or transfer). */
export interface AngularChannel {
  label: string;
  points: AngularDataPoint[];
  /** Cross section integrated over the computed angular range, as printed by FRESCO. */
  integratedMb?: number;
}

export interface SimulationOutput {
  angularDistribution: AngularDataPoint[];
  /** Every outgoing channel, elastic first (FRESCO runs only). */
  channels?: AngularChannel[];
  potentials: RadialPotentialPoint[];
  wavefunctions: RadialWavefunction[];
  sMatrix: SMatrixElement[];
  summary: SimulationSummary;
  logs: string[];
  frescoOut: string;
  fort16: string;
}

export interface PresetReaction {
  id: string;
  title: string;
  category: 'Elastic Scattering' | 'Inelastic Excitation' | 'Transfer Reaction' | 'Heavy Ion' | 'Breakup';
  description: string;
  config: FRESCODeckConfig;
}

export interface ExperimentalDataSet {
  id: string;
  name: string;
  reference: string;
  points: { angleCm: number; sigmaMb: number; errorMb?: number }[];
}

export interface SavedRun {
  id: string;
  timestamp: string;
  title: string;
  deckConfig: FRESCODeckConfig;
  output: SimulationOutput;
  formattedInputText: string;
}
