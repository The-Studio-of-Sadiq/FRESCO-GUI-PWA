import React, { useEffect, useId, useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { FRESCODeckConfig, Nucleus, OpticalPotential, Partition, PotentialShape } from '../types/fresco';
import { PRESET_REACTIONS } from '../physics/presets';
import { OPTICAL_MODEL_LIBRARY } from '../physics/opticalModels';
import { Button, Card, NumField, SelectField, TextField } from './ui';
import { ChannelsEditor } from './ChannelsEditor';

interface SetupPanelProps {
  config: FRESCODeckConfig;
  onChange: (config: FRESCODeckConfig) => void;
  presetId: string | null;
  onLoadPreset: (id: string) => void;
  onRun: () => void;
  isRunning: boolean;
  onOpenDeck: () => void;
}

const SHAPE_LABELS: Record<PotentialShape, string> = {
  'woods-saxon': 'Woods-Saxon',
  'woods-saxon-squared': 'Woods-Saxon²',
  gaussian: 'Gaussian',
  yukawa: 'Yukawa',
  exponential: 'Exponential',
};

const POTENTIAL_TERMS: { label: string; keys: [keyof OpticalPotential, keyof OpticalPotential, keyof OpticalPotential] }[] = [
  { label: 'Real volume', keys: ['V0', 'r0', 'a0'] },
  { label: 'Imaginary volume', keys: ['W0', 'rw', 'aw'] },
  { label: 'Imaginary surface', keys: ['Wd', 'rd', 'ad'] },
  { label: 'Spin-orbit (projectile)', keys: ['Vso', 'rso', 'aso'] },
];

const OptNumField: React.FC<{
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  unit?: string;
  step?: number;
  min?: number;
  hint?: string;
}> = ({ label, value, onChange, placeholder = 'Auto', unit, step = 0.1, min, hint }) => {
  const id = useId();
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    const next = value === undefined ? '' : String(value);
    if ((text.trim() === '' ? undefined : parseFloat(text)) !== value) setText(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <label htmlFor={id} className="block min-w-0" title={hint}>
      <span className="block text-xs text-slate-400 mb-1 truncate">
        {label}
        {unit && <span className="text-slate-500"> ({unit})</span>}
      </span>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.trim() === '') {
            onChange(undefined);
            return;
          }
          const n = Number(e.target.value);
          if (!isNaN(n) && (min === undefined || n >= min)) onChange(n);
        }}
        onBlur={() => setText(value === undefined ? '' : String(value))}
        className="w-full min-w-0 bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-sm text-slate-100 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500/60 focus:border-cyan-500 placeholder:text-slate-600"
      />
    </label>
  );
};

