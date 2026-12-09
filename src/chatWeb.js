/* ---------------------------------------------------------------
 * AI assistant page (shared by the driver app and the Partner console)
 * Sends questions to the Supabase Edge Function "chat", which asks the
 * LLM, runs the matching tool / read-only SQL and returns the answer
 * with its evidence. History is read back from chat_logs.
 * ------------------------------------------------------------- */

const SUGGESTIONS = {
  driver: [
    ['ค้นหาข้อมูล', 'มีหัวชาร์จ CCS2 ว่างที่ราคาไม่เกิน 8 บาทต่อหน่วยไหม'],
    ['หลายตาราง / View', 'การชาร์จ 5 ครั้งล่าสุดของฉันอยู่ที่สถานีไหน ใช้รถคันไหน'],
    ['สรุปผล', 'ฉันชาร์จสำเร็จไปกี่ครั้ง ได้พลังงานรวมเท่าไร และจ่ายไปทั้งหมดเท่าไร'],
    ['จัดอันดับ', 'สถานีไหนมีรายได้สูงสุด 3 อันดับแรก'],
    ['สถิติ', 'ราคาเฉลี่ยและส่วนเบี่ยงเบนมาตรฐานของราคาต่อ kWh แยกตามประเภทหัวชาร์จ']
  ],
  partner: [
    ['ค้นหาข้อมูล', 'หัวชาร์จที่ขัดข้องหรือออฟไลน์อยู่ที่สถานีไหนบ้าง'],
    ['หลายตาราง / View', 'สถานีไหนมีอัตราไม่มาตามนัดสูงที่สุด'],
    ['สรุปผล', 'รายได้และจำนวนเซสชันรายเดือนทั้งหมด'],
    ['จัดกลุ่ม', 'จำนวนหัวชาร์จแยกตามเขตและประเภทหัวชาร์จ'],
    ['สถิติ', 'ค่าเฉลี่ย สูงสุด ต่ำสุด และส่วนเบี่ยงเบนมาตรฐานของรายได้ต่อสถานี']
  ]
};

const TOOL_LABEL = {
  find_available_chargers: 'ค้นหาหัวชาร์จว่าง',
  get_station_performance: 'ผลการดำเนินงานรายสถานี',
  get_monthly_revenue: 'รายได้รายเดือน',
  get_reservation_summary: 'สรุปการจองรายสถานี',
  get_my_summary: 'สรุปบัญชีของฉัน',
  get_my_charging_history: 'ประวัติการชาร์จของฉัน',
  get_my_reservations: 'รายการจอง',
  run_sql: 'คำสั่ง SQL'
};

const COLUMN_LABEL = {
  station_name: 'สถานี', district: 'เขต', plug_type: 'ประเภทหัว', plug_type_code: 'หัวชาร์จ', current_type: 'ไฟ',
  max_power_kw: 'กำลังไฟ (kW)', price_per_kwh: 'ราคา/kWh', operating_hours: 'เวลาเปิด', status: 'สถานะ',
  charger_count: 'จำนวนหัว', completed_sessions: 'เซสชันสำเร็จ', total_kwh: 'พลังงาน (kWh)', revenue_thb: 'รายได้ (฿)',
  avg_session_min: 'เวลาเฉลี่ย (นาที)', month: 'เดือน', sessions: 'เซสชัน', active_drivers: 'ผู้ใช้', avg_ticket_thb: 'ยอดเฉลี่ย (฿)',
  total_reservations: 'การจองทั้งหมด', completed: 'สำเร็จ', cancelled: 'ยกเลิก', no_show: 'ไม่มาตามนัด', upcoming: 'กำลังจะถึง',
  no_show_rate_pct: 'อัตราไม่มา (%)', name: 'ชื่อ', wallet_balance: 'ยอดคงเหลือ (฿)', total_spent_thb: 'จ่ายรวม (฿)',
  last_session: 'ชาร์จล่าสุด', topups: 'เติมเงิน (฿)', payments: 'ชำระ (฿)', refunds: 'คืนเงิน (฿)', fees: 'ค่าธรรมเนียม (฿)',
  start_time: 'เริ่มชาร์จ', vehicle: 'รถ', energy_kwh: 'พลังงาน (kWh)', total_amount: 'ยอดชำระ (฿)', reserved_time: 'เวลานัด',
  duration_min: 'ระยะเวลา (นาที)'
};

