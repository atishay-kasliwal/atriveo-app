import { useEffect, useState, type ReactNode } from 'react';
import './settings.css';
interface AlertJob { job_url: string; company: string; title: string }
export default function JobAlertsPage({ header }: { header?: ReactNode }) {
  const [network, setNetwork] = useState(false);
  const [jobs, setJobs] = useState<AlertJob[]>([]), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('batch') || '';
    const controller = new AbortController();
    void fetch(`/api/push/batch?id=${encodeURIComponent(id)}`, { credentials: 'include', cache: 'no-store', signal: controller.signal }).then(async res => {
      const data = await res.json(); if (!res.ok) throw Error(data.error || 'Could not load this alert');
      setNetwork(data.source === 'network_jobs');
      setJobs(data.jobs.filter((j: AlertJob) => /^https?:\/\//.test(j.job_url)));
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);
  return <div className="rv-page st-page">{header}<main className="st-main"><div className="st-panel-heading"><h1>{network ? 'Jobs from your network' : 'New opportunities'}</h1><p>The jobs included in your notification.</p></div>{loading && <p role="status">Loading jobs…</p>}{error && <p role="alert">{error}</p>}{!loading && !error && <><p className="st-hint">{jobs.length} new jobs</p><div className="st-group">{jobs.map(j => <div className="st-setting-row" key={j.job_url}><span><b>{j.title}</b><small>{j.company}</small></span><a className="st-secondary" href={j.job_url} target="_blank" rel="noopener noreferrer">View job ↗</a></div>)}</div></>}{network && <p><a href="/network">See your people in Network ↗</a></p>}<a href={network ? '/settings#network-alerts' : '/settings#job-alerts'}>Manage job alerts</a></main></div>;
}
