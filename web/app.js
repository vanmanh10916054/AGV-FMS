import {$, icon, option} from './ui.js';
import {groups, pages, renderPage} from './pages.js';

const emptyState = () => ({layout:null, revision:null, vehicles:[], tasks:[], traffic:{reserved:[],waiting:null}});
const sessionKey = 'agv-fms-session';
let token = sessionStorage.getItem(sessionKey) || '';
let user;
let factories = [];
let factory = '';
let route = 'overview';
let state = emptyState();
let view;
let socket;
let retry;
let toastTimer;
let scope = 0;
let pageVersion = 0;
let refreshSequence = 0;
let renderAgain = false;
let ready = false;
let online = false;
let loading = false;

for (const node of document.querySelectorAll('[data-icon]')) node.innerHTML = icon(node.dataset.icon);
$('navigation').innerHTML = groups.map(([label, items]) =>
  '<div class="nav-group"><p>'+label+'</p>'+items.map(([id,title,glyph]) =>
    '<a class="nav-link" href="#'+id+'" title="'+title+'" aria-label="'+title+'">'+icon(glyph)+'<span>'+title+'</span></a>'
  ).join('')+'</div>'
).join('');

function collapse(value) {
  $('shell').classList.toggle('collapsed',value);
  $('collapse').setAttribute('aria-expanded',String(!value));
  const label = value ? 'Mở thanh điều hướng' : 'Thu gọn thanh điều hướng';
  $('collapse').title = label;
  $('collapse').setAttribute('aria-label',label);
}
collapse(localStorage.getItem('agv-fms-sidebar') === 'collapsed');
$('collapse').onclick = () => {
  const value = !$('shell').classList.contains('collapsed');
  collapse(value);
  localStorage.setItem('agv-fms-sidebar',value ? 'collapsed' : 'expanded');
};

function notify(message, error = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.toggle('error',error);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; },4500);
}

function setConnection(kind) {
  const [label,tone] = {
    pending:['Đang kết nối','amber'], live:['Realtime','green'], retry:['Đang kết nối lại','amber'],
    blocked:['Chưa có nhà máy','gray']
  }[kind];
  $('connection').innerHTML = '<i class="dot tone-'+tone+'"></i><span>'+label+'</span>';
  $('connection').title = label;
  $('connection').setAttribute('aria-label',label);
}

class ApiError extends Error {
  constructor(status,message) { super(message); this.status = status; }
}
async function request(path, method = 'GET', body, extra = {}, response = false) {
  const headers = {...extra};
  const binary=body instanceof Blob;
  if (body !== undefined) headers['Content-Type'] = binary?'application/octet-stream':'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try {
    res = await fetch('/api'+path,{method,headers,body:binary||body===undefined?body:JSON.stringify(body)});
  } catch {
    throw new ApiError(0,'Không thể kết nối tới máy chủ.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status,data.error ?? 'Yêu cầu thất bại (HTTP '+res.status+').');
  }
  return response ? res : res.status === 204 || res.status === 201 ? null : res.json();
}
const base = code => '/f/' + encodeURIComponent(code);
function can(role = 'viewer', code = factory) {
  const grants = Object.hasOwn(user?.access ?? {},code) ? user.access[code] : [];
  return user?.factories.includes(code) && (user.systemAdmin || grants.includes('admin') ||
    (['plc_config','route_publish','plc_write'].includes(role)?grants.includes('engineer')&&grants.includes(role):grants.includes(role)||role==='viewer'));
}

function fillFactories() {
  const input = $('factory');
  input.innerHTML = factories.map(item => option(item.code,item.code + ' · ' + item.name)).join('');
  input.value = factory;
  input.disabled = !factories.length;
}

function confirmLeave() {
  return !view?.isDirty?.() || confirm('Bỏ thay đổi layout chưa lưu?');
}

function logout(message = '') {
  token = '';
  user = undefined;
  factories = [];
  factory = '';
  ready = false;
  loading = false;
  scope++;
  pageVersion++;
  stopSocket();
  view?.dispose?.();
  view = undefined;
  sessionStorage.removeItem(sessionKey);
  $('shell').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  $('signin').elements.username.focus();
}
function showError(error) {
  if (error.status === 401) logout(error.message);
  else notify(error.message,true);
}

