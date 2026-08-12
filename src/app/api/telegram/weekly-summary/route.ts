import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { sendTelegramMessage } from '@/lib/telegram'
import { buildWeeklySummary } from '@/lib/budget'

// Triggered weekly by Vercel Cron (see vercel.json). Vercel automatically sends
// `Authorization: Bearer $CRON_SECRET` on cron-triggered requests when the
// CRON_SECRET env var is set — this checks that so the endpoint can't be spammed.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret) {
    const auth = req.headers.get('authorization')
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
  }

  const chats = await prisma.telegramChat.findMany()
  const results: { chatId: string; ok: boolean }[] = []

  for (const chat of chats) {
    try {
      const summary = await buildWeeklySummary(chat.id)
      const ok = await sendTelegramMessage(chat.id, summary)
      results.push({ chatId: chat.id, ok })
    } catch (err) {
      console.error(`weekly-summary failed for chat ${chat.id}:`, err)
      results.push({ chatId: chat.id, ok: false })
    }
  }

  return NextResponse.json({ ok: true, chats: results.length, results })
}
