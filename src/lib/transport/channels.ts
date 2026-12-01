// Per-contact delivery channel: which messenger carries the envelopes for a contact, and how to
// hand an envelope to it with as few taps as possible. Pure logic, no platform calls.
//
// Only documented link formats are used:
//   Telegram  https://core.telegram.org/api/links   (tg://resolve?domain=&text=, t.me/<user>)
//   Threema   https://threema.com/en/faq/url-actions (threema.id/<ID>?text=)
//   WhatsApp  click-to-chat                          (wa.me/<number>?text=)
// Signal has no link that pre-fills text; it is reached through the Android share intent only.
//
// Two different shapes, on purpose:
//   Android: the link carries the envelope and is opened inside the messenger's package — it
//            never touches a browser or a web server.
//   Browser: the link only opens the chat; the envelope goes through the clipboard. A URL with
//            the envelope in it would end up in the browser history and on the messenger's
//            website before anything is sent.

export type ChannelApp = 'telegram' | 'whatsapp' | 'signal' | 'threema';

export interface Channel {
	app: ChannelApp;
	/** Telegram username, WhatsApp phone number (digits) or Threema ID; optional. */
	handle?: string;
}

export interface ChannelDef {
	app: ChannelApp;
	label: string;
	/** Android packages, tried in this order. Must match the allowlist in MessengerPlugin.java. */
	packages: string[];
	handle: 'username' | 'phone' | 'id' | null;
}

export const CHANNELS: Record<ChannelApp, ChannelDef> = {
	telegram: {
		app: 'telegram',
		label: 'Telegram',
		packages: ['org.telegram.messenger', 'org.telegram.messenger.web', 'org.thunderdog.challegram'],
		handle: 'username'
	},
	whatsapp: { app: 'whatsapp', label: 'WhatsApp', packages: ['com.whatsapp', 'com.whatsapp.w4b'], handle: 'phone' },
	signal: { app: 'signal', label: 'Signal', packages: ['org.thoughtcrime.securesms'], handle: null },
	threema: {
		app: 'threema',
		label: 'Threema',
		packages: ['ch.threema.app', 'ch.threema.app.libre', 'ch.threema.app.hms', 'ch.threema.app.work'],
		handle: 'id'
	}
};

export const CHANNEL_APPS = Object.keys(CHANNELS) as ChannelApp[];

export function isChannelApp(v: unknown): v is ChannelApp {
	return typeof v === 'string' && Object.hasOwn(CHANNELS, v);
}

/**
 * Cleans up what a user typed or pasted as a handle. Returns '' for "no handle" and null when
 * the input cannot be a valid handle for that messenger.
 */
export function normalizeHandle(app: ChannelApp, raw: string): string | null {
	const s = raw.trim();
	if (!s) return '';
	switch (CHANNELS[app].handle) {
		case 'username': {
			// A pasted profile link may carry a path or query; a bare name may not.
			const link = /^(?:https?:\/\/)?t\.me\/([^/?#]+)/i.exec(s);
			const u = link ? link[1] : s.replace(/^@/, '');
			return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(u) ? u : null;
		}
		case 'phone': {
			if (/[^\d\s()+./-]/.test(s)) return null;
			const d = s.replace(/\D/g, '').replace(/^00/, '');
			// International format without leading zero: a national number cannot be told apart
			// from a wrong one, so it is refused rather than guessed.
			return /^[1-9]\d{6,14}$/.test(d) ? d : null;
		}
		case 'id': {
			const id = s.replace(/^(?:https?:\/\/)?threema\.id\//i, '').replace(/[?#].*$/, '').toUpperCase();
			return /^[A-Z0-9*][A-Z0-9]{7}$/.test(id) ? id : null;
		}
		default:
			return null;
	}
}

/**
 * A stored channel is data like any other (it also arrives through backups): accept it only if
 * the app is known and the handle is exactly what normalizeHandle would have produced.
 */
export function sanitizeChannel(v: unknown): Channel | undefined {
	if (!v || typeof v !== 'object') return undefined;
	const { app, handle } = v as { app?: unknown; handle?: unknown };
	if (!isChannelApp(app)) return undefined;
	if (handle === undefined || handle === '') return { app };
	if (typeof handle !== 'string' || normalizeHandle(app, handle) !== handle) return { app };
	return { app, handle };
}

/** One envelope part fits a link; anything longer goes through the share intent. */
export const MAX_LINK_TEXT = 4000;

/** Android: opens the chat with this contact inside the messenger app, `text` pre-filled. */
export function nativeChatLink(ch: Channel, text: string): string | null {
	const c = sanitizeChannel(ch);
	if (!c?.handle) return null;
	const q = encodeURIComponent(text);
	switch (c.app) {
		case 'telegram':
			return `tg://resolve?domain=${c.handle}&text=${q}`;
		case 'whatsapp':
			return `https://wa.me/${c.handle}?text=${q}`;
		case 'threema':
			return `https://threema.id/${c.handle}?text=${q}`;
		default:
			return null;
	}
}

/** Browser: opens the chat with this contact. Carries the handle only, never the envelope. */
export function webChatLink(ch: Channel): string | null {
	const c = sanitizeChannel(ch);
	if (!c?.handle) return null;
	switch (c.app) {
		case 'telegram':
			return `https://t.me/${c.handle}`;
		case 'whatsapp':
			return `https://wa.me/${c.handle}`;
		case 'threema':
			return `https://threema.id/${c.handle}`;
		default:
			return null;
	}
}

export const WEB_LINK_HOSTS = ['t.me', 'wa.me', 'threema.id'] as const;

export function isWebChatLink(url: string): boolean {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && (WEB_LINK_HOSTS as readonly string[]).includes(u.hostname) && !u.search && !u.hash && !u.username && !u.port;
	} catch {
		return false;
	}
}

export type DeliveryPlan =
	/** Android: start one of `packages` — with the direct-chat `url` if there is one, else its share screen. */
	| { kind: 'intent'; packages: string[]; url?: string }
	/** Browser: copy the envelope, then open the chat at `url`. Only on explicit request. */
	| { kind: 'web-link'; url: string }
	/** No shortcut available: system share sheet or clipboard, as before. */
	| { kind: 'share' };

export function planDelivery(channel: Channel | undefined, parts: string[], native: boolean): DeliveryPlan {
	const ch = sanitizeChannel(channel);
	if (!ch) return { kind: 'share' };
	if (native) {
		const { packages } = CHANNELS[ch.app];
		const single = parts.length === 1 && parts[0].length <= MAX_LINK_TEXT ? parts[0] : null;
		const url = single === null ? null : nativeChatLink(ch, single);
		return url ? { kind: 'intent', packages, url } : { kind: 'intent', packages };
	}
	const url = webChatLink(ch);
	return url ? { kind: 'web-link', url } : { kind: 'share' };
}
