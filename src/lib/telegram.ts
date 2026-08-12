// Minimal Telegram Bot API client — just what the expense bot needs.

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN

function apiUrl(method: string) {
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set')
  return `https://api.telegram.org/bot${BOT_TOKEN}/${method}`
}

export async function sendTelegramMessage(chatId: string, text: string) {
  const res = await fetch(apiUrl('sendMessage'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
    }),
  })
  if (!res.ok) {
    const body = await res.text()
    console.error('sendTelegramMessage failed:', res.status, body)
  }
  return res.ok
}

// Shape of the bits of a Telegram Update we actually read.
export interface TelegramUpdate {
  update_id: number
  message?: {
    message_id: number
    date: number
    text?: string
    chat: { id: number; type: string; title?: string }
    from?: { id: number; first_name?: string; username?: string }
  }
}
