import { explainSupabaseError } from './supabaseClient.js';
import { renderChat } from './chatWeb.js';

let activeTimer = null;

/* ---------------------------------------------------------------
 * Formatting helpers
 * ------------------------------------------------------------- */
const fmt = value => Number(value || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const number = value => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const money = value => `฿${Number(value || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dateTime = value => value ? new Date(value).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const dateOnly = value => value ? new Date(value).toLocaleDateString('th-TH', { dateStyle: 'medium' }) : '—';
const localDateTime = value => { const date = new Date(value); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0, 16); };

const STATUS_LABEL = {
  Available: 'ว่าง', Charging: 'กำลังชาร์จ', Reserved: 'ถูกจอง', Faulted: 'ขัดข้อง', Offline: 'ออฟไลน์',
  Pending: 'รอสถานียืนยัน', Confirmed: 'ยืนยันแล้ว', Completed: 'เสร็จสิ้น', Cancelled: 'ยกเลิกแล้ว', 'No-Show': 'ไม่มาตามนัด',
  Active: 'กำลังชาร์จ', Failed: 'ไม่สำเร็จ'
};
const STATUS_TONE = {
  Available: 'success', Completed: 'success', Confirmed: 'success', Active: 'info', Charging: 'info',
  Pending: 'warning', Reserved: 'warning', Cancelled: 'neutral', Failed: 'danger', Faulted: 'danger', Offline: 'neutral', 'No-Show': 'danger'
};
const TX_LABEL = { TOPUP: 'เติมเงิน', PAYMENT: 'ชำระค่าชาร์จ', REFUND: 'คืนเงิน', FEE: 'ค่าธรรมเนียม' };
const METHOD_LABEL = { PROMPTPAY: 'พร้อมเพย์', CREDIT_CARD: 'บัตรเครดิต', BANK_TRANSFER: 'โอนผ่านธนาคาร', WALLET: 'วอลเล็ต' };

const badge = status => `<span class="status ${STATUS_TONE[status] || 'neutral'}">${STATUS_LABEL[status] || status || '—'}</span>`;
const sectionTitle = (title, description = '') => `<div class="section-heading"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div></div>`;
const emptyState = (message, detail = '', action = '') => `<div class="empty-state"><span class="empty-icon">${message}</span>${detail ? `<p>${detail}</p>` : ''}${action}</div>`;
const panel = (content, extraClass = '') => `<section class="panel ${extraClass}">${content}</section>`;
const inputLabel = (label, input, hint = '') => `<label class="field"><span>${label}</span>${input}${hint ? `<small class="field-hint">${hint}</small>` : ''}</label>`;
const skeleton = '<div class="skeleton-block"></div><div class="skeleton-block short"></div><div class="skeleton-grid"><i></i><i></i><i></i></div>';

const scrollToEditor = container => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const first = container.querySelector('form input:not([type="hidden"]), form select');
  if (first) setTimeout(() => first.focus({ preventScroll: true }), 350);
};

export async function renderMyWeb(root, context) {
  const { user, supabase: sb, toast, reportError, icon, escapeHtml: esc, confirmDialog, mutateRows, createSafeRefresher, openRealtime } = context;

  let tab = 'overview';
  let disposed = false;
  let drawToken = 0;
  /** id of the vehicle / reservation being edited; realtime will not redraw while set */
  let editingId = null;
  /** true while a screen must stay put (stopping a charge, showing the receipt) */
  let holdView = false;
  /** remembered choices on the booking and charging forms so a refresh does not reset them */
  let showAllChargers = false;
  const chargeChoice = { vehicle_id: '', charger_id: '', soc: '20', speed: '120' };

  const plugChip = (code, label) => `<span class="chip">${icon('plug', 13)}${esc(label || code)}</span>`;

  const query = async (table, columns = '*', order = null) => {
    let builder = sb.from(table).select(columns);
    if (order) builder = builder.order(order, { ascending: true });
    const result = await builder;
    if (result.error) throw result.error;
    return result.data || [];
  };

  const loadProfile = async () => {
    const { data, error } = await sb.from('ev_user').select('*').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('ไม่พบข้อมูลโปรไฟล์ของบัญชีนี้ กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่');
    return data;
  };

  const withBusy = async (button, busyText, task) => {
    const original = button?.innerHTML;
    if (button) { button.disabled = true; button.textContent = busyText; }
    try { return await task(); }
    finally { if (button && button.isConnected) { button.disabled = false; button.innerHTML = original; } }
  };

  /* -------------------------------------------------------------
   * Layout + navigation
   * ----------------------------------------------------------- */
  const NAV = [['overview', 'grid', 'ภาพรวม'], ['charge', 'bolt', 'ชาร์จรถ'], ['vehicles', 'car', 'รถของฉัน'], ['bookings', 'calendar', 'การจอง'], ['wallet', 'wallet', 'วอลเล็ต'], ['assistant', 'spark', 'ผู้ช่วย AI'], ['profile', 'user', 'โปรไฟล์']];

  const mount = () => {
    root.innerHTML = `<nav class="local-nav" aria-label="เมนูผู้ใช้งาน">
      <div class="nav-caption">DRIVER</div>
      ${NAV.map(([key, ico, label]) => `<button type="button" class="local-nav-item" data-tab="${key}">${icon(ico, 17)}<span>${label}</span></button>`).join('')}
    </nav><div class="content-area">${skeleton}</div>`;
    root.querySelectorAll('[data-tab]').forEach(button => { button.onclick = () => goTo(button.dataset.tab); });
  };

  const goTo = next => {
    tab = next;
    editingId = null;
    holdView = false;
    draw().catch(reportError);
  };

  const assistant = el => renderChat(el, context, { scope: 'driver' });
  const pages = { overview, charge, vehicles, bookings, wallet, assistant, profile };

  async function draw({ silent = false } = {}) {
    if (disposed) return;
    const token = ++drawToken;
    clearInterval(activeTimer);
    root.querySelectorAll('[data-tab]').forEach(button => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    const current = root.querySelector('.content-area');
    if (!silent && current) current.innerHTML = skeleton;
    const target = document.createElement('div');
    target.className = 'content-area';
    try {
      await pages[tab](target);
    } catch (error) {
      target.innerHTML = `<section class="panel error-panel"><h2>ไม่สามารถโหลดข้อมูลได้</h2><p>${esc(explainSupabaseError(error))}</p><button type="button" class="btn secondary" data-retry>${icon('refresh', 16)}ลองอีกครั้ง</button></section>`;
      target.querySelector('[data-retry]').onclick = () => draw().catch(reportError);
      reportError(error);
    }
    if (disposed || token !== drawToken) {
      if (target.chargeTimer) clearInterval(target.chargeTimer);
      return;
    }
    const live = root.querySelector('.content-area');
    if (live) live.replaceWith(target); else root.appendChild(target);
  }

  /* -------------------------------------------------------------
   * Overview
   * ----------------------------------------------------------- */
  async function overview(el) {
    const [profileData, spending, sessions, reservations, stations, active] = await Promise.all([
      loadProfile(),
      sb.from('v_user_spending').select('completed_sessions,total_kwh,total_spent_thb,last_session').eq('user_id', user.id).maybeSingle(),
      sb.from('charging_session').select('session_id,energy_kwh,total_amount,status,start_time,charger_point(charging_station(station_name))').eq('user_id', user.id).order('start_time', { ascending: false }).limit(5),
      sb.from('reservation').select('reservation_id,status,reserved_time,duration_min,charger_point(plug_type_code,charging_station(station_name))').eq('user_id', user.id).in('status', ['Pending', 'Confirmed']).gte('reserved_time', new Date().toISOString()).order('reserved_time', { ascending: true }).limit(4),
      sb.from('v_charger_availability').select('*').eq('is_bookable', true).order('price_per_kwh').limit(5),
      sb.from('charging_session').select('session_id').eq('user_id', user.id).eq('status', 'Active').maybeSingle()
    ]);
    for (const result of [spending, sessions, reservations, stations, active]) if (result.error) throw result.error;
    const totals = spending.data || { completed_sessions: 0, total_kwh: 0, total_spent_thb: 0, last_session: null };
    const firstName = (profileData.name || 'ผู้ใช้งาน').split(' ')[0];

    el.innerHTML = `${sectionTitle(`สวัสดี คุณ${esc(firstName)}`, 'สรุปการชาร์จและการจองทั้งหมดของคุณ')}
      <div class="metric-grid four">
        <article class="metric-card"><span>ยอดเงินคงเหลือ</span><strong class="tabular">${money(profileData.wallet_balance)}</strong><small>พร้อมใช้ชำระค่าชาร์จ</small></article>
        <article class="metric-card"><span>ชาร์จสำเร็จทั้งหมด</span><strong class="tabular">${fmt(totals.completed_sessions)} <small>ครั้ง</small></strong><small>${totals.last_session ? `ล่าสุด ${dateOnly(totals.last_session)}` : 'ยังไม่เคยชาร์จ'}</small></article>
        <article class="metric-card"><span>พลังงานสะสม</span><strong class="tabular">${fmt(totals.total_kwh)} <small>kWh</small></strong><small>นับรวมทุกครั้งที่ชาร์จสำเร็จ</small></article>
        <article class="metric-card"><span>ค่าชาร์จสะสม</span><strong class="tabular">${money(totals.total_spent_thb)}</strong><small>รวม VAT แล้ว</small></article>
      </div>
      ${active.data ? panel(`<div class="inline-callout">${icon('bolt', 19)}<div><strong>รถของคุณกำลังชาร์จอยู่</strong><p>ดูความคืบหน้าและหยุดชาร์จได้ที่เมนูชาร์จรถ</p></div><button type="button" class="btn primary" id="go-charge">ดูสถานะ</button></div>`) : ''}
      <div class="two-column">
        ${panel(`<div class="panel-heading"><div><h2>หัวชาร์จว่างราคาดี</h2><p>เรียงจากราคาต่อหน่วยต่ำสุด</p></div><button type="button" class="text-button" id="go-booking">จองหัวชาร์จ</button></div>${stations.data.length ? `<div class="data-list">${stations.data.map(item => `<div class="data-row"><div class="row-icon">${icon('plug', 18)}</div><div class="row-main"><strong>${esc(item.station_name)}</strong><span>${esc(item.district)} · ${esc(item.plug_type)} · ${number(item.max_power_kw)} kW</span></div><div class="row-end"><strong>${money(item.price_per_kwh)}</strong><span>ต่อ kWh</span></div></div>`).join('')}</div>` : emptyState('ไม่มีหัวชาร์จว่างในขณะนี้', 'ลองตรวจสอบอีกครั้งในอีกสักครู่')}`)}
        ${panel(`<div class="panel-heading"><div><h2>การจองที่กำลังจะถึง</h2><p>รายการที่รอใช้บริการ</p></div></div>${reservations.data.length ? `<div class="data-list">${reservations.data.map(item => `<div class="data-row"><div class="row-icon">${icon('calendar', 18)}</div><div class="row-main"><strong>${esc(item.charger_point?.charging_station?.station_name || 'สถานีชาร์จ')}</strong><span>${dateTime(item.reserved_time)} · ${item.duration_min} นาที</span></div><div class="row-end">${badge(item.status)}</div></div>`).join('')}</div>` : emptyState('ยังไม่มีการจองที่กำลังจะถึง')}`)}
      </div>
      ${panel(`<div class="panel-heading"><div><h2>การชาร์จล่าสุด</h2><p>5 ครั้งล่าสุดของคุณ</p></div></div>${sessions.data.length ? `<div class="table-wrap"><table><thead><tr><th>วันที่</th><th>สถานี</th><th>พลังงาน</th><th>ยอดชำระ</th><th>สถานะ</th></tr></thead><tbody>${sessions.data.map(item => `<tr><td>${dateTime(item.start_time)}</td><td>${esc(item.charger_point?.charging_station?.station_name || '—')}</td><td class="tabular">${number(item.energy_kwh)} kWh</td><td class="tabular">${money(item.total_amount)}</td><td>${badge(item.status)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('ยังไม่มีประวัติการชาร์จ')}`)}`;
    el.querySelector('#go-charge')?.addEventListener('click', () => goTo('charge'));
    el.querySelector('#go-booking')?.addEventListener('click', () => goTo('bookings'));
  }

  /* -------------------------------------------------------------
   * Vehicles
   * ----------------------------------------------------------- */
  async function vehicles(el) {
    const [cars, plugs] = await Promise.all([
      sb.from('user_vehicle').select('*').eq('user_id', user.id).order('created_at', { ascending: true }).then(r => { if (r.error) throw r.error; return r.data || []; }),
      query('plug_type_lkp', '*', 'plug_type_code')
    ]);
    const plugName = code => plugs.find(plug => plug.plug_type_code === code)?.display_name || code;
    if (editingId && !cars.some(car => car.vehicle_id === editingId)) editingId = null;

    const render = () => {
      const editing = cars.find(car => car.vehicle_id === editingId) || {};
      el.innerHTML = `${sectionTitle('รถของฉัน', 'จัดการรถยนต์ไฟฟ้าที่ใช้ชาร์จและจองหัวชาร์จ')}
        ${panel(`<div class="panel-heading"><div><h2>${editingId ? 'แก้ไขข้อมูลรถ' : 'เพิ่มรถยนต์'}</h2><p>${editingId ? `กำลังแก้ไข ${esc(editing.brand)} ${esc(editing.model)}` : 'กรอกข้อมูลให้ตรงกับเล่มทะเบียนรถ'}</p></div></div>
        <form id="vehicle-form" class="form-grid" novalidate>
          ${inputLabel('เลข VIN', `<input name="vin" value="${esc(editing.vin || '')}" required minlength="11" maxlength="40" autocomplete="off" />`, 'ตัวอักษรภาษาอังกฤษและตัวเลข 11–17 หลัก')}
          ${inputLabel('ยี่ห้อ', `<input name="brand" value="${esc(editing.brand || '')}" required maxlength="40" />`)}
          ${inputLabel('รุ่น', `<input name="model" value="${esc(editing.model || '')}" required maxlength="60" />`)}
          ${inputLabel('ความจุแบตเตอรี่ (kWh)', `<input name="battery_kwh" type="number" step="0.1" min="1" max="250" value="${esc(editing.battery_kwh || '')}" required />`)}
          ${inputLabel('ประเภทหัวชาร์จ', `<select name="plug_type_code" required>${plugs.map(plug => `<option value="${esc(plug.plug_type_code)}" ${plug.plug_type_code === editing.plug_type_code ? 'selected' : ''}>${esc(plug.display_name)} (${esc(plug.current_type)})</option>`).join('')}</select>`)}
          <div class="form-actions"><button class="btn primary" type="submit">${icon(editingId ? 'check' : 'plus', 16)}${editingId ? 'บันทึกการแก้ไข' : 'เพิ่มรถ'}</button>${editingId ? '<button class="btn secondary" type="button" id="cancel-edit">ยกเลิก</button>' : ''}</div>
        </form>`, editingId ? 'is-editing' : '')}
        ${panel(`<div class="panel-heading"><div><h2>รถที่ลงทะเบียน</h2><p>${cars.length} คัน</p></div></div>${cars.length ? `<div class="data-list">${cars.map(car => `<div class="data-row ${car.vehicle_id === editingId ? 'row-editing' : ''}"><div class="row-icon">${icon('car', 19)}</div><div class="row-main"><strong>${esc(car.brand)} ${esc(car.model)}</strong><span>${esc(plugName(car.plug_type_code))} · ${number(car.battery_kwh)} kWh · VIN ${esc(car.vin)}</span></div><div class="row-end actions"><button type="button" class="btn small secondary" data-edit="${car.vehicle_id}">${icon('edit', 14)}แก้ไข</button><button type="button" class="btn small danger" data-delete="${car.vehicle_id}">${icon('trash', 14)}ลบ</button></div></div>`).join('')}</div>` : emptyState('ยังไม่มีรถที่ลงทะเบียน', 'เพิ่มรถยนต์เพื่อเริ่มจองและชาร์จ')}`)}`;

      el.querySelector('#vehicle-form').onsubmit = async event => {
        event.preventDefault();
        const formNode = event.currentTarget;
        if (!formNode.checkValidity()) { formNode.reportValidity(); return; }
        const raw = Object.fromEntries(new FormData(formNode));
        const values = {
          vin: raw.vin.trim().toUpperCase(),
          brand: raw.brand.trim(),
          model: raw.model.trim(),
          battery_kwh: Number(raw.battery_kwh),
          plug_type_code: raw.plug_type_code
        };
        if (!/^[A-Z0-9]{11,17}$/.test(values.vin)) { toast('เลข VIN ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 11–17 หลัก', true); return; }
        const wasEditing = editingId;
        await withBusy(formNode.querySelector('button[type="submit"]'), 'กำลังบันทึก', async () => {
          try {
            if (wasEditing) {
              await mutateRows(sb.from('user_vehicle').update(values).eq('vehicle_id', wasEditing).eq('user_id', user.id), 'vehicle_id');
            } else {
              const result = await sb.from('user_vehicle').insert({ ...values, user_id: user.id });
              if (result.error) throw result.error;
            }
          } catch (error) { reportError(error); return; }
          editingId = null;
          toast(wasEditing ? 'บันทึกข้อมูลรถแล้ว' : 'เพิ่มรถเรียบร้อย');
          await draw({ silent: true });
          refresher.flush();
        });
      };
      el.querySelector('#cancel-edit')?.addEventListener('click', () => { editingId = null; render(); refresher.flush(); });
      el.querySelectorAll('[data-edit]').forEach(button => {
        button.onclick = () => { editingId = button.dataset.edit; render(); scrollToEditor(el); };
      });
      el.querySelectorAll('[data-delete]').forEach(button => {
        button.onclick = async () => {
          const car = cars.find(item => item.vehicle_id === button.dataset.delete);
          const ok = await confirmDialog('ลบข้อมูลรถ', `ต้องการลบ ${car ? `${car.brand} ${car.model}` : 'รถคันนี้'} ออกจากบัญชีใช่หรือไม่ การลบไม่สามารถย้อนกลับได้`, { confirmText: 'ลบรถ' });
          if (!ok) return;
          try {
            await mutateRows(sb.from('user_vehicle').delete().eq('vehicle_id', button.dataset.delete).eq('user_id', user.id), 'vehicle_id');
          } catch (error) { reportError(error); return; }
          if (editingId === button.dataset.delete) editingId = null;
          toast('ลบข้อมูลรถแล้ว');
          await draw({ silent: true });
        };
      });
    };
    render();
  }

  /* -------------------------------------------------------------
   * Bookings
   * ----------------------------------------------------------- */
  async function bookings(el) {
    const [reservations, chargers, cars] = await Promise.all([
      sb.from('reservation').select('*, charger_point(charger_id,plug_type_code,max_power_kw,price_per_kwh,charging_station(station_name,district))').eq('user_id', user.id).order('reserved_time', { ascending: false }),
      sb.from('charger_point').select('charger_id,plug_type_code,max_power_kw,price_per_kwh,status,charging_station(station_name,district),plug_type_lkp(display_name,current_type)').eq('status', 'Available'),
      sb.from('user_vehicle').select('vehicle_id,brand,model,plug_type_code,plug_type_lkp(display_name)').eq('user_id', user.id).order('created_at', { ascending: true })
    ]);
    for (const result of [reservations, chargers, cars]) if (result.error) throw result.error;

    const reservationRows = reservations.data || [];
    const carRows = cars.data || [];
    const userPlugs = new Set(carRows.map(car => car.plug_type_code));
    const carsFor = code => carRows.filter(car => car.plug_type_code === code).map(car => `${car.brand} ${car.model}`);
    const chargerRows = (chargers.data || []).slice().sort((a, b) =>
      (a.charging_station?.station_name || '').localeCompare(b.charging_station?.station_name || '', 'th') || Number(b.max_power_kw) - Number(a.max_power_kw));
    const compatible = chargerRows.filter(item => userPlugs.has(item.plug_type_code));
    const incompatible = chargerRows.filter(item => !userPlugs.has(item.plug_type_code));
    if (editingId && !reservationRows.some(item => item.reservation_id === editingId)) editingId = null;

    const chargerOption = (item, disabled = false) => {
      const fits = carsFor(item.plug_type_code);
      const tag = disabled ? 'ไม่รองรับรถของคุณ' : `เหมาะกับ ${fits.join(', ')}`;
      return `<option value="${item.charger_id}" ${disabled ? 'disabled' : ''}>${esc(item.charging_station?.station_name || 'สถานีชาร์จ')} · ${esc(item.plug_type_lkp?.display_name || item.plug_type_code)} · ${number(item.max_power_kw)} kW · ${money(item.price_per_kwh)}/kWh — ${esc(tag)}</option>`;
    };

    const render = () => {
      const editing = reservationRows.find(item => item.reservation_id === editingId) || null;
      const plugSummary = [...userPlugs].map(code => {
        const car = carRows.find(item => item.plug_type_code === code);
        return plugChip(code, car?.plug_type_lkp?.display_name || code);
      }).join('');

      let formBody;
      if (!carRows.length && !editing) {
        formBody = emptyState('ยังไม่มีรถในบัญชี', 'เพิ่มรถก่อน เพื่อให้ระบบเลือกหัวชาร์จที่ตรงกับรถของคุณ', `<button type="button" class="btn primary" id="go-vehicles">${icon('plus', 16)}เพิ่มรถ</button>`);
      } else if (!compatible.length && !editing) {
        formBody = `<div class="compat-bar">${icon('info', 16)}<span>รถของคุณใช้หัว</span>${plugSummary}</div>${emptyState('ขณะนี้ไม่มีหัวชาร์จว่างที่รองรับรถของคุณ', 'ระบบจะแสดงหัวชาร์จทันทีที่มีหัวว่าง')}`;
      } else {
        formBody = `${!editing ? `<div class="compat-bar">${icon('info', 16)}<span>รถของคุณใช้หัว</span>${plugSummary}
            <label class="toggle"><input type="checkbox" id="show-all-chargers" data-volatile ${showAllChargers ? 'checked' : ''} /><span>แสดงหัวที่ไม่รองรับด้วย</span></label></div>` : ''}
          <form id="booking-form" class="form-grid" novalidate>
          ${!editing
            ? inputLabel('หัวชาร์จ', `<select name="charger_id" required>
                <optgroup label="รองรับรถของคุณ (${compatible.length})">${compatible.map(item => chargerOption(item)).join('')}</optgroup>
                ${showAllChargers && incompatible.length ? `<optgroup label="ไม่รองรับรถของคุณ (${incompatible.length})">${incompatible.map(item => chargerOption(item, true)).join('')}</optgroup>` : ''}
              </select>`, `แสดง ${compatible.length} หัวที่ใช้กับรถของคุณได้`)
            : `<div class="field"><span>หัวชาร์จ</span><div class="read-only-value">${esc(editing.charger_point?.charging_station?.station_name || '')} · ${esc(editing.charger_point?.plug_type_code || '')} · ${number(editing.charger_point?.max_power_kw)} kW</div></div>`}
          ${inputLabel('วันและเวลา', `<input type="datetime-local" name="reserved_time" min="${localDateTime(new Date())}" value="${editing ? localDateTime(editing.reserved_time) : ''}" required />`)}
          ${inputLabel('ระยะเวลา', `<select name="duration_min">${[30, 45, 60, 90, 120].map(value => `<option value="${value}" ${value === (editing?.duration_min || 60) ? 'selected' : ''}>${value} นาที</option>`).join('')}</select>`)}
          ${editing && editing.status === 'Confirmed' ? '<p class="form-note">หากเปลี่ยนวันหรือเวลา การจองจะกลับไปรอสถานียืนยันอีกครั้ง</p>' : ''}
          <div class="form-actions"><button class="btn primary" type="submit">${icon('check', 16)}${editing ? 'บันทึกการจอง' : 'ยืนยันการจอง'}</button>${editing ? '<button type="button" class="btn secondary" id="cancel-edit">ยกเลิก</button>' : ''}</div>
        </form>`;
      }

      const rowCompat = item => {
        const code = item.charger_point?.plug_type_code;
        if (!code || !carRows.length) return '';
        return userPlugs.has(code)
          ? '<span class="tag ok">ตรงกับรถของคุณ</span>'
          : '<span class="tag warn">ไม่ตรงกับรถที่ลงทะเบียน</span>';
      };

      el.innerHTML = `${sectionTitle('การจองหัวชาร์จ', 'เลือกสถานีและเวลาที่ต้องการเข้าใช้บริการ')}
        ${panel(`<div class="panel-heading"><div><h2>${editing ? 'แก้ไขการจอง' : 'จองหัวชาร์จ'}</h2><p>${editing ? 'ปรับวัน เวลา หรือระยะเวลาที่ต้องการ' : 'แสดงเฉพาะหัวชาร์จที่ว่างและใช้กับรถของคุณได้'}</p></div></div>${formBody}`, editing ? 'is-editing' : '')}
        ${panel(`<div class="panel-heading"><div><h2>รายการจองของฉัน</h2><p>${reservationRows.length} รายการ · สถานะจะอัปเดตทันทีเมื่อสถานียืนยัน</p></div></div>${reservationRows.length ? `<div class="data-list">${reservationRows.map(item => {
          const open = ['Pending', 'Confirmed'].includes(item.status);
          return `<div class="data-row ${item.reservation_id === editingId ? 'row-editing' : ''}"><div class="row-icon">${icon('calendar', 18)}</div><div class="row-main"><strong>${esc(item.charger_point?.charging_station?.station_name || 'สถานีชาร์จ')}</strong><span>${dateTime(item.reserved_time)} · ${item.duration_min} นาที · ${esc(item.charger_point?.plug_type_code || '')}</span>${rowCompat(item)}</div><div class="row-end actions">${badge(item.status)}${open
            ? `<button type="button" class="btn small secondary" data-edit="${item.reservation_id}">${icon('edit', 14)}แก้ไข</button><button type="button" class="btn small danger" data-cancel="${item.reservation_id}">ยกเลิกการจอง</button>`
            : `<button type="button" class="btn small secondary" data-delete="${item.reservation_id}">${icon('trash', 14)}ลบ</button>`}</div></div>`;
        }).join('')}</div>` : emptyState('ยังไม่มีรายการจอง')}`)}`;

      el.querySelector('#go-vehicles')?.addEventListener('click', () => goTo('vehicles'));
      el.querySelector('#show-all-chargers')?.addEventListener('change', event => { showAllChargers = event.target.checked; render(); });
      el.querySelector('#booking-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const formNode = event.currentTarget;
        if (!formNode.checkValidity()) { formNode.reportValidity(); return; }
        const values = Object.fromEntries(new FormData(formNode));
        const reserved = new Date(values.reserved_time);
        if (Number.isNaN(reserved.getTime()) || reserved <= new Date()) { toast('กรุณาเลือกเวลาในอนาคต', true); return; }
        const limit = new Date(); limit.setDate(limit.getDate() + 30);
        if (reserved > limit) { toast('จองล่วงหน้าได้ไม่เกิน 30 วัน', true); return; }
        if (!editing) {
          const chosen = chargerRows.find(item => item.charger_id === values.charger_id);
          if (!chosen || !userPlugs.has(chosen.plug_type_code)) { toast('หัวชาร์จนี้ไม่รองรับรถของคุณ กรุณาเลือกหัวอื่น', true); return; }
        }
        const payload = { reserved_time: reserved.toISOString(), duration_min: Number(values.duration_min) };
        if (editing && editing.status === 'Confirmed' && new Date(editing.reserved_time).getTime() !== reserved.getTime()) payload.status = 'Pending';
        const wasEditing = editingId;
        await withBusy(formNode.querySelector('button[type="submit"]'), 'กำลังบันทึก', async () => {
          try {
            if (wasEditing) {
              await mutateRows(sb.from('reservation').update(payload).eq('reservation_id', wasEditing).eq('user_id', user.id), 'reservation_id');
            } else {
              const result = await sb.from('reservation').insert({ ...payload, charger_id: values.charger_id, user_id: user.id });
              if (result.error) throw result.error;
            }
          } catch (error) { reportError(error); return; }
          editingId = null;
          toast(wasEditing ? 'แก้ไขการจองแล้ว' : 'ส่งคำขอจองแล้ว รอสถานียืนยัน');
          await draw({ silent: true });
          refresher.flush();
        });
      });
      el.querySelector('#cancel-edit')?.addEventListener('click', () => { editingId = null; render(); refresher.flush(); });
      el.querySelectorAll('[data-edit]').forEach(button => {
        button.onclick = () => { editingId = button.dataset.edit; render(); scrollToEditor(el); };
      });
      el.querySelectorAll('[data-cancel]').forEach(button => {
        button.onclick = async () => {
          const ok = await confirmDialog('ยกเลิกการจอง', 'ต้องการยกเลิกการจองนี้ใช่หรือไม่ หัวชาร์จจะถูกปล่อยให้ผู้ใช้อื่นจองได้', { confirmText: 'ยกเลิกการจอง', cancelText: 'ไม่ยกเลิก' });
          if (!ok) return;
          try {
            await mutateRows(sb.from('reservation').update({ status: 'Cancelled' }).eq('reservation_id', button.dataset.cancel).eq('user_id', user.id), 'reservation_id');
          } catch (error) { reportError(error); return; }
          if (editingId === button.dataset.cancel) editingId = null;
          toast('ยกเลิกการจองแล้ว');
          await draw({ silent: true });
        };
      });
      el.querySelectorAll('[data-delete]').forEach(button => {
        button.onclick = async () => {
          const ok = await confirmDialog('ลบรายการจอง', 'ต้องการลบรายการนี้ออกจากประวัติการจองใช่หรือไม่', { confirmText: 'ลบรายการ' });
          if (!ok) return;
          try {
            await mutateRows(sb.from('reservation').delete().eq('reservation_id', button.dataset.delete).eq('user_id', user.id), 'reservation_id');
          } catch (error) { reportError(error); return; }
          toast('ลบรายการจองแล้ว');
          await draw({ silent: true });
        };
      });
    };
    render();
  }

  /* -------------------------------------------------------------
   * Wallet
   * ----------------------------------------------------------- */
  /** True when a view or table has not been created in the database yet. */
  const isMissingObject = error => ['42P01', 'PGRST205', 'PGRST200', '42703'].includes(error?.code)
    || /does not exist|could not find/i.test(error?.message || '');

  /**
   * Wallet history. Reads v_wallet_statement (sql/05); if that view is not installed,
   * builds the same rows from wallet_transaction and works out the running balance backwards
   * from the current balance.
   */
  async function loadStatement(profileData) {
    const view = await sb.from('v_wallet_statement').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(30);
    if (!view.error) return view;
    if (!isMissingObject(view.error)) throw view.error;
    console.warn('[EV Workspace] v_wallet_statement missing, using wallet_transaction', view.error);
    const raw = await sb.from('wallet_transaction').select('transaction_id,transaction_type,amount,payment_method,status,created_at').eq('user_id', user.id).eq('status', 'Completed').order('created_at', { ascending: false }).limit(30);
    if (raw.error) throw raw.error;
    let balance = Number(profileData.wallet_balance || 0);
    const data = (raw.data || []).map(item => {
      const row = { ...item, balance_after: balance };
      balance -= Number(item.amount || 0);
      return row;
    });
    return { data, error: null };
  }

  /**
   * Charging receipts. Reads v_session_cost_detail (sql/05); if missing, uses completed
   * charging_session rows and splits the VAT-inclusive total (7%) the same way the database does.
   */
  async function loadBills() {
    const view = await sb.from('v_session_cost_detail').select('*').eq('user_id', user.id).order('start_time', { ascending: false }).limit(10);
    if (!view.error) return view;
    if (!isMissingObject(view.error)) throw view.error;
    console.warn('[EV Workspace] v_session_cost_detail missing, using charging_session', view.error);
    const raw = await sb.from('charging_session').select('session_id,start_time,energy_kwh,total_amount,user_vehicle(brand,model),charger_point(charging_station(station_name))').eq('user_id', user.id).eq('status', 'Completed').order('start_time', { ascending: false }).limit(10);
    if (raw.error) throw raw.error;
    const data = (raw.data || []).map(item => {
      const total = Number(item.total_amount || 0);
      const subtotal = Math.round(total / 1.07 * 100) / 100;
      return {
        start_time: item.start_time,
        station_name: item.charger_point?.charging_station?.station_name || '—',
        vehicle: item.user_vehicle ? `${item.user_vehicle.brand} ${item.user_vehicle.model}` : '—',
        energy_kwh: item.energy_kwh,
        subtotal_amount: subtotal,
        vat_amount: Math.round((total - subtotal) * 100) / 100,
        total_amount: total
      };
    });
    return { data, error: null };
  }

  async function wallet(el) {
    const profileData = await loadProfile();
    const [statement, bills] = await Promise.all([loadStatement(profileData), loadBills()]);
    el.innerHTML = `${sectionTitle('วอลเล็ต', 'เติมเงินและตรวจสอบรายการใช้จ่าย')}
      <div class="wallet-hero"><div><span>ยอดเงินคงเหลือ</span><strong class="tabular">${money(profileData.wallet_balance)}</strong></div><div class="wallet-icon">${icon('wallet', 28)}</div></div>
      ${panel(`<div class="panel-heading"><div><h2>เติมเงินเข้าวอลเล็ต</h2><p>เติมได้ครั้งละ 20 ถึง 10,000 บาท</p></div></div>
        <form id="topup-form" class="form-grid" novalidate>
          ${inputLabel('จำนวนเงิน (บาท)', '<input type="number" name="amount" min="20" max="10000" step="1" placeholder="เช่น 500" required inputmode="numeric" />')}
          ${inputLabel('ช่องทางชำระเงิน', '<select name="method"><option value="PROMPTPAY">พร้อมเพย์</option><option value="CREDIT_CARD">บัตรเครดิต</option><option value="BANK_TRANSFER">โอนผ่านธนาคาร</option></select>')}
          <div class="quick-amounts">${[100, 300, 500, 1000].map(value => `<button type="button" class="chip-button" data-amount="${value}">${money(value).replace('.00', '')}</button>`).join('')}</div>
          <div class="form-actions"><button class="btn primary" type="submit">${icon('plus', 16)}เติมเงิน</button></div>
        </form>`)}
      ${panel(`<div class="panel-heading"><div><h2>รายการเคลื่อนไหว</h2><p>30 รายการล่าสุด</p></div></div>${statement.data.length ? `<div class="table-wrap"><table><thead><tr><th>วันที่</th><th>รายการ</th><th>ช่องทาง</th><th>จำนวนเงิน</th><th>คงเหลือ</th></tr></thead><tbody>${statement.data.map(item => `<tr><td>${dateTime(item.created_at)}</td><td>${esc(TX_LABEL[item.transaction_type] || item.transaction_type)}</td><td>${esc(METHOD_LABEL[item.payment_method] || item.payment_method)}</td><td class="tabular ${Number(item.amount) >= 0 ? 'positive' : 'negative'}">${Number(item.amount) >= 0 ? '+' : ''}${money(item.amount)}</td><td class="tabular">${money(item.balance_after)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('ยังไม่มีรายการเคลื่อนไหว')}`)}
      ${panel(`<div class="panel-heading"><div><h2>ใบเสร็จค่าชาร์จ</h2><p>แยกราคาก่อนภาษีและ VAT 7%</p></div></div>${bills.data.length ? `<div class="table-wrap"><table><thead><tr><th>วันที่</th><th>สถานี</th><th>รถ</th><th>พลังงาน</th><th>ก่อน VAT</th><th>VAT</th><th>รวม</th></tr></thead><tbody>${bills.data.map(item => `<tr><td>${dateTime(item.start_time)}</td><td>${esc(item.station_name)}</td><td>${esc(item.vehicle)}</td><td class="tabular">${number(item.energy_kwh)} kWh</td><td class="tabular">${money(item.subtotal_amount)}</td><td class="tabular">${money(item.vat_amount)}</td><td class="tabular">${money(item.total_amount)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('ยังไม่มีใบเสร็จค่าชาร์จ')}`)}`;
    const form = el.querySelector('#topup-form');
    form.querySelectorAll('[data-amount]').forEach(button => { button.onclick = () => { form.amount.value = button.dataset.amount; form.amount.focus(); }; });
    form.onsubmit = async event => {
      event.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const values = Object.fromEntries(new FormData(form));
      await withBusy(form.querySelector('button[type="submit"]'), 'กำลังเติมเงิน', async () => {
        const result = await sb.rpc('top_up', { p_amount: Number(values.amount), p_method: values.method });
        if (result.error) { reportError(result.error); return; }
        toast(`เติมเงิน ${money(values.amount)} เรียบร้อย`);
        form.reset();
        document.activeElement?.blur?.();
        await draw({ silent: true });
      });
    };
  }

  /* -------------------------------------------------------------
   * Profile
   * ----------------------------------------------------------- */
  async function profile(el) {
    const [profileData, audit] = await Promise.all([
      loadProfile(),
      sb.from('v_wallet_audit').select('*').eq('user_id', user.id).maybeSingle()
    ]);
    if (audit.error) throw audit.error;
    const stats = audit.data || {};
    el.innerHTML = `${sectionTitle('โปรไฟล์', 'ข้อมูลบัญชีและสรุปการเงินของคุณ')}
      ${panel(`<div class="profile-summary"><div class="profile-avatar">${esc((profileData.name || 'U').slice(0, 1).toUpperCase())}</div><div><h2>${esc(profileData.name)}</h2><p>${esc(profileData.email)} · สมาชิกตั้งแต่ ${dateOnly(profileData.created_at)}</p></div></div>`)}
      ${panel(`<div class="panel-heading"><div><h2>ข้อมูลส่วนตัว</h2><p>แก้ไขชื่อและเบอร์โทรศัพท์สำหรับติดต่อ</p></div></div><form id="profile-form" class="form-grid" novalidate>
        ${inputLabel('ชื่อ-นามสกุล', `<input name="name" value="${esc(profileData.name)}" required maxlength="80" autocomplete="name" />`)}
        ${inputLabel('เบอร์โทรศัพท์', `<input name="phone" type="tel" value="${esc(profileData.phone)}" required pattern="[0-9+\\- ]{9,15}" autocomplete="tel" />`)}
        <div class="form-actions"><button class="btn primary" type="submit">${icon('check', 16)}บันทึกข้อมูล</button></div></form>`)}
      <div class="metric-grid three">
        ${[['ยอดเงินคงเหลือ', money(stats.wallet_balance ?? profileData.wallet_balance)], ['เติมเงินสะสม', money(stats.topups)], ['ชำระค่าชาร์จสะสม', money(Math.abs(Number(stats.payments || 0)))], ['ได้รับเงินคืน', money(stats.refunds)], ['ค่าธรรมเนียม', money(Math.abs(Number(stats.fees || 0)))], ['ยอดตามรายการเคลื่อนไหว', money(stats.ledger_total)]].map(([label, value]) => `<article class="metric-card compact"><span>${label}</span><strong class="tabular">${value}</strong></article>`).join('')}
      </div>`;
    const form = el.querySelector('#profile-form');
    form.onsubmit = async event => {
      event.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const values = Object.fromEntries(new FormData(form));
      await withBusy(form.querySelector('button[type="submit"]'), 'กำลังบันทึก', async () => {
        try {
          await mutateRows(sb.from('ev_user').update({ name: values.name.trim(), phone: values.phone.trim() }).eq('user_id', user.id), 'user_id');
        } catch (error) { reportError(error); return; }
        toast('บันทึกโปรไฟล์แล้ว');
        document.activeElement?.blur?.();
        await draw({ silent: true });
      });
    };
  }

  /* -------------------------------------------------------------
   * Charging
   * ----------------------------------------------------------- */
  async function charge(el) {
    const active = await sb.from('charging_session').select('*, user_vehicle(brand,model,battery_kwh), charger_point(plug_type_code,max_power_kw,price_per_kwh,charging_station(station_name))').eq('user_id', user.id).eq('status', 'Active').maybeSingle();
    if (active.error) throw active.error;
    if (active.data) return showActiveCharge(el, active.data);

    const [carsResult, chargersResult] = await Promise.all([
      sb.from('user_vehicle').select('vehicle_id,brand,model,battery_kwh,plug_type_code').eq('user_id', user.id).order('created_at', { ascending: true }),
      sb.from('charger_point').select('charger_id,plug_type_code,max_power_kw,price_per_kwh,status,charging_station(station_name,district),plug_type_lkp(display_name)').eq('status', 'Available').order('max_power_kw', { ascending: false })
    ]);
    if (carsResult.error) throw carsResult.error;
    if (chargersResult.error) throw chargersResult.error;
    const cars = carsResult.data || [];
    const chargers = chargersResult.data || [];

    if (!cars.length) {
      el.innerHTML = `${sectionTitle('ชาร์จรถ', 'เริ่มชาร์จรถยนต์ไฟฟ้าของคุณ')}${panel(emptyState('ยังไม่มีรถในบัญชี', 'เพิ่มรถก่อนเริ่มชาร์จ', `<button type="button" class="btn primary" id="go-vehicles">${icon('plus', 16)}เพิ่มรถ</button>`))}`;
      el.querySelector('#go-vehicles').onclick = () => goTo('vehicles');
      return;
    }
    if (!cars.some(car => car.vehicle_id === chargeChoice.vehicle_id)) chargeChoice.vehicle_id = cars[0].vehicle_id;

    el.innerHTML = `${sectionTitle('เริ่มชาร์จรถ', 'เลือกรถและหัวชาร์จที่รองรับ')}
      ${panel(`<form id="charge-form" class="form-grid" novalidate data-volatile>
        ${inputLabel('รถยนต์', `<select name="vehicle_id" id="charge-vehicle">${cars.map(car => `<option value="${car.vehicle_id}" ${car.vehicle_id === chargeChoice.vehicle_id ? 'selected' : ''}>${esc(car.brand)} ${esc(car.model)} · ${esc(car.plug_type_code)}</option>`).join('')}</select>`)}
        ${inputLabel('หัวชาร์จ', '<select name="charger_id" id="charge-point" required></select>')}
        ${inputLabel('แบตเตอรี่ปัจจุบัน', `<select name="soc">${[10, 20, 30, 40, 50, 60, 70, 80].map(value => `<option value="${value}" ${String(value) === chargeChoice.soc ? 'selected' : ''}>${value}%</option>`).join('')}</select>`)}
        ${inputLabel('ความเร็วการแสดงผล', `<select name="speed">${[['1', 'ตามเวลาจริง'], ['30', 'เร่ง ×30'], ['120', 'เร่ง ×120']].map(([value, label]) => `<option value="${value}" ${value === chargeChoice.speed ? 'selected' : ''}>${label}</option>`).join('')}</select>`)}
        <div class="form-actions"><button class="btn primary" type="submit">${icon('bolt', 16)}เริ่มชาร์จ</button></div>
      </form>`)}
      ${panel(`<div class="panel-heading"><div><h2>หัวชาร์จที่ว่างตอนนี้</h2><p id="charger-list-caption"></p></div></div><div id="charger-list"></div>`)}`;

    const fillChargers = () => {
      const selectedCar = cars.find(car => car.vehicle_id === el.querySelector('#charge-vehicle').value);
      const matching = chargers.filter(item => item.plug_type_code === selectedCar?.plug_type_code);
      const select = el.querySelector('#charge-point');
      select.innerHTML = matching.length
        ? matching.map(item => `<option value="${item.charger_id}" ${item.charger_id === chargeChoice.charger_id ? 'selected' : ''}>${esc(item.charging_station?.station_name || 'สถานีชาร์จ')} · ${number(item.max_power_kw)} kW · ${money(item.price_per_kwh)}/kWh</option>`).join('')
        : '<option value="">ไม่มีหัวชาร์จว่างที่รองรับรถคันนี้</option>';
      chargeChoice.charger_id = select.value;
      el.querySelector('#charger-list-caption').textContent = selectedCar ? `แสดงหัวที่รองรับ ${selectedCar.brand} ${selectedCar.model} ก่อน` : '';
      const ordered = [...matching, ...chargers.filter(item => !matching.includes(item))];
      el.querySelector('#charger-list').innerHTML = ordered.length
        ? `<div class="data-list">${ordered.map(item => {
          const fits = item.plug_type_code === selectedCar?.plug_type_code;
          return `<div class="data-row ${fits ? '' : 'row-muted'}"><div class="row-icon">${icon('plug', 18)}</div><div class="row-main"><strong>${esc(item.charging_station?.station_name || 'สถานีชาร์จ')}</strong><span>${esc(item.plug_type_lkp?.display_name || item.plug_type_code)} · ${number(item.max_power_kw)} kW</span>${fits ? '<span class="tag ok">ใช้กับรถคันนี้ได้</span>' : '<span class="tag">หัวไม่ตรงกับรถคันนี้</span>'}</div><div class="row-end"><strong>${money(item.price_per_kwh)}</strong><span>ต่อ kWh</span></div></div>`;
        }).join('')}</div>`
        : emptyState('ไม่มีหัวชาร์จว่างในขณะนี้');
    };
    const form = el.querySelector('#charge-form');
    form.addEventListener('change', event => {
      if (event.target.name && event.target.name in chargeChoice) chargeChoice[event.target.name] = event.target.value;
      if (event.target.id === 'charge-vehicle') { chargeChoice.charger_id = ''; fillChargers(); }
    });
    fillChargers();
    form.onsubmit = async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      if (!values.charger_id) { toast('ไม่มีหัวชาร์จว่างที่รองรับรถคันนี้', true); return; }
      await withBusy(form.querySelector('button[type="submit"]'), 'กำลังเริ่มชาร์จ', async () => {
        const result = await sb.rpc('start_charging', { p_vehicle: values.vehicle_id, p_charger: values.charger_id });
        if (result.error) { reportError(result.error); return; }
        try { localStorage.setItem(`ev-sim-${result.data}`, JSON.stringify({ soc: Number(values.soc), speed: Number(values.speed) })); } catch { /* display preference only */ }
        toast('เริ่มชาร์จแล้ว');
        document.activeElement?.blur?.();
        await draw({ silent: true });
      });
    };
  }

  function showActiveCharge(el, session) {
    const car = session.user_vehicle;
    const charger = session.charger_point;
    const station = charger.charging_station?.station_name || 'สถานีชาร์จ';
    let simulation = { soc: 20, speed: 1 };
    try { simulation = JSON.parse(localStorage.getItem(`ev-sim-${session.session_id}`)) || simulation; } catch { /* use safe defaults */ }
    const maxPower = Number(charger.max_power_kw) * 0.8;
    const batteryRoom = Number(car.battery_kwh) * (1 - simulation.soc / 100);
    const calculate = () => {
      const minutes = Math.min((Date.now() - new Date(session.start_time).getTime()) / 60000 * simulation.speed, batteryRoom / maxPower * 60);
      const energy = maxPower * minutes / 60;
      return { minutes, energy, soc: simulation.soc + energy / Number(car.battery_kwh) * 100, estimatedCost: energy * Number(charger.price_per_kwh) };
    };
    el.innerHTML = `${sectionTitle('กำลังชาร์จ', 'ตัวเลขระหว่างชาร์จเป็นค่าประมาณ ยอดจริงจะสรุปเมื่อหยุดชาร์จ')}
      <section class="charging-panel"><div class="charging-header"><span class="live-dot"></span><strong>กำลังชาร์จ</strong><span>${esc(station)}</span></div>
        <div class="charging-ring"><svg viewBox="0 0 220 220"><circle class="ring-track" cx="110" cy="110" r="96"/><circle class="ring-progress" id="charge-ring" cx="110" cy="110" r="96"/></svg><div class="ring-value"><strong id="charge-percent">0</strong><span>%</span></div></div>
        <div class="charging-stats"><div><span>พลังงาน</span><strong id="charge-kwh">0.0 kWh</strong></div><div><span>เวลา</span><strong id="charge-minutes">0 นาที</strong></div><div><span>ค่าใช้จ่ายโดยประมาณ</span><strong id="charge-cost">฿0.00</strong></div></div>
        <p class="charging-caption">${esc(car.brand)} ${esc(car.model)} · ${esc(charger.plug_type_code)} · ${number(charger.max_power_kw)} kW · ${money(charger.price_per_kwh)}/kWh</p>
      </section><button type="button" class="btn danger full" id="stop-charging">หยุดชาร์จ</button>`;
    const circumference = 2 * Math.PI * 96;
    let stopping = false;

    const paint = () => {
      const ring = el.querySelector('#charge-ring');
      if (!ring) return;
      const values = calculate();
      ring.style.strokeDasharray = circumference;
      ring.style.strokeDashoffset = circumference * (1 - Math.min(values.soc, 100) / 100);
      el.querySelector('#charge-percent').textContent = Math.floor(Math.min(values.soc, 100));
      el.querySelector('#charge-kwh').textContent = `${values.energy.toFixed(1)} kWh`;
      el.querySelector('#charge-minutes').textContent = `${Math.floor(values.minutes)} นาที`;
      el.querySelector('#charge-cost').textContent = money(values.estimatedCost);
      if (el.isConnected && values.soc >= 99.95) stopCharging(true);
    };

    const stopCharging = async (automatic = false) => {
      if (stopping) return;
      if (!automatic) {
        const ok = await confirmDialog('หยุดชาร์จ', 'ต้องการหยุดชาร์จตอนนี้ใช่หรือไม่ ระบบจะตัดเงินตามพลังงานที่ได้รับจริง', { confirmText: 'หยุดชาร์จ', cancelText: 'ชาร์จต่อ' });
        if (!ok) return;
      }
      if (stopping) return;
      stopping = true;
      holdView = true;
      clearInterval(activeTimer);
      const button = el.querySelector('#stop-charging');
      if (button) { button.disabled = true; button.textContent = 'กำลังสรุปยอด'; }
      const values = calculate();
      const result = await sb.rpc('stop_charging', { p_session: session.session_id, p_minutes: Math.max(values.minutes, 0.1) });
      if (result.error) {
        stopping = false;
        holdView = false;
        reportError(result.error);
        if (button) { button.disabled = false; button.textContent = 'หยุดชาร์จ'; }
        activeTimer = setInterval(paint, 1000);
        el.chargeTimer = activeTimer;
        return;
      }
      try { localStorage.removeItem(`ev-sim-${session.session_id}`); } catch { /* ignore */ }
      const data = result.data || {};
      el.innerHTML = `${sectionTitle('ชาร์จเสร็จแล้ว', 'ระบบตัดเงินจากวอลเล็ตและออกใบเสร็จให้เรียบร้อย')}
        ${panel(`<div class="receipt-grid"><div><span>พลังงานที่ได้รับ</span><strong>${number(data.energy_kwh)} kWh</strong></div><div><span>ระยะเวลา</span><strong>${number(data.minutes)} นาที</strong></div><div><span>ราคาก่อน VAT</span><strong>${money(data.subtotal)}</strong></div><div><span>VAT 7%</span><strong>${money(data.vat)}</strong></div><div><span>ยอดชำระ</span><strong>${money(data.total_amount)}</strong></div><div><span>ยอดเงินคงเหลือ</span><strong>${money(data.balance)}</strong></div></div><button type="button" class="btn primary" id="charge-done">เสร็จสิ้น</button>`)}`;
      el.querySelector('#charge-done').onclick = () => goTo('overview');
      toast('หยุดชาร์จและตัดเงินเรียบร้อย');
    };

    paint();
    activeTimer = setInterval(paint, 1000);
    el.chargeTimer = activeTimer;
    el.querySelector('#stop-charging').onclick = () => stopCharging(false);
  }

  /* -------------------------------------------------------------
   * Boot + realtime
   * ----------------------------------------------------------- */
  const refresher = createSafeRefresher({
    root,
    delay: 450,
    refresh: () => draw({ silent: true }),
    // The chat page keeps its conversation in the DOM, so realtime never redraws it.
    isBusy: () => editingId !== null || holdView || tab === 'assistant'
  });

  mount();
  await draw();

  const closeRealtime = openRealtime('ev-user', [
    { table: 'ev_user', filter: `user_id=eq.${user.id}` },
    { table: 'user_vehicle', filter: `user_id=eq.${user.id}` },
    { table: 'reservation', filter: `user_id=eq.${user.id}` },
    { table: 'charging_session', filter: `user_id=eq.${user.id}` },
    { table: 'wallet_transaction', filter: `user_id=eq.${user.id}` },
    { table: 'charger_point' }
  ], refresher.schedule);

  return () => {
    disposed = true;
    clearInterval(activeTimer);
    refresher.dispose();
    closeRealtime();
  };
}
