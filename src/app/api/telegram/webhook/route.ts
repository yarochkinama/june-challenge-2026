import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { sendTelegramMessage, type TelegramUpdate } from '@/lib/telegram'
import { classifyMessage, explainBudgetFit } from '@/lib/anthropic'
import { buildWeeklySummary, currentMonth, findCategory, getExistingCategories, getMonthBreakdown, todayStr, fmt } from '@/lib/budget'

// Telegram webhook — receives every message from the family chat.
// Configure with: setWebhook?url=.../api/telegram/webhook&secret_token=...

export async function GET() {
  return NextResponse.json({ ok: true, message: 'Telegram webhook is up' })
}

export async function POST(req: NextRequest) {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (expectedSecret) {
    const got = req.headers.get('x-telegram-bot-api-secret-token')
    if (got !== expectedSecret) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
  }

  let update: TelegramUpdate
  try {
    update = await req.json()
  } catch {
    return NextResponse.json({ error: 'bad request' }, { status: 400 })
  }

  // Always ack quickly — Telegram retries aggressively on non-2xx / timeouts.
  handleUpdate(update).catch((err) => console.error('handleUpdate failed:', err))
  return NextResponse.json({ ok: true })
}

async function handleUpdate(update: TelegramUpdate) {
  const message = update.message
  if (!message?.text) return

  const chatId = String(message.chat.id)
  const text = message.text.trim()
  const fromName = message.from?.first_name || message.from?.username || 'кто-то'

  await prisma.telegramChat.upsert({
    where: { id: chatId },
    update: { title: message.chat.title ?? null },
    create: { id: chatId, title: message.chat.title ?? null },
  })

  if (text.startsWith('/start') || text.startsWith('/help')) {
    await sendTelegramMessage(
      chatId,
      '👋 Привет! Я слежу за семейными расходами.\n\n' +
        '• Пришлите план на месяц свободным текстом, например:\n' +
        '  «План на август: продукты 30000, транспорт 10000, развлечения 15000»\n' +
        '• Просто пишите траты в чат: «такси 500»\n' +
        '• Спрашивайте: «можно потратить 15000 на новую куртку?»\n' +
        '• /summary — сводка за неделю и с начала месяца прямо сейчас'
    )
    return
  }

  if (text.startsWith('/summary') || text.startsWith('/сводка')) {
    await sendTelegramMessage(chatId, await buildWeeklySummary(chatId))
    return
  }

  const existingCategories = await getExistingCategories(chatId, currentMonth())
  const parsed = await classifyMessage(text, { today: todayStr(), existingCategories })

  switch (parsed.intent) {
    case 'budget_plan':
      await handleBudgetPlan(chatId, parsed)
      break
    case 'expense':
      await handleExpense(chatId, parsed, fromName, text)
      break
    case 'question':
      await handleQuestion(chatId, parsed, text)
      break
    case 'other':
    default:
      // Not finance-related — stay quiet, this is a shared chat.
      break
  }
}

async function handleBudgetPlan(chatId: string, parsed: { month: string; categories: { name: string; limit: number }[] }) {
  if (!parsed.categories.length) return
  const month = parsed.month || currentMonth()

  const plan = await prisma.budgetPlan.upsert({
    where: { chatId_month: { chatId, month } },
    update: {},
    create: { chatId, month },
  })
  await prisma.budgetCategory.deleteMany({ where: { budgetPlanId: plan.id } })
  await prisma.budgetCategory.createMany({
    data: parsed.categories.map((c) => ({ budgetPlanId: plan.id, name: c.name, limitAmount: c.limit })),
  })

  const total = parsed.categories.reduce((s, c) => s + c.limit, 0)
  const monthName = new Date(month + '-01').toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
  const lines = [`✅ План на ${monthName} сохранён:`]
  for (const c of parsed.categories) lines.push(`  • ${c.name}: ${fmt(c.limit)}`)
  lines.push('', `Итого: ${fmt(total)}`)
  await sendTelegramMessage(chatId, lines.join('\n'))
}

async function handleExpense(
  chatId: string,
  parsed: { amount: number; category: string; description: string; date: string },
  fromName: string,
  rawText: string
) {
  if (!parsed.amount || parsed.amount <= 0) return
  const date = parsed.date || todayStr()
  const category = parsed.category || 'прочее'

  await prisma.expense.create({
    data: {
      chatId,
      amount: parsed.amount,
      category,
      description: parsed.description || '',
      date,
      telegramUser: fromName,
      rawText,
    },
  })

  const { categories } = await getMonthBreakdown(chatId, currentMonth())
  const match = findCategory(categories, category)

  let statusLine = ''
  if (match?.limit != null) {
    const remaining = match.limit - match.spent
    statusLine = `\n${category}: ${fmt(match.spent)} / ${fmt(match.limit)} — осталось ${fmt(Math.max(0, remaining))}${remaining < 0 ? ' ⚠️ превышен лимит' : ''}`
  }

  await sendTelegramMessage(chatId, `📝 Записал: ${fmt(parsed.amount)} — ${category}${statusLine}`)
}

async function handleQuestion(
  chatId: string,
  parsed: { amount: number; category: string; description: string },
  rawText: string
) {
  if (!parsed.amount || parsed.amount <= 0) return

  const { categories, totalLimit, totalSpent } = await getMonthBreakdown(chatId, currentMonth())
  const match = findCategory(categories, parsed.category)

  const answer = await explainBudgetFit({
    question: rawText,
    category: match?.name ?? parsed.category ?? null,
    amount: parsed.amount,
    currency: 'RUB',
    categoryLimit: match?.limit ?? null,
    categorySpent: match?.spent ?? null,
    totalLimit,
    totalSpent,
  })

  await sendTelegramMessage(chatId, `🤔 ${answer}`)
}
