// Parse what a job description actually asks for. Background and benefits never enter the score.
// Ambiguous prose is retained as an unparsed requirement rather than silently becoming a match.

// Preserve list/paragraph boundaries before decoding saved HTML and entities.
export function normalizeJobDescription(text) {
  const entities = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', hellip: '…' };
  return String(text || "")
    .replace(/<!--[\s\S]*?-->|<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, " ")
    .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|h[1-6]|section)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|nbsp|quot|apos|lt|gt|ndash|mdash|lsquo|rsquo|ldquo|rdquo|bull|hellip);/gi, (raw, key) => {
      if (key[0] !== '#') return entities[key.toLowerCase()] || raw;
      const hex = key[1].toLowerCase() === 'x';
      const code = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : raw;
    });
}

const BACKGROUND = /^(?:about(?: us| the | our| \w+)?|who we are|company|our mission|benefits|job benefits|perks|compensation|salary|base salary|actual compensation|equal opportunity|committed to equal opportunities|eeo|what we offer|what's in it for you|why join|privacy|our culture|how we work|our approach|important note|you want to know more|a quick note about the process|a note on ai|health and wellbeing|growth and future|community|you belong here|usa-based roles only|canada-based roles only|why your work matters|a day in the life)/i;
const REQUIRED = /^(?:required skills?(?: and experience)?|required (?:qualifications?|expertise)|requirements?|job requirements?|basic requirements?|qualifications?|job qualifications?|candidate background\s*(?:&|and)\s*qualifications?|pre[- ]requisite qualifications?|what qualifications you will need|minimum qualifications?|must[- ]haves?(?: skills?)?|mandatory (?:skills?|qualifications?)|core mandatory skills?|position requirements?|top \d+ qualifications?|skills sought|key skills|technical skills?|skill set|knowledge,? skills,? and\/?or abilities required|skills you(?:'ll| will) need (?:to bring|to be successful)|skills that will differentiate your candidacy|your skills and experience|your expertise|you must have|you have|we're excited about you because you have|we're excited about you because|to thrive in this role,? you have|what we (?:value|require)|we look for|who you might be|who we're looking for|what skills and experience do you need|what does it take to be successful|the ideal candidate|you may be a (?:good )?fit if|you might be a good fit if you|what you(?:'ll| will) need|what you(?:'ll| will) bring(?: to the team)?|what we(?:'re| are) looking for|what we look for|what you bring|who you are|basic qualifications?|additional considerations|you might thrive in this role|experience we value|mindset we value|is it you we're looking for|about you|you likely)/i;
const PREFERRED = /^(?:preferred (?:qualifications?|skills?|experience)|secondary\s*\/\s*preferred skills?|desired experience|ideal experience|additional desired experience|bonus skills and attributes|how you stand out|even better|strong candidates may have|nice[- ]to[- ]haves?|bonus points(?: for)?|bonus|preferred|desirable|what sets you apart)$/i;
const RESPONSIBILITIES = /^(?:essential (?:functions?|duties)|core job functions?|job duties?|day[- ]to[- ]day tasks?|role and responsibilities?|roles and responsibilities?|job responsibilities?|key job responsibilities?|key responsibilities?|your core responsibilities?|responsibilities?|a typical day|the impact you'll make|the difference you will make|you will|what you'll achieve|what you'll be responsible for|what you'll be working on|you're excited about this opportunity because you will|what will you be doing|what will you do in this role|what does the day[- ]to[- ]day look like|here's a taste of the problems we're solving|as a .+ you will|in this role,? you (?:will|can expect to)|in your day[- ]to[- ]day,? you will|how your work moves the mission forward|what you(?:'ll| will) (?:do|be doing)|what you can expect|what success looks like|as an early engineer|role overview|duties|your impact|what you will build)/i;
const MARK_REQUIRED = /\b(?:required|must have|minimum|need to have|essential)\b/i;
const DEGREE = /\b(?:associate(?:'s)?|bachelor(?:'s)?|master(?:'s)?|ph\.?d\.?|doctorate|BS|BA|MS|MA|BTech)\b[^\n.;]{0,90}/gi;
// Each level word on its own (the DEGREE match above runs on into the words after it, so it cannot tell "Bachelor's, Master's, or PhD" apart).
const LEVEL_WORD = /\b(?:associate(?:'s)?|bachelor(?:'s)?|master(?:'s)?|ph\.?d\.?|doctorate|BS|BA|MS|MA|BTech)\b/gi;
const YEARS = /\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi;
const CERT = /\b(?:certification|certified|certificate)\b[^\n.;]{0,70}/gi;

export function termRegex(term, config = null) {
  const esc = String(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sensitive = config?.scoring?.job_match?.case_sensitive_terms?.includes(term);
  return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, sensitive ? "" : "i");
}

export function phrase(text, term, config = null) {
  return termRegex(term, config).test(String(text));
}

function clean(line) {
  return line.replace(/[’‘]/g, "'").replace(/\\([+&#.*-])/g, "$1").replace(/^\s*(?:[-•*]|\d+[.)])\s*/, "")
    .replace(/^\s*#{1,6}\s*/, "").replace(/^\*+|\*+$/g, "").replace(/^[^A-Za-z0-9]+/, "").replace(/\s+/g, " ").trim().replace(/\*+$/, "").trim();
}

function sectionOf(line) {
  const s = line.split(":", 1)[0].replace(/^\d+[.)]\s*/, "").replace(/[:\s.]+$/, "").trim();
  const parenthetical = s.match(/\((requirements?|qualifications?|responsibilities?)\)$/i);
  if (parenthetical) return /^responsibilities?$/i.test(parenthetical[1]) ? "responsibilities" : "required";
  if (/^the responsibilities of this position include\b/i.test(s)) return "responsibilities";
  if (/^to select this job .+\bmust have\b/i.test(s)) return "required";
  if (s.length > 80) return null;
  if (/^qualities that will help you thrive in this role/i.test(s)) return "required";
  if (/^you likely\b/i.test(s) && !/^you likely$/i.test(s)) return null;
  if (REQUIRED.test(s)) return "required";
  if (PREFERRED.test(s)) return "preferred";
  if (RESPONSIBILITIES.test(s)) return "responsibilities";
  if (BACKGROUND.test(s)) return "background";
  return null;
}

// Unknown capitalized words count as asked-for skills only after these cues (unchanged); the wider list cue below only
// decides which listed items are reported as not scored.
const CUE = /\b(?:experience with|experience in|proficiency in|skills in|knowledge of|familiarity with|tools such as|frameworks such as|using|including)\b/i;
const LIST_CUE = /\b(?:experience with|experience in|proficiency in|skills in|knowledge of|familiarity with|understanding of|exposure to|tools such as|frameworks such as|using|including)\b/i;
const spellingCache = new WeakMap();
function knownSpellings(config) {
  if (!spellingCache.has(config.skills)) spellingCache.set(config.skills, new Set(Object.entries(config.skills).flatMap(([name, s]) => [name, ...(s.variants || [])]).map((t) => String(t).toLowerCase())));
  return spellingCache.get(config.skills);
}

// Listed items on a qualification line that no dictionary skill covers ("APIs, data pipelines, and X"): shown as not
// scored instead of silently dropped. Only the list after a cue ("familiarity with", "exposure to") is read, and generic
// tails ("similar frameworks", "software development principles") are left out.
const GENERIC_ITEM = /^(?:similar|other|related|equivalent|comparable|etc|various|modern|relevant|e\.?g|i\.?e)\b|\b(?:principles|concepts|skills|abilities|mindset|attitude|fundamentals|best practices|frameworks|tools|platforms|technologies|languages)$|\b(?:experience|training|certifications?|licensure|degree|years?)\b|[\d$]|^(?:design|development|testing|transformation|implementation|deployment|maintenance|support|operations|analysis|research|documentation|management)$/i;
function unscoredItems(line, hits, config) {
  const cue = LIST_CUE.exec(line);
  if (!cue) return [];
  const from = cue.index + cue[0].length;
  const out = [];
  const re = /[^,;()]+/g;
  const tail = line.slice(from).replace(/\s+(?:is|are) (?:a )?plus\b.*$/i, "");
  for (const m of tail.matchAll(re)) {
    const at = from + m.index;
    const item = m[0].replace(/^\s*(?:and|or|and\/or)\s+/i, "").replace(/\s*(?:and|or|and\/or)\s*$/i, "").replace(/[.:]+\s*$/, "").trim();
    const words = item.split(/\s+/).filter(Boolean);
    if (!item || !/[a-z]/i.test(item) || words.length > 4 || GENERIC_ITEM.test(item) || knownSpellings(config).has(item.toLowerCase())) continue;
    if (hits.some((h) => h.at < at + m[0].length && h.at + h.spelling.length > at)) continue;
    out.push(item);
  }
  return out;
}

// "Entry-level", "new grad", "recent graduates", "early career", "0-2 years": the posting is aimed at people starting out.
const ENTRY_LEVEL = /\b(?:entry[- ]level|new[- ]grad(?:uate)?s?|recent (?:college |university )?graduates?|early[- ]career|0\s*(?:-|–|—|to)\s*[12]\s*\+?\s*(?:years?|yrs?))\b/i;

function skillHits(text, config) {
  const hits = [];
  for (const [name, cfg] of Object.entries(config.skills)) {
    const spellings = [name, ...(cfg.variants || [])];
    let at = Infinity;
    let found = null;
    for (const s of spellings) {
      const m = String(text).match(termRegex(s, config));
      if (m && m.index < at) [at, found] = [m.index, m[0]];
    }
    if (found) hits.push({ name, at, spelling: found });
  }
  // A long recognized name absorbs shorter nested ones (e.g. Kubernetes security).
  const known = hits.sort((a, b) => a.at - b.at || b.spelling.length - a.spelling.length)
    .filter((h, _, a) => !a.some((other) => other !== h && other.at <= h.at && other.at + other.spelling.length >= h.at + h.spelling.length && other.spelling.length > h.spelling.length));
  const stop = new Set(config.scoring.job_match.unknown_skill_stopwords);
  const cue = CUE.exec(text);
  // A capitalized word that is already a known spelling ("Large Language Models (LLMs)") is that skill, not a new
  // unknown one: it never becomes a second requirement for the same skill.
  const spelled = knownSpellings(config);
  const unknown = cue
    ? [...String(text).matchAll(/\b[A-Z][A-Za-z0-9+#.]{2,}\b/g)]
    .filter((m) => m.index > cue.index && !stop.has(m[0]) && !spelled.has(m[0].toLowerCase()) && !known.some((k) => m.index >= k.at && m.index + m[0].length <= k.at + k.spelling.length))
    .map((m) => ({ name: m[0], at: m.index, spelling: m[0], unknown: true })) : [];
  return [...known, ...unknown].sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
}

function extractAlternatives(line, hits) {
  const groups = [];
  const commaOrList = /,\s*or\s+(?:[A-Za-z][\w.-]*\s*)?/i.test(line);
  // "one or more of C++, C#, Go", "such as Go or Python (or Java, Rust)", "e.g. Redis, Cassandra": any one will do.
  const anyOf = /\b(?:one or more|at least one|any (?:one )?of|one of|such as|e\.g\.?|for example|like|or (?:similar|equivalent|other|another|comparable))\b|\(\s*or\b/i.test(line);
  for (const h of hits) {
    const last = groups.at(-1);
    const prev = last?.at(-1);
    const between = prev && line.slice(prev.at + prev.spelling.length, h.at);
    if (last && (/^(?:\s*\/\s*|\s*,?\s*or\s+)$/i.test(between) || (commaOrList && /^\s*,\s*$/.test(between))
      || (anyOf && /^[\s,()]*(?:(?:or|and)\s+)?[\s,()]*$/i.test(between)))) last.push(h);
    else groups.push([h]);
  }
  return groups.map((g) => [...new Set(g.map((h) => h.name))]);
}

export function parseJobDescription(text, config) {
  const lines = normalizeJobDescription(text).split(/\r?\n/).map((raw) => ({ text: clean(raw), bullet: /^\s*(?:[-•*]|\d+[.)])\s+/.test(raw) })).filter((x) => x.text);
  const first = lines[0]?.text || "";
  const title = /^job title\s*:/i.test(first) ? first.replace(/^job title\s*:\s*/i, "")
    : first.length <= config.scoring.job_match.jd_parser.max_title_chars && !/[.!?]$/.test(first) && !/^(?:we |our |the |description|location|employment type|work arrangement)\b/i.test(first) && !sectionOf(first) ? first : null;
  const parsed = { title, required: [], preferred: [], responsibilities: [], domains: [], years: null, degree: null, certifications: [], potential_knockouts: [], unparsed: [], unscored: [], entry_level: null };
  if (title && ENTRY_LEVEL.test(title)) parsed.entry_level = { source: title };
  let section = "background";
  const seen = new Set();
  const degreeCandidates = [], yearCandidates = [];
  const relevant = [];
  const qualifications = [];
  for (let i = title ? 1 : 0; i < lines.length; i++) {
    let { text: line, bullet } = lines[i];
    const heading = sectionOf(line);
    if (!bullet && heading && (line.includes(":") || line.length < config.scoring.job_match.jd_parser.max_heading_chars)) {
      section = heading;
      const colon = line.indexOf(":");
      // Prefix headings also match sentences such as "You have Python experience".
      // Only discard a heading when it carries no recognized skill.
      if (colon >= 0 && line.slice(colon + 1).trim()) line = line.slice(colon + 1).trim();
      else if (!skillHits(line, config).some(h => !h.unknown)) continue;
    }
    if (/\b(?:equal opportunity employer|base salary|actual compensation|competitive compensation|benefits program|benefit offerings|sign-on payments|pay transparency notice)\b/i.test(line)) { section = "background"; continue; }
    // Some postings have no section headings. Only explicit qualification bullets
    // are safe to classify there; prose about the employer stays background.
    if (section === "background" && /^(?:must have|minimum|experience (?:in|with|working)|proficien(?:cy|t)|knowledge of|familiarity with|strong (?:skills|knowledge|experience)|bachelor|master|ph\.?d|\d+\+? years?)\b/i.test(line)) section = "required";
    if (section === "background") continue;
    relevant.push(line);
    const kind = /^(?:preferred|nice to have|bonus)\b/i.test(line) || /\b(?:is a plus|a bonus)\b/i.test(line) ? "preferred" : MARK_REQUIRED.test(line) ? "required" : section;
    const target = kind === "preferred" || kind === "required" ? kind : null;
    // Benefits and pay lines ("401(k) with employer match", "medical, dental and vision") hold no requirements.
    if (target && /\b(?:401\(?k\)?|medical,? dental|dental and vision|paid time off|\bPTO\b|parental leave|retirement plan|health insurance|salary range|base salary|compensation range|equity package|employer match)\b/i.test(line)) continue;
    if (target) {
      qualifications.push(line);
      if (!parsed.entry_level && ENTRY_LEVEL.test(line)) parsed.entry_level = { source: line };
      const hits = skillHits(line, config);
      const groups = extractAlternatives(line, hits);
      if (groups.length) for (const item of unscoredItems(line, hits, config)) if (!parsed.unscored.some((u) => u.toLowerCase() === item.toLowerCase())) parsed.unscored.push(item);
      for (const alternatives of groups) {
        const itemKind = target === "required" && alternatives.some((name) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+preferred`, "i").test(line)) ? "preferred" : target;
        const id = `${itemKind}:${alternatives.join("|")}`;
        if (!seen.has(id)) { parsed[itemKind].push({ label: alternatives.join(" / "), alternatives, source: line }); seen.add(id); }
      }
      if (!groups.length && !/\b(?:associate|bachelor|master|ph\.?d|doctorate|BS|BA|MS|MA|BTech|\d+\s*\+?\s*years?|certification|certified|certificate)\b/i.test(line)) parsed.unparsed.push({ classification: target, source: line });
      // Degree: a line that offers a choice ("Bachelor's, Master's, or PhD", "Master's or PhD", "PhD or equivalent experience", "Advanced degree")
      // asks for the LOWEST level it names; a line naming one level asks for that. Several lines: the highest REQUIRED one wins (below).
      const levelOf = (t) => (/ph\.?d\.?|doctorate/i.test(t) ? "phd" : /master|\bMS\b|\bMA\b|advanced degree/i.test(t) ? "master" : /bachelor|\bBS\b|\bBA\b|BTech/i.test(t) ? "bachelor" : "associate");
      const hasDegree = DEGREE.test(line); DEGREE.lastIndex = 0;
      const found = hasDegree ? [...line.matchAll(LEVEL_WORD)].map((m) => levelOf(m[0])) : [];
      if (/advanced degree/i.test(line) && !found.length) found.push("master");
      // "8+ years of experience OR 4+ years with a PhD": the degree is one way in, not a requirement.
      const alternativeToYears = /\bor\b/i.test(line) && /\b\d{1,2}\s*\+?\s*(?:years?|yrs?)\b/i.test(line);
      if (found.length && !alternativeToYears) {
        const rank = config.scoring.job_match.education.degree_levels;
        const choice = /\bor\b|\//i.test(line) || /equivalent/i.test(line);
        const level = found.reduce((a, b) => (choice ? (rank[b] < rank[a] ? b : a) : (rank[b] > rank[a] ? b : a)));
        degreeCandidates.push({ level, source: line, classification: target, equivalent_experience: /equivalent (?:practical |work |relevant |research )?experience/i.test(line) });
      }
      // Years: "2-8 years" asks for 2; "8+ years OR 4+ years with a PhD" asks for the smaller; several different asks on one line: the larger.
      // A single range also keeps its top ("0-2 years" -> maximum 2): only shown as a heads-up, never scored.
      const asks = [], ranges = [];
      let rest = line;
      for (const m of line.matchAll(/\b(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi)) { asks.push(Number(m[1])); ranges.push(Number(m[2])); rest = rest.replace(m[0], " "); }
      for (const m of rest.matchAll(YEARS)) asks.push(Number(m[1]));
      const maximum = ranges.length === 1 && asks.length === 1 && ranges[0] > asks[0] ? ranges[0] : null;
      if (asks.length) yearCandidates.push({ minimum: /\bor\b/i.test(line) ? Math.min(...asks) : Math.max(...asks), ...(maximum != null && { maximum }), source: line, classification: target });
      for (const m of line.matchAll(CERT)) parsed.certifications.push({ text: m[0], source: line, classification: target });
    }
    if (section === "responsibilities") {
      parsed.responsibilities.push(line);
      // Technologies explicitly used in the work are requirements too. Employer
      // background, benefits and unknown capitalized words never enter here.
      if (!target) for (const alternatives of extractAlternatives(line, skillHits(line, config).filter(h => !h.unknown))) {
        const id = `required:${alternatives.join("|")}`;
        if (!seen.has(id)) { parsed.required.push({ label: alternatives.join(" / "), alternatives, source: line }); seen.add(id); }
      }
    }
  }
  // Repeated lists must not multiply the same requirement. A required ask wins
  // over a preferred repetition; an independently required skill also satisfies
  // a redundant any-of group without creating an extra scored row.
  const canonical = items => items.filter((item, i) => !items.some((other, j) => j !== i
    && other.alternatives.every(a => item.alternatives.includes(a))
    && (other.alternatives.length < item.alternatives.length || j < i)));
  parsed.required = canonical(parsed.required);
  parsed.preferred = canonical(parsed.preferred).filter(item => !parsed.required.some(other => other.alternatives.every(a => item.alternatives.includes(a))));
  // A required line beats a preferred one; among required lines (or, if there are none, among preferred ones) the highest ask wins.
  const pickBest = (list, key) => { const req = list.filter((c) => c.classification !== "preferred"); const pool = req.length ? req : list; return pool.reduce((a, b) => (key(b) > key(a) ? b : a), pool[0]); };
  if (degreeCandidates.length) parsed.degree = pickBest(degreeCandidates, (c) => config.scoring.job_match.education.degree_levels[c.level]);
  if (yearCandidates.length) parsed.years = pickBest(yearCandidates, (c) => c.minimum);
  for (const [id, item] of Object.entries(config.responsibilities)) {
    const source = [...parsed.responsibilities, ...qualifications].find((line) => item.terms.some((term) => phrase(line, term)));
    if (source) (parsed.responsibility_concepts ??= []).push({ id, label: item.label, source });
  }
  parsed.responsibility_concepts ??= [];
  for (const [id, item] of Object.entries(config.domains)) {
    const source = relevant.find((line) => item.terms.some((term) => phrase(line, term)));
    if (source) parsed.domains.push({ id, label: item.label, source });
  }
  if (relevant.some((line) => /\b(?:citizenship|security clearance|visa sponsorship|work authorization|legally authorized|without employer sponsorship|no sponsorship)\b/i.test(line))) parsed.potential_knockouts.push({ type: "authorization", status: "unknown", source: "Requirements mention authorization or clearance; candidate settings are not supplied" });
  if (relevant.some((line) => /\b(?:onsite|on-site|hybrid|relocat(?:e|ion))\b/i.test(line))) parsed.potential_knockouts.push({ type: "location", status: "unknown", source: "Requirements mention location or attendance; candidate settings are not supplied" });
  if (/\bexport control\b/i.test(text)) parsed.potential_knockouts.push({ type: "export_control", status: "unknown", source: "JD mentions export control; eligibility needs manual review" });
  return parsed;
}
