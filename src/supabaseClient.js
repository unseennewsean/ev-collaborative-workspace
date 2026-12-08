import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://sdrkcknvkkxvvtqrunay.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_Q2dPUF-Y9ImXuG4xQTPJEQ_XmhmMHZm';

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  throw new Error('ระบบยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล');
}

// One shared client for both workspaces. Auth/session storage is shared automatically.
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  realtime: { params: { eventsPerSecond: 10 } }
});

/**
 * Raised by write helpers when an UPDATE/DELETE matched zero rows.
 * Under RLS, PostgREST returns success with an empty result instead of an error,
 * so without this check a blocked write would look like it succeeded.
 */
export class NoRowsError extends Error {
  constructor() {
    super('NO_ROWS');
    this.code = 'NO_ROWS';
  }
}

/** Run an UPDATE/DELETE builder, ask for the affected rows back and fail if none were touched. */
export async function mutateRows(builder, columns = '*') {
  const { data, error } = await builder.select(columns);
  if (error) throw error;
  if (!data || !data.length) throw new NoRowsError();
  return data;
}

// Messages raised inside the database functions, shown to people in Thai.
const KNOWN_MESSAGES = [
  [/please sign in first/i, 'กรุณาเข้าสู่ระบบอีกครั้ง'],
  [/top-up must be between/i, 'จำนวนเงินเติมต้องอยู่ระหว่าง 20 ถึง 10,000 บาท'],
  [/unknown payment method/i, 'ไม่รองรับช่องทางชำระเงินนี้'],
  [/already have an active charging session/i, 'คุณมีการชาร์จที่กำลังดำเนินอยู่แล้ว'],
  [/wallet balance is below/i, 'ยอดเงินในวอลเล็ตต่ำกว่า 50 บาท กรุณาเติมเงินก่อนเริ่มชาร์จ'],
  [/charger is not available or the plug does not match/i, 'หัวชาร์จนี้ไม่ว่าง หรือไม่รองรับหัวชาร์จของรถคันนี้'],
  [/no active session found/i, 'ไม่พบการชาร์จที่กำลังดำเนินอยู่'],
  [/insufficient|not enough balance/i, 'ยอดเงินในวอลเล็ตไม่เพียงพอ'],
  [/invalid login credentials/i, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง'],
  [/email not confirmed/i, 'กรุณายืนยันอีเมลก่อนเข้าสู่ระบบ'],
  [/user already registered/i, 'อีเมลนี้มีบัญชีอยู่แล้ว'],
  [/password should be at least/i, 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'],
  [/postgres_changes|realtime|subscribe\(\)/i, 'การอัปเดตอัตโนมัติขัดข้อง ข้อมูลจะรีเฟรชเมื่อเปลี่ยนหน้า'],
  [/failed to fetch|network/i, 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต'],
  [/reservation can only be changed by the station/i, 'สถานะการจองนี้ต้องให้สถานีเป็นผู้ยืนยัน'],
  [/only the booking status can be changed/i, 'สถานีแก้ไขได้เฉพาะสถานะการจองเท่านั้น']
];

export function explainSupabaseError(error) {
  const message = error?.message || String(error || '');
  const code = error?.code || '';

  if (code === 'NO_ROWS') return 'ไม่พบรายการนี้ หรือบัญชีของคุณไม่มีสิทธิ์แก้ไขรายการนี้';
  if (code === '42501' || /row-level security|permission denied|not allowed/i.test(message)) {
    return 'บัญชีของคุณไม่มีสิทธิ์ทำรายการนี้';
  }
  if (code === '23505' || /duplicate key/i.test(message)) {
    if (/vin/i.test(message)) return 'เลข VIN นี้ถูกลงทะเบียนในระบบแล้ว';
    return 'มีข้อมูลนี้อยู่ในระบบแล้ว';
  }
  if (code === '23503' || /foreign key/i.test(message)) {
    return 'ไม่สามารถลบหรือแก้ไขได้ เนื่องจากมีประวัติการใช้งานที่เกี่ยวข้องอยู่';
  }
  if (code === '23514' || /check constraint/i.test(message)) {
    return 'ข้อมูลบางช่องไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง';
  }
  if (code === '42P01' || code === '42883' || code === 'PGRST202' || code === 'PGRST205'
    || /does not exist|could not find the (table|function)/i.test(message)) {
    return 'ส่วนนี้ของระบบยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ';
  }
  for (const [pattern, text] of KNOWN_MESSAGES) {
    if (pattern.test(message)) return text;
  }
  return message || 'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ กรุณาลองใหม่อีกครั้ง';
}