export const SetupPanel: React.FC<SetupPanelProps> = ({ config, onChange, presetId, onLoadPreset, onRun, isRunning, onOpenDeck }) => {
  const [potIndex, setPotIndex] = useState(0);
  const entrance = config.partitions[0];
  const pot = config.potentials[Math.min(potIndex, config.potentials.length - 1)];
  const preset = PRESET_REACTIONS.find((p) => p.id === presetId);
  const selectedPot = config.potentials.indexOf(pot);
  const potentialUsers = (idx: number) => [
    ...config.states.filter((s) => s.potentialIndex === idx).map((s) => s.name),
    ...config.boundStates.filter((b) => b.potentialIndex === idx).map((b) => b.name),
    ...config.couplings.filter((c) => c.corePotentialIndex === idx).map(() => 'Core–core transfer'),
  ];

  const set =<K extends keyof FRESCODeckConfig>(key: K, value: FRESCODeckConfig[K]) => onChange({ ...config, [key]: value });

  // Edits to the entrance partition; spins are mirrored into its first state.
  const updateNucleus = (which: 'projectile' | 'target', patch: Partial<Nucleus>) => {
    if (!entrance) return;
    const updated: Partition = { ...entrance, [which]: { ...entrance[which], ...patch } };
    const firstState = config.states.findIndex((s) => s.partitionId === entrance.id);
    const states =
      patch.spin === undefined || firstState < 0
        ? config.states
        : config.states.map((s, i) =>
            i === firstState ? { ...s, [which === 'projectile' ? 'projectileSpin' : 'targetSpin']: patch.spin! } : s,
          );
    onChange({ ...config, partitions: config.partitions.map((p, i) => (i === 0 ? updated : p)), states });
  };

  const updatePotential = (patch: Partial<OpticalPotential>) => {
    const idx = config.potentials.indexOf(pot);
    set('potentials', config.potentials.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const addPotential = () => {
    const copy: OpticalPotential = { ...pot, id: `pot_${Date.now()}`, name: `Potential ${config.potentials.length + 1}` };
    set('potentials', [...config.potentials, copy]);
    setPotIndex(config.potentials.length);
  };

  // Only unused potentials can be deleted; later indices shift down by one.
  const deletePotential = () => {
    const idx = selectedPot;
    const shift = (i: number) => (i > idx ? i - 1 : i);
    onChange({
      ...config,
      potentials: config.potentials.filter((_, i) => i !== idx),
      states: config.states.map((s) => ({ ...s, potentialIndex: shift(s.potentialIndex) })),
      boundStates: config.boundStates.map((b) => ({ ...b, potentialIndex: shift(b.potentialIndex) })),
      couplings: config.couplings.map((c) =>
        c.corePotentialIndex === undefined
          ? c
          : { ...c, corePotentialIndex: c.corePotentialIndex === idx ? undefined : shift(c.corePotentialIndex) },
      ),
    });
    setPotIndex(Math.max(0, idx - 1));
  };

  const jumpCount = Math.min(6, Math.max(config.jump?.length ?? 0, config.jbord?.length ?? 0));
  const setJumpEntry = (index: number, field: 'jbord' | 'jump', value: number) => {
    const len = Math.max(jumpCount, index + 1);
    const jbord = Array.from({ length: len }, (_, i) => config.jbord?.[i] ?? 0);
    const jump = Array.from({ length: len }, (_, i) => config.jump?.[i] ?? 2);
    if (field === 'jbord') jbord[index] = value;
    else jump[index] = Math.max(1, Math.round(value));
    onChange({ ...config, jbord, jump });
  };
  const addJumpEntry = () => {
    if (jumpCount >= 6) return;
    const prevBorder = config.jbord?.[jumpCount - 1] ?? 0;
    onChange({
      ...config,
      jbord: [...(config.jbord ?? []).slice(0, jumpCount), jumpCount === 0 ? 0 : prevBorder + 10],
      jump: [...(config.jump ?? []).slice(0, jumpCount), 2],
    });
  };
  const removeJumpEntry = (index: number) => {
    const jbord = (config.jbord ?? []).filter((_, i) => i !== index);
    const jump = (config.jump ?? []).filter((_, i) => i !== index);
    onChange({ ...config, jbord: jump.length ? jbord : undefined, jump: jump.length ? jump : undefined });
  };

  const potentialOptions = config.potentials.map((p, i) => (
    <option key={p.id} value={i}>
      {i + 1}. {p.name}
    </option>
  ));

  const applyGlobalModel = (modelId: string) => {
    const model = OPTICAL_MODEL_LIBRARY.find((m) => m.id === modelId);
    if (!model || !entrance) return;
    const { target: t, projectile: p } = entrance;
    const calculated = model.calculate(t.massNumber, t.chargeNumber, p.massNumber, p.chargeNumber, config.eLab);
    // Replace the whole potential: extra terms, radius masses or raw cards from an imported deck must not survive.
    const idx = config.potentials.indexOf(pot);
    const replaced: OpticalPotential = { ...calculated, id: pot.id, name: `${model.name} (${p.name} + ${t.name})` };
    if (pot.kp !== undefined) replaced.kp = pot.kp;
    set('potentials', config.potentials.map((q, i) => (i === idx ? replaced : q)));
  };

  return (
    <div className="space-y-4">
      <Card title="Reaction">
        <div className="space-y-3">
          <SelectField label="Start from an example" value={presetId ?? ''} onChange={onLoadPreset}>
            <option value="" disabled>
              Custom setup
            </option>
            {PRESET_REACTIONS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </SelectField>
          {preset && <p className="text-xs text-slate-400 leading-relaxed">{preset.description}</p>}

          <TextField label="Title" value={config.title} onChange={(v) => set('title', v)} />

          {entrance && (
            <div className="space-y-2">
              {(['projectile', 'target'] as const).map((which) => {
                const n = entrance[which];
                return (
                  <fieldset key={which} className="grid grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] gap-2 min-w-0">
                    <legend className="sr-only">{which}</legend>
                    <TextField
                      label={which === 'projectile' ? 'Projectile' : 'Target'}
                      value={n.name}
                      onChange={(name) => updateNucleus(which, { name })}
                    />
                    <NumField label="A" step={1} min={1} value={n.massNumber} onChange={(massNumber) => updateNucleus(which, { massNumber })} hint="Mass number" />
                    <NumField label="Z" step={1} min={0} value={n.chargeNumber} onChange={(chargeNumber) => updateNucleus(which, { chargeNumber })} hint="Charge" />
                    <NumField label="Spin" step={0.5} min={0} value={n.spin} onChange={(spin) => updateNucleus(which, { spin })} hint="Ground-state spin" />
                  </fieldset>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="col-span-2 sm:col-span-1">
              <NumField label="E lab" unit="MeV" step={0.1} min={0} value={config.eLab} onChange={(v) => set('eLab', v)} hint="Beam energy in the laboratory frame" />
            </div>
            <NumField label="θ from" unit="deg" step={1} min={0} value={config.angleStart} onChange={(v) => set('angleStart', v)} />
            <NumField label="θ to" unit="deg" step={1} min={0} value={config.angleEnd} onChange={(v) => set('angleEnd', v)} />
            <NumField label="θ step" unit="deg" step={0.5} min={0} value={config.angleStep} onChange={(v) => set('angleStep', v)} />
          </div>
        </div>
      </Card>

      {pot && (
        <Card
          title="Optical potential"
          actions={
            <span className="text-xs text-slate-500">
              {SHAPE_LABELS[pot.type] ?? 'Woods-Saxon'},{' '}
              {pot.radiusAt !== undefined ? (
                <>
                  R = r₀·({pot.radiusAt}<sup>1/3</sup> + {pot.radiusAp ?? 0}<sup>1/3</sup>)
                </>
              ) : (
                <>
                  R = r₀·A<sub>t</sub><sup>1/3</sup>
                </>
              )}
            </span>
          }
        >
          <div className="space-y-3">
            <div className="flex items-end gap-2">
              <div className="flex-1 min-w-0">
                <SelectField label="Potential" value={String(selectedPot)} onChange={(v) => setPotIndex(Number(v))}>
                  {potentialOptions}
                </SelectField>
              </div>
              <Button onClick={addPotential} title="Add a potential, starting from a copy of this one" aria-label="Add potential" className="px-2.5 h-[34px]">
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">Add</span>
              </Button>
              <Button
                onClick={deletePotential}
                disabled={config.potentials.length <= 1 || potentialUsers(selectedPot).length > 0}
                title={
                  potentialUsers(selectedPot).length > 0
                    ? `Used by ${potentialUsers(selectedPot).join(', ')}: assign another potential to them first`
                    : 'Delete this potential'
                }
                aria-label="Delete potential"
                className="px-2.5 h-[34px]"
              >
                <Trash2 className="w-4 h-4" />
              </Button>
            </div>
            <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-2">
              <TextField label="Name" value={pot.name} onChange={(name) => updatePotential({ name })} />
              <SelectField label="Radial shape" value={pot.type} onChange={(v) => updatePotential({ type: v as PotentialShape })}>
                {(Object.keys(SHAPE_LABELS) as PotentialShape[]).map((s) => (
                  <option key={s} value={s}>
                    {SHAPE_LABELS[s]}
                  </option>
                ))}
              </SelectField>
            </div>
            {potentialUsers(selectedPot).length === 0 && (
              <p className="text-xs text-amber-300">Not used yet: assign it to a state under Channels & couplings.</p>
            )}
            {pot.rawCards && (
              <div className="rounded-lg border border-cyan-900 bg-cyan-950/40 px-3 py-2 text-xs text-cyan-200 space-y-1.5">
                <p>
                  Kept exactly as written in the imported deck ({pot.rawCards.length} card{pot.rawCards.length === 1 ? '' : 's'}): it uses
                  FRESCO terms or shapes this form cannot edit. The values below are a read-only summary; change it in the Input deck tab.
                </p>
                <pre className="text-[11px] text-cyan-100/80 whitespace-pre-wrap break-all">{pot.rawCards.join(String.fromCharCode(10))}</pre>
                <button type="button" className="underline cursor-pointer" onClick={() => updatePotential({ rawCards: undefined })}>
                  Edit it in the form instead (replaces these cards with the form's Woods-Saxon terms)
                </button>
              </div>
            )}
            <fieldset disabled={!!pot.rawCards} className="space-y-3 min-w-0 border-0 p-0 m-0 disabled:opacity-60">
            <SelectField label="Fill from a global model" value="" onChange={applyGlobalModel}>
              <option value="" disabled>
                {pot.name}
              </option>
              {OPTICAL_MODEL_LIBRARY.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectField>

            <div className="space-y-2.5">
              {POTENTIAL_TERMS.map(({ label, keys: [depth, radius, diffuseness] }) => (
                <div key={label}>
                  <div className="text-xs font-medium text-slate-300 mb-1">{label}</div>
                  <div className="grid grid-cols-3 gap-2">
                    <NumField label="Depth" unit="MeV" step={0.1} value={pot[depth] as number} onChange={(v) => updatePotential({ [depth]: v })} />
                    <NumField label="r₀" unit="fm" step={0.01} min={0} value={pot[radius] as number} onChange={(v) => updatePotential({ [radius]: v })} />
                    <NumField label="a" unit="fm" step={0.01} min={0} value={pot[diffuseness] as number} onChange={(v) => updatePotential({ [diffuseness]: v })} />
                  </div>
                </div>
              ))}
              <div className="grid grid-cols-3 gap-2">
                <NumField label="Coulomb r₀" unit="fm" step={0.01} min={0} value={pot.rc} onChange={(rc) => updatePotential({ rc })} />
              </div>

              <details className="border-t border-slate-800 pt-2">
                <summary className="text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer select-none">
                  Additional terms (real surface, imag &amp; target spin-orbit)
                </summary>
                <div className="mt-2.5 space-y-2.5">
                  <div>
                    <div className="text-xs font-medium text-slate-300 mb-1">Real surface (type=2 real)</div>
                    <div className="grid grid-cols-3 gap-2">
                      <NumField
                        label="Depth Vd"
                        unit="MeV"
                        step={0.1}
                        value={pot.Vd ?? 0}
                        onChange={(Vd) =>
                          updatePotential({
                            Vd,
                            vdr: pot.vdr ?? pot.rd,
                            vda: pot.vda ?? pot.ad,
                          })
                        }
                      />
                      <NumField label="r₀" unit="fm" step={0.01} min={0} value={pot.vdr ?? pot.rd} onChange={(vdr) => updatePotential({ vdr })} />
                      <NumField label="a" unit="fm" step={0.01} min={0} value={pot.vda ?? pot.ad} onChange={(vda) => updatePotential({ vda })} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-300 mb-1">Imaginary spin-orbit (projectile)</div>
                    <div className="grid grid-cols-3 gap-2">
                      <NumField
                        label="Depth Vsoi"
                        unit="MeV"
                        step={0.1}
                        value={pot.Vsoi ?? 0}
                        onChange={(Vsoi) =>
                          updatePotential({
                            Vsoi,
                            rsoi: pot.rsoi ?? pot.rso,
                            asoi: pot.asoi ?? pot.aso,
                          })
                        }
                      />
                      <NumField label="r₀" unit="fm" step={0.01} min={0} value={pot.rsoi ?? pot.rso} onChange={(rsoi) => updatePotential({ rsoi })} />
                      <NumField label="a" unit="fm" step={0.01} min={0} value={pot.asoi ?? pot.aso} onChange={(asoi) => updatePotential({ asoi })} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-300 mb-1">Target spin-orbit real (type=4)</div>
                    <div className="grid grid-cols-3 gap-2">
                      <NumField
                        label="Depth Vso"
                        unit="MeV"
                        step={0.1}
                        value={pot.VsoTarget ?? 0}
                        onChange={(VsoTarget) =>
                          updatePotential({
                            VsoTarget,
                            rsoTarget: pot.rsoTarget ?? pot.rso,
                            asoTarget: pot.asoTarget ?? pot.aso,
                          })
                        }
                      />
                      <NumField label="r₀" unit="fm" step={0.01} min={0} value={pot.rsoTarget ?? pot.rso} onChange={(rsoTarget) => updatePotential({ rsoTarget })} />
                      <NumField label="a" unit="fm" step={0.01} min={0} value={pot.asoTarget ?? pot.aso} onChange={(asoTarget) => updatePotential({ asoTarget })} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-300 mb-1">Target spin-orbit imaginary (type=4)</div>
                    <div className="grid grid-cols-3 gap-2">
                      <NumField
                        label="Depth Vsoi"
                        unit="MeV"
                        step={0.1}
                        value={pot.VsoiTarget ?? 0}
                        onChange={(VsoiTarget) =>
                          updatePotential({
                            VsoiTarget,
                            rsoiTarget: pot.rsoiTarget ?? pot.rsoTarget ?? pot.rso,
                            asoiTarget: pot.asoiTarget ?? pot.asoTarget ?? pot.aso,
                          })
                        }
                      />
                      <NumField
                        label="r₀"
                        unit="fm"
                        step={0.01}
                        min={0}
                        value={pot.rsoiTarget ?? pot.rsoTarget ?? pot.rso}
                        onChange={(rsoiTarget) => updatePotential({ rsoiTarget })}
                      />
                      <NumField
                        label="a"
                        unit="fm"
                        step={0.01}
                        min={0}
                        value={pot.asoiTarget ?? pot.asoTarget ?? pot.aso}
                        onChange={(asoiTarget) => updatePotential({ asoiTarget })}
                      />
                    </div>
                  </div>
                </div>
              </details>
            </div>
            </fieldset>
          </div>
        </Card>
      )}

      <ChannelsEditor config={config} onChange={onChange} onOpenDeck={onOpenDeck} />

      <details className="group bg-slate-900 border border-slate-800 rounded-xl">
        <summary className="px-4 py-3 text-sm font-semibold text-slate-100 cursor-pointer select-none list-none flex items-center justify-between">
          Numerical settings
          <span className="text-xs font-normal text-slate-500 group-open:hidden">
            step {config.dr} fm · R<sub>match</sub> {config.rmatch} fm · L<sub>max</sub> {config.lmax}
          </span>
        </summary>
        <div className="px-4 pb-4 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <NumField label="Radial step" unit="fm" step={0.005} min={0.001} value={config.dr} onChange={(v) => set('dr', v)} hint="FRESCO hcm" />
            <NumField label="Matching radius" unit="fm" step={1} min={1} value={config.rmatch} onChange={(v) => set('rmatch', v)} hint="FRESCO rmatch" />
            <NumField label="Max radius" unit="fm" step={1} min={1} value={config.rmax} onChange={(v) => set('rmax', v)} />
            <NumField label="Max partial wave" unit="L" step={1} min={0} value={config.lmax} onChange={(v) => onChange({ ...config, lmax: Math.round(v), jtmax: undefined })} hint={config.jtmax !== undefined ? `Deck jtmax ${config.jtmax} (changing L resets it)` : 'Sets FRESCO jtmax'} />
          </div>
          {config.frescoExtra && (
            <p className="text-xs text-slate-500">
              Kept from the imported deck as written: <code className="text-slate-400 break-all">{config.frescoExtra}</code>
            </p>
          )}

          <details className="border-t border-slate-800 pt-2.5">
            <summary className="text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer select-none">
              Advanced solver controls
            </summary>
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <OptNumField
                  label="Iterations"
                  step={1}
                  min={0}
                  value={config.iter}
                  onChange={(v) => set('iter', v === undefined ? undefined : Math.round(v))}
                  hint="FRESCO iter (blank = auto)"
                />
                <OptNumField
                  label="Blocked ch."
                  step={1}
                  min={0}
                  value={config.iblock}
                  onChange={(v) => set('iblock', v === undefined ? undefined : Math.round(v))}
                  hint="FRESCO iblock (blank = auto)"
                />
                <SelectField
                  label="Padé accel."
                  value={String(config.pade ?? 0)}
                  onChange={(v) => set('pade', v === '0' ? undefined : (Number(v) as 1 | 2))}
                >
                  <option value="0">0 · None</option>
                  <option value="1">1 · Epsilon</option>
                  <option value="2">2 · N/D</option>
                </SelectField>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <OptNumField
                  label="J_min"
                  step={0.5}
                  placeholder="0.0"
                  value={config.jtmin}
                  onChange={(v) => set('jtmin', v)}
                  hint="FRESCO jtmin"
                />
                <OptNumField
                  label="Absorb cutoff"
                  unit="mb"
                  step={0.1}
                  placeholder="-1"
                  value={config.absend}
                  onChange={(v) => set('absend', v)}
                  hint="FRESCO absend (<0 runs full J range)"
                />
                <OptNumField
                  label="Coulomb R_asym"
                  unit="fm"
                  step={10}
                  placeholder="Off"
                  value={config.rasym}
                  onChange={(v) => set('rasym', v)}
                  hint="Long-range CRCWFN radius (fm, or negative for -theta_min deg; emits negative rmatch)"
                />
              </div>

              <div>
                <div className="text-xs font-medium text-slate-300 mb-1">Non-local transfer grid (finite-range)</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <OptNumField label="rintp" unit="fm" step={0.05} min={0.01} value={config.rintp} onChange={(v) => set('rintp', v)} hint="R_f step" />
                  <OptNumField label="hnl" unit="fm" step={0.02} min={0.005} value={config.hnl} onChange={(v) => set('hnl', v)} hint="Non-local step" />
                  <OptNumField label="rnl" unit="fm" step={0.5} min={0.1} value={config.rnl} onChange={(v) => set('rnl', v)} hint="Non-local range" />
                  <OptNumField label="centre" unit="fm" step={0.1} value={config.centre} onChange={(v) => set('centre', v)} hint="Non-local centre" />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">Partial-wave J steps (jbord / jump)</span>
                  <Button onClick={addJumpEntry} disabled={jumpCount >= 6} className="text-xs px-2 py-1">
                    <Plus className="w-3.5 h-3.5" /> J-step
                  </Button>
                </div>
                {jumpCount === 0 && <p className="text-xs text-slate-500">None: every J from J_min to J_max is solved explicitly.</p>}
                {Array.from({ length: jumpCount }, (_, i) => (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-end">
                    <NumField
                      label={`jbord(${i + 1})`}
                      step={1}
                      min={0}
                      value={config.jbord?.[i] ?? 0}
                      onChange={(v) => setJumpEntry(i, 'jbord', v)}
                    />
                    <NumField
                      label={`jump(${i + 1})`}
                      step={1}
                      min={1}
                      value={config.jump?.[i] ?? 2}
                      onChange={(v) => setJumpEntry(i, 'jump', v)}
                    />
                    <Button variant="ghost" onClick={() => removeJumpEntry(i)} aria-label={`Remove J-step ${i + 1}`} className="px-2 h-[34px]">
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </details>
        </div>
      </details>

      <Button variant="primary" onClick={onRun} disabled={isRunning} className="w-full py-2.5">
        <Play className="w-4 h-4 fill-current" />
        {isRunning ? 'Running FRESCO…' : 'Run FRESCO'}
      </Button>
    </div>
  );
};
