import { useEffect, useState, type ReactNode } from 'react';
import SettingsPicker, { type PickOption } from './SettingsPicker';
import { getJson } from './engine';
import { CATEGORY_LABELS, defaultNotificationPreferences, type NotificationPreferences as Preferences } from '../../scripts/notification-preferences.mjs';

export type NotificationSection = 'notifications' | 'job-alerts' | 'network-alerts' | 'reminders';
export function SettingToggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <div className="st-setting-row"><span><b>{label}</b>{hint && <small>{hint}</small>}</span><button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} className={`st-switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><i /></button></div>;
}
const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour < 12 || hour === 24 ? 'AM' : 'PM'}`;
function HourSelect({ label, value, onChange, end = false }: { label: string; value: number; onChange: (v: number) => void; end?: boolean }) {
  return <label className="st-field"><span>{label}</span><select aria-label={label} value={value} onChange={e => onChange(+e.target.value)}>{Array.from({ length: 24 }, (_, i) => end ? i + 1 : i).map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>;
}
/** Role phrases matched against job titles (scripts/job-alerts.mjs): a job matches when its title contains the phrase. */
const ROLE_OPTIONS: PickOption[] = [
  'Software Engineer', 'Software Developer', 'Backend Engineer', 'Full Stack Engineer', 'Frontend Engineer',
  'AI Engineer', 'Machine Learning Engineer', 'ML Engineer', 'Applied Scientist', 'Research Engineer',
  'Data Scientist', 'Data Analyst', 'Data Engineer', 'Analytics Engineer', 'Business Analyst',
].map((value): PickOption => ({ value })).concat([
  { value: 'FDE', label: 'Forward Deployed Engineer (FDE)', hint: 'also “Forward Deployed”' },
  ...['Solutions Engineer', 'Platform Engineer', 'DevOps Engineer', 'Site Reliability Engineer', 'Product Engineer', 'New Grad'].map(value => ({ value })),
]);
type MatchingCompany = { name: string; count?: number };

export default function NotificationPreferences({ section, device }: { section: NotificationSection; device?: ReactNode }) {
  // Companies to follow: the ones in your Matching jobs over the last 30 days, loaded the first time Job alerts opens.
  const [jobCompanies, setJobCompanies] = useState<PickOption[]>([]);
  const [jobCompaniesState, setJobCompaniesState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  async function loadJobCompanies() {
    setJobCompaniesState('loading');
    try {
      const data = await getJson<{ companies?: MatchingCompany[] }>('/applications/matching-queue?period=all&limit=1');
      const seen = new Set<string>(), list: PickOption[] = [];
      for (const c of data.companies ?? []) { const name = String(c.name || '').trim(); if (!name || seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase()); list.push({ value: name, hint: c.count ? `${c.count} ${c.count === 1 ? 'job' : 'jobs'}` : undefined }); }
      setJobCompanies(list.sort((x, y) => x.value.localeCompare(y.value))); setJobCompaniesState('done');
    } catch { setJobCompaniesState('error'); }
  }
  useEffect(() => { if (section === 'job-alerts' && jobCompaniesState === 'idle') void loadJobCompanies(); }, [section, jobCompaniesState]);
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
    <div className={section === 'notifications' ? 'st-notify' : undefined}>
    {/* Outside the fieldset: turning this device on must work even when the saved preferences cannot load. */}
    {device && <div hidden={section !== 'notifications'} className="st-group st-group-padded st-device">{device}</div>}
    <fieldset className="st-fieldset" disabled={!loaded || saving}>
      {section === 'notifications' && <>
        <div className="st-col">
          <div className="st-group"><SettingToggle label="Allow notifications" hint="Pause automatic notifications on all connected devices. Test notifications still work." checked={prefs.enabled} onChange={enabled => change({ ...prefs, enabled })} /></div>
          <div className="st-group"><SettingToggle label="Quiet hours" hint="New-job batches wait until quiet hours end. Other notifications during these hours are skipped." checked={q.enabled} onChange={enabled => change({ ...prefs, quiet: { ...q, enabled } })} />{q.enabled && <div className="st-fields"><HourSelect label="Quiet from" value={q.start} onChange={start => change({ ...prefs, quiet: { ...q, start } })} /><HourSelect label="Until" value={q.end} onChange={end => change({ ...prefs, quiet: { ...q, end } })} /></div>}
            <label className="st-field st-time-zone"><span>Schedule time zone</span><select aria-label="Schedule time zone" value={q.timeZone} onChange={e => change({ ...prefs, quiet: { ...q, timeZone: e.target.value } })}>{[...new Set([q.timeZone, 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata'])].map(tz => <option key={tz}>{tz}</option>)}</select><small>Quiet hours and application reminders. Daily progress uses New York dates.</small></label>
          </div>
        </div>
        <div className="st-group st-col st-types-group"><div className="st-group-title"><h3>Notification types</h3><p>Choose which updates deserve your attention.</p></div><div className="st-types">{Object.entries(CATEGORY_LABELS).map(([key, label]) => <SettingToggle key={key} label={label} checked={prefs.categories[key]!} onChange={value => change({ ...prefs, categories: { ...prefs.categories, [key]: value } })} />)}</div></div>
      </>}
      {section === 'job-alerts' && <>
        <div className="st-group"><SettingToggle label="New-job alerts" hint="Get one grouped notification when enough new matching jobs arrive." checked={j.enabled} onChange={enabled => change({ ...prefs, jobs: { ...j, enabled } })} /></div>
        <div className="st-cols">
          <div className="st-group st-group-padded"><SettingsPicker label="Companies" placeholder="Choose companies" values={j.companies} options={jobCompanies} loading={jobCompaniesState === 'loading'} error={jobCompaniesState === 'error' ? 'Could not load companies.' : ''} onRetry={() => void loadJobCompanies()} onChange={companies => change({ ...prefs, jobs: { ...j, companies } })} /></div>
          <div className="st-group st-group-padded"><SettingsPicker label="Roles" placeholder="Choose roles" values={j.roles} options={ROLE_OPTIONS} onChange={roles => change({ ...prefs, jobs: { ...j, roles } })} /></div>
        </div>
        <p className="st-note st-note-tight">Companies come from your Matching jobs (last 30 days). A role matches when the job title contains it; FDE also matches “Forward Deployed”.</p>
        <div className="st-cols">
          <div className="st-group st-group-padded"><label className="st-field"><span>Combine your lists</span><select aria-label="Combine your lists" value={j.match} onChange={e => change({ ...prefs, jobs: { ...j, match: e.target.value as 'any' | 'all' } })}><option value="any">Any followed company OR role</option><option value="all">Followed roles AT followed companies</option></select><small>Empty lists don't restrict matches. Leave both empty to follow all new jobs.</small></label></div>
          <div className="st-group st-group-padded"><label className="st-field"><span>Minimum new jobs per alert</span><input aria-label="Minimum new jobs per alert" type="number" min={1} max={1000} value={j.minimum} onChange={e => change({ ...prefs, jobs: { ...j, minimum: Number(e.target.value) } })} /><small>New jobs add up until this number. Duplicate postings don't count again.</small></label></div>
        </div>
        <div className="st-example"><span>NOTIFICATION PREVIEW</span><b>{j.minimum} new{j.roles.length === 1 && (!j.companies.length || j.match === 'all') ? ` ${j.roles[0]}` : ''} jobs</b><p>New opportunities from companies you follow. Tap to view the exact job list. Monitoring starts after you enable or change an alert; existing jobs won't trigger one.</p></div>
      </>}
      {section === 'network-alerts' && <>
        <div className="st-group"><SettingToggle label="Jobs from my network" hint="Automatically follow the employers of active people in My network." checked={prefs.networkJobs.enabled} onChange={enabled => change({ ...prefs, networkJobs: { ...prefs.networkJobs, enabled } })} /></div>
        <div className="st-cols">
          <div className="st-group st-group-padded"><h3>Companies from your people</h3><p className="st-hint">Follows the company details in Network. Archived people and separate event-map lists are excluded.</p>
            {companiesLoading ? <p className="st-note" role="status">Loading network companies…</p> : companiesError ? <p className="st-error" role="alert">{companiesError}</p> : companies.length ? <ul className="st-network-companies">{companies.map(c => <li key={c.name}><b>{c.name}</b><span>{c.connections} {c.connections === 1 ? 'connection' : 'connections'}</span></li>)}</ul> : <p className="st-note">No companies yet. Add company details to the people in My network to start following their jobs.</p>}
            <div className="st-network-actions"><a href="/network">Manage people in Network ↗</a><button type="button" className="st-secondary" disabled={companiesLoading} onClick={() => void loadCompanies()}>Refresh companies</button></div>
          </div>
          <div className="st-col">
            <div className="st-group st-group-padded"><label className="st-field"><span>New network jobs per alert</span><input aria-label="New network jobs per alert" type="number" min={1} max={1000} value={prefs.networkJobs.minimum} onChange={e => change({ ...prefs, networkJobs: { ...prefs.networkJobs, minimum: Number(e.target.value) } })} /><small>All roles at these companies. Separate from your company/role filters. Quiet hours still apply.</small></label></div>
            <div className="st-example"><span>NOTIFICATION PREVIEW</span><b>3 new jobs in your network</b><p>You have connections at these companies. Tap to view the jobs.</p></div><p className="st-note">Starts with new postings after monitoring begins. The company list updates automatically as your network changes.</p>
          </div>
        </div>
      </>}
      {section === 'reminders' && <>
        <div className="st-group"><SettingToggle label="Remind me to apply" hint="A gentle prompt to make progress on your next application." checked={r.enabled} onChange={enabled => change({ ...prefs, reminders: { ...r, enabled } })} /><SettingToggle label="Stop when I reach my daily goal" hint="No more application reminders once today's goal is complete." checked={r.belowGoalOnly} onChange={belowGoalOnly => change({ ...prefs, reminders: { ...r, belowGoalOnly } })} /></div>
        <div className="st-cols">
          <div className="st-group st-group-padded"><label className="st-field"><span>Remind me every</span><select aria-label="Remind me every" value={r.everyHours} onChange={e => change({ ...prefs, reminders: { ...r, everyHours: +e.target.value } })}>{Array.from({ length: 12 }, (_, i) => i + 1).map(h => <option key={h} value={h}>{h} {h === 1 ? 'hour' : 'hours'}</option>)}</select></label><div className="st-fields"><HourSelect label="Start at" value={r.start} onChange={start => change({ ...prefs, reminders: { ...r, start } })} /><HourSelect label="Stop before" value={r.end} end onChange={end => change({ ...prefs, reminders: { ...r, end } })} /></div><p className="st-note">{q.timeZone.replace(/_/g, ' ')} · Quiet hours also apply. Missed reminders aren't sent hours later.</p></div>
          <div className="st-example st-example-side"><span>NOTIFICATION PREVIEW</span><b>A little progress goes a long way</b><p>7 of 15 applications today. Ready to find your next opportunity?</p></div>
        </div>
      </>}
    </fieldset>
    </div>
    <div className="st-save-bar"><span role="status">{!loaded ? error ? 'Settings unavailable' : 'Loading settings…' : saving ? 'Saving…' : dirty ? 'You have unsaved changes' : saved ? 'Changes saved' : 'Your preferences sync across devices'}</span><button type="button" className="st-primary" disabled={!loaded || !dirty || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save changes'}</button></div>
  </div>;
}
