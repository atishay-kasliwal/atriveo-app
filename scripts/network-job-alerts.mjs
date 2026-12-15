import { tickJobAlerts } from './job-alerts.mjs';

export const companyKey = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Employers of visible, active My network people; a company source is a fallback, never an event or staffing label. */
export async function networkAlertCompanies(db) {
  const [people, sources] = await Promise.all([
    db.collection('network_people').find({ archived: { $ne: true }, mapOnly: { $nin: [true] } }, { projection: { company: 1, sourceId: 1, archived: 1, mapOnly: 1 } }).toArray(),
    db.collection('network_sources').find({ type: 'company' }, { projection: { name: 1, mapOnly: 1 } }).toArray(),
  ]);
  const bySource = new Map(sources.filter(s => !s.mapOnly).map(s => [String(s._id), s.name])), companies = new Map();
  for (const person of people) {
    if (person.archived || person.mapOnly) continue;
    const name = String(String(person.company || '').trim() || bySource.get(String(person.sourceId)) || '').replace(/\s+/g, ' ').trim().slice(0, 120), key = companyKey(name);
    if (!key) continue;
    if (!companies.has(key)) companies.set(key, { name, connections: 0 });
    companies.get(key).connections++;
  }
  return [...companies.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export async function tickNetworkJobAlerts(db, userId, options) {
  if (!options.preferences.networkJobs.enabled) return;
  const companies = await networkAlertCompanies(db);
  return tickJobAlerts(db, userId, { ...options, channel: 'network_jobs', rule: {
    enabled: true, companies: companies.map(c => c.name), roles: [], match: 'all', minimum: options.preferences.networkJobs.minimum,
  } });
}
