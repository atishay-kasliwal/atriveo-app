import { useEffect, useState } from 'react';
import { CATEGORY_LABELS, defaultNotificationPreferences, type NotificationPreferences as Preferences } from '../../scripts/notification-preferences.mjs';

export type NotificationSection = 'notifications' | 'job-alerts' | 'network-alerts' | 'reminders';
export function SettingToggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <div className="st-setting-row"><span><b>{label}</b>{hint && <small>{hint}</small>}</span><button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} className={`st-switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><i /></button></div>;
}
const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour < 12 || hour === 24 ? 'AM' : 'PM'}`;
function HourSelect({ label, value, onChange, end = false }: { label: string; value: number; onChange: (v: number) => void; end?: boolean }) {
  return <label className="st-field"><span>{label}</span><select aria-label={label} value={value} onChange={e => onChange(+e.target.value)}>{Array.from({ length: 24 }, (_, i) => end ? i + 1 : i).map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>;
}
function FollowList({ label, values, placeholder, onChange }: { label: string; values: string[]; placeholder: string; onChange: (values: string[]) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  function add() {
    const next = value.trim();
    if (!next) return;
    if (values.length >= 30) { setError('You can follow up to 30 items.'); return; }
    if (values.some(v => v.toLowerCase() === next.toLowerCase())) { setError('Already on your list.'); return; }
    onChange([...values, next]); setValue(''); setError('');
  }
  return <div className="st-follow"><label htmlFor={`follow-${label}`}>{label}</label><div className="st-add-line"><input id={`follow-${label}`} value={value} maxLength={80} placeholder={placeholder} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} /><button className="st-secondary" type="button" onClick={add} disabled={!value.trim()}>Add</button></div>
    <ul className="st-chips" aria-label={`Followed ${label.toLowerCase()}`}>{values.map(v => <li key={v}>{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter(item => item !== v))}>×</button></li>)}</ul>
    {!values.length && <p className="st-note">No {label.toLowerCase()} selected.</p>}{error && <p className="st-error" role="alert">{error}</p>}
  </div>;
}
export default function NotificationPreferences({ section }: { section: NotificationSection }) {
  const [companies, setCompanies] = useState<{ name: string; connections: number }[]>([]);
  const [companiesError, setCompaniesError] = useState(''), [companiesLoading, setCompaniesLoading] = useState(false);
  async function loadCompanies() {
    setCompaniesLoading(true); setCompaniesError('');
    try {
      const res = await fetch('/api/push/network-companies', { credentials: 'include', cache: 'no-store' });
      const data = await res.json(); if (!res.ok || !Array.isArray(data.companies)) throw Error(data.error || 'Could not load your network companies.');
      setCompanies(data.companies);
    } catch (e) { setCompaniesError(e instanceof Error ? e.message : 'Could not load your network companies.'); }
    finally { setCompaniesLoading(false); }
  }
  useEffect(() => { if (section === 'network-alerts') void loadCompanies(); }, [section]);
  const [prefs, setPrefs] = useState<Preferences>(defaultNotificationPreferences);
  const [loaded, setLoaded] = useState(false), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false);
  const [error, setError] = useState(''), [saved, setSaved] = useState(false);
  async function load() {
    setError('');
    try {
      const res = await fetch('/api/push/preferences', { credentials: 'include', cache: 'no-store' });
      const data = await res.json(); if (!res.ok) throw Error(data.error || 'Settings could not load');
      // Never offer editable defaults if the backend returned an incomplete response.
      if (!data.categories || !data.reminders || !data.jobs || !data.quiet || typeof data.enabled !== 'boolean') throw Error('Notification settings are unavailable. Please retry.');
      setPrefs({ ...data, networkJobs: data.networkJobs ?? defaultNotificationPreferences().networkJobs }); setLoaded(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Settings could not load'); }
  }
  useEffect(() => { void load(); }, []);
  function change(next: Preferences) { setPrefs(next); setDirty(true); setSaved(false); setError(''); }
  async function save() {
    setSaving(true); setError('');
    try {
      const res = await fetch('/api/push/preferences', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs) });
      const data = await res.json(); if (!res.ok) throw Error(data.error || 'Settings could not save');
      setPrefs(data); setDirty(false); setSaved(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Settings could not save'); }
    finally { setSaving(false); }
  }
  const q = prefs.quiet, r = prefs.reminders, j = prefs.jobs;
  return <div className="st-preferences">
    {error && <div className="st-error-box" role="alert">{error}{!loaded && <button type="button" className="st-secondary" onClick={() => void load()}>Retry</button>}</div>}
    <fieldset className="st-fieldset" disabled={!loaded || saving}>
      {section === 'notifications' && <>
        <div className="st-group"><SettingToggle label="Allow notifications" hint="Pause automatic notifications on all connected devices. Test notifications still work." checked={prefs.enabled} onChange={enabled => change({ ...prefs, enabled })} /></div>
        <div className="st-group"><div className="st-group-title"><h3>Notification types</h3><p>Choose which updates deserve your attention.</p></div>{Object.entries(CATEGORY_LABELS).map(([key, label]) => <SettingToggle key={key} label={label} checked={prefs.categories[key]!} onChange={value => change({ ...prefs, categories: { ...prefs.categories, [key]: value } })} />)}</div>
        <div className="st-group"><SettingToggle label="Quiet hours" hint="New-job batches wait until quiet hours end. Other notifications during these hours are skipped." checked={q.enabled} onChange={enabled => change({ ...prefs, quiet: { ...q, enabled } })} />{q.enabled && <div className="st-fields"><HourSelect label="Quiet from" value={q.start} onChange={start => change({ ...prefs, quiet: { ...q, start } })} /><HourSelect label="Until" value={q.end} onChange={end => change({ ...prefs, quiet: { ...q, end } })} /></div>}
          <label className="st-field st-time-zone"><span>Schedule time zone</span><select aria-label="Schedule time zone" value={q.timeZone} onChange={e => change({ ...prefs, quiet: { ...q, timeZone: e.target.value } })}>{[...new Set([q.timeZone, 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata'])].map(tz => <option key={tz}>{tz}</option>)}</select><small>Applies to quiet hours and application reminders. Daily progress uses New York dates.</small></label>
        </div>
      </>}
      {section === 'job-alerts' && <>
        <div className="st-group"><SettingToggle label="New-job alerts" hint="Get one grouped notification when enough new matching jobs arrive." checked={j.enabled} onChange={enabled => change({ ...prefs, jobs: { ...j, enabled } })} /></div>
        <div className="st-group st-group-padded"><FollowList label="Companies" values={j.companies} placeholder="e.g. Stripe" onChange={companies => change({ ...prefs, jobs: { ...j, companies } })} /><FollowList label="Roles" values={j.roles} placeholder="e.g. FDE or Software Engineer" onChange={roles => change({ ...prefs, jobs: { ...j, roles } })} /><p className="st-note">Company names match exactly. Role phrases match job titles; FDE also matches “Forward Deployed”. Solutions Engineer is included only if you add it.</p></div>
        <div className="st-group st-group-padded"><label className="st-field"><span>Combine your lists</span><select aria-label="Combine your lists" value={j.match} onChange={e => change({ ...prefs, jobs: { ...j, match: e.target.value as 'any' | 'all' } })}><option value="any">Any followed company OR role</option><option value="all">Followed roles AT followed companies</option></select><small>Empty lists don't restrict matches. Leave both empty to follow all new jobs.</small></label><label className="st-field"><span>Minimum new jobs per alert</span><input aria-label="Minimum new jobs per alert" type="number" min={1} max={1000} value={j.minimum} onChange={e => change({ ...prefs, jobs: { ...j, minimum: Number(e.target.value) } })} /><small>New jobs accumulate until this threshold. Duplicate postings don't count again.</small></label></div>
        <div className="st-example"><span>NOTIFICATION PREVIEW</span><b>{j.minimum} new{j.roles.length === 1 && (!j.companies.length || j.match === 'all') ? ` ${j.roles[0]}` : ''} jobs</b><p>New opportunities from companies you follow. Tap to view the exact job list.</p></div><p className="st-note">Monitoring starts after you enable or change an alert. Existing jobs won't trigger a notification.</p>
      </>}
      {section === 'network-alerts' && <>
        <div className="st-group"><SettingToggle label="Jobs from my network" hint="Automatically follow the employers of active people in My network." checked={prefs.networkJobs.enabled} onChange={enabled => change({ ...prefs, networkJobs: { ...prefs.networkJobs, enabled } })} /></div>
        <div className="st-group st-group-padded"><h3>Companies from your people</h3><p className="st-hint">This list follows the company details in Network. Archived people and separate event-map lists are excluded.</p>
          {companiesLoading ? <p className="st-note" role="status">Loading network companies…</p> : companiesError ? <p className="st-error" role="alert">{companiesError}</p> : companies.length ? <ul className="st-network-companies">{companies.map(c => <li key={c.name}><b>{c.name}</b><span>{c.connections} {c.connections === 1 ? 'connection' : 'connections'}</span></li>)}</ul> : <p className="st-note">No companies yet. Add company details to the people in My network to start following their jobs.</p>}
          <div className="st-network-actions"><a href="/network">Manage people in Network ↗</a><button type="button" className="st-secondary" disabled={companiesLoading} onClick={() => void loadCompanies()}>Refresh companies</button></div>
        </div>
        <div className="st-group st-group-padded"><label className="st-field"><span>New network jobs per alert</span><input aria-label="New network jobs per alert" type="number" min={1} max={1000} value={prefs.networkJobs.minimum} onChange={e => change({ ...prefs, networkJobs: { ...prefs.networkJobs, minimum: Number(e.target.value) } })} /><small>All roles at these companies. This alert is separate from your company/role filters. Quiet hours still apply.</small></label></div>
        <div className="st-example"><span>NOTIFICATION PREVIEW</span><b>3 new jobs in your network</b><p>You have connections at these companies. Tap to view the jobs.</p></div><p className="st-note">Starts with new postings after monitoring begins. The company list updates automatically as your network changes.</p>
      </>}
      {section === 'reminders' && <>
        <div className="st-group"><SettingToggle label="Remind me to apply" hint="A gentle prompt to make progress on your next application." checked={r.enabled} onChange={enabled => change({ ...prefs, reminders: { ...r, enabled } })} /><SettingToggle label="Stop when I reach my daily goal" hint="No more application reminders once today's goal is complete." checked={r.belowGoalOnly} onChange={belowGoalOnly => change({ ...prefs, reminders: { ...r, belowGoalOnly } })} /></div>
        <div className="st-group st-group-padded"><label className="st-field"><span>Remind me every</span><select aria-label="Remind me every" value={r.everyHours} onChange={e => change({ ...prefs, reminders: { ...r, everyHours: +e.target.value } })}>{Array.from({ length: 12 }, (_, i) => i + 1).map(h => <option key={h} value={h}>{h} {h === 1 ? 'hour' : 'hours'}</option>)}</select></label><div className="st-fields"><HourSelect label="Start at" value={r.start} onChange={start => change({ ...prefs, reminders: { ...r, start } })} /><HourSelect label="Stop before" value={r.end} end onChange={end => change({ ...prefs, reminders: { ...r, end } })} /></div><p className="st-note">{q.timeZone.replace(/_/g, ' ')} · Quiet hours also apply. Missed reminders aren't sent hours later.</p></div>
        <div className="st-example"><span>NOTIFICATION PREVIEW</span><b>A little progress goes a long way</b><p>7 of 15 applications today. Ready to find your next opportunity?</p></div>
      </>}
    </fieldset>
    <div className="st-save-bar"><span role="status">{!loaded ? error ? 'Settings unavailable' : 'Loading settings…' : saving ? 'Saving…' : dirty ? 'You have unsaved changes' : saved ? 'Changes saved' : 'Your preferences sync across devices'}</span><button type="button" className="st-primary" disabled={!loaded || !dirty || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save changes'}</button></div>
  </div>;
}