function pageContext() {
  const code = factory;
  const run = action => Promise.resolve().then(action).catch(showError);
  return {
    user,factory:code,state,
    can:role => can(role,code),
    factories:() => factories,
    notify, run, refresh, selectFactory, reloadIdentity,
    vehiclePreference:()=>sessionStorage.getItem('agv-fms-vehicle-'+code),
    openVehicle(id,navigate=true) {
      sessionStorage.setItem('agv-fms-vehicle-'+code,id);
      if(navigate) location.hash='agv-detail';
    },
    api:(path,method,body,headers) => request(base(code)+path,method,body,headers),
    file:path=>request(base(code)+path,'GET',undefined,{},true),
    global:request,
    form(id,handler) {
      const element = $(id);
      if (!element) return;
      element.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(element);
        const button = element.querySelector('[type=submit]');
        if (button.disabled) return;
        button.disabled = true;
        void run(() => handler(Object.fromEntries(fields),element,fields)).finally(() => { button.disabled = false; });
      };
    },
    async saveLayout(layout,revision) {
      const res = await request(base(code)+'/layout','PUT',layout,{'If-Match':'"'+revision+'"'},true);
      const saved = Number(res.headers.get('ETag')?.replaceAll('"',''));
      if (factory === code && state.revision <= saved) state = {...state,layout,revision:saved};
      return saved;
    },
    async loadFull() {
      const result = await request(base(code)+'/state');
      if (factory === code) {
        state = {...state,layout:result.layout,revision:result.revision};
        view?.update?.(state);
      }
      return result;
    },
    fillRoles() {
      const form = $('grant-form');
      const selected = state.accounts?.find(item => item.username === form.elements.username.value)?.access[code] ?? [];
      for (const input of form.querySelectorAll('[name=roles]')) input.checked = selected.includes(input.value);
    }
  };
}

function render() {
  renderAgain = Boolean(factory && !state.layout && route !== 'factories' && route !== 'accounts');
  view?.dispose?.();
  const ctx = pageContext();
  view = renderPage(route,ctx);
  view.update?.(state);
  const title = pages.get(route)[0];
  $('breadcrumb').textContent = title;
  document.title = title+' · AGV FMS';
  for (const anchor of $('navigation').querySelectorAll('a')) {
    if (anchor.hash === '#'+route) anchor.setAttribute('aria-current','page');
    else anchor.removeAttribute('aria-current');
  }
}
function showState() {
  if (renderAgain && state.layout) render();
  else view?.update?.(state);
}

async function refresh() {
  if (!user) return;
  const code = factory;
  const mine = scope;
  const version = pageVersion;
  const currentRoute = route;
  const sequence = ++refreshSequence;
  const extra = currentRoute === 'accounts' ? user.systemAdmin ? ['accounts','/users'] :
      can('admin',code) ? ['accounts',base(code)+'/users'] : null : null;
  const jobs = [code ? request(base(code)+'/state'+(state.layout ? '?summary=1' : '')) : null,
    extra ? request(extra[1]) : null];
  try {
    let [fresh, items] = await Promise.all(jobs);
    if (mine !== scope || version !== pageVersion || sequence !== refreshSequence) return;
    if (fresh && !fresh.layout && fresh.revision !== state.revision) fresh = await request(base(code)+'/state');
    if (mine !== scope || version !== pageVersion || sequence !== refreshSequence) return;
    const layoutUpdate = fresh && fresh.revision >= (state.revision ?? -1);
    if (fresh) {
      const {layout,revision,vehicles,...rest} = fresh;
      state = {...state,...rest,vehicles:online ? state.vehicles : vehicles,
        ...(layoutUpdate && {layout:layout ?? state.layout,revision})};
    }
    if (extra) state = {...state,[extra[0]]:items};
    showState();
  } catch (error) {
    if (scope !== mine || version !== pageVersion) return;
    if (error.status === 403) {
      await reloadIdentity();
      return;
    }
    throw error;
  }
}

