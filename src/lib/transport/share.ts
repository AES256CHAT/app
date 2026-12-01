// Getting envelopes out of the device: share sheet, clipboard (with auto-clear), or download.
// On Capacitor the native plugins are used; in browsers the Web APIs.

import { isNative, nativeOpenMessenger, nativeReadClipboard, nativeShareFile, nativeShareText, nativeWriteClipboard } from '$lib/native/platform';
import { PREFIX } from '$lib/crypto/envelope';
import { isWebChatLink, planDelivery, type Channel } from './channels';

let clearTimer: ReturnType<typeof setTimeout> | null = null;
let lastCopied = '';

/**
 * The envelope this app last put on the clipboard itself (so the clipboard watcher can ignore
 * it). Only ever an envelope: copyText() is also used for decrypted text, which must not be
 * kept around in memory.
 */
export function ownClipboardText(): string {
	return lastCopied;
}

/**
 * Hand an envelope to the contact's messenger.
 *   'opened'  Android: the messenger took it (direct chat with the text filled in, or its own
 *             chat picker).
 *   'copied'  Browser, only when `explicit`: the envelope is on the clipboard and the chat is
 *             open in a new tab — the envelope itself is never put into a URL there.
 *   false     No shortcut applies or no such app is installed; the caller carries on with the
 *             share sheet or the clipboard.
 */
export async function sendVia(channel: Channel | undefined, parts: string[], explicit = false): Promise<'opened' | 'copied' | false> {
	const plan = planDelivery(channel, parts, isNative());
	const text = parts.join('\n');
	if (plan.kind === 'intent') return (await nativeOpenMessenger(text, plan.packages, plan.url)) ? 'opened' : false;
	if (plan.kind !== 'web-link' || !explicit || !isWebChatLink(plan.url)) return false;
	await copyText(text);
	// New tab, never this one: navigating away would drop the unlocked vault.
	const a = document.createElement('a');
	a.href = plan.url;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
	document.body.appendChild(a);
	a.click();
	a.remove();
	return 'copied';
}

/** Whether "open in <messenger>" can do anything for this channel on this platform. */
export function hasShortcut(channel: Channel | undefined): boolean {
	return planDelivery(channel, [''], isNative()).kind !== 'share';
}

export async function copyText(text: string, clearAfterMs = 60_000): Promise<void> {
	lastCopied = text.includes(PREFIX.msg) ? text : '';
	if (isNative()) await nativeWriteClipboard(text);
	else await navigator.clipboard.writeText(text);
	if (clearTimer) clearTimeout(clearTimer);
	if (clearAfterMs > 0) {
		clearTimer = setTimeout(async () => {
			try {
				// Only clear if the clipboard still holds our text.
				const cur = isNative() ? await nativeReadClipboard() : await navigator.clipboard.readText().catch(() => null);
				if (cur === text) {
					if (isNative()) await nativeWriteClipboard('');
					else await navigator.clipboard.writeText('');
				}
				if (lastCopied === text) lastCopied = '';
			} catch {
				/* ignore */
			}
		}, clearAfterMs);
	}
}

export async function readClipboardText(): Promise<string | null> {
	if (isNative()) return nativeReadClipboard();
	try {
		return await navigator.clipboard.readText();
	} catch {
		return null;
	}
}

export function canShare(): boolean {
	return isNative() || (typeof navigator !== 'undefined' && typeof navigator.share === 'function');
}

export async function shareText(text: string): Promise<boolean> {
	if (isNative()) return nativeShareText(text);
	if (!canShare()) return false;
	try {
		await navigator.share({ text });
		return true;
	} catch (e) {
		if ((e as Error).name === 'AbortError') return false;
		throw e;
	}
}

export function canShareFiles(file: File): boolean {
	return canShare() && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
}

/** Share sheet when the platform can share files, otherwise a plain download. Returns how it went out. */
export async function shareOrDownload(bytes: Uint8Array, name: string, mime: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
	if (isNative()) return (await nativeShareFile(bytes, name)) ? 'shared' : 'cancelled';
	const file = new File([bytes as BlobPart], name, { type: mime });
	if (canShareFiles(file)) {
		try {
			await navigator.share({ files: [file] });
			return 'shared';
		} catch (e) {
			if ((e as Error).name === 'AbortError') return 'cancelled';
		}
	}
	download(file, name);
	return 'downloaded';
}

/** Share a PNG (or any blob) through the share sheet, else download it. */
export async function shareOrDownloadBlob(blob: Blob, name: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	return shareOrDownload(bytes, name, blob.type || 'application/octet-stream');
}

export function download(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.rel = 'noopener';
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
