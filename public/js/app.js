import { html, render, S, useStore, loadHome, Layers, Link, Icon, Avatar, Empty, pop, Opt, emit, go, save, ask, useEffect } from './lib.js';
import { BoardPage } from './board.js';
import { MyWork, Inbox, Team, Dashboard, Trash, Settings, newBoard, workspaceMenu, newDashboard, openSearch, openInvite, signOut } from './pages.js';
import { Setup, Login, Forgot, Reset, Invite, PublicForm } from './auth.js';

const PAGES = { undefined: MyWork, board: BoardPage, inbox: Inbox, team: Team, dashboard: Dashboard, trash: Trash, settings: Settings };
const Nav = ({ to, icon, children, badge }) => html`<${Link} to=${to} class="nav" aria-current=${location.pathname === to || (to !== '/' && location.pathname.startsWith(to + '/')) ? 'page' : undefined}><${Icon} n=${icon} /><span class="grow">${children}</span>${badge > 0 && html`<span class="badge">${badge > 99 ? '99+' : badge}</span>`}<//>`;
function Side() {
  const maker = ['admin', 'member'].includes(S.me.role), b = (x) => html`<${Nav} key=${x.id} to=${`/board/${x.id}`} icon=${x.privacy === 'private' ? 'lock' : 'board'}>${x.name}<//>`, fav = S.boards.filter((x) => S.favorites.includes(x.id));
  return html`<aside class="side ${S.nav ? 'open' : ''}"><div class="side-top"><${Link} to="/" class="wordmark"><img src="/icon.svg" width="26" height="26" alt="" />${S.app.name}<//></div>
    <nav aria-label="Main"><button class="nav" onClick=${openSearch}><${Icon} n="search" /><span class="grow">Search</span><kbd>⌘K</kbd></button><${Nav} to="/" icon="work">My work<//><${Nav} to="/inbox" icon="bell" badge=${S.unread}>Inbox<//><${Nav} to="/team" icon="team">Team<//>
    ${fav.length > 0 && html`<h2>Favourites</h2>${fav.map(b)}`}
    ${S.me.role !== 'guest' && (S.dashboards.length > 0 || maker) && html`<h2>Dashboards${maker && html`<button class="icon-btn tiny" aria-label="New dashboard" onClick=${newDashboard}><${Icon} n="plus" s=${14} /></button>`}</h2>${S.dashboards.map((d) => html`<${Nav} key=${d.id} to=${`/dashboard/${d.id}`} icon="chart">${d.name}<//>`)}`}
    ${S.workspaces.map((w) => html`<section key=${w.id}><h2><i class="dot" style=${{ '--c': w.color }} /><span class="grow">${w.name}</span>${maker && html`<button class="icon-btn tiny" aria-label=${`Options for ${w.name}`} onClick=${(e) => workspaceMenu(e, w)}><${Icon} n="more" s=${14} /></button><button class="icon-btn tiny" aria-label=${`New board in ${w.name}`} onClick=${() => newBoard(w.id)}><${Icon} n="plus" s=${14} /></button>`}</h2>${S.boards.filter((x) => x.workspace_id === w.id).map(b)}</section>`)}
    ${maker && html`<button class="nav quiet" onClick=${async () => { const n = await ask('New workspace', 'Workspace name', '', 'Create'); if (n) save('POST', '/workspaces', { name: n }); }}><${Icon} n="plus" /><span>New workspace</span></button>`}</nav>
    <div class="side-foot">${maker && html`<button class="btn on-dark" onClick=${openInvite}><${Icon} n="team" /> Invite people</button>`}<button class="nav" onClick=${(e) => pop(e, (close) => html`<div class="opts"><${Opt} icon="gear" onClick=${() => { close(); go('/settings'); }}>Settings<//>${S.me.role !== 'viewer' && html`<${Opt} icon="trash" onClick=${() => { close(); go('/trash'); }}>Trash and archive<//>`}<${Opt} onClick=${signOut}>Sign out<//></div>`)}><${Avatar} u=${S.me} /><span class="grow">${S.me.name}</span><${Icon} n="more" /></button></div></aside>`;
}
function App() {
  useStore();
  useEffect(() => { const k = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && S.me) { e.preventDefault(); if (!S.layers.length) openSearch(); } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const at = S.route[0];
  if (at === 'f') return html`<${PublicForm} /><${Layers} />`;
  if (!S.ready) return html`<div class="loading">Loading…</div>`;
  if (S.fatal && !S.me) return html`<${Empty} title="Can't open the app"><p>${S.fatal}</p><button class="btn" onClick=${() => location.reload()}>Try again</button><//>`;
  if (at === 'invite') return html`<${Invite} /><${Layers} />`;
  if (at === 'reset') return html`<${Reset} /><${Layers} />`;
  if (!S.me) return html`${S.setup ? html`<${Setup} />` : at === 'forgot' ? html`<${Forgot} />` : html`<${Login} />`}<${Layers} />`;
  const P = PAGES[at] || (() => html`<${Empty} title="Page not found"><${Link} class="btn" to="/">Go to My work<//><//>`);
  return html`<div class="shell"><${Side} />${S.nav && html`<div class="side-shade" onClick=${() => { S.nav = false; emit(); }} />`}<main><button class="icon-btn menu-btn" aria-label="Open menu" onClick=${() => { S.nav = true; emit(); }}><${Icon} n="menu" s=${20} /></button><${P} key=${at === 'dashboard' ? S.route[1] : at} /></main></div><${Layers} />`;
}
render(html`<${App} />`, document.getElementById('app'));
loadHome();
