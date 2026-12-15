import { useEffect, useId, useMemo, useRef, useState } from 'react';

export interface PickOption { value: string; label?: string; hint?: string }

/** A dropdown to follow items from a fixed list: no free typing. The box at the top of the list only narrows it.
 *  Chosen items show as chips; a saved item that is no longer in the list stays as a chip and can still be removed. */
export default function SettingsPicker({ label, values, options, onChange, max = 30, loading = false, error = '', onRetry, placeholder }: {
  label: string; values: string[]; options: PickOption[]; onChange: (values: string[]) => void; max?: number;
  loading?: boolean; error?: string; onRetry?: () => void; placeholder: string;
}) {
  const [open, setOpen] = useState(false), [filter, setFilter] = useState(''), [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null);
  const id = useId();
  const show = (next: boolean) => { setOpen(next); setActive(0); if (!next) setFilter(''); };
  const chosen = useMemo(() => new Set(values.map(v => v.toLowerCase())), [values]);
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? options.filter(o => (o.label ?? o.value).toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options;
  }, [options, filter]);
  const full = values.length >= max;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) show(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') show(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => { if (open) search.current?.focus(); }, [open]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const labelOf = (v: string) => options.find(o => o.value.toLowerCase() === v.toLowerCase())?.label ?? v;
  const toggle = (o: PickOption) => {
    if (chosen.has(o.value.toLowerCase())) onChange(values.filter(v => v.toLowerCase() !== o.value.toLowerCase()));
    else if (!full) onChange([...values, o.value]);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(shown.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = shown[active]; if (o) toggle(o); }
  };
  return <div className="st-pick" ref={root}>
    <span className="st-pick-label" id={`${id}-label`}>{label}</span>
    <div className="st-pick-box">
    <button type="button" className="st-pick-trigger" aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-label`} aria-describedby={`${id}-count`} onClick={() => show(!open)}>
      <span>{loading ? 'Loading…' : placeholder}</span><small id={`${id}-count`}>{values.length ? `${values.length} chosen` : ''}</small><i aria-hidden="true">▾</i>
    </button>
    {open && <div className="st-pick-pop" onKeyDown={keys}>
      <input ref={search} type="search" value={filter} placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label.toLowerCase()}`} aria-controls={`${id}-list`} aria-activedescendant={shown[active] ? `${id}-o${active}` : undefined} onChange={e => { setFilter(e.target.value); setActive(0); }} />
      {error ? <p className="st-error" role="alert">{error}{onRetry && <button type="button" className="st-secondary" onClick={onRetry}>Retry</button>}</p>
        : <ul ref={list} id={`${id}-list`} role="listbox" aria-multiselectable="true" aria-label={label}>
          {loading && <li className="st-pick-empty">Loading…</li>}
          {!loading && !shown.length && <li className="st-pick-empty">Nothing matches “{filter}”.</li>}
          {shown.map((o, i) => { const on = chosen.has(o.value.toLowerCase()); return <li key={o.value} id={`${id}-o${i}`} data-i={i} role="option" aria-selected={on} aria-disabled={!on && full} className={`${i === active ? 'active' : ''}${on ? ' on' : ''}`} onMouseEnter={() => setActive(i)} onMouseDown={e => e.preventDefault()} onClick={() => toggle(o)}><i aria-hidden="true">{on ? '✓' : ''}</i><span>{o.label ?? o.value}</span>{o.hint && <small>{o.hint}</small>}</li>; })}
        </ul>}
      {full && <p className="st-note">You can follow up to {max}. Remove one to add another.</p>}
    </div>}
    </div>
    <ul className="st-chips" aria-label={`Followed ${label.toLowerCase()}`}>
      {values.map(v => <li key={v}>{labelOf(v)}<button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => onChange(values.filter(x => x !== v))}>×</button></li>)}
      {!values.length && <li className="st-chips-none">None: no {label.toLowerCase()} filter.</li>}
    </ul>
  </div>;
}
