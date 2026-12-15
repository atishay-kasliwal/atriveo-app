import { useEffect, useRef, useState, type ReactNode } from "react";
import { getJson } from "./engine";
import WidgetPreview, { ACCENT_COLOR, DEFAULT_WIDGET, SAMPLE, type WidgetData, type WidgetPrefs } from "./WidgetPreview";
import "./settings.css";
import PushSettings from "./PushSettings";
import PlaceSettings from "./PlaceSettings";
import NotificationPreferences, { type NotificationSection } from "./NotificationPreferences";

const SECTIONS = [
  { id: 'notifications', label: 'Notifications', icon: '◉', title: 'Notifications', description: 'Keep the updates that matter. Set the rest aside.' },
  { id: 'job-alerts', label: 'Job alerts', icon: '⌕', title: 'Jobs worth knowing about', description: 'Follow companies and roles. Hear about new opportunities together.' },
  { id: 'network-alerts', label: 'Network alerts', icon: '⌘', title: 'Opportunities through your network', description: 'New jobs at companies where you already know someone.' },
  { id: 'reminders', label: 'Apply reminders', icon: '◷', title: 'Make room for progress', description: 'Choose a reminder rhythm that fits your day.' },
  { id: 'goal', label: 'Daily goal', icon: '◎', title: 'Your daily goal', description: 'Set a pace you can keep. Every application counts.' },
  { id: 'location', label: 'Location', icon: '⌖', title: 'Where you want to work', description: 'Put the places that work for you first.' },
  { id: 'widgets', label: 'Widgets', icon: '▦', title: 'Your progress, at a glance', description: 'Choose the details and colors on your progress widgets.' },
] as const;
type Section = typeof SECTIONS[number]['id'];
const sectionFromHash = (): Section => SECTIONS.find(s => s.id === location.hash.slice(1))?.id ?? 'notifications';
const PRESETS = [10, 15, 20, 25, 30];
const FLAGS: { key: "responses" | "interviews" | "review" | "streak" | "trend"; label: string; hint: string }[] = [
  { key: "streak", label: "Day streak", hint: "Days in a row that met your goal" },
  { key: "trend", label: "14-day bars", hint: "A bar for each of the last two weeks" },
  { key: "responses", label: "Replies", hint: "Employer emails received today" },
  { key: "interviews", label: "Interviews", hint: "Interview emails received today" },
  { key: "review", label: "To review", hint: "Emails waiting for you to confirm" },
];
type Saved = "idle" | "saving" | "saved" | "error";

