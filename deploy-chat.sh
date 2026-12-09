#!/usr/bin/env bash
# รันในโฟลเดอร์โปรเจกต์ (ที่มีโฟลเดอร์ supabase/)
# ใช้: LLM_API_KEY="คีย์ใหม่ของคุณ" bash deploy-chat.sh
set -e
: "${LLM_API_KEY:?ตั้งค่า LLM_API_KEY ก่อน เช่น LLM_API_KEY=xxxx bash deploy-chat.sh}"
npx supabase login
npx supabase link --project-ref sdrkcknvkkxvvtqrunay
npx supabase secrets set \
  LLM_API_KEY="$LLM_API_KEY" \
  LLM_BASE_URL="https://generativelanguage.googleapis.com/v1beta/openai" \
  LLM_MODEL="gemini-2.5-flash" \
  LLM_REASONING_EFFORT="none"
npx supabase functions deploy chat --no-verify-jwt
echo "เสร็จแล้ว ลองถามในหน้า ผู้ช่วย AI ได้เลย"
