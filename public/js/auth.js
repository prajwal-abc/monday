import { html, S, api, go, loadHome, Link, useState, useEffect, emit } from './lib.js';

const Shell = ({ title, sub, children }) => html`<main class="gate"><div class="gate-card"><p class="wordmark"><img src="/icon.svg" width="28" height="28" alt="" />${S.app?.name || 'Worktable'}</p><h1>${title}</h1>${sub && html`<p class="muted">${sub}</p>`}${children}</div></main>`;
function useForm(send) {
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  return { err: err && html`<p class="late" role="alert">${err}</p>`, busy, submit: async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await send(Object.fromEntries(new FormData(e.target)), e.target); } catch (x) { setErr(x.message); } setBusy(false); } };
}
const enter = async (to = '/') => { await loadHome(); go(to, { replace: true }); };
const Field = ({ label, ...p }) => html`<label class="field"><span>${label}</span><input required ...${p} /></label>`;

export function Setup() {
  const f = useForm(async (d) => { const r = await api('POST', '/auth/setup', { ...d, samples: !!d.samples }); await enter(`/board/${r.board}`); });
  return html`<${Shell} title="Set up your team" sub="Create the first account. It will be the admin, and you can invite everyone else next."><form class="stack" onSubmit=${f.submit}>${S.needCode && html`<${Field} label="Setup code" name="code" />`}<${Field} label="Team or company name" name="team" maxlength="60" /><${Field} label="Your name" name="name" autocomplete="name" maxlength="80" /><${Field} label="Email" name="email" type="email" autocomplete="email" /><${Field} label="Password (8 characters or more)" name="password" type="password" minlength="8" autocomplete="new-password" /><label class="check"><input type="checkbox" name="samples" defaultChecked /> Start with an example board</label>${f.err}<button class="btn primary big" disabled=${f.busy}>Create account</button></form><//>`;
}
export function Login() {
  const f = useForm(async (d) => { await api('POST', '/auth/login', d); await enter(location.pathname === '/login' ? '/' : location.pathname + location.search); });
  return html`<${Shell} title="Sign in"><form class="stack" onSubmit=${f.submit}><${Field} label="Email" name="email" type="email" autocomplete="email" /><${Field} label="Password" name="password" type="password" autocomplete="current-password" />${f.err}<button class="btn primary big" disabled=${f.busy}>Sign in</button><${Link} to="/forgot">Forgot your password?<//></form><//>`;
}
export function Forgot() {
  const [sent, set] = useState(null), f = useForm(async (d) => set(await api('POST', '/auth/forgot', d)));
  return html`<${Shell} title="Reset your password">${sent ? html`<p>${sent.mail ? 'If that address has an account, a reset link is on its way.' : "This app can't send email yet. Ask an admin to create a reset link for you from the Team page."}</p>` : html`<form class="stack" onSubmit=${f.submit}><${Field} label="Email" name="email" type="email" autocomplete="email" />${f.err}<button class="btn primary big" disabled=${f.busy}>Send reset link</button></form>`}<${Link} to="/">Back to sign in<//><//>`;
}
export function Reset() {
  const f = useForm(async (d) => { await api('POST', '/auth/reset', { ...d, token: S.route[1] }); await enter(); });
  return html`<${Shell} title="Choose a new password"><form class="stack" onSubmit=${f.submit}><${Field} label="New password (8 characters or more)" name="password" type="password" minlength="8" autocomplete="new-password" />${f.err}<button class="btn primary big" disabled=${f.busy}>Save and sign in</button></form><//>`;
}
export function Invite() {
  const [i, set] = useState(null), [bad, setBad] = useState(''), token = S.route[1];
  useEffect(() => { api('GET', `/invite/${token}`).then(set).catch((e) => setBad(e.message)); }, []);
  const f = useForm(async (d) => { const r = await api('POST', `/invite/${token}`, d); await enter(r.board ? `/board/${r.board}` : '/'); });
  if (bad) return html`<${Shell} title="This invitation can't be used" sub="It may have expired, been replaced by a newer one, or been used already. Ask for a new invitation."><${Link} class="btn" to="/">Go to sign in<//><//>`;
  if (!i) return html`<${Shell} title="Opening invitation…" />`;
  return html`<${Shell} title=${`Join ${i.team}`} sub=${`${i.by || 'A teammate'} invited ${i.email}.`}><form class="stack" onSubmit=${f.submit}><${Field} label="Your name" name="name" autocomplete="name" maxlength="80" /><${Field} label="Choose a password (8 characters or more)" name="password" type="password" minlength="8" autocomplete="new-password" />${f.err}<button class="btn primary big" disabled=${f.busy}>Join the team</button></form><//>`;
}
export function PublicForm() {
  const token = S.route[1], [d, set] = useState(null), [bad, setBad] = useState(''), [sent, setSent] = useState(false), [tags, setTags] = useState({});
  useEffect(() => { api('GET', `/form/${token}`).then((x) => { set(x); document.title = x.title; }).catch((e) => setBad(e.message)); }, []);
  const f = useForm(async (v) => { const vals = {}; for (const q of d.fields) vals[q.id] = q.type === 'checkbox' ? v[q.id] === 'on' : q.type === 'tags' ? tags[q.id] || [] : v[q.id]; await api('POST', `/form/${token}`, { name: v.name, website: v.website, vals }); setSent(true); });
  if (bad) return html`<${Shell} title="Form not available" sub=${bad} />`; if (!d) return html`<${Shell} title="Loading…" />`;
  if (sent) return html`<${Shell} title="Thank you" sub="Your response was sent."><button class="btn" onClick=${() => { setSent(false); setTags({}); }}>Send another</button><//>`;
  const ask = (q) => { const p = { name: q.id, required: q.required }; const label = q.title + (q.required ? '' : ' (optional)');
    if (q.type === 'longtext') return html`<label class="field"><span>${label}</span><textarea rows="4" ...${p}></textarea></label>`;
    if (q.type === 'status') return html`<label class="field"><span>${label}</span><select ...${p}><option value="">Choose</option>${q.labels.map((l) => html`<option value=${l.id}>${l.name}</option>`)}</select></label>`;
    if (q.type === 'rating') return html`<label class="field"><span>${label}</span><select ...${p}><option value="">Choose</option>${[5, 4, 3, 2, 1].map((n) => html`<option value=${n}>${n} of 5</option>`)}</select></label>`;
    if (q.type === 'tags') return html`<fieldset class="field"><span>${label}</span>${q.labels.map((l) => html`<label class="check"><input type="checkbox" checked=${(tags[q.id] || []).includes(l.id)} onChange=${(e) => setTags({ ...tags, [q.id]: e.target.checked ? [...(tags[q.id] || []), l.id] : tags[q.id].filter((x) => x !== l.id) })} /> ${l.name}</label>`)}</fieldset>`;
    if (q.type === 'checkbox') return html`<label class="check"><input type="checkbox" ...${p} /> ${label}</label>`;
    return html`<label class="field"><span>${label}</span><input type=${{ email: 'email', phone: 'tel', date: 'date', number: 'number' }[q.type] || 'text'} step="any" ...${p} /></label>`; };
  return html`<${Shell} title=${d.title} sub=${d.about}><form class="stack" onSubmit=${f.submit}><${Field} label=${d.nameLabel} name="name" maxlength="500" />${d.fields.map((q) => html`<div key=${q.id}>${ask(q)}</div>`)}<input class="trap" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" />${f.err}<button class="btn primary big" disabled=${f.busy}>Send</button></form><//>`;
}