async function api(init?: RequestInit) {
  const res = await fetch("/api/progress/preferences", { credentials: "include", cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json as { goal: number; widget: WidgetPrefs };
}

export default function SettingsPage({ header }: { header?: ReactNode }) {
  const [active, setActive] = useState<Section>(sectionFromHash);
  useEffect(() => { const update = () => setActive(sectionFromHash()); window.addEventListener('hashchange', update); return () => window.removeEventListener('hashchange', update); }, []);
  const current = SECTIONS.find(s => s.id === active)!;
  const isNotification = ['notifications', 'job-alerts', 'network-alerts', 'reminders'].includes(active);
  const [goal, setGoal] = useState<number | null>(null);
  const [prefs, setPrefs] = useState<WidgetPrefs>(DEFAULT_WIDGET);
  const [data, setData] = useState<WidgetData | null>(null);
  const [error, setError] = useState("");
  const [state, setState] = useState<Saved>("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    api().then((r) => { setGoal(r.goal); setPrefs({ ...DEFAULT_WIDGET, ...r.widget }); }, (e) => setError(e instanceof Error ? e.message : "Settings could not load."));
    getJson<WidgetData>("/applications/widget").then(setData, () => setData(null));
  }, []);
  const save = (nextGoal: number, nextPrefs: WidgetPrefs) => {
    window.clearTimeout(timer.current); setState("saving");
    timer.current = window.setTimeout(() => {
      api({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ goal: nextGoal, widget: nextPrefs }) }).then(() => setState("saved"), (e) => { setState("error"); setError(e instanceof Error ? e.message : "Not saved."); });
    }, 450);
  };
  const changeGoal = (value: number) => { const g = Math.min(200, Math.max(1, Math.round(value) || 1)); setGoal(g); save(g, prefs); };
  const change = (patch: Partial<WidgetPrefs>) => { const next = { ...prefs, ...patch }; setPrefs(next); if (goal != null) save(goal, next); };
  const live = Boolean(data);
  const preview = data ?? SAMPLE;
  return (
    <div className="rv-page st-page">
      {header}
      <main className="st-main">
        <div className="st-title"><div><p className="st-eyebrow">YOUR WORKSPACE</p><h1>Settings</h1><p>Atriveo, the way you work.</p></div><a className="st-usage" href="/usage">View usage ↗</a></div>
        <div className="st-layout">
          <nav className="st-nav" aria-label="Settings sections">
            <span className="st-nav-label">PREFERENCES</span>
            {SECTIONS.map(s => <a key={s.id} href={`#${s.id}`} aria-current={active === s.id ? 'page' : undefined} className={active === s.id ? 'active' : ''}><span aria-hidden="true">{s.icon}</span>{s.label}</a>)}
            <p>Small adjustments.<br />A better everyday.</p>
          </nav>
          <div className="st-panel">
            <div className="st-panel-heading"><h2>{current.title}</h2><p>{current.description}</p></div>
            <div hidden={!isNotification}>
              <div hidden={active !== 'notifications'} className="st-group st-group-padded"><PushSettings /></div>
              <NotificationPreferences section={(isNotification ? active : 'notifications') as NotificationSection} />
            </div>
            <div hidden={active !== 'location'} className="st-group st-group-padded"><PlaceSettings /></div>
            <div hidden={active !== 'goal'}>
              {error && goal == null && <p className="st-error" role="alert">{error}</p>}
              <section className="st-group st-group-padded" aria-labelledby="st-goal">
                <h3 id="st-goal">Applications per day</h3><p className="st-hint">Your goal drives the progress ring, streak and application reminders.</p>
                <div className="st-presets" role="group" aria-label="Daily goal presets">{PRESETS.map(p => <button key={p} type="button" disabled={goal == null} className={goal === p ? 'on' : ''} aria-pressed={goal === p} onClick={() => changeGoal(p)}>{p}</button>)}</div>
                <div className="st-stepper"><button type="button" aria-label="One fewer" disabled={goal == null || goal <= 1} onClick={() => goal != null && changeGoal(goal - 1)}>−</button><input type="number" min={1} max={200} value={goal ?? ''} aria-label="Daily goal" disabled={goal == null} onChange={e => e.target.value && changeGoal(Number(e.target.value))} /><button type="button" aria-label="One more" disabled={goal == null || goal >= 200} onClick={() => goal != null && changeGoal(goal + 1)}>+</button></div>
              </section>
              <p className="st-note">Daily goals use the New York calendar day. Changes save automatically.</p>
            </div>
            <div hidden={active !== 'widgets'}>
              <div className="st-group st-group-padded"><h3>Widget appearance</h3><p className="st-hint">Your existing small and medium progress widgets.</p><div className="st-widget-previews"><div className="st-card st-card-medium"><WidgetPreview data={preview} goal={goal ?? 15} prefs={prefs} size="medium" /></div><div className="st-card st-card-small"><WidgetPreview data={preview} goal={goal ?? 15} prefs={prefs} size="small" /></div></div><p className="st-note">{live ? 'Live numbers from today.' : 'Sample numbers while live progress is unavailable.'}</p></div>
              <section className="st-group" aria-labelledby="st-content"><div className="st-group-title"><h3 id="st-content">What the widget shows</h3></div><ul className="st-flags">{FLAGS.map(f => <li key={f.key}><span><b>{f.label}</b><small>{f.hint}</small></span><button type="button" role="switch" disabled={goal == null} aria-checked={prefs[f.key]} aria-label={f.label} className={prefs[f.key] ? 'on' : ''} onClick={() => change({ [f.key]: !prefs[f.key] })}><i /></button></li>)}</ul></section>
              <section className="st-group st-group-padded" aria-labelledby="st-accent"><h3 id="st-accent">Accent color</h3><div className="st-accents" role="radiogroup" aria-label="Accent colour">{Object.keys(ACCENT_COLOR).map(key => { const a = key as WidgetPrefs['accent']; return <button key={a} type="button" role="radio" disabled={goal == null} aria-checked={prefs.accent === a} aria-label={a} className={prefs.accent === a ? 'on' : ''} style={{ background: ACCENT_COLOR[a] }} onClick={() => change({ accent: a })} />; })}</div></section>
              <p className="st-note">Mac widgets refresh about every 15 minutes while Atriveo is open in the menu bar. Widget changes save automatically.</p>
            </div>
            {(active === 'goal' || active === 'widgets') && <span className="st-saved" role="status">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'error' ? error : ''}</span>}
          </div>
        </div>
      </main>
    </div>
  );
}
