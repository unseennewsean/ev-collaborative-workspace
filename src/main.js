import './style.css';
import { supabase, explainSupabaseError, mutateRows } from './supabaseClient.js';
import { renderMyWeb } from './myWeb.js';
import { renderFriendWeb } from './friendWeb.js';

const app = document.querySelector('#app');
const toastNode = document.querySelector('#toast');
const themeMeta = document.querySelector('meta[name="theme-color"]');
let currentUser = null;
let workspace = 'user';
let activeCleanup = null;
let toastTimer;

const WORKSPACE_THEME = { user: '#0e1320', partner: '#0e1320' };

/* ---------------------------------------------------------------
 * Notifications
 * ------------------------------------------------------------- */
export function toast(message, isError = false) {
  toastNode.textContent = message;
  toastNode.className = `show${isError ? ' bad' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastNode.className = ''; }, 4200);
}

export function reportError(error) {
  console.error('[EV Workspace]', error);
  toast(explainSupabaseError(error), true);
}

/* ---------------------------------------------------------------
 * Icons (inline SVG, thin stroke)
 * ------------------------------------------------------------- */
const ICON_PATHS = {
  bolt: '<path d="m13 2-3 8h7l-6 12 1-9H5l8-11Z"/>',
  car: '<path d="m5 11 1.5-5h11L19 11M3 11h18v8H3z"/><circle cx="7" cy="16" r="1"/><circle cx="17" cy="16" r="1"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  partner: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h1m4 0h1m-6 4h1m4 0h1m-5 7v-4h4v4"/>',
  wallet: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18m-5 5h2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  chart: '<path d="M3 3v18h18M7 14l4-4 3 3 6-7"/>',
  plug: '<path d="M8 2v6m8-6v6M6 8h12v3a6 6 0 0 1-6 6v5m0-5a6 6 0 0 1-6-6V8Z"/>',
  logout: '<path d="M10 17l5-5-5-5m5 5H3m9-9h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.5-3"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  close: '<path d="m18 6-12 12M6 6l12 12"/>',
  alert: '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v4m0 4h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  spark: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  send: '<path d="M21 3 10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7Z"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  tool: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4 2.5-2.5Z"/>'
};

export const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.grid}</svg>`;

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

/* ---------------------------------------------------------------
 * Confirm dialog (replaces window.confirm)
 * Resolves true when confirmed, false when cancelled / dismissed.
 * ------------------------------------------------------------- */
export function confirmDialog(title, message, options = {}) {
  const { confirmText = 'ยืนยัน', cancelText = 'ยกเลิก', tone = 'danger' } = options;
  return new Promise(resolve => {
    const previousFocus = document.activeElement;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby="modal-message">
      <div class="modal-icon ${tone}">${icon(tone === 'danger' ? 'alert' : 'info', 20)}</div>
      <div class="modal-body">
        <h2 id="modal-title">${escapeHtml(title)}</h2>
        <p id="modal-message">${escapeHtml(message)}</p>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn secondary" data-modal="cancel">${escapeHtml(cancelText)}</button>
        <button type="button" class="btn ${tone === 'danger' ? 'danger solid' : 'primary'}" data-modal="confirm">${escapeHtml(confirmText)}</button>
      </div>
    </div>`;

    const close = result => {
      document.removeEventListener('keydown', onKey, true);
      backdrop.classList.remove('open');
      setTimeout(() => backdrop.remove(), 160);
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus({ preventScroll: true });
      resolve(result);
    };
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); close(false); }
      if (event.key === 'Tab') {
        // Keep keyboard focus inside the dialog
        const buttons = [...backdrop.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        event.preventDefault();
        const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
        buttons[next].focus();
      }
    };

    backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(false); });
    backdrop.querySelector('[data-modal="cancel"]').onclick = () => close(false);
    backdrop.querySelector('[data-modal="confirm"]').onclick = () => close(true);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => {
      backdrop.classList.add('open');
      backdrop.querySelector('[data-modal="confirm"]').focus();
    });
  });
}

/* ---------------------------------------------------------------
 * Safe realtime refresher
 * Debounces bursts of postgres_changes events and never re-renders
 * while the person is typing in a field, has a dialog open, or is
 * in an edit mode. A skipped refresh is applied once they finish.
 * ------------------------------------------------------------- */
export function createSafeRefresher({ root, refresh, isBusy = () => false, delay = 450 }) {
  let timer = null;
  let pending = false;
  let disposed = false;

  const userIsTyping = () => {
    const active = document.activeElement;
    if (document.querySelector('.modal-backdrop')) return true;
    if (!active || !root.contains(active)) return false;
    return active.matches('input, select, textarea');
  };

  // A form (or any [data-dirty-scope]) the person has started filling in counts as busy,
  // so a refresh never wipes half-typed values even after the field loses focus.
  // Controls marked [data-volatile] (filters, instant status switches) are not tracked.
  const markDirty = event => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[data-volatile]')) return;
    const scope = target.closest('form, [data-dirty-scope]');
    if (scope && root.contains(scope)) scope.dataset.dirty = '1';
  };
  root.addEventListener('input', markDirty);
  root.addEventListener('change', markDirty);
  const hasDirtyForm = () => Boolean(root.querySelector('[data-dirty="1"]'));

  const run = () => {
    if (disposed) return;
    if (userIsTyping() || hasDirtyForm() || isBusy()) { pending = true; return; }
    pending = false;
    Promise.resolve(refresh()).catch(reportError);
  };

  const schedule = () => {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };

  // When focus leaves a field, apply any refresh that was held back.
  const onFocusOut = () => {
    if (!pending) return;
    setTimeout(() => { if (pending) schedule(); }, 0);
  };
  root.addEventListener('focusout', onFocusOut);

  return {
    schedule,
    /** Call after leaving an edit mode to apply held-back updates. */
    flush: () => { if (pending) schedule(); },
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('input', markDirty);
      root.removeEventListener('change', markDirty);
    }
  };
}

/* ---------------------------------------------------------------
 * Realtime channel helper
 * Every mount gets its own channel name, so a channel that is still
 * closing from a previous mount is never reused. A realtime failure
 * never stops the page from loading: it only turns auto-refresh off.
 * ------------------------------------------------------------- */
export function openRealtime(prefix, tables, onChange) {
  const name = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let channel = null;
  try {
    channel = supabase.channel(name);
    for (const spec of tables) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', ...spec }, onChange);
    }
    channel.subscribe(status => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('[EV Workspace] realtime', status);
      }
    });
  } catch (error) {
    console.warn('[EV Workspace] realtime unavailable', error);
  }
  return () => {
    if (channel) Promise.resolve(supabase.removeChannel(channel)).catch(() => {});
  };
}

/* ---------------------------------------------------------------
 * Workspace theme
 * ------------------------------------------------------------- */
function applyTheme(name) {
  document.body.dataset.workspace = name;
  app.dataset.workspace = name;
  if (themeMeta) themeMeta.setAttribute('content', WORKSPACE_THEME[name] || WORKSPACE_THEME.user);
}

/* ---------------------------------------------------------------
 * Auth
 * ------------------------------------------------------------- */
function authScreen(mode = 'login') {
  applyTheme('user');
  const register = mode === 'register';
  app.innerHTML = `<main class="auth-layout"><section class="auth-card">
    <div class="brand-mark">${icon('bolt', 22)}</div>
    <p class="eyebrow">EV CHARGING</p>
    <h1>${register ? 'สร้างบัญชีผู้ใช้งาน' : 'เข้าสู่ระบบ'}</h1>
    <p class="muted">${register ? 'สมัครเพื่อจองและชาร์จรถยนต์ไฟฟ้าได้ทุกสถานีในเครือข่าย' : 'เข้าสู่ระบบเพื่อจัดการการชาร์จและการจองของคุณ'}</p>
    <form id="auth-form" class="form-stack" novalidate>
      ${register ? '<label class="field"><span>ชื่อ-นามสกุล</span><input name="name" autocomplete="name" required /></label><label class="field"><span>เบอร์โทรศัพท์</span><input name="phone" type="tel" autocomplete="tel" pattern="[0-9+\\- ]{9,15}" required /></label>' : ''}
      <label class="field"><span>อีเมล</span><input name="email" type="email" autocomplete="email" required /></label>
      <label class="field"><span>รหัสผ่าน</span><input name="password" type="password" minlength="6" autocomplete="${register ? 'new-password' : 'current-password'}" required /></label>
      <button class="btn primary full" type="submit">${register ? 'สร้างบัญชี' : 'เข้าสู่ระบบ'}</button>
    </form>
    <button class="text-button" id="auth-switch" type="button">${register ? 'มีบัญชีอยู่แล้ว? เข้าสู่ระบบ' : 'ยังไม่มีบัญชี? สมัครใช้งาน'}</button>
  </section></main>`;
  document.querySelector('#auth-switch').onclick = () => authScreen(register ? 'login' : 'register');
  document.querySelector('#auth-form').onsubmit = async event => {
    event.preventDefault();
    const formNode = event.currentTarget;
    if (!formNode.checkValidity()) {
      formNode.reportValidity();
      return;
    }
    const submit = formNode.querySelector('button[type="submit"]');
    const form = Object.fromEntries(new FormData(formNode));
    submit.disabled = true;
    submit.textContent = 'กำลังดำเนินการ';
    try {
      const result = register
        ? await supabase.auth.signUp({ email: form.email.trim(), password: form.password, options: { data: { name: form.name.trim(), phone: form.phone.trim() } } })
        : await supabase.auth.signInWithPassword({ email: form.email.trim(), password: form.password });
      if (result.error) { reportError(result.error); return; }
      if (register && !result.data.session) {
        toast('สมัครสำเร็จ กรุณายืนยันอีเมลก่อนเข้าสู่ระบบ');
        authScreen('login');
      }
    } finally {
      if (submit.isConnected) {
        submit.disabled = false;
        submit.textContent = register ? 'สร้างบัญชี' : 'เข้าสู่ระบบ';
      }
    }
  };
}

/* ---------------------------------------------------------------
 * App shell
 * ------------------------------------------------------------- */
const skeleton = '<div class="skeleton-block"></div><div class="skeleton-block short"></div><div class="skeleton-grid"><i></i><i></i><i></i></div>';

function runCleanup() {
  renderToken++;
  if (activeCleanup) {
    try { activeCleanup(); } catch (error) { console.error(error); }
  }
  activeCleanup = null;
}

function shell() {
  if (!currentUser) return authScreen();
  runCleanup();
  applyTheme(workspace);
  const displayName = currentUser.user_metadata?.name || currentUser.email || 'ผู้ใช้งาน';
  app.innerHTML = `<header class="topbar"><a class="brand" href="#" aria-label="EV Charging"><span class="brand-mark">${icon(workspace === 'partner' ? 'partner' : 'bolt', 19)}</span><span>EV Charging <em>${workspace === 'partner' ? 'Partner' : 'Driver'}</em></span></a>
    <div class="workspace-switch" role="tablist" aria-label="เลือกพื้นที่ทำงาน">
      <button type="button" data-switch="user" class="${workspace === 'user' ? 'selected' : ''}" role="tab" aria-selected="${workspace === 'user'}">${icon('car', 16)}<span>แอปผู้ใช้งาน <small>(EV User)</small></span></button>
      <button type="button" data-switch="partner" class="${workspace === 'partner' ? 'selected' : ''}" role="tab" aria-selected="${workspace === 'partner'}">${icon('partner', 16)}<span>ระบบจัดการสถานี <small>(Partner)</small></span></button>
    </div>
    <div class="account-area"><span class="account-name">${escapeHtml(displayName)}</span><button type="button" class="icon-button" id="sign-out" title="ออกจากระบบ" aria-label="ออกจากระบบ">${icon('logout', 18)}</button></div>
  </header><main id="workspace-root" class="workspace-root">${skeleton}</main>`;
  // Buttons use data-switch: data-workspace is the theme attribute on <body> and #app.
  document.querySelectorAll('.workspace-switch [data-switch]').forEach(button => {
    button.onclick = async () => {
      if (workspace === button.dataset.switch) {
        await refreshWorkspace();
        return;
      }
      workspace = button.dataset.switch;
      shell(); // render and re-fetch on every switch
    };
  });
  document.querySelector('#sign-out').onclick = async () => {
    const ok = await confirmDialog('ออกจากระบบ', 'คุณต้องการออกจากระบบใช่หรือไม่', { confirmText: 'ออกจากระบบ', tone: 'neutral' });
    if (!ok) return;
    const { error } = await supabase.auth.signOut();
    if (error) reportError(error);
  };
  renderWorkspace();
}

function workspaceContext() {
  return {
    user: currentUser,
    supabase,
    toast,
    reportError,
    icon,
    escapeHtml,
    confirmDialog,
    mutateRows,
    createSafeRefresher,
    openRealtime
  };
}

let renderToken = 0;

async function renderWorkspace() {
  const root = document.querySelector('#workspace-root');
  if (!root) return;
  const token = ++renderToken;
  try {
    const cleanup = workspace === 'user'
      ? await renderMyWeb(root, workspaceContext())
      : await renderFriendWeb(root, workspaceContext());
    // A newer render started while this one was loading: drop this one's listeners.
    if (token !== renderToken || !root.isConnected) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    activeCleanup = cleanup;
  } catch (error) {
    if (token !== renderToken || !root.isConnected) return;
    root.innerHTML = `<section class="panel error-panel"><div class="error-icon">${icon('alert', 20)}</div><h2>โหลดข้อมูลไม่สำเร็จ</h2><p>${escapeHtml(explainSupabaseError(error))}</p><button type="button" class="btn secondary" id="retry-workspace">${icon('refresh', 16)}ลองอีกครั้ง</button></section>`;
    document.querySelector('#retry-workspace').onclick = refreshWorkspace;
    reportError(error);
  }
}

async function refreshWorkspace() {
  const root = document.querySelector('#workspace-root');
  if (!root) return;
  runCleanup();
  root.innerHTML = skeleton;
  await renderWorkspace();
}

let booted = false;

supabase.auth.onAuthStateChange((_event, session) => {
  const nextUser = session?.user || null;
  // INITIAL_SESSION is the single boot point; later events only matter when the user changes.
  if (booted && (nextUser?.id || null) === (currentUser?.id || null)) {
    currentUser = nextUser || currentUser;
    return;
  }
  booted = true;
  currentUser = nextUser;
  // Defer out of the auth callback so Supabase calls made while rendering do not deadlock it.
  setTimeout(() => {
    if (currentUser) {
      shell();
    } else {
      runCleanup();
      workspace = 'user';
      authScreen();
    }
  }, 0);
});
