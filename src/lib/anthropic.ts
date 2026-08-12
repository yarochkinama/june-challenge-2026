import Anthropic from '@anthropic-ai/sdk'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

export type MessageIntent = 'budget_plan' | 'expense' | 'question' | 'other'

export interface ClassifiedMessage {
  intent: MessageIntent
  // budget_plan
  month: string // "YYYY-MM"
  categories: { name: string; limit: number }[]
  // expense / question
  amount: number
  category: string
  description: string
  date: string // "YYYY-MM-DD" or "" (defaults to today)
}

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    intent: {
      type: 'string',
      enum: ['budget_plan', 'expense', 'question', 'other'],
      description:
        'budget_plan — сообщение задаёт/обновляет план трат на месяц по категориям. ' +
        'expense — сообщение фиксирует уже совершённую или планируемую трату (просто запись). ' +
        'question — вопрос, влезает ли покупка на какую-то сумму в бюджет ("можно потратить..." и т.п.). ' +
        'other — всё остальное (болтовня, не про финансы).',
    },
    month: {
      type: 'string',
      description:
        'Для budget_plan — месяц плана в формате YYYY-MM (если не указан явно, взять текущий месяц). Иначе пустая строка.',
    },
    categories: {
      type: 'array',
      description: 'Для budget_plan — список категорий с лимитом на месяц. Иначе пустой массив.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Название категории, например "продукты", "транспорт"' },
          limit: { type: 'number', description: 'Лимит на месяц в валюте семьи, число без пробелов и валюты' },
        },
        required: ['name', 'limit'],
        additionalProperties: false,
      },
    },
    amount: {
      type: 'number',
      description: 'Для expense/question — сумма траты или покупки. Иначе 0.',
    },
    category: {
      type: 'string',
      description:
        'Для expense/question — категория траты. Если в чате уже есть похожая категория из плана — использовать её название. Иначе пустая строка.',
    },
    description: {
      type: 'string',
      description: 'Для expense/question — короткое описание (что купили/хотят купить). Иначе пустая строка.',
    },
    date: {
      type: 'string',
      description:
        'Для expense — дата траты в формате YYYY-MM-DD, только если она явно указана в сообщении. Иначе пустая строка (тогда используется сегодняшняя дата).',
    },
  },
  required: ['intent', 'month', 'categories', 'amount', 'category', 'description', 'date'],
  additionalProperties: false,
} as const

export async function classifyMessage(
  text: string,
  ctx: { today: string; existingCategories: string[] }
): Promise<ClassifiedMessage> {
  const system = `Ты — помощник в семейном чате, который ведёт учёт расходов и следит за месячным планом трат.
Сегодняшняя дата: ${ctx.today}.
Известные категории бюджета в этом чате: ${ctx.existingCategories.length ? ctx.existingCategories.join(', ') : 'пока нет'}.

Твоя задача — классифицировать входящее сообщение из чата и извлечь структурированные данные по схеме.
Если сообщение не про финансы (болтовня, шутки, не по теме) — intent: "other", остальные поля пустые/нулевые.
Не выдумывай данные, которых нет в сообщении.`

  const response = await anthropic.messages.create({
    model: 'claude-opus-5',
    max_tokens: 1024,
    thinking: { type: 'disabled' },
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: CLASSIFY_SCHEMA },
    },
    system,
    messages: [{ role: 'user', content: text }],
  })

  const block = response.content.find((b) => b.type === 'text')
  if (!block || block.type !== 'text') {
    throw new Error('Unexpected response from Claude: no text block')
  }
  return JSON.parse(block.text) as ClassifiedMessage
}

/**
 * Ask Claude to phrase the "does this purchase fit the budget" answer in
 * natural Russian, given the numbers we already computed deterministically.
 */
export async function explainBudgetFit(input: {
  question: string
  category: string | null
  amount: number
  currency: string
  categoryLimit: number | null
  categorySpent: number | null
  totalLimit: number
  totalSpent: number
}): Promise<string> {
  const system = `Ты — бот в семейном чате, который помогает решить, влезает ли покупка в план трат на месяц.
Отвечай коротко (2-4 предложения), по-русски, дружелюбно, без вступлений вроде "Конечно!".
Используй переданные цифры, ничего не выдумывай и не пересчитывай их сам — только опирайся на них.
Если данных по конкретной категории нет — оцени по общему остатку бюджета на месяц.`

  const user = JSON.stringify(input, null, 2)

  const response = await anthropic.messages.create({
    model: 'claude-opus-5',
    max_tokens: 512,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    system,
    messages: [{ role: 'user', content: user }],
  })

  const block = response.content.find((b) => b.type === 'text')
  return block && block.type === 'text' ? block.text : 'Не получилось посчитать, попробуйте ещё раз.'
}