function stopSocket() {
  clearTimeout(retry);
  retry = undefined;
  online = false;
  if (socket) {
    const previous = socket;
    socket = undefined;
    previous.close();
  }
}

function connect() {
  stopSocket();
  if (!factory || !token) return setConnection('blocked');
  setConnection('pending');
  const code = factory;
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://')+location.host+'/ws');
  socket = ws;
  ws.onopen = () => {
    if (socket === ws) ws.send(JSON.stringify({token,factory:code}));
  };
  ws.onmessage = event => {
    if (socket !== ws) return;
    const data = JSON.parse(event.data);
    if (!Array.isArray(data)) return;
    online = true;
    setConnection('live');
    state = {...state,vehicles:data.filter(vehicle => vehicle.factory === code)};
    showState();
  };
  ws.onclose = event => {
    if (socket !== ws) return;
    online = false;
    setConnection('retry');
    if (event.code === 1008) void reloadIdentity().catch(showError);
    retry = setTimeout(() => { if (socket === ws) connect(); },1700);
  };
}
function selectFactory(code, force = false) {
  if (code === factory || (!force && !confirmLeave())) {
    $('factory').value = factory;
    return;
  }
  factory = code;
  scope++;
  state = emptyState();
  fillFactories();
  if (factory) localStorage.setItem('agv-fms-factory',factory);
  render();
  connect();
  void refresh().catch(showError);
}
$('factory').onchange = event => selectFactory(event.target.value);

function navigate() {
  const requested = location.hash.slice(1);
  const next = pages.has(requested) ? requested : 'overview';
  if (next !== route && !confirmLeave()) {
    history.replaceState(null,'','#'+route);
    return;
  }
  if (next === route && view) return;
  route = next;
  pageVersion++;
  render();
  void refresh().catch(showError);
}
window.addEventListener('hashchange',() => { if (ready) navigate(); });
window.addEventListener('beforeunload',event => {
  if (view?.isDirty?.()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function reloadIdentity() {
  const current = token;
  const [me,list] = await Promise.all([request('/me'),request('/factories')]);
  if (current !== token || !ready) return;
  const grantsChanged = JSON.stringify(user.access) !== JSON.stringify(me.access) || user.systemAdmin !== me.systemAdmin;
  const optionsChanged = factories.map(item => item.code).join(',') !== list.map(item => item.code).join(',');
  user = me;
  factories = list;
  const next = factories.some(item => item.code === factory) ? factory : factories[0]?.code ?? '';
  if (factory !== next) {
    selectFactory(next,true);
  } else {
    fillFactories();
    if (grantsChanged || (optionsChanged && route === 'accounts')) render();
    else showState();
  }
}

async function enter() {
  const [me,list] = await Promise.all([request('/me'),request('/factories')]);
  user = me;
  factories = list;
  const preferred = localStorage.getItem('agv-fms-factory');
  factory = factories.some(item => item.code === preferred) ? preferred : factories.find(item => item.code === 'NM1')?.code ?? factories[0]?.code ?? '';
  state = emptyState();
  scope++;
  ready = true;
  sessionStorage.setItem(sessionKey,token);
  $('login').hidden = true;
  $('shell').hidden = false;
  $('username').textContent = user.username;
  $('avatar').textContent = user.username.slice(0,2).toLocaleUpperCase('vi');
  fillFactories();
  navigate();
  connect();
}

$('signin').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    const credentials = Object.fromEntries(new FormData(form));
    token = (await request('/login','POST',credentials)).token;
    form.elements.password.value = '';
    await enter();
  } catch (error) { logout(error.message); }
  finally { button.disabled = false; }
};
$('logout').onclick = () => { if (confirmLeave()) logout(); };
if (token) void enter().catch(error => logout(error.message));
setInterval(async () => {
  if (!ready || loading) return;
  loading = true;
  try { await refresh(); }
  catch (error) { if (error.status !== 0) showError(error); }
  finally { loading = false; }
},2200);
setInterval(() => { if (ready) void reloadIdentity().catch(error => { if (error.status === 401) showError(error); }); },15000);
