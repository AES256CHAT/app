// Clipboard watcher: when the app comes to the front and the clipboard holds an envelope the
// user copied elsewhere, hand it to the inbox without the "Import → From clipboard" detour.
//
// Android: the clip's timestamp is checked first (metadata, no system notice); the content is
// read once per new clip. Browsers: only if clipboard access was already granted — this never
// triggers a permission prompt. Can be switched off in the settings (non-secret, localStorage).

import { PREFIX } from '$lib/crypto/envelope';
import { isNative, nativeClipboardStamp, nativeClipboardText } from '$lib/native/platform';
import { ownClipboardText } from './share';

const KEY = 'clipwatch';
const MAX_CHARS = 200_000;
/**
 * Message envelopes only. They have an effect only if they decrypt under an existing contact's
 * ratchet session. Deliberately left out: contact codes (🛡️ID: / 🛡️OK:) — pairing stays a
 * conscious step in its own screen — and live-link signalling (🛡️CONN:), which would start a
 * network connection. Same marker as MessengerPlugin.java, which filters before the web layer.
 */
const MARKER = PREFIX.msg;

export function clipWatchEnabled(): boolean {
	try {
		return localStorage.getItem(KEY) !== '0';
	} catch {
		return true;
	}
}

export function setClipWatch(on: boolean): void {
	try {
		if (on) localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, '0');
	} catch {
		/* ignore */
	}
}

/** The text, if it is an envelope that is neither our own copy nor the one handled last time. */
export function pickEnvelope(text: string | null, seen: string, own: string): string | null {
	if (!text || text.length > MAX_CHARS) return null;
	if (text === seen || text === own) return null;
	return text.includes(MARKER) ? text : null;
}

/** Just the message envelopes out of a clip; whatever else was copied along is not passed on. */
export function messageTokens(text: string): string {
	return text
		.split(/\s+/)
		.filter((tok) => tok.includes(MARKER))
		.join('\n');
}

let lastStamp = 0;
let lastText = '';

export async function takeClipboardEnvelope(): Promise<string | null> {
	if (!clipWatchEnabled()) return null;
	let text: string | null;
	if (isNative()) {
		const stamp = await nativeClipboardStamp();
		if (!stamp || stamp === lastStamp) return null;
		lastStamp = stamp;
		text = await nativeClipboardText();
	} else {
		try {
			const p = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
			if (p.state !== 'granted' || !document.hasFocus()) return null;
			text = await navigator.clipboard.readText();
		} catch {
			return null; // no Permissions API for the clipboard (Firefox, Safari): stay passive
		}
	}
	const env = pickEnvelope(text, lastText, ownClipboardText());
	if (!env) return null;
	lastText = env;
	return messageTokens(env);
}
