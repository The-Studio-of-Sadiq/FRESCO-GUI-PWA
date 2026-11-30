import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { BoundState, ChannelCoupling, FRESCODeckConfig, Nucleus, Partition, State } from '../types/fresco';
import { Button, Card, NumField, SelectField, TextField } from './ui';
import { ChannelDiagram } from './ChannelDiagram';

// Edits the reaction channels: partitions (mass partitions), their states, the
// single-particle bound states used by transfers/capture, and the couplings between states.

interface ChannelsEditorProps {
  config: FRESCODeckConfig;
  onChange: (config: FRESCODeckConfig) => void;
  onOpenDeck: () => void;
}

const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const RemoveButton: React.FC<{ label: string; onClick: () => void; disabled?: boolean; title?: string }> = ({ label, onClick, disabled, title }) => (
  <Button variant="ghost" onClick={onClick} disabled={disabled} aria-label={label} title={title ?? label} className="px-2 h-[34px] shrink-0">
    <Trash2 className="w-4 h-4" />
  </Button>
);

const Section: React.FC<{ title: string; action?: React.ReactNode; children: React.ReactNode }> = ({ title, action, children }) => (
  <div className="border-t border-slate-800 pt-3 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</h3>
      {action}
    </div>
    {children}
  </div>
);

