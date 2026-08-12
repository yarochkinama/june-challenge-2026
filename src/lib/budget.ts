import { prisma } from '@/lib/prisma'

export const CURRENCY = process.env.BOT_CURRENCY_SYMBOL || '₽'

export function fmt(n: number): string {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.round(n)) + ' ' + CURRENCY
}

export function currentMonth(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function todayStr(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10)
}

export function daysAgoStr(days: number, d: Date = new Date()): string {
  const copy = new Date(d)
  copy.setDate(copy.getDate() - days)
  return todayStr(copy)
}

export async function getExistingCategories(chatId: string, month: string): Promise<string[]> {
  const plan = await prisma.budgetPlan.findUnique({
    where: { chatId_month: { chatId, month } },
    include: { categories: true },
  })
  return plan?.categories.map((c) => c.name) ?? []
}

export interface CategorySpend {
  name: string
  limit: number | null
  spent: number
}

/** Spend-vs-plan breakdown for a chat's given month. */
export async function getMonthBreakdown(chatId: string, month: string) {
  const [plan, expenses] = await Promise.all([
    prisma.budgetPlan.findUnique({
      where: { chatId_month: { chatId, month } },
      include: { categories: true },
    }),
    prisma.expense.findMany({
      where: { chatId, date: { startsWith: month } },
    }),
  ])

  const spentByCategory = new Map<string, number>()
  for (const e of expenses) {
    spentByCategory.set(e.category, (spentByCategory.get(e.category) ?? 0) + e.amount)
  }

  const categories: CategorySpend[] = []
  const seen = new Set<string>()
  for (const c of plan?.categories ?? []) {
    categories.push({ name: c.name, limit: c.limitAmount, spent: spentByCategory.get(c.name) ?? 0 })
    seen.add(c.name)
  }
  // Expenses in categories that aren't part of the plan still count toward the total.
  for (const [name, spent] of spentByCategory) {
    if (!seen.has(name)) categories.push({ name, limit: null, spent })
  }

  const totalLimit = plan?.categories.reduce((s, c) => s + c.limitAmount, 0) ?? 0
  const totalSpent = expenses.reduce((s, e) => s + e.amount, 0)

  return { plan, categories, totalLimit, totalSpent }
}

/** Find the closest matching category limit for a (possibly free-text) category name. */
export function findCategory(categories: CategorySpend[], name: string): CategorySpend | null {
  if (!name) return null
  const lower = name.trim().toLowerCase()
  return (
    categories.find((c) => c.name.toLowerCase() === lower) ??
    categories.find((c) => c.name.toLowerCase().includes(lower) || lower.includes(c.name.toLowerCase())) ??
    null
  )
}

export async function buildWeeklySummary(chatId: string): Promise<string> {
  const month = currentMonth()
  const { plan, categories, totalLimit, totalSpent } = await getMonthBreakdown(chatId, month)
  const weekStart = daysAgoStr(7)

  const weekExpenses = await prisma.expense.findMany({
    where: { chatId, date: { gte: weekStart } },
  })
  const weekByCategory = new Map<string, number>()
  let weekTotal = 0
  for (const e of weekExpenses) {
    weekByCategory.set(e.category, (weekByCategory.get(e.category) ?? 0) + e.amount)
    weekTotal += e.amount
  }

  const monthName = new Date(month + '-01').toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
  const lines: string[] = [`📊 <b>Сводка по расходам</b> — ${monthName}`]

  if (!plan) {
    lines.push('', '⚠️ План на месяц ещё не задан — просто пришлите его сюда, и я буду сверяться с ним.')
  }

  lines.push('', `🗓 <b>За последние 7 дней:</b> ${fmt(weekTotal)}`)
  if (weekByCategory.size) {
    for (const [name, sum] of [...weekByCategory.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`  • ${name}: ${fmt(sum)}`)
    }
  } else {
    lines.push('  (трат за неделю не было)')
  }

  lines.push('', `📅 <b>С начала месяца:</b> ${fmt(totalSpent)}${totalLimit ? ` из ${fmt(totalLimit)}` : ''}`)
  if (categories.length) {
    for (const c of [...categories].sort((a, b) => b.spent - a.spent)) {
      if (c.limit != null) {
        const pct = c.limit > 0 ? Math.round((c.spent / c.limit) * 100) : 0
        const flag = pct >= 100 ? '🔴' : pct >= 80 ? '🟡' : '🟢'
        lines.push(`  ${flag} ${c.name}: ${fmt(c.spent)} / ${fmt(c.limit)} (${pct}%)`)
      } else {
        lines.push(`  ⚪️ ${c.name} (нет в плане): ${fmt(c.spent)}`)
      }
    }
  }

  if (totalLimit > 0) {
    const remaining = totalLimit - totalSpent
    lines.push(
      '',
      remaining >= 0
        ? `Остаток бюджета на месяц: ${fmt(remaining)} ✅`
        : `Бюджет на месяц превышен на ${fmt(-remaining)} ⚠️`
    )
  }

  return lines.join('\n')
}
