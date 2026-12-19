// Telegram Class Group Bot Notifier for GICB
// Uses Node 18+ built-in global fetch (or an injected fetchFn for unit tests) — zero npm dependencies.

const TELEGRAM_API_BASE = 'https://api.telegram.org';

export const escapeTelegramHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const maskBotToken = (token) => {
  const raw = String(token || '').trim();
  if (!raw) return '';
  if (raw.length <= 12) return '••••••••';
  return `${raw.slice(0, 8)}••••••••${raw.slice(-4)}`;
};

const isPublicHttpsOrHttpUrl = (urlStr) => {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    // Telegram rejects localhost / 127.0.0.1 / private LAN IPs inside inline keyboard buttons,
    // so only public domain names should be used for reply_markup URL buttons.
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '[::1]' ||
      /^\d+\.\d+\.\d+\.\d+$/.test(h) ||
      !h.includes('.')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

const formatKhmerOrLocalDateTime = (isoOrDate) => {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate || '');
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export function formatSessionOpenTelegramMessage(session, { baseUrl = '' } = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const code = session.join_code || '';
  const formattedCode = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
  const slug = code || session.id;
  const portalUrl = cleanBase ? `${cleanBase}/student` : '';
  const directUrl = cleanBase ? `${cleanBase}/attend/${encodeURIComponent(slug)}` : '';

  const lines = [
    `📢 <b>GICB — Attendance Session Open!</b>`,
    ``,
    `📘 <b>Session:</b> ${escapeTelegramHtml(session.title)}`,
    `🏫 <b>Class:</b> ${escapeTelegramHtml(session.class_name)}`,
    ...(formattedCode ? [`🔢 <b>Join Code:</b> <code>${escapeTelegramHtml(formattedCode)}</code>`] : []),
    `⏰ <b>Closes:</b> ${escapeTelegramHtml(formatKhmerOrLocalDateTime(session.closes_at))}`,
  ];

  if (Number(session.late_after_minutes) > 0) {
    lines.push(
      `⚠️ <b>Late Cutoff:</b> ${Number(session.late_after_minutes)} min after open`
    );
  }
  if (session.requires_location) {
    lines.push(
      `📍 <b>GPS Required:</b> Within ${Number(session.radius_meters) || 100} m of classroom`
    );
  }

  if (portalUrl) {
    lines.push(
      ``,
      `👉 <b>Classmate Account:</b> ${escapeTelegramHtml(portalUrl)}`,
      `🔗 <b>Quick Check-In:</b> ${escapeTelegramHtml(directUrl)}`
    );
  }

  let replyMarkup = undefined;
  if (portalUrl && isPublicHttpsOrHttpUrl(portalUrl)) {
    replyMarkup = {
      inline_keyboard: [
        [
          { text: '✅ Submit via My Account', url: portalUrl },
          ...(directUrl ? [{ text: '🔢 Quick Check-In', url: directUrl }] : []),
        ],
      ],
    };
  }

  return {
    text: lines.join('\n'),
    replyMarkup,
  };
}

export function formatSessionSummaryTelegramMessage(
  session,
  records = [],
  rosterStudents = [],
  { includeAbsentNames = false } = {}
) {
  const expected =
    (Array.isArray(rosterStudents) && rosterStudents.length > 0
      ? rosterStudents.length
      : Number(session.expected_students)) || records.length || 32;

  let onTime = 0;
  let late = 0;
  let excused = 0;
  const checkedIds = new Set();

  for (const r of records) {
    const sid = String(r.student_id || '').trim().toUpperCase();
    if (sid) checkedIds.add(sid);
    if (r.status_type === 'excused') excused += 1;
    else if (r.status_type === 'late') late += 1;
    else onTime += 1;
  }

  const totalAccounted = onTime + late + excused;
  const absentCount = Math.max(0, expected - totalAccounted);
  const ratePct = expected > 0 ? Math.min(100, Math.round((totalAccounted / expected) * 100)) : 0;

  const lines = [
    `📊 <b>GICB — Attendance Summary</b>`,
    ``,
    `📘 <b>Session:</b> ${escapeTelegramHtml(session.title)}`,
    `🏫 <b>Class:</b> ${escapeTelegramHtml(session.class_name)}`,
    `📈 <b>Attendance Rate:</b> <b>${ratePct}%</b> (${totalAccounted} / ${expected})`,
    ``,
    `✅ <b>Present:</b> ${onTime}`,
    `🕒 <b>Late:</b> ${late}`,
    `📝 <b>Excused:</b> ${excused}`,
    `❌ <b>Not Checked In:</b> ${absentCount}`,
  ];

  if (includeAbsentNames && Array.isArray(rosterStudents) && rosterStudents.length > 0) {
    const absentStudents = rosterStudents.filter(
      (s) => !checkedIds.has(String(s.student_id || '').trim().toUpperCase())
    );
    if (absentStudents.length > 0) {
      const preview = absentStudents
        .slice(0, 25)
        .map((s, idx) => `${idx + 1}. ${escapeTelegramHtml(s.student_name)} (<code>${escapeTelegramHtml(s.student_id)}</code>)`);
      lines.push(``, `<b>Not Checked In:</b>`, ...preview);
      if (absentStudents.length > 25) {
        lines.push(`<i>…and ${absentStudents.length - 25} more</i>`);
      }
    }
  }

  return {
    text: lines.join('\n'),
  };
}

export function formatLeaveRequestTelegramMessage(leaveReq, { baseUrl = '' } = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const inboxUrl = cleanBase ? `${cleanBase}/leave-requests` : '';
  const lines = [
    `📝 <b>GICB — New Leave / Excuse Request</b>`,
    ``,
    `👤 <b>Classmate:</b> ${escapeTelegramHtml(leaveReq.student_name)} (<code>${escapeTelegramHtml(leaveReq.student_id)}</code>)`,
    `📘 <b>Session:</b> ${escapeTelegramHtml(leaveReq.session_title)}`,
    `🏷️ <b>Category:</b> ${escapeTelegramHtml(leaveReq.reason_type || 'sick')}`,
    `💬 <b>Reason:</b> ${escapeTelegramHtml(leaveReq.reason_text)}`,
    ...(inboxUrl ? [``, `👉 <b>Review in Admin Inbox:</b> ${escapeTelegramHtml(inboxUrl)}`] : []),
  ];
  return { text: lines.join('\n') };
}

export function createTelegramClient({ fetchFn = globalThis.fetch } = {}) {
  const callTelegram = async (botToken, method, payload) => {
    const cleanToken = String(botToken || '').trim();
    if (!cleanToken) {
      throw new Error('Telegram Bot Token is missing.');
    }
    if (typeof fetchFn !== 'function') {
      throw new Error('Fetch API is unavailable in this Node runtime.');
    }

    const url = `${TELEGRAM_API_BASE}/bot${cleanToken}/${method}`;
    const res = await fetchFn(url, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      const desc = data?.description || `Telegram API error (HTTP ${res.status})`;
      throw new Error(desc);
    }
    return data.result;
  };

  const getBotInfo = async (botToken) => {
    const me = await callTelegram(botToken, 'getMe');
    return {
      id: me.id,
      username: me.username || '',
      first_name: me.first_name || 'GICB Bot',
    };
  };

  const detectRecentChats = async (botToken) => {
    let updates;
    try {
      updates = await callTelegram(botToken, 'getUpdates', { limit: 100 });
    } catch (err) {
      if (String(err?.message || '').toLowerCase().includes('webhook')) {
        await callTelegram(botToken, 'deleteWebhook', { drop_pending_updates: false });
        updates = await callTelegram(botToken, 'getUpdates', { limit: 100 });
      } else {
        throw err;
      }
    }
    const byId = new Map();
    for (const upd of Array.isArray(updates) ? updates : []) {
      const chat =
        upd?.message?.chat ||
        upd?.edited_message?.chat ||
        upd?.my_chat_member?.chat ||
        upd?.chat_member?.chat ||
        upd?.channel_post?.chat ||
        upd?.edited_channel_post?.chat ||
        upd?.callback_query?.message?.chat ||
        null;
      if (!chat || chat.id === undefined || chat.id === null) continue;
      const idStr = String(chat.id);
      const title =
        chat.title ||
        [chat.first_name, chat.last_name].filter(Boolean).join(' ') ||
        chat.username ||
        `Chat ${idStr}`;
      byId.set(idStr, {
        chat_id: idStr,
        title,
        type: chat.type || 'group',
        username: chat.username || '',
      });
    }
    // Prefer groups/supergroups/channels first
    return Array.from(byId.values()).sort((a, b) => {
      const aGroup = a.type.includes('group') || a.type === 'channel' ? 0 : 1;
      const bGroup = b.type.includes('group') || b.type === 'channel' ? 0 : 1;
      return aGroup - bGroup;
    });
  };

  const sendHtmlMessage = async ({ botToken, chatId, text, replyMarkup }) => {
    const cleanChatId = String(chatId || '').trim();
    if (!cleanChatId) {
      throw new Error('Telegram Chat ID is missing.');
    }
    const result = await callTelegram(botToken, 'sendMessage', {
      chat_id: cleanChatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return {
      message_id: result?.message_id || null,
      chat_id: String(result?.chat?.id ?? cleanChatId),
    };
  };

  return {
    getBotInfo,
    detectRecentChats,
    sendHtmlMessage,
  };
}