export const ChannelsEditor: React.FC<ChannelsEditorProps> = ({ config, onChange, onOpenDeck }) => {
  const [bothExcitedIds, setBothExcitedIds] = useState<Record<string, boolean>>({});
  const potentialOptions = config.potentials.map((p, i) => (
    <option key={p.id} value={i}>
      {i + 1}. {p.name}
    </option>
  ));
  const stateLabel = (s: State) => {
    const pi = config.partitions.findIndex((p) => p.id === s.partitionId);
    return `${config.partitions[pi]?.name ?? '?'} · ${s.name}`;
  };
  const boundLabel = (b: BoundState) => `${b.name} (${b.side === 'projectile' ? 'proj' : 'targ'})`;

  const updatePartition = (id: string, patch: Partial<Partition>) =>
    onChange({ ...config, partitions: config.partitions.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const updateNucleus = (p: Partition, which: 'projectile' | 'target', patch: Partial<Nucleus>) => {
    const states =
      patch.spin === undefined
        ? config.states
        : config.states.map((s, i) =>
            s.partitionId === p.id && (which === 'projectile' || config.states.findIndex((x) => x.partitionId === p.id) === i)
              ? { ...s, [which === 'projectile' ? 'projectileSpin' : 'targetSpin']: patch.spin! }
              : s,
          );
    onChange({ ...config, partitions: config.partitions.map((x) => (x.id === p.id ? { ...x, [which]: { ...x[which], ...patch } } : x)), states });
  };
  const updateState = (id: string, patch: Partial<State>) => onChange({ ...config, states: config.states.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const updateBound = (id: string, patch: Partial<BoundState>) =>
    onChange({ ...config, boundStates: config.boundStates.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  const updateCoupling = (id: string, patch: Partial<ChannelCoupling>) =>
    onChange({ ...config, couplings: config.couplings.map((c) => (c.id === id ? { ...c, ...patch } : c)) });

  const addPartition = () => {
    const entrance = config.partitions[0];
    const id = uid('p');
    const partition: Partition = { id, name: `Partition ${config.partitions.length + 1}`, projectile: { ...entrance.projectile }, target: { ...entrance.target }, qValue: 0 };
    const ground: State = {
      id: uid('s'),
      partitionId: id,
      name: 'Ground state',
      excitationEnergy: 0,
      projectileSpin: partition.projectile.spin,
      targetSpin: partition.target.spin,
      parity: partition.target.parity,
      potentialIndex: 0,
    };
    onChange({ ...config, partitions: [...config.partitions, partition], states: [...config.states, ground] });
  };

  const removePartition = (id: string) => {
    const gone = new Set(config.states.filter((s) => s.partitionId === id).map((s) => s.id));
    onChange({
      ...config,
      partitions: config.partitions.filter((p) => p.id !== id),
      states: config.states.filter((s) => !gone.has(s.id)),
      couplings: config.couplings.filter((c) => !gone.has(c.fromStateId) && !gone.has(c.toStateId)),
    });
  };

  const addState = (p: Partition) => {
    const own = config.states.filter((s) => s.partitionId === p.id);
    const state: State = {
      id: uid('s'),
      partitionId: p.id,
      name: `Excited state ${own.length}`,
      excitationEnergy: 1,
      projectileSpin: p.projectile.spin,
      targetSpin: 2,
      parity: 1,
      potentialIndex: own[0]?.potentialIndex ?? 0,
    };
    // keep each partition's states together, in FRESCO's order
    const lastIndex = config.states.map((s) => s.partitionId).lastIndexOf(p.id);
    const states = [...config.states];
    states.splice(lastIndex + 1, 0, state);
    onChange({ ...config, states });
  };

  const removeState = (id: string) =>
    onChange({ ...config, states: config.states.filter((s) => s.id !== id), couplings: config.couplings.filter((c) => c.fromStateId !== id && c.toStateId !== id) });

  const addBound = () => {
    const core = config.partitions[0]?.target.name ?? 'core';
    const bound: BoundState = {
      id: uid('bs'),
      name: `Bound state ${config.boundStates.length + 1}`,
      coreName: core,
      valenceName: 'n',
      bindingEnergy: 5,
      orbitalL: 0,
      totalJ: 0.5,
      nodes: 0,
      potentialIndex: config.potentials.length - 1,
      searchV0: true,
    };
    onChange({ ...config, boundStates: [...config.boundStates, bound] });
  };

  const addCoupling = (type: ChannelCoupling['couplingType']) => {
    const first = config.states[0];
    const interPartition = type === 'transfer-dwba' || type === 'radiative-capture';
    const other = interPartition
      ? config.states.find((s) => s.partitionId !== first?.partitionId)
      : config.states.find((s) => s.partitionId === first?.partitionId && s.id !== first?.id);
    if (!first || !other) return;
    const otherProjExcited = (other.projectileExcitationEnergy ?? 0) > 0 || other.projectileSpin !== first.projectileSpin;
    const otherTargExcited = other.excitationEnergy > 0 || other.targetSpin !== first.targetSpin || other.parity !== first.parity;
    const coupling: ChannelCoupling =
      type === 'radiative-capture'
        ? {
            id: uid('c'),
            fromStateId: first.id,
            toStateId: other.id,
            couplingType: 'radiative-capture',
            lambda: 1,
            beta: 0,
            spectroscopicFactor: 1,
            boundStateId: config.boundStates[0]?.id,
            emExactMultipole: true,
            emMode: 1,
            emCaptureType: 0,
          }
        : {
            id: uid('c'),
            fromStateId: first.id,
            toStateId: other.id,
            couplingType: type,
            lambda: type === 'transfer-dwba' ? 0 : 2,
            beta: type === 'transfer-dwba' ? 0 : 0.1,
            spectroscopicFactor: 1,
            boundStateId: type === 'transfer-dwba' ? config.boundStates[0]?.id : undefined,
            ...(type === 'inelastic-multipole' && otherProjExcited && !otherTargExcited ? { excitationSide: 'projectile' as const } : {}),
          };
    onChange({ ...config, couplings: [...config.couplings, coupling] });
  };

  const canInelastic = config.partitions.some((p) => config.states.filter((s) => s.partitionId === p.id).length > 1);
  const canTransfer = config.partitions.length > 1;

  return (
    <Card
      title="Channels & couplings"
      actions={
        <button type="button" onClick={onOpenDeck} className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer">
          Input deck
        </button>
      }
    >
      <div className="space-y-3">
        <ChannelDiagram config={config} />
        {(config.rawPartitions !== undefined || config.rawTail !== undefined) && (
          <div className="rounded-lg border border-cyan-900 bg-cyan-950/40 px-3 py-2 text-xs text-cyan-200 space-y-1.5">
            <p>
              Kept exactly as written in the imported deck, because they use FRESCO options this form cannot edit:{' '}
              {[config.rawPartitions !== undefined && 'partitions & states', config.rawTail !== undefined && 'bound states, couplings & spectroscopic amplitudes']
                .filter(Boolean)
                .join('; ')}
              . The lists below are a read-only summary; change them in the{' '}
              <button type="button" className="underline cursor-pointer" onClick={onOpenDeck}>
                Input deck
              </button>{' '}
              tab.
            </p>
            <button
              type="button"
              className="underline cursor-pointer"
              onClick={() => onChange({ ...config, rawPartitions: undefined, rawTail: undefined })}
            >
              Edit them in the form instead (the form rewrites them with only the options it supports)
            </button>
          </div>
        )}

        <fieldset disabled={config.rawPartitions !== undefined} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
        <Section
          title="Partitions & states"
          action={
            <Button onClick={addPartition} className="text-xs px-2 py-1">
              <Plus className="w-3.5 h-3.5" /> Partition
            </Button>
          }
        >
          {config.partitions.map((p, pi) => {
            const states = config.states.filter((s) => s.partitionId === p.id);
            const gs = states[0];
            return (
              <div key={p.id} className="rounded-lg border border-slate-800 p-2.5 space-y-2">
                <div className="flex items-end gap-2">
                  <div className="flex-1 min-w-0">
                    <TextField label={pi === 0 ? 'Entrance partition' : `Partition ${pi + 1}`} value={p.name} onChange={(name) => updatePartition(p.id, { name })} />
                  </div>
                  {pi > 0 && (
                    <div className="w-24">
                      <NumField label="Q" unit="MeV" step={0.1} value={p.qValue} onChange={(qValue) => updatePartition(p.id, { qValue })} />
                    </div>
                  )}
                  {pi > 0 && <RemoveButton label={`Remove partition ${pi + 1}`} onClick={() => removePartition(p.id)} />}
                </div>
                {pi > 0 &&
                  (['projectile', 'target'] as const).map((which) => (
                    <div key={which} className="grid grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] gap-2">
                      <TextField label={which === 'projectile' ? 'Projectile' : 'Target'} value={p[which].name} onChange={(name) => updateNucleus(p, which, { name })} />
                      <NumField label="A" step={1} min={which === 'projectile' ? 0 : 1} value={p[which].massNumber} onChange={(massNumber) => updateNucleus(p, which, { massNumber })} />
                      <NumField label="Z" step={1} min={0} value={p[which].chargeNumber} onChange={(chargeNumber) => updateNucleus(p, which, { chargeNumber })} />
                      <NumField label="Spin" step={0.5} min={0} value={p[which].spin} onChange={(spin) => updateNucleus(p, which, { spin })} />
                    </div>
                  ))}

                {states.map((s, si) => {
                  const projParity = s.projectileParity ?? p.projectile.parity;
                  const gsProjParity = gs?.projectileParity ?? p.projectile.parity;
                  const projChanged =
                    si > 0 &&
                    ((s.projectileExcitationEnergy ?? 0) !== (gs?.projectileExcitationEnergy ?? 0) ||
                      s.projectileSpin !== gs?.projectileSpin ||
                      projParity !== gsProjParity);
                  const targChanged =
                    si > 0 && (s.excitationEnergy !== gs?.excitationEnergy || s.targetSpin !== gs?.targetSpin || s.parity !== gs?.parity);
                  const excitedMode: 'target' | 'projectile' | 'both' =
                    bothExcitedIds[s.id] || (projChanged && targChanged) ? 'both' : projChanged ? 'projectile' : 'target';

                  const switchExcitedMode = (mode: 'target' | 'projectile' | 'both') => {
                    if (!gs) return;
                    setBothExcitedIds((prev) => ({ ...prev, [s.id]: mode === 'both' }));
                    if (mode === 'target') {
                      updateState(s.id, {
                        excitationEnergy: s.excitationEnergy || s.projectileExcitationEnergy || 1,
                        targetSpin: projChanged && !targChanged ? s.projectileSpin : s.targetSpin,
                        parity: projChanged && !targChanged ? projParity : s.parity,
                        projectileExcitationEnergy: undefined,
                        projectileSpin: gs.projectileSpin,
                        projectileParity: undefined,
                      });
                    } else if (mode === 'projectile') {
                      updateState(s.id, {
                        projectileExcitationEnergy: s.projectileExcitationEnergy ?? (s.excitationEnergy || 1),
                        projectileSpin: targChanged && !projChanged ? s.targetSpin : s.projectileSpin,
                        projectileParity: targChanged && !projChanged ? s.parity : projParity,
                        excitationEnergy: gs.excitationEnergy,
                        targetSpin: gs.targetSpin,
                        parity: gs.parity,
                      });
                    }
                  };

                  return (
                    <div key={s.id} className="space-y-2 border-t border-slate-800/70 pt-2">
                      <div className="flex items-end gap-2">
                        <div className="flex-1 min-w-0">
                          <TextField label={si === 0 ? 'Ground state' : `Excited state ${si + 1}`} value={s.name} onChange={(name) => updateState(s.id, { name })} />
                        </div>
                        {si > 0 && (
                          <div className="w-28">
                            <SelectField label="Excited" value={excitedMode} onChange={(v) => switchExcitedMode(v as 'target' | 'projectile' | 'both')}>
                              <option value="target">Target</option>
                              <option value="projectile">Projectile</option>
                              <option value="both">Both</option>
                            </SelectField>
                          </div>
                        )}
                        <RemoveButton label={`Remove ${s.name}`} disabled={states.length <= 1} title={states.length <= 1 ? 'A partition needs at least one state' : undefined} onClick={() => removeState(s.id)} />
                      </div>
                      {(si === 0 || excitedMode === 'target' || excitedMode === 'both') && (
                        <div className="grid grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,2fr)] gap-2">
                          <NumField
                            label={excitedMode === 'both' ? 'Eₓ (targ)' : 'Eₓ'}
                            unit="MeV"
                            step={0.1}
                            min={0}
                            value={s.excitationEnergy}
                            onChange={(excitationEnergy) => updateState(s.id, { excitationEnergy })}
                          />
                          <NumField
                            label={excitedMode === 'both' ? 'J_t' : 'J'}
                            step={0.5}
                            min={0}
                            value={s.targetSpin}
                            onChange={(targetSpin) => updateState(s.id, { targetSpin })}
                          />
                          <SelectField label={excitedMode === 'both' ? 'π_t' : 'π'} value={String(s.parity)} onChange={(v) => updateState(s.id, { parity: Number(v) as 1 | -1 })}>
                            <option value="1">+</option>
                            <option value="-1">−</option>
                          </SelectField>
                          <SelectField label="Potential" value={String(s.potentialIndex)} onChange={(v) => updateState(s.id, { potentialIndex: Number(v) })}>
                            {potentialOptions}
                          </SelectField>
                        </div>
                      )}
                      {si > 0 && (excitedMode === 'projectile' || excitedMode === 'both') && (
                        <div className="grid grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,2fr)] gap-2">
                          <NumField
                            label="E_p"
                            unit="MeV"
                            step={0.1}
                            min={0}
                            value={s.projectileExcitationEnergy ?? 0}
                            onChange={(projectileExcitationEnergy) => updateState(s.id, { projectileExcitationEnergy })}
                            hint="Projectile excitation energy (FRESCO ep)"
                          />
                          <NumField
                            label="J_p"
                            step={0.5}
                            min={0}
                            value={s.projectileSpin}
                            onChange={(projectileSpin) => updateState(s.id, { projectileSpin })}
                            hint="Projectile spin (FRESCO jp)"
                          />
                          <SelectField label="π_p" value={String(projParity)} onChange={(v) => updateState(s.id, { projectileParity: Number(v) as 1 | -1 })}>
                            <option value="1">+</option>
                            <option value="-1">−</option>
                          </SelectField>
                          {excitedMode === 'projectile' ? (
                            <SelectField label="Potential" value={String(s.potentialIndex)} onChange={(v) => updateState(s.id, { potentialIndex: Number(v) })}>
                              {potentialOptions}
                            </SelectField>
                          ) : (
                            <div />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <Button variant="ghost" onClick={() => addState(p)} className="text-xs px-2 py-1">
                  <Plus className="w-3.5 h-3.5" /> Excited state
                </Button>
              </div>
            );
          })}
        </Section>
        </fieldset>

        <fieldset disabled={config.rawTail !== undefined} className="space-y-3 min-w-0 border-0 p-0 m-0 disabled:opacity-60">
        <Section
          title="Bound states (transfer / capture)"
          action={
            <Button onClick={addBound} className="text-xs px-2 py-1">
              <Plus className="w-3.5 h-3.5" /> Bound state
            </Button>
          }
        >
          {config.boundStates.length === 0 && <p className="text-xs text-slate-500">None. Transfers and capture need bound-state overlaps.</p>}
          {config.boundStates.map((b) => (
            <div key={b.id} className="rounded-lg border border-slate-800 p-2.5 space-y-2">
              <div className="flex items-end gap-2">
                <div className="flex-1 min-w-0">
                  <TextField label="Name" value={b.name} onChange={(name) => updateBound(b.id, { name })} />
                </div>
                <div className="w-36">
                  <SelectField label="Overlap side" value={b.side ?? 'target'} onChange={(v) => updateBound(b.id, { side: v as 'target' | 'projectile' })}>
                    <option value="target">Target (in=2)</option>
                    <option value="projectile">Projectile (in=1)</option>
                  </SelectField>
                </div>
                <RemoveButton
                  label={`Remove ${b.name}`}
                  onClick={() =>
                    onChange({
                      ...config,
                      boundStates: config.boundStates.filter((x) => x.id !== b.id),
                      couplings: config.couplings.map((c) => ({
                        ...c,
                        boundStateId: c.boundStateId === b.id ? undefined : c.boundStateId,
                        projectileBoundStateId: c.projectileBoundStateId === b.id ? undefined : c.projectileBoundStateId,
                      })),
                    })
                  }
                />
              </div>
              <div className="grid grid-cols-5 gap-2">
                <NumField label="BE (MeV)" step={0.01} value={b.bindingEnergy} onChange={(bindingEnergy) => updateBound(b.id, { bindingEnergy })} hint="Binding energy" />
                <NumField label="ℓ" step={1} min={0} value={b.orbitalL} onChange={(orbitalL) => updateBound(b.id, { orbitalL: Math.round(orbitalL) })} />
                <NumField label="s" step={0.5} min={0} value={b.valenceSpin ?? 0.5} onChange={(valenceSpin) => updateBound(b.id, { valenceSpin })} hint="Valence particle/cluster spin (FRESCO sn)" />
                <NumField label="j" step={0.5} min={0} value={b.totalJ} onChange={(totalJ) => updateBound(b.id, { totalJ })} />
                <NumField label="Nodes" step={1} min={0} value={b.nodes} onChange={(nodes) => updateBound(b.id, { nodes: Math.round(nodes) })} hint="Radial nodes, not counting the origin" />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-end">
                <SelectField label="Binding potential" value={String(b.potentialIndex)} onChange={(v) => updateBound(b.id, { potentialIndex: Number(v) })}>
                  {potentialOptions}
                </SelectField>
                <label className="flex items-center gap-1.5 text-xs text-slate-300 pb-2 cursor-pointer" title="Scale the real depth to reproduce the binding energy">
                  <input type="checkbox" className="accent-cyan-500" checked={b.searchV0} onChange={(e) => updateBound(b.id, { searchV0: e.target.checked })} />
                  Fit depth to BE
                </label>
              </div>
            </div>
          ))}
        </Section>

        <Section
          title="Couplings"
          action={
            <span className="flex flex-wrap gap-1">
              <Button onClick={() => addCoupling('inelastic-multipole')} disabled={!canInelastic} title={canInelastic ? undefined : 'Add an excited state first'} className="text-xs px-2 py-1">
                <Plus className="w-3.5 h-3.5" /> Inelastic
              </Button>
              <Button onClick={() => addCoupling('transfer-dwba')} disabled={!canTransfer} title={canTransfer ? undefined : 'Add a second partition first'} className="text-xs px-2 py-1">
                <Plus className="w-3.5 h-3.5" /> Transfer
              </Button>
              <Button onClick={() => addCoupling('radiative-capture')} disabled={!canTransfer} title={canTransfer ? undefined : 'Add a gamma capture partition first'} className="text-xs px-2 py-1">
                <Plus className="w-3.5 h-3.5" /> Capture (γ)
              </Button>
            </span>
          }
        >
          {config.couplings.length === 0 && <p className="text-xs text-slate-500">None: elastic scattering only.</p>}
          {config.couplings.map((c) => {
            const isTransfer = c.couplingType === 'transfer-dwba';
            const isCapture = c.couplingType === 'radiative-capture';
            const interPartition = isTransfer || isCapture;
            const from = config.states.find((s) => s.id === c.fromStateId);
            const toOptions = config.states.filter((s) => (interPartition ? s.partitionId !== from?.partitionId : s.partitionId === from?.partitionId && s.id !== from?.id));
            const transferKind = c.transferKind ?? 5;
            const emMode = c.emMode ?? 1;
            const badgeColor = isCapture ? 'text-emerald-300' : isTransfer ? 'text-amber-300' : 'text-violet-300';
            const badgeText = isCapture ? 'Radiative capture (γ)' : isTransfer ? 'Transfer' : 'Inelastic (rotor)';

            return (
              <div key={c.id} className="rounded-lg border border-slate-800 p-2.5 space-y-2">
                <div className="flex items-end gap-2">
                  <span className={`text-xs font-medium pb-2 ${badgeColor}`}>{badgeText}</span>
                  <span className="flex-1" />
                  <RemoveButton label="Remove coupling" onClick={() => onChange({ ...config, couplings: config.couplings.filter((x) => x.id !== c.id) })} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <SelectField label="From" value={c.fromStateId} onChange={(v) => updateCoupling(c.id, { fromStateId: v })}>
                    {config.states.map((s) => (
                      <option key={s.id} value={s.id}>
                        {stateLabel(s)}
                      </option>
                    ))}
                  </SelectField>
                  <SelectField label="To" value={c.toStateId} onChange={(v) => updateCoupling(c.id, { toStateId: v })}>
                    {[...toOptions, ...(toOptions.some((s) => s.id === c.toStateId) ? [] : config.states.filter((s) => s.id === c.toStateId))].map((s) => (
                      <option key={s.id} value={s.id}>
                        {stateLabel(s)}
                      </option>
                    ))}
                  </SelectField>
                </div>

                {isTransfer ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      <SelectField
                        label="Kind"
                        value={String(transferKind)}
                        onChange={(v) => updateCoupling(c.id, { transferKind: Number(v) as 5 | 6 | 7 })}
                      >
                        <option value="5">5 · Zero-range</option>
                        <option value="6">6 · LEA</option>
                        <option value="7">7 · Finite-range</option>
                      </SelectField>
                      {transferKind === 5 && (
                        <>
                          <NumField
                            label="D₀"
                            step={0.5}
                            value={c.d0 ?? -122.5}
                            onChange={(d0) => updateCoupling(c.id, { d0 })}
                            hint="Zero-range strength D0 (MeV fm^3/2)"
                          />
                          <NumField
                            label="Finite-range"
                            unit="fm"
                            step={0.01}
                            min={0}
                            value={c.fnrng ?? 0.746}
                            onChange={(fnrng) => updateCoupling(c.id, { fnrng })}
                            hint="Effective finite-range parameter (fm)"
                          />
                        </>
                      )}
                      {transferKind === 6 && (
                        <NumField
                          label="Finite-range"
                          unit="fm"
                          step={0.01}
                          min={0}
                          value={c.fnrng ?? 0}
                          onChange={(v) => updateCoupling(c.id, { fnrng: v > 0 ? v : undefined })}
                          hint="0 = derive from projectile bound state; >0 overrides (ip3=1, p2)"
                        />
                      )}
                      {transferKind === 7 && (
                        <>
                          <SelectField
                            label="Form (ip1)"
                            value={String(c.postPrior ?? 0)}
                            onChange={(v) => updateCoupling(c.id, { postPrior: Number(v) as 0 | 1 })}
                          >
                            <option value="0">0 · Post</option>
                            <option value="1">1 · Prior</option>
                          </SelectField>
                          <SelectField
                            label="Remnant (ip2)"
                            value={String(c.remnant ?? 0)}
                            onChange={(v) => updateCoupling(c.id, { remnant: Number(v) as 0 | 1 | -1 })}
                          >
                            <option value="0">0 · None</option>
                            <option value="1">1 · Full real</option>
                            <option value="-1">−1 · Full complex</option>
                          </SelectField>
                        </>
                      )}
                    </div>

                    {transferKind === 7 && (
                      <SelectField
                        label="Core–core remnant potential (ip3)"
                        value={c.corePotentialIndex === undefined ? '' : String(c.corePotentialIndex)}
                        onChange={(v) => updateCoupling(c.id, { corePotentialIndex: v === '' ? undefined : Number(v) })}
                      >
                        <option value="">Auto (ip3=0)</option>
                        {potentialOptions}
                      </SelectField>
                    )}

                    <div className="grid grid-cols-[minmax(0,0.5fr)_minmax(0,0.45fr)_minmax(0,1.25fr)] gap-2">
                      <NumField label="S" step={0.01} min={0} value={c.spectroscopicFactor} onChange={(spectroscopicFactor) => updateCoupling(c.id, { spectroscopicFactor })} hint="Spectroscopic factor" />
                      <SelectField
                        label="Sign"
                        value={String(c.amplitudeSign ?? 1)}
                        onChange={(v) => updateCoupling(c.id, { amplitudeSign: Number(v) as 1 | -1 })}
                      >
                        <option value="1">+ (a ≥ 0)</option>
                        <option value="-1">− (a &lt; 0)</option>
                      </SelectField>
                      <SelectField label="Bound state" value={c.boundStateId ?? config.boundStates[0]?.id ?? ''} onChange={(v) => updateCoupling(c.id, { boundStateId: v })}>
                        {config.boundStates.length === 0 && <option value="">Add a bound state</option>}
                        {config.boundStates.map((b) => (
                          <option key={b.id} value={b.id}>
                            {boundLabel(b)}
                          </option>
                        ))}
                      </SelectField>
                    </div>

                    {(transferKind === 6 || transferKind === 7) && (
                      <div className="grid grid-cols-[minmax(0,0.5fr)_minmax(0,0.45fr)_minmax(0,1.25fr)] gap-2">
                        <NumField
                          label="S (proj)"
                          step={0.01}
                          min={0}
                          value={c.projectileSpectroscopicFactor ?? 1}
                          onChange={(projectileSpectroscopicFactor) => updateCoupling(c.id, { projectileSpectroscopicFactor })}
                          hint="Projectile overlap spectroscopic factor"
                        />
                        <SelectField
                          label="Sign"
                          value={String(c.projectileAmplitudeSign ?? 1)}
                          onChange={(v) => updateCoupling(c.id, { projectileAmplitudeSign: Number(v) as 1 | -1 })}
                        >
                          <option value="1">+ (a ≥ 0)</option>
                          <option value="-1">− (a &lt; 0)</option>
                        </SelectField>
                        <SelectField
                          label="Projectile overlap (in=1)"
                          value={c.projectileBoundStateId ?? ''}
                          onChange={(v) => updateCoupling(c.id, { projectileBoundStateId: v || undefined })}
                        >
                          <option value="">None</option>
                          {config.boundStates.map((b) => (
                            <option key={b.id} value={b.id}>
                              {boundLabel(b)}
                            </option>
                          ))}
                        </SelectField>
                      </div>
                    )}
                  </div>
                ) : isCapture ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-[minmax(0,0.6fr)_auto_minmax(0,1fr)_minmax(0,1fr)] gap-2 items-end">
                      <NumField label="Multipole λ" step={1} min={1} value={c.lambda || 1} onChange={(lambda) => updateCoupling(c.id, { lambda: Math.max(1, Math.round(lambda)) })} />
                      <label className="flex items-center gap-1 text-xs text-slate-300 pb-2 cursor-pointer" title="Include only λ (ip1 = −λ) instead of 1..λ">
                        <input
                          type="checkbox"
                          className="accent-cyan-500"
                          checked={c.emExactMultipole ?? false}
                          onChange={(e) => updateCoupling(c.id, { emExactMultipole: e.target.checked })}
                        />
                        Only λ
                      </label>
                      <SelectField label="E/M (ip2)" value={String(emMode)} onChange={(v) => updateCoupling(c.id, { emMode: Number(v) as 0 | 1 | 2 | 4 | 5 })}>
                        <option value="1">1 · Electric</option>
                        <option value="0">0 · E + M</option>
                        <option value="2">2 · Magnetic</option>
                        <option value="5">5 · E + Siegert</option>
                        <option value="4">4 · E + M + Siegert</option>
                      </SelectField>
                      <SelectField label="Capture (ip4)" value={String(c.emCaptureType ?? 0)} onChange={(v) => updateCoupling(c.id, { emCaptureType: Number(v) as 0 | 1 | 2 })}>
                        <option value="0">0 · Direct</option>
                        <option value="1">1 · Semi-direct</option>
                        <option value="2">2 · Direct + semi</option>
                      </SelectField>
                    </div>
                    {(emMode === 0 || emMode === 2 || emMode === 4) && (
                      <div className="grid grid-cols-2 gap-2">
                        <NumField label="g_proj (p1)" step={0.01} value={c.gFactorProj ?? 0} onChange={(gFactorProj) => updateCoupling(c.id, { gFactorProj })} />
                        <NumField label="g_targ (p2)" step={0.01} value={c.gFactorTarg ?? 0} onChange={(gFactorTarg) => updateCoupling(c.id, { gFactorTarg })} />
                      </div>
                    )}
                    <div className="grid grid-cols-[minmax(0,0.5fr)_minmax(0,0.45fr)_minmax(0,1.25fr)] gap-2">
                      <NumField label="S" step={0.01} min={0} value={c.spectroscopicFactor} onChange={(spectroscopicFactor) => updateCoupling(c.id, { spectroscopicFactor })} hint="Spectroscopic factor" />
                      <SelectField
                        label="Sign"
                        value={String(c.amplitudeSign ?? 1)}
                        onChange={(v) => updateCoupling(c.id, { amplitudeSign: Number(v) as 1 | -1 })}
                      >
                        <option value="1">+ (a ≥ 0)</option>
                        <option value="-1">− (a &lt; 0)</option>
                      </SelectField>
                      <SelectField label="Final bound state" value={c.boundStateId ?? config.boundStates[0]?.id ?? ''} onChange={(v) => updateCoupling(c.id, { boundStateId: v })}>
                        {config.boundStates.length === 0 && <option value="">Add a bound state</option>}
                        {config.boundStates.map((b) => (
                          <option key={b.id} value={b.id}>
                            {boundLabel(b)}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    <SelectField
                      label="Deformed"
                      value={c.excitationSide ?? 'target'}
                      onChange={(v) => updateCoupling(c.id, { excitationSide: v as 'target' | 'projectile' })}
                    >
                      <option value="target">Target (type=11)</option>
                      <option value="projectile">Projectile (type=10)</option>
                    </SelectField>
                    <NumField label="Multipole λ" step={1} min={1} value={c.lambda} onChange={(lambda) => updateCoupling(c.id, { lambda: Math.round(lambda) })} />
                    <NumField label="Deformation β" step={0.01} value={c.beta} onChange={(beta) => updateCoupling(c.id, { beta })} />
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs text-slate-500">
            Supports zero-range (kind 5), LEA (6), finite-range (7) transfers, target/projectile rotational excitations (type 11/10),
            and electromagnetic radiative capture (kind 2). For other coupling schemes edit the input deck.
          </p>
        </Section>
        </fieldset>
      </div>
    </Card>
  );
};
