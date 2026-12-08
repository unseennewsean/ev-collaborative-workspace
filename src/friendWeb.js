import { explainSupabaseError } from './supabaseClient.js';
import { renderChat } from './chatWeb.js';

/* ---------------------------------------------------------------
 * Partner workspace: station operators manage stations, chargers,
 * prices and the booking queue. Changes are written straight to the
 * shared tables, so the driver app sees them on its next refresh.
 * ------------------------------------------------------------- */

const number = value => Number(value || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const money = value => `฿${Number(value || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthLabel = value => value ? new Date(value).toLocaleDateString('th-TH', { month: 'short', year: '2-digit' }) : '—';
const dateLabel = value => value ? new Date(value).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' }) : '—';
const timeLabel = value => value ? new Date(value).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '—';

const CHARGER_STATUSES = ['Available', 'Charging', 'Reserved', 'Faulted', 'Offline'];
const BOOKING_STATUSES = ['Pending', 'Confirmed', 'Completed', 'Cancelled', 'No-Show'];
const STATUS_LABEL = {
  Available: 'ว่าง', Charging: 'กำลังชาร์จ', Reserved: 'ถูกจอง', Faulted: 'ขัดข้อง', Offline: 'ออฟไลน์',
  Pending: 'รอยืนยัน', Confirmed: 'ยืนยันแล้ว', Completed: 'เสร็จสิ้น', Cancelled: 'ยกเลิกแล้ว', 'No-Show': 'ไม่มาตามนัด'
};
const STATUS_TONE = {
  Available: 'success', Charging: 'info', Reserved: 'warning', Faulted: 'danger', Offline: 'neutral',
  Pending: 'warning', Confirmed: 'info', Completed: 'success', Cancelled: 'neutral', 'No-Show': 'danger'
};
/** Allowed booking moves from each status (terminal statuses have none). */
const BOOKING_FLOW = {
  Pending: [['Confirmed', 'ยืนยัน', 'primary'], ['Cancelled', 'ปฏิเสธ', 'danger']],
  Confirmed: [['Completed', 'ใช้บริการแล้ว', 'primary'], ['No-Show', 'ไม่มาตามนัด', 'secondary'], ['Cancelled', 'ยกเลิก', 'danger']]
};

const badge = status => `<span class="status ${STATUS_TONE[status] || 'neutral'}">${STATUS_LABEL[status] || status || '—'}</span>`;
const panel = (content, extraClass = '') => `<section class="panel ${extraClass}">${content}</section>`;
const heading = (title, description, aside = '') => `<div class="section-heading"><div><h1>${title}</h1><p>${description}</p></div>${aside}</div>`;
const field = (label, input, hint = '') => `<label class="field"><span>${label}</span>${input}${hint ? `<small class="field-hint">${hint}</small>` : ''}</label>`;
const emptyState = (message, detail = '') => `<div class="empty-state"><span class="empty-icon">${message}</span>${detail ? `<p>${detail}</p>` : ''}</div>`;
const skeleton = '<div class="skeleton-block"></div><div class="skeleton-block short"></div><div class="skeleton-grid"><i></i><i></i><i></i></div>';

export async function renderFriendWeb(root, context) {
  const { user, supabase: sb, toast, reportError, icon, escapeHtml: esc, confirmDialog, mutateRows, createSafeRefresher, openRealtime } = context;

  let page = 'dashboard';
  let disposed = false;
  let drawToken = 0;
  let canManage = true;
  let roleLabel = 'ผู้ดูแลสถานี';
  let busy = false;

  // Remembered UI state so a refresh never resets what the operator is looking at
  const stationFilter = { q: '', status: 'all', plug: 'all' };
  let addMode = 'charger';
  const queueFilter = { status: 'open', q: '', range: 'upcoming' };

  const run = async (result) => {
    const { data, error } = await result;
    if (error) throw error;
    return data || [];
  };

  /* -------------------------------------------------------------
   * Role: decides whether management controls are enabled
   * ----------------------------------------------------------- */
  const loadRole = async () => {
    const { data, error } = await sb.from('ev_user').select('role').eq('user_id', user.id).maybeSingle();
    if (error || !data || !('role' in data)) {
      // Role column not available: leave controls on and let the database decide.
      canManage = true;
      roleLabel = 'ผู้ดูแลสถานี';
      return;
    }
    canManage = ['operator', 'admin'].includes(data.role);
    roleLabel = data.role === 'admin' ? 'ผู้ดูแลระบบ' : data.role === 'operator' ? 'ผู้ดูแลสถานี' : 'ผู้ชม';
  };

  // A write that touched no rows here means the database did not grant partner rights.
  const reportWrite = error => {
    if (error?.code === 'NO_ROWS' || error?.code === '42501') {
      toast('บัญชีนี้ยังไม่มีสิทธิ์ผู้ดูแลสถานี ต้องตั้งค่า role เป็น operator ในฐานข้อมูลก่อน', true);
      console.error('[EV Workspace]', error);
      return;
    }
    reportError(error);
  };

  const lockAttr = () => (canManage ? '' : 'disabled');
  const accessBanner = () => canManage ? '' : `<div class="access-banner">${icon('shield', 18)}<div><strong>บัญชีนี้ดูข้อมูลได้อย่างเดียว</strong><p>หากต้องการเพิ่มสถานี ปรับราคา หรือยืนยันการจอง กรุณาขอสิทธิ์ผู้ดูแลสถานีจากผู้ดูแลระบบ</p></div></div>`;

  /* -------------------------------------------------------------
   * Layout
   * ----------------------------------------------------------- */
  const NAV = [['dashboard', 'grid', 'ภาพรวม'], ['stations', 'partner', 'สถานีและหัวชาร์จ'], ['queue', 'list', 'คิวการจอง'], ['revenue', 'chart', 'รายได้'], ['assistant', 'spark', 'ผู้ช่วย AI']];

  const mount = () => {
    root.innerHTML = `<aside class="local-nav partner-nav" aria-label="เมนูผู้ดูแลสถานี">
      <div class="nav-caption">PARTNER CONSOLE</div>
      ${NAV.map(([key, ico, label]) => `<button type="button" class="local-nav-item" data-page="${key}">${icon(ico, 17)}<span>${label}</span><em class="nav-count" data-count="${key}"></em></button>`).join('')}
      <div class="nav-identity"><span class="nav-identity-icon">${icon('shield', 15)}</span><div><strong>${esc(user.user_metadata?.name || user.email || '')}</strong><small data-role-label>${esc(roleLabel)}</small></div></div>
    </aside><div class="content-area">${skeleton}</div>`;
    root.querySelectorAll('[data-page]').forEach(button => { button.onclick = () => goTo(button.dataset.page); });
  };

  const goTo = next => {
    page = next;
    draw().catch(reportError);
  };

  const setPendingCount = count => {
    const node = root.querySelector('[data-count="queue"]');
    if (node) node.textContent = count ? String(count) : '';
  };

  const assistant = el => renderChat(el, context, { scope: 'partner' });
  const pages = { dashboard, stations, queue, revenue, assistant };

  async function draw({ silent = false } = {}) {
    if (disposed) return;
    const token = ++drawToken;
    root.querySelectorAll('[data-page]').forEach(button => {
      const active = button.dataset.page === page;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    const roleNode = root.querySelector('[data-role-label]');
    if (roleNode) roleNode.textContent = roleLabel;
    const current = root.querySelector('.content-area');
    if (!silent && current) current.innerHTML = skeleton;
    const target = document.createElement('div');
    target.className = 'content-area';
    try {
      await pages[page](target);
    } catch (error) {
      target.innerHTML = `<section class="panel error-panel"><h2>โหลดข้อมูลไม่สำเร็จ</h2><p>${esc(explainSupabaseError(error))}</p><button type="button" class="btn secondary" data-retry>${icon('refresh', 16)}ลองอีกครั้ง</button></section>`;
      target.querySelector('[data-retry]').onclick = () => draw().catch(reportError);
      reportError(error);
    }
    if (disposed || token !== drawToken) return;
    const live = root.querySelector('.content-area');
    if (live) live.replaceWith(target); else root.appendChild(target);
  }

  const refreshPendingBadge = async () => {
    const { count, error } = await sb.from('reservation').select('reservation_id', { count: 'exact', head: true }).eq('status', 'Pending');
    if (!error) setPendingCount(count || 0);
  };

  /* -------------------------------------------------------------
   * Dashboard
   * ----------------------------------------------------------- */
  async function dashboard(el) {
    const [revenueRows, utilization, availability, reservations] = await Promise.all([
      run(sb.from('v_monthly_revenue').select('*').order('month', { ascending: true })),
      run(sb.from('v_station_utilization').select('*').order('revenue_thb', { ascending: false })),
      run(sb.from('v_charger_availability').select('*').order('station_name')),
      run(sb.from('v_reservation_summary').select('*').order('total_reservations', { ascending: false }))
    ]);
    const totalRevenue = revenueRows.reduce((sum, item) => sum + Number(item.revenue_thb || 0), 0);
    const totalSessions = revenueRows.reduce((sum, item) => sum + Number(item.sessions || 0), 0);
    const totalEnergy = revenueRows.reduce((sum, item) => sum + Number(item.total_kwh || 0), 0);
    const online = availability.filter(item => ['Available', 'Reserved', 'Charging'].includes(item.status)).length;
    const needsAttention = availability.filter(item => ['Faulted', 'Offline'].includes(item.status));
    const upcoming = reservations.reduce((sum, item) => sum + Number(item.upcoming || 0), 0);
    const maxRevenue = Math.max(1, ...revenueRows.map(item => Number(item.revenue_thb || 0)));
    const topStations = utilization.slice(0, 5);
    const maxStation = Math.max(1, ...topStations.map(item => Number(item.revenue_thb || 0)));
    const preview = availability.slice(0, 8);

    el.innerHTML = `${heading('ภาพรวมเครือข่าย', 'สรุปผลการให้บริการและสถานะหัวชาร์จทุกสถานี')}
      ${accessBanner()}
      <div class="metric-grid four">
        <article class="metric-card"><span>รายได้รวม</span><strong class="tabular">${money(totalRevenue)}</strong><small>ทุกเซสชันที่ชาร์จสำเร็จ</small></article>
        <article class="metric-card"><span>เซสชันที่สำเร็จ</span><strong class="tabular">${number(totalSessions)}</strong><small>นับตั้งแต่เปิดให้บริการ</small></article>
        <article class="metric-card"><span>พลังงานที่จ่าย</span><strong class="tabular">${number(totalEnergy)} <small>kWh</small></strong><small>รวมทุกสถานี</small></article>
        <article class="metric-card"><span>หัวชาร์จที่ให้บริการได้</span><strong class="tabular">${number(online)}<small> / ${number(availability.length)}</small></strong><small>${needsAttention.length ? `${number(needsAttention.length)} หัวต้องตรวจสอบ` : 'ทุกหัวทำงานปกติ'}</small></article>
      </div>
      ${upcoming ? panel(`<div class="inline-callout">${icon('calendar', 19)}<div><strong>มีการจองที่กำลังจะถึง ${number(upcoming)} รายการ</strong><p>ตรวจสอบและยืนยันคิวเพื่อให้ผู้ขับขี่รู้สถานะทันที</p></div><button type="button" class="btn primary" id="go-queue">เปิดคิวการจอง</button></div>`) : ''}
      <div class="two-column">
        ${panel(`<div class="panel-heading"><div><h2>รายได้รายเดือน</h2><p>ตามเดือนที่เริ่มชาร์จ</p></div></div>${revenueRows.length ? `<div class="chart-bars">${revenueRows.map(item => `<div class="chart-column"><div class="chart-value">${money(item.revenue_thb)}</div><div class="chart-track"><i style="height:${Math.max(3, Number(item.revenue_thb || 0) / maxRevenue * 100)}%"></i></div><span>${monthLabel(item.month)}</span></div>`).join('')}</div>` : emptyState('ยังไม่มีรายได้')}`)}
        ${panel(`<div class="panel-heading"><div><h2>สถานีรายได้สูงสุด</h2><p>5 อันดับจากรายได้สะสม</p></div></div>${topStations.length ? `<div class="rank-list">${topStations.map((item, index) => `<div class="rank-row"><span class="rank-number">${String(index + 1).padStart(2, '0')}</span><div class="rank-main"><strong>${esc(item.station_name)}</strong><span>${esc(item.district)} · ${number(item.completed_sessions)} เซสชัน</span><div class="rank-track"><i style="width:${Number(item.revenue_thb || 0) / maxStation * 100}%"></i></div></div><strong class="tabular">${money(item.revenue_thb)}</strong></div>`).join('')}</div>` : emptyState('ยังไม่มีข้อมูลสถานี')}`)}
      </div>
      ${panel(`<div class="panel-heading"><div><h2>สถานะหัวชาร์จ</h2><p>ตัวอย่าง ${preview.length} จาก ${availability.length} หัว</p></div><button type="button" class="text-button" id="partner-stations">จัดการทั้งหมด</button></div>${statusSummary(availability)}${preview.length ? `<div class="table-wrap"><table><thead><tr><th>สถานี</th><th>เขต</th><th>หัวชาร์จ</th><th>กำลังไฟ</th><th>ราคา/kWh</th><th>สถานะ</th></tr></thead><tbody>${preview.map(item => `<tr><td>${esc(item.station_name)}</td><td>${esc(item.district)}</td><td>${esc(item.plug_type)}</td><td class="tabular">${number(item.max_power_kw)} kW</td><td class="tabular">${money(item.price_per_kwh)}</td><td>${badge(item.status)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('ยังไม่มีหัวชาร์จในระบบ')}`)}
      ${panel(`<div class="panel-heading"><div><h2>สรุปการจองรายสถานี</h2><p>ใช้อัตราไม่มาตามนัดเพื่อติดตามสถานีที่มีปัญหา</p></div></div>${reservationTable(reservations)}`)}`;
    el.querySelector('#partner-stations').onclick = () => goTo('stations');
    el.querySelector('#go-queue')?.addEventListener('click', () => { queueFilter.status = 'open'; goTo('queue'); });
  }

  function statusSummary(rows) {
    if (!rows.length) return '';
    const counts = rows.reduce((acc, item) => { acc[item.status] = (acc[item.status] || 0) + 1; return acc; }, {});
    return `<div class="status-summary">${CHARGER_STATUSES.filter(status => counts[status]).map(status => `<div class="status-count"><span>${badge(status)}</span><strong class="tabular">${counts[status]}</strong></div>`).join('')}</div>`;
  }

  function reservationTable(rows) {
    if (!rows.length) return emptyState('ยังไม่มีการจอง');
    return `<div class="table-wrap"><table><thead><tr><th>สถานี</th><th>ทั้งหมด</th><th>สำเร็จ</th><th>ยกเลิก</th><th>ไม่มาตามนัด</th><th>กำลังจะถึง</th><th>อัตราไม่มาตามนัด</th></tr></thead><tbody>${rows.map(item => `<tr><td>${esc(item.station_name)}</td><td class="tabular">${number(item.total_reservations)}</td><td class="tabular">${number(item.completed)}</td><td class="tabular">${number(item.cancelled)}</td><td class="tabular">${number(item.no_show)}</td><td class="tabular">${number(item.upcoming)}</td><td class="tabular ${Number(item.no_show_rate_pct) >= 20 ? 'negative' : ''}">${number(item.no_show_rate_pct)}%</td></tr>`).join('')}</tbody></table></div>`;
  }

  /* -------------------------------------------------------------
   * Stations & chargers (create, status, price)
   * ----------------------------------------------------------- */
  async function stations(el) {
    const [stationRows, plugs, utilization] = await Promise.all([
      run(sb.from('charging_station').select('station_id,station_name,district,address,operating_hours,location_lat_long,charger_point(charger_id,plug_type_code,max_power_kw,price_per_kwh,status)').order('station_name', { ascending: true })),
      run(sb.from('plug_type_lkp').select('*').order('plug_type_code')),
      run(sb.from('v_station_utilization').select('*'))
    ]);
    const plugName = code => plugs.find(plug => plug.plug_type_code === code)?.display_name || code;
    const plugCurrent = code => plugs.find(plug => plug.plug_type_code === code)?.current_type || '';
    // Every charger in the network, no row limit
    const chargers = stationRows.flatMap(station => (station.charger_point || []).map(charger => ({
      ...charger,
      station_id: station.station_id,
      station_name: station.station_name,
      district: station.district
    }))).sort((a, b) => a.station_name.localeCompare(b.station_name, 'th') || Number(b.max_power_kw) - Number(a.max_power_kw));
    const count = status => chargers.filter(item => item.status === status).length;
    const usageByStation = new Map(utilization.map(item => [item.station_id, item]));

    el.innerHTML = `${heading('สถานีและหัวชาร์จ', 'เพิ่มสถานี เพิ่มหัวชาร์จ ปรับราคา และเปลี่ยนสถานะได้ทันที')}
      ${accessBanner()}
      <div class="metric-grid four">
        <article class="metric-card"><span>สถานี / หัวชาร์จ</span><strong class="tabular">${number(stationRows.length)} <small>/ ${number(chargers.length)}</small></strong><small>ทั้งหมดในเครือข่าย</small></article>
        <article class="metric-card"><span>ว่าง</span><strong class="tabular">${number(count('Available'))}</strong><small>พร้อมให้จอง</small></article>
        <article class="metric-card"><span>กำลังชาร์จ / ถูกจอง</span><strong class="tabular">${number(count('Charging'))} <small>/ ${number(count('Reserved'))}</small></strong><small>กำลังให้บริการ</small></article>
        <article class="metric-card"><span>ขัดข้อง / ออฟไลน์</span><strong class="tabular">${number(count('Faulted'))} <small>/ ${number(count('Offline'))}</small></strong><small>${count('Faulted') + count('Offline') ? 'ต้องส่งช่างตรวจสอบ' : 'ไม่มีหัวที่มีปัญหา'}</small></article>
      </div>
      ${panel(`<div class="panel-heading"><div><h2>เพิ่มข้อมูลใหม่</h2><p>หัวชาร์จที่เพิ่มจะแสดงในแอปผู้ใช้งานทันทีเมื่อสถานะเป็น "ว่าง"</p></div>
          <div class="segmented" role="tablist"><button type="button" role="tab" data-add-mode="charger" class="${addMode === 'charger' ? 'selected' : ''}">${icon('plug', 15)}หัวชาร์จ</button><button type="button" role="tab" data-add-mode="station" class="${addMode === 'station' ? 'selected' : ''}">${icon('pin', 15)}สถานี</button></div></div>
        ${addMode === 'charger' ? chargerForm(stationRows, plugs) : stationForm()}`)}
      ${panel(`<div class="panel-heading"><div><h2>หัวชาร์จทั้งหมด</h2><p id="charger-count"></p></div></div>
        <div class="filter-bar" data-volatile>
          <label class="search-field">${icon('search', 16)}<input type="search" id="charger-search" placeholder="ค้นหาชื่อสถานีหรือเขต" value="${esc(stationFilter.q)}" autocomplete="off" /></label>
          <select id="charger-status-filter" aria-label="กรองตามสถานะ"><option value="all">ทุกสถานะ</option>${CHARGER_STATUSES.map(status => `<option value="${status}" ${stationFilter.status === status ? 'selected' : ''}>${STATUS_LABEL[status]} (${count(status)})</option>`).join('')}</select>
          <select id="charger-plug-filter" aria-label="กรองตามประเภทหัว"><option value="all">ทุกประเภทหัว</option>${plugs.map(plug => `<option value="${esc(plug.plug_type_code)}" ${stationFilter.plug === plug.plug_type_code ? 'selected' : ''}>${esc(plug.display_name)}</option>`).join('')}</select>
          <button type="button" class="btn small secondary" id="clear-filters">ล้างตัวกรอง</button>
        </div>
        <div class="table-wrap"><table class="manage-table"><thead><tr><th>สถานี</th><th>หัวชาร์จ</th><th>กำลังไฟ</th><th>ราคา/kWh</th><th>สถานะ</th></tr></thead><tbody id="charger-rows"></tbody></table></div>`)}
      ${panel(`<div class="panel-heading"><div><h2>ข้อมูลรายสถานี</h2><p>รวมสถานีที่ยังไม่มีหัวชาร์จ</p></div></div><div class="table-wrap"><table><thead><tr><th>สถานี</th><th>เขต</th><th>เวลาเปิด</th><th>หัวชาร์จ</th><th>เซสชันสำเร็จ</th><th>พลังงาน</th><th>รายได้</th><th>เวลาเฉลี่ย</th></tr></thead><tbody>${stationRows.map(station => {
        const usage = usageByStation.get(station.station_id) || {};
        const chargerCount = (station.charger_point || []).length;
        return `<tr><td><strong class="cell-title">${esc(station.station_name)}</strong><span class="cell-sub">${esc(station.address)}</span></td><td>${esc(station.district)}</td><td>${esc(hoursLabel(station.operating_hours))}</td><td class="tabular">${chargerCount ? number(chargerCount) : '<span class="tag warn">ยังไม่มีหัว</span>'}</td><td class="tabular">${number(usage.completed_sessions)}</td><td class="tabular">${number(usage.total_kwh)} kWh</td><td class="tabular">${money(usage.revenue_thb)}</td><td class="tabular">${usage.avg_session_min ? `${number(usage.avg_session_min)} นาที` : '—'}</td></tr>`;
      }).join('')}</tbody></table></div>`)}`;

    /* ---- add forms ---- */
    el.querySelectorAll('[data-add-mode]').forEach(button => {
      button.onclick = () => { addMode = button.dataset.addMode; stations(el).catch(reportError); };
    });
    bindChargerForm(el, stationRows);
    bindStationForm(el);

    /* ---- list + filters (only the rows re-render, so the search box keeps focus) ---- */
    const tbody = el.querySelector('#charger-rows');
    const renderRows = () => {
      const q = stationFilter.q.trim().toLowerCase();
      const visible = chargers.filter(item =>
        (!q || item.station_name.toLowerCase().includes(q) || (item.district || '').toLowerCase().includes(q))
        && (stationFilter.status === 'all' || item.status === stationFilter.status)
        && (stationFilter.plug === 'all' || item.plug_type_code === stationFilter.plug));
      el.querySelector('#charger-count').textContent = `แสดง ${number(visible.length)} จาก ${number(chargers.length)} หัว`;
      tbody.innerHTML = visible.length ? visible.map(item => `<tr data-row="${item.charger_id}" data-dirty-scope>
          <td><strong class="cell-title">${esc(item.station_name)}</strong><span class="cell-sub">${esc(item.district)}</span></td>
          <td>${esc(plugName(item.plug_type_code))} <span class="cell-sub inline">${esc(plugCurrent(item.plug_type_code))}</span></td>
          <td class="tabular">${number(item.max_power_kw)} kW</td>
          <td><div class="price-editor"><span>฿</span><input type="number" min="0" max="100" step="0.01" value="${Number(item.price_per_kwh).toFixed(2)}" data-price="${item.charger_id}" data-original="${Number(item.price_per_kwh).toFixed(2)}" aria-label="ราคาต่อ kWh" ${lockAttr()} /><button type="button" class="btn small primary" data-save-price="${item.charger_id}" hidden>บันทึก</button></div></td>
          <td><div class="status-editor"><span class="status-dot ${STATUS_TONE[item.status]}"></span><select data-status="${item.charger_id}" data-current="${item.status}" data-volatile aria-label="สถานะหัวชาร์จ" ${lockAttr()}>${CHARGER_STATUSES.map(status => `<option value="${status}" ${status === item.status ? 'selected' : ''}>${STATUS_LABEL[status]}</option>`).join('')}</select></div></td>
        </tr>`).join('')
        : `<tr><td colspan="5">${emptyState('ไม่พบหัวชาร์จที่ตรงกับตัวกรอง', 'ลองเปลี่ยนคำค้นหาหรือสถานะ')}</td></tr>`;
      bindRowActions();
    };

    const bindRowActions = () => {
      tbody.querySelectorAll('[data-price]').forEach(input => {
        const save = tbody.querySelector(`[data-save-price="${input.dataset.price}"]`);
        input.addEventListener('input', () => { save.hidden = Number(input.value).toFixed(2) === input.dataset.original; });
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); save.click(); }
          if (event.key === 'Escape') { input.value = input.dataset.original; save.hidden = true; input.closest('tr').removeAttribute('data-dirty'); input.blur(); }
        });
        save.onclick = async () => {
          const price = Number(input.value);
          if (!Number.isFinite(price) || price < 0 || price > 100) { toast('ราคาต่อหน่วยต้องอยู่ระหว่าง 0 ถึง 100 บาท', true); input.focus(); return; }
          save.disabled = true;
          busy = true;
          try {
            await mutateRows(sb.from('charger_point').update({ price_per_kwh: Number(price.toFixed(2)) }).eq('charger_id', input.dataset.price), 'charger_id');
            const charger = chargers.find(item => item.charger_id === input.dataset.price);
            if (charger) charger.price_per_kwh = Number(price.toFixed(2));
            input.dataset.original = price.toFixed(2);
            input.value = price.toFixed(2);
            save.hidden = true;
            input.closest('tr').removeAttribute('data-dirty');
            toast(`ปรับราคาเป็น ${money(price)}/kWh แล้ว`);
          } catch (error) {
            reportWrite(error);
          } finally {
            save.disabled = false;
            busy = false;
            refresher.flush();
          }
        };
      });
      tbody.querySelectorAll('[data-status]').forEach(select => {
        select.onchange = async () => {
          const previous = select.dataset.current;
          const next = select.value;
          const charger = chargers.find(item => item.charger_id === select.dataset.status);
          if (previous === 'Charging' && next !== 'Charging') {
            const ok = await confirmDialog('หัวนี้กำลังมีผู้ใช้ชาร์จอยู่', `การเปลี่ยนเป็น "${STATUS_LABEL[next]}" ไม่ได้หยุดการชาร์จของผู้ใช้ เปลี่ยนสถานะต่อหรือไม่`, { confirmText: 'เปลี่ยนสถานะ' });
            if (!ok) { select.value = previous; return; }
          } else if (['Faulted', 'Offline'].includes(next)) {
            const ok = await confirmDialog(`ปิดหัวชาร์จเป็น "${STATUS_LABEL[next]}"`, `${charger?.station_name || 'หัวชาร์จนี้'} จะไม่แสดงให้ผู้ใช้จองหรือเริ่มชาร์จจนกว่าจะเปลี่ยนกลับเป็น "ว่าง"`, { confirmText: 'ยืนยัน' });
            if (!ok) { select.value = previous; return; }
          }
          select.disabled = true;
          busy = true;
          try {
            await mutateRows(sb.from('charger_point').update({ status: next }).eq('charger_id', select.dataset.status), 'charger_id');
            if (charger) charger.status = next;
            select.dataset.current = next;
            const dot = select.parentElement.querySelector('.status-dot');
            if (dot) dot.className = `status-dot ${STATUS_TONE[next]}`;
            toast(`เปลี่ยนสถานะเป็น "${STATUS_LABEL[next]}" แล้ว`);
          } catch (error) {
            select.value = previous;
            reportWrite(error);
          } finally {
            select.disabled = !canManage;
            busy = false;
            select.blur();
            refresher.flush();
          }
        };
      });
    };

    el.querySelector('#charger-search').addEventListener('input', event => { stationFilter.q = event.target.value; renderRows(); });
    el.querySelector('#charger-status-filter').addEventListener('change', event => { stationFilter.status = event.target.value; renderRows(); });
    el.querySelector('#charger-plug-filter').addEventListener('change', event => { stationFilter.plug = event.target.value; renderRows(); });
    el.querySelector('#clear-filters').onclick = () => {
      Object.assign(stationFilter, { q: '', status: 'all', plug: 'all' });
      el.querySelector('#charger-search').value = '';
      el.querySelector('#charger-status-filter').value = 'all';
      el.querySelector('#charger-plug-filter').value = 'all';
      renderRows();
    };
    renderRows();
  }

  function hoursLabel(value) {
    if (!value) return '—';
    return /^24\s*hours?$/i.test(value) ? 'เปิด 24 ชั่วโมง' : `${value} น.`;
  }

  function chargerForm(stationRows, plugs) {
    if (!stationRows.length) return emptyState('ยังไม่มีสถานีในระบบ', 'เพิ่มสถานีก่อน แล้วจึงเพิ่มหัวชาร์จ');
    return `<form id="charger-form" class="form-grid three-col" novalidate>
      ${field('สถานี', `<select name="station_id" required ${lockAttr()}>${stationRows.map(station => `<option value="${station.station_id}">${esc(station.station_name)} · ${esc(station.district)}</option>`).join('')}</select>`)}
      ${field('ประเภทหัวชาร์จ', `<select name="plug_type_code" required ${lockAttr()}>${plugs.map(plug => `<option value="${esc(plug.plug_type_code)}">${esc(plug.display_name)} (${esc(plug.current_type)})</option>`).join('')}</select>`)}
      ${field('สถานะเริ่มต้น', `<select name="status" ${lockAttr()}><option value="Available">ว่าง (เปิดให้จองทันที)</option><option value="Offline">ออฟไลน์ (ยังไม่เปิดใช้งาน)</option></select>`)}
      ${field('กำลังไฟสูงสุด (kW)', `<input name="max_power_kw" type="number" min="3" max="400" step="0.1" placeholder="เช่น 22 หรือ 120" required ${lockAttr()} />`, 'AC 3–22 kW · DC 50–400 kW')}
      ${field('ราคาต่อหน่วย (บาท/kWh)', `<input name="price_per_kwh" type="number" min="0" max="100" step="0.01" placeholder="เช่น 7.50" required ${lockAttr()} />`, 'ราคารวม VAT แล้ว')}
      <div class="form-actions"><button class="btn primary" type="submit" ${lockAttr()}>${icon('plus', 16)}เพิ่มหัวชาร์จ</button></div>
    </form>`;
  }

  function stationForm() {
    return `<form id="station-form" class="form-grid three-col" novalidate>
      ${field('ชื่อสถานี', `<input name="station_name" required maxlength="80" placeholder="เช่น Bang Na EV Hub" ${lockAttr()} />`)}
      ${field('เขต / อำเภอ', `<input name="district" required maxlength="60" placeholder="เช่น Bang Na" ${lockAttr()} />`)}
      ${field('พิกัด (ละติจูด,ลองจิจูด)', `<input name="location_lat_long" required placeholder="13.6680,100.6050" pattern="-?\\d{1,2}(\\.\\d+)?\\s*,\\s*-?\\d{1,3}(\\.\\d+)?" ${lockAttr()} />`)}
      <div class="field span-2"><span>ที่อยู่</span><input name="address" required maxlength="200" placeholder="ถนน แขวง เขต จังหวัด" ${lockAttr()} /></div>
      <div class="field"><span>เวลาเปิดให้บริการ</span>
        <div class="hours-row"><label class="toggle"><input type="checkbox" name="all_day" checked ${lockAttr()} /><span>24 ชั่วโมง</span></label>
        <input type="time" name="open_time" value="06:00" disabled aria-label="เวลาเปิด" /><span class="hours-sep">ถึง</span><input type="time" name="close_time" value="22:00" disabled aria-label="เวลาปิด" /></div></div>
      <div class="form-actions"><button class="btn primary" type="submit" ${lockAttr()}>${icon('plus', 16)}เพิ่มสถานี</button></div>
    </form>`;
  }

  function bindChargerForm(el, stationRows) {
    const form = el.querySelector('#charger-form');
    if (!form) return;
    form.onsubmit = async event => {
      event.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const values = Object.fromEntries(new FormData(form));
      const payload = {
        station_id: values.station_id,
        plug_type_code: values.plug_type_code,
        max_power_kw: Number(values.max_power_kw),
        price_per_kwh: Number(Number(values.price_per_kwh).toFixed(2)),
        status: values.status
      };
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      busy = true;
      try {
        const { error } = await sb.from('charger_point').insert(payload);
        if (error) throw error;
        const station = stationRows.find(item => item.station_id === payload.station_id);
        toast(`เพิ่มหัวชาร์จที่ ${station?.station_name || 'สถานี'} แล้ว`);
        busy = false;
        await draw({ silent: true });
      } catch (error) {
        reportWrite(error);
      } finally {
        busy = false;
        if (button.isConnected) button.disabled = !canManage;
      }
    };
  }

  function bindStationForm(el) {
    const form = el.querySelector('#station-form');
    if (!form) return;
    const allDay = form.querySelector('[name="all_day"]');
    const syncHours = () => {
      form.open_time.disabled = allDay.checked || !canManage;
      form.close_time.disabled = allDay.checked || !canManage;
    };
    allDay.addEventListener('change', syncHours);
    syncHours();
    form.onsubmit = async event => {
      event.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const values = Object.fromEntries(new FormData(form));
      let hours = '24 hours';
      if (!allDay.checked) {
        if (!form.open_time.value || !form.close_time.value || form.open_time.value >= form.close_time.value) {
          toast('เวลาปิดต้องอยู่หลังเวลาเปิด', true);
          return;
        }
        hours = `${form.open_time.value}-${form.close_time.value}`;
      }
      const [lat, lng] = values.location_lat_long.split(',').map(part => Number(part.trim()));
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        toast('พิกัดไม่ถูกต้อง กรุณากรอกในรูปแบบ 13.7563,100.5018', true);
        return;
      }
      const payload = {
        station_name: values.station_name.trim(),
        district: values.district.trim(),
        address: values.address.trim(),
        location_lat_long: `${lat.toFixed(4)},${lng.toFixed(4)}`,
        operating_hours: hours
      };
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      busy = true;
      try {
        const { error } = await sb.from('charging_station').insert(payload);
        if (error) throw error;
        toast(`เพิ่มสถานี ${payload.station_name} แล้ว เพิ่มหัวชาร์จให้สถานีนี้ได้เลย`);
        addMode = 'charger';
        busy = false;
        await draw({ silent: true });
      } catch (error) {
        reportWrite(error);
      } finally {
        busy = false;
        if (button.isConnected) button.disabled = !canManage;
      }
    };
  }

  /* -------------------------------------------------------------
   * Booking queue (status management)
   * ----------------------------------------------------------- */
  async function queue(el) {
    const rows = await run(sb.from('reservation')
      .select('reservation_id,reserved_time,duration_min,status,created_at,user_id,ev_user(name,phone,email),charger_point(charger_id,plug_type_code,max_power_kw,charging_station(station_name,district))')
      .order('reserved_time', { ascending: true })
      .limit(1000));
    const now = Date.now();
    const endOf = item => new Date(item.reserved_time).getTime() + Number(item.duration_min || 0) * 60000;
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date(startOfToday); endOfToday.setDate(endOfToday.getDate() + 1);
    const counts = BOOKING_STATUSES.reduce((acc, status) => ({ ...acc, [status]: rows.filter(item => item.status === status).length }), {});
    const openCount = counts.Pending + counts.Confirmed;
    setPendingCount(counts.Pending);

    const tabs = [['open', 'ต้องดำเนินการ', openCount], ...BOOKING_STATUSES.map(status => [status, STATUS_LABEL[status], counts[status]]), ['all', 'ทั้งหมด', rows.length]];

    el.innerHTML = `${heading('คิวการจอง', 'ยืนยันหรือปิดการจองของผู้ขับขี่ สถานะจะแสดงในแอปผู้ใช้งานทันที')}
      ${accessBanner()}
      <div class="metric-grid four">
        <article class="metric-card"><span>รอยืนยัน</span><strong class="tabular">${number(counts.Pending)}</strong><small>ควรตอบกลับภายในวัน</small></article>
        <article class="metric-card"><span>ยืนยันแล้ว</span><strong class="tabular">${number(counts.Confirmed)}</strong><small>รอผู้ขับขี่เข้าใช้บริการ</small></article>
        <article class="metric-card"><span>วันนี้</span><strong class="tabular">${number(rows.filter(item => { const t = new Date(item.reserved_time); return t >= startOfToday && t < endOfToday; }).length)}</strong><small>การจองทุกสถานะในวันนี้</small></article>
        <article class="metric-card"><span>ไม่มาตามนัด</span><strong class="tabular">${number(counts['No-Show'])}</strong><small>${rows.length ? `${number(counts['No-Show'] / rows.length * 100)}% ของการจองทั้งหมด` : '—'}</small></article>
      </div>
      ${panel(`<div class="tab-strip" role="tablist" data-volatile>${tabs.map(([key, label, total]) => `<button type="button" role="tab" data-queue-status="${key}" class="${queueFilter.status === key ? 'selected' : ''}">${label}<span class="tab-count">${number(total)}</span></button>`).join('')}</div>
        <div class="filter-bar" data-volatile>
          <label class="search-field">${icon('search', 16)}<input type="search" id="queue-search" placeholder="ค้นหาชื่อลูกค้า เบอร์โทร หรือสถานี" value="${esc(queueFilter.q)}" autocomplete="off" /></label>
          <select id="queue-range" aria-label="ช่วงเวลา"><option value="upcoming" ${queueFilter.range === 'upcoming' ? 'selected' : ''}>ตั้งแต่วันนี้เป็นต้นไป</option><option value="today" ${queueFilter.range === 'today' ? 'selected' : ''}>เฉพาะวันนี้</option><option value="past" ${queueFilter.range === 'past' ? 'selected' : ''}>ย้อนหลัง</option><option value="all" ${queueFilter.range === 'all' ? 'selected' : ''}>ทุกช่วงเวลา</option></select>
          <span class="filter-result" id="queue-result"></span>
        </div>
        <div class="table-wrap"><table class="manage-table"><thead><tr><th>วันและเวลา</th><th>ลูกค้า</th><th>สถานี / หัวชาร์จ</th><th>สถานะ</th><th class="align-right">ดำเนินการ</th></tr></thead><tbody id="queue-rows"></tbody></table></div>`)}`;

    const tbody = el.querySelector('#queue-rows');
    const renderRows = () => {
      const q = queueFilter.q.trim().toLowerCase();
      const visible = rows.filter(item => {
        if (queueFilter.status === 'open' && !['Pending', 'Confirmed'].includes(item.status)) return false;
        if (!['open', 'all'].includes(queueFilter.status) && item.status !== queueFilter.status) return false;
        const start = new Date(item.reserved_time);
        if (queueFilter.range === 'upcoming' && start < startOfToday) return false;
        if (queueFilter.range === 'today' && (start < startOfToday || start >= endOfToday)) return false;
        if (queueFilter.range === 'past' && start >= startOfToday) return false;
        if (!q) return true;
        const haystack = [item.ev_user?.name, item.ev_user?.phone, item.ev_user?.email, item.charger_point?.charging_station?.station_name, item.charger_point?.charging_station?.district].join(' ').toLowerCase();
        return haystack.includes(q);
      });
      if (queueFilter.range === 'past') visible.reverse();
      el.querySelector('#queue-result').textContent = `${number(visible.length)} รายการ`;
      tbody.innerHTML = visible.length ? visible.map(item => {
        const start = new Date(item.reserved_time);
        const end = new Date(endOf(item));
        const overdue = ['Pending', 'Confirmed'].includes(item.status) && endOf(item) < now;
        const late = item.status === 'Pending' && start.getTime() < now && !overdue;
        const customer = item.ev_user;
        const station = item.charger_point?.charging_station;
        const actions = (BOOKING_FLOW[item.status] || []).map(([next, label, tone]) => `<button type="button" class="btn small ${tone}" data-booking="${item.reservation_id}" data-next="${next}" ${lockAttr()}>${label}</button>`).join('');
        return `<tr>
          <td><strong class="cell-title">${dateLabel(item.reserved_time)}</strong><span class="cell-sub">${timeLabel(start)}–${timeLabel(end)} · ${item.duration_min} นาที</span>${overdue ? '<span class="tag warn">เลยเวลานัดแล้ว</span>' : late ? '<span class="tag warn">ถึงเวลานัดแล้ว ยังไม่ยืนยัน</span>' : ''}</td>
          <td>${customer ? `<strong class="cell-title">${esc(customer.name)}</strong><span class="cell-sub">${esc(customer.phone || customer.email || '')}</span>` : '<span class="cell-sub">ผู้ใช้งาน</span>'}</td>
          <td><strong class="cell-title">${esc(station?.station_name || 'สถานีชาร์จ')}</strong><span class="cell-sub">${esc(item.charger_point?.plug_type_code || '')} · ${number(item.charger_point?.max_power_kw)} kW</span></td>
          <td>${badge(item.status)}</td>
          <td class="align-right"><div class="row-actions">${actions || '<span class="cell-sub">ปิดรายการแล้ว</span>'}</div></td>
        </tr>`;
      }).join('') : `<tr><td colspan="5">${emptyState('ไม่มีการจองในมุมมองนี้', 'ลองเปลี่ยนแท็บสถานะหรือช่วงเวลา')}</td></tr>`;

      tbody.querySelectorAll('[data-booking]').forEach(button => {
        button.onclick = async () => {
          const booking = rows.find(item => item.reservation_id === button.dataset.booking);
          const next = button.dataset.next;
          const who = booking?.ev_user?.name || 'ลูกค้า';
          const when = booking ? `${dateLabel(booking.reserved_time)} ${timeLabel(booking.reserved_time)}` : '';
          if (next === 'Cancelled' || next === 'No-Show') {
            const ok = await confirmDialog(
              next === 'Cancelled' ? (booking?.status === 'Pending' ? 'ปฏิเสธการจอง' : 'ยกเลิกการจอง') : 'บันทึกว่าไม่มาตามนัด',
              next === 'Cancelled' ? `การจองของ ${who} วันที่ ${when} จะถูกยกเลิก และลูกค้าจะเห็นสถานะนี้ในแอป` : `บันทึกว่า ${who} ไม่มาใช้บริการตามนัดวันที่ ${when}`,
              { confirmText: next === 'Cancelled' ? 'ยืนยันการยกเลิก' : 'บันทึก', cancelText: 'กลับ' }
            );
            if (!ok) return;
          }
          button.disabled = true;
          busy = true;
          try {
            await mutateRows(sb.from('reservation').update({ status: next }).eq('reservation_id', button.dataset.booking), 'reservation_id');
            if (booking) booking.status = next;
            toast(`อัปเดตการจองของ ${who} เป็น "${STATUS_LABEL[next]}" แล้ว`);
            busy = false;
            await draw({ silent: true });
          } catch (error) {
            reportWrite(error);
            if (button.isConnected) button.disabled = false;
          } finally {
            busy = false;
          }
        };
      });
    };

    el.querySelectorAll('[data-queue-status]').forEach(button => {
      button.onclick = () => {
        queueFilter.status = button.dataset.queueStatus;
        el.querySelectorAll('[data-queue-status]').forEach(tab => tab.classList.toggle('selected', tab === button));
        renderRows();
      };
    });
    el.querySelector('#queue-search').addEventListener('input', event => { queueFilter.q = event.target.value; renderRows(); });
    el.querySelector('#queue-range').addEventListener('change', event => { queueFilter.range = event.target.value; renderRows(); });
    renderRows();
  }

  /* -------------------------------------------------------------
   * Revenue
   * ----------------------------------------------------------- */
  async function revenue(el) {
    const [revenueRows, reservations, utilization] = await Promise.all([
      run(sb.from('v_monthly_revenue').select('*').order('month', { ascending: true })),
      run(sb.from('v_reservation_summary').select('*').order('total_reservations', { ascending: false })),
      run(sb.from('v_station_utilization').select('*').order('revenue_thb', { ascending: false }))
    ]);
    const totalRevenue = revenueRows.reduce((sum, item) => sum + Number(item.revenue_thb || 0), 0);
    const totalKwh = revenueRows.reduce((sum, item) => sum + Number(item.total_kwh || 0), 0);
    const totalSessions = revenueRows.reduce((sum, item) => sum + Number(item.sessions || 0), 0);
    const averageTicket = totalSessions ? totalRevenue / totalSessions : 0;
    const averagePrice = totalKwh ? totalRevenue / totalKwh : 0;
    const maxRevenue = Math.max(1, ...revenueRows.map(item => Number(item.revenue_thb || 0)));

    // Highlights worked out from the numbers on this page
    const bestMonth = revenueRows.reduce((best, item) => (!best || Number(item.revenue_thb) > Number(best.revenue_thb) ? item : best), null);
    const last = revenueRows[revenueRows.length - 1];
    const previous = revenueRows[revenueRows.length - 2];
    const growth = last && previous && Number(previous.revenue_thb) ? (Number(last.revenue_thb) - Number(previous.revenue_thb)) / Number(previous.revenue_thb) * 100 : null;
    const worstNoShow = reservations.filter(item => Number(item.total_reservations) >= 3).sort((a, b) => Number(b.no_show_rate_pct) - Number(a.no_show_rate_pct))[0];
    const idle = utilization.filter(item => Number(item.completed_sessions) === 0);
    const highlights = [
      bestMonth ? `เดือนที่รายได้สูงสุดคือ <strong>${monthLabel(bestMonth.month)}</strong> ที่ ${money(bestMonth.revenue_thb)}` : '',
      growth !== null ? `รายได้เดือน ${monthLabel(last.month)} ${growth >= 0 ? 'เพิ่มขึ้น' : 'ลดลง'} <strong>${number(Math.abs(growth))}%</strong> เทียบกับเดือนก่อนหน้า` : '',
      worstNoShow && Number(worstNoShow.no_show_rate_pct) > 0 ? `<strong>${esc(worstNoShow.station_name)}</strong> มีอัตราไม่มาตามนัดสูงสุด ${number(worstNoShow.no_show_rate_pct)}% ควรโทรยืนยันลูกค้าก่อนถึงเวลานัด` : '',
      idle.length ? `มี ${number(idle.length)} สถานีที่ยังไม่มีการชาร์จสำเร็จ: ${idle.slice(0, 3).map(item => esc(item.station_name)).join(', ')}${idle.length > 3 ? ' และอื่น ๆ' : ''}` : ''
    ].filter(Boolean);

    el.innerHTML = `${heading('รายได้', 'ติดตามผลประกอบการรายเดือนและพฤติกรรมการจองรายสถานี')}
      <div class="metric-grid four">
        <article class="metric-card"><span>รายได้สะสม</span><strong class="tabular">${money(totalRevenue)}</strong><small>รวม VAT</small></article>
        <article class="metric-card"><span>พลังงานที่จ่าย</span><strong class="tabular">${number(totalKwh)} <small>kWh</small></strong><small>${number(totalSessions)} เซสชัน</small></article>
        <article class="metric-card"><span>ยอดเฉลี่ยต่อเซสชัน</span><strong class="tabular">${money(averageTicket)}</strong><small>รายได้รวม ÷ จำนวนเซสชัน</small></article>
        <article class="metric-card"><span>ราคาเฉลี่ยจริง</span><strong class="tabular">${money(averagePrice)}</strong><small>ต่อ kWh</small></article>
      </div>
      ${highlights.length ? panel(`<div class="panel-heading"><div><h2>ประเด็นที่ควรรู้</h2><p>สรุปจากตัวเลขล่าสุด</p></div></div><ul class="insight-list">${highlights.map(item => `<li>${item}</li>`).join('')}</ul>`) : ''}
      ${panel(`<div class="panel-heading"><div><h2>รายได้รายเดือน</h2><p>เปรียบเทียบรายได้และจำนวนผู้ใช้</p></div></div>${revenueRows.length ? `<div class="chart-bars">${revenueRows.map(item => `<div class="chart-column"><div class="chart-value">${money(item.revenue_thb)}</div><div class="chart-track"><i style="height:${Math.max(3, Number(item.revenue_thb || 0) / maxRevenue * 100)}%"></i></div><span>${monthLabel(item.month)}</span></div>`).join('')}</div>
        <div class="table-wrap"><table><thead><tr><th>เดือน</th><th>เซสชัน</th><th>ผู้ใช้ที่ชาร์จ</th><th>พลังงาน</th><th>รายได้</th><th>ยอดเฉลี่ย</th></tr></thead><tbody>${revenueRows.map(item => `<tr><td>${monthLabel(item.month)}</td><td class="tabular">${number(item.sessions)}</td><td class="tabular">${number(item.active_drivers)}</td><td class="tabular">${number(item.total_kwh)} kWh</td><td class="tabular">${money(item.revenue_thb)}</td><td class="tabular">${money(item.avg_ticket_thb)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('ยังไม่มีรายได้')}`)}
      ${panel(`<div class="panel-heading"><div><h2>ผลการจองแยกตามสถานี</h2><p>สำเร็จ ยกเลิก และไม่มาตามนัด</p></div><button type="button" class="text-button" id="open-queue">เปิดคิวการจอง</button></div>${reservationTable(reservations)}`)}`;
    el.querySelector('#open-queue').onclick = () => goTo('queue');
  }

  /* -------------------------------------------------------------
   * Boot + realtime
   * ----------------------------------------------------------- */
  const refresher = createSafeRefresher({
    root,
    delay: 450,
    refresh: async () => { await draw({ silent: true }); await refreshPendingBadge(); },
    isBusy: () => busy || page === 'assistant'
  });

  mount();
  await loadRole();
  await draw();
  refreshPendingBadge().catch(() => {});

  const closeRealtime = openRealtime('ev-partner', [
    { table: 'charging_station' },
    { table: 'charger_point' },
    { table: 'charging_session' },
    { table: 'reservation' }
  ], refresher.schedule);

  return () => {
    disposed = true;
    refresher.dispose();
    closeRealtime();
  };
}