const fmtNumber = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
const isIsoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T|\s|$)/.test(value);
const timeLabel = value => new Date(value).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });

export async function renderChat(el, context, { scope = 'driver' } = {}) {
  const { user, supabase: sb, icon, escapeHtml: esc, confirmDialog, toast } = context;
  /** conversation kept in memory: { role, content, evidence?, method?, model?, status?, at } */
  const messages = [];
  let sending = false;

  /* ---------------- rendering helpers ---------------- */
  const formatCell = (key, value) => {
    if (value === null || value === undefined || value === '') return '<span class="cell-sub inline">—</span>';
    if (typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) && !/(_id|vin|phone)$/.test(key))) {
      return `<span class="tabular">${fmtNumber(value)}</span>`;
    }
    if (isIsoDate(value)) {
      return key === 'month' ? esc(new Date(value).toLocaleDateString('th-TH', { month: 'short', year: 'numeric' })) : esc(value.length > 10 ? timeLabel(value) : new Date(value).toLocaleDateString('th-TH'));
    }
    if (typeof value === 'boolean') return value ? 'ใช่' : 'ไม่ใช่';
    if (typeof value === 'object') return `<code>${esc(JSON.stringify(value))}</code>`;
    return esc(value);
  };

  const resultTable = rows => {
    if (!rows || !rows.length) return '<p class="chat-empty-result">ไม่มีข้อมูลที่ตรงกับเงื่อนไข</p>';
    const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key => !/^(user_id|station_id|charger_id|session_id|vehicle_id|reservation_id|transaction_id)$/.test(key));
    return `<div class="table-wrap chat-table"><table><thead><tr>${columns.map(col => `<th title="${esc(col)}">${esc(COLUMN_LABEL[col] || col)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${columns.map(col => `<td>${formatCell(col, row[col])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  };

  // Small, safe markdown subset: **bold**, `code`, bullet/numbered lines, paragraphs
  const renderAnswer = text => {
    const inline = line => esc(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
    const blocks = [];
    let list = null;
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (bullet) {
        if (!list) { list = []; blocks.push(list); }
        list.push(`<li>${inline(bullet[1])}</li>`);
        continue;
      }
      list = null;
      if (line) blocks.push(`<p>${inline(line)}</p>`);
    }
    return blocks.map(block => (Array.isArray(block) ? `<ul>${block.join('')}</ul>` : block)).join('');
  };

  const evidenceBlock = evidence => {
    if (!evidence || !evidence.length) return '';
    return `<div class="chat-evidence">${evidence.map(item => `<details>
        <summary>${icon(item.kind === 'sql' ? 'database' : 'tool', 14)}<span>${item.kind === 'sql' ? 'Text-to-SQL' : 'Tool'}: <strong>${esc(TOOL_LABEL[item.name] || item.name)}</strong></span><em>${item.error ? 'ผิดพลาด' : `${fmtNumber(item.row_count ?? item.rows?.length ?? 0)} แถว`}</em></summary>
        <div class="evidence-body">
          ${item.kind === 'tool' ? `<div class="evidence-label">Tool ที่ถูกเรียก</div><pre>${esc(item.name)}(${esc(JSON.stringify(item.args || {}))})</pre>` : ''}
          ${item.sql ? `<div class="evidence-label">${item.kind === 'sql' ? 'SQL ที่ AI สร้าง' : 'SQL ที่เทียบเท่า'}</div><pre>${esc(item.sql)}</pre>` : ''}
          ${item.error ? `<p class="evidence-error">${esc(item.error)}</p>` : `<div class="evidence-label">ผลลัพธ์จากฐานข้อมูล${item.row_count > (item.rows?.length || 0) ? ` (แสดง ${item.rows.length} จาก ${item.row_count} แถว)` : ''}</div>${resultTable(item.rows)}`}
        </div>
      </details>`).join('')}</div>`;
  };

  const messageHtml = message => {
    if (message.role === 'user') {
      return `<div class="chat-row user"><div class="chat-bubble user">${esc(message.content)}</div></div>`;
    }
    if (message.pending) {
      return `<div class="chat-row bot"><div class="chat-avatar">${icon('spark', 16)}</div><div class="chat-bubble bot"><div class="typing" aria-label="กำลังประมวลผล"><i></i><i></i><i></i></div><span class="typing-text">กำลังค้นข้อมูลจากฐานข้อมูล</span></div></div>`;
    }
    const meta = [
      (message.status === 'Success' && !(message.evidence && message.evidence.length)) ? '<span class="chat-chip">ความรู้ทั่วไป</span>' : message.method ? `<span class="chat-chip">${message.method === 'TEXT2SQL' ? 'Text-to-SQL' : message.method === 'TOOL' ? 'Tool calling' : esc(message.method)}</span>` : '',
      message.model ? `<span>${esc(message.model)}</span>` : '',
      message.at ? `<span>${esc(timeLabel(message.at))}</span>` : ''
    ].filter(Boolean).join('');
    return `<div class="chat-row bot"><div class="chat-avatar ${message.status === 'Error' ? 'error' : ''}">${icon('spark', 16)}</div><div class="chat-bubble bot ${message.status === 'Error' ? 'error' : ''}">
        <div class="chat-answer">${renderAnswer(message.content)}</div>
        ${evidenceBlock(message.evidence)}
        ${meta ? `<div class="chat-meta">${meta}</div>` : ''}
      </div></div>`;
  };

  /* ---------------- layout ---------------- */
  el.innerHTML = `<div class="section-heading"><div><h1>ผู้ช่วย AI</h1><p>${scope === 'partner' ? 'ถามข้อมูลสถานี รายได้ และการจองของเครือข่ายด้วยภาษาไทยหรืออังกฤษ' : 'ถามเรื่องหัวชาร์จ การจอง และค่าใช้จ่ายของคุณด้วยภาษาไทยหรืออังกฤษ'}</p></div>
      <button type="button" class="btn small secondary" id="chat-clear">${icon('trash', 14)}ล้างประวัติ</button></div>
    <section class="chat-shell">
      <div class="chat-log" id="chat-log" aria-live="polite"></div>
      <div class="chat-suggestions" id="chat-suggestions">${SUGGESTIONS[scope].map(([type, text]) => `<button type="button" class="suggestion" data-suggest="${esc(text)}"><small>${esc(type)}</small>${esc(text)}</button>`).join('')}</div>
      <form class="chat-input" id="chat-form" data-volatile>
        <textarea name="question" id="chat-question" rows="1" maxlength="600" placeholder="พิมพ์คำถาม เช่น สถานีไหนรายได้สูงสุด" aria-label="คำถาม"></textarea>
        <button type="submit" class="btn primary" id="chat-send" aria-label="ส่งคำถาม">${icon('send', 17)}</button>
      </form>
      <p class="chat-footnote">${icon('shield', 13)}คำถามเกี่ยวกับข้อมูลในระบบตอบจากฐานข้อมูลจริงแบบอ่านอย่างเดียว พร้อมแสดง SQL และตารางเป็นหลักฐาน ส่วนคำถามทั่วไปตอบจากความรู้ของ AI</p>
    </section>`;

  const log = el.querySelector('#chat-log');
  const form = el.querySelector('#chat-form');
  const input = el.querySelector('#chat-question');
  const sendButton = el.querySelector('#chat-send');
  const suggestions = el.querySelector('#chat-suggestions');

  const welcome = () => `<div class="chat-welcome"><div class="chat-welcome-icon">${icon('spark', 22)}</div><h2>ถามอะไรก็ได้เกี่ยวกับข้อมูลในระบบ</h2><p>ผู้ช่วยจะค้นจากฐานข้อมูลจริง แล้วแสดงคำสั่งที่ใช้และตารางผลลัพธ์ให้ตรวจสอบได้ทุกคำตอบ</p></div>`;

  const paint = () => {
    log.innerHTML = messages.length ? messages.map(messageHtml).join('') : welcome();
    suggestions.hidden = messages.length > 0;
    log.scrollTop = log.scrollHeight;
  };

  const autoGrow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; };

  /* ---------------- history from chat_logs ---------------- */
  const evidenceFromLog = row => {
    const stored = row.result_rows;
    if (Array.isArray(stored) && stored.length && stored[0] && typeof stored[0] === 'object' && 'rows' in stored[0]) return stored;
    if (Array.isArray(stored) && stored.length) return [{ kind: row.method === 'TEXT2SQL' ? 'sql' : 'tool', name: row.method === 'TEXT2SQL' ? 'run_sql' : 'tool', sql: row.tool_or_sql || '', rows: stored, row_count: stored.length }];
    return [];
  };

  try {
    const { data, error } = await sb.from('chat_logs').select('question,answer,method,tool_or_sql,result_rows,llm_model,status,created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(20);
    if (!error) {
      for (const row of (data || []).reverse()) {
        messages.push({ role: 'user', content: row.question, at: row.created_at });
        messages.push({ role: 'assistant', content: row.answer || '', evidence: evidenceFromLog(row), method: row.method, model: row.llm_model, status: row.status, at: row.created_at });
      }
    }
  } catch { /* history is optional */ }
  paint();

  /* ---------------- sending ---------------- */
  const friendlyError = async error => {
    let status = error?.context?.status;
    let code = '';
    try { const body = await error.context.json(); code = body?.code || ''; } catch { /* not JSON */ }
    if (code === 'LLM_NOT_CONFIGURED') return 'ยังไม่ได้ตั้งค่า API Key ของ AI กรุณาตั้งค่า LLM_API_KEY ใน Supabase Secrets';
    if (status === 404) return 'ยังไม่ได้ติดตั้งระบบผู้ช่วย AI (Edge Function ชื่อ chat) บน Supabase';
    if (status === 401 || code === 'UNAUTHORIZED') return 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่';
    if (error?.name === 'FunctionsFetchError' || error?.name === 'FunctionsRelayError') return 'เชื่อมต่อระบบผู้ช่วย AI ไม่ได้ กรุณาลองใหม่อีกครั้ง';
    return 'ระบบผู้ช่วย AI ขัดข้อง กรุณาลองใหม่อีกครั้ง';
  };

  const ask = async question => {
    const text = question.trim();
    if (!text || sending) return;
    sending = true;
    sendButton.disabled = true;
    input.value = '';
    autoGrow();
    const history = messages.filter(m => !m.pending).slice(-6).map(m => ({ role: m.role, content: m.content }));
    messages.push({ role: 'user', content: text, at: new Date().toISOString() });
    const pending = { role: 'assistant', pending: true };
    messages.push(pending);
    paint();
    try {
      const { data, error } = await sb.functions.invoke('chat', { body: { question: text, history, scope } });
      messages.splice(messages.indexOf(pending), 1);
      if (error) {
        messages.push({ role: 'assistant', content: await friendlyError(error), status: 'Error', at: new Date().toISOString() });
      } else {
        messages.push({ role: 'assistant', content: data.answer, evidence: data.evidence, method: data.method, model: data.model, status: data.status, at: data.created_at });
      }
    } catch (error) {
      messages.splice(messages.indexOf(pending), 1);
      messages.push({ role: 'assistant', content: await friendlyError(error), status: 'Error', at: new Date().toISOString() });
    } finally {
      sending = false;
      sendButton.disabled = false;
      paint();
      input.focus({ preventScroll: true });
    }
  };

  form.addEventListener('submit', event => { event.preventDefault(); ask(input.value); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); ask(input.value); }
  });
  input.addEventListener('input', autoGrow);
  suggestions.querySelectorAll('[data-suggest]').forEach(button => { button.onclick = () => ask(button.dataset.suggest); });
  el.querySelector('#chat-clear').onclick = async () => {
    if (!messages.length) return;
    const ok = await confirmDialog('ล้างประวัติการสนทนา', 'ประวัติคำถามและคำตอบทั้งหมดของคุณจะถูกลบออกจากระบบ', { confirmText: 'ล้างประวัติ' });
    if (!ok) return;
    const { error } = await sb.from('chat_logs').delete().eq('user_id', user.id);
    if (error) { toast('ล้างประวัติไม่สำเร็จ', true); return; }
    messages.length = 0;
    paint();
    toast('ล้างประวัติแล้ว');
  };
}
